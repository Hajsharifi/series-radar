#!/usr/bin/env python3
"""Single-source version bump for Series Radar.

`version.json` is the source of truth. This script updates every place a
release version is read from, so the tag, the web bundle, the Android
manifest, the API spec and the changelog can never disagree again.

Usage: python3 scripts/version-bump.py [major|minor|patch]
"""
import json
import re
import sys
from pathlib import Path

VERSION_FILE = Path("version.json")
PACKAGE = Path("web/package.json")
LOCK = Path("web/package-lock.json")
GRADLE = Path("android-native/app/build.gradle.kts")
OPENAPI = Path("docs/openapi.yaml")
CHANGELOG = Path("CHANGELOG.md")


def load() -> dict:
    data = json.loads(VERSION_FILE.read_text())
    version = data["version"]
    code = int(data["versionCode"])
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError(f"version.json has an invalid version: {version}")
    return {"version": version, "versionCode": code}


def bump(version: str, kind: str) -> str:
    major, minor, patch = map(int, version.split("."))
    if kind == "major":
        major, minor, patch = major + 1, 0, 0
    elif kind == "minor":
        minor, patch = minor + 1, 0
    elif kind == "patch":
        patch += 1
    else:
        raise ValueError(f"invalid bump type: {kind}")
    return f"{major}.{minor}.{patch}"


def write_package(version: str) -> None:
    data = json.loads(PACKAGE.read_text())
    data["version"] = version
    PACKAGE.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def write_lock(version: str) -> None:
    data = json.loads(LOCK.read_text())
    data["version"] = version
    packages = data.get("packages")
    if isinstance(packages, dict):
        root = packages.get("")
        if isinstance(root, dict):
            root["version"] = version
    LOCK.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n")


def write_gradle(version: str, code: int) -> None:
    text = GRADLE.read_text()
    text = re.sub(r"versionCode\s*=\s*\d+", f"versionCode = {code}", text)
    text = re.sub(r'versionName\s*=\s*"[^"]*"', f'versionName = "{version}"', text)
    GRADLE.write_text(text)


def write_openapi(version: str) -> None:
    text = OPENAPI.read_text()
    text = re.sub(r"^(\s*version:\s*)\S+", rf"\g<1>{version}", text, count=1, flags=re.M)
    OPENAPI.write_text(text)


def write_changelog(version: str, previous: str) -> None:
    text = CHANGELOG.read_text()
    if f"## [v{version}]" in text:
        return
    entry = (
        f"## [v{version}] - unreleased\n\n"
        f"- نسخهٔ محصول: رادار من، پیشنهاد محلی، آفلاین واقعی، اشتراک‌گذاری نما و سخت‌سازی انتشار.\n"
        f"- نسخهٔ قبلی: v{previous}\n\n"
    )
    lines = text.splitlines(keepends=True)
    insert_at = 1
    for index, line in enumerate(lines):
        if line.startswith("## "):
            insert_at = index
            break
    lines.insert(insert_at, entry)
    CHANGELOG.write_text("".join(lines))


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: python3 scripts/version-bump.py [major|minor|patch]", file=sys.stderr)
        return 2
    kind = sys.argv[1].lower()
    state = load()
    new_version = bump(state["version"], kind)
    new_code = state["versionCode"] + 1

    VERSION_FILE.write_text(json.dumps({"version": new_version, "versionCode": new_code}, indent=2) + "\n")
    write_package(new_version)
    write_lock(new_version)
    write_gradle(new_version, new_code)
    write_openapi(new_version)
    write_changelog(new_version, state["version"])

    print(f"{state['version']} (code {state['versionCode']}) -> {new_version} (code {new_code})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
