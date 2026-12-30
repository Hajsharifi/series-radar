#!/usr/bin/env python3
"""Telegram alert on playback-source changes (domain rotation / outage).

Run by series-radar-source-health.timer every 30 minutes. It reads the
local API's cached /api/sources/health snapshot, diffs it against the
previous state file, and sends ONE Telegram message only when a source
changed status or domain. Unchanged checks send nothing; the first run
seeds the state silently.

The bot token and admin chat id are read at runtime from the existing
bot env file (/opt/arash-ai-bot/.env: BOT_TOKEN, ADMIN_ID) — the same
file the Sarvarban watcher uses. Values are never printed, logged, or
stored anywhere else.
"""

import json
import os
import sys
import urllib.parse
import urllib.request

HEALTH_URL = os.environ.get(
    "SERIES_RADAR_HEALTH_URL",
    "http://127.0.0.1:8090/api/sources/health?refresh=1")
STATE_FILE = os.environ.get(
    "SERIES_RADAR_HEALTH_STATE",
    "/var/lib/series-radar/source-health-state.json")
BOT_ENV_FILE = os.environ.get(
    "SERIES_RADAR_BOT_ENV", "/opt/arash-ai-bot/.env")

# The diff logic lives with the API code; reuse it when importable so the
# alert wording and the dashboard can never drift apart.
sys.path.insert(0, "/opt/series-radar-api")
try:
    from series_radar.health import diff_health
except Exception:  # pragma: no cover - deployed API always has it
    diff_health = None


def fetch_health():
    request = urllib.request.Request(
        HEALTH_URL, headers={"User-Agent": "SeriesRadarHealthAlert/1.0"})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.loads(response.read().decode("utf-8"))


def load_state():
    try:
        with open(STATE_FILE, "r", encoding="utf-8") as handle:
            return json.load(handle)
    except Exception:
        return None


def save_state(snapshot):
    directory = os.path.dirname(STATE_FILE)
    os.makedirs(directory, mode=0o755, exist_ok=True)
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(snapshot, handle, ensure_ascii=False)
    os.replace(tmp, STATE_FILE)


def read_bot_credentials():
    values = {}
    with open(BOT_ENV_FILE, "r", encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            values[key.strip()] = value.strip().strip('"').strip("'")
    return values.get("BOT_TOKEN", ""), values.get("ADMIN_ID", "")


def send_telegram(text):
    token, chat_id = read_bot_credentials()
    if not token or not chat_id:
        raise RuntimeError("bot credentials missing in env file")
    body = urllib.parse.urlencode(
        {"chat_id": chat_id, "text": text}).encode("utf-8")
    request = urllib.request.Request(
        "https://api.telegram.org/bot%s/sendMessage" % token, data=body)
    with urllib.request.urlopen(request, timeout=30) as response:
        response.read()


def main():
    current = fetch_health()
    previous = load_state()
    lines = diff_health(previous, current) if diff_health else []
    if lines:
        send_telegram("📡 سریال رادار — سلامت منابع\n" + "\n".join(lines))
        print("alert sent: %d change(s)" % len(lines))
    else:
        print("no source changes")
    save_state(current)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
