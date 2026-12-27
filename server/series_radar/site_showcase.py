"""Site showcase: newest posters from the download source via WP-JSON.

The download source (myf2ms.top) now answers HTML requests from this server
with an anti-bot 403 challenge, but its WordPress REST API stays open. We
mirror the newest movie posts and series posts (with featured-media posters)
every 6 hours so the app can show what the source just published.
Fail-open: on a fetch/parse error we return the last cached list.
"""
import hashlib
import html as htmlmod
import os
import json
import re
import threading
import time
import urllib.parse
import urllib.request

from .cache import cache_get, cache_put
from .config import CACHE_DIR, PUBLIC_API_BASE, UA

SOURCE = "https://www.myf2ms.top"  # seed only; see downloads.film2media_bases
CACHE_KEY = "site_showcase_v2"
TTL = 6 * 3600
PER_ENDPOINT = 12
MAX_ITEMS = 20

_WARMER = None
_LOCK = threading.Lock()


# Showcase posters live on the source site, whose origin is not in the
# app/site CSP img-src allowlist, so browsers block them outright. Serve
# them through our own API origin instead (same approach as TMDB posters).
_POSTER_PATH = re.compile(
    r"^/wp-content/uploads/[A-Za-z0-9][A-Za-z0-9/_.-]*\.(jpg|jpeg|png|webp)$"
)
# Every known Film2Media mirror host (downloads.F2M_CANDIDATES, with and
# without www) plus whatever domain the daily check last validated, so
# posters keep proxying after a rotation instead of hitting the CSP wall.
_POSTER_HOSTS = {
    "www.myf2ms.top", "myf2ms.top", "www.f2mhd.top", "f2mhd.top",
    "www.f2mtv.top", "f2mtv.top", "www.myf2mi.top", "myf2mi.top",
    "www.zarvaz.top", "zarvaz.top", "www.myf2m.info", "myf2m.info",
    "www.daneshpaz.top", "daneshpaz.top", "www.behnegar.top",
    "behnegar.top", "www.rayanvand.top", "rayanvand.top",
}


def _current_source():
    from .downloads import film2media_bases
    return film2media_bases()[0]


def _poster_hosts():
    hosts = set(_POSTER_HOSTS)
    try:  # last validated source, read from state only (never probes here)
        from .downloads import F2M_STATE_KEY
        state = cache_get(F2M_STATE_KEY, 10 ** 9) or {}
        host = urllib.parse.urlsplit(state.get("source") or "").hostname
        if host:
            hosts.add(host)
    except Exception:
        pass
    return hosts
POSTER_CACHE_TTL = 30 * 86400
POSTER_MAX_BYTES = 5 * 1024 * 1024
POSTER_CACHE_MAX_FILES = 300


def valid_poster_path(path):
    return bool(path) and ".." not in path and bool(_POSTER_PATH.fullmatch(path))


def proxied_poster_url(poster):
    """Map a source-site poster URL to our proxy; leave others untouched."""
    try:
        parsed = urllib.parse.urlparse(poster or "")
    except ValueError:
        return poster
    if parsed.scheme in ("http", "https") and parsed.hostname in _poster_hosts() \
            and valid_poster_path(parsed.path):
        return "%s/api/showcase-image?path=%s" % (
            PUBLIC_API_BASE, urllib.parse.quote(parsed.path, safe=""))
    return poster


def _with_proxied_posters(items):
    return [
        {**item, "posterUrl": proxied_poster_url(item.get("posterUrl", ""))}
        for item in items or []
    ]


def fetch_poster_image(path):
    """Return (body, content_type) for an allowlisted showcase poster.

    Disk-cached under the API cache dir; raises ValueError for a bad path
    and OSError/URLError when the upstream cannot be fetched.
    """
    if not valid_poster_path(path):
        raise ValueError("bad poster path")
    ext = path.rsplit(".", 1)[-1].lower()
    content_type = {"jpg": "image/jpeg", "jpeg": "image/jpeg",
                    "png": "image/png", "webp": "image/webp"}[ext]
    cache_dir = os.path.join(CACHE_DIR, "showcase-posters")
    cache_file = os.path.join(
        cache_dir, hashlib.sha256(path.encode()).hexdigest() + "." + ext)
    try:
        if time.time() - os.path.getmtime(cache_file) <= POSTER_CACHE_TTL:
            with open(cache_file, "rb") as handle:
                return handle.read(), content_type
    except OSError:
        pass
    request = urllib.request.Request(
        _current_source() + path, headers={"User-Agent": UA, "Accept": "image/*"})
    with urllib.request.urlopen(request, timeout=20) as response:
        upstream_type = (response.headers.get("Content-Type") or "").split(";")[0]
        if upstream_type and not upstream_type.startswith("image/"):
            raise OSError("upstream is not an image: %s" % upstream_type)
        body = response.read(POSTER_MAX_BYTES + 1)
    if len(body) > POSTER_MAX_BYTES:
        raise OSError("poster too large")
    try:
        os.makedirs(cache_dir, exist_ok=True)
        tmp = cache_file + ".tmp"
        with open(tmp, "wb") as handle:
            handle.write(body)
        os.replace(tmp, cache_file)
        files = sorted(
            (os.path.join(cache_dir, name) for name in os.listdir(cache_dir)),
            key=lambda f: os.path.getmtime(f) if os.path.exists(f) else 0)
        for old in files[:-POSTER_CACHE_MAX_FILES]:
            try:
                os.remove(old)
            except OSError:
                pass
    except OSError:
        pass
    return body, content_type


def _clean_text(fragment):
    text = re.sub(r"<[^>]+>", " ", fragment or "")
    return re.sub(r"\s+", " ", htmlmod.unescape(text)).strip()


def _fetch_posts(endpoint, kind):
    query = urllib.parse.urlencode({
        "per_page": PER_ENDPOINT,
        "orderby": "date",
        "order": "desc",
        "_embed": "wp:featuredmedia",
    })
    url = _current_source() + "/wp-json/wp/v2/" + endpoint + "?" + query
    request = urllib.request.Request(
        url,
        headers={"User-Agent": UA + " SeriesRadar/1.0", "Accept": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=25) as response:
        data = json.loads(response.read().decode("utf-8", "ignore"))
    items = []
    for post in data if isinstance(data, list) else []:
        media = ((post.get("_embedded") or {}).get("wp:featuredmedia") or [{}])[0]
        poster = (media.get("source_url") or "").strip()
        url = (post.get("link") or "").strip()
        title = _clean_text((post.get("title") or {}).get("rendered", ""))
        if not poster or not url or not title:
            continue
        items.append({
            "posterUrl": poster,
            "title": title,
            "url": url,
            "kind": kind,
            "alt": _clean_text(media.get("alt_text") or "") or title,
            "_date": post.get("date") or "",
        })
    return items


def _fetch_items():
    items = []
    errors = 0
    for endpoint, kind in (("posts", "movie"), ("series", "series")):
        try:
            items.extend(_fetch_posts(endpoint, kind))
        except Exception:
            errors += 1
    if errors == 2:
        raise RuntimeError("showcase WP-JSON unreachable")
    items.sort(key=lambda item: item.get("_date") or "", reverse=True)
    seen = set()
    out = []
    for item in items:
        if item["url"] in seen:
            continue
        seen.add(item["url"])
        out.append({key: value for key, value in item.items() if key != "_date"})
        if len(out) >= MAX_ITEMS:
            break
    return out


def fetch_showcase(refresh=False):
    cached = None if refresh else cache_get(CACHE_KEY, TTL)
    if cached is not None:
        return _with_proxied_posters(cached)
    try:
        items = _fetch_items()
        if items:
            cache_put(CACHE_KEY, items)
            return _with_proxied_posters(items)
    except Exception:
        pass
    # Fall back to stale cache if present (including the old HTML-era list).
    stale = cache_get(CACHE_KEY, 30 * 86400)
    if stale is not None:
        return _with_proxied_posters(stale)
    return _with_proxied_posters(cache_get("site_showcase_v1", 30 * 86400) or [])


def start_warmer():
    global _WARMER
    with _LOCK:
        if _WARMER is not None and _WARMER.is_alive():
            return _WARMER
        def loop():
            time.sleep(15)
            while True:
                try:
                    fetch_showcase(refresh=True)
                except Exception:
                    pass
                time.sleep(TTL)
        _WARMER = threading.Thread(target=loop, name="site-showcase-warmer", daemon=True)
        _WARMER.start()
        return _WARMER
