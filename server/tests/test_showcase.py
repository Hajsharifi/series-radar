"""Showcase poster proxy: CSP-safe URLs, strict path allowlist, disk cache."""
import io
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from series_radar import site_showcase as sc


def test_proxied_poster_url_rewrites_source_host():
    url = sc.proxied_poster_url(
        "https://www.myf2ms.top/wp-content/uploads/2026/12/tt1-cover.jpg")
    assert url.startswith(sc.PUBLIC_API_BASE + "/api/showcase-image?path=")
    assert "myf2ms" not in url.split("path=")[0]


def test_proxied_poster_url_leaves_other_hosts_and_bad_paths():
    other = "https://example.com/wp-content/uploads/a.jpg"
    assert sc.proxied_poster_url(other) == other
    bad = "https://www.myf2ms.top/wp-admin/evil.php"
    assert sc.proxied_poster_url(bad) == bad


def test_valid_poster_path_rejects_traversal_and_non_images():
    assert sc.valid_poster_path("/wp-content/uploads/2026/12/a-b_c.webp")
    assert not sc.valid_poster_path("/wp-content/uploads/../secret.jpg")
    assert not sc.valid_poster_path("/wp-content/uploads/a.php")
    assert not sc.valid_poster_path("https://evil.example/a.jpg")
    assert not sc.valid_poster_path("")


class _FakeResponse(io.BytesIO):
    headers = {"Content-Type": "image/jpeg"}
    def __enter__(self): return self
    def __exit__(self, *a): self.close()


def test_fetch_poster_image_caches_on_disk(tmp_path, monkeypatch):
    monkeypatch.setattr(sc, "CACHE_DIR", str(tmp_path))
    monkeypatch.setattr(sc, "_current_source", lambda: sc.SOURCE)
    calls = []
    def fake_urlopen(request, timeout=0):
        calls.append(request.full_url)
        return _FakeResponse(b"\xff\xd8fake-jpeg")
    monkeypatch.setattr(sc.urllib.request, "urlopen", fake_urlopen)
    path = "/wp-content/uploads/2026/12/tt1-cover.jpg"
    body, ctype = sc.fetch_poster_image(path)
    assert body == b"\xff\xd8fake-jpeg" and ctype == "image/jpeg"
    body2, _ = sc.fetch_poster_image(path)
    assert body2 == body and len(calls) == 1  # second hit served from cache


def test_fetch_poster_image_rejects_bad_path():
    try:
        sc.fetch_poster_image("/etc/passwd")
        raise AssertionError("should have raised")
    except ValueError:
        pass
