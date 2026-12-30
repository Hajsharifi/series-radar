"""Taste profile + recommendations: parsing, profile, ranking, degradation."""

import os
import pathlib
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ.setdefault("SERIES_RADAR_HOME", tempfile.mkdtemp(prefix="series-radar-rec-test-"))
os.environ.setdefault("TMDB_BEARER_TOKEN", "test-token")
os.environ.setdefault("SERIES_RADAR_CACHE", tempfile.mkdtemp(prefix="series-radar-rec-cache-"))
sys.path.insert(0, str(ROOT))

from series_radar import recommendations as rec  # noqa: E402


def _seed(kind, item_id, weight=3.0, genres=(18, 80), year=2010, rating=8.8, title=None):
    return {
        "type": kind, "id": item_id, "weight": weight,
        "title": title or "Seed %d" % item_id,
        "originalTitle": title or "Seed %d" % item_id,
        "genreIds": list(genres), "rating": rating, "year": year,
        "popularity": 50,
    }


def _item(item_id, kind="tv", genres=(18, 80), year=2015, rating=8.5,
          popularity=80, votes=1000, seed_hits=0, seed_weight=0.0, via=None):
    return {
        "id": item_id, "mediaType": kind, "title": "T%d" % item_id,
        "originalTitle": "T%d" % item_id, "posterPath": "/p%d.jpg" % item_id,
        "backdropPath": None,
        "releaseDate": "%d-05-01" % year if kind == "movie" else None,
        "firstAirDate": "%d-05-01" % year if kind == "tv" else None,
        "rating": rating, "votes": votes, "popularity": popularity,
        "genreIds": list(genres),
        "_seedHits": seed_hits, "_seedWeight": seed_weight,
        "_viaSeedTitle": via,
    }


def test_parse_params_bounds_and_skips_garbage():
    parsed = rec.parse_recommendation_params({
        "seeds": "tv:1396:3,movie:603:99,tv:1396:5,bogus,tv:x:2,movie:-4:1",
        "exclude": "tv:1,movie:2,nope,tv:3",
        "page": "99", "limit": "1",
    })
    assert [(s["type"], s["id"], s["weight"]) for s in parsed["seeds"]] == [
        ("movie", 603, 6.0), ("tv", 1396, 5.0)]  # deduped, clamped, sorted
    assert parsed["exclude"] == {("tv", 1), ("movie", 2), ("tv", 3)}
    assert parsed["page"] == rec.MAX_PAGE
    assert parsed["limit"] == 6
    empty = rec.parse_recommendation_params({})
    assert empty["seeds"] == [] and empty["page"] == 1


def test_profile_genres_type_era_rating_floor():
    resolved = [
        _seed("tv", 1396, weight=6.0, genres=(18, 80), year=2008, rating=8.9),
        _seed("tv", 66732, weight=3.0, genres=(18, 9648), year=2016, rating=8.6),
        _seed("movie", 603, weight=3.0, genres=(28, 878), year=1999, rating=8.2),
    ]
    profile = rec.compute_profile(resolved)
    assert profile["coldStart"] is False
    assert profile["seedCount"] == 3
    assert profile["topGenres"][0]["key"] == "drama"
    assert profile["topGenres"][0]["labelFa"] == "درام"
    assert profile["topGenres"][0]["count"] == 2
    assert profile["preferredType"] == "tv"
    assert profile["typeShare"]["tv"] == 0.75
    assert profile["medianYear"] == 2008
    assert profile["eraDecade"] == 2000
    assert profile["ratingFloor"] == 8.2
    # Movie/TV taxonomy merge: 10759 counts as action like 28.
    merged = rec.compute_profile([
        _seed("tv", 1, genres=(10759,)), _seed("movie", 2, genres=(28,))])
    assert merged["topGenres"][0]["key"] == "action"
    assert merged["topGenres"][0]["count"] == 2


def test_cold_start_profile_is_honest():
    profile = rec.compute_profile([_seed("tv", 1)])
    assert profile["coldStart"] is True
    empty = rec.compute_profile([])
    assert empty["coldStart"] is True and empty["topGenres"] == []


def _run(monkeypatch, pool, seeds=None, exclude=(), availability=None, ai=None):
    resolved = seeds if seeds is not None else [
        _seed("tv", 1396, weight=6.0, title="Breaking Bad"),
        _seed("tv", 66732, weight=3.0, genres=(18, 9648), year=2016, rating=8.6),
    ]
    monkeypatch.setattr(rec, "resolve_seeds", lambda s: resolved)
    monkeypatch.setattr(rec, "_candidate_pool", lambda r, p, page: pool)
    params = {
        "seeds": [{"type": s["type"], "id": s["id"], "weight": s["weight"]}
                  for s in resolved],
        "exclude": set(exclude), "page": 1, "limit": 18,
    }
    return rec.recommendations(
        params,
        availability_fn=availability or (lambda pairs: {"items": []}),
        ai_fn=ai or (lambda items, profile: None),
    )


def test_ranking_exclusion_and_reasons(monkeypatch):
    pool = [
        _item(1, genres=(35,), rating=9.5, popularity=500),          # comedy
        _item(2, genres=(18, 80), rating=8.4, popularity=60),        # drama+crime
        _item(1396, genres=(18, 80), rating=9.9),                    # the seed itself
        _item(3, genres=(18,), rating=8.0, seed_hits=2, seed_weight=6.0,
              via="Breaking Bad"),
        _item(4, genres=(18, 80), rating=8.8),                       # excluded below
        _item(5, genres=(18, 80), rating=8.8, votes=2),              # too few votes
    ]
    payload = _run(monkeypatch, pool, exclude={("tv", 4)})
    ids = [i["id"] for i in payload["items"]]
    assert 1396 not in ids and 4 not in ids and 5 not in ids
    # Genre match beats a higher-rated off-taste title.
    assert ids.index(2) < ids.index(1)
    by_id = {i["id"]: i for i in payload["items"]}
    assert by_id[2]["reasonFa"] == "چون درام و جنایی دوست داری"
    assert by_id[3]["reasonFa"] == "شبیهٔ Breaking Bad"
    assert payload["coldStart"] is False and payload["aiUsed"] is False


def test_availability_boost_and_failure_degradation(monkeypatch):
    pool = [
        _item(1, genres=(18, 80), rating=8.5, popularity=50),
        _item(2, genres=(18, 80), rating=8.5, popularity=50),
    ]

    def dubbed(pairs):
        return {"items": [
            {"type": kind, "tmdbId": item_id, "status": "ok",
             "dub": item_id == 2, "sub": False}
            for kind, item_id in pairs]}

    payload = _run(monkeypatch, [dict(i) for i in pool], availability=dubbed)
    assert [i["id"] for i in payload["items"]] == [2, 1]  # dub boost wins the tie
    assert payload["items"][0]["availability"] == {"dub": True, "sub": False}
    assert "دوبلهٔ فارسی دارد" in payload["items"][0]["reasonsFa"]

    def broken(pairs):
        raise RuntimeError("ccloud down")

    payload = _run(monkeypatch, [dict(i) for i in pool], availability=broken)
    assert len(payload["items"]) == 2  # still served, just unboosted
    assert payload["partial"] is True


def test_ai_reasons_used_only_when_valid(monkeypatch):
    pool = [_item(1), _item(2, rating=8.0)]
    payload = _run(monkeypatch, [dict(i) for i in pool],
                   ai=lambda items, profile: ["دلیل هوش مصنوعی"] * len(items))
    assert payload["aiUsed"] is True
    assert payload["items"][0]["reasonFa"] == "دلیل هوش مصنوعی"
    assert payload["items"][0]["aiReasonFa"] == "دلیل هوش مصنوعی"

    def exploding(items, profile):
        raise RuntimeError("litellm down")

    payload = _run(monkeypatch, [dict(i) for i in pool], ai=exploding)
    assert payload["aiUsed"] is False
    assert payload["items"][0]["reasonFa"]  # heuristic reason survives


def test_ai_reasons_env_gated_and_validated(monkeypatch):
    profile = rec.compute_profile([_seed("tv", 1), _seed("tv", 2)])
    items = [{"title": "X", "originalTitle": "X", "matchedGenresFa": ["درام"]}]
    monkeypatch.delenv("LITELLM_API_KEY", raising=False)
    assert rec._ai_reasons(items, profile) is None  # no key -> heuristic only
    monkeypatch.setenv("LITELLM_API_KEY", "test-key")
    monkeypatch.setattr(rec, "cache_get", lambda key, ttl: None)

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return b'{"choices":[{"message":{"content":"[\\"not persian\\"]"}}]}'

    monkeypatch.setattr(rec.urllib.request, "urlopen",
                        lambda request, timeout: FakeResponse())
    assert rec._ai_reasons(items, profile) is None  # non-Persian rejected

    def timeout(request, timeout):
        raise TimeoutError("slow")

    monkeypatch.setattr(rec.urllib.request, "urlopen", timeout)
    assert rec._ai_reasons(items, profile) is None  # timeout -> heuristic


def test_cold_start_payload(monkeypatch):
    pool = [_item(1, rating=8.9, popularity=300), _item(2, kind="movie", rating=8.7)]
    payload = _run(monkeypatch, pool, seeds=[])
    assert payload["coldStart"] is True
    assert payload["items"][0]["reasonFa"] == "محبوب و پرامتیاز"


def test_ai_opt_out_never_calls_model(monkeypatch):
    pool = [_item(1), _item(2, rating=8.0)]
    calls = []

    def spy(items, profile):
        calls.append(1)
        return ["دلیل هوش مصنوعی"] * len(items)

    resolved = [
        _seed("tv", 1396, weight=6.0, title="Breaking Bad"),
        _seed("tv", 66732, weight=3.0, genres=(18, 9648), year=2016, rating=8.6),
    ]
    monkeypatch.setattr(rec, "resolve_seeds", lambda s: resolved)
    monkeypatch.setattr(rec, "_candidate_pool", lambda r, p, page: pool)
    params = {
        "seeds": [{"type": s_["type"], "id": s_["id"], "weight": s_["weight"]}
                  for s_ in resolved],
        "exclude": set(), "page": 1, "limit": 18, "ai": False,
    }
    payload = rec.recommendations(
        params, availability_fn=lambda pairs: {"items": []}, ai_fn=spy)
    assert calls == [] and payload["aiUsed"] is False
    assert rec.parse_recommendation_params({"ai": "0"})["ai"] is False
    assert rec.parse_recommendation_params({})["ai"] is True


def test_ai_prompt_sends_no_seed_titles(monkeypatch):
    profile = rec.compute_profile([
        _seed("tv", 1396, weight=6.0, title="Breaking Bad"),
        _seed("tv", 66732, weight=3.0, genres=(18, 9648)),
    ])
    items = [{"title": "Candidate", "originalTitle": "Candidate",
              "matchedGenresFa": ["درام"]}]
    monkeypatch.setenv("LITELLM_API_KEY", "test-key")
    monkeypatch.setattr(rec, "cache_get", lambda key, ttl: None)
    monkeypatch.setattr(rec, "cache_put", lambda key, value: None)
    captured = {}

    class FakeResponse:
        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def read(self):
            return ('{"choices":[{"message":{"content":'
                    '"[\\"چون درام دوست داری\\"]"}}]}').encode()

    def fake_urlopen(request, timeout):
        captured["body"] = request.data.decode("utf-8")
        captured["timeout"] = timeout
        return FakeResponse()

    monkeypatch.setattr(rec.urllib.request, "urlopen", fake_urlopen)
    reasons = rec._ai_reasons(items, profile)
    assert reasons == ["چون درام دوست داری"]
    assert "Breaking Bad" not in captured["body"]  # seed titles stay home
    assert "Candidate" in captured["body"]
    assert captured["timeout"] <= 5  # short timeout, heuristic fallback
