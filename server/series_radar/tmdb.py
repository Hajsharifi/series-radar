"""TMDB normalization and detail endpoints."""

import concurrent.futures
import datetime as dt

from .airdates import apply_override, get_override, request_verify, verify_show
from .cache import cache_get, cache_put
from .config import TMDB, TMDB_HEADERS, TMDB_TOKEN, today_tehran
from .http import fetch_json, localized_collection, tmdb_get
from .omdb import omdb_fetch
from .text import normalize_title


def image_path(value):
    return value or None


def norm_movie(movie):
    release_date = movie.get("release_date") or None
    return {
        "mediaType": "movie",
        "id": movie.get("id"),
        "title": movie.get("title") or movie.get("name"),
        "originalTitle": movie.get("original_title") or movie.get("original_name"),
        "overview": movie.get("overview") or "",
        "posterPath": image_path(movie.get("poster_path")),
        "backdropPath": image_path(movie.get("backdrop_path")),
        "releaseDate": release_date,
        "theatricalDate": release_date,
        "rating": round(float(movie.get("vote_average") or 0), 1),
        "votes": movie.get("vote_count") or 0,
        "popularity": movie.get("popularity") or 0,
        "language": movie.get("original_language"),
        "genreIds": movie.get("genre_ids") or [],
        "genres": [g.get("name") for g in (movie.get("genres") or []) if g.get("name")],
        "source": "tmdb",
    }


def norm_tv_show(show):
    next_ep = show.get("next_episode_to_air") or None
    origin_countries = show.get("origin_country") or []
    country_code = origin_countries[0] if origin_countries else None
    result = {
        "mediaType": "tv",
        "source": "tmdb",
        "id": show.get("id"),
        "title": show.get("name") or show.get("original_name") or "بدون عنوان",
        "originalTitle": show.get("original_name"),
        "overview": show.get("overview") or "",
        "posterPath": image_path(show.get("poster_path")),
        "backdropPath": image_path(show.get("backdrop_path")),
        "firstAirDate": show.get("first_air_date") or None,
        "rating": round(float(show.get("vote_average") or 0), 1),
        "votes": show.get("vote_count") or 0,
        "popularity": show.get("popularity") or 0,
        "language": show.get("original_language"),
        "genreIds": show.get("genre_ids") or [],
        "status": show.get("status"),
        "numberOfSeasons": show.get("number_of_seasons"),
        "numberOfEpisodes": show.get("number_of_episodes"),
        "lastAirDate": show.get("last_air_date") or None,
        "networks": show.get("networks") or [],
        "networkNames": [n.get("name") for n in (show.get("networks") or []) if n.get("name")],
        "genres": [g.get("name") for g in (show.get("genres") or []) if g.get("name")],
        "originCountry": origin_countries,
        "countryCode": country_code,
        "nextEpisode": ({
            "id": next_ep.get("id"),
            "season": next_ep.get("season_number"),
            "number": next_ep.get("episode_number"),
            "name": next_ep.get("name"),
            "airdate": next_ep.get("air_date"),
            "overview": next_ep.get("overview"),
        } if next_ep else None),
    }
    # Centralised air-date correction (TVMaze as basis) — cache lookup only.
    # Missing shows are queued for the background warmer (no network here).
    try:
        apply_override(result)
        if not get_override(result.get("id")):
            request_verify(result.get("id"))
    except Exception:
        pass
    return result


def us_release_dates(detail):
    results = (detail.get("release_dates") or {}).get("results") or []
    for country in results:
        if country.get("iso_3166_1") == "US":
            return country.get("release_dates") or []
    return []


def pick_release_dates(detail):
    dates = us_release_dates(detail)
    theatrical = []
    digital = []
    physical = []
    certification = None
    for item in dates:
        raw = (item.get("release_date") or "")[:10]
        if not raw:
            continue
        kind = item.get("type")
        if kind in (2, 3):
            theatrical.append(raw)
            certification = certification or item.get("certification") or None
        elif kind == 4:
            digital.append(raw)
        elif kind == 5:
            physical.append(raw)
    theatrical.sort()
    digital.sort()
    physical.sort()
    first_theatrical = theatrical[0] if theatrical else None
    if first_theatrical:
        digital = [day for day in digital if day >= first_theatrical] or digital
        physical = [day for day in physical if day >= first_theatrical] or physical
    return {
        "theatricalDate": first_theatrical,
        "digitalDate": digital[0] if digital else None,
        "physicalDate": physical[0] if physical else None,
        "certification": certification,
    }


def cast_from_credits(credits, limit=8):
    """Top-billed cast, ordered by TMDB billing order."""
    people = (credits or {}).get("cast") or []
    people = sorted(people, key=lambda p: p.get("order") if isinstance(p.get("order"), int) else 999)
    result = []
    for person in people[:limit]:
        name = person.get("name")
        if not name:
            continue
        result.append({
            "id": person.get("id"),
            "name": name,
            "character": person.get("character") or None,
            "profilePath": person.get("profile_path") or None,
        })
    return result


def directors_from_credits(credits):
    """Directors (or other named crew jobs) from TMDB credits."""
    result = []
    for person in ((credits or {}).get("crew") or []):
        name = person.get("name")
        if person.get("job") in ("Director", "Co-Director") and name and name not in result:
            result.append(name)
    return result


def director_ids_from_credits(credits):
    result = []
    for person in ((credits or {}).get("crew") or []):
        person_id = person.get("id")
        if person.get("job") in ("Director", "Co-Director") and person_id and person_id not in result:
            result.append(person_id)
    return result


def norm_detail(detail):
    releases = pick_release_dates(detail)
    genres = [item.get("name") for item in detail.get("genres") or [] if item.get("name")]
    external = detail.get("external_ids") or {}
    credits = detail.get("credits") or {}
    trailer = None
    for video in (detail.get("videos") or {}).get("results") or []:
        if video.get("site") == "YouTube" and video.get("type") in ("Trailer", "Teaser"):
            if trailer is None or video.get("type") == "Trailer":
                trailer = video.get("key")
    payload = norm_movie(detail)
    payload.update(
        {
            "overview": detail.get("overview") or "",
            "runtime": detail.get("runtime") or None,
            "genres": genres,
            "status": detail.get("status"),
            "tagline": detail.get("tagline") or "",
            "budget": detail.get("budget") or None,
            "revenue": detail.get("revenue") or None,
            "imdbId": external.get("imdb_id"),
            "trailerKey": trailer,
            "homepage": detail.get("homepage") or None,
            "productionCountries": [c.get("name") for c in (detail.get("production_countries") or []) if c.get("name")],
            "spokenLanguages": [l.get("name") for l in (detail.get("spoken_languages") or []) if l.get("name")],
            "externalIds": {k: v for k, v in external.items() if k in ("imdb_id", "wikidata_id", "facebook_id", "instagram_id", "twitter_id")},
            "directors": directors_from_credits(credits),
            "directorIds": director_ids_from_credits(credits),
            "cast": cast_from_credits(credits),
        }
    )
    # Fetch OMDB ratings if imdb_id available
    imdb_id = external.get("imdb_id")
    if imdb_id:
        omdb_data = omdb_fetch(imdb_id)
        payload.update(omdb_data)
        if not payload["directors"] and omdb_data.get("omdbDirector"):
            payload["directors"] = [x.strip() for x in omdb_data["omdbDirector"].split(",") if x.strip()]
        if not payload["cast"] and omdb_data.get("omdbActors"):
            payload["cast"] = [
                {"name": x.strip(), "character": None, "profilePath": None}
                for x in omdb_data["omdbActors"].split(",") if x.strip()
            ]
    payload.update(releases)
    return payload


def localized_detail(kind, item_id, append):
    """TMDB detail in fa-IR with English fallback per text field."""
    url = "%s/%s/%s?append_to_response=%s&language=fa-IR" % (TMDB, kind, item_id, append)
    try:
        detail = fetch_json(url, headers=TMDB_HEADERS, timeout=20)
    except Exception:
        detail = {}
    if not any((detail.get("overview"), detail.get("title"), detail.get("name"))):
        try:
            english = fetch_json(url.replace("fa-IR", "en-US"), headers=TMDB_HEADERS, timeout=20)
            for field in ("title", "name", "overview", "tagline"):
                if not detail.get(field) and english.get(field):
                    detail[field] = english[field]
        except Exception:
            pass
    return detail


def trailer_key(detail):
    for video in (detail.get("videos") or {}).get("results") or []:
        if video.get("site") == "YouTube" and video.get("type") in ("Trailer", "Teaser"):
            if video.get("type") == "Trailer":
                return video.get("key")
    return None


def norm_tv_detail(detail):
    payload = norm_tv_show(detail)
    payload.update({
        "overview": detail.get("overview") or "",
        "status": detail.get("status"),
        "tagline": detail.get("tagline") or "",
        "numberOfSeasons": detail.get("number_of_seasons"),
        "numberOfEpisodes": detail.get("number_of_episodes"),
        "lastAirDate": detail.get("last_air_date") or None,
        "episodeRunTime": detail.get("episode_run_time") or [],
        "inProduction": detail.get("in_production"),
        "productionCountries": [c.get("name") for c in (detail.get("production_countries") or []) if c.get("name")],
        "spokenLanguages": [l.get("name") for l in (detail.get("spoken_languages") or []) if l.get("name")],
        "trailerKey": trailer_key(detail),
        "imdbId": (detail.get("external_ids") or {}).get("imdb_id"),
        "tvdbId": (detail.get("external_ids") or {}).get("tvdb_id"),
        "createdBy": [p.get("name") for p in (detail.get("created_by") or []) if p.get("name")],
        "createdByIds": [p.get("id") for p in (detail.get("created_by") or []) if p.get("id")],
        "directors": directors_from_credits(detail.get("credits")),
        "directorIds": director_ids_from_credits(detail.get("credits")),
        "cast": cast_from_credits(detail.get("credits")),
        "seasons": [{
            "seasonNumber": s.get("season_number"),
            "name": s.get("name"),
            "episodeCount": s.get("episode_count"),
            "airDate": s.get("air_date"),
            "posterPath": image_path(s.get("poster_path")),
        } for s in (detail.get("seasons") or []) if (s.get("season_number") or 0) > 0],
    })
    if payload.get("imdbId"):
        omdb_data = omdb_fetch(payload["imdbId"])
        payload.update(omdb_data)
        if not payload["createdBy"] and omdb_data.get("omdbDirector"):
            payload["createdBy"] = [x.strip() for x in omdb_data["omdbDirector"].split(",") if x.strip()]
        if not payload["cast"] and omdb_data.get("omdbActors"):
            payload["cast"] = [
                {"name": x.strip(), "character": None, "profilePath": None}
                for x in omdb_data["omdbActors"].split(",") if x.strip()
            ]
    # Centralised air-date correction (TVMaze as basis) for detail payload.
    try:
        apply_override(payload)
        if not get_override(payload.get("id")):
            request_verify(payload.get("id"))
    except Exception:
        pass
    return payload


def tv_detail(show_id, force=False):
    key = "tv_detail_v3_%s" % show_id
    if not force:
        cached = cache_get(key, 86400)
        if cached is not None:
            # Apply a fresh override even on cached payloads.
            apply_override(cached)
            return cached
    payload = norm_tv_detail(localized_detail("tv", show_id, "external_ids,videos,content_ratings,credits"))
    payload["overview_fa"] = payload.get("overview")
    # On-demand verification (TVMaze as date basis).
    try:
        override = verify_show(show_id)
        if override:
            apply_override(payload)
    except Exception:
        pass
    cache_put(key, payload)
    return payload


def similar_items(kind, item_id):
    """12 similar titles («شبیه این»), localized with English fallback.

    TMDB recommendations first; when a title has none (common for obscure
    or very new titles) fall back to the /similar endpoint so the row is
    rarely empty. The title itself and duplicates are dropped.
    """
    norm = norm_movie if kind == "movie" else norm_tv_show
    for suffix in ("recommendations", "similar"):
        data = localized_collection(
            "/%s/%s/%s" % (kind, item_id, suffix),
            {"page": 1},
            cache_ttl=86400,
            cache_key_extra="similar_%s_%s_%s" % (kind, item_id, suffix),
        )
        items, seen = [], set()
        for raw in data.get("results") or []:
            item = norm(raw)
            if not item.get("id") or item["id"] == item_id or item["id"] in seen:
                continue
            seen.add(item["id"])
            items.append(item)
            if len(items) >= 12:
                break
        if items:
            return items
    return []


def localized_season(show_id, season_number):
    """Season episodes in fa-IR with English per-episode fallback."""
    path = "/tv/%s/season/%s" % (show_id, season_number)
    fa = tmdb_get(path, {"language": "fa-IR"}, cache_ttl=3600,
                  cache_key_extra="season_fa_%s_%s" % (show_id, season_number))
    try:
        en = tmdb_get(path, {"language": "en-US"}, cache_ttl=3600,
                      cache_key_extra="season_en_%s_%s" % (show_id, season_number))
    except Exception:
        en = {}
    en_by_id = {ep.get("id"): ep for ep in (en.get("episodes") or [])}
    for episode in (fa.get("episodes") or []):
        fallback = en_by_id.get(episode.get("id")) or {}
        if not episode.get("name"):
            episode["name"] = fallback.get("name")
        if not episode.get("overview"):
            episode["overview"] = fallback.get("overview")
    return fa


def movie_detail(movie_id, force=False):
    key = "movie_detail_v3_%s" % movie_id
    if not force:
        cached = cache_get(key, 86400)
        if cached is not None:
            return cached
    payload = norm_detail(localized_detail("movie", movie_id, "release_dates,external_ids,videos,credits"))
    payload["overview_fa"] = payload.get("overview")
    cache_put(key, payload)
    return payload


def tmdb_search(title, year=None):
    params = {"query": title, "language": "en-US", "include_adult": "false", "page": 1}
    if year:
        params["year"] = year
    key = "search_" + normalize_title(title) + "_" + str(year or "")
    cached = cache_get(key, 86400)
    if cached is not None:
        return cached
    try:
        data = tmdb_get("/search/movie", params, cache_ttl=86400, cache_key_extra="search_" + normalize_title(title) + "_" + str(year or ""))
        results = data.get("results") or []
        target = normalize_title(title)
        chosen = None
        for item in results:
            if normalize_title(item.get("title")) == target:
                chosen = item
                break
        if chosen is None and results:
            chosen = results[0]
        payload = norm_movie(chosen) if chosen else None
    except Exception:
        payload = None
    cache_put(key, payload)
    return payload


ENRICH_DATES_TTL = 7 * 86400


def _enrich_one_movie(movie):
    """Fill release dates / imdb id for a single movie (cached)."""
    if "digitalDate" in movie and movie.get("imdbId"):
        return movie
    mid = movie.get("id")
    if not mid:
        return movie
    cache_key = "movie_dates_%s" % mid
    cached = cache_get(cache_key, ENRICH_DATES_TTL)
    if cached is not None:
        movie.update(cached.get("dates") or {})
        if cached.get("imdbId") and not movie.get("imdbId"):
            movie["imdbId"] = cached["imdbId"]
        return movie
    try:
        detail = fetch_json(
            "%s/movie/%s?append_to_response=release_dates,external_ids&language=en-US" % (TMDB, mid),
            headers={"Authorization": "Bearer " + TMDB_TOKEN, "Accept": "application/json"},
            timeout=20,
        )
        dates = pick_release_dates(detail)
        movie.update(dates)
        imdb_id = movie.get("imdbId") or (detail.get("external_ids") or {}).get("imdb_id")
        if imdb_id:
            movie["imdbId"] = imdb_id
        cache_put(cache_key, {"dates": dates, "imdbId": imdb_id})
    except Exception:
        pass
    return movie


def enrich_tmdb_details(movies):
    """Fill release dates / imdb id from TMDB detail (parallel + cached)."""
    if not movies:
        return movies
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(_enrich_one_movie, movies))
    return movies


def tv_meta(show_id):
    """Cached TMDB detail used to complete TV list items."""
    return tmdb_get(
        "/tv/%s" % show_id,
        {"language": "en-US", "append_to_response": "external_ids"},
        cache_ttl=6 * 3600,
        cache_key_extra="listmeta",
    )


def enrich_tv_meta(shows, include_omdb=True):
    """Fill fields TMDB list endpoints omit (next episode, seasons, network).

    TMDB list responses only carry a small subset of fields, so the client
    cannot tell a mid-season episode apart from a genuine new season. One
    cached detail request per show fixes that; OMDB is an optional extra.
    """
    def one(show):
        if not show.get("id"):
            return
        try:
            detail = tv_meta(show["id"])
        except Exception:
            return
        for src, dst in (
            ("number_of_seasons", "numberOfSeasons"),
            ("number_of_episodes", "numberOfEpisodes"),
            ("status", "status"),
            ("last_air_date", "lastAirDate"),
        ):
            if not show.get(dst) and detail.get(src):
                show[dst] = detail[src]
        if not show.get("nextEpisode") and detail.get("next_episode_to_air"):
            nxt = detail["next_episode_to_air"]
            show["nextEpisode"] = {
                "id": nxt.get("id"),
                "season": nxt.get("season_number"),
                "number": nxt.get("episode_number"),
                "name": nxt.get("name"),
                "airdate": nxt.get("air_date"),
                "overview": nxt.get("overview"),
            }
        if not show.get("networkNames") and detail.get("networks"):
            show["networks"] = detail["networks"]
            show["networkNames"] = [n.get("name") for n in detail["networks"] if n.get("name")]
        if not show.get("genres") and detail.get("genres"):
            show["genres"] = [g.get("name") for g in detail["genres"] if g.get("name")]
        if not show.get("originCountry") and detail.get("origin_country"):
            show["originCountry"] = detail["origin_country"]
            show["countryCode"] = detail["origin_country"][0] if detail["origin_country"] else None
        imdb_id = show.get("imdbId") or (detail.get("external_ids") or {}).get("imdb_id")
        if imdb_id:
            show["imdbId"] = imdb_id
            if include_omdb:
                try:
                    show.update(omdb_fetch(imdb_id))
                except Exception:
                    pass
        # Air-date verification (TVMaze as basis) — cache lookup only here,
        # never blocks the request. Missing shows are queued for the warmer.
        try:
            apply_override(show)
            if not get_override(show.get("id")):
                request_verify(show.get("id"))
        except Exception:
            pass

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(one, shows))
    return shows


def fetch_upcoming_tv(today=None, max_pages=2):
    """TMDB discover feed for shows with a future episode or first-air date.

    The four standard list endpoints miss announced shows such as Blade Runner
    2099. Two discover queries cover upcoming episodes and future premieres;
    each query is independent so one upstream failure cannot hide the other.
    Source: https://developer.themoviedb.org/reference/discover-tv
    """
    day = today or today_tehran()
    cache_key = "upcoming_tv_v1_%s_%d" % (day.isoformat(), max_pages)
    cached = cache_get(cache_key, 3600)
    if cached is not None:
        try:
            for show in cached:
                apply_override(show)
        except Exception:
            pass
        return cached

    base = {"sort_by": "popularity.desc", "include_adult": "false"}
    queries = [
        (
            dict(base, **{
                "air_date.gte": day.isoformat(),
                "air_date.lte": (day + dt.timedelta(days=90)).isoformat(),
            }),
            "upcoming_air",
        ),
        (
            dict(base, **{
                "first_air_date.gte": day.isoformat(),
                "first_air_date.lte": (day + dt.timedelta(days=180)).isoformat(),
            }),
            "upcoming_first",
        ),
    ]

    collected = []
    succeeded = False
    for params, cache_extra in queries:
        try:
            data = localized_collection(
                "/discover/tv",
                params,
                cache_ttl=1800,
                cache_key_extra=cache_extra,
                max_pages=max_pages,
            )
        except Exception:
            continue
        succeeded = True
        for item in (data.get("results") or []):
            collected.append(norm_tv_show(item))

    if not succeeded:
        return []

    by_id = {}
    for show in collected:
        show_id = show.get("id")
        if show_id is not None and show_id not in by_id:
            by_id[show_id] = show
    shows = list(by_id.values())[:80]
    shows = enrich_tv_meta(shows, include_omdb=False)
    # Apply cached overrides (TVMaze as date basis) and drop shows whose
    # corrected date is already in the past.
    day = today or today_tehran()
    today_iso = day.isoformat()
    filtered = []
    for show in shows:
        ne = (show.get("nextEpisode") or {})
        air = ne.get("airdate") or show.get("firstAirDate")
        if air and air < today_iso:
            # Already aired; skip unless it's a brand-new premiere today.
            continue
        filtered.append(show)
    cache_put(cache_key, filtered)
    return filtered
