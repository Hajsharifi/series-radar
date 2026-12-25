"""Playback source listing: CCloud direct files + Torrentio streams.

Phase 1 of the CineMoy-inspired sources feature. We only *list* sources;
playback happens on the phone (CCloud file hosts answer Iranian networks
only, so proxying through this server would break them anyway).

Two upstreams, both treated as best-effort third parties:

- CCloud: a Persian catalogue of dubbed / soft-subtitled direct files.
  Titles are matched by normalized name + year + type because the catalogue
  has no IMDb ids. Its app key lives in the server env (CCLOUD_API_KEY),
  never in git or in client code.
- Torrentio: a Stremio addon; streams are keyed by IMDb id and returned as
  magnet links the user can open in a torrent client.

Either source failing must not take the other down: ``get_sources`` always
returns both sections, each with its own status.
"""

import concurrent.futures
import hashlib
import json
import os
import re
import urllib.parse
import urllib.request

from .cache import cache_get, cache_put
from .config import CCLOUD_API_KEY, TORRENTIO_BASE
from .http import tmdb_get

__all__ = ["get_sources", "ccloud_items", "torrentio_items", "build_magnet"]

SOURCES_CACHE_TTL = 30 * 60
CCLOUD_HOSTS = (
    "https://server-hi-speed-iran.info",
    "https://hostinnegar.com",
    "https://windowsdiba.info",
)
CCLOUD_TIMEOUT = 8
TORRENTIO_TIMEOUT = 20
MAX_CLOUD_ITEMS = 16
MAX_TORRENT_ITEMS = 20
QUALITY_ORDER = {"4K": 0, "1080p": 1, "720p": 2, "SD": 3}
_QUALITY_PATTERNS = (
    (re.compile(r"2160|4k|uhd", re.I), "4K"),
    (re.compile(r"1080"), "1080p"),
    (re.compile(r"720"), "720p"),
    (re.compile(r"480|360"), "SD"),
)
_SEASON_WORDS = {
    "اول": 1, "دوم": 2, "سوم": 3, "چهارم": 4, "پنجم": 5, "ششم": 6,
    "هفتم": 7, "هشتم": 8, "نهم": 9, "دهم": 10, "یازدهم": 11, "دوازدهم": 12,
}


# --------------------------------------------------------------------------
# Shared helpers
# --------------------------------------------------------------------------

def normalize_title(value):
    """Lowercase, drop Arabic diacritics/ZWNJ and punctuation for matching."""
    text = str(value or "").lower()
    text = re.sub(r"[\u0640\u064b-\u065f\u200c]", "", text)
    text = re.sub(r"[^0-9a-z\u00c0-\uffff]+", " ", text)
    return " ".join(text.split())


def quality_of(text):
    for pattern, label in _QUALITY_PATTERNS:
        if pattern.search(str(text or "")):
            return label
    return "SD"


def _ccloud_key():
    # Read at call time so tests/ops can inject it via the environment.
    return CCLOUD_API_KEY or os.environ.get("CCLOUD_API_KEY", "")


def _safe_error(exc):
    message = "%s: %s" % (type(exc).__name__, exc)
    key = _ccloud_key()
    if key:
        message = message.replace(key, "***")
    return message[:160]


# --------------------------------------------------------------------------
# CCloud
# --------------------------------------------------------------------------

def _ccloud_fetch_once(host, path):
    request = urllib.request.Request(
        host + path, headers={"User-Agent": "okhttp/4.12.0"}
    )
    with urllib.request.urlopen(request, timeout=CCLOUD_TIMEOUT) as response:
        # Mirrors sometimes answer JSON with a text/html content type.
        return json.loads(response.read().decode("utf-8", "ignore"))


def ccloud_get(path):
    """Ask every mirror at once; the first parseable answer wins.

    A blocked mirror must not add its full timeout to every call.
    """
    cache_key = "ccloud_" + hashlib.sha256(path.encode("utf-8")).hexdigest()[:32]
    cached = cache_get(cache_key, SOURCES_CACHE_TTL)
    if cached is not None:
        return cached
    errors = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(CCLOUD_HOSTS)) as pool:
        futures = [pool.submit(_ccloud_fetch_once, host, path) for host in CCLOUD_HOSTS]
        for future in concurrent.futures.as_completed(futures):
            try:
                data = future.result()
            except Exception as exc:  # noqa: BLE001 - collected, re-raised below
                errors.append(exc)
                continue
            cache_put(cache_key, data)
            return data
    raise errors[0] if errors else RuntimeError("CCloud unreachable")


def _title_score(got, want):
    if not got or not want:
        return 0
    if got == want:
        return 100
    if got.startswith(want) or want.startswith(got):
        return 70
    if got in want or want in got:
        return 45
    return 0


def rank_posters(posters, name, year, want_type):
    """Best catalogue matches first; weak matches are dropped entirely."""
    want = normalize_title(name)
    scored = []
    for poster in posters or []:
        if not isinstance(poster, dict):
            continue
        title_score = _title_score(normalize_title(poster.get("title")), want)
        if title_score == 0:
            continue  # type + year alone must never count as a match
        score = (40 if poster.get("type") == want_type else 0) + title_score
        poster_year = int(poster.get("year") or 0) if str(poster.get("year") or "").isdigit() else 0
        if year and poster_year:
            if poster_year == year:
                score += 25
            elif abs(poster_year - year) <= 1:
                score += 10
            else:
                score -= 15
        if score >= 40:
            scored.append((score, poster))
    scored.sort(key=lambda pair: -pair[0])
    return [poster for _, poster in scored]


def _file_name(url):
    tail = str(url or "").split("/").pop().split("?")[0]
    return urllib.parse.unquote(tail)


def _kind_of(label):
    text = str(label or "")
    if re.search(r"دوبله|dubbed|\bdub\b", text, re.I):
        return "dub"
    if re.search(r"زیرنویس|soft-?sub|subbed|\bsub\b", text, re.I):
        return "softsub"
    return ""


def _is_trailer(source):
    return bool(re.search(r"تیزر|trailer|/tizer", "%s %s" % (source.get("quality"), source.get("url")), re.I))


def _to_direct_item(source):
    url = str((source or {}).get("url") or "")
    if not re.match(r"https?://", url, re.I) or _is_trailer(source):
        return None
    label = re.sub(r"\s+", " ", str(source.get("quality") or "")).strip()
    filename = _file_name(url)
    return {
        "url": url,
        "quality": quality_of("%s %s" % (label, filename)),
        "kind": _kind_of(label) or _kind_of(filename),
        "label": label or filename,
        "filename": filename,
    }


def episode_files(poster, season, episode):
    """Series posters carry every episode file in one flat SxxExx list."""
    if not season or not episode:
        return []
    pattern = re.compile(r"s0?%d[ ._-]*e0?%d(?!\d)" % (season, episode), re.I)
    return [s for s in (poster.get("sources") or []) if pattern.search(_file_name(s.get("url")))]


def season_number_from_title(title):
    text = str(title or "")
    # Longest word first: یازدهم contains دهم.
    for word, number in sorted(_SEASON_WORDS.items(), key=lambda pair: -len(pair[0])):
        if word in text:
            return number
    match = re.search(r"فصل\s*(\d+)|season\s*(\d+)", text, re.I)
    if match:
        return int(match.group(1) or match.group(2))
    return 0


def _season_index_files(series_id, season, episode, fetch):
    """Fallback: seasons grouped as «فصل اول 720 زیرنویس» with episode lists."""
    try:
        pools = fetch("/api/season/by/serie/%d/%s/" % (int(series_id or 0), _ccloud_key()))
    except Exception:
        return []
    for pool in pools or []:
        if not isinstance(pool, dict) or season_number_from_title(pool.get("title")) != season:
            continue
        for index, entry in enumerate(pool.get("episodes") or []):
            digits = re.search(r"\d+", str(entry.get("title") or ""))
            number = int(digits.group(0)) if digits else index + 1
            if number == episode and entry.get("sources"):
                label = re.sub(r"فصل\s+\S+\s*", "", str(pool.get("title") or ""))
                return [
                    dict(source, quality=source.get("quality") or label)
                    for source in entry["sources"]
                ]
    return []


def ccloud_items(title, year, media_type, season=0, episode=0, fetch=None):
    """Direct Persian files for one title/episode, best quality first."""
    if not _ccloud_key():
        raise RuntimeError("CCLOUD_API_KEY is not configured")
    fetch = fetch or ccloud_get
    want_type = "serie" if media_type == "tv" else "movie"
    search = fetch("/api/search/%s/%s/" % (urllib.parse.quote(title), _ccloud_key()))
    posters = rank_posters((search or {}).get("posters"), title, year, want_type)
    items = []
    for poster in posters[:5]:
        if want_type == "movie":
            files = poster.get("sources") or []
        else:
            files = episode_files(poster, season, episode)
            if not files:
                files = _season_index_files(poster.get("id"), season, episode, fetch)
        for source in files:
            item = _to_direct_item(source)
            if item:
                items.append(item)
        if items:
            break
    seen = set()
    unique = []
    for item in items:
        if item["url"] not in seen:
            seen.add(item["url"])
            unique.append(item)
    unique.sort(key=lambda i: (QUALITY_ORDER.get(i["quality"], 9), 0 if i["kind"] == "dub" else 1))
    return unique[:MAX_CLOUD_ITEMS]


# --------------------------------------------------------------------------
# Torrentio (Stremio addon protocol)
# --------------------------------------------------------------------------

def build_magnet(info_hash, name="", trackers=(), file_idx=None):
    if not info_hash:
        return ""
    parts = ["magnet:?xt=urn:btih:%s" % info_hash]
    if name:
        parts.append("dn=" + urllib.parse.quote(name))
    for tracker in trackers or ():
        if tracker:
            parts.append("tr=" + urllib.parse.quote(tracker, safe=""))
    if file_idx is not None:
        # BEP 53 select-only: ask the client for just this file of the torrent.
        parts.append("so=%s" % file_idx)
    return "&".join(parts)


def _parse_torrentio_stream(stream):
    if not isinstance(stream, dict):
        return None
    title_text = str(stream.get("title") or stream.get("description") or "")
    name_text = str(stream.get("name") or "")
    lines = [line.strip() for line in title_text.split("\n") if line.strip()]
    release = lines[0] if lines else ""
    seeders_match = re.search(r"👤\s*(\d+)", title_text)
    size_match = re.search(r"💾\s*([\d.]+\s*[KMGT]B)", title_text)
    provider_match = re.search(r"⚙️\s*([^\n]+)", title_text)
    filename = ((stream.get("behaviorHints") or {}).get("filename") or "").strip()
    trackers = [
        str(source)[len("tracker:"):]
        for source in (stream.get("sources") or [])
        if str(source).startswith("tracker:")
    ]
    magnet = build_magnet(
        str(stream.get("infoHash") or "").strip(),
        filename or release,
        trackers,
        stream.get("fileIdx"),
    )
    url = str(stream.get("url") or "")
    if url and re.search(r"/health(\?|$)", url):
        return None
    if not magnet and not url:
        return None
    return {
        "quality": quality_of("%s %s" % (name_text, release)),
        "release": release or filename,
        "filename": filename,
        "seeders": int(seeders_match.group(1)) if seeders_match else 0,
        "size": size_match.group(1).replace(" ", "") if size_match else "",
        "provider": provider_match.group(1).strip() if provider_match else "",
        "magnet": magnet,
        "url": url,
    }


def torrentio_items(imdb_id, media_type, season=0, episode=0, fetch=None):
    if not imdb_id:
        raise RuntimeError("no IMDb id for this title")
    stream_type = "series" if media_type == "tv" else "movie"
    stream_id = imdb_id
    if media_type == "tv":
        stream_id = "%s:%d:%d" % (imdb_id, season or 1, episode or 1)
    url = "%s/stream/%s/%s.json" % (TORRENTIO_BASE.rstrip("/"), stream_type, stream_id)
    if fetch is not None:
        data = fetch(url)
    else:
        cache_key = "torrentio_" + hashlib.sha256(url.encode("utf-8")).hexdigest()[:32]
        data = cache_get(cache_key, SOURCES_CACHE_TTL)
        if data is None:
            request = urllib.request.Request(url, headers={"User-Agent": "SeriesRadar/1.0"})
            with urllib.request.urlopen(request, timeout=TORRENTIO_TIMEOUT) as response:
                data = json.loads(response.read().decode("utf-8", "ignore"))
            cache_put(cache_key, data)
    items = []
    for stream in (data or {}).get("streams") or []:
        item = _parse_torrentio_stream(stream)
        if item:
            items.append(item)
    items.sort(key=lambda i: (QUALITY_ORDER.get(i["quality"], 9), -i["seeders"]))
    # Torrentio's quality sort would fill the whole list with 4K releases;
    # cap each quality so 1080p/720p options stay visible on a phone.
    per_quality = {}
    capped = []
    for item in items:
        count = per_quality.get(item["quality"], 0)
        if count >= 8:
            continue
        per_quality[item["quality"]] = count + 1
        capped.append(item)
        if len(capped) >= MAX_TORRENT_ITEMS:
            break
    return capped


# --------------------------------------------------------------------------
# Combined endpoint payload
# --------------------------------------------------------------------------

def _resolve_title(media_type, tmdb_id):
    detail = tmdb_get(
        "/%s/%d" % (media_type, tmdb_id),
        {"language": "en-US", "append_to_response": "external_ids"},
        cache_ttl=86400,
    )
    title = detail.get("title") or detail.get("name") or ""
    original = detail.get("original_title") or detail.get("original_name") or ""
    date = detail.get("release_date") or detail.get("first_air_date") or ""
    year_match = re.match(r"(\d{4})", str(date))
    imdb_id = (detail.get("external_ids") or {}).get("imdb_id") or detail.get("imdb_id") or ""
    return {
        "title": original or title,
        "displayTitle": title,
        "year": int(year_match.group(1)) if year_match else 0,
        "imdbId": imdb_id,
    }


def _section(fn):
    try:
        items = fn()
    except Exception as exc:  # noqa: BLE001 - per-source status, never a 500
        return {"status": "error", "items": [], "error": _safe_error(exc)}
    return {"status": "ok" if items else "empty", "items": items}


def get_sources(media_type, tmdb_id, season=0, episode=0, force=False):
    if media_type == "tv":
        season = season or 1
        episode = episode or 1
    cache_key = "sources_%s_%d_%d_%d" % (media_type, tmdb_id, season, episode)
    if not force:
        cached = cache_get(cache_key, SOURCES_CACHE_TTL)
        if cached is not None:
            return cached
    meta = _resolve_title(media_type, tmdb_id)
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        ccloud_future = pool.submit(
            _section,
            lambda: ccloud_items(meta["title"], meta["year"], media_type, season, episode),
        )
        torrentio_future = pool.submit(
            _section,
            lambda: torrentio_items(meta["imdbId"], media_type, season, episode),
        )
        ccloud = ccloud_future.result()
        torrentio = torrentio_future.result()
    payload = {
        "type": media_type,
        "tmdbId": tmdb_id,
        "season": season or None,
        "episode": episode or None,
        "title": meta["displayTitle"] or meta["title"],
        "year": meta["year"] or None,
        "imdbId": meta["imdbId"] or None,
        "ccloud": ccloud,
        "torrentio": torrentio,
    }
    # Cache only when at least one source answered; a double outage should
    # be retried on the next open, not remembered for half an hour.
    if ccloud["status"] != "error" or torrentio["status"] != "error":
        cache_put(cache_key, payload)
    return payload
