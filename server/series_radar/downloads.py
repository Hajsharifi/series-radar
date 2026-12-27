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
_DONYAYE_EXCLUDED = ("t.me", "telegram.me", "telegram.org", "instagram.com",
                     "daramet.com", "myf2ms.top", "daneshpaz.top")
_HOST_RE = re.compile(
    r"(?:https?://)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+"
    r"(?:top|site|online|xyz|com|org|net|ir|info|club|live|fun|store))\b",
    re.I,
)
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

VOID_TAGS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link",
    "meta", "param", "source", "track", "wbr",
}
MEDIA_EXT = re.compile(r"\.(mkv|mp4|mov|avi|webm|m4v|ts)(\?|$)", re.I)
SEASON_EPISODE = re.compile(r"(?:^|[^a-z0-9])[sS](\d{1,2})[eE](\d{1,3})(?:[^0-9]|$)")


class SourceError(Exception):
    """Network/source-side failure — must never be cached as 'none'."""


# ---------------------------------------------------------------------------
# Keys, fingerprints and small helpers
# ---------------------------------------------------------------------------

def parse_key(key):
    """Return a stable spec for a client key, or None when it is malformed."""
    if not isinstance(key, str):
        return None
    parts = key.strip().split(":")
    if len(parts) == 2 and parts[0] == "movie" and parts[1].isdigit():
        return {"kind": "movie", "source": "tmdb", "id": int(parts[1])}
    if (len(parts) == 3 and parts[0] == "series"
            and parts[1] in ("tmdb", "tvmaze") and parts[2].isdigit()):
        return {"kind": "series", "source": parts[1], "id": int(parts[2])}
    return None


def fingerprint(url):
    """Stable id for a link: volatile ``?v=`` tokens are deliberately dropped."""
    parsed = urllib.parse.urlsplit(url or "")
    clean = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, "", ""))
    return hashlib.sha1(clean.encode("utf-8")).hexdigest()[:16]


def group_id(*parts):
    raw = "|".join(str(part or "") for part in parts)
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]


def is_cinema_rip_quality(quality):
    """Low-quality cinema-screen rips (HDTS / پرده سینما) the user does not want."""
    if not quality:
        return False
    q = str(quality).lower()
    return ("hdts" in q or "پرده" in q or "camrip" in q
            or q.strip() in ("cam", "ts", "telesync"))


def _good_quality(quality):
    """True for 720/1080 (incl. x265) non-cinema qualities."""
    if not quality or is_cinema_rip_quality(quality):
        return False
    q = str(quality).lower()
    return ("720" in q or "1080" in q)


def filter_movie_groups(groups):
    out = []
    for g in groups or []:
        items = []
        for it in (g.get("items") or []):
            q = it.get("quality")
            if is_cinema_rip_quality(q):
                continue
            items.append(it)
        if items:
            g = dict(g)
            g["items"] = items
            out.append(g)
    return out


def filter_series_seasons(seasons):
    out = []
    for s in seasons or []:
        groups = []
        for g in (s.get("groups") or []):
            eps = []
            for ep in (g.get("episodes") or []):
                q = ep.get("quality")
                if is_cinema_rip_quality(q):
                    continue
                eps.append(ep)
            if eps:
                g = dict(g)
                g["episodes"] = eps
                g["quality"] = sorted({ep.get("quality") for ep in eps if ep.get("quality")})
                groups.append(g)
        if groups:
            s = dict(s)
            s["groups"] = groups
            out.append(s)
    return out


def has_good_quality_movie(groups):
    for g in (groups or []):
        for it in (g.get("items") or []):
            if _good_quality(it.get("quality")):
                return True
    return False


def has_good_quality_series(seasons):
    for s in (seasons or []):
        for g in (s.get("groups") or []):
            for ep in (g.get("episodes") or []):
                if _good_quality(ep.get("quality")):
                    return True
    return False


def normalize_download_payload(payload):
    """Apply cinema-rip filter + qualityReleased flag (parser-agnostic)."""
    if not isinstance(payload, dict) or payload.get("status") != "found":
        return payload
    if payload.get("groups") is not None:
        payload["groups"] = filter_movie_groups(payload.get("groups") or [])
        payload["qualityReleased"] = has_good_quality_movie(payload["groups"])
    if payload.get("seasons") is not None:
        payload["seasons"] = filter_series_seasons(payload.get("seasons") or [])
        payload["qualityReleased"] = has_good_quality_series(payload["seasons"])
    return payload


def _now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _clean_text(fragment):
    text = re.sub(r"<[^>]+>", " ", fragment or "")
    text = htmlmod.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def _clean_search_query(query):
    """WP search returns nothing for titles containing ':' etc."""
    cleaned = re.sub(r"[^\w\s\u0600-\u06FF-]", " ", query or "", flags=re.UNICODE)
    return re.sub(r"\s+", " ", cleaned).strip()


def _rebase_url(url, base):
    """Same path/query on a different origin (domain rotation)."""
    parts = urllib.parse.urlsplit(url or "")
    if not parts.path:
        return base
    return base + parts.path + (("?" + parts.query) if parts.query else "")


def _mirror_url(url):
    return _rebase_url(url, film2media_bases()[1])


def parse_donyaye_bio(page_html):
    """Extract the current Donyaye Serial base URL from the channel bio.

    Tolerates format drift: the domain may appear bare or as a full URL,
    with or without the «آدرس سایت» label. Returns None when no plausible
    candidate is present.
    """
    match = re.search(
        r"tgme_page_description[^>]*>(.*?)</div>", page_html or "", re.S)
    bio = _clean_text(match.group(1)) if match else _clean_text(page_html)
    if not bio:
        return None
    # Prefer the first host mentioned after the «آدرس سایت» label.
    label = bio.find("آدرس سایت")
    segments = [bio[label:], bio] if label >= 0 else [bio]
    for segment in segments:
        for host in _HOST_RE.findall(segment):
            host = host.lower().strip(".")
            if any(host == bad or host.endswith("." + bad)
                   for bad in _DONYAYE_EXCLUDED):
                continue
            return "https://" + host
    return None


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


def _slug(text):
    text = htmlmod.unescape(text or "").lower()
    text = re.sub(r"[^a-z0-9]{1,}", "-", text)
    return text.strip("-")


def _tokens(text):
    return set(part for part in _slug(text).split("-") if len(part) > 1)


_SEQUEL_NUMBER = re.compile(
    r"(?:^|\b)(?:chapter|part|volume|vol)\s*[-:]?\s*(\d{1,2})(?:\b|$)",
    re.I,
)
_TRAILING_NUMBER = re.compile(r"(?:^|[\s:._-])(\d{1,2})(?=$|[\s:._-])")
_NUMBER_WORDS = {
    "one": "1", "two": "2", "three": "3", "four": "4", "five": "5",
    "six": "6", "seven": "7", "eight": "8", "nine": "9", "ten": "10",
}
_NUMBER_WORDS = {
    word: str(value) for value, word in enumerate(
        (
            "zero", "one", "two", "three", "four", "five", "six", "seven",
            "eight", "nine", "ten", "eleven", "twelve", "thirteen",
            "fourteen", "fifteen", "sixteen", "seventeen", "eighteen",
            "nineteen", "twenty",
        )
    )
}


def _ascii_digits(text):
    normalized = unicodedata.normalize("NFKC", htmlmod.unescape(text or "")).translate(
        str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
    )
    normalized = re.sub(r"\d+\.\d+", " ", normalized)
    return re.sub(
        r"\b(" + "|".join(_NUMBER_WORDS) + r")\b",
        lambda match: _NUMBER_WORDS[match.group(1).lower()],
        normalized,
        flags=re.I,
    )


def _sequel_number(text):
    """Return an explicit sequel number, ignoring release years."""
    normalized = _ascii_digits(text)
    normalized = re.sub(
        r"\b(one|two|three|four|five|six|seven|eight|nine|ten)\b",
        lambda match: _NUMBER_WORDS[match.group(1).lower()],
        normalized,
        flags=re.I,
    )
    normalized = re.sub(r"\d+\.\d+", " ", normalized)
    match = _SEQUEL_NUMBER.search(normalized)
    if match:
        return int(match.group(1))
    trailing = _TRAILING_NUMBER.findall(normalized)
    if trailing:
        number = int(trailing[-1])
        if number <= 99:
            return number
    return None


def _label_value(fragment, label):
    pattern = re.compile(
        r"<span[^>]*>\s*" + re.escape(label) + r"\s*:?\s*</span>(.*?)(?=<div|</div>|$)",
        re.S | re.I,
    )
    match = pattern.search(fragment or "")
    if not match:
        return ""
    value = re.sub(r"<[^>]+>", " ", match.group(1))
    value = htmlmod.unescape(value)
    value = re.sub(r"\s+", " ", value).strip(" :\u00a0")
    return "" if value in ("—", "-", "&mdash;") else value


# ---------------------------------------------------------------------------
# Minimal HTML access — balanced element extraction, no third-party deps
# ---------------------------------------------------------------------------

def _element_matches(html, tag):
    return list(re.finditer(r"<" + tag + r"\b([^>]*)>", html, re.I))


def _close_after(html, start, tag):
    """Find the index just after the closing tag matching the one at *start*."""
    depth = 0
    token = re.compile(r"<\s*(/?)\s*" + tag + r"\b[^>]*>", re.I)
    for match in token.finditer(html, start):
        if match.group(1):
            depth -= 1
            # The outer opening tag is consumed before this scan; its matching
            # close is the one that takes the counter below zero.
            if depth < 0:
                return match.end()
        elif not match.group(0).rstrip().endswith("/") and tag not in VOID_TAGS:
            depth += 1
    return -1


def elements(html, tag, class_name=None):
    """Return ``(start, end, outer_html, inner_html)`` for matching elements."""
    found = []
    for match in _element_matches(html, tag):
        attrs = match.group(1)
        if class_name:
            classes = re.search(r"class\s*=\s*[\"']([^\"']*)[\"']", attrs, re.I)
            if not classes or not re.search(r"\b" + re.escape(class_name) + r"\b", classes.group(1)):
                continue
        end = _close_after(html, match.end(), tag)
        if end < 0:
            continue
        found.append((match.start(), end, html[match.start():end], html[match.end():end]))
    return found


def _attr(tag_html, name):
    match = re.search(r"\b" + re.escape(name) + r"\s*=\s*([\"'])(.*?)\1", tag_html, re.S | re.I)
    return htmlmod.unescape(match.group(2)) if match else ""


def _first_tag(html, tag, class_name=None):
    found = elements(html, tag, class_name)
    return found[0] if found else None


def _is_media_url(url):
    if not url or url.startswith("#") or "playit=" in url or "require-login" in url:
        return False
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ("http", "https"):
        return False
    host = (parsed.netloc or "").lower()
    if any(bad in host for bad in ("subzone", "myf2ms.top")):
        return False
    return bool(MEDIA_EXT.search(parsed.path)) or "abrtech.top" in host or "mehracdn.com" in host


def _links(fragment, preferred_label=""):
    """Collect direct download anchors, de-duplicating the player icon copy."""
    by_url = {}
    for _, _, outer, inner in elements(fragment, "a"):
        tag = outer[:outer.find(">") + 1]
        href = _attr(tag, "href")
        candidates = []
        if _is_media_url(href):
            candidates.append(href)
        onclick = _attr(tag, "onclick")
        for quoted in re.findall(r"handleDownloadClick\(\s*['\"]([^'\"]+)['\"]", onclick, re.I):
            if _is_media_url(quoted):
                candidates.append(quoted)
        if not candidates:
            continue
        label = _clean_text(inner) or preferred_label
        for url in candidates:
            ident = fingerprint(url)
            old = by_url.get(ident)
            if old is None or (not old["label"] and label):
                by_url[ident] = {
                    "id": ident,
                    "url": url,
                    "label": label or "دانلود",
                    "filename": urllib.parse.unquote(urllib.parse.urlsplit(url).path.rsplit("/", 1)[-1]),
                }
    return list(by_url.values())


def _link_meta(links):
    for link in links:
        match = SEASON_EPISODE.search(link["filename"])
        if match:
            return int(match.group(1)), int(match.group(2))
    return None, None


# ---------------------------------------------------------------------------
# Page parsers
# ---------------------------------------------------------------------------

def parse_movie_page(page_html):
    """Parse a movie page into quality/variant groups with direct links.
    Deduplicates groups/links and guards against nested structures.
    Keeps all items (same quality with different encoders/notes are preserved)."""
    groups = []
    processed_group_ids = set()
    for _, _, outer, block in elements(page_html, "div", "download-list"):
        title = _first_tag(block, "p", "title")
        label = _clean_text(title[3]) if title else "دانلود"
        kind = ""
        first_tag = re.search(r"<div\b[^>]*>", outer)
        classes = _attr(first_tag.group(0), "class").lower() if first_tag else ""
        for candidate in ("dubbled", "hardsub", "softsub"):
            if candidate in classes:
                kind = candidate
                break
        group_id_key = group_id(kind, label, "movie")
        if group_id_key in processed_group_ids:
            continue
        processed_group_ids.add(group_id_key)
        
        items = []
        for _, _, _, li in elements(block, "li"):
            quality = _label_value(li, "کیفیت")
            if not quality:
                continue
            if is_cinema_rip_quality(quality):
                continue
            
            links = _links(li, "دانلود مستقیم")
            if not links:
                continue
            # Deduplicate links only
            unique_links = []
            seen_link_ids = set()
            for link in links:
                if link["id"] not in seen_link_ids:
                    unique_links.append(link)
                    seen_link_ids.add(link["id"])
            
            encoder = _label_value(li, "انکودر")
            items.append({
                "id": group_id(kind, quality, encoder or "unknown", "movie"),
                "quality": quality,
                "encoder": encoder,
                "note": _label_value(li, "توضیحات"),
                "size": _label_value(li, "میانگین حجم"),
                "links": unique_links,
            })
        if items:
            groups.append({
                "id": group_id_key,
                "label": label,
                "kind": kind,
                "items": items,
            })
    return groups


_PERSIAN_SEASON = {
    "اول": 1, "اولین": 1, "دوم": 2, "دومین": 2, "سوم": 3, "سومین": 3,
    "چهارم": 4, "چهارمین": 4, "پنجم": 5, "پنجمین": 5,
    "ششم": 6, "هفتم": 7, "هشتم": 8, "نهم": 9, "دهم": 10,
}


def _season_from_label(label):
    match = re.search(r"فصل\s*(\d+|[^\s]+)", label or "")
    if not match:
        return None
    raw = match.group(1)
    if raw.isdigit():
        return int(raw)
    return _PERSIAN_SEASON.get(raw)


def parse_series_page(page_html):
    """Parse a series page into seasons, variants and per-episode links.
    Deduplicates groups/episodes/links and guards against nested structures.
    Keeps separate variants (dubbled/hardsub/softsub) for the same season."""
    seasons = []
    # Track processed season+variant combinations to avoid true duplicates
    # while allowing different variants (dubbled vs hardsub) for same season
    processed_season_variants = set()
    
    for _, _, season_outer, season_inner in elements(page_html, "div", "download-season"):
        box = re.search(r'data-bs-target\s*=\s*["\']#(season-dlbox\d+)', season_outer)
        heading = ""
        if box:
            heading_match = re.search(
                r"<button\b[^>]*data-bs-target\s*=\s*[\"']#" + re.escape(box.group(1))
                + r"[\"'][^>]*>(.*?)</button>", page_html, re.S | re.I)
            if heading_match:
                heading = _clean_text(heading_match.group(1))
        season_fallback = _season_from_label(heading)
        season_number = season_fallback or 0
        
        # We'll determine the variant kind from the first group
        # For now, process all download-season blocks; dedupe at group level
        
        groups = []
        processed_group_ids = set()
        
        for _, _, outer, block in elements(season_inner, "div", "download-list"):
            first_tag = re.search(r"<div\b[^>]*>", outer)
            classes = _attr(first_tag.group(0), "class").lower() if first_tag else ""
            kind = next((c for c in ("dubbled", "hardsub", "softsub") if c in classes), "")
            title = _first_tag(block, "p", "title")
            label = _clean_text(title[3]) if title else "دانلود"
            group_id_key = group_id(kind, label, "series", season_fallback)
            
            # Skip duplicate groups (same kind+label+season)
            if group_id_key in processed_group_ids:
                continue
            processed_group_ids.add(group_id_key)
            
            episodes = {}
            processed_ep_keys = set()
            
            for _, _, _, li in elements(block, "li"):
                quality = _label_value(li, "کیفیت")
                if not quality:
                    continue
                if is_cinema_rip_quality(quality):
                    continue
                # A quality variant has one row per episode inside
                # ``series-downloaditems``; a plain li holds its links directly.
                rows = []
                processed_row_starts = set()
                for _, _, _, row in elements(li, "div", "d-flex"):
                    # Guard against nested d-flex elements
                    row_start = row[:100] if isinstance(row, str) else str(row)[:100]
                    if row_start in processed_row_starts:
                        continue
                    if _links(row):
                        rows.append(row)
                        processed_row_starts.add(row_start)
                if not rows:
                    rows = [li]
                for row in rows:
                    links = _links(row)
                    if not links:
                        continue
                    season_no, episode_no = _link_meta(links)
                    if season_no is None:
                        season_no = season_fallback
                    if episode_no is None:
                        match = re.search(r"قسمت\s*(\d+)", _clean_text(row))
                        episode_no = int(match.group(1)) if match else 0
                    if season_no is None:
                        season_no = 0
                    key = (season_no, episode_no, quality)
                    
                    # Skip duplicate episodes
                    if key in processed_ep_keys:
                        # Still merge any new links
                        entry = episodes.get(key)
                        if entry:
                            for link in links:
                                if not any(old["id"] == link["id"] for old in entry["links"]):
                                    entry["links"].append(link)
                        continue
                    processed_ep_keys.add(key)
                    
                    entry = episodes.setdefault(key, {
                        "season": season_no,
                        "number": episode_no,
                        "label": "قسمت " + str(episode_no).zfill(2),
                        "quality": quality,
                        "encoder": _label_value(li, "انکودر"),
                        "size": _label_value(li, "میانگین حجم"),
                        "links": [],
                    })
                    for link in links:
                        if not any(old["id"] == link["id"] for old in entry["links"]):
                            entry["links"].append(link)
            if episodes:
                groups.append({
                    "id": group_id_key,
                    "label": label,
                    "kind": kind,
                    "quality": sorted({ep["quality"] for ep in episodes.values()}),
                    "episodes": [episodes[key] for key in sorted(episodes)],
                })
        if groups:
            # Use the first group's season number, or fallback
            number = None
            for group in groups:
                for episode in group["episodes"]:
                    if episode["season"]:
                        number = episode["season"]
                        break
                if number:
                    break
            if number is None:
                number = season_fallback
            
            # Create a composite key for this season variant (season + variant kind)
            # This allows multiple variants (dubbled/hardsub) for the same season
            variant_key = (number or 0, tuple(sorted(g["kind"] for g in groups)))
            if variant_key in processed_season_variants:
                # This exact combination of variants for this season already processed
                continue
            processed_season_variants.add(variant_key)
            
            seasons.append({
                "number": number or 0,
                "label": _clean_text(heading) or ("فصل " + str(number) if number else "فصل"),
                "groups": groups,
            })
    seasons.sort(key=lambda season: season["number"] or 0)
    return seasons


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


def _detect_kind(text):
    t = (text or "").lower()
    if "hardsub" in t or "زیرنویس چسبیده" in t or "هاردساب" in t:
        return "hardsub"
    if "softsub" in t or "سافت" in t:
        return "softsub"
    if "dub" in t or "دوبله" in t:
        return "dubbled"
    return ""


def _detect_quality(text):
    m = re.search(r"(2160|1080|720|480|360)\s*p?|4k", (text or "").lower())
    if not m:
        return ""
    return "2160p" if m.group(0).startswith("4") else m.group(1) + "p"


def _walk_player_data(node, context=""):
    """Yield (url, context) and HTML strings from an unknown JSON shape."""
    if isinstance(node, str):
        if "download-list" in node or "download-season" in node:
            yield ("html", node, context)
        elif node.startswith(("http://", "https://")):
            yield ("url", node, context)
    elif isinstance(node, dict):
        scalars = " ".join(str(v) for v in node.values()
                           if isinstance(v, (str, int, float)))
        for key, value in node.items():
            yield from _walk_player_data(value, (context + " " + str(key) + " " + scalars).strip())
    elif isinstance(node, list):
        for value in node:
            yield from _walk_player_data(value, context)


def _player_data_to_groups(data, kind):
    """Best-effort conversion of get_player_files output to radar groups.

    The endpoint schema exposes no args and its response shape is unknown
    until credentials exist, so accept: HTML download boxes (existing
    parsers), or any JSON nesting of direct URLs with quality/kind hints
    in neighbouring fields or the URL itself.
    """
    urls = []
    for typ, value, context in _walk_player_data(data):
        if typ == "html":
            parsed = parse_series_page(value) if kind == "series" else parse_movie_page(value)
            if parsed:
                return parsed
        elif _is_media_url(value) or "download" in value.lower():
            urls.append((value, context))
    if not urls:
        return []
    seen = set()
    buckets = {}
    for url, context in urls:
        if url in seen:
            continue
        seen.add(url)
        haystack = context + " " + urllib.parse.unquote(url)
        vkind = _detect_kind(haystack)
        quality = _detect_quality(haystack) or "نامشخص"
        link = {"id": fingerprint(url), "label": "دانلود مستقیم", "url": url}
        if kind == "series":
            m = SEASON_EPISODE.search(haystack)
            season_no = int(m.group(1)) if m else 1
            episode_no = int(m.group(2)) if m else 0
            key = (season_no, vkind)
            bucket = buckets.setdefault(key, {})
            ep = bucket.setdefault((episode_no, quality), {
                "id": group_id(vkind, season_no, episode_no, quality, "series"),
                "episode": episode_no, "quality": quality, "links": []})
            ep["links"].append(link)
        else:
            bucket = buckets.setdefault(vkind, {})
            item = bucket.setdefault(quality, {
                "id": group_id(vkind, quality, "movie"), "quality": quality,
                "encoder": "", "note": "", "size": "", "links": []})
            item["links"].append(link)
    labels = {"dubbled": "دوبله فارسی", "hardsub": "زیرنویس چسبیده",
              "softsub": "زیرنویس نرم", "": "دانلود مستقیم"}
    if kind == "series":
        seasons = {}
        for (season_no, vkind), eps in sorted(buckets.items()):
            group = {"id": group_id(vkind, season_no, "series"),
                     "label": labels[vkind], "kind": vkind,
                     "episodes": sorted(eps.values(), key=lambda e: e["episode"])}
            seasons.setdefault(season_no, {"season": season_no, "groups": []})
            seasons[season_no]["groups"].append(group)
        return [seasons[n] for n in sorted(seasons)]
    return [{"id": group_id(vkind, labels[vkind], "movie"),
             "label": labels[vkind], "kind": vkind,
             "items": list(items.values())}
            for vkind, items in buckets.items()]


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
