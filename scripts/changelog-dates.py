#!/usr/bin/env python3
"""Fill real release dates in CHANGELOG.md from git tags.

Every ``## [vX.Y.Z] - unreleased`` heading whose tag exists gets the
tag commit's date; versions without a tag (not yet published as a signed
release) honestly stay ``unreleased``. Idempotent: dated headings and
the ``## [Unreleased]`` section are never touched.

Usage: python3 scripts/changelog-dates.py [--check]
"""
import re
import subprocess
import sys
from pathlib import Path

CHANGELOG = Path(__file__).resolve().parent.parent / "CHANGELOG.md"
HEADING = re.compile(r"^## \[(v\d+\.\d+\.\d+)\] - unreleased\s*$", re.M)


def tag_dates() -> dict:
    out = subprocess.run(
        ["git", "tag", "--list", "v*",
         "--format=%(refname:short) %(creatordate:short)"],
        capture_output=True, text=True, cwd=CHANGELOG.parent, check=True,
    ).stdout
    dates = {}
    for line in out.splitlines():
        parts = line.split()
        if len(parts) == 2:
            dates[parts[0]] = parts[1]
    return dates


def main() -> int:
    check = "--check" in sys.argv
    dates = tag_dates()
    text = CHANGELOG.read_text()
    changed = []

    def replace(match):
        version = match.group(1)
        date = dates.get(version)
        if not date:
            return match.group(0)
        changed.append((version, date))
        return f"## [{version}] - {date}"

    new_text = HEADING.sub(replace, text)
    for version, date in changed:
        print(f"{version} -> {date}")
    if not changed:
        print("CHANGELOG dates already match tags.")
        return 0
    if check:
        print("CHANGELOG has unreleased headings with existing tags.")
        return 1
    CHANGELOG.write_text(new_text)
    print(f"Updated {len(changed)} heading(s).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
