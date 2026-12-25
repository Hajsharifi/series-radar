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
