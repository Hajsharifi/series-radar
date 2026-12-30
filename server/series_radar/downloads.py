"""Film2Media download-link adapter.

The client sends only stable keys (``movie:<tmdbId>`` /
``series:<tmdb|tvmaze>:<id>``). This module resolves the metadata, finds the
matching post on www.myf2ms.top via its WordPress REST API (the HTML pages
answer this server with an anti-bot 403), parses any download boxes the REST
content exposes and returns a
cacheable, normalised payload. A source or network failure is reported as
``status: "error"`` so neither the UI nor the background worker treats it as
"no link available".
"""

import base64
import concurrent.futures
import datetime as dt
import hashlib
import html as htmlmod
import json
import os
import re
import socket
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

from . import fastparse
from .cache import cache_get, cache_put
from .config import UA
from .http import fetch_json, tmdb_get
from .downloads_parse import (  # noqa: F401  (re-exported; pure parsers)
    MEDIA_EXT,
    SEASON_EPISODE,
    VOID_TAGS,
    SourceError,
    _DONYAYE_EXCLUDED,
    _HOST_RE,
    _ascii_digits,
    _attr,
    _clean_search_query,
    _clean_text,
    _close_after,
    _detect_kind,
    _detect_quality,
    _element_matches,
    _first_tag,
    _good_quality,
    _is_media_url,
    _label_value,
    _link_meta,
    _links,
    _now,
    _player_data_to_groups,
    _season_from_label,
    _sequel_number,
    _slug,
    _tokens,
    _walk_player_data,
    elements,
    filter_movie_groups,
    filter_series_seasons,
    fingerprint,
    group_id,
    has_good_quality_movie,
    has_good_quality_series,
    is_cinema_rip_quality,
    normalize_download_payload,
    parse_donyaye_bio,
    parse_key,
    parse_movie_page,
    parse_series_page,
)

SOURCE = "https://www.myf2ms.top"
# daneshpaz.top is the same Film2Media site on a mirror domain (same
# server/IP). Its Anubis anti-bot wall answers this server 403 even for
# WP-JSON, so it cannot be scraped server-side; the mirror URL is handed
# to the client so the post opens in the phone browser, where the user
# can pass the check / log in and reach the download box.
MIRROR = "https://www.daneshpaz.top"
# Film2Media rotates/filters domains, so the pair above is only the seed.
# Once a day (lazy, like the Donyaye Serial bio check below) both bases are
# probed from this server: redirects are followed and a candidate domain is
# trusted as the scrape source only when its WP-JSON index validates as
# Film2Media (f2m/v1 or film2media/v1 namespace + the site name), which
# rejects parked/impostor domains that reuse the name. A 403 anti-bot wall
# (Anubis) counts as "alive" for the mirror button only, never as a source.
# Known mirrors, probed live from this server 2026-12-28: f2mhd/f2mtv/
# myf2mi/zarvaz .top and myf2m.info answered WP-JSON with both namespaces;
# daneshpaz/behnegar/rayanvand .top answered the Anubis 403 on the same IP.
# Honest limit: if every known domain dies and no successor is discoverable
# (no redirect, no live known mirror), the last known pair is kept and the
# mirror button still renders; recovery then needs a code update adding the
# new domain to F2M_CANDIDATES.
F2M_STATE_KEY = "film2media:site:v1"
F2M_CHECK_INTERVAL = 24 * 3600
F2M_RETRY_INTERVAL = 3600
_F2M_LOCK = threading.Lock()
F2M_CANDIDATES = (
    "https://www.myf2ms.top",
    "https://www.f2mhd.top",
    "https://www.f2mtv.top",
    "https://www.myf2mi.top",
    "https://www.zarvaz.top",
    "https://www.myf2m.info",
    "https://www.daneshpaz.top",
    "https://www.behnegar.top",
    "https://www.rayanvand.top",
)
# Mirror preference: the long-standing daneshpaz first (phone-browser UX),
# then the other bot-walled mirrors, then WP-validated domains.
F2M_MIRROR_PREFERENCE = (
    "https://www.daneshpaz.top",
    "https://www.behnegar.top",
    "https://www.rayanvand.top",
) + F2M_CANDIDATES
# Donyaye Serial (دنیای سریال) rotates its domain to dodge filtering; the
# current address is published in the bio of its Telegram channel
# @donyayeserialtel («آخرین آدرس سایت: …»). The site itself answers this
# server with a JS bot-wall (HTTP 418), so its download links cannot be
# scraped server-side; instead the bio is re-read once a day and the
# current address is handed to the client as a search link that opens in
# the phone browser, where the check passes.
DONYAYE_CHANNEL = "https://t.me/donyayeserialtel"
DONYAYE_DEFAULT = "https://donyayeserial-new1.top"
DONYAYE_STATE_KEY = "donyaye-serial:site:v1"
DONYAYE_CHECK_INTERVAL = 24 * 3600
DONYAYE_RETRY_INTERVAL = 3600
_DONYAYE_LOCK = threading.Lock()
SOURCE_UA = UA + " SeriesRadar/1.0"
TIMEOUT = 18
MAX_KEYS = 40
CACHE_PREFIX = "dl:v4:"
CACHE_FOUND = 1800
CACHE_NONE = 900
CACHEABLE_STATUSES = frozenset(("found", "none"))
MIN_INTERVAL = 0.7

_HTTP_LOCK = threading.Lock()
_LAST_REQUEST = 0.0



# ---------------------------------------------------------------------------
# Keys, fingerprints and small helpers
# ---------------------------------------------------------------------------

def _rebase_url(url, base):
    """Same path/query on a different origin (domain rotation)."""
    parts = urllib.parse.urlsplit(url or "")
    if not parts.path:
        return base
    return base + parts.path + (("?" + parts.query) if parts.query else "")


def _mirror_url(url):
    return _rebase_url(url, film2media_bases()[1])


def _donyaye_alive(base):
    """A candidate is trusted only if it resolves and answers HTTP.

    The bot-wall 418/403 counts as alive: it proves the domain is the
    site's current home even though this server cannot read its pages.
    """
    host = urllib.parse.urlsplit(base).hostname or ""
    try:
        socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
    except OSError:
        return False
    request = urllib.request.Request(
        base + "/", headers={"User-Agent": SOURCE_UA}, method="GET")
    try:
        with urllib.request.urlopen(request, timeout=10) as response:
            return response.status < 500
    except urllib.error.HTTPError as error:
        return error.code < 500
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def _fetch_donyaye_bio():
    request = urllib.request.Request(
        DONYAYE_CHANNEL,
        headers={"User-Agent": "Mozilla/5.0 (Linux; Android 14) "
                               "AppleWebKit/537.36 Chrome/120 Safari/537.36",
                 "Accept-Language": "fa-IR,en;q=0.8"})
    with urllib.request.urlopen(request, timeout=12) as response:
        return response.read().decode("utf-8", "ignore")


def donyaye_base(now=None):
    """Current Donyaye Serial base URL, refreshing the bio check daily.

    Fail-safe: any fetch/parse/validation failure keeps the last known
    good address (seeded with DONYAYE_DEFAULT) and retries in an hour;
    this must never break the downloads payload.
    """
    now = time.time() if now is None else now
    state = cache_get(DONYAYE_STATE_KEY, 10 ** 9) or {}
    base = state.get("base") or DONYAYE_DEFAULT
    checked = state.get("checkedAt") or 0
    interval = (DONYAYE_CHECK_INTERVAL if state.get("ok")
                else DONYAYE_RETRY_INTERVAL)
    if state and now - checked < interval:
        return base
    with _DONYAYE_LOCK:
        state = cache_get(DONYAYE_STATE_KEY, 10 ** 9) or {}
        base = state.get("base") or DONYAYE_DEFAULT
        checked = state.get("checkedAt") or 0
        interval = (DONYAYE_CHECK_INTERVAL if state.get("ok")
                    else DONYAYE_RETRY_INTERVAL)
        if state and now - checked < interval:
            return base
        ok = False
        try:
            candidate = parse_donyaye_bio(_fetch_donyaye_bio())
            if candidate and _donyaye_alive(candidate):
                base = candidate
                ok = True
        except Exception:
            ok = False
        try:
            cache_put(DONYAYE_STATE_KEY,
                      {"base": base, "checkedAt": now, "ok": ok})
        except OSError:
            pass
        return base


def donyaye_search_url(title):
    query = _clean_search_query(title or "")
    base = donyaye_base()
    if not query:
        return base
    return base + "/?s=" + urllib.parse.quote_plus(query)


def _origin(url):
    parts = urllib.parse.urlsplit(url or "")
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return ""
    return parts.scheme + "://" + parts.netloc


def _probe_f2m(base, timeout=10):
    """Classify one candidate base: "wp" / "alive" / "dead". Never raises.

    "wp" means the WP-JSON index (after following redirects, so a rotated
    domain is discovered from the old one) proves this is Film2Media:
    an f2m/v1 or film2media/v1 namespace plus the site name. A bare 200,
    a parked page, or a lookalike WordPress without those markers is
    "dead" (impostor rejected). 403 is the Anubis anti-bot wall: the
    domain is alive for the phone-browser mirror button but cannot be
    scraped, so it never becomes the source. An https->http downgrade
    redirect is not trusted either.
    """
    base = _origin(base)
    if not base:
        return {"base": "", "status": "dead"}
    request = urllib.request.Request(
        base + "/wp-json/",
        headers={"User-Agent": SOURCE_UA, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            final = _origin(response.geturl()) or base
            body = response.read(2_000_000)
            if response.status != 200 or not final.startswith("https://"):
                return {"base": final, "status": "dead"}
    except urllib.error.HTTPError as error:
        final = _origin(error.geturl()) or base
        if error.code == 403 and final.startswith("https://"):
            return {"base": final, "status": "alive"}
        return {"base": final, "status": "dead"}
    except Exception:
        return {"base": base, "status": "dead"}
    try:
        data = json.loads(body.decode("utf-8", "ignore"))
    except ValueError:
        return {"base": final, "status": "dead"}
    if not isinstance(data, dict):
        return {"base": final, "status": "dead"}
    namespaces = data.get("namespaces") or []
    name = str(data.get("name") or "")
    if (any(ns in namespaces for ns in ("f2m/v1", "film2media/v1"))
            and ("film2media" in name.lower() or "\u0641\u06cc\u0644\u0645" in name)):
        return {"base": final, "status": "wp"}
    return {"base": final, "status": "dead"}


def _refresh_f2m(source, mirror):
    """Probe current pair, fall back to known mirrors. Returns (s, m, ok)."""
    probed = {}

    def probe(base):
        key = _origin(base)
        if key not in probed:
            probed[key] = _probe_f2m(key)
        return probed[key]

    result = probe(source)
    source_ok = result["status"] == "wp"
    if source_ok:
        source = result["base"]  # adopt redirect target (rotation)
    else:
        for candidate in F2M_CANDIDATES:
            if _origin(candidate) == _origin(source):
                continue
            result = probe(candidate)
            if result["status"] == "wp":
                source = result["base"]
                source_ok = True
                break
    # Mirror: keep the current one while it answers (wp or bot-wall) and
    # is not the source itself; otherwise walk the preference list.
    result = probe(mirror) if _origin(mirror) != _origin(source) else None
    if result and result["status"] in ("wp", "alive") \
            and _origin(result["base"]) != _origin(source):
        mirror = result["base"]
    else:
        # No live mirror found. With a validated source the button opens
        # the source post itself; when everything is dead, keep the
        # last known mirror too (it may only be unreachable from here).
        mirror = source if source_ok else mirror
        for candidate in F2M_MIRROR_PREFERENCE:
            if _origin(candidate) == _origin(source):
                continue
            result = probe(candidate)
            if result["status"] in ("wp", "alive") \
                    and _origin(result["base"]) != _origin(source):
                mirror = result["base"]
                break
    return source, mirror, source_ok


def film2media_bases(now=None):
    """Current (source, mirror) Film2Media bases, rechecked once a day.

    Lazy like donyaye_base: the first payload after the interval pays the
    probe cost under a lock. Fail-safe: any failure keeps the last known
    good pair (seeded with SOURCE/MIRROR) and retries in an hour; this
    must never break the downloads payload.
    """
    now = time.time() if now is None else now
    state = cache_get(F2M_STATE_KEY, 10 ** 9) or {}
    source = state.get("source") or SOURCE
    mirror = state.get("mirror") or MIRROR
    interval = F2M_CHECK_INTERVAL if state.get("ok") else F2M_RETRY_INTERVAL
    if state and now - (state.get("checkedAt") or 0) < interval:
        return source, mirror
    with _F2M_LOCK:
        state = cache_get(F2M_STATE_KEY, 10 ** 9) or {}
        source = state.get("source") or SOURCE
        mirror = state.get("mirror") or MIRROR
        interval = F2M_CHECK_INTERVAL if state.get("ok") else F2M_RETRY_INTERVAL
        if state and now - (state.get("checkedAt") or 0) < interval:
            return source, mirror
        ok = False
        try:
            source, mirror, ok = _refresh_f2m(source, mirror)
        except Exception:
            ok = False
        try:
            cache_put(F2M_STATE_KEY, {"source": source, "mirror": mirror,
                                      "checkedAt": now, "ok": ok})
        except OSError:
            pass
        return source, mirror


# ---------------------------------------------------------------------------
# Optional Rust parser (identical output, faster on large pages)
# ---------------------------------------------------------------------------

_parse_series_page_python = parse_series_page
_parse_movie_page_python = parse_movie_page
native_parser = fastparse.load()


_GLOBAL_NATIVE = object()


def _native_call(native_name, python_fn, native_module=_GLOBAL_NATIVE):
    module = native_parser if native_module is _GLOBAL_NATIVE else native_module
    native = getattr(module, native_name, None) if module else None
    if native is None:
        return python_fn

    def call(*args, **kwargs):
        try:
            return native(*args, **kwargs)
        except Exception as error:  # noqa: BLE001 - never lose a parse to the fast path
            print(
                "[series-radar] native %s failed (%s); using the Python parser"
                % (native_name, error),
                file=sys.stderr,
            )
            return python_fn(*args, **kwargs)

    call.__name__ = python_fn.__name__
    call.__doc__ = python_fn.__doc__
    return call


parse_series_page = _native_call("parse_series_page", _parse_series_page_python)
parse_movie_page = _native_call("parse_movie_page", _parse_movie_page_python)
print("[series-radar] download parser: %s" % fastparse.origin(), file=sys.stderr)


# ---------------------------------------------------------------------------
# Source HTTP with a small courtesy delay and ETag revalidation
# ---------------------------------------------------------------------------

def _throttled():
    global _LAST_REQUEST
    with _HTTP_LOCK:
        now = time.monotonic()
        wait = max(0.0, MIN_INTERVAL - (now - _LAST_REQUEST))
        _LAST_REQUEST = now + wait
    if wait > 0:
        time.sleep(wait)


def _remaining_timeout(deadline, default):
    if deadline is None:
        return default
    return max(0.001, min(default, deadline - time.monotonic()))


def _get(url, headers=None, timeout=TIMEOUT, deadline=None):
    _throttled()
    timeout = _remaining_timeout(deadline, timeout)
    request = urllib.request.Request(url, headers=dict(headers or {}, **{"User-Agent": SOURCE_UA}))
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, dict(response.headers.items()), response.read()
    except urllib.error.HTTPError as error:
        if error.code in (403, 404):
            return error.code, dict(error.headers.items()), b""
        raise SourceError("source HTTP %s" % error.code) from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise SourceError("source unreachable: %s" % error) from error


def fetch_page(url, refresh=False, deadline=None):
    """Fetch a Film2Media page, using a cached body on a 304 response."""
    key = "f2m:html:" + hashlib.sha1(url.encode("utf-8")).hexdigest()
    cached = cache_get(key, CACHE_FOUND)
    headers = {"Accept": "text/html,application/xhtml+xml", "Accept-Language": "fa-IR,en;q=0.8"}
    if cached and not refresh and cached.get("etag"):
        headers["If-None-Match"] = cached["etag"]
    status, response_headers, body = _get(url, headers, deadline=deadline)
    if status == 304 and cached:
        return cached["html"]
    if status != 200:
        if cached and status == 404:
            return cached["html"]
        if status == 404:
            return ""
        raise SourceError("page HTTP %s" % status)
    page = body.decode("utf-8", "ignore")
    cache_put(key, {
        "html": page,
        "etag": response_headers.get("ETag") or response_headers.get("etag") or "",
    })
    return page


def _search(kind, query, refresh=False, deadline=None):
    query = _clean_search_query(query)
    if len(query) < 3:
        return []
    endpoint = "series" if kind == "series" else "posts"
    url = film2media_bases()[0] + "/wp-json/wp/v2/" + endpoint + "?" + urllib.parse.urlencode({
        "search": query, "per_page": 8,
        "_fields": "id,link,title,date,slug",
    })
    key = "f2m:search:" + endpoint + ":" + hashlib.sha1(query.lower().encode("utf-8")).hexdigest()
    if not refresh:
        cached = cache_get(key, CACHE_FOUND)
        if cached is not None:
            return cached
    status, _, body = _get(url, deadline=deadline)
    if status != 200:
        if status == 404:
            return []
        raise SourceError("search HTTP %s" % status)
    try:
        data = json.loads(body.decode("utf-8", "ignore"))
    except ValueError as error:
        raise SourceError("invalid search response") from error
    results = []
    for item in data if isinstance(data, list) else []:
        link = item.get("link") or ""
        title = _clean_text((item.get("title") or {}).get("rendered", ""))
        if link:
            results.append({
                "url": link, "title": title,
                "id": item.get("id"), "endpoint": endpoint,
                "slug": item.get("slug") or "", "date": item.get("date") or "",
            })
    cache_put(key, results)
    return results


def fetch_candidate_content(candidate, kind, refresh=False, deadline=None):
    """Return the REST content HTML for a matched post (may be empty).

    The source theme renders download boxes from post meta that WP-JSON does
    not expose, so content is usually empty; when boxes do appear in the
    REST content we parse them exactly like the old HTML pages. No HTML
    page is fetched: those answer this server with an anti-bot 403.
    """
    endpoint = candidate.get("endpoint") or ("series" if kind == "series" else "posts")
    post_id = candidate.get("id")
    slug = candidate.get("slug") or ""
    if not slug:
        parts = [part for part in urllib.parse.urlsplit(candidate.get("url") or "").path.split("/") if part]
        slug = parts[-1] if parts else ""
    cache_id = str(post_id or slug)
    if not cache_id:
        return ""
    key = "f2m:wpcontent:" + endpoint + ":" + hashlib.sha1(cache_id.encode("utf-8")).hexdigest()
    if not refresh:
        cached = cache_get(key, CACHE_FOUND)
        if cached is not None:
            return cached
    if post_id:
        url = film2media_bases()[0] + "/wp-json/wp/v2/%s/%s" % (endpoint, post_id)
    else:
        url = film2media_bases()[0] + "/wp-json/wp/v2/%s?%s" % (
            endpoint, urllib.parse.urlencode({"slug": slug, "per_page": 1}))
    url += ("&" if "?" in url else "?") + "_fields=content,excerpt"
    status, _, body = _get(url, deadline=deadline)
    if status == 404:
        return ""
    if status != 200:
        raise SourceError("post HTTP %s" % status)
    try:
        data = json.loads(body.decode("utf-8", "ignore"))
    except ValueError as error:
        raise SourceError("invalid post response") from error
    if isinstance(data, list):
        data = data[0] if data else {}
    content = ((data.get("content") or {}).get("rendered") or "")
    cache_put(key, content)
    return content


# ---------------------------------------------------------------------------
# Metadata resolution and matching
# ---------------------------------------------------------------------------

def metadata(spec, refresh=False, deadline=None):
    if spec["kind"] == "movie":
        data = tmdb_get("/movie/%d" % spec["id"], {"language": "en-US"},
                        cache_ttl=86400, cache_key_extra="dl",
                        timeout=_remaining_timeout(deadline, 35))
        return {
            "title": data.get("title") or "",
            "original": data.get("original_title") or "",
            "year": (data.get("release_date") or "")[:4],
        }
    if spec["source"] == "tmdb":
        data = tmdb_get("/tv/%d" % spec["id"], {"language": "en-US"},
                        cache_ttl=86400, cache_key_extra="dl",
                        timeout=_remaining_timeout(deadline, 35))
        return {
            "title": data.get("name") or "",
            "original": data.get("original_name") or "",
            "year": (data.get("first_air_date") or "")[:4],
        }
    raise SourceError("tvmaze source is no longer supported; migrate to tmdb")


def _matches_movie(candidate, names, year):
    parts = [part for part in urllib.parse.urlsplit(candidate["url"]).path.split("/") if part]
    slug = parts[-1] if parts else ""
    slug_year = re.search(r"(19|20)\d{2}", slug)
    # Site slugs sometimes carry the premiere year (Dune: Part Two is
    # dune-part-two-2023 for a 2024 release); allow one year of drift.
    if year and slug_year and abs(int(slug_year.group(0)) - int(year)) > 1:
        return False
    text = htmlmod.unescape(candidate.get("title") or "") + " " + slug
    haystack = _tokens(text)
    candidate_number = _sequel_number(text)
    for name in names:
        expected_number = _sequel_number(name)
        if expected_number is not None and candidate_number != expected_number:
            continue
        needles = _tokens(name)
        if not needles:
            continue
        if needles & haystack and len((needles & haystack)) / len(needles) >= 0.75:
            return True
    return False


def _matches_series(candidate, names):
    path = urllib.parse.urlsplit(candidate["url"]).path
    parts = [part for part in path.split("/") if part]
    slug = parts[-1] if parts else ""
    text = htmlmod.unescape(candidate.get("title") or "") + " " + slug.replace("-", " ")
    haystack = _tokens(text)
    for name in names:
        needles = _tokens(name)
        if not needles:
            continue
        overlap = needles & haystack
        if overlap and len(overlap) / len(needles) >= 0.7:
            return True
    return False


def _not_found(key, meta=None, reason="no-match"):
    payload = {"key": key, "status": "none", "checkedAt": _now(), "reason": reason}
    if meta:
        payload["query"] = [meta.get("title"), meta.get("original")]
        title = meta.get("original") or meta.get("title")
        if title:
            payload["donyayeUrl"] = donyaye_search_url(title)
    return payload


def _collect_candidates(kind, names, searcher, refresh, deadline):
    candidates = []
    seen = set()
    for name in names[:2]:
        if deadline is None:
            found = searcher(kind, name, refresh)
        else:
            found = searcher(kind, name, refresh, deadline=deadline)
        for item in found or []:
            url = item.get("url") or ""
            if not url or url in seen:
                continue
            seen.add(url)
            candidates.append(item)
        if candidates:
            break
    return candidates


# --- Authenticated Film2Media player-files (inert without env credentials) ---
# Probe 2026-12-27: HTML/wp-login on both mirrors answer this server with an
# Anubis 403, so a server-side password login is not possible. The myf2ms
# WP-JSON API is exempt from Anubis; /wp-json/f2m/v1/get_player_files needs
# a logged-in user (401 anonymous) and the REST index advertises no
# application-password auth (authentication: []). The remaining credential
# paths are therefore, in order: a WordPress session cookie (+ REST nonce)
# copied by Arash from his browser, or an application password if his
# profile offers one despite not being advertised. Credentials live only in
# /opt/series-radar-api/env (FILM2MEDIA_COOKIE / FILM2MEDIA_NONCE /
# FILM2MEDIA_USERNAME + FILM2MEDIA_APP_PASSWORD), are read at call time,
# never logged, and absence keeps the current mirrorUrl behaviour.

def _f2m_auth_headers():
    headers = {}
    cookie = os.environ.get("FILM2MEDIA_COOKIE", "").strip()
    if cookie:
        headers["Cookie"] = cookie
    nonce = os.environ.get("FILM2MEDIA_NONCE", "").strip()
    if nonce:
        headers["X-WP-Nonce"] = nonce
    user = os.environ.get("FILM2MEDIA_USERNAME", "").strip()
    app_pw = os.environ.get("FILM2MEDIA_APP_PASSWORD", "").strip()
    if user and app_pw:
        token = base64.b64encode(("%s:%s" % (user, app_pw)).encode()).decode()
        headers["Authorization"] = "Basic " + token
    return headers


def fetch_player_files(candidate, kind, refresh=False, deadline=None):
    """Authenticated get_player_files; [] when unconfigured or rejected.

    Never raises for auth problems: expired cookie / bad app password must
    degrade to the mirrorUrl UX, not an error payload.
    """
    headers = _f2m_auth_headers()
    post_id = candidate.get("id")
    if not headers or not post_id:
        return []
    cache_key = "f2m:player:" + str(post_id)
    if not refresh:
        cached = cache_get(cache_key, CACHE_FOUND)
        if cached is not None:
            return cached
    for param in ("post_id", "id", "post"):
        url = film2media_bases()[0] + "/wp-json/f2m/v1/get_player_files?" + urllib.parse.urlencode({param: post_id})
        try:
            status, _, body = _get(url, headers, deadline=deadline)
        except SourceError:
            return []
        if status != 200:
            return []
        try:
            data = json.loads(body.decode("utf-8", "ignore"))
        except ValueError:
            data = body.decode("utf-8", "ignore")
        groups = _player_data_to_groups(data, kind)
        if groups:
            cache_put(cache_key, groups)
            return groups
        # 200 but no links for this param name: try the next spelling.
    return []


def _payload_from_candidates(candidates, spec, names, meta, key, refresh, deadline):
    for candidate in candidates[:8]:
        if spec["kind"] == "movie":
            matched = _matches_movie(candidate, names, meta.get("year"))
        else:
            matched = _matches_series(candidate, names)
        if not matched:
            continue
        page = fetch_candidate_content(candidate, spec["kind"], refresh, deadline=deadline)
        if spec["kind"] == "movie":
            groups = filter_movie_groups(parse_movie_page(page)) if page else []
            if not groups:
                groups = filter_movie_groups(
                    fetch_player_files(candidate, "movie", refresh, deadline=deadline))
            donyaye = donyaye_search_url(meta["original"] or meta["title"])
            payload = {
                "key": key, "status": "found", "checkedAt": _now(),
                "donyayeUrl": donyaye,
                "source": {"kind": "movie", "title": meta["title"] or meta["original"],
                           "url": candidate["url"],
                           "mirrorUrl": _mirror_url(candidate["url"]),
                           "donyayeUrl": donyaye},
                "groups": groups,
                "qualityReleased": has_good_quality_movie(groups),
            }
            if not groups:
                payload["linksUnavailable"] = True
            return normalize_download_payload(payload)
        seasons = filter_series_seasons(parse_series_page(page)) if page else []
        if not seasons:
            seasons = filter_series_seasons(
                fetch_player_files(candidate, "series", refresh, deadline=deadline))
        donyaye = donyaye_search_url(meta["original"] or meta["title"])
        payload = {
            "key": key, "status": "found", "checkedAt": _now(),
            "donyayeUrl": donyaye,
            "source": {"kind": "series", "title": meta["title"] or meta["original"],
                       "url": candidate["url"],
                       "mirrorUrl": _mirror_url(candidate["url"]),
                       "donyayeUrl": donyaye},
            "seasons": seasons,
            "qualityReleased": has_good_quality_series(seasons),
        }
        if not seasons:
            payload["linksUnavailable"] = True
        return normalize_download_payload(payload)
    return None


def _error_payload(key, meta, message):
    payload = {"key": key, "status": "error", "checkedAt": _now(),
               "error": message}
    title = (meta or {}).get("original") or (meta or {}).get("title")
    if title:
        payload["donyayeUrl"] = donyaye_search_url(title)
    return payload


def resolve_key(key, refresh=False, deadline=None):
    spec = parse_key(key)
    if not spec:
        return _not_found(key, reason="invalid-key")
    meta = None
    try:
        if deadline is None:
            meta = metadata(spec, refresh)
        else:
            meta = metadata(spec, refresh, deadline=deadline)
        names = []
        for value in (meta.get("original"), meta.get("title")):
            if value and value not in names:
                names.append(value)
        if not names:
            return _not_found(key, meta)

        # REST search only: HTML pages answer this server with a 403
        # anti-bot challenge. Try each known name until one matches.
        for name in names[:2]:
            candidates = _collect_candidates(
                spec["kind"], [name], _search, refresh, deadline
            )
            payload = _payload_from_candidates(
                candidates, spec, names, meta, key, refresh, deadline
            )
            if payload is not None:
                return payload
        return _not_found(key, meta)
    except SourceError as error:
        return _error_payload(key, meta, str(error))
    except urllib.error.HTTPError as error:
        return _error_payload(key, meta, "upstream HTTP %s" % error.code)
    except Exception as error:
        return _error_payload(key, meta, str(error))


DOWNLOAD_DEADLINE_SEC = 15.0


def match_downloads(keys, refresh=False):
    """Resolve up to MAX_KEYS stable keys, preferring the local cache.

    Resolution runs in a small thread pool so a slow key cannot block the
    whole batch; a global deadline returns the remaining keys as "pending"
    instead of making the client wait (and abort) forever.
    """
    if not isinstance(keys, (list, tuple)):
        return []

    unique = []
    seen = set()
    for raw_key in keys:
        if raw_key is None:
            continue
        key = str(raw_key).strip()[:120]
        if not key or key in seen:
            continue
        seen.add(key)
        unique.append(key)
        if len(unique) >= MAX_KEYS:
            break

    deadline = time.monotonic() + DOWNLOAD_DEADLINE_SEC
    results_map = {}

    def cached_result(key):
        if refresh:
            return None
        cached = cache_get(CACHE_PREFIX + key, CACHE_FOUND)
        if not isinstance(cached, dict) or cached.get("status") not in CACHEABLE_STATUSES:
            return None
        ttl = CACHE_NONE if cached.get("status") == "none" else CACHE_FOUND
        if time.time() - cached.get("cachedAt", 0) > ttl:
            return None
        out = {k: v for k, v in cached.items() if k != "cachedAt"}
        out.setdefault("key", key)
        source = out.get("source") if isinstance(out.get("source"), dict) else {}
        if source.get("url"):
            # Cached payloads may carry a pre-rotation domain; rebase both
            # URLs onto the current pair so buttons never open a dead host.
            source["url"] = _rebase_url(source["url"], film2media_bases()[0])
            source["mirrorUrl"] = _mirror_url(source["url"])
        if not out.get("donyayeUrl") and not source.get("donyayeUrl"):
            title = source.get("title") or (out.get("query") or [None])[0]
            if title:
                out["donyayeUrl"] = donyaye_search_url(title)
        try:
            normalize_download_payload(out)
        except Exception:
            pass
        return out

    # Serve cache hits synchronously before the worker pool. Otherwise four
    # slow uncached keys can saturate the pool and turn already-cached keys
    # into false "pending" results.
    pending_keys = []
    for key in unique:
        cached = cached_result(key)
        if cached is not None:
            results_map[key] = cached
        else:
            pending_keys.append(key)

    def resolve_one(key):
        if time.monotonic() >= deadline:
            return key, {"key": key, "status": "pending", "checkedAt": _now()}
        cached = cached_result(key)
        if cached is not None:
            return key, cached
        payload = resolve_key(key, refresh, deadline=deadline)
        if time.monotonic() >= deadline and payload.get("status") not in CACHEABLE_STATUSES:
            return key, {"key": key, "status": "pending", "checkedAt": _now()}
        if payload.get("status") in CACHEABLE_STATUSES:
            to_cache = dict(payload)
            to_cache["cachedAt"] = time.time()
            try:
                cache_put(CACHE_PREFIX + key, to_cache)
            except OSError:
                pass
        return key, payload

    def resolve_safe(key):
        try:
            return resolve_one(key)
        except Exception as error:  # isolate one key's failure from the batch
            return key, {
                "key": key,
                "status": "error",
                "checkedAt": _now(),
                "error": str(error),
            }

    executor = concurrent.futures.ThreadPoolExecutor(max_workers=4)
    futures = {
        executor.submit(resolve_safe, key): key
        for key in pending_keys
    }
    try:
        remaining = max(0.0, deadline - time.monotonic())
        done, not_done = concurrent.futures.wait(futures, timeout=remaining)
        for future in done:
            key = futures[future]
            try:
                _, payload = future.result()
                results_map[key] = payload
            except Exception as error:
                results_map[key] = {
                    "key": key,
                    "status": "error",
                    "checkedAt": _now(),
                    "error": str(error),
                }
        for future in not_done:
            future.cancel()
    finally:
        executor.shutdown(wait=False, cancel_futures=True)

    for key in unique:
        if key not in results_map:
            results_map[key] = {"key": key, "status": "pending", "checkedAt": _now()}

    return [results_map[key] for key in unique]
