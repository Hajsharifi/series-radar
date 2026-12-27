"""Advanced discover filters: param mapping, dub/sub pool, degradation."""

import os
import pathlib
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ.setdefault("SERIES_RADAR_HOME", tempfile.mkdtemp(prefix="series-radar-disc-test-"))
os.environ.setdefault("TMDB_BEARER_TOKEN", "test-token")
os.environ.setdefault("SERIES_RADAR_CACHE", tempfile.mkdtemp(prefix="series-radar-disc-cache-"))
sys.path.insert(0, str(ROOT))

from series_radar import discover as disc  # noqa: E402


def _filters(**overrides):
    base = disc.parse_discover_params({})
    base.update(overrides)
    return base


def test_parse_params_normalizes_and_clamps():
    parsed = disc.parse_discover_params({
        "type": "bogus", "genres": "28,18,28,x,-1,35,80,99,53",
        "year_from": "2024", "year_to": "2015", "rating": "99",
        "sort": "nope", "dub": "1", "page": "999",
    })
    assert parsed["type"] == "all"
    assert parsed["genres"] == [28, 18, 35, 80, 99]  # deduped, capped at 5
    assert (parsed["year_from"], parsed["year_to"]) == (2015, 2024)  # swapped
    assert parsed["rating"] == 10.0
    assert parsed["sort"] == "popularity"
    assert parsed["dub_only"] is True and parsed["sub_only"] is False
    assert parsed["page"] == disc.MAX_PAGE


def test_tmdb_param_mapping_movie_and_tv():
    filters = _filters(genres=[28, 18], year_from=2015, year_to=2024,
                       rating=7.5, sort="rating")
    movie = disc.tmdb_discover_params("movie", filters, 2)
    assert movie["with_genres"] == "28,18"
    assert movie["primary_release_date.gte"] == "2015-01-01"
    assert movie["primary_release_date.lte"] == "2024-12-31"
    assert movie["vote_average.gte"] == "7.5"
    assert movie["sort_by"] == "vote_average.desc"
    assert movie["page"] == 2
    tv = disc.tmdb_discover_params("tv", filters, 1)
    # Action 28 translates to the TV taxonomy; dates use first_air_date.
    assert tv["with_genres"] == "10759,18"
    assert tv["first_air_date.gte"] == "2015-01-01"
    assert "primary_release_date.gte" not in tv


def test_tmdb_param_mapping_sort_variants_and_untranslatable_genre():
    assert disc.tmdb_discover_params("movie", _filters(sort="name"), 1)["sort_by"] == "original_title.asc"
    assert disc.tmdb_discover_params("tv", _filters(sort="name"), 1)["sort_by"] == "name.asc"
    assert disc.tmdb_discover_params("tv", _filters(sort="date"), 1)["sort_by"] == "first_air_date.desc"
    # Romance (10749) has no TV genre: TV kind is excluded, not unfiltered.
    assert disc.tmdb_discover_params("tv", _filters(genres=[10749]), 1) is None
    assert disc.tmdb_discover_params("movie", _filters(genres=[10749]), 1)["with_genres"] == "10749"
    # TV-side selection translates back for movies.
    assert disc.tmdb_discover_params("movie", _filters(genres=[10759]), 1)["with_genres"] == "28"


def _item(item_id, kind="movie", genres=(28,), year=2020, rating=8.0, popularity=10):
    return {
        "id": item_id, "mediaType": kind, "title": "T%d" % item_id,
        "originalTitle": "T%d" % item_id, "genreIds": list(genres),
        "releaseDate": "%d-05-01" % year if kind == "movie" else None,
        "firstAirDate": "%d-05-01" % year if kind == "tv" else None,
        "rating": rating, "votes": 100, "popularity": popularity,
    }


def test_apply_filters_to_search_pool():
    items = [
        _item(1, genres=(28, 18), year=2020, rating=8.5),
        _item(2, genres=(28,), year=2020, rating=9.0),
        _item(3, kind="tv", genres=(10759, 18), year=2021, rating=8.0),
        _item(4, genres=(28, 18), year=1999, rating=9.5),
        _item(5, genres=(28, 18), year=2022, rating=6.0),
    ]
    filters = _filters(genres=[28, 18], year_from=2015, rating=7.0, sort="rating")
    kept = disc.apply_filters_to_items(items, filters)
    assert [i["id"] for i in kept] == [1, 3]


def _availability(mapping):
    def fake(pairs):
        return {"items": [
            {"type": kind, "tmdbId": item_id,
             "status": mapping.get((kind, item_id), {}).get("status", "ok"),
             "dub": mapping.get((kind, item_id), {}).get("dub", False),
             "sub": mapping.get((kind, item_id), {}).get("sub", False)}
            for kind, item_id in pairs
        ]}
    return fake


def test_dub_only_pool_filtering(monkeypatch):
    pool = [_item(i) for i in range(1, 7)]
    monkeypatch.setattr(disc, "_candidate_pool", lambda f: (pool, 3, 100))
    fake = _availability({
        ("movie", 2): {"dub": True},
        ("movie", 4): {"dub": True, "sub": True},
        ("movie", 5): {"sub": True},
    })
    payload = disc.discover(_filters(dub_only=True), availability_fn=fake)
    assert [i["id"] for i in payload["items"]] == [2, 4]
    assert all(i["availability"]["dub"] for i in payload["items"])
    assert payload["poolChecked"] == 6
    assert payload["partial"] is False
    assert payload["availabilityFilterApplied"] is True

    payload = disc.discover(_filters(sub_only=True), availability_fn=fake)
    assert [i["id"] for i in payload["items"]] == [4, 5]


def test_dub_only_partial_and_total_failure_degrade(monkeypatch):
    pool = [_item(i) for i in range(1, 5)]
    monkeypatch.setattr(disc, "_candidate_pool", lambda f: (pool, 1, 4))
    fake = _availability({
        ("movie", 1): {"dub": True},
        ("movie", 2): {"status": "error"},
    })
    payload = disc.discover(_filters(dub_only=True), availability_fn=fake)
    assert [i["id"] for i in payload["items"]] == [1]  # unknown excluded
    assert payload["partial"] is True
    assert payload["availabilityFilterApplied"] is True

    def boom(pairs):
        raise RuntimeError("ccloud down")

    payload = disc.discover(_filters(dub_only=True), availability_fn=boom)
    assert [i["id"] for i in payload["items"]] == [1, 2, 3, 4]  # unfiltered
    assert payload["partial"] is True
    assert payload["availabilityFilterApplied"] is False


def test_dub_only_timeout_degrades_without_blocking(monkeypatch):
    pool = [_item(1), _item(2)]
    monkeypatch.setattr(disc, "_candidate_pool", lambda f: (pool, 1, 2))
    monkeypatch.setattr(disc, "AVAILABILITY_BUDGET_SECONDS", 0.05)

    def slow(pairs):
        time.sleep(0.4)
        return {"items": []}

    started = time.time()
    payload = disc.discover(_filters(dub_only=True), availability_fn=slow)
    assert time.time() - started < 0.35
    assert payload["availabilityFilterApplied"] is False
    assert payload["partial"] is True


def test_candidate_pool_is_bounded(monkeypatch):
    calls = []

    def fake_page(kind, filters, page):
        calls.append((kind, page))
        return [_item(page * 100 + i, kind=kind) for i in range(20)], 500, 10000

    monkeypatch.setattr(disc, "_fetch_kind_page", fake_page)
    items, total_pages, _ = disc._candidate_pool(_filters(type="movie", dub_only=True))
    assert len(items) == disc.POOL_MAX_CANDIDATES
    assert len(calls) == disc.POOL_TMDB_PAGES
    assert total_pages == disc.MAX_PAGE  # pool pages capped

    calls.clear()
    items, _, _ = disc._candidate_pool(_filters(type="all", dub_only=True, page=2))
    assert len(items) == disc.POOL_MAX_CANDIDATES
    # Page 2 of the pool starts at TMDB page 4 for each kind.
    assert min(page for _, page in calls) == 4


def test_similar_falls_back_to_similar_endpoint(monkeypatch):
    from series_radar import tmdb

    seen = []

    def fake_collection(path, params, cache_ttl=1800, cache_key_extra=""):
        seen.append(path)
        if path.endswith("/recommendations"):
            return {"results": []}
        return {"results": [
            {"id": 10, "title": "Self"},  # excluded: the title itself
            {"id": 11, "title": "A", "vote_average": 8.0},
            {"id": 11, "title": "A dup"},
            {"id": 12, "title": "B"},
        ]}

    monkeypatch.setattr(tmdb, "localized_collection", fake_collection)
    items = tmdb.similar_items("movie", 10)
    assert seen == ["/movie/10/recommendations", "/movie/10/similar"]
    assert [i["id"] for i in items] == [11, 12]


def test_dub_only_stops_early_after_target_matches(monkeypatch):
    pool = [_item(i) for i in range(1, 61)]
    monkeypatch.setattr(disc, "_candidate_pool", lambda f: (pool, 3, 100))
    checked_pairs = []

    def fake(pairs):
        checked_pairs.extend(pairs)
        return {"items": [
            {"type": kind, "tmdbId": item_id, "status": "ok", "dub": True, "sub": False}
            for kind, item_id in pairs
        ]}

    payload = disc.discover(_filters(dub_only=True), availability_fn=fake)
    # Two batches of 12 reach the 20-match target; the rest stays unchecked.
    assert payload["poolChecked"] == 24
    assert len(checked_pairs) == 24
    assert len(payload["items"]) == 24
    assert payload["partial"] is False
