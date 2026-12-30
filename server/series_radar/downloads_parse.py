"""Pure parsing/normalisation for the Film2Media download adapter.

Split out of downloads.py (v1.30): keys, fingerprints, payload shaping,
HTML download-box parsing, player-data conversion and the Donyaye Serial
bio parser. No network, no cache — everything here is a pure function of
its input, which is what makes it unit-testable. downloads.py re-exports
these names, so existing imports and monkeypatch points keep working.
"""

import datetime as dt
import hashlib
import html as htmlmod
import re
import unicodedata
import urllib.parse

_DONYAYE_EXCLUDED = ("t.me", "telegram.me", "telegram.org", "instagram.com",
                     "daramet.com", "myf2ms.top", "daneshpaz.top")
_HOST_RE = re.compile(
    r"(?:https?://)?((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+"
    r"(?:top|site|online|xyz|com|org|net|ir|info|club|live|fun|store))\b",
    re.I,
)


VOID_TAGS = {
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link",
    "meta", "param", "source", "track", "wbr",
}
MEDIA_EXT = re.compile(r"\.(mkv|mp4|mov|avi|webm|m4v|ts)(\?|$)", re.I)
SEASON_EPISODE = re.compile(r"(?:^|[^a-z0-9])[sS](\d{1,2})[eE](\d{1,3})(?:[^0-9]|$)")


class SourceError(Exception):
    """Network/source-side failure — must never be cached as 'none'."""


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
