"""Automatic Persian subtitles for direct playback (MX Player).

Providers, all best-effort and independently degradable:

- OpenSubtitles legacy REST (``rest.opensubtitles.org``): works without a
  personal key and carries the richest metadata (downloads, rating,
  encoding, CD count). This is the primary source.
- OpenSubtitles v3 Stremio addon (``opensubtitles-v3.strem.io``): also
  keyless; merged in as a second opinion / fallback, deduped by file id.
- SubDL (``api.subdl.com``): only when ``SUBDL_API_KEY`` is configured in
  the server env. Without a key it answers 403, so it stays disabled and
  the keyless sources carry the feature. No key is ever committed.

The search endpoint returns ranked Persian options whose ``url`` points
back at *our* ``/api/subtitles/file.srt`` endpoint, never at the provider.
Fetching a chosen subtitle re-resolves it through the (cached) provider
search by id, so the only URLs ever downloaded are ones a provider just
returned for that exact title/episode, and even those must pass a strict
host allowlist (checked again on every redirect hop). There is no open
proxy: a caller cannot supply a URL at all.

Downloaded files are normalized to UTF-8 SRT: gzip/zip unpacking,
Windows-1256/1252 -> UTF-8, Arabic ي/ك -> Persian ی/ک, and basic
WebVTT/ASS conversion. MX Player then just fetches a plain .srt from our
origin over HTTPS.
"""

import base64
import concurrent.futures
import gzip
import hashlib
import io
import json
import math
import os
import re
import urllib.error
import urllib.parse
import urllib.request
import zipfile

from .cache import cache_get, cache_put
from .config import SUBDL_API_KEY
from .sources import _resolve_title

__all__ = [
    "get_subtitles",
    "get_subtitle_file",
    "parse_opensubtitles",
    "parse_stremio",
    "parse_subdl",
    "rank_subtitles",
    "normalize_subtitle_bytes",
    "decode_subtitle_text",
    "is_allowed_download_url",
    "SubtitleNotFound",
]

SEARCH_CACHE_TTL = 6 * 3600
FILE_CACHE_TTL = 7 * 86400
SEARCH_TIMEOUT = 15
DOWNLOAD_TIMEOUT = 20
MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024
MAX_SUBTITLE_BYTES = 5 * 1024 * 1024
MAX_ITEMS = 20
PERSIAN_LANGS = {"per", "fas", "fa"}
SUPPORTED_FORMATS = {"srt", "ass", "ssa", "vtt"}
# A real subtitle has cue timings; anything else is an error page in disguise.
_SRT_TIMING = re.compile(r"\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->")

_OPENSUBTITLES_REST = "https://rest.opensubtitles.org"
_STREMIO_ADDON = "https://opensubtitles-v3.strem.io"
_SUBDL_API = "https://api.subdl.com/api/v1/subtitles"
# Download hosts a provider response may legitimately point at. Anything
# else (including after a redirect) is refused: SSRF guard, no open proxy.
_DOWNLOAD_HOSTS = (
    re.compile(r"^dl\.opensubtitles\.org$"),
    re.compile(r"^subs\d*\.strem\.io$"),
    re.compile(r"^dl\.subdl\.com$"),
)
_RELEASE_TOKENS = (
    "2160p", "1080p", "720p", "480p", "bluray", "blu-ray", "web-dl", "webdl",
    "webrip", "hdtv", "dvdrip", "x264", "x265", "hevc", "av1", "remux",
    "atmos", "ddp5", "aac",
)


class SubtitleNotFound(LookupError):
    """The requested subtitle id is not in the provider results."""


# --------------------------------------------------------------------------
# Provider parsing (pure functions; fixtures in tests)
# --------------------------------------------------------------------------

def _int(value, default=0):
    try:
        return int(float(str(value)))
    except (TypeError, ValueError):
        return default


def _float(value, default=0.0):
    try:
        return float(str(value))
    except (TypeError, ValueError):
        return default


def _format_of(filename, declared=""):
    fmt = str(declared or "").strip().lower().lstrip(".")
    if fmt in SUPPORTED_FORMATS:
        return fmt
    match = re.search(r"\.(srt|ass|ssa|vtt)$", str(filename or ""), re.I)
    return match.group(1).lower() if match else ""


def _file_id_of(url):
    """Numeric OpenSubtitles file id inside a download URL, for dedupe."""
    match = re.search(r"/file(?:ad)?/(\d+)", str(url or ""))
    return match.group(1) if match else ""


def parse_opensubtitles(payload, media_type, season=0, episode=0):
    """Legacy REST rows -> internal items (download URL stays server-side)."""
    items = []
    for row in payload or []:
        if not isinstance(row, dict):
            continue
        if str(row.get("SubLanguageID") or "").lower() not in PERSIAN_LANGS:
            continue
        filename = str(row.get("SubFileName") or "").strip()
        fmt = _format_of(filename, row.get("SubFormat"))
        download = str(row.get("SubDownloadLink") or "").strip()
        if fmt not in SUPPORTED_FORMATS or not download:
            continue
        if media_type == "tv":
            row_season = _int(row.get("SeriesSeason"))
            row_episode = _int(row.get("SeriesEpisode"))
            if row_season and season and row_season != season:
                continue
            if row_episode and episode and row_episode != episode:
                continue
        file_id = _file_id_of(download) or str(row.get("IDSubtitleFile") or "")
        if not file_id:
            continue
        items.append({
            "id": "os:" + file_id,
            "provider": "opensubtitles",
            "release": str(row.get("MovieReleaseName") or "").strip() or filename,
            "filename": filename,
            "language": "fa",
            "format": fmt,
            "downloads": _int(row.get("SubDownloadsCnt")),
            "rating": _float(row.get("SubRating")),
            "hearingImpaired": str(row.get("SubHearingImpaired")) == "1",
            "autoTranslated": str(row.get("SubAutoTranslation")) == "1",
            "trusted": str(row.get("SubFromTrusted")) == "1",
            "featured": str(row.get("SubFeatured")) == "1",
            "cds": max(1, _int(row.get("SubSumCD"), 1)),
            "_downloadUrl": download,
            "_encoding": str(row.get("SubEncoding") or ""),
            "_fileId": file_id,
        })
    return items


def parse_stremio(payload, media_type, season=0, episode=0):
    """OpenSubtitles v3 addon rows (Persian = ``fas``) -> internal items."""
    items = []
    for row in (payload or {}).get("subtitles") or []:
        if not isinstance(row, dict):
            continue
        if str(row.get("lang") or "").lower() not in PERSIAN_LANGS:
            continue
        filename = str(row.get("subtitleFileName") or "").strip()
        fmt = _format_of(filename) or "srt"
        download = str(row.get("url") or "").strip()
        if fmt not in SUPPORTED_FORMATS or not download:
            continue
        if media_type == "tv":
            row_season = _int(row.get("season"))
            row_episode = _int(row.get("episode"))
            if row_season and season and row_season != season:
                continue
            if row_episode and episode and row_episode != episode:
                continue
        file_id = _file_id_of(download) or str(row.get("id") or "")
        if not file_id:
            continue
        items.append({
            "id": "stremio:" + file_id,
            "provider": "stremio",
            "release": str(row.get("movieReleaseName") or "").strip() or filename,
            "filename": filename,
            "language": "fa",
            "format": fmt,
            "downloads": 0,
            "rating": 0.0,
            "hearingImpaired": False,
            "autoTranslated": False,
            "trusted": False,
            "featured": False,
            "cds": 1,
            "_downloadUrl": download,
            "_encoding": str(row.get("SubEncoding") or ""),
            "_fileId": file_id,
        })
    return items


def parse_subdl(payload, media_type, season=0, episode=0):
    """SubDL rows (only queried with a configured key) -> internal items."""
    items = []
    for row in (payload or {}).get("subtitles") or []:
        if not isinstance(row, dict):
            continue
        # Real API shape: language="FA", lang="Farsi_Persian" (older docs
        # showed lang="FA"). Accept either field.
        lang_code = str(row.get("language") or "").upper()
        lang_name = str(row.get("lang") or "").upper()
        if lang_code not in ("FA", "PER", "FAS") and \
                lang_name not in ("FA", "PER", "FAS", "FARSI_PERSIAN", "PERSIAN", "FARSI"):
            continue
        # Strip the query: SubDL embeds ?api_key=... in download URLs and
        # the file downloads fine without it; never cache the key on disk.
        path = str(row.get("url") or "").strip().split("?")[0]
        if not path:
            continue
        download = path if path.startswith("http") else "https://dl.subdl.com" + (
            path if path.startswith("/") else "/" + path)
        name = str(row.get("name") or row.get("release_name") or "").strip()
        fmt = _format_of(name) or "srt"  # SubDL ships zips; inner file decides
        if media_type == "tv" and not row.get("full_season"):
            row_season = _int(row.get("season"))
            row_episode = _int(row.get("episode_from") or row.get("episode"))
            if row_season and season and row_season != season:
                continue
            if row_episode and episode and row_episode != episode:
                continue
        digest = hashlib.sha256(download.encode("utf-8")).hexdigest()[:24]
        items.append({
            "id": "subdl:" + digest,
            "provider": "subdl",
            "release": str(row.get("release_name") or "").strip() or name,
            "filename": name,
            "language": "fa",
            "format": fmt,
            "downloads": _int(row.get("downloads")),
            "rating": 0.0,
            "hearingImpaired": bool(row.get("hi")),
            "autoTranslated": False,
            "trusted": False,
            "featured": False,
            "cds": 1,
            "_downloadUrl": download,
            "_encoding": "",
            "_fileId": "",
        })
    return items


# --------------------------------------------------------------------------
# Ranking
# --------------------------------------------------------------------------

def _release_overlap(item, release_hint):
    if not release_hint:
        return 0
    hint = str(release_hint).lower()
    text = ("%s %s" % (item.get("release"), item.get("filename"))).lower()
    score = 0
    for token in _RELEASE_TOKENS:
        if token in hint and token in text:
            score += 6
    # Same release group (tail after the last dash) is the strongest signal
    # that timings will line up with the file being played.
    group = re.search(r"-([a-z0-9]+)(?:\.[a-z0-9]{2,4})?$", hint)
    if group and len(group.group(1)) >= 3 and group.group(1) in text:
        score += 15
    return score


def subtitle_score(item, release_hint=""):
    score = math.log10(1 + max(0, item.get("downloads") or 0)) * 20
    score += min(10.0, max(0.0, item.get("rating") or 0.0))
    if item.get("trusted"):
        score += 8
    if item.get("featured"):
        score += 5
    if item.get("format") == "srt":
        score += 4
    if (item.get("cds") or 1) > 1:
        score -= 40  # split-CD subtitles only cover part of the film
    if item.get("hearingImpaired"):
        score -= 6
    if item.get("autoTranslated"):
        score -= 25
    if re.search(r"(hdcam|cam|ts|telesync|hdts)",
                 ("%s %s" % (item.get("release"), item.get("filename"))).lower()):
        score -= 30  # camera-release timings rarely fit a clean direct file
    score += _release_overlap(item, release_hint)
    return round(score, 2)


def rank_subtitles(items, release_hint=""):
    ranked = sorted(
        items,
        key=lambda item: (-subtitle_score(item, release_hint),
                          -(item.get("downloads") or 0),
                          item.get("filename") or ""),
    )
    top = ranked[:MAX_ITEMS]
    # SubDL rows carry no download counts, so pure score ranking buries
    # every one of them under OpenSubtitles whenever that source is rich.
    # Reserve a few slots for the best of each other provider so the
    # alternatives list really offers a second source.
    reserved = []
    for provider in ("subdl", "stremio"):
        best = [i for i in ranked if i.get("provider") == provider][:5]
        reserved.extend(i for i in best if i not in top)
    if reserved:
        keep = top[:MAX_ITEMS - len(reserved)]
        top = sorted(keep + reserved,
                     key=lambda item: (-subtitle_score(item, release_hint),
                                       -(item.get("downloads") or 0),
                                       item.get("filename") or ""))
    return top


def _merge(items):
    """Dedupe by OpenSubtitles file id, preferring richer legacy metadata."""
    by_key = {}
    order = []
    for item in items:
        key = item.get("_fileId") or item["id"]
        existing = by_key.get(key)
        if existing is None:
            by_key[key] = item
            order.append(key)
        elif existing["provider"] != "opensubtitles" and item["provider"] == "opensubtitles":
            by_key[key] = item
    return [by_key[key] for key in order]


# --------------------------------------------------------------------------
# Provider fetching
# --------------------------------------------------------------------------

def _fetch_json(url, headers=None, timeout=SEARCH_TIMEOUT):
    request = urllib.request.Request(url, headers=headers or {})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return json.loads(response.read(MAX_DOWNLOAD_BYTES).decode("utf-8", "ignore"))


def _imdb_numeric(imdb_id):
    match = re.fullmatch(r"tt(\d{1,10})", str(imdb_id or "").strip())
    return match.group(1).lstrip("0") or "0" if match else ""


def _fetch_opensubtitles(imdb_id, media_type, season, episode, fetch=None):
    numeric = _imdb_numeric(imdb_id)
    if not numeric:
        raise RuntimeError("no IMDb id for this title")
    if media_type == "tv":
        path = "/search/episode-%d/imdbid-%s/season-%d/sublanguageid-per" % (
            episode or 1, numeric, season or 1)
    else:
        path = "/search/imdbid-%s/sublanguageid-per" % numeric
    if fetch is not None:
        payload = fetch(_OPENSUBTITLES_REST + path)
    else:
        payload = _fetch_json(
            _OPENSUBTITLES_REST + path,
            headers={"User-Agent": "TemporaryUserAgent",
                     "X-User-Agent": "TemporaryUserAgent"},
        )
    if not isinstance(payload, list):
        raise RuntimeError("unexpected OpenSubtitles response")
    return parse_opensubtitles(payload, media_type, season, episode)


def _fetch_stremio(imdb_id, media_type, season, episode, fetch=None):
    if not _imdb_numeric(imdb_id):
        raise RuntimeError("no IMDb id for this title")
    if media_type == "tv":
        url = "%s/subtitles/series/%s:%d:%d.json" % (
            _STREMIO_ADDON, imdb_id, season or 1, episode or 1)
    else:
        url = "%s/subtitles/movie/%s.json" % (_STREMIO_ADDON, imdb_id)
    if fetch is not None:
        payload = fetch(url)
    else:
        payload = _fetch_json(url, headers={"User-Agent": "SeriesRadar/1.0"})
    return parse_stremio(payload, media_type, season, episode)


def _subdl_key():
    return SUBDL_API_KEY or os.environ.get("SUBDL_API_KEY", "")


def _fetch_subdl(imdb_id, title, year, media_type, season, episode, fetch=None):
    key = _subdl_key()
    if not key:
        raise RuntimeError("SUBDL_API_KEY is not configured")
    params = {
        "api_key": key,
        "languages": "FA",
        "type": "tv" if media_type == "tv" else "movie",
        "subs_per_page": "30",
    }
    if _imdb_numeric(imdb_id):
        params["imdb_id"] = imdb_id
    else:
        params["film_name"] = title
        if year:
            params["year"] = str(year)
    if media_type == "tv":
        params["season_number"] = str(season or 1)
        params["episode_number"] = str(episode or 1)
    url = _SUBDL_API + "?" + urllib.parse.urlencode(params)
    if fetch is not None:
        payload = fetch(url)
    else:
        payload = _fetch_json(url, headers={"User-Agent": "SeriesRadar/1.0"})
    return parse_subdl(payload, media_type, season, episode)


def _search_internal(media_type, tmdb_id, season, episode, force=False, fetchers=None):
    """Merged internal items (with server-only download URLs) + statuses."""
    cache_key = "subtitles_v1_%s_%d_%d_%d" % (media_type, tmdb_id, season, episode)
    if not force and fetchers is None:
        cached = cache_get(cache_key, SEARCH_CACHE_TTL)
        if isinstance(cached, dict) and "items" in cached:
            return cached
    meta = _resolve_title(media_type, tmdb_id)
    fetchers = fetchers or {}
    jobs = {
        "opensubtitles": lambda: _fetch_opensubtitles(
            meta["imdbId"], media_type, season, episode,
            fetch=fetchers.get("opensubtitles")),
        "stremio": lambda: _fetch_stremio(
            meta["imdbId"], media_type, season, episode,
            fetch=fetchers.get("stremio")),
    }
    if _subdl_key() or "subdl" in fetchers:
        jobs["subdl"] = lambda: _fetch_subdl(
            meta["imdbId"], meta["title"], meta["year"], media_type,
            season, episode, fetch=fetchers.get("subdl"))
    providers = {}
    merged = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(jobs)) as pool:
        futures = {name: pool.submit(fn) for name, fn in jobs.items()}
        for name, future in futures.items():
            try:
                found = future.result()
            except Exception:  # noqa: BLE001 - per-provider status, never a 500
                providers[name] = "error"
                continue
            providers[name] = "ok" if found else "empty"
            merged.extend(found)
    if "subdl" not in providers:
        providers["subdl"] = "disabled"
    result = {
        "meta": meta,
        "providers": providers,
        "items": _merge(merged),
    }
    # Remember a clean answer (even an empty one) for a few hours; remember
    # nothing when every provider failed, so the next open retries.
    if fetchers is None and any(
            status in ("ok", "empty") for status in providers.values()):
        try:
            cache_put(cache_key, result)
        except Exception:
            pass
    return result


def _public_item(item, media_type, tmdb_id, season, episode, release_hint=""):
    query = {"type": media_type, "tmdb_id": str(tmdb_id), "sub": item["id"]}
    if media_type == "tv":
        query["season"] = str(season)
        query["episode"] = str(episode)
    return {
        "id": item["id"],
        "provider": item["provider"],
        "release": item["release"],
        "filename": item["filename"],
        "language": "fa",
        "format": item["format"],
        "downloads": item["downloads"],
        "rating": item["rating"],
        "hearingImpaired": item["hearingImpaired"],
        "score": subtitle_score(item, release_hint),
        # Our normalized .srt endpoint (path only; the client absolutizes
        # it against the API origin MX Player will fetch from).
        "url": "/api/subtitles/file.srt?" + urllib.parse.urlencode(query),
    }


def get_subtitles(media_type, tmdb_id, season=0, episode=0, release_hint="",
                  force=False, fetchers=None):
    if media_type == "tv":
        season = season or 1
        episode = episode or 1
    result = _search_internal(media_type, tmdb_id, season, episode, force, fetchers)
    ranked = rank_subtitles(result["items"], release_hint)
    meta = result["meta"]
    return {
        "type": media_type,
        "tmdbId": tmdb_id,
        "season": season or None,
        "episode": episode or None,
        "title": meta.get("displayTitle") or meta.get("title"),
        "year": meta.get("year") or None,
        "imdbId": meta.get("imdbId") or None,
        "status": "ok" if ranked else (
            "error" if all(s == "error" for s in result["providers"].values()
                           if s != "disabled") else "empty"),
        "providers": result["providers"],
        "items": [
            _public_item(item, media_type, tmdb_id, season, episode, release_hint)
            for item in ranked
        ],
    }


# --------------------------------------------------------------------------
# Download + normalization
# --------------------------------------------------------------------------

def is_allowed_download_url(url):
    try:
        parsed = urllib.parse.urlparse(str(url or ""))
    except ValueError:
        return False
    if parsed.scheme != "https" or parsed.username or parsed.password:
        return False
    if parsed.port not in (None, 443):
        return False
    host = (parsed.hostname or "").lower()
    return any(pattern.match(host) for pattern in _DOWNLOAD_HOSTS)


class _AllowlistRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not is_allowed_download_url(newurl):
            raise urllib.error.HTTPError(
                newurl, code, "redirect to a non-allowlisted host refused",
                headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _download(url, opener=None):
    if not is_allowed_download_url(url):
        raise ValueError("subtitle download host is not allowlisted")
    request = urllib.request.Request(
        url, headers={"User-Agent": "TemporaryUserAgent"})
    open_fn = opener.open if opener is not None else urllib.request.build_opener(
        _AllowlistRedirectHandler()).open
    with open_fn(request, timeout=DOWNLOAD_TIMEOUT) as response:
        final_url = response.geturl()
        if not is_allowed_download_url(final_url):
            raise ValueError("subtitle download redirected off the allowlist")
        body = response.read(MAX_DOWNLOAD_BYTES + 1)
    if len(body) > MAX_DOWNLOAD_BYTES:
        raise ValueError("subtitle download is too large")
    return body


def _pick_zip_entry(names, season=0, episode=0):
    """Best subtitle inside a zip: episode match first, then largest name."""
    candidates = [name for name in names
                  if re.search(r"\.(srt|ass|ssa|vtt)$", name, re.I)
                  and not name.startswith("__MACOSX")]
    if not candidates:
        return ""
    if season and episode:
        pattern = re.compile(r"s0?%d[ ._-]*e0?%d(?!\\d)" % (season, episode), re.I)
        matched = [name for name in candidates if pattern.search(name)]
        if matched:
            candidates = matched
    srt = [name for name in candidates if name.lower().endswith(".srt")]
    return sorted(srt or candidates)[0]


def _unpack(body, filename="", season=0, episode=0):
    """gzip / zip / plain -> (raw subtitle bytes, inner filename)."""
    if body[:2] == b"\x1f\x8b":
        raw = gzip.decompress(body)
        if len(raw) > MAX_SUBTITLE_BYTES:
            raise ValueError("subtitle is too large")
        return raw, filename
    if body[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(body)) as archive:
            infos = [info for info in archive.infolist() if not info.is_dir()]
            if len(infos) > 200:
                raise ValueError("subtitle archive has too many files")
            entry = _pick_zip_entry([info.filename for info in infos], season, episode)
            if not entry:
                raise ValueError("no subtitle file inside the archive")
            info = archive.getinfo(entry)
            if info.file_size > MAX_SUBTITLE_BYTES:
                raise ValueError("subtitle is too large")
            return archive.read(entry), entry
    if len(body) > MAX_SUBTITLE_BYTES:
        raise ValueError("subtitle is too large")
    return body, filename


def decode_subtitle_text(raw, encoding_hint=""):
    """Bytes -> text. Persian subtitles are usually UTF-8 or Windows-1256."""
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw.decode("utf-8-sig", "replace")
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", "replace")
    hint = str(encoding_hint or "").strip().upper().replace("_", "-")
    if hint in ("CP1256", "WINDOWS-1256", "CP-1256"):
        return raw.decode("cp1256", "replace")
    if hint in ("CP1252", "WINDOWS-1252", "CP-1252"):
        return raw.decode("cp1252", "replace")
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        pass
    # Not UTF-8: for Persian text the legacy encoding is Windows-1256.
    # (Windows-1252 would turn every Persian letter into Latin-1 noise.)
    return raw.decode("cp1256", "replace")


def _persianize(text):
    # Arabic letterforms that Persian readers see as typos.
    return (text.replace("\u064a", "\u06cc")   # ي -> ی
                .replace("\u0649", "\u06cc")   # ى -> ی
                .replace("\u0643", "\u06a9"))  # ك -> ک


def _vtt_to_srt(text):
    lines = []
    counter = 0
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if line.strip().upper().startswith(("WEBVTT", "NOTE", "STYLE", "REGION")):
            continue
        timing = re.match(
            r"(\d{1,2}:\d{2}:\d{2})\.(\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2})\.(\d{3})",
            line.strip())
        if timing:
            counter += 1
            lines.append(str(counter))
            lines.append("%s,%s --> %s,%s" % timing.groups())
        elif re.fullmatch(r"\d+", line.strip()) and counter:
            continue  # cue identifier; SRT numbering is regenerated above
        else:
            lines.append(re.sub(r"</?[a-zA-Z][^>]*>", "", line))
    return "\n".join(lines)


def _ass_time(value):
    match = re.match(r"(\d+):(\d{2}):(\d{2})[.:](\d{1,2})", str(value or "").strip())
    if not match:
        return ""
    hours, minutes, seconds, centis = match.groups()
    return "%02d:%s:%s,%s0" % (int(hours), minutes, seconds, centis.ljust(2, "0")[:2])


def _ass_to_srt(text):
    cues = []
    fields = None
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if line.lower().startswith("format:") and fields is None:
            fields = [part.strip().lower() for part in line.split(":", 1)[1].split(",")]
            continue
        if not line.lower().startswith("dialogue:"):
            continue
        parts = line.split(":", 1)[1].split(",", (len(fields) - 1) if fields else 9)
        if fields and len(parts) == len(fields):
            row = dict(zip(fields, parts))
            start, end, body = row.get("start"), row.get("end"), row.get("text", "")
        elif len(parts) >= 10:
            start, end, body = parts[1], parts[2], parts[9]
        else:
            continue
        body = re.sub(r"\{[^}]*\}", "", body).replace("\\N", "\n").replace("\\n", "\n")
        start, end = _ass_time(start), _ass_time(end)
        if start and end and body.strip():
            cues.append((start, end, body.strip()))
    blocks = ["%d\n%s --> %s\n%s" % (index + 1, start, end, body)
              for index, (start, end, body) in enumerate(cues)]
    return "\n\n".join(blocks) + ("\n" if blocks else "")


def normalize_subtitle_bytes(body, filename="", encoding_hint="",
                             season=0, episode=0):
    """Provider download -> clean UTF-8 SRT bytes (ValueError if unusable)."""
    raw, inner = _unpack(body, filename, season, episode)
    text = decode_subtitle_text(raw, encoding_hint)
    lowered = inner.lower()
    if lowered.endswith(".vtt") or text.lstrip().upper().startswith("WEBVTT"):
        text = _vtt_to_srt(text)
    elif lowered.endswith((".ass", ".ssa")) or "[Script Info]" in text[:2000]:
        text = _ass_to_srt(text)
    text = _persianize(text)
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip("\ufeff \n")
    if not _SRT_TIMING.search(text):
        raise ValueError("downloaded file is not a subtitle")
    return (text + "\n").encode("utf-8")


def get_subtitle_file(media_type, tmdb_id, season, episode, sub_id,
                      fetchers=None, download=None):
    """Normalized SRT bytes for one previously listed subtitle id.

    The id is resolved through the provider search for this exact title, so
    only provider-returned, allowlisted URLs are ever fetched.
    """
    if media_type == "tv":
        season = season or 1
        episode = episode or 1
    cache_key = "subtitle_file_v1_%s_%d_%d_%d_%s" % (
        media_type, tmdb_id, season, episode,
        hashlib.sha256(str(sub_id).encode("utf-8")).hexdigest()[:24])
    if fetchers is None and download is None:
        cached = cache_get(cache_key, FILE_CACHE_TTL)
        if isinstance(cached, dict) and cached.get("srtB64"):
            return base64.b64decode(cached["srtB64"])
    result = _search_internal(media_type, tmdb_id, season, episode,
                              fetchers=fetchers)
    item = next((entry for entry in result["items"] if entry["id"] == sub_id), None)
    if item is None:
        raise SubtitleNotFound(sub_id)
    body = (download or _download)(item["_downloadUrl"])
    srt = normalize_subtitle_bytes(
        body, item.get("filename") or "", item.get("_encoding") or "",
        season, episode)
    if fetchers is None and download is None:
        try:
            cache_put(cache_key, {"srtB64": base64.b64encode(srt).decode("ascii")})
        except Exception:
            pass
    return srt
