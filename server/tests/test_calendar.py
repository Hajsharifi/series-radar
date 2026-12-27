"""Release-calendar batch: bounds, season selection, window filtering."""

import datetime as dt
import os
import pathlib
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ.setdefault("SERIES_RADAR_HOME", tempfile.mkdtemp(prefix="series-radar-cal-test-"))
os.environ.setdefault("TMDB_BEARER_TOKEN", "test-token")
os.environ.setdefault("SERIES_RADAR_CACHE", tempfile.mkdtemp(prefix="series-radar-cal-cache-"))
sys.path.insert(0, str(ROOT))

from series_radar.calendar import (  # noqa: E402
    calendar_batch,
    parse_calendar_params,
    relevant_seasons,
)

TODAY = dt.date(2026, 12, 27)  # a Sunday
START = dt.date(2026, 12, 26)  # Saturday of the same Persian week
END = dt.date(2027, 1, 1)


def test_parse_params_accepts_bounded_request():
    parsed = parse_calendar_params("1,2,2", "2026-12-26", "2027-01-01", "1:2,1:3")
    assert parsed is not None
    ids, start, end, extra = parsed
    assert ids == [1, 2]
    assert (start, end) == (START, END)
    assert extra == {1: {2, 3}}


def test_parse_params_rejects_out_of_bounds():
    assert parse_calendar_params("", "2026-12-26", "2027-01-01", "") is None
    assert parse_calendar_params("abc", "2026-12-26", "2027-01-01", "") is None
    assert parse_calendar_params("0", "2026-12-26", "2027-01-01", "") is None
    # 51 ids
    many = ",".join(str(i) for i in range(1, 52))
    assert parse_calendar_params(many, "2026-12-26", "2027-01-01", "") is None
    # window longer than 62 days, reversed window, bad dates
    assert parse_calendar_params("1", "2026-01-01", "2026-12-31", "") is None
    assert parse_calendar_params("1", "2027-01-01", "2026-12-26", "") is None
    assert parse_calendar_params("1", "26-12-2026", "2027-01-01", "") is None
    assert parse_calendar_params("1", "2026-02-30", "2026-03-01", "") is None
    # extra must reference a requested show with a sane season
    assert parse_calendar_params("1", "2026-12-26", "2027-01-01", "9:1") is None
    assert parse_calendar_params("1", "2026-12-26", "2027-01-01", "1:0") is None
    assert parse_calendar_params("1", "2026-12-26", "2027-01-01", "1") is None


def _seasons(*specs):
    return [{"seasonNumber": n, "airDate": d} for n, d in specs]


def test_relevant_seasons_picks_window_and_latest():
    seasons = _seasons(
        (1, "2024-01-01"), (2, "2025-01-01"), (3, "2026-12-01"), (4, "2027-06-01"),
    )
    # Window inside season 3; season 4 is announced but not started.
    assert relevant_seasons(seasons, START, END) == [3, 4]
    # A past window inside season 2 still gets the two latest seasons for
    # latest-aired state, but not season 1.
    past = relevant_seasons(seasons, dt.date(2025, 2, 1), dt.date(2025, 2, 7))
    assert past == [2, 3, 4]
    # Explicit extra seasons (continue watching) are always included.
    assert relevant_seasons(seasons, START, END, extra_seasons={1}) == [1, 3, 4]
    # Unknown season numbers from the client are dropped, not fetched.
    assert relevant_seasons(seasons, START, END, extra_seasons={99}) == [3, 4]


def _detail(show_id):
    return {
        "id": show_id,
        "title": "Show %d" % show_id,
        "originalTitle": "Show %d" % show_id,
        "posterPath": "/p.jpg",
        "backdropPath": None,
        "status": "Returning Series",
        "numberOfSeasons": 2,
        "nextEpisode": {"id": 205, "season": 2, "number": 5,
                        "name": "Next", "airdate": "2026-12-30"},
        "seasons": _seasons((1, "2025-01-01"), (2, "2026-12-01")),
    }


def _season(show_id, season_number):
    if season_number == 1:
        eps = [(101, 1, "2025-01-01"), (102, 2, "2025-01-08")]
    else:
        eps = [
            (201, 1, "2026-12-02"), (202, 2, "2026-12-09"),
            (203, 3, "2026-12-23"), (204, 4, "2026-12-26"),
            (205, 5, "2026-12-30"), (206, 6, "2027-01-06"),
        ]
    return {"episodes": [
        {"id": ep_id, "season_number": season_number, "episode_number": number,
         "name": "E%d" % number, "air_date": airdate}
        for ep_id, number, airdate in eps
    ]}


def test_calendar_batch_window_latest_and_stats():
    payload = calendar_batch(
        [7], START, END, today=TODAY,
        detail_fn=_detail, season_fn=_season, correct_fn=lambda *_: None,
    )
    assert payload["from"] == "2026-12-26"
    show = payload["shows"][0]
    # In-window: S02E04 (Sat) and S02E05 (Wed). Aired latest-season episodes
    # ride along for continue-watching progress; the future S02E06 does not.
    assert [(e["season"], e["number"]) for e in show["episodes"]] == [
        (2, 1), (2, 2), (2, 3), (2, 4), (2, 5),
    ]
    assert show["lastAired"]["number"] == 4
    assert show["nextEpisode"]["number"] == 5
    stats = {s["season"]: s for s in show["seasonStats"]}
    assert stats[2] == {"season": 2, "total": 6, "aired": 4}


def test_calendar_batch_extra_season_full_list():
    payload = calendar_batch(
        [7], START, END, extra={7: {1}}, today=TODAY,
        detail_fn=_detail, season_fn=_season, correct_fn=lambda *_: None,
    )
    episodes = payload["shows"][0]["episodes"]
    assert [(e["season"], e["number"]) for e in episodes[:2]] == [(1, 1), (1, 2)]


def test_calendar_batch_one_broken_show_does_not_fail_batch():
    def detail(show_id):
        if show_id == 9:
            raise RuntimeError("upstream down")
        return _detail(show_id)

    payload = calendar_batch(
        [7, 9], START, END, today=TODAY,
        detail_fn=detail, season_fn=_season, correct_fn=lambda *_: None,
    )
    assert payload["shows"][0]["title"] == "Show 7"
    assert payload["shows"][1] == {"id": 9, "error": True}


def test_calendar_batch_huge_single_season_keeps_window_episode():
    # A decades-long show can have one 800+ episode season; the payload cap
    # must keep this week's episode, not the oldest 400.
    def detail(show_id):
        base = _detail(show_id)
        base["seasons"] = _seasons((1, "2010-07-11"))
        base["numberOfSeasons"] = 1
        base["nextEpisode"] = None
        return base

    def season(show_id, season_number):
        start = dt.date(2010, 7, 11)
        eps = []
        for number in range(1, 838):
            airdate = start + dt.timedelta(days=7 * (number - 1))
            eps.append({
                "id": 1000 + number, "season_number": 1,
                "episode_number": number, "name": "E%d" % number,
                "air_date": airdate.isoformat(),
            })
        # Force one episode inside the visible window.
        eps[-1]["air_date"] = "2026-12-27"
        return {"episodes": eps}

    payload = calendar_batch(
        [7], START, END, today=TODAY,
        detail_fn=detail, season_fn=season, correct_fn=lambda *_: None,
    )
    episodes = payload["shows"][0]["episodes"]
    assert len(episodes) <= 400
    assert any(ep["airdate"] == "2026-12-27" for ep in episodes)
    assert payload["shows"][0]["lastAired"]["airdate"] == "2026-12-27"
