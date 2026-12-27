"""Tests for Persian subtitle search/normalization (no live network)."""

import gzip
import io
import os
import pathlib
import sys
import tempfile
import zipfile

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
os.environ.setdefault("SERIES_RADAR_HOME", tempfile.mkdtemp(prefix="series-radar-sub-"))
os.environ.setdefault("TMDB_BEARER_TOKEN", "test-token")
sys.path.insert(0, str(ROOT))

from series_radar import subtitles as subs  # noqa: E402

LEGACY = [
    {
        "SubLanguageID": "per", "SubFileName": "Dune.Part.Two.2024.1080p.BluRay.srt",
        "SubFormat": "srt", "SubDownloadsCnt": "5000", "SubRating": "8.0",
        "SubEncoding": "CP1256", "SubSumCD": "1", "SubFromTrusted": "1",
        "MovieReleaseName": "Dune.Part.Two.2024.1080p.BluRay.x264-GRP",
        "SubDownloadLink": "https://dl.opensubtitles.org/en/download/src-api/vrf-x/filead/111.gz",
    },
    {
        "SubLanguageID": "per", "SubFileName": "Dune2_CD1.srt", "SubFormat": "srt",
        "SubDownloadsCnt": "90000", "SubRating": "10.0", "SubSumCD": "2",
        "MovieReleaseName": "Dune Part Two CD1",
        "SubDownloadLink": "https://dl.opensubtitles.org/en/download/src-api/vrf-y/filead/222.gz",
    },
    {
        "SubLanguageID": "eng", "SubFileName": "Dune.en.srt", "SubFormat": "srt",
        "SubDownloadsCnt": "99999",
        "SubDownloadLink": "https://dl.opensubtitles.org/en/download/src-api/vrf-z/filead/333.gz",
    },
    {
        "SubLanguageID": "per", "SubFileName": "Dune.sub", "SubFormat": "sub",
        "SubDownloadsCnt": "99999",
        "SubDownloadLink": "https://dl.opensubtitles.org/en/download/src-api/vrf-w/filead/444.gz",
    },
]

STREMIO = {"subtitles": [
    {"id": "1", "lang": "fas", "subtitleFileName": "Dune.Part.Two.2024.1080p.BluRay.srt",
     "movieReleaseName": "Dune.Part.Two.2024.1080p.BluRay.x264-GRP",
     "url": "https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/111"},
    {"id": "2", "lang": "fas", "subtitleFileName": "Dune.WEB.srt",
     "movieReleaseName": "Dune.Part.Two.2024.WEB-DL",
     "url": "https://subs5.strem.io/en/download/subencoding-stremio-utf8/src-api/file/555"},
    {"id": "3", "lang": "eng", "subtitleFileName": "Dune.en.srt",
     "url": "https://subs5.strem.io/en/download/src-api/file/666"},
]}


def test_parse_opensubtitles_filters_language_and_format():
    items = subs.parse_opensubtitles(LEGACY, "movie")
    assert [item["id"] for item in items] == ["os:111", "os:222"]
    assert items[0]["downloads"] == 5000
    assert items[0]["rating"] == 8.0
    assert items[0]["trusted"] is True


def test_parse_stremio_persian_only():
    items = subs.parse_stremio(STREMIO, "movie")
    assert [item["id"] for item in items] == ["stremio:111", "stremio:555"]


def test_parse_tv_episode_mismatch_dropped():
    rows = [dict(LEGACY[0], SeriesSeason="1", SeriesEpisode="2")]
    assert subs.parse_opensubtitles(rows, "tv", 1, 1) == []
    assert len(subs.parse_opensubtitles(rows, "tv", 1, 2)) == 1


def test_parse_subdl():
    payload = {"subtitles": [{
        # Real SubDL API shape (verified live 2026-12-27).
        "language": "FA", "lang": "Farsi_Persian",
        "release_name": "Dune.Part.Two.2024.BluRay",
        "name": "Dune.fa.zip", "url": "/subtitle/abc.zip?api_key=SECRET",
        "downloads": 42,
    }, {
        "language": "EN", "lang": "English",
        "release_name": "Dune", "name": "Dune.en.srt",
        "url": "/subtitle/def.zip",
    }]}
    items = subs.parse_subdl(payload, "movie")
    assert len(items) == 1
    assert items[0]["provider"] == "subdl"
    assert items[0]["_downloadUrl"] == "https://dl.subdl.com/subtitle/abc.zip"


def test_ranking_prefers_downloads_but_not_split_cd():
    items = subs.parse_opensubtitles(LEGACY, "movie")
    ranked = subs.rank_subtitles(items)
    # 90k-download split-CD loses to the complete 5k trusted file.
    assert ranked[0]["id"] == "os:111"


def test_ranking_release_hint_boosts_matching_release():
    items = subs.parse_stremio(STREMIO, "movie")
    ranked = subs.rank_subtitles(items, "Dune.Part.Two.2024.1080p.BluRay.x264-GRP.mkv")
    assert ranked[0]["id"] == "stremio:111"


def test_merge_dedupes_by_file_id_preferring_legacy():
    merged = subs._merge(
        subs.parse_stremio(STREMIO, "movie") + subs.parse_opensubtitles(LEGACY, "movie"))
    ids = [item["id"] for item in merged]
    assert "os:111" in ids and "stremio:111" not in ids
    assert "stremio:555" in ids


FA_SRT = "1\n00:00:01,000 --> 00:00:02,000\nسلام دنيا\n"


def test_normalize_cp1256_and_arabic_letters():
    # ي (Arabic yeh) + ك (Arabic kaf) in Windows-1256 bytes.
    raw = "1\n00:00:01,000 --> 00:00:02,000\n\u064a\u0643 \u0633\u0644\u0627\u0645\n".encode("cp1256")
    out = subs.normalize_subtitle_bytes(raw, "fa.srt", "CP1256").decode("utf-8")
    assert "\u06cc\u06a9" in out  # یک with Persian letters
    assert "\u064a" not in out and "\u0643" not in out


def test_normalize_detects_cp1256_without_hint():
    raw = FA_SRT.encode("cp1256")
    out = subs.normalize_subtitle_bytes(raw, "fa.srt").decode("utf-8")
    assert "سلام دنیا" in out


def test_normalize_gzip_and_zip():
    gz = gzip.compress(FA_SRT.encode("utf-8"))
    assert "سلام" in subs.normalize_subtitle_bytes(gz, "fa.srt").decode("utf-8")
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr("Show.S01E01.srt", FA_SRT)
        archive.writestr("Show.S01E02.srt", FA_SRT.replace("سلام", "خداحافظ"))
        archive.writestr("readme.txt", "hi")
    out = subs.normalize_subtitle_bytes(buffer.getvalue(), "pack.zip", "", 1, 2)
    assert "خداحافظ" in out.decode("utf-8")


def test_normalize_vtt_and_ass():
    vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nسلام\n"
    out = subs.normalize_subtitle_bytes(vtt.encode(), "fa.vtt").decode("utf-8")
    assert "00:00:01,000 --> 00:00:02,500" in out and "سلام" in out
    ass = ("[Script Info]\n[Events]\n"
           "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
           "Dialogue: 0,0:00:01.00,0:00:02.50,Default,,0,0,0,,{\\an8}سلام\\Nدنیا\n")
    out = subs.normalize_subtitle_bytes(ass.encode(), "fa.ass").decode("utf-8")
    assert "00:00:01,000 --> 00:00:02,500" in out
    assert "سلام\nدنیا" in out


def test_normalize_rejects_non_subtitle():
    with pytest.raises(ValueError):
        subs.normalize_subtitle_bytes(b"<html>not a subtitle</html>", "fa.srt")


def test_download_allowlist():
    assert subs.is_allowed_download_url(
        "https://dl.opensubtitles.org/en/download/filead/111.gz")
    assert subs.is_allowed_download_url("https://subs5.strem.io/en/download/file/111")
    assert subs.is_allowed_download_url("https://dl.subdl.com/subtitle/abc.zip")
    assert not subs.is_allowed_download_url("https://evil.example/fa.srt")
    assert not subs.is_allowed_download_url("http://dl.opensubtitles.org/x")
    assert not subs.is_allowed_download_url("https://dl.opensubtitles.org@evil.example/x")
    assert not subs.is_allowed_download_url("https://127.0.0.1/admin")
    assert not subs.is_allowed_download_url("https://dl.opensubtitles.org:8443/x")


def _fake_fetchers():
    return {
        "opensubtitles": lambda url: LEGACY,
        "stremio": lambda url: STREMIO,
    }


def test_get_subtitles_public_shape_hides_download_urls(monkeypatch):
    monkeypatch.setattr(subs, "_resolve_title", lambda *a: {
        "title": "Dune: Part Two", "displayTitle": "Dune: Part Two",
        "year": 2024, "imdbId": "tt15239678", "latestEpisode": None})
    payload = subs.get_subtitles("movie", 693134, fetchers=_fake_fetchers())
    assert payload["status"] == "ok"
    assert payload["providers"]["subdl"] == "disabled"
    assert payload["items"][0]["id"] == "os:111"
    assert payload["items"][0]["url"].startswith("/api/subtitles/file.srt?")
    assert "dl.opensubtitles" not in str(payload)


def test_get_subtitles_all_providers_down_is_error_not_exception(monkeypatch):
    monkeypatch.setattr(subs, "_resolve_title", lambda *a: {
        "title": "X", "displayTitle": "X", "year": 2024,
        "imdbId": "tt0000001", "latestEpisode": None})

    def boom(url):
        raise RuntimeError("down")

    payload = subs.get_subtitles(
        "movie", 1, fetchers={"opensubtitles": boom, "stremio": boom})
    assert payload["status"] == "error"
    assert payload["items"] == []


def test_get_subtitle_file_resolves_id_through_search(monkeypatch):
    monkeypatch.setattr(subs, "_resolve_title", lambda *a: {
        "title": "Dune: Part Two", "displayTitle": "Dune: Part Two",
        "year": 2024, "imdbId": "tt15239678", "latestEpisode": None})
    seen = {}

    def download(url):
        seen["url"] = url
        return gzip.compress(FA_SRT.encode("cp1256"))

    out = subs.get_subtitle_file(
        "movie", 693134, 0, 0, "os:111",
        fetchers=_fake_fetchers(), download=download)
    assert "سلام" in out.decode("utf-8")
    assert seen["url"].startswith("https://dl.opensubtitles.org/")
    with pytest.raises(subs.SubtitleNotFound):
        subs.get_subtitle_file(
            "movie", 693134, 0, 0, "os:999",
            fetchers=_fake_fetchers(), download=download)


def test_ranking_reserves_slots_for_subdl():
    os_items = [dict(subs.parse_opensubtitles(LEGACY, "movie")[0],
                     id="os:%d" % n, _fileId=str(n), downloads=9000 - n)
                for n in range(25)]
    subdl_items = subs.parse_subdl({"subtitles": [{
        "language": "FA", "lang": "Farsi_Persian",
        "release_name": "Dune.Part.Two.2024.BluRay",
        "name": "Dune.fa.zip", "url": "/subtitle/abc.zip",
    }]}, "movie")
    ranked = subs.rank_subtitles(os_items + subdl_items)
    assert len(ranked) == subs.MAX_ITEMS
    assert any(i["provider"] == "subdl" for i in ranked)
