"""Tests for the Film2Media download-link adapter.

The fixtures are trimmed copies of real Film2Media pages (download boxes only),
so a markup change in the source is caught without any network access.
"""

import importlib.util
import pathlib
import tempfile
import os
import sys
import threading
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
FIXTURES = pathlib.Path(__file__).resolve().parent / "fixtures"
os.environ.setdefault("SERIES_RADAR_HOME", tempfile.mkdtemp(prefix="series-radar-dl-"))
os.environ.setdefault("TMDB_BEARER_TOKEN", "test-token")
sys.path.insert(0, str(ROOT))

from series_radar import downloads as dl  # noqa: E402
from series_radar import http as sr_http  # noqa: E402

import pytest  # noqa: E402

_REAL_F2M_BASES = dl.film2media_bases


@pytest.fixture(autouse=True)
def _stub_f2m_bases(monkeypatch):
    """No test may probe the real Film2Media domains; the daily-check
    tests below opt back into the real function with a fake probe."""
    monkeypatch.setattr(dl, "film2media_bases",
                        lambda now=None: (dl.SOURCE, dl.MIRROR))


MOVIE_PAGE = (FIXTURES / "movie-odyssey.html").read_text(encoding="utf-8")
SERIES_PAGE = (FIXTURES / "series-severance.html").read_text(encoding="utf-8")


def test_parse_key_accepts_only_stable_keys():
    assert dl.parse_key("movie:603692") == {"kind": "movie", "source": "tmdb", "id": 603692}
    assert dl.parse_key("series:tmdb:95396") == {"kind": "series", "source": "tmdb", "id": 95396}
    assert dl.parse_key("series:tvmaze:12345")["source"] == "tvmaze"
    for bad in ("movie:abc", "series:imdb:123", "movie:1:2", "http://x/1", ""):
        assert dl.parse_key(bad) is None


def test_fingerprint_ignores_volatile_query():
    a = "https://x.abrtech.top/p/S01E01.mkv?v=111"
    b = "https://x.abrtech.top/p/S01E01.mkv?v=999"
    assert dl.fingerprint(a) == dl.fingerprint(b)
    assert dl.fingerprint(a) != dl.fingerprint("https://x.abrtech.top/p/S01E02.mkv")


def test_movie_page_parses_every_quality_and_variant():
    groups = dl.parse_movie_page(MOVIE_PAGE)
    assert [group["kind"] for group in groups] == ["dubbled", "hardsub"]
    assert len(groups[0]["items"]) == 11
    assert len(groups[1]["items"]) == 12
    qualities = {item["quality"] for item in groups[0]["items"]}
    assert "BluRay 1080p" in qualities
    assert "BluRay 4K 2160p 10bit HDR" in qualities
    for item in groups[0]["items"]:
        assert item["links"]
        for link in item["links"]:
            assert link["url"].startswith("https://")
            assert link["filename"].endswith((".mkv", ".mka"))
            assert len(link["id"]) == 16
    note = groups[0]["items"][0]["note"]
    assert "IMAX" in note


def test_series_page_groups_episodes_by_season_and_quality():
    seasons = dl.parse_series_page(SERIES_PAGE)
    assert [season["number"] for season in seasons] == [1, 1, 2]
    first = seasons[0]["groups"][0]
    assert first["kind"] == "hardsub"
    assert len(first["episodes"]) == 27  # 9 episodes × 3 qualities
    assert {ep["quality"] for ep in first["episodes"]} == {
        "WEB-DL 1080p 10bit x265", "WEB-DL 480p", "WEB-DL 720p 10bit x265",
    }
    numbers = {ep["number"] for ep in first["episodes"]}
    assert numbers == set(range(1, 10))
    final = seasons[-1]["groups"][0]
    episode = next(ep for ep in final["episodes"] if ep["number"] == 10)
    assert "S02E10" in episode["links"][0]["filename"]


def test_matchers_reject_wrong_year_and_unrelated_titles():
    odyssey = {"url": "https://www.myf2ms.top/62388/the-odyssey-2026/", "title": "adiسه 2026 The Odyssey"}
    assert dl._matches_movie(odyssey, ["The Odyssey"], "2026")
    assert not dl._matches_movie(odyssey, ["The Odyssey"], "1997")
    old = {"url": "https://www.myf2ms.top/1501/the-odyssey-1997-farsi-dubbed/", "title": "The Odyssey"}
    assert dl._matches_movie(old, ["The Odyssey"], "1997")
    el_camino = {"url": "https://www.myf2ms.top/4492/breaking-bad-movie-2019/", "title": "Breaking Bad"}
    assert not dl._matches_movie(el_camino, ["Breaking Bad"], "2008")
    severance = {"url": "https://www.myf2ms.top/series/severance/", "title": "Severance"}
    assert dl._matches_series(severance, ["Severance"])
    assert not dl._matches_series(severance, ["The Last of Us"])


def test_resolve_key_returns_found_payload(monkeypatch):
    monkeypatch.setattr(dl, "metadata", lambda spec, refresh=False: {
        "title": "The Odyssey", "original": "The Odyssey", "year": "2026",
    })
    monkeypatch.setattr(dl, "_search", lambda kind, query, refresh=False: [
        {"url": "https://www.myf2ms.top/62388/the-odyssey-2026/", "title": "The Odyssey 2026",
         "id": 62388, "endpoint": "posts", "slug": "the-odyssey-2026"},
    ])
    monkeypatch.setattr(
        dl, "fetch_candidate_content",
        lambda candidate, kind, refresh=False, deadline=None: MOVIE_PAGE,
    )
    payload = dl.resolve_key("movie:603692")
    assert payload["status"] == "found"
    assert payload["source"]["url"].endswith("the-odyssey-2026/")
    assert len(payload["groups"]) == 2
    assert payload["checkedAt"].endswith("Z")


def test_source_errors_are_not_cached_as_missing(monkeypatch):
    key = "movie:12345"
    calls = []

    def boom(spec, refresh=False, deadline=None):
        calls.append(1)
        raise dl.SourceError("network down")

    monkeypatch.setattr(dl, "metadata", boom)
    first = dl.match_downloads([key])
    second = dl.match_downloads([key])
    assert first[0]["status"] == second[0]["status"] == "error"
    assert len(calls) == 2  # an error is retried on the next check


def test_none_results_are_cached_briefly(monkeypatch):
    key = "series:tmdb:999999"
    calls = []

    def meta(spec, refresh=False, deadline=None):
        calls.append(1)
        return {"title": "Missing Show", "original": "Missing Show", "year": "2020"}

    monkeypatch.setattr(dl, "metadata", meta)
    monkeypatch.setattr(dl, "_search", lambda *args, **kwargs: [])
    first = dl.match_downloads([key])
    second = dl.match_downloads([key])
    assert first[0]["status"] == second[0]["status"] == "none"
    assert len(calls) == 1


def test_movie_matcher_rejects_wrong_numbered_sequel():
    wrong = {
        "url": "https://www.myf2ms.top/10001/john-wick-chapter-3-parabellum/",
        "title": "John Wick: Chapter 3 – Parabellum",
    }
    right = {
        "url": "https://www.myf2ms.top/10002/john-wick-chapter-4/",
        "title": "John Wick: Chapter 4",
    }
    ambiguous = {
        "url": "https://www.myf2ms.top/10003/john-wick-chapter/",
        "title": "John Wick: Chapter",
    }

    assert not dl._matches_movie(wrong, ["John Wick: Chapter 4"], "2023")
    assert not dl._matches_movie(ambiguous, ["John Wick: Chapter 4"], "2023")
    assert dl._matches_movie(right, ["John Wick: Chapter 4"], "2023")


def test_movie_matcher_normalizes_word_numbers_and_ignores_decimal_noise():
    word_number = {
        "url": "https://www.myf2ms.top/10005/oceans-eight/",
        "title": "Ocean's Eight",
    }
    decimal_noise = {
        "url": "https://www.myf2ms.top/10006/fast-and-furious-6/",
        "title": "Fast & Furious 6 5.1",
    }

    assert dl._matches_movie(word_number, ["Ocean's 8"], "2018")
    assert dl._matches_movie(decimal_noise, ["Fast & Furious 6"], "2013")


def test_rest_search_tries_second_name_and_skips_unrelated(monkeypatch):
    match_url = "https://www.myf2ms.top/10002/john-wick-chapter-4/"
    queries = []
    fetched = []
    monkeypatch.setattr(dl, "metadata", lambda spec, refresh=False: {
        "title": "John Wick 4 (FA)",
        "original": "John Wick: Chapter 4",
        "year": "2023",
    })

    def rest(kind, query, refresh=False, deadline=None):
        queries.append(query)
        if query == "John Wick 4 (FA)":
            return [{"url": match_url, "title": "John Wick: Chapter 4",
                     "id": 10002, "endpoint": "posts", "slug": "john-wick-chapter-4"}]
        return [{"url": "https://www.myf2ms.top/10003/dune-part-two/", "title": "Dune: Part Two"}]

    def fetch_content(candidate, kind, refresh=False, deadline=None):
        fetched.append(candidate["url"])
        return MOVIE_PAGE

    monkeypatch.setattr(dl, "_search", rest)
    monkeypatch.setattr(dl, "fetch_candidate_content", fetch_content)

    payload = dl.resolve_key("movie:603692")

    assert payload["status"] == "found"
    assert payload["source"]["url"] == match_url
    assert queries == ["John Wick: Chapter 4", "John Wick 4 (FA)"]
    # The unrelated candidate's content is never fetched.
    assert fetched == [match_url]


def test_fetch_candidate_content_reads_wp_json(monkeypatch):
    import json as jsonmod

    seen = {}

    def fake_get(url, deadline=None):
        seen["url"] = url
        body = jsonmod.dumps({"content": {"rendered": "<p>boxes</p>"}}).encode()
        return 200, {}, body

    monkeypatch.setattr(dl, "_get", fake_get)
    monkeypatch.setattr(dl, "cache_get", lambda *args, **kwargs: None)
    monkeypatch.setattr(dl, "cache_put", lambda *args, **kwargs: None)
    candidate = {"url": "https://www.myf2ms.top/10002/john-wick-chapter-4/",
                 "id": 10002, "endpoint": "posts", "slug": "john-wick-chapter-4"}
    assert dl.fetch_candidate_content(candidate, "movie") == "<p>boxes</p>"
    assert "/wp-json/wp/v2/posts/10002" in seen["url"]


def test_empty_wp_content_marks_links_unavailable(monkeypatch):
    monkeypatch.setattr(dl, "metadata", lambda spec, refresh=False: {
        "title": "The Odyssey", "original": "The Odyssey", "year": "2026",
    })
    monkeypatch.setattr(dl, "_search", lambda kind, query, refresh=False: [
        {"url": "https://www.myf2ms.top/62388/the-odyssey-2026/", "title": "The Odyssey 2026",
         "id": 62388, "endpoint": "posts", "slug": "the-odyssey-2026"},
    ])
    monkeypatch.setattr(
        dl, "fetch_candidate_content",
        lambda candidate, kind, refresh=False, deadline=None: "",
    )
    payload = dl.resolve_key("movie:603692")
    assert payload["status"] == "found"
    assert payload["groups"] == []
    assert payload["linksUnavailable"] is True
    assert payload["source"]["mirrorUrl"] == (
        "https://www.daneshpaz.top/62388/the-odyssey-2026/")


def test_clean_search_query_strips_colon():
    assert dl._clean_search_query("Dune: Part Two") == "Dune Part Two"
    assert dl._mirror_url("https://www.myf2ms.top/1/x/") == (
        "https://www.daneshpaz.top/1/x/")


def test_matcher_cache_uses_v4_prefix(monkeypatch):
    stored = []
    monkeypatch.setattr(dl, "cache_get", lambda *args, **kwargs: None)
    monkeypatch.setattr(dl, "cache_put", lambda key, value: stored.append(key))
    monkeypatch.setattr(dl, "resolve_key", lambda key, refresh=False, **kwargs: {
        "key": key, "status": "found", "groups": [],
    })

    dl.match_downloads(["movie:603692"])

    assert stored == ["dl:v4:movie:603692"]


def test_found_result_is_cached(monkeypatch):
    key = "movie:603693"
    calls = []

    def resolve(key, refresh=False, **kwargs):
        calls.append(key)
        return {"key": key, "status": "found", "groups": []}

    monkeypatch.setattr(dl, "resolve_key", resolve)

    first = dl.match_downloads([key])
    second = dl.match_downloads([key])

    assert first[0]["status"] == second[0]["status"] == "found"
    assert calls == [key]


def test_pending_and_error_results_are_retried(monkeypatch):
    calls = {"pending": 0, "error": 0}
    status_by_key = {
        "movie:700001": "pending",
        "movie:700002": "error",
    }

    def resolve(key, refresh=False, **kwargs):
        status = status_by_key[key]
        calls[status] += 1
        return {"key": key, "status": status}

    monkeypatch.setattr(dl, "resolve_key", resolve)

    for key, status in status_by_key.items():
        first = dl.match_downloads([key])
        second = dl.match_downloads([key])
        assert first[0]["status"] == second[0]["status"] == status

    assert calls == {"pending": 2, "error": 2}


def test_batch_normalizes_deduplicates_and_limits_unique_keys(monkeypatch):
    def resolve(key, refresh=False, **kwargs):
        return {"key": key, "status": "none"}

    monkeypatch.setattr(dl, "resolve_key", resolve)
    keys = ["", None, " movie:1 ", "movie:1"]
    keys.extend("movie:%d" % number for number in range(2, 50))

    items = dl.match_downloads(keys)

    expected = ["movie:%d" % number for number in range(1, 41)]
    assert [item["key"] for item in items] == expected
    assert len({item["key"] for item in items}) == dl.MAX_KEYS


def test_completed_future_exception_is_isolated_per_key(monkeypatch):
    def resolve(key, refresh=False, **kwargs):
        if key == "movie:800001":
            raise RuntimeError("boom")
        return {"key": key, "status": "found", "groups": []}

    monkeypatch.setattr(dl, "resolve_key", resolve)

    items = dl.match_downloads(["movie:800001", "movie:800002"], refresh=True)
    by_key = {item["key"]: item for item in items}

    assert by_key["movie:800001"]["status"] == "error"
    assert "boom" in by_key["movie:800001"]["error"]
    assert by_key["movie:800002"]["status"] == "found"


def test_found_result_survives_cache_write_failure(monkeypatch):
    key = "movie:700003"
    monkeypatch.setattr(dl, "cache_get", lambda *args, **kwargs: None)
    monkeypatch.setattr(dl, "resolve_key", lambda key, refresh=False, **kwargs: {
        "key": key, "status": "found", "groups": [],
    })

    def failing_cache_put(key, value):
        raise FileNotFoundError("cache directory removed")

    monkeypatch.setattr(dl, "cache_put", failing_cache_put)

    items = dl.match_downloads([key], refresh=True)

    assert items[0]["status"] == "found"


def test_corrupt_cache_shape_is_ignored(monkeypatch):
    key = "movie:700004"
    calls = []

    def resolve(key, refresh=False, **kwargs):
        calls.append(key)
        return {"key": key, "status": "none"}

    monkeypatch.setattr(dl, "cache_get", lambda *args, **kwargs: ["not", "a", "payload"])
    monkeypatch.setattr(dl, "resolve_key", resolve)

    items = dl.match_downloads([key])

    assert items[0]["status"] == "none"
    assert calls == [key]


def test_cached_keys_survive_a_saturated_worker_pool(monkeypatch):
    release = threading.Event()
    started = []
    cache_reads = []
    cached = {
        "movie:%d" % n: {"key": "movie:%d" % n, "status": "found", "groups": [], "cachedAt": time.time()}
        for n in range(5, 9)
    }

    def slow_resolve(key, refresh=False, **kwargs):
        started.append(key)
        release.wait(1.0)
        return {"key": key, "status": "found", "groups": []}

    def fake_cache_get(key, ttl):
        cache_reads.append(key)
        value = cached.get(key[6:])
        return dict(value) if value else None

    monkeypatch.setattr(dl, "DOWNLOAD_DEADLINE_SEC", 0.05)
    monkeypatch.setattr(dl, "resolve_key", slow_resolve)
    monkeypatch.setattr(dl, "cache_get", fake_cache_get)
    monkeypatch.setattr(dl, "cache_put", lambda *args, **kwargs: None)

    try:
        items = dl.match_downloads(["movie:%d" % n for n in range(1, 9)])
    finally:
        release.set()

    by_key = {item["key"]: item for item in items}
    assert len(started) <= 4
    assert all(by_key["movie:%d" % n]["status"] == "found" for n in range(5, 9))
    assert "dl:v4:movie:5" in cache_reads


def test_match_downloads_returns_at_deadline_and_marks_unfinished_pending(monkeypatch):
    release = threading.Event()
    started = threading.Event()
    finished = threading.Event()

    def slow_resolve(key, refresh=False, **kwargs):
        started.set()
        try:
            release.wait(1.0)
            return {"key": key, "status": "found", "groups": []}
        finally:
            finished.set()

    monkeypatch.setattr(dl, "DOWNLOAD_DEADLINE_SEC", 0.03)
    monkeypatch.setattr(dl, "resolve_key", slow_resolve)

    started_at = time.monotonic()
    try:
        items = dl.match_downloads(["movie:900001"], refresh=True)
    finally:
        release.set()
    elapsed = time.monotonic() - started_at

    assert started.is_set()
    assert 0.02 <= elapsed < 0.3
    assert items[0]["status"] == "pending"
    assert finished.wait(1.0)


def test_metadata_uses_remaining_deadline_for_tmdb(monkeypatch):
    captured = {}

    def tmdb_get(path, params=None, cache_ttl=1800, cache_key_extra="", timeout=35):
        captured["timeout"] = timeout
        return {"title": "John Wick: Chapter 4", "release_date": "2023-05-24"}

    monkeypatch.setattr(dl, "tmdb_get", tmdb_get)
    monkeypatch.setattr(dl.time, "monotonic", lambda: 100.0)
    budget = 0.2
    deadline = 100.0 + budget

    dl.metadata({"kind": "movie", "source": "tmdb", "id": 603692}, deadline=deadline)

    assert abs(captured["timeout"] - budget) < 0.001


def test_source_request_uses_remaining_deadline_timeout(monkeypatch):
    captured = {}

    class Response:
        status = 200
        headers = {}

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return b"{}"

    def urlopen(request, timeout=None):
        captured["timeout"] = timeout
        return Response()

    monkeypatch.setattr(dl, "_throttled", lambda: None)
    monkeypatch.setattr(dl.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(dl.time, "monotonic", lambda: 200.0)
    budget = 0.2
    deadline = 200.0 + budget

    dl._get("https://www.myf2ms.top/example", deadline=deadline)

    assert abs(captured["timeout"] - budget) < 0.001


def test_throttle_sleeps_without_holding_http_lock(monkeypatch):
    slept = []

    def sleep(seconds):
        slept.append(seconds)
        assert not dl._HTTP_LOCK.locked()

    monkeypatch.setattr(dl.time, "sleep", sleep)
    monkeypatch.setattr(dl, "_LAST_REQUEST", time.monotonic())

    dl._throttled()

    assert slept and slept[0] > 0


def test_tmdb_get_forwards_optional_timeout_to_fetch_json(monkeypatch):
    captured = {}

    def fetch_json(url, headers=None, timeout=35):
        captured["timeout"] = timeout
        return {"ok": True}

    monkeypatch.setattr(sr_http, "fetch_json", fetch_json)
    monkeypatch.setattr(sr_http, "cache_get", lambda *args, **kwargs: None)

    result = sr_http.tmdb_get("/movie/603692", timeout=0.25)

    assert result == {"ok": True}
    assert captured["timeout"] == 0.25


def test_player_files_inert_without_env(monkeypatch):
    for var in ("FILM2MEDIA_COOKIE", "FILM2MEDIA_NONCE",
                "FILM2MEDIA_USERNAME", "FILM2MEDIA_APP_PASSWORD"):
        monkeypatch.delenv(var, raising=False)
    called = []
    monkeypatch.setattr(dl, "_get", lambda *a, **k: called.append(a))
    assert dl.fetch_player_files({"id": 14206}, "movie") == []
    assert called == []


def test_player_files_cookie_auth_and_url_json(monkeypatch):
    import json as jsonmod
    monkeypatch.setenv("FILM2MEDIA_COOKIE", "wordpress_logged_in_x=fixture")
    monkeypatch.setenv("FILM2MEDIA_NONCE", "fixture-nonce")
    seen = {}
    def fake_get(url, headers=None, deadline=None):
        seen["url"] = url
        seen["headers"] = headers
        body = jsonmod.dumps({"files": [
            {"quality": "1080p", "kind": "dubbled",
             "url": "https://cdn.example.test/Dune.2024.1080p.Dubbed.mkv"},
            {"quality": "720p", "kind": "hardsub",
             "url": "https://cdn.example.test/Dune.2024.720p.HardSub.mkv"},
        ]}).encode()
        return 200, {}, body
    monkeypatch.setattr(dl, "_get", fake_get)
    monkeypatch.setattr(dl, "cache_get", lambda *a, **k: None)
    monkeypatch.setattr(dl, "cache_put", lambda *a, **k: None)
    groups = dl.fetch_player_files({"id": 14206}, "movie")
    assert "get_player_files?post_id=14206" in seen["url"]
    assert seen["headers"]["Cookie"].startswith("wordpress_logged_in_x=")
    assert seen["headers"]["X-WP-Nonce"] == "fixture-nonce"
    kinds = {g["kind"]: g["items"][0]["quality"] for g in groups}
    assert kinds == {"dubbled": "1080p", "hardsub": "720p"}


def test_player_files_auth_rejected_degrades(monkeypatch):
    monkeypatch.setenv("FILM2MEDIA_COOKIE", "wordpress_logged_in_x=stale")
    def fake_get(url, headers=None, deadline=None):
        raise dl.SourceError("source HTTP 401")
    monkeypatch.setattr(dl, "_get", fake_get)
    monkeypatch.setattr(dl, "cache_get", lambda *a, **k: None)
    assert dl.fetch_player_files({"id": 14206}, "movie") == []


def test_player_data_html_boxes(monkeypatch):
    html = ('<div class="download-list dubbled"><p class="title">دوبله</p>'
            '<ul><li><span>کیفیت:</span>1080p'
            '<a href="https://cdn.example.test/x.1080p.mkv">دانلود مستقیم</a>'
            '</li></ul></div>')
    groups = dl._player_data_to_groups({"html": html}, "movie")
    assert groups and groups[0]["kind"] == "dubbled"
    assert groups[0]["items"][0]["links"][0]["url"].endswith(".mkv")


BIO_HTML = (
    "<div class=\"tgme_page_description\" dir=\"auto\">"
    "آخرین آدرس سایت:<br/>donyayeserial-new1.top<br/><br/>"
    "ربات دریافت لینک دانلود:<br/>"
    "<a href=\"https://t.me/donyayeserialbot\">@donyayeserialbot</a><br/><br/>"
    "پشتیبانی:<br/>"
    "<a href=\"https://t.me/donyaye_serial_support\">@donyaye_serial_support</a></div>"
)


def test_parse_donyaye_bio_current_format():
    assert dl.parse_donyaye_bio(BIO_HTML) == "https://donyayeserial-new1.top"


def test_parse_donyaye_bio_tolerates_url_and_rotation():
    html = BIO_HTML.replace("donyayeserial-new1.top",
                            "https://www.donyayeserial-new7.site/")
    assert dl.parse_donyaye_bio(html) == "https://www.donyayeserial-new7.site"
    # No label: first plausible non-telegram host wins.
    html = "<div class=\"tgme_page_description\">serialblog2.top @donyayeserialbot</div>"
    assert dl.parse_donyaye_bio(html) == "https://serialblog2.top"
    assert dl.parse_donyaye_bio("<div>no address here</div>") is None
    assert dl.parse_donyaye_bio("") is None


def test_donyaye_base_daily_refresh_and_failsafe(monkeypatch):
    store = {}
    monkeypatch.setattr(dl, "cache_get",
                        lambda key, ttl: store.get(key))
    monkeypatch.setattr(dl, "cache_put",
                        lambda key, data: store.__setitem__(key, data))
    monkeypatch.setattr(dl, "_fetch_donyaye_bio", lambda: BIO_HTML)
    monkeypatch.setattr(dl, "_donyaye_alive", lambda base: True)
    assert dl.donyaye_base(now=1_000_000) == "https://donyayeserial-new1.top"
    # Within a day: no refetch even if the bio changes.
    monkeypatch.setattr(
        dl, "_fetch_donyaye_bio",
        lambda: BIO_HTML.replace("new1.top", "new9.top"))
    assert dl.donyaye_base(now=1_000_000 + 3600) == "https://donyayeserial-new1.top"
    # After a day: rotated domain is picked up.
    assert dl.donyaye_base(now=1_000_000 + 25 * 3600) == "https://donyayeserial-new9.top"
    # Fetch failure after a day: last known good is kept.
    def boom():
        raise OSError("down")
    monkeypatch.setattr(dl, "_fetch_donyaye_bio", boom)
    assert dl.donyaye_base(now=1_000_000 + 50 * 3600) == "https://donyayeserial-new9.top"
    # Dead candidate is not trusted.
    monkeypatch.setattr(dl, "_fetch_donyaye_bio",
                        lambda: BIO_HTML.replace("new1.top", "dead1.top"))
    monkeypatch.setattr(dl, "_donyaye_alive", lambda base: False)
    assert dl.donyaye_base(now=1_000_000 + 52 * 3600) == "https://donyayeserial-new9.top"


def test_donyaye_search_url(monkeypatch):
    monkeypatch.setattr(dl, "donyaye_base", lambda: "https://donyayeserial-new1.top")
    assert dl.donyaye_search_url("Dune: Part Two") == (
        "https://donyayeserial-new1.top/?s=Dune+Part+Two")
    assert dl.donyaye_search_url("") == "https://donyayeserial-new1.top"


def test_error_payload_keeps_donyaye_search_link(monkeypatch):
    """The Donyaye button only needs the title; a source outage after
    metadata resolution must not remove it (2026-12-28 button bug)."""
    monkeypatch.setattr(dl, "donyaye_base",
                        lambda: "https://donyayeserial-new1.top")
    monkeypatch.setattr(
        dl, "metadata",
        lambda spec, refresh=False, deadline=None: {
            "title": "Harry Potter", "original": "Harry Potter",
            "year": "2026"})

    def boom(*args, **kwargs):
        raise dl.SourceError("source down")

    monkeypatch.setattr(dl, "_search", boom)
    payload = dl.resolve_key("series:tmdb:224377")
    assert payload["status"] == "error"
    assert payload["donyayeUrl"] == (
        "https://donyayeserial-new1.top/?s=Harry+Potter")


def test_cached_payload_backfills_mirror_and_donyaye(monkeypatch):
    """Payloads cached before the mirror/donyaye fields existed get them
    backfilled on read instead of rendering a button-less panel."""
    monkeypatch.setattr(dl, "donyaye_base",
                        lambda: "https://donyayeserial-new1.top")
    key = "series:tmdb:224377"
    dl.cache_put(dl.CACHE_PREFIX + key, {
        "key": key, "status": "found", "checkedAt": dl._now(),
        "cachedAt": time.time(),
        "source": {"kind": "series", "title": "Harry Potter",
                   "url": "https://www.myf2ms.top/series/harry-potter/"},
        "seasons": [], "linksUnavailable": True,
    })
    payload = dl.match_downloads([key])[0]
    assert payload["source"]["mirrorUrl"] == (
        "https://www.daneshpaz.top/series/harry-potter/")
    assert payload["donyayeUrl"] == (
        "https://donyayeserial-new1.top/?s=Harry+Potter")


def test_found_payload_has_top_level_donyaye_url(monkeypatch):
    monkeypatch.setattr(dl, "donyaye_base",
                        lambda: "https://donyayeserial-new1.top")
    monkeypatch.setattr(
        dl, "metadata",
        lambda spec, refresh=False, deadline=None: {
            "title": "Harry Potter", "original": "Harry Potter",
            "year": "2026"})
    monkeypatch.setattr(
        dl, "_search",
        lambda kind, name, refresh=False, deadline=None: [{
            "url": "https://www.myf2ms.top/series/harry-potter/",
            "title": "Harry Potter", "id": 1}])
    monkeypatch.setattr(
        dl, "fetch_candidate_content",
        lambda candidate, kind, refresh=False, deadline=None: "")
    payload = dl.resolve_key("series:tmdb:224377")
    assert payload["status"] == "found"
    assert payload["seasons"] == []
    assert payload["linksUnavailable"] is True
    assert payload["donyayeUrl"] == payload["source"]["donyayeUrl"] == (
        "https://donyayeserial-new1.top/?s=Harry+Potter")
    assert payload["source"]["mirrorUrl"] == (
        "https://www.daneshpaz.top/series/harry-potter/")


# --- Film2Media daily domain check -------------------------------------------

def _f2m_env(monkeypatch, probes, state=None):
    """Real film2media_bases over an in-memory state + fake probe map.

    probes: {base: (final_base, status)}; unlisted bases probe "dead".
    Returns (store, calls) where calls lists probed bases in order.
    """
    store = {}
    if state:
        store[dl.F2M_STATE_KEY] = state
    calls = []
    monkeypatch.setattr(dl, "film2media_bases", _REAL_F2M_BASES)
    monkeypatch.setattr(dl, "cache_get", lambda key, ttl: store.get(key))
    monkeypatch.setattr(dl, "cache_put",
                        lambda key, data: store.__setitem__(key, data))

    def fake_probe(base, timeout=10):
        calls.append(base)
        final, status = probes.get(base, (base, "dead"))
        return {"base": final, "status": status}

    monkeypatch.setattr(dl, "_probe_f2m", fake_probe)
    return store, calls


def test_f2m_healthy_pair_kept_and_not_reprobed_within_a_day(monkeypatch):
    store, calls = _f2m_env(monkeypatch, {
        dl.SOURCE: (dl.SOURCE, "wp"),
        dl.MIRROR: (dl.MIRROR, "alive"),
    })
    assert dl.film2media_bases(now=1_000_000) == (dl.SOURCE, dl.MIRROR)
    assert store[dl.F2M_STATE_KEY]["ok"] is True
    probed = len(calls)
    assert dl.film2media_bases(now=1_000_000 + 23 * 3600) == (dl.SOURCE, dl.MIRROR)
    assert len(calls) == probed  # no refetch within 24h


def test_f2m_redirect_to_new_domain_is_adopted(monkeypatch):
    new = "https://www.newf2m.top"
    store, _ = _f2m_env(monkeypatch, {
        dl.SOURCE: (new, "wp"),  # old domain 301s to the rotated one
        dl.MIRROR: (dl.MIRROR, "alive"),
    })
    assert dl.film2media_bases(now=1_000_000) == (new, dl.MIRROR)
    assert store[dl.F2M_STATE_KEY]["source"] == new


def test_f2m_dead_primary_falls_back_to_validated_mirror(monkeypatch):
    store, _ = _f2m_env(monkeypatch, {
        dl.SOURCE: (dl.SOURCE, "dead"),
        "https://www.f2mhd.top": ("https://www.f2mhd.top", "wp"),
        dl.MIRROR: (dl.MIRROR, "alive"),
    })
    assert dl.film2media_bases(now=1_000_000) == (
        "https://www.f2mhd.top", dl.MIRROR)
    assert store[dl.F2M_STATE_KEY]["ok"] is True


def test_f2m_botwalled_primary_is_not_a_source(monkeypatch):
    # 403 on wp-json too: alive for the button, but scraping must move.
    _, _calls = _f2m_env(monkeypatch, {
        dl.SOURCE: (dl.SOURCE, "alive"),
        "https://www.f2mtv.top": ("https://www.f2mtv.top", "wp"),
        dl.MIRROR: (dl.MIRROR, "alive"),
    })
    assert dl.film2media_bases(now=1_000_000)[0] == "https://www.f2mtv.top"


def test_f2m_all_dead_keeps_last_known_and_retries_hourly(monkeypatch):
    last = {"source": "https://www.lastf2m.top",
            "mirror": "https://www.lastmirror.top",
            "checkedAt": 0, "ok": True}
    store, calls = _f2m_env(monkeypatch, {}, state=last)
    assert dl.film2media_bases(now=1_000_000) == (
        "https://www.lastf2m.top", "https://www.lastmirror.top")
    assert store[dl.F2M_STATE_KEY]["ok"] is False
    probed = len(calls)
    dl.film2media_bases(now=1_000_000 + 1800)
    assert len(calls) == probed  # still inside the 1h retry interval
    dl.film2media_bases(now=1_000_000 + 2 * 3600)
    assert len(calls) > probed  # retried after an hour, not a day


def test_f2m_dead_mirror_walks_preference_then_source(monkeypatch):
    _, _ = _f2m_env(monkeypatch, {
        dl.SOURCE: (dl.SOURCE, "wp"),
        dl.MIRROR: (dl.MIRROR, "dead"),
        "https://www.behnegar.top": ("https://www.behnegar.top", "alive"),
    })
    assert dl.film2media_bases(now=1_000_000) == (
        dl.SOURCE, "https://www.behnegar.top")
    # Every mirror dead: button falls back to the source post itself.
    _f2m_env(monkeypatch, {dl.SOURCE: (dl.SOURCE, "wp")})
    assert dl.film2media_bases(now=2_000_000) == (dl.SOURCE, dl.SOURCE)


def test_mirror_url_follows_current_mirror(monkeypatch):
    monkeypatch.setattr(
        dl, "film2media_bases",
        lambda now=None: ("https://www.newf2m.top", "https://www.newmirror.top"))
    assert dl._mirror_url("https://www.myf2ms.top/1/x/") == (
        "https://www.newmirror.top/1/x/")


class _FakeF2MResponse:
    def __init__(self, body, url, status=200):
        self._body, self._url, self.status = body, url, status
    def __enter__(self):
        return self
    def __exit__(self, *args):
        return False
    def read(self, size=-1):
        return self._body
    def geturl(self):
        return self._url


def _probe_with(monkeypatch, outcome):
    def fake_urlopen(request, timeout=0):
        if isinstance(outcome, Exception):
            raise outcome
        return outcome
    monkeypatch.setattr(dl.urllib.request, "urlopen", fake_urlopen)
    return dl._probe_f2m("https://www.candidate.top")


def test_probe_f2m_validates_namespace_and_name(monkeypatch):
    import json as _json
    good = _json.dumps({
        "name": "\u0641\u06cc\u0644\u0645 2 \u0645\u062f\u06cc\u0627 Film2Media",
        "namespaces": ["wp/v2", "f2m/v1", "film2media/v1"],
    }).encode()
    result = _probe_with(monkeypatch, _FakeF2MResponse(
        good, "https://www.rotated.top/wp-json/"))
    assert result == {"base": "https://www.rotated.top", "status": "wp"}


def test_probe_f2m_rejects_impostors(monkeypatch):
    import json as _json
    # Lookalike WordPress: right name, no Film2Media namespaces.
    impostor = _json.dumps({
        "name": "Film2Media download", "namespaces": ["wp/v2"]}).encode()
    assert _probe_with(monkeypatch, _FakeF2MResponse(
        impostor, "https://www.candidate.top/wp-json/"))["status"] == "dead"
    # Copied namespace, wrong site name.
    wrong_name = _json.dumps({
        "name": "Some Other Site", "namespaces": ["f2m/v1"]}).encode()
    assert _probe_with(monkeypatch, _FakeF2MResponse(
        wrong_name, "https://www.candidate.top/wp-json/"))["status"] == "dead"
    # Parked domain / non-JSON.
    assert _probe_with(monkeypatch, _FakeF2MResponse(
        b"<html>domain for sale</html>",
        "https://www.candidate.top/wp-json/"))["status"] == "dead"
    # https -> http downgrade is never trusted, even with valid markers.
    good = _json.dumps({
        "name": "Film2Media", "namespaces": ["film2media/v1"]}).encode()
    assert _probe_with(monkeypatch, _FakeF2MResponse(
        good, "http://www.candidate.top/wp-json/"))["status"] == "dead"


def test_probe_f2m_alive_and_dead_classes(monkeypatch):
    import urllib.error as _err
    assert _probe_with(monkeypatch, _err.HTTPError(
        "https://www.candidate.top/wp-json/", 403, "Forbidden", {}, None)
    )["status"] == "alive"
    assert _probe_with(monkeypatch, _err.HTTPError(
        "https://www.candidate.top/wp-json/", 404, "Not Found", {}, None)
    )["status"] == "dead"
    assert _probe_with(monkeypatch, _err.URLError("dns fail"))["status"] == "dead"
