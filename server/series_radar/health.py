"""Sources health dashboard + change detection for Telegram alerts.

One light, cached probe per playback/download/subtitle source so the
Settings page can show «سلامت منابع» (status, last check, current domain)
without hammering third parties, and so the alert script can notify only
when something actually changes (domain rotation or a source going
down/back up) instead of repeating itself.

Sources:
- Film2Media / Donyaye Serial: status and current domain come from the
  existing daily domain-rotation state in downloads.py; calling the base
  helpers reuses that mechanism (and its lock) instead of probing twice.
- CCloud: HTTPS reachability of its known hosts (any HTTP answer counts
  as alive; the API key is never sent by the probe and never leaves the
  server).
- SubDL / OpenSubtitles: HTTPS reachability of the API hosts. SubDL
  without a configured key is reported honestly as «unconfigured».

Every probe is injectable for tests and never raises: a broken source is
a status, not an exception.
"""

import datetime as dt
import time
import urllib.error
import urllib.parse
import urllib.request

from .cache import cache_get, cache_put
from .downloads import (
    DONYAYE_STATE_KEY,
    F2M_STATE_KEY,
    donyaye_base,
    film2media_bases,
)
from .sources import CCLOUD_HOSTS, _ccloud_key
from .subtitles import _subdl_key

__all__ = ["get_sources_health", "diff_health", "HEALTH_CACHE_TTL"]

HEALTH_CACHE_KEY = "sources-health:v1"
HEALTH_CACHE_TTL = 600
PROBE_TIMEOUT = 6
PROBE_UA = "Mozilla/5.0 (compatible; SeriesRadarHealth/1.0)"

# (id, Persian label, probe URL or None when state-driven)
_SUBTITLE_PROBES = (
    ("subdl", "SubDL", "https://api.subdl.com"),
    ("opensubtitles", "OpenSubtitles", "https://rest.opensubtitles.org"),
)

_STATUS_FA = {
    "ok": "سالم",
    "degraded": "ناپایدار",
    "down": "قطع",
    "unconfigured": "پیکربندی نشده",
    "unknown": "نامشخص",
}


def _iso(epoch):
    if not epoch:
        return None
    return dt.datetime.fromtimestamp(
        epoch, dt.timezone.utc).isoformat(timespec="seconds").replace(
            "+00:00", "Z")


def _host_of(url):
    return urllib.parse.urlsplit(url or "").hostname or ""


def _probe_url(url, timeout=PROBE_TIMEOUT):
    """True when the host answers HTTP at all (even 403/404: it is alive).

    Only transport failures (DNS, TLS, timeout, refused) count as down.
    """
    request = urllib.request.Request(
        url, headers={"User-Agent": PROBE_UA}, method="GET")
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            response.read(512)
            return True
    except urllib.error.HTTPError:
        return True
    except Exception:
        return False


def _entry(source_id, label, status, domain, checked_at, detail=""):
    return {
        "id": source_id,
        "label": label,
        "status": status,
        "domain": domain,
        "checkedAt": _iso(checked_at),
        "detail": detail,
    }


def _film2media_entry(now):
    try:
        source, _mirror = film2media_bases(now=now)
    except Exception:
        source = ""
    state = cache_get(F2M_STATE_KEY, 10 ** 9) or {}
    checked = state.get("checkedAt") or now
    if not source:
        status = "unknown"
    elif state.get("ok"):
        status = "ok"
    elif state:
        # Last daily probe could not validate a WP source; the known
        # domain may still work from the phone, so this is degraded,
        # not a hard down.
        status = "degraded"
    else:
        status = "unknown"
    return _entry("film2media", "Film2Media", status, _host_of(source),
                  checked)


def _donyaye_entry(now):
    try:
        base = donyaye_base(now=now)
    except Exception:
        base = ""
    state = cache_get(DONYAYE_STATE_KEY, 10 ** 9) or {}
    checked = state.get("checkedAt") or now
    if not base:
        status = "unknown"
    elif state.get("ok"):
        status = "ok"
    elif state:
        status = "degraded"
    else:
        status = "unknown"
    return _entry("donyaye", "دنیای سریال", status, _host_of(base), checked)


def _ccloud_entry(now, probe):
    if not _ccloud_key():
        return _entry("ccloud", "CCloud", "unconfigured", "", now,
                      "کلید API روی سرور تنظیم نشده است")
    for host in CCLOUD_HOSTS:
        if probe(host + "/"):
            return _entry("ccloud", "CCloud", "ok", _host_of(host), now)
    return _entry("ccloud", "CCloud", "down", _host_of(CCLOUD_HOSTS[0]), now)


def _subtitle_entry(source_id, label, url, now, probe):
    if source_id == "subdl" and not _subdl_key():
        return _entry(source_id, label, "unconfigured", _host_of(url), now,
                      "کلید API روی سرور تنظیم نشده است")
    alive = probe(url + "/")
    return _entry(source_id, label, "ok" if alive else "down",
                  _host_of(url), now)


def collect_sources_health(now=None, probe=None):
    """Fresh (uncached) health snapshot; probes injectable for tests."""
    now = time.time() if now is None else now
    probe = probe or _probe_url
    items = [
        _film2media_entry(now),
        _donyaye_entry(now),
        _ccloud_entry(now, probe),
    ]
    for source_id, label, url in _SUBTITLE_PROBES:
        items.append(_subtitle_entry(source_id, label, url, now, probe))
    return {"checkedAt": _iso(now), "items": items}


def get_sources_health(force=False, now=None, probe=None):
    """Cached snapshot for the dashboard (10 minutes; refresh=1 forces)."""
    now = time.time() if now is None else now
    if not force:
        cached = cache_get(HEALTH_CACHE_KEY, HEALTH_CACHE_TTL)
        if isinstance(cached, dict) and cached.get("items"):
            return cached
    snapshot = collect_sources_health(now=now, probe=probe)
    try:
        cache_put(HEALTH_CACHE_KEY, snapshot)
    except OSError:
        pass
    return snapshot


def diff_health(previous, current):
    """Persian alert lines for real changes only (status or domain).

    First run (no previous snapshot) alerts nothing: the state file is
    seeded silently so enabling the timer never spams. Unchanged sources
    produce no lines, so a repeated check sends nothing.
    """
    if not isinstance(previous, dict) or not previous.get("items"):
        return []
    before = {item.get("id"): item for item in previous["items"]
              if isinstance(item, dict)}
    lines = []
    for item in current.get("items", []):
        old = before.get(item.get("id"))
        if old is None:
            continue
        label = item.get("label") or item.get("id")
        if old.get("domain") and item.get("domain") \
                and old["domain"] != item["domain"]:
            lines.append(
                "🔄 چرخش دامنهٔ %s: %s ← %s"
                % (label, item["domain"], old["domain"]))
        if old.get("status") != item.get("status"):
            icon = "✅" if item.get("status") == "ok" else "⚠️"
            lines.append(
                "%s وضعیت %s عوض شد: %s (قبلاً %s)%s"
                % (icon, label,
                   _STATUS_FA.get(item.get("status"), item.get("status")),
                   _STATUS_FA.get(old.get("status"), old.get("status")),
                   " — دامنهٔ فعلی: " + item["domain"]
                   if item.get("domain") else ""))
    return lines
