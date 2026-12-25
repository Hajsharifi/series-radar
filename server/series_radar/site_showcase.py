"""Site showcase: newest posters from the download source via WP-JSON.

The download source (myf2ms.top) now answers HTML requests from this server
with an anti-bot 403 challenge, but its WordPress REST API stays open. We
mirror the newest movie posts and series posts (with featured-media posters)
every 6 hours so the app can show what the source just published.
Fail-open: on a fetch/parse error we return the last cached list.
"""
import html as htmlmod
import json
import re
import threading
import time
import urllib.parse
import urllib.request

from .cache import cache_get, cache_put
from .config import UA

SOURCE = "https://www.myf2ms.top"
CACHE_KEY = "site_showcase_v2"
TTL = 6 * 3600
PER_ENDPOINT = 12
MAX_ITEMS = 20

_WARMER = None
_LOCK = threading.Lock()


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
    url = SOURCE + "/wp-json/wp/v2/" + endpoint + "?" + query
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
        return cached
    try:
        items = _fetch_items()
        if items:
            cache_put(CACHE_KEY, items)
            return items
    except Exception:
        pass
    # Fall back to stale cache if present (including the old HTML-era list).
    stale = cache_get(CACHE_KEY, 30 * 86400)
    if stale is not None:
        return stale
    return cache_get("site_showcase_v1", 30 * 86400) or []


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
