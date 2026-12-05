"""File-backed JSON cache with pruning."""

import json
import os
import re
import sys
import tempfile
import time

from .config import CACHE_DIR, CACHE_MAX_AGE, CACHE_TEMP_MAX_AGE

LAST_PRUNE = 0.0
CACHE_WRITE_RETRIES = 3
CACHE_TEMP_PREFIX = ".series-radar-cache-"
CACHE_TEMP_SUFFIX = ".tmp"
CACHE_TEMP_PATTERN = re.compile(r"^\.series-radar-cache-[a-zA-Z0-9_-]+\.tmp$")


def ensure_cache_dir() -> str:
    """Create the active cache directory when needed and return its path."""
    os.makedirs(CACHE_DIR, mode=0o755, exist_ok=True)
    return CACHE_DIR


def cache_health() -> dict:
    """Return cache readiness without raising to HTTP callers."""
    try:
        path = ensure_cache_dir()
        descriptor, probe = tempfile.mkstemp(
            prefix=CACHE_TEMP_PREFIX,
            suffix=CACHE_TEMP_SUFFIX,
            dir=path,
        )
        os.close(descriptor)
        os.remove(probe)
        return {"ok": True, "path": path}
    except OSError as exc:
        sys.stderr.write("cache health probe failed: %r\n" % (exc,))
        return {"ok": False, "path": CACHE_DIR}


def cache_path(key):
    safe = re.sub(r"[^a-zA-Z0-9_.-]", "_", key)
    return os.path.join(CACHE_DIR, safe + ".json")


def cache_get(key, ttl):
    try:
        with open(cache_path(key), "r", encoding="utf-8") as handle:
            payload = json.load(handle)
        if time.time() - payload.get("at", 0) <= ttl:
            return payload.get("data")
    except Exception:
        pass
    return None


def cache_put(key, data):
    """Atomically write a cache entry, recreating the directory if needed."""
    path = cache_path(key)
    last_error = None
    for attempt in range(CACHE_WRITE_RETRIES):
        temp = None
        try:
            ensure_cache_dir()
            descriptor, temp = tempfile.mkstemp(
                prefix=CACHE_TEMP_PREFIX,
                suffix=CACHE_TEMP_SUFFIX,
                dir=CACHE_DIR,
            )
            with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
                json.dump({"at": time.time(), "data": data}, handle, ensure_ascii=False)
                handle.flush()
                os.fsync(handle.fileno())
                os.fchmod(handle.fileno(), 0o644)
            os.replace(temp, path)
            temp = None
            prune_cache()
            return
        except (FileNotFoundError, NotADirectoryError) as exc:
            last_error = exc
            if attempt + 1 >= CACHE_WRITE_RETRIES:
                raise
        finally:
            if temp is not None:
                try:
                    os.remove(temp)
                except OSError:
                    pass
    raise last_error


def cache_stats():
    files = 0
    size = 0
    try:
        for entry in os.scandir(CACHE_DIR):
            try:
                if entry.is_file() and entry.name.endswith(".json"):
                    files += 1
                    size += entry.stat().st_size
            except OSError:
                pass
    except OSError:
        pass
    return files, size


def prune_cache(force=False):
    """Delete stale cache files. Runs on startup and at most hourly."""
    global LAST_PRUNE
    now = time.time()
    if not force and now - LAST_PRUNE < 3600:
        return 0
    LAST_PRUNE = now
    removed = 0
    try:
        for name in os.listdir(CACHE_DIR):
            is_cache = name.endswith(".json")
            is_temp = CACHE_TEMP_PATTERN.fullmatch(name) is not None
            if not is_cache and not is_temp:
                continue
            path = os.path.join(CACHE_DIR, name)
            max_age = CACHE_MAX_AGE if is_cache else CACHE_TEMP_MAX_AGE
            try:
                if now - os.path.getmtime(path) > max_age:
                    os.remove(path)
                    removed += 1
            except OSError:
                pass
    except OSError:
        pass
    return removed
