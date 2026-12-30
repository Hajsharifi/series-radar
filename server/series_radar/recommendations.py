"""Taste profile + smart recommendations (Stage 6).

The client owns the personal data (stars, watched episodes, play history)
and sends only bounded TMDB seed ids with weights plus an exclude list.
Local stores keep ids, not genres, so the profile is computed here from
TMDB metadata for those seeds (cached a week per title):

- genre weights (canonical across the movie/TV taxonomies), preferred
  type, era (weighted median year) and a rating floor;
- candidates from TMDB recommendations of the strongest seeds plus a
  genre discover pool (OR semantics), excluding everything the client
  already starred/watched/played/dismissed;
- ranking by genre match, TMDB rating, popularity, seed similarity,
  era proximity and type preference, with a bounded dub/sub availability
  boost through the existing cached availability check.

Cold start (fewer than two resolved seeds) returns popular, well-rated
titles with an honest ``coldStart`` flag instead of pretending to know
the user's taste.

Optional AI blurb: when ``LITELLM_API_KEY`` is set in the API service
environment, one short call to the local LiteLLM proxy (the server's free
model, ``LITELLM_MODEL``) writes a one-line Persian reason for the top
picks. Only genre labels and the candidate titles are sent — never the
user's seed/favourite titles, and no profile is stored server-side (the
answer is cached by prompt hash for a day). The client can turn it off
with ``ai=0`` (Settings toggle), in which case no model call happens at
all. Any failure, timeout or malformed answer falls back to the heuristic
reasons — the feature never depends on it. The key is read from the
environment only; it is never logged or returned.
"""

import concurrent.futures
import hashlib
import json
import math
import os
import re
import urllib.request

from .cache import cache_get, cache_put
from .http import localized_collection, tmdb_get
from .sources import get_availability
from .tmdb import norm_movie, norm_tv_show, similar_items

MAX_SEEDS = 12
MAX_EXCLUDE = 300
MAX_PAGE = 5
DEFAULT_LIMIT = 18
MAX_LIMIT = 24
SIMILAR_SEEDS = 4
AVAILABILITY_POOL = 24
AVAILABILITY_BUDGET_SECONDS = 8
AI_TIMEOUT_SECONDS = 5
AI_TOP_PICKS = 6

# TMDB genre id -> (canonical key, Persian label). Movie and TV taxonomies
# differ (28 Action vs 10759 Action & Adventure); canonical keys merge them
# so a drama/crime taste reads the same for films and series.
GENRES = {
    28: ("action", "اکشن"),
    10759: ("action", "اکشن"),
    12: ("adventure", "ماجراجویی"),
    16: ("animation", "انیمیشن"),
    35: ("comedy", "کمدی"),
    80: ("crime", "جنایی"),
    99: ("documentary", "مستند"),
    18: ("drama", "درام"),
    10751: ("family", "خانوادگی"),
    14: ("fantasy", "فانتزی"),
    36: ("history", "تاریخی"),
    27: ("horror", "ترسناک"),
    10402: ("music", "موسیقی"),
    9648: ("mystery", "معمایی"),
    10749: ("romance", "عاشقانه"),
    878: ("scifi", "علمی‌تخیلی"),
    10765: ("scifi", "علمی‌تخیلی"),
    10770: ("tvmovie", "فیلم تلویزیونی"),
    53: ("thriller", "دلهره‌آور"),
    10752: ("war", "جنگی"),
    10768: ("war", "جنگی"),
    37: ("western", "وسترن"),
    10762: ("kids", "کودک"),
    10763: ("news", "اخبار"),
    10764: ("reality", "واقع‌نما"),
    10766: ("soap", "سریال روزانه"),
    10767: ("talk", "تاک‌شو"),
}
# canonical key -> TMDB genre id per kind, for discover queries.
CANONICAL_IDS = {
    "action": {"movie": 28, "tv": 10759},
    "adventure": {"movie": 12, "tv": 10759},
    "animation": {"movie": 16, "tv": 16},
    "comedy": {"movie": 35, "tv": 35},
    "crime": {"movie": 80, "tv": 80},
    "documentary": {"movie": 99, "tv": 99},
    "drama": {"movie": 18, "tv": 18},
    "family": {"movie": 10751, "tv": 10751},
    "fantasy": {"movie": 14, "tv": 10765},
    "history": {"movie": 36},
    "horror": {"movie": 27},
    "music": {"movie": 10402},
    "mystery": {"movie": 9648, "tv": 9648},
    "romance": {"movie": 10749},
    "scifi": {"movie": 878, "tv": 10765},
    "thriller": {"movie": 53},
    "war": {"movie": 10752, "tv": 10768},
    "western": {"movie": 37, "tv": 37},
    "kids": {"tv": 10762},
    "news": {"tv": 10763},
    "reality": {"tv": 10764},
    "soap": {"tv": 10766},
    "talk": {"tv": 10767},
    "tvmovie": {"movie": 10770},
}


def canonical_genre(genre_id):
    entry = GENRES.get(genre_id)
    return entry[0] if entry else None


def genre_label_fa(canonical):
    for key, label in GENRES.values():
        if key == canonical:
            return label
    return canonical


def parse_recommendation_params(query):
    """Validate/normalize flat query params. Bad entries are skipped, never
    a 500: seeds=tv:1396:3,movie:603:2.5 exclude=tv:1,movie:2 page=1."""
    seeds = {}
    for part in str(query.get("seeds") or "").split(","):
        bits = part.strip().split(":")
        if len(bits) < 2 or bits[0] not in ("movie", "tv") or not bits[1].isdigit():
            continue
        item_id = int(bits[1])
        if item_id <= 0:
            continue
        try:
            weight = float(bits[2]) if len(bits) > 2 else 1.0
        except ValueError:
            weight = 1.0
        weight = min(6.0, max(0.5, weight))
        key = (bits[0], item_id)
        if key not in seeds or weight > seeds[key]["weight"]:
            seeds[key] = {"type": bits[0], "id": item_id, "weight": weight}
    seed_list = sorted(seeds.values(), key=lambda s: -s["weight"])[:MAX_SEEDS]

    exclude = set()
    for part in str(query.get("exclude") or "").split(","):
        bits = part.strip().split(":")
        if len(bits) == 2 and bits[0] in ("movie", "tv") and bits[1].isdigit():
            exclude.add((bits[0], int(bits[1])))
        if len(exclude) >= MAX_EXCLUDE:
            break

    try:
        page = int(query.get("page") or 1)
    except (TypeError, ValueError):
        page = 1
    try:
        limit = int(query.get("limit") or DEFAULT_LIMIT)
    except (TypeError, ValueError):
        limit = DEFAULT_LIMIT
    return {
        "seeds": seed_list,
        "exclude": exclude,
        "page": min(MAX_PAGE, max(1, page)),
        "limit": min(MAX_LIMIT, max(6, limit)),
        # ai=0 is the Settings opt-out: heuristic reasons only, no model call.
        "ai": str(query.get("ai") or "1").strip().lower() not in (
            "0", "false", "off", "no"),
    }


def _seed_meta(seed):
    kind, item_id = seed["type"], seed["id"]
    data = tmdb_get(
        "/%s/%s" % (kind, item_id),
        {"language": "en-US"},
        cache_ttl=7 * 86400,
        cache_key_extra="taste_seed_%s_%s" % (kind, item_id),
        timeout=15,
    )
    date = data.get("release_date") or data.get("first_air_date") or ""
    year_match = re.match(r"(\d{4})", str(date))
    return {
        "type": kind,
        "id": item_id,
        "weight": seed["weight"],
        "title": data.get("title") or data.get("name") or "",
        "originalTitle": data.get("original_title") or data.get("original_name"),
        "genreIds": [g.get("id") for g in (data.get("genres") or []) if g.get("id")],
        "rating": float(data.get("vote_average") or 0) or None,
        "year": int(year_match.group(1)) if year_match else None,
        "popularity": data.get("popularity") or 0,
    }


def resolve_seeds(seeds):
    """Seed metadata in parallel; unresolvable seeds are dropped."""
    if not seeds:
        return []
    resolved = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
        futures = {pool.submit(_seed_meta, seed): seed for seed in seeds}
        for future in concurrent.futures.as_completed(futures):
            try:
                meta = future.result()
            except Exception:
                continue
            if meta.get("title"):
                resolved.append(meta)
    resolved.sort(key=lambda s: -s["weight"])
    return resolved


def _weighted_percentile(pairs, fraction):
    """pairs: [(value, weight)] -> weighted percentile value or None."""
    clean = sorted((v, w) for v, w in pairs if v is not None and w > 0)
    if not clean:
        return None
    total = sum(w for _, w in clean)
    target = total * fraction
    running = 0.0
    for value, weight in clean:
        running += weight
        if running >= target:
            return value
    return clean[-1][0]


def compute_profile(resolved):
    """Taste profile from resolved seed metadata (pure, unit-tested)."""
    genre_weight = {}
    genre_count = {}
    type_weight = {"movie": 0.0, "tv": 0.0}
    for seed in resolved:
        type_weight[seed["type"]] += seed["weight"]
        canonical = []
        for genre_id in seed["genreIds"]:
            key = canonical_genre(genre_id)
            if key and key not in canonical:
                canonical.append(key)
        if not canonical:
            continue
        # Split across genres (sqrt softens it) so a 4-genre title does
        # not outweigh four single-genre stars.
        share = seed["weight"] / math.sqrt(len(canonical))
        for key in canonical:
            genre_weight[key] = genre_weight.get(key, 0.0) + share
            genre_count[key] = genre_count.get(key, 0) + 1
    total_genre = sum(genre_weight.values()) or 1.0
    top_genres = [
        {
            "key": key,
            "labelFa": genre_label_fa(key),
            "weight": round(weight, 2),
            "share": round(weight / total_genre, 3),
            "count": genre_count[key],
        }
        for key, weight in sorted(genre_weight.items(), key=lambda kv: -kv[1])[:6]
    ]
    total_type = sum(type_weight.values()) or 1.0
    type_share = {kind: round(w / total_type, 3) for kind, w in type_weight.items()}
    preferred = None
    if resolved:
        preferred = "tv" if type_share["tv"] >= type_share["movie"] else "movie"
        if abs(type_share["tv"] - type_share["movie"]) < 0.15:
            preferred = "both"
    median_year = _weighted_percentile(
        [(s["year"], s["weight"]) for s in resolved], 0.5)
    rating_floor = _weighted_percentile(
        [(s["rating"], s["weight"]) for s in resolved], 0.25)
    ratings = [(s["rating"], s["weight"]) for s in resolved if s["rating"]]
    avg_rating = (
        round(sum(r * w for r, w in ratings) / sum(w for _, w in ratings), 1)
        if ratings else None
    )
    return {
        "seedCount": len(resolved),
        "coldStart": len(resolved) < 2,
        "topGenres": top_genres,
        "typeShare": type_share,
        "preferredType": preferred,
        "medianYear": int(median_year) if median_year else None,
        "eraDecade": int(median_year) // 10 * 10 if median_year else None,
        "ratingFloor": round(rating_floor, 1) if rating_floor else None,
        "avgRating": avg_rating,
        "seeds": [
            {"type": s["type"], "id": s["id"], "title": s["title"],
             "originalTitle": s["originalTitle"], "weight": s["weight"]}
            for s in resolved
        ],
    }


def _discover_pool(kind, profile, page, cold):
    params = {
        "include_adult": "false",
        "page": page,
        "sort_by": "popularity.desc",
        "vote_count.gte": "200" if cold else "100",
    }
    if not cold:
        genre_ids = []
        for genre in profile["topGenres"][:3]:
            genre_id = CANONICAL_IDS.get(genre["key"], {}).get(kind)
            if genre_id and genre_id not in genre_ids:
                genre_ids.append(genre_id)
        if genre_ids:
            # Pipe = OR on TMDB: any of the favourite genres qualifies.
            params["with_genres"] = "|".join(str(g) for g in genre_ids)
        floor = profile.get("ratingFloor") or 0
        params["vote_average.gte"] = "%g" % min(7.5, max(6.0, floor - 1.2))
    extra = "taste_disc_%s_%s" % (
        kind,
        re.sub(r"[^a-zA-Z0-9_.-]", "_",
               "&".join("%s=%s" % kv for kv in sorted(params.items())))[:100],
    )
    data = localized_collection("/discover/%s" % kind, params,
                                cache_ttl=6 * 3600, cache_key_extra=extra)
    norm = norm_movie if kind == "movie" else norm_tv_show
    return [norm(item) for item in (data.get("results") or [])]


def _candidate_pool(resolved, profile, page):
    cold = profile["coldStart"]
    merged = {}

    def add(item, seed=None):
        kind = item.get("mediaType") or "movie"
        key = (kind, item.get("id"))
        if not item.get("id") or not item.get("title"):
            return
        entry = merged.get(key)
        if entry is None:
            entry = dict(item)
            entry["_seedHits"] = 0
            entry["_seedWeight"] = 0.0
            entry["_viaSeedTitle"] = None
            merged[key] = entry
        if seed is not None:
            entry["_seedHits"] += 1
            entry["_seedWeight"] += seed["weight"]
            if entry["_viaSeedTitle"] is None:
                entry["_viaSeedTitle"] = seed["originalTitle"] or seed["title"]

    if not cold:
        for seed in resolved[:SIMILAR_SEEDS]:
            try:
                for item in similar_items(seed["type"], seed["id"]):
                    add(item, seed)
            except Exception:
                continue
    share = profile["typeShare"]
    if cold or (share["movie"] >= 0.25 and share["tv"] >= 0.25):
        kinds = ["movie", "tv"]
    else:
        kinds = ["tv" if share["tv"] > share["movie"] else "movie"]
    for kind in kinds:
        try:
            for item in _discover_pool(kind, profile, page, cold):
                add(item)
        except Exception:
            continue
    return list(merged.values())


def score_candidate(item, profile):
    """(score, matched canonical genres) — pure ranking core."""
    share = {g["key"]: g["share"] for g in profile["topGenres"]}
    matched = []
    for genre_id in item.get("genreIds") or []:
        key = canonical_genre(genre_id)
        if key and key in share and key not in matched:
            matched.append(key)
    matched.sort(key=lambda key: -share[key])
    genre_match = min(1.0, sum(share[key] for key in matched))
    rating = item.get("rating") or 0
    rating_score = rating / 10.0 if rating else 0.6
    popularity = item.get("popularity") or 0
    pop_score = min(1.0, math.log10(popularity + 1) / 2.5)
    seed_score = 0.0
    if item.get("_seedHits"):
        seed_score = min(
            1.0,
            item["_seedWeight"] / 6.0 + 0.25 * (item["_seedHits"] - 1),
        )
    date = item.get("releaseDate") or item.get("firstAirDate") or ""
    year_match = re.match(r"(\d{4})", str(date))
    era_score = 0.0
    if year_match and profile.get("medianYear"):
        era_score = math.exp(-abs(int(year_match.group(1)) - profile["medianYear"]) / 25.0)
    kind = item.get("mediaType") or "movie"
    type_score = profile["typeShare"].get(kind, 0.0)
    score = (
        3.2 * genre_match
        + 1.6 * rating_score
        + 0.9 * pop_score
        + 1.4 * seed_score
        + 0.4 * era_score
        + 0.5 * type_score
    )
    return score, matched, genre_match, seed_score


def _reason_fa(item, profile, matched, genre_match, seed_score):
    if profile["coldStart"]:
        return "محبوب و پرامتیاز"
    via = item.get("_viaSeedTitle")
    if via and (item.get("_seedHits", 0) >= 2 or genre_match < 0.25) and seed_score > 0:
        return "شبیهٔ %s" % via
    if matched:
        labels = [genre_label_fa(key) for key in matched[:2]]
        return "چون %s دوست داری" % " و ".join(labels)
    if via:
        return "شبیهٔ %s" % via
    return "مطابق سلیقه‌ات"


def _apply_availability_boost(items, availability_fn):
    """Bounded dub/sub boost over the top pool. Returns partial flag.

    A timeout or total failure leaves scores untouched and flags partial —
    unknown availability must never sink or sink-rank a title."""
    pool = items[:AVAILABILITY_POOL]
    if not pool:
        return False
    pairs = [(i.get("mediaType") or "movie", i["id"]) for i in pool]
    executor = concurrent.futures.ThreadPoolExecutor(max_workers=1)
    try:
        future = executor.submit(availability_fn, pairs)
        result = future.result(timeout=AVAILABILITY_BUDGET_SECONDS)
    except Exception:
        return True
    finally:
        executor.shutdown(wait=False)
    by_pair = {}
    errors = 0
    for entry in result.get("items") or []:
        by_pair[(entry.get("type"), entry.get("tmdbId"))] = entry
        if entry.get("status") == "error":
            errors += 1
    for item in pool:
        entry = by_pair.get((item.get("mediaType") or "movie", item["id"]))
        if not entry or entry.get("status") == "error":
            continue
        dub, sub = bool(entry.get("dub")), bool(entry.get("sub"))
        item["availability"] = {"dub": dub, "sub": sub}
        item["_score"] += min(0.5, (0.35 if dub else 0) + (0.25 if sub else 0))
    return errors > 0


def _ai_reasons(items, profile):
    """One-line Persian reasons from the local LiteLLM proxy, or None.

    Env-gated and fully degradable: no key, timeout, HTTP error or a
    malformed/non-Persian answer all return None and the caller keeps the
    heuristic reasons. Only genre labels and titles are sent."""
    api_key = os.environ.get("LITELLM_API_KEY", "").strip()
    if not api_key or not items or profile["coldStart"]:
        return None
    base = os.environ.get("LITELLM_BASE_URL", "http://127.0.0.1:4000").rstrip("/")
    picks = items[:AI_TOP_PICKS]
    genres = "، ".join(g["labelFa"] for g in profile["topGenres"][:3])
    # Only genre labels + candidate titles leave for the model; the user's
    # favourite (seed) titles are personal and are never sent.
    lines = []
    for index, item in enumerate(picks, 1):
        title = item.get("originalTitle") or item.get("title")
        matched = "، ".join(item.get("matchedGenresFa") or [])
        lines.append("%d. %s (%s)" % (index, title, matched))
    prompt = (
        "برای هر عنوان یک دلیل کوتاه فارسی (حداکثر ۸ کلمه) بنویس که چرا به "
        "سلیقهٔ کاربر می‌خورد. ژانرهای مورد علاقهٔ کاربر: %s.\n"
        "عنوان‌های پیشنهادی:\n%s\n"
        "فقط یک آرایهٔ JSON از رشته‌ها برگردان، به همان ترتیب، بدون توضیح اضافه."
        % (genres, "\n".join(lines))
    )
    cache_key = "taste_ai_" + hashlib.sha256(
        prompt.encode("utf-8")).hexdigest()[:40]
    cached = cache_get(cache_key, 86400)
    if isinstance(cached, list) and len(cached) == len(picks):
        return cached
    body = json.dumps({
        "model": os.environ.get("LITELLM_MODEL", "free-chat"),
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": 260,
        "temperature": 0.4,
    }).encode("utf-8")
    request = urllib.request.Request(
        base + "/v1/chat/completions",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + api_key,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=AI_TIMEOUT_SECONDS) as response:
            payload = json.loads(response.read().decode("utf-8", "ignore"))
        content = payload["choices"][0]["message"]["content"]
        match = re.search(r"\[.*\]", content, re.S)
        reasons = json.loads(match.group(0)) if match else None
    except Exception:
        return None
    if not isinstance(reasons, list) or len(reasons) != len(picks):
        return None
    cleaned = []
    for reason in reasons:
        if not isinstance(reason, str):
            return None
        text = reason.strip()[:90]
        # Must actually be Persian and carry no link/markup surprises.
        if not re.search(r"[\u0600-\u06ff]", text) or "http" in text or "<" in text:
            return None
        cleaned.append(text)
    try:
        cache_put(cache_key, cleaned)
    except Exception:
        pass
    return cleaned


def recommendations(params, availability_fn=None, ai_fn=None):
    """Run parsed params; returns the /api/recommendations payload."""
    resolved = resolve_seeds(params["seeds"])
    profile = compute_profile(resolved)
    excluded = set(params["exclude"])
    excluded.update((s["type"], s["id"]) for s in resolved)
    excluded.update((s["type"], s["id"]) for s in params["seeds"])

    candidates = []
    for item in _candidate_pool(resolved, profile, params["page"]):
        kind = item.get("mediaType") or "movie"
        if (kind, item.get("id")) in excluded:
            continue
        if not item.get("posterPath"):
            continue
        if (item.get("votes") or 0) < 10:
            continue
        score, matched, genre_match, seed_score = score_candidate(item, profile)
        item["_score"] = score
        item["_matched"] = matched
        item["_genreMatch"] = genre_match
        item["_seedScore"] = seed_score
        candidates.append(item)
    candidates.sort(key=lambda i: -i["_score"])

    partial = _apply_availability_boost(
        candidates, availability_fn or get_availability)
    candidates.sort(key=lambda i: -i["_score"])

    # Light diversity: one primary genre may not fill the whole row.
    chosen, genre_seen = [], {}
    for item in candidates:
        if len(chosen) >= params["limit"]:
            break
        primary = canonical_genre((item.get("genreIds") or [None])[0]) or "?"
        if genre_seen.get(primary, 0) >= 7:
            continue
        genre_seen[primary] = genre_seen.get(primary, 0) + 1
        chosen.append(item)

    items = []
    for item in chosen:
        reasons = [_reason_fa(item, profile, item["_matched"],
                              item["_genreMatch"], item["_seedScore"])]
        availability = item.get("availability") or {}
        if availability.get("dub"):
            reasons.append("دوبلهٔ فارسی دارد")
        elif availability.get("sub"):
            reasons.append("زیرنویس‌چسبیده دارد")
        items.append({
            "mediaType": item.get("mediaType") or "movie",
            "id": item["id"],
            "title": item.get("title"),
            "originalTitle": item.get("originalTitle"),
            "posterPath": item.get("posterPath"),
            "backdropPath": item.get("backdropPath"),
            "releaseDate": item.get("releaseDate"),
            "firstAirDate": item.get("firstAirDate"),
            "rating": item.get("rating"),
            "votes": item.get("votes"),
            "popularity": item.get("popularity"),
            "genreIds": item.get("genreIds") or [],
            "matchedGenresFa": [genre_label_fa(k) for k in item["_matched"]],
            "viaSeedTitle": item.get("_viaSeedTitle"),
            "availability": item.get("availability"),
            "score": round(item["_score"], 3),
            "reasonFa": reasons[0],
            "reasonsFa": reasons,
        })

    ai_used = False
    ai_reasons = None
    if params.get("ai", True):
        try:
            ai_reasons = (ai_fn or _ai_reasons)(items, profile)
        except Exception:
            ai_reasons = None
    if ai_reasons:
        ai_used = True
        for item, reason in zip(items, ai_reasons):
            item["aiReasonFa"] = reason
            item["reasonFa"] = reason
            item["reasonsFa"] = [reason] + [
                r for r in item["reasonsFa"][1:] if r != reason]

    return {
        "items": items,
        "profile": profile,
        "coldStart": profile["coldStart"],
        "partial": partial,
        "aiUsed": ai_used,
        "page": params["page"],
    }
