"""Environment, paths and shared constants."""

import datetime as dt
import os

def _product_version() -> str:
    try:
        import json
        from pathlib import Path
        data = json.loads((Path(__file__).resolve().parents[2] / "version.json").read_text())
        return str(data.get("version", "0.0.0"))
    except Exception:
        return os.environ.get("SERIES_RADAR_VERSION", "0.0.0")


PORT = int(os.environ.get("SERIES_RADAR_PORT", "8090"))
# Bind localhost by default (v1.28.0): nginx on :8443 is the only public
# entry point and proxies to 127.0.0.1:8090. Set SERIES_RADAR_HOST=0.0.0.0
# only for local development on a trusted network.
HOST = os.environ.get("SERIES_RADAR_HOST", "127.0.0.1")
# Public origin the app/site already reach; used for absolute proxied
# poster URLs so already-installed apps benefit without an update.
PUBLIC_API_BASE = os.environ.get(
    "SERIES_RADAR_PUBLIC_API_BASE", "https://radar.hajsharifi.online:8443"
).rstrip("/")
VERSION = _product_version()
BASE_DIR = os.environ.get("SERIES_RADAR_HOME", "/opt/series-radar-api")
CACHE_DIR = os.environ.get("SERIES_RADAR_CACHE", os.path.join(BASE_DIR, "cache"))
TEHRAN_TZ = dt.timezone(dt.timedelta(hours=3, minutes=30))
TOKEN_FILE = os.environ.get("TMDB_TOKEN_FILE", os.path.join(BASE_DIR, "token"))
TMDB = "https://api.themoviedb.org/3"
TVMaze = "https://api.tvmaze.com"
BOM = "https://www.boxofficemojo.com"

# Only these browser origins may read the API. Anything else gets no CORS
# header, which blocks scripted cross-origin reads in every current browser.
ALLOWED_ORIGINS = frozenset(
    value.strip()
    for value in os.environ.get(
        "SERIES_RADAR_ALLOWED_ORIGINS",
        "https://radar.hajsharifi.online,"
        "https://appassets.androidplatform.net,"
        "http://localhost:4199,"
        "http://127.0.0.1:4199,"
        "http://localhost:5173,"
        "http://127.0.0.1:5173",
    ).split(",")
    if value.strip()
)
# When set, /api/metrics requires this token. When unset, proxied requests
# (nginx always sets X-Forwarded-For) are refused, so the endpoint is never
# anonymously public in production.
METRICS_TOKEN = os.environ.get("SERIES_RADAR_METRICS_TOKEN", "")
OMDB = "https://www.omdbapi.com"
UA = (
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0 Safari/537.36"
)

try:
    os.makedirs(CACHE_DIR, exist_ok=True)
except OSError:
    pass


def load_tmdb_token():
    """Prefer the environment (CI/dev), then the deployed token file."""
    token = os.environ.get("TMDB_BEARER_TOKEN", "").strip()
    if token:
        return token
    try:
        with open(TOKEN_FILE, "r", encoding="utf-8") as token_file:
            return token_file.read().strip()
    except OSError:
        return ""


TMDB_TOKEN = load_tmdb_token()
TMDB_HEADERS = {"Authorization": "Bearer " + TMDB_TOKEN, "Accept": "application/json"}
OMDB_API_KEY = os.environ.get("OMDB_API_KEY", "")
# CCloud direct-source catalogue app key (server-side only; set it in the
# deployed env file, never commit it). Empty disables that source cleanly.
CCLOUD_API_KEY = os.environ.get("CCLOUD_API_KEY", "")
# Optional SubDL subtitle key (server-side only). Empty disables SubDL;
# OpenSubtitles carries Persian subtitles without a personal key.
SUBDL_API_KEY = os.environ.get("SUBDL_API_KEY", "")
TORRENTIO_BASE = os.environ.get(
    "TORRENTIO_BASE",
    "https://torrentio.strem.fun/sort=qualityseeders|qualityfilter=cam,scr,unknown",
)
CACHE_MAX_AGE = int(os.environ.get("SERIES_RADAR_CACHE_MAX_AGE", str(30 * 86400)))
CACHE_TEMP_MAX_AGE = int(os.environ.get("SERIES_RADAR_CACHE_TEMP_MAX_AGE", str(3600)))


def today_tehran():
    """Current date in Asia/Tehran (Iran has no DST since 2022)."""
    return dt.datetime.now(TEHRAN_TZ).date()
