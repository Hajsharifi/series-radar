"""Deployment-path regression tests for cache and health checks."""

import os
import pathlib
import subprocess


ROOT = pathlib.Path(__file__).resolve().parents[2]
DEPLOY_SCRIPT_PATH = ROOT / "server" / "deploy.sh"
DEPLOY_SCRIPT = DEPLOY_SCRIPT_PATH.read_text(encoding="utf-8")
DEPLOY_WORKFLOW = (ROOT / ".github" / "workflows" / "deploy-api.yml").read_text(encoding="utf-8")


def _assert_cache_created_before_restart(script, cache_marker):
    create_cache = script.index(cache_marker)
    restart = script.index("systemctl restart series-radar-api.service")
    assert create_cache < restart


def _assert_json_health_gate(script):
    assert "curl -fsS" in script
    assert "json.load" in script
    assert 'data.get("ok")' in script


def test_deploy_script_creates_cache_before_restart():
    _assert_cache_created_before_restart(DEPLOY_SCRIPT, '"$CACHE_DIR"')


def test_deploy_script_requires_http_and_json_ok_health():
    _assert_json_health_gate(DEPLOY_SCRIPT)


def test_github_workflow_creates_cache_before_restart():
    _assert_cache_created_before_restart(DEPLOY_WORKFLOW, "/opt/series-radar-api/cache")


def test_github_workflow_requires_http_and_json_ok_health():
    _assert_json_health_gate(DEPLOY_WORKFLOW)


def test_deploy_paths_use_the_real_service_owner_for_the_cache():
    assert 'systemctl show series-radar-api.service -p User --value' in DEPLOY_SCRIPT
    assert '-o "$RUN_USER"' in DEPLOY_SCRIPT
    assert 'systemctl show series-radar-api.service -p User --value' in DEPLOY_WORKFLOW
    assert '-o "$run_user"' in DEPLOY_WORKFLOW


def _fake_deploy_bin(tmp_path, health_body):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    destination = tmp_path / "destination"

    systemctl = bin_dir / "systemctl"
    systemctl.write_text(
        "#!/bin/sh\n"
        "if [ \"$1\" = restart ]; then\n"
        "  test -d \"$SERIES_RADAR_CACHE\" || exit 41\n"
        "fi\n",
        encoding="utf-8",
    )
    curl = bin_dir / "curl"
    curl.write_text(
        "#!/bin/sh\n"
        "printf '%s\\n' '" + health_body + "'\n",
        encoding="utf-8",
    )
    sleep = bin_dir / "sleep"
    sleep.write_text("#!/bin/sh\nexit 0\n", encoding="utf-8")
    for command in (systemctl, curl, sleep):
        command.chmod(0o755)

    env = dict(os.environ)
    env.update(
        {
            "PATH": str(bin_dir) + os.pathsep + env.get("PATH", ""),
            "SERIES_RADAR_DEPLOY_DIR": str(destination),
            "SERIES_RADAR_CACHE": str(destination / "cache"),
            "SERIES_RADAR_BUILD_NATIVE": "0",
            "INSTALL_UNIT": "0",
        }
    )
    return env


def test_deploy_script_exits_cleanly_when_health_json_is_ok(tmp_path):
    env = _fake_deploy_bin(tmp_path, '{"ok": true, "tmdb": true, "cache": {"ok": true}}')

    result = subprocess.run(
        ["bash", str(DEPLOY_SCRIPT_PATH)],
        cwd=ROOT,
        env=env,
        text=True,
        capture_output=True,
        timeout=30,
    )

    assert result.returncode == 0, result.stderr


def test_deploy_script_fails_when_health_json_is_not_ok(tmp_path):
    env = _fake_deploy_bin(tmp_path, '{"ok": false, "tmdb": true, "cache": {"ok": false}}')

    result = subprocess.run(
        ["bash", str(DEPLOY_SCRIPT_PATH)],
        cwd=ROOT,
        env=env,
        text=True,
        capture_output=True,
        timeout=30,
    )

    assert result.returncode != 0
