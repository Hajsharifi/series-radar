"""Sources-health snapshot + change-only alert diffing (v1.29.0)."""

from series_radar import health


def _snapshot(items):
    return {"checkedAt": "2026-12-30T00:00:00Z", "items": items}


def _item(source_id, status, domain):
    return {"id": source_id, "label": source_id, "status": status,
            "domain": domain, "checkedAt": None, "detail": ""}


def test_diff_first_run_is_silent():
    current = _snapshot([_item("ccloud", "down", "a.example")])
    assert health.diff_health(None, current) == []
    assert health.diff_health({}, current) == []


def test_diff_unchanged_is_silent():
    snap = _snapshot([_item("ccloud", "ok", "a.example"),
                      _item("donyaye", "ok", "d.example")])
    assert health.diff_health(snap, snap) == []


def test_diff_reports_status_change_once():
    before = _snapshot([_item("ccloud", "ok", "a.example")])
    after = _snapshot([_item("ccloud", "down", "a.example")])
    lines = health.diff_health(before, after)
    assert len(lines) == 1
    assert "ccloud" in lines[0] and "قطع" in lines[0]
    # Repeating the same state must not alert again.
    assert health.diff_health(after, after) == []


def test_diff_reports_domain_rotation():
    before = _snapshot([_item("donyaye", "ok", "old.example")])
    after = _snapshot([_item("donyaye", "ok", "new.example")])
    lines = health.diff_health(before, after)
    assert len(lines) == 1
    assert "new.example" in lines[0] and "old.example" in lines[0]


def test_collect_uses_injected_probe_and_never_raises(monkeypatch):
    monkeypatch.setattr(health, "_ccloud_key", lambda: "secret-key")
    monkeypatch.setattr(health, "_subdl_key", lambda: "")
    monkeypatch.setattr(health, "film2media_bases",
                        lambda now=None: ("https://f2m.example", "https://m.example"))
    monkeypatch.setattr(health, "donyaye_base",
                        lambda now=None: "https://donyaye.example")
    monkeypatch.setattr(health, "cache_get", lambda key, ttl: {"ok": True, "checkedAt": 100})

    def probe(url):
        return "opensubtitles" in url  # ccloud hosts all down

    snap = health.collect_sources_health(now=1000, probe=probe)
    by_id = {item["id"]: item for item in snap["items"]}
    assert by_id["film2media"]["status"] == "ok"
    assert by_id["film2media"]["domain"] == "f2m.example"
    assert by_id["donyaye"]["domain"] == "donyaye.example"
    assert by_id["ccloud"]["status"] == "down"
    assert by_id["subdl"]["status"] == "unconfigured"
    assert by_id["opensubtitles"]["status"] == "ok"
    # The API key must never leak into the dashboard payload.
    assert "secret-key" not in repr(snap)


def test_collect_ccloud_unconfigured_without_key(monkeypatch):
    monkeypatch.setattr(health, "_ccloud_key", lambda: "")
    monkeypatch.setattr(health, "_subdl_key", lambda: "k")
    monkeypatch.setattr(health, "film2media_bases",
                        lambda now=None: ("https://f2m.example", ""))
    monkeypatch.setattr(health, "donyaye_base", lambda now=None: "")
    monkeypatch.setattr(health, "cache_get", lambda key, ttl: None)
    snap = health.collect_sources_health(now=1000, probe=lambda url: True)
    by_id = {item["id"]: item for item in snap["items"]}
    assert by_id["ccloud"]["status"] == "unconfigured"
    assert by_id["film2media"]["status"] == "unknown"
    assert by_id["donyaye"]["status"] == "unknown"
