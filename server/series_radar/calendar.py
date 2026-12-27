"""Release-calendar batch: episodes of followed series inside a date range.

The calendar screen and the «ادامه تماشا» (continue watching) row both need
more than the single ``nextEpisode`` a title detail carries: every episode
that airs inside a visible week (including last week's), several episodes of
one show in the same week, and the aired list of the season the user last
played so the *next* episode and season progress can be derived honestly.

Fetching ``/api/tv/<id>/episodes`` per followed show would pull every season
of every show. This batch is bounded instead:

- at most ``MAX_IDS`` shows and a ``MAX_RANGE_DAYS`` window per request;
- per show only the seasons that can overlap the window, the two latest
  seasons (latest-aired / caught-up state), the season of the announced next
  episode, and seasons the client explicitly asks for (``extra=id:season``,
  the last-played season and the one after it);
- detail and season payloads ride the existing TMDB caches, episode dates
  get the same TVMaze correction as the episodes endpoint, and one broken
  show degrades to ``{"id": …, "error": true}`` instead of failing the batch.
"""

import concurrent.futures
import datetime as dt
import re

from .airdates import apply_tvmaze_to_episodes
from .config import today_tehran
from .tmdb import localized_season, tv_detail

MAX_IDS = 50
MAX_RANGE_DAYS = 62
MAX_EXTRA = 50
# A daily soap season can hold hundreds of episodes; the client only needs
# the window plus aired progress, so cap what one show can contribute.
MAX_EPISODES_PER_SHOW = 400

_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _parse_day(value):
    if not value or not _DAY_RE.match(value):
        return None
    try:
        return dt.date.fromisoformat(value)
    except ValueError:
        return None


def parse_calendar_params(ids_raw, from_raw, to_raw, extra_raw):
    """Validate the query string. Returns ``(ids, start, end, extra)`` or
    ``None`` when the request is malformed or out of bounds.

    ``extra`` maps show id -> set of season numbers the client needs in full
    (last-played season ± the following one, for continue watching).
    """
    ids = []
    seen = set()
    for part in (ids_raw or "").split(","):
        part = part.strip()
        if not part:
            continue
        if not part.isdigit():
            return None
        show_id = int(part)
        if show_id <= 0:
            return None
        if show_id not in seen:
            seen.add(show_id)
            ids.append(show_id)
    if not ids or len(ids) > MAX_IDS:
        return None

    start = _parse_day(from_raw)
    end = _parse_day(to_raw)
    if start is None or end is None or end < start:
        return None
    if (end - start).days + 1 > MAX_RANGE_DAYS:
        return None

    extra = {}
    extra_count = 0
    for part in (extra_raw or "").split(","):
        part = part.strip()
        if not part:
            continue
        match = re.fullmatch(r"(\d+):(\d+)", part)
        if not match:
            return None
        show_id, season = int(match.group(1)), int(match.group(2))
        if show_id not in seen or not (1 <= season <= 100):
            return None
        extra_count += 1
        if extra_count > MAX_EXTRA:
            return None
        extra.setdefault(show_id, set()).add(season)
    return ids, start, end, extra


def relevant_seasons(seasons, start, end, extra_seasons=(), next_season=None):
    """Season numbers worth fetching for one show.

    ``seasons`` is the detail payload's season list (``seasonNumber`` /
    ``airDate``). A season can contribute episodes to the window when it
    started on/before the window end and the following season had not
    already started before the window began. The two latest seasons are
    always included so latest-aired / caught-up state is right even when
    the newest season has not started yet.
    """
    ordered = sorted(
        (s for s in seasons or [] if (s.get("seasonNumber") or 0) > 0),
        key=lambda s: s["seasonNumber"],
    )
    if not ordered:
        return sorted(set(extra_seasons))
    picked = set(extra_seasons)
    if next_season:
        picked.add(next_season)
    for season in ordered[-2:]:
        picked.add(season["seasonNumber"])
    for index, season in enumerate(ordered):
        air = _parse_day(season.get("airDate"))
        if air is None or air > end:
            continue
        following = ordered[index + 1] if index + 1 < len(ordered) else None
        following_air = _parse_day(following.get("airDate")) if following else None
        if following is None or following_air is None or following_air > start:
            picked.add(season["seasonNumber"])
    known = {s["seasonNumber"] for s in ordered}
    return sorted(picked & known) if known else sorted(picked)


def _episode_payload(episode):
    return {
        "id": episode.get("id"),
        "season": episode.get("season_number"),
        "number": episode.get("episode_number"),
        "name": episode.get("name"),
        "airdate": episode.get("air_date"),
    }


def _one_show(show_id, start, end, extra_seasons, today,
              detail_fn, season_fn, correct_fn):
    detail = detail_fn(show_id)
    next_episode = detail.get("nextEpisode") or None
    seasons = relevant_seasons(
        detail.get("seasons"),
        start,
        end,
        extra_seasons=extra_seasons,
        next_season=(next_episode or {}).get("season"),
    )
    latest_season = max(
        (s.get("seasonNumber") or 0 for s in detail.get("seasons") or []),
        default=0,
    )

    fetched = []          # every episode of every fetched season
    per_season = {}
    for season_number in seasons:
        try:
            data = season_fn(show_id, season_number)
        except Exception:
            continue
        episodes = [_episode_payload(ep) for ep in data.get("episodes") or []]
        per_season[season_number] = episodes
        fetched.extend(episodes)
    # TVMaze date correction, same basis as /api/tv/<id>/episodes. It
    # mutates ``airdate`` in place and is fail-open.
    try:
        correct_fn(show_id, fetched)
    except Exception:
        pass
    season_stats = [{
        "season": season_number,
        "total": len(episodes),
        "aired": sum(
            1 for ep in episodes
            if ep.get("airdate") and ep["airdate"] <= today.isoformat()
        ),
    } for season_number, episodes in per_season.items()]

    today_iso = today.isoformat()
    start_iso, end_iso = start.isoformat(), end.isoformat()
    aired = [ep for ep in fetched if ep.get("airdate") and ep["airdate"] <= today_iso]
    last_aired = max(
        aired,
        key=lambda ep: (ep["airdate"], ep.get("season") or 0, ep.get("number") or 0),
        default=None,
    )

    # What the client receives: episodes inside the window, the full
    # explicitly-requested seasons (continue watching), and the recent
    # aired part of the latest season (caught-up / progress). Deduped by
    # episode id, falling back to season+number when TMDB has no id yet.
    # The cap keeps window episodes first, then requested seasons, then the
    # newest aired ones — a decades-long single season (800+ episodes) must
    # never push this week's episode out of the payload.
    recent_floor = (today - dt.timedelta(days=62)).isoformat()
    wanted = {}
    for ep in fetched:
        in_window = bool(ep.get("airdate")) and start_iso <= ep["airdate"] <= end_iso
        in_extra = ep.get("season") in set(extra_seasons)
        in_latest_recent = (
            ep.get("season") == latest_season
            and bool(ep.get("airdate"))
            and recent_floor <= ep["airdate"] <= today_iso
        )
        if not (in_window or in_extra or in_latest_recent):
            continue
        priority = 0 if in_window else 1 if in_extra else 2
        key = ep.get("id") or (ep.get("season"), ep.get("number"))
        if key not in wanted or priority < wanted[key][0]:
            wanted[key] = (priority, ep)
    ranked = sorted(
        wanted.values(),
        key=lambda item: (
            item[0],
            # newest first inside a priority band
            -int((item[1].get("airdate") or "0000-00-00").replace("-", "")),
        ),
    )[:MAX_EPISODES_PER_SHOW]
    episodes_out = sorted(
        (ep for _, ep in ranked),
        key=lambda ep: (ep.get("season") or 0, ep.get("number") or 0),
    )

    return {
        "id": show_id,
        "title": detail.get("title"),
        "originalTitle": detail.get("originalTitle"),
        "posterPath": detail.get("posterPath"),
        "backdropPath": detail.get("backdropPath"),
        "status": detail.get("status"),
        "numberOfSeasons": detail.get("numberOfSeasons"),
        "nextEpisode": next_episode,
        "lastAired": last_aired,
        "seasonStats": sorted(season_stats, key=lambda s: s["season"]),
        "episodes": episodes_out,
    }


def calendar_batch(ids, start, end, extra=None, today=None,
                   detail_fn=None, season_fn=None, correct_fn=None):
    """Calendar payload for ``ids`` over ``[start, end]`` (date objects)."""
    extra = extra or {}
    today = today or today_tehran()
    detail_fn = detail_fn or tv_detail
    season_fn = season_fn or localized_season
    correct_fn = correct_fn or apply_tvmaze_to_episodes

    def run(show_id):
        try:
            return _one_show(
                show_id, start, end, extra.get(show_id, ()), today,
                detail_fn, season_fn, correct_fn,
            )
        except Exception:
            return {"id": show_id, "error": True}

    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        shows = list(pool.map(run, ids))
    return {
        "from": start.isoformat(),
        "to": end.isoformat(),
        "today": today.isoformat(),
        "shows": shows,
    }
