"""HTTP-level smoke tests for the Series Radar API handler.

All upstream/network functions are stubbed, so these tests exercise the
handler's routing and path parsing without touching TMDB or the network.
"""

import http.server
import json
import os
import pathlib
import socket
import sys
import tempfile
import threading
import urllib.error
import urllib.request

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ.setdefault("SERIES_RADAR_HOME", tempfile.mkdtemp(prefix="series-radar-handler-test-"))
os.environ.setdefault("TMDB_BEARER_TOKEN", "test-token")
os.environ.setdefault("OMDB_API_KEY", "")
os.environ.setdefault("SERIES_RADAR_CACHE", tempfile.mkdtemp(prefix="series-radar-handler-cache-"))
sys.path.insert(0, str(ROOT))

import importlib.util  # noqa: E402

spec = importlib.util.spec_from_file_location("series_radar_server", ROOT / "server.py")
server = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(server)

handler_mod = sys.modules["series_radar.handler"]

# --- stubs ---------------------------------------------------------------

def _fake_localized_collection(path, params=None, **kwargs):
    return {"results": [{"id": 1, "title": "Test", "poster_path": "/p.jpg",
                        "release_date": "2026-01-01", "vote_average": 7.0,
                        "vote_count": 10, "popularity": 1.0,
                        "original_language": "en", "genre_ids": [], "genres": []}],
            "total_pages": 1}

def _fake_tmdb_get(path, params=None, **kwargs):
    return {}

def _fake_fetch_json(url, **kwargs):
    return {}

def _fake_cache_get(key, ttl):
    return None

def _fake_cache_put(key, data):
    return None

def _fake_cache_stats():
    return 0, 0

def _fake_cache_health():
    return {"ok": True, "path": os.environ["SERIES_RADAR_CACHE"]}

def _fake_ensure_cache_dir():
    return os.environ["SERIES_RADAR_CACHE"]

def _noop(*args, **kwargs):
    return None

def _list():
    return []

def _payload():
    return {"items": [], "total_pages": 1}

def _person(pid, force=False):
    return {"id": pid, "name": "Test Person"}

def _box_office(year=None, force=False):
    return {"items": [], "year": year}

def _match(keys, force=False):
    return []

def _search_multi(text, media_type="all"):
    return {"items": [], "suggestion": None, "queries": []}

def _fetch_upcoming(*args, **kwargs):
    return []

def _enrich_tv_meta(shows, include_omdb=True):
    return shows


def _patch_module(mod):
    for attr, val in (("localized_collection", _fake_localized_collection),
                      ("tmdb_get", _fake_tmdb_get),
                      ("fetch_json", _fake_fetch_json),
                      ("cache_get", _fake_cache_get),
                      ("cache_put", _fake_cache_put),
                      ("cache_stats", _fake_cache_stats),
                      ("cache_health", _fake_cache_health),
                      ("ensure_cache_dir", _fake_ensure_cache_dir),
                      ("omdb_fetch", lambda *a, **k: {})):
        setattr(mod, attr, val)


def _apply_stubs():
    handler_mod.localized_collection = _fake_localized_collection
    handler_mod.tmdb_get = _fake_tmdb_get
    handler_mod.fetch_json = _fake_fetch_json
    handler_mod.cache_get = _fake_cache_get
    handler_mod.cache_put = _fake_cache_put
    handler_mod.cache_stats = _fake_cache_stats
    handler_mod.cache_health = _fake_cache_health
    handler_mod.ensure_cache_dir = _fake_ensure_cache_dir
    handler_mod.enrich_tv_meta = _enrich_tv_meta
    handler_mod.fetch_upcoming_tv = _fetch_upcoming
    handler_mod.box_office = _box_office
    handler_mod.person_detail = _person
    handler_mod.match_downloads = _match
    handler_mod.search_multi = _search_multi
    for fn_name in ("now_playing", "upcoming", "online_releases", "quality_waiting"):
        setattr(handler_mod, fn_name, lambda force=False: _payload())
    for mod_name in ("series_radar.http", "series_radar.cache", "series_radar.catalog",
                     "series_radar.tmdb", "series_radar.people", "series_radar.boxoffice",
                     "series_radar.downloads", "series_radar.omdb"):
        _patch_module(sys.modules[mod_name])
    # bind catalog-level functions on handler module too
    catalog_mod = sys.modules["series_radar.catalog"]
    for fn_name in ("now_playing", "upcoming", "online_releases", "quality_waiting", "search_multi"):
        setattr(catalog_mod, fn_name, getattr(handler_mod, fn_name))
    # patch similar_items is in tmdb; ensure localized_collection patched (done above)
    server_mod = sys.modules.get("series_radar")
    if server_mod is not None:
        _patch_module(server_mod)


@pytest.fixture(scope="module")
def api():
    # snapshot originals so we can restore them (avoid leaking stubs into
    # other test modules collected in the same process).
    tracked_modules = ["series_radar.handler", "series_radar.http", "series_radar.cache",
                       "series_radar.catalog", "series_radar.tmdb", "series_radar.people",
                       "series_radar.boxoffice", "series_radar.downloads",
                       "series_radar.omdb", "series_radar"]
    snapshot = {}
    for name in tracked_modules:
        mod = sys.modules.get(name)
        if mod is None:
            continue
        snapshot[name] = dict(mod.__dict__)
    _apply_stubs()
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
    port = httpd.server_port
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    base = "http://127.0.0.1:%d" % port
    yield base
    httpd.shutdown()
    httpd.server_close()
    for name, attrs in snapshot.items():
        mod = sys.modules.get(name)
        if mod is None:
            continue
        mod.__dict__.clear()
        mod.__dict__.update(attrs)


def _get(base, path):
    url = base + path
    try:
        with urllib.request.urlopen(url, timeout=10) as resp:
            body = resp.read()
            return resp.status, json.loads(body)
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read() or b"{}")


def test_health(api):
    status, data = _get(api, "/api/health")
    assert status == 200
    assert data.get("ok") is True
    assert data.get("tmdb") is True
    assert data.get("cache", {}).get("ok") is True


def test_health_is_503_when_cache_is_unavailable(api, monkeypatch):
    monkeypatch.setattr(handler_mod, "cache_health", lambda: {"ok": False, "path": "/missing/cache"})

    status, data = _get(api, "/api/health")

    assert status == 503
    assert data.get("ok") is False
    assert data.get("cache", {}).get("ok") is False
    assert "Traceback" not in str(data)


def test_health_does_not_leak_cache_probe_errors(api, monkeypatch):
    def broken_cache_health():
        raise RuntimeError("private cache failure")

    monkeypatch.setattr(handler_mod, "cache_health", broken_cache_health)

    status, data = _get(api, "/api/health")

    assert status == 503
    assert data.get("ok") is False
    assert "private cache failure" not in str(data)
    assert "Traceback" not in str(data)


def test_startup_repairs_cache_before_serving(monkeypatch):
    events = []

    def fake_ensure_cache_dir():
        events.append("ensure")
        return "/tmp/cache"

    class FakeServer:
        def __init__(self, address, handler):
            events.append("serve")

        def serve_forever(self):
            events.append("traffic")

    monkeypatch.setattr(handler_mod, "ensure_cache_dir", fake_ensure_cache_dir)
    monkeypatch.setattr(handler_mod, "prune_cache", lambda force=False: 0)
    monkeypatch.setattr(handler_mod, "start_warmer", lambda: None)
    monkeypatch.setattr(handler_mod, "start_showcase_warmer", lambda: None)
    monkeypatch.setattr(handler_mod, "ThreadingHTTPServer", FakeServer)

    handler_mod.main()

    assert events.index("ensure") < events.index("serve")


def test_startup_still_serves_when_cache_repair_fails(monkeypatch):
    events = []

    def failing_ensure_cache_dir():
        events.append("ensure-failed")
        raise OSError("cache unavailable")

    class FakeServer:
        def __init__(self, address, handler):
            events.append("serve")

        def serve_forever(self):
            events.append("traffic")

    monkeypatch.setattr(handler_mod, "ensure_cache_dir", failing_ensure_cache_dir)
    monkeypatch.setattr(handler_mod, "prune_cache", lambda force=False: 0)
    monkeypatch.setattr(handler_mod, "start_warmer", lambda: None)
    monkeypatch.setattr(handler_mod, "start_showcase_warmer", lambda: None)
    monkeypatch.setattr(handler_mod, "ThreadingHTTPServer", FakeServer)

    handler_mod.main()

    assert events == ["ensure-failed", "serve", "traffic"]


def test_metrics(api):
    status, data = _get(api, "/api/metrics")
    assert status == 200
    assert "requests" in data or "total" in data or isinstance(data, dict)


def _get_with_headers(base, path, headers):
    request = urllib.request.Request(base + path, headers=headers)
    with urllib.request.urlopen(request, timeout=10) as resp:
        return resp.status, dict(resp.headers)


def test_cors_allows_known_origins_only(api):
    status, headers = _get_with_headers(api, "/api/health", {"Origin": "https://radar.hajsharifi.online"})
    assert status == 200
    assert headers.get("Access-Control-Allow-Origin") == "https://radar.hajsharifi.online"

    status, headers = _get_with_headers(api, "/api/health", {"Origin": "https://evil.example"})
    assert status == 200
    assert "Access-Control-Allow-Origin" not in headers


def test_metrics_refuses_a_proxied_request_without_a_token(api):
    try:
        _get_with_headers(api, "/api/metrics", {"X-Forwarded-For": "203.0.113.7"})
    except urllib.error.HTTPError as exc:
        assert exc.code == 401
    else:  # pragma: no cover - the assertion above is the contract
        raise AssertionError("metrics must not be anonymously readable through the proxy")


def test_image_proxy_rejects_a_non_tmdb_path(api):
    status, data = _get(api, "/api/image?path=https://evil.example/x.jpg")
    assert status == 400
    assert data.get("error") == "bad image path"


def test_downloads_match(api):
    status, data = _get(api, "/api/downloads/match?keys=movie:1")
    assert status == 200
    assert "items" in data


def test_movies_now_playing(api):
    status, data = _get(api, "/api/movies/now-playing")
    assert status == 200


def test_movies_upcoming(api):
    status, data = _get(api, "/api/movies/upcoming")
    assert status == 200


def test_movies_online(api):
    status, data = _get(api, "/api/movies/online")
    assert status == 200


def test_movies_quality(api):
    status, data = _get(api, "/api/movies/quality")
    assert status == 200


def test_person(api):
    status, data = _get(api, "/api/person/1")
    assert status == 200


def test_movie_similar(api):
    status, data = _get(api, "/api/movie/1/similar")
    assert status == 200
    assert "items" in data or isinstance(data, (list, dict))


def test_movie_detail(api):
    status, data = _get(api, "/api/movie/1")
    assert status == 200
    assert isinstance(data, dict)


def test_search_multi(api):
    status, data = _get(api, "/api/search/multi?q=test")
    assert status == 200


def test_movies_search(api):
    status, data = _get(api, "/api/movies/search?q=test")
    assert status == 200
    assert "items" in data


def test_boxoffice(api):
    status, data = _get(api, "/api/boxoffice")
    assert status == 200


def test_tv_popular(api):
    status, data = _get(api, "/api/tv/popular")
    assert status == 200
    assert "results" in data


def test_tv_top_rated(api):
    status, data = _get(api, "/api/tv/top_rated")
    assert status == 200
    assert "results" in data


def test_tv_similar(api):
    status, data = _get(api, "/api/tv/1/similar")
    assert status == 200


def test_tv_upcoming(api):
    status, data = _get(api, "/api/tv/upcoming")
    assert status == 200
    assert "results" in data


def test_tv_detail(api):
    status, data = _get(api, "/api/tv/1")
    assert status == 200
    assert isinstance(data, dict)


def test_tv_episodes(api):
    status, data = _get(api, "/api/tv/1/episodes")
    assert status == 200
    assert "episodes" in data


def test_tv_on_the_air(api):
    status, data = _get(api, "/api/tv/on_the_air")
    assert status == 200
    assert "results" in data


def test_tv_airing_today(api):
    status, data = _get(api, "/api/tv/airing_today")
    assert status == 200
    assert "results" in data


def test_tv_search(api):
    status, data = _get(api, "/api/tv/search?q=test")
    assert status == 200
    assert "results" in data


def test_movies_discover(api):
    status, data = _get(api, "/api/movies/discover?sort_by=popularity.desc&page=1")
    assert status == 200
    assert "items" in data
    assert isinstance(data["items"], list)
    assert len(data["items"]) > 0


def test_tv_discover(api):
    status, data = _get(api, "/api/tv/discover?sort_by=popularity.desc&page=1")
    assert status == 200
    assert "results" in data
    assert "total_pages" in data


def test_not_found(api):
    status, data = _get(api, "/api/nope")
    assert status == 404

def test_availability_endpoint(api, monkeypatch):
    seen = {}

    def fake_get_availability(items):
        seen["items"] = items
        return {"items": [{"type": t, "tmdbId": i, "status": "ok",
                            "dub": True, "sub": False, "latestEpisode": None,
                            "checkedAt": "2026-12-27T00:00:00Z"}
                           for t, i in items]}

    monkeypatch.setattr(handler_mod, "get_availability", fake_get_availability)
    status, data = _get(api, "/api/availability?items=tv:95396,movie:693134,bogus")
    assert status == 200
    assert seen["items"] == [("tv", 95396), ("movie", 693134)]
    assert data["items"][0]["dub"] is True
    status, data = _get(api, "/api/availability")
    assert status == 400
    status, data = _get(api, "/api/availability?items=nope")
    assert status == 400


def test_subtitles_endpoints(api, monkeypatch):
    seen = {}

    def fake_get_subtitles(media_type, tmdb_id, season, episode,
                           release_hint="", force=False):
        seen["search"] = (media_type, tmdb_id, season, episode, release_hint)
        return {"status": "ok", "items": [{"id": "os:111"}]}

    def fake_get_subtitle_file(media_type, tmdb_id, season, episode, sub_id):
        seen["file"] = (media_type, tmdb_id, season, episode, sub_id)
        return "1\n00:00:01,000 --> 00:00:02,000\nسلام\n".encode("utf-8")

    monkeypatch.setattr(handler_mod, "get_subtitles", fake_get_subtitles)
    monkeypatch.setattr(handler_mod, "get_subtitle_file", fake_get_subtitle_file)
    status, data = _get(api, "/api/subtitles?type=tv&tmdb_id=95396&season=1&episode=2&release=X.1080p.mkv")
    assert status == 200
    assert seen["search"] == ("tv", 95396, 1, 2, "X.1080p.mkv")
    status, _ = _get(api, "/api/subtitles?type=bogus&tmdb_id=1")
    assert status == 400
    status, _ = _get(api, "/api/subtitles?type=movie&tmdb_id=abc")
    assert status == 400
    # File route serves raw SRT with safe headers; ids only, never URLs.
    url = api + "/api/subtitles/file.srt?type=movie&tmdb_id=693134&sub=os:111"
    with urllib.request.urlopen(url, timeout=10) as resp:
        assert resp.status == 200
        assert "application/x-subrip" in resp.headers["Content-Type"]
        assert resp.headers["X-Content-Type-Options"] == "nosniff"
        assert "سلام" in resp.read().decode("utf-8")
    assert seen["file"] == ("movie", 693134, 0, 0, "os:111")
    status, _ = _get(api, "/api/subtitles/file.srt?type=movie&tmdb_id=1&sub=https://evil.example/x")
    assert status == 400
