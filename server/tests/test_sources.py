"""Tests for the CCloud + Torrentio source listing (no live network)."""

import os
import pathlib
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ.setdefault("SERIES_RADAR_HOME", tempfile.mkdtemp(prefix="series-radar-src-"))
os.environ.setdefault("TMDB_BEARER_TOKEN", "test-token")
os.environ.setdefault("CCLOUD_API_KEY", "test-key")
sys.path.insert(0, str(ROOT))

from series_radar import sources as src  # noqa: E402


MOVIE_SEARCH = {
    "posters": [
        {
            "id": 1,
            "title": "Dune Part Two",
            "year": 2024,
            "type": "movie",
            "sources": [
                {"quality": "1080 زیرنویس چسبیده", "url": "https://files.example/dune2.1080.mkv"},
                {"quality": "720 دوبله فارسی", "url": "https://files.example/dune2.720.dub.mkv"},
                {"quality": "تیزر", "url": "https://files.example/dune2.tizer.mp4"},
                {"quality": "1080 زیرنویس چسبیده", "url": "https://files.example/dune2.1080.mkv"},
            ],
        },
        {
            "id": 2,
            "title": "Dune",
            "year": 2021,
            "type": "movie",
            "sources": [{"quality": "1080", "url": "https://files.example/dune1.mkv"}],
        },
        {
            "id": 3,
            "title": "Something Else Entirely",
            "year": 2024,
            "type": "movie",
            "sources": [{"quality": "1080", "url": "https://files.example/other.mkv"}],
        },
    ]
}


def test_ccloud_movie_matches_title_year_and_sorts_quality():
    items = src.ccloud_items("Dune: Part Two", 2024, "movie", fetch=lambda path: MOVIE_SEARCH)
    assert [item["quality"] for item in items] == ["1080p", "720p"]
    assert items[0]["kind"] == "softsub"
    assert items[1]["kind"] == "dub"
    # Trailer dropped, duplicate URL deduped, wrong title never reached.
    assert len(items) == 2


def test_ccloud_rejects_weak_matches():
    items = src.ccloud_items("Nonexistent Title", 2024, "movie", fetch=lambda path: MOVIE_SEARCH)
    assert items == []


SERIES_SEARCH = {
    "posters": [
        {
            "id": 9,
            "title": "Severance",
            "year": 2022,
            "type": "serie",
            "sources": [
                {"quality": "1080 زیرنویس", "url": "https://files.example/Severance.S01E01.1080.mkv"},
                {"quality": "1080 زیرنویس", "url": "https://files.example/Severance.S01E02.1080.mkv"},
                {"quality": "720 دوبله", "url": "https://files.example/Severance.S02E01.720.mkv"},
            ],
        }
    ]
}


def test_ccloud_series_filters_episode_files():
    items = src.ccloud_items("Severance", 2022, "tv", 1, 2, fetch=lambda path: SERIES_SEARCH)
    assert len(items) == 1
    assert items[0]["filename"] == "Severance.S01E02.1080.mkv"


def test_ccloud_series_season_index_fallback():
    search = {
        "posters": [
            {"id": 9, "title": "Severance", "year": 2022, "type": "serie", "sources": []}
        ]
    }
    seasons = [
        {
            "title": "فصل دوم 1080 زیرنویس",
            "episodes": [
                {"title": "قسمت 1", "sources": [{"url": "https://files.example/s2e1.mkv"}]},
                {"title": "قسمت 2", "sources": [{"url": "https://files.example/s2e2.mkv"}]},
            ],
        }
    ]

    def fetch(path):
        return search if "/api/search/" in path else seasons

    items = src.ccloud_items("Severance", 2022, "tv", 2, 2, fetch=fetch)
    assert len(items) == 1
    assert items[0]["filename"] == "s2e2.mkv"
    assert items[0]["quality"] == "1080p"
    assert items[0]["kind"] == "softsub"


def test_season_number_from_persian_title():
    assert src.season_number_from_title("فصل اول 720") == 1
    assert src.season_number_from_title("فصل یازدهم 1080") == 11
    assert src.season_number_from_title("Season 3") == 3


TORRENTIO = {
    "streams": [
        {
            "name": "Torrentio\n720p",
            "title": "Dune.Part.Two.2024.720p.WEB-DL\n👤 40 💾 1.2 GB ⚙️ YTS",
            "infoHash": "aaaa1111",
            "fileIdx": 0,
            "behaviorHints": {"filename": "Dune.Part.Two.2024.720p.mkv"},
            "sources": ["tracker:udp://tracker.example:1337/announce", "dht:aaaa1111"],
        },
        {
            "name": "Torrentio\n1080p",
            "title": "Dune.Part.Two.2024.1080p.BluRay\n👤 900 💾 8.5 GB ⚙️ RARBG",
            "infoHash": "bbbb2222",
            "fileIdx": 2,
        },
        {"name": "Torrentio", "title": "broken", "url": "https://x.example/health"},
    ]
}


def test_torrentio_parses_and_builds_magnet():
    items = src.torrentio_items("tt15239678", "movie", fetch=lambda url: TORRENTIO)
    assert [item["quality"] for item in items] == ["1080p", "720p"]
    top, second = items
    assert top["seeders"] == 900
    assert top["size"] == "8.5GB"
    assert top["provider"] == "RARBG"
    assert top["magnet"].startswith("magnet:?xt=urn:btih:bbbb2222")
    assert "so=2" in top["magnet"]
    assert "tr=udp%3A%2F%2Ftracker.example%3A1337%2Fannounce" in second["magnet"]
    assert "dn=Dune.Part.Two.2024.720p.mkv" in second["magnet"]


def test_torrentio_series_stream_id():
    seen = {}

    def fetch(url):
        seen["url"] = url
        return {"streams": []}

    assert src.torrentio_items("tt11280740", "tv", 2, 3, fetch=fetch) == []
    assert seen["url"].endswith("/stream/series/tt11280740:2:3.json")


def test_build_magnet_without_hash_is_empty():
    assert src.build_magnet("") == ""


def test_get_sources_degrades_per_source(monkeypatch):
    monkeypatch.setattr(
        src, "_resolve_title",
        lambda media_type, tmdb_id: {
            "title": "Dune: Part Two", "displayTitle": "Dune: Part Two",
            "year": 2024, "imdbId": "tt15239678",
        },
    )
    monkeypatch.setattr(src, "cache_get", lambda key, ttl: None)
    monkeypatch.setattr(src, "cache_put", lambda key, data: None)

    def boom(*args, **kwargs):
        raise RuntimeError("mirror down")

    monkeypatch.setattr(src, "ccloud_items", boom)
    monkeypatch.setattr(
        src, "torrentio_items",
        lambda *args, **kwargs: [{"quality": "1080p", "magnet": "magnet:?xt=urn:btih:x"}],
    )
    payload = src.get_sources("movie", 693134)
    assert payload["ccloud"]["status"] == "error"
    assert payload["torrentio"]["status"] == "ok"
    assert payload["imdbId"] == "tt15239678"

# --- batch availability ---------------------------------------------------

def test_parse_availability_items_validates_dedupes_and_caps():
    raw = "tv:95396, movie:693134,tv:95396,bogus,tv:0,tv:-1,person:5,movie:abc,"
    assert src.parse_availability_items(raw) == [("tv", 95396), ("movie", 693134)]
    many = ",".join("tv:%d" % i for i in range(1, 200))
    assert len(src.parse_availability_items(many)) == src.AVAILABILITY_MAX_ITEMS
    assert src.parse_availability_items("") == []
    assert src.parse_availability_items(None) == []


def test_ccloud_availability_movie_kinds():
    found = src.ccloud_availability(
        "Dune: Part Two", 2024, "movie", fetch=lambda path: MOVIE_SEARCH)
    assert found == {"dub": True, "sub": True, "latestDub": False, "latestSub": False}


def test_ccloud_availability_series_title_level_vs_latest_episode():
    # S1 is subbed, S2E1 is dubbed: title-level has both, the latest aired
    # episode (S2E1) only dub, and an unaired-in-catalogue episode neither.
    found = src.ccloud_availability(
        "Severance", 2022, "tv", {"season": 2, "episode": 1},
        fetch=lambda path: SERIES_SEARCH)
    assert found["dub"] is True and found["sub"] is True
    assert found["latestDub"] is True and found["latestSub"] is False
    missing = src.ccloud_availability(
        "Severance", 2022, "tv", {"season": 2, "episode": 9},
        fetch=lambda path: SERIES_SEARCH)
    assert missing["latestDub"] is False and missing["latestSub"] is False
    assert missing["dub"] is True  # badge stays while the episode is pending


def test_ccloud_availability_season_index_layout():
    search = {"posters": [{"id": 9, "title": "Severance", "year": 2022,
                           "type": "serie", "sources": []}]}
    seasons = [
        {"title": "فصل دوم 1080 زیرنویس",
         "episodes": [{"title": "قسمت 1",
                       "sources": [{"url": "https://files.example/s2e1.mkv"}]}]},
        {"title": "فصل دوم 720 دوبله",
         "episodes": [{"title": "قسمت 1",
                       "sources": [{"url": "https://files.example/s2e1.dub.mkv"}]}]},
    ]

    def fetch(path):
        return search if "/api/search/" in path else seasons

    found = src.ccloud_availability(
        "Severance", 2022, "tv", {"season": 2, "episode": 1}, fetch=fetch)
    assert found["dub"] is True and found["sub"] is True
    assert found["latestSub"] is True


def test_ccloud_availability_latest_episode_kinds_imply_title_badges():
    # Flat files are dub-only; the season index also has the subbed latest
    # episode. The title-level badge must not contradict the episode answer.
    search = {"posters": [{"id": 9, "title": "Severance", "year": 2022,
                           "type": "serie",
                           "sources": [{"quality": "720 دوبله",
                                        "url": "https://files.example/Severance.S02E01.720.mkv"}]}]}
    seasons = [{"title": "فصل دوم 1080 زیرنویس",
                "episodes": [{"title": "قسمت 1",
                              "sources": [{"url": "https://files.example/s2e1.mkv"}]}]}]

    def fetch(path):
        return search if "/api/search/" in path else seasons

    found = src.ccloud_availability(
        "Severance", 2022, "tv", {"season": 2, "episode": 1}, fetch=fetch)
    assert found == {"dub": True, "sub": True, "latestDub": True, "latestSub": True}


def test_ccloud_availability_no_match_is_negative_not_error():
    found = src.ccloud_availability(
        "Nonexistent Title", 2024, "movie", fetch=lambda path: MOVIE_SEARCH)
    assert found == {"dub": False, "sub": False, "latestDub": False, "latestSub": False}


def _availability_stubs(monkeypatch, store):
    monkeypatch.setattr(src, "cache_get", lambda key, ttl: store.get(key))
    monkeypatch.setattr(src, "cache_put", lambda key, data: store.__setitem__(key, data))
    monkeypatch.setattr(
        src, "_resolve_title",
        lambda media_type, tmdb_id: {
            "title": "Severance", "displayTitle": "Severance", "year": 2022,
            "imdbId": "tt11280740",
            "latestEpisode": {"season": 2, "episode": 1, "airDate": "2025-01-17"},
        })


def test_get_availability_caches_and_preserves_order(monkeypatch):
    store = {}
    _availability_stubs(monkeypatch, store)
    calls = []

    def fake_availability(title, year, media_type, latest=None, fetch=None):
        calls.append((title, media_type))
        return {"dub": True, "sub": False, "latestDub": True, "latestSub": False}

    monkeypatch.setattr(src, "ccloud_availability", fake_availability)
    payload = src.get_availability([("tv", 95396), ("movie", 693134), ("tv", 95396)])
    assert [(i["type"], i["tmdbId"]) for i in payload["items"]] == [
        ("tv", 95396), ("movie", 693134)]
    item = payload["items"][0]
    assert item["status"] == "ok" and item["dub"] is True and item["sub"] is False
    assert item["latestEpisode"] == {
        "season": 2, "episode": 1, "airDate": "2025-01-17",
        "dub": True, "sub": False}
    assert item["checkedAt"].endswith("Z")
    # Second call is served from the per-item cache: no new CCloud checks.
    again = src.get_availability([("tv", 95396), ("movie", 693134)])
    assert again == payload
    assert len(calls) == 2


def test_get_availability_ccloud_down_degrades_per_item(monkeypatch):
    store = {}
    _availability_stubs(monkeypatch, store)

    def boom(*args, **kwargs):
        raise RuntimeError("mirror down")

    monkeypatch.setattr(src, "ccloud_availability", boom)
    payload = src.get_availability([("tv", 95396)])
    item = payload["items"][0]
    assert item["status"] == "error"
    assert item["dub"] is False and item["sub"] is False
    assert item["latestEpisode"]["season"] == 2
    # Errors are cached only briefly, so recovery is picked up quickly.
    assert src._availability_ttl(item, item["checkedEpoch"]) == src.AVAILABILITY_ERROR_TTL


def test_availability_ttl_policy():
    now = 1_800_000_000.0  # 2027-01-15 UTC
    positive = {"status": "ok", "dub": True, "sub": False, "latestEpisode": None}
    negative = {"status": "ok", "dub": False, "sub": False, "latestEpisode": None}
    assert src._availability_ttl(positive, now) == src.AVAILABILITY_POSITIVE_TTL
    assert src._availability_ttl(negative, now) == src.AVAILABILITY_NEGATIVE_TTL
    recent_pending = {
        "status": "ok", "dub": True, "sub": True,
        "latestEpisode": {"season": 3, "episode": 2, "airDate": "2027-01-14",
                          "dub": False, "sub": True},
    }
    assert src._availability_ttl(recent_pending, now) == src.AVAILABILITY_RECENT_TTL
    recent_done = {
        "status": "ok", "dub": True, "sub": True,
        "latestEpisode": {"season": 3, "episode": 2, "airDate": "2027-01-14",
                          "dub": True, "sub": True},
    }
    assert src._availability_ttl(recent_done, now) == src.AVAILABILITY_POSITIVE_TTL

