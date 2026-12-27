"""Advanced discover/search with filters (Stage 5).

One bounded endpoint behind ``GET /api/discover``:

- Without ``q`` it is TMDB discover (``with_genres``, release/air-date range,
  ``vote_average.gte`` — that is the **TMDB** vote, not IMDb — and
  ``sort_by``), one TMDB page per kind per request.
- With ``q`` (>= 2 chars) it reuses the Persian-aware ``search_multi`` pool
  and applies the same genre/year/rating/sort filters to those results, so
  text search and filters compose instead of one replacing the other.
- ``dub=1`` / ``sub=1`` ("only dubbed" / "only soft-subbed") cannot be a
  TMDB filter: availability lives in CCloud. Honest bounded approach: fetch
  a candidate pool of at most ``POOL_MAX_CANDIDATES`` titles (up to
  ``POOL_TMDB_PAGES`` TMDB pages for a single kind; half the pool per kind
  for ``type=all``; the <=30-title search pool for ``q``), check it through
  the existing cached ``get_availability`` (per-title disk cache, small
  worker pool — a warm screen costs no CCloud calls), and return only the
  matches. The response always reports ``poolChecked`` so the UI can say
  the filter looked at a bounded pool, never the whole catalogue.
  Checks run in small batches and stop as soon as ``TARGET_MATCHES``
  titles match or the ``AVAILABILITY_BUDGET_SECONDS`` budget runs out, so
  a cold pool does not block the screen (live check 2026-12-27: a cold
  60-title TV pool needed >25s). ``poolChecked`` reports how many titles
  were actually checked. Degradation: if the budget runs out before any
  title could be checked, or every check errors, the unfiltered pool is
  returned with ``partial=True`` and ``availabilityFilterApplied=False``
  — never silently pretending the filter ran. Errored titles are
  excluded (unknown is not dubbed) and ``partial=True`` marks any
  incomplete pass.

Genre ids differ between TMDB movie and TV taxonomies; selections are
translated per kind (28 Action <-> 10759 Action & Adventure, 878/14
Sci-Fi/Fantasy <-> 10765, 10752 War <-> 10768 War & Politics). A genre with
no equivalent for a kind (e.g. Romance has no TV genre) excludes that kind
rather than silently dropping the filter.
"""

import concurrent.futures
import re
import urllib.parse

from .catalog import search_multi
from .http import localized_collection
from .sources import get_availability
from .tmdb import norm_movie, norm_tv_show

POOL_MAX_CANDIDATES = 60
POOL_TMDB_PAGES = 3
AVAILABILITY_BUDGET_SECONDS = 20
AVAILABILITY_BATCH = 12
TARGET_MATCHES = 20
MAX_GENRES = 5
MAX_PAGE = 50
SORTS = ("popularity", "date", "rating", "name")

MOVIE_GENRES = {
    28, 12, 16, 35, 80, 99, 18, 10751, 14, 36, 27, 10402, 9648,
    10749, 878, 10770, 53, 10752, 37,
}
TV_GENRES = {
    10759, 16, 35, 80, 99, 18, 10751, 10762, 10763, 10764, 9648,
    10765, 10766, 10767, 10768, 37,
}
# canonical (movie-side) id -> tv id, and the reverse map
_GENRE_TO_TV = {28: 10759, 12: 10759, 878: 10765, 14: 10765, 10752: 10768}
_GENRE_TO_MOVIE = {10759: 28, 10765: 878, 10768: 10752, 10762: 10751}


def translate_genres(genre_ids, kind):
    """Genre ids valid for ``kind``, or None when a selected genre has no
    equivalent there (that kind can never match, so it is excluded)."""
    valid = MOVIE_GENRES if kind == "movie" else TV_GENRES
    mapping = _GENRE_TO_MOVIE if kind == "movie" else _GENRE_TO_TV
    translated = []
    for genre_id in genre_ids:
        if genre_id in valid:
            candidate = genre_id
        elif genre_id in mapping:
            candidate = mapping[genre_id]
        else:
            return None
        if candidate not in translated:
            translated.append(candidate)
    return translated


def _parse_year(raw):
    try:
        year = int(str(raw).strip())
    except (TypeError, ValueError):
        return None
    return year if 1900 <= year <= 2100 else None


def parse_discover_params(query):
    """Validate/normalize flat query params into a filter dict.

    Invalid values fall back to defaults (a hand-edited URL must not 500);
    out-of-range numbers are clamped, a reversed year range is swapped.
    """
    media_type = query.get("type") or "all"
    if media_type not in ("movie", "tv", "all"):
        media_type = "all"
    genres = []
    for part in str(query.get("genres") or "").split(","):
        part = part.strip()
        if part.isdigit():
            genre_id = int(part)
            if genre_id > 0 and genre_id not in genres:
                genres.append(genre_id)
        if len(genres) >= MAX_GENRES:
            break
    year_from = _parse_year(query.get("year_from"))
    year_to = _parse_year(query.get("year_to"))
    if year_from and year_to and year_from > year_to:
        year_from, year_to = year_to, year_from
    try:
        rating = float(query.get("rating") or 0)
    except (TypeError, ValueError):
        rating = 0.0
    rating = min(10.0, max(0.0, rating))
    sort = query.get("sort") or "popularity"
    if sort not in SORTS:
        sort = "popularity"
    try:
        page = int(query.get("page") or 1)
    except (TypeError, ValueError):
        page = 1
    page = min(MAX_PAGE, max(1, page))
    return {
        "type": media_type,
        "genres": genres,
        "year_from": year_from,
        "year_to": year_to,
        "rating": rating,
        "sort": sort,
        "dub_only": query.get("dub") == "1",
        "sub_only": query.get("sub") == "1",
        "query": str(query.get("q") or "").strip()[:80],
        "page": page,
    }


def tmdb_discover_params(kind, filters, page):
    """Map normalized filters to TMDB discover params for one kind.

    Returns None when the genre selection cannot match this kind at all.
    ``vote_average.gte`` is TMDB's own vote average (labelled as such in
    the UI); a small ``vote_count.gte`` floor keeps one-vote 10.0 titles
    out of rating-filtered/sorted results.
    """
    genres = translate_genres(filters["genres"], kind)
    if genres is None:
        return None
    date_field = "primary_release_date" if kind == "movie" else "first_air_date"
    sort_map = {
        "popularity": "popularity.desc",
        "date": "%s.desc" % date_field,
        "rating": "vote_average.desc",
        "name": "original_title.asc" if kind == "movie" else "name.asc",
    }
    params = {
        "include_adult": "false",
        "page": page,
        "sort_by": sort_map[filters["sort"]],
    }
    if genres:
        # Comma = AND on TMDB: every selected genre must be present.
        params["with_genres"] = ",".join(str(g) for g in genres)
    if filters["year_from"]:
        params[date_field + ".gte"] = "%d-01-01" % filters["year_from"]
    if filters["year_to"]:
        params[date_field + ".lte"] = "%d-12-31" % filters["year_to"]
    if filters["rating"] > 0:
        params["vote_average.gte"] = ("%g" % filters["rating"])
        params["vote_count.gte"] = "10"
    elif filters["sort"] == "rating":
        params["vote_count.gte"] = "100"
    return params


def _item_year(item):
    date = item.get("releaseDate") or item.get("firstAirDate") or ""
    match = re.match(r"(\d{4})", str(date))
    return int(match.group(1)) if match else None


def _sort_items(items, sort):
    if sort == "rating":
        key = lambda i: (-(i.get("rating") or 0), -(i.get("votes") or 0))
    elif sort == "date":
        key = lambda i: (i.get("releaseDate") or i.get("firstAirDate") or "")
        return sorted(items, key=key, reverse=True)
    elif sort == "name":
        key = lambda i: (i.get("originalTitle") or i.get("title") or "").casefold()
        return sorted(items, key=key)
    else:
        key = lambda i: (-(i.get("popularity") or 0), -(i.get("votes") or 0))
    return sorted(items, key=key)


def apply_filters_to_items(items, filters):
    """Genre/year/rating/sort over already-normalized items (search pool).

    Genre matching uses the same per-kind translation as discover, so a
    canonical Action selection matches TV 10759 titles too.
    """
    kept = []
    for item in items:
        kind = item.get("mediaType") or "movie"
        wanted = translate_genres(filters["genres"], kind)
        if wanted is None:
            continue
        have = set(item.get("genreIds") or [])
        if wanted and not set(wanted).issubset(have):
            continue
        year = _item_year(item)
        if filters["year_from"] and (year is None or year < filters["year_from"]):
            continue
        if filters["year_to"] and (year is None or year > filters["year_to"]):
            continue
        if filters["rating"] > 0 and (item.get("rating") or 0) < filters["rating"]:
            continue
        kept.append(item)
    return _sort_items(kept, filters["sort"])


def _fetch_kind_page(kind, filters, page):
    params = tmdb_discover_params(kind, filters, page)
    if params is None:
        return [], 0, 0
    extra = "advdisc_%s_%s" % (
        kind,
        re.sub(r"[^a-zA-Z0-9_.-]", "_", urllib.parse.urlencode(sorted(params.items())))[:120],
    )
    data = localized_collection("/discover/%s" % kind, params, cache_ttl=1800,
                                cache_key_extra=extra)
    norm = norm_movie if kind == "movie" else norm_tv_show
    items = [norm(item) for item in (data.get("results") or [])]
    return items, int(data.get("total_pages") or 0), int(data.get("total_results") or 0)


def _candidate_pool(filters):
    """(items, total_pages, total_results) before dub/sub filtering."""
    if len(filters["query"]) >= 2:
        found = search_multi(filters["query"], filters["type"])
        items = apply_filters_to_items(found.get("items") or [], filters)
        return items, 1, len(items)
    kinds = ["movie", "tv"] if filters["type"] == "all" else [filters["type"]]
    availability_filter = filters["dub_only"] or filters["sub_only"]
    if not availability_filter:
        items, total_pages, total_results = [], 0, 0
        for kind in kinds:
            kind_items, kind_pages, kind_total = _fetch_kind_page(kind, filters, filters["page"])
            items.extend(kind_items)
            total_pages = max(total_pages, kind_pages)
            total_results += kind_total
        if len(kinds) > 1:
            items = _sort_items(items, filters["sort"])
        return items, min(total_pages, MAX_PAGE), total_results
    # Bounded pool: POOL_TMDB_PAGES TMDB pages per kind, capped overall.
    per_kind_cap = POOL_MAX_CANDIDATES // len(kinds)
    first_page = (filters["page"] - 1) * POOL_TMDB_PAGES + 1
    items, total_pages, total_results = [], 0, 0
    for kind in kinds:
        kind_items = []
        for offset in range(POOL_TMDB_PAGES):
            page_items, kind_pages, kind_total = _fetch_kind_page(
                kind, filters, first_page + offset)
            kind_items.extend(page_items)
            total_pages = max(total_pages, kind_pages)
            total_results += kind_total if offset == 0 else 0
            if len(kind_items) >= per_kind_cap or not page_items:
                break
        items.extend(kind_items[:per_kind_cap])
    if len(kinds) > 1:
        items = _sort_items(items, filters["sort"])
    pool_pages = -(-min(total_pages, MAX_PAGE * POOL_TMDB_PAGES) // POOL_TMDB_PAGES)
    return items[:POOL_MAX_CANDIDATES], max(pool_pages, 1), total_results


def _apply_availability_filter(items, filters, availability_fn):
    """(kept, partial, applied, checked) — see module docstring.

    Batched with early stop: a screenful of matches is enough, and the
    time budget bounds a cold CCloud pool. Unchecked tail candidates are
    simply not returned (the next pool page continues past them).
    """
    import time as _time

    deadline = _time.time() + AVAILABILITY_BUDGET_SECONDS
    kept, checked, errors, ok_checks = [], 0, 0, 0
    for start in range(0, len(items), AVAILABILITY_BATCH):
        if len(kept) >= TARGET_MATCHES:
            break
        batch = [item for item in items[start:start + AVAILABILITY_BATCH] if item.get("id")]
        if not batch:
            continue
        pairs = [(item.get("mediaType") or "movie", item.get("id")) for item in batch]
        remaining = deadline - _time.time()
        if remaining <= 0:
            errors += len(pairs)
            break
        pool = concurrent.futures.ThreadPoolExecutor(max_workers=1)
        try:
            future = pool.submit(availability_fn, pairs)
            result = future.result(timeout=remaining)
        except Exception:
            errors += len(pairs)
            break
        finally:
            # Never block the response on a timed-out check; the underlying
            # per-title cache writes still land for the next request.
            pool.shutdown(wait=False)
        checked += len(pairs)
        by_pair = {}
        for entry in result.get("items") or []:
            by_pair[(entry.get("type"), entry.get("tmdbId"))] = entry
            if entry.get("status") == "error":
                errors += 1
            else:
                ok_checks += 1
        for item in batch:
            entry = by_pair.get((item.get("mediaType") or "movie", item.get("id")))
            if not entry or entry.get("status") == "error":
                continue
            item = dict(item)
            item["availability"] = {"dub": bool(entry.get("dub")), "sub": bool(entry.get("sub"))}
            if filters["dub_only"] and not entry.get("dub"):
                continue
            if filters["sub_only"] and not entry.get("sub"):
                continue
            kept.append(item)
    if ok_checks == 0:
        # Nothing could be verified: return the pool unfiltered, flagged.
        return items, True, False, checked
    return kept, errors > 0, True, checked


def discover(filters, availability_fn=None):
    """Run normalized filters; returns the /api/discover payload."""
    items, total_pages, total_results = _candidate_pool(filters)
    payload = {
        "items": items,
        "page": filters["page"],
        "totalPages": total_pages,
        "totalResults": total_results,
        "partial": False,
        "availabilityFilterApplied": True,
        "poolChecked": 0,
    }
    if filters["dub_only"] or filters["sub_only"]:
        kept, partial, applied, checked = _apply_availability_filter(
            items, filters, availability_fn or get_availability)
        payload["items"] = kept
        payload["partial"] = partial
        payload["availabilityFilterApplied"] = applied
        payload["poolChecked"] = checked
    return payload
