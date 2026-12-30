#!/usr/bin/env bash
# Publish the built web UI (web/dist) to the remote-UI origin with a
# signed hash manifest (v1.30 hash pinning).
#
#   ./scripts/deploy-web.sh            # uses web/dist, backs up, publishes
#   WEB_DIST=/path ./scripts/deploy-web.sh
#
# The manifest (/var/www/radar/ui-manifest.json) carries the SHA-256 of
# index.html, the UI version from version.json and an ECDSA P-256
# signature over "series-radar-ui-index\n<sha256>\n<version>". The private
# key lives only on the server (UI_SIGNING_KEY, default
# /root/.series-radar-ui-signing/ui-signing-key.pem, mode 600, never in
# git); the matching public key is embedded in the Android shell
# (UiHashPin). Without the key the manifest is published unsigned and
# v1.30+ shells will reject the remote index and fall back to
# cached/bundled — so a missing key is a loud warning, not a silent pass.
#
# Old hashed assets are kept: a phone with a cached older index must
# still find its chunks. Assets land first, then index.html, then the
# manifest, so a client never sees a manifest for a half-copied bundle.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIST="${WEB_DIST:-$ROOT/web/dist}"
DEST="${RADAR_WEB_DEST:-/var/www/radar}"
KEY="${UI_SIGNING_KEY:-/root/.series-radar-ui-signing/ui-signing-key.pem}"

if [[ ! -f "$DIST/index.html" ]]; then
  echo "❌ $DIST/index.html missing — build the web UI first (cd web && npm run build)" >&2
  exit 1
fi

VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$ROOT/version.json")"
INDEX_SHA="$(sha256sum "$DIST/index.html" | awk '{print $1}')"

SIGNATURE=""
if [[ -f "$KEY" ]]; then
  SIGNATURE="$(printf 'series-radar-ui-index\n%s\n%s' "$INDEX_SHA" "$VERSION" \
    | openssl dgst -sha256 -sign "$KEY" | base64 -w0)"
else
  echo "⚠️  UI signing key not found at $KEY — publishing UNSIGNED manifest." >&2
  echo "⚠️  v1.30+ shells will reject this remote index (cached/bundled fallback)." >&2
fi

MANIFEST="$(mktemp)"
trap 'rm -f "$MANIFEST"' EXIT
python3 - "$MANIFEST" "$VERSION" "$INDEX_SHA" "$SIGNATURE" <<'PY'
import datetime, json, sys
path, version, sha, signature = sys.argv[1:5]
manifest = {
    "version": version,
    "indexSha256": sha,
    "generatedAt": datetime.datetime.now(datetime.timezone.utc)
        .isoformat(timespec="seconds").replace("+00:00", "Z"),
}
if signature:
    manifest["signature"] = signature
    manifest["algorithm"] = "ECDSA-P256-SHA256"
with open(path, "w") as handle:
    json.dump(manifest, handle, indent=2)
    handle.write("\n")
PY
cp "$MANIFEST" "$DIST/ui-manifest.json"
chmod 0644 "$DIST/ui-manifest.json"  # mktemp is 600; nginx must read it

if [[ -d "$DEST" ]]; then
  BACKUP="/root/backups/radar-web-pre-v${VERSION}-$(date +%Y%m%d-%H%M%S)"
  mkdir -p "$(dirname "$BACKUP")"
  cp -a "$DEST" "$BACKUP"
  echo "backup: $BACKUP"
fi

mkdir -p "$DEST/assets"
# Hashed assets first (additive; old chunks stay for cached indexes).
cp -a "$DIST/assets/." "$DEST/assets/"
# Root files, then index, then the manifest that pins it.
for file in "$DIST"/*; do
  name="$(basename "$file")"
  [[ "$name" == "assets" || "$name" == "index.html" || "$name" == "ui-manifest.json" ]] && continue
  cp -a "$file" "$DEST/$name"
done
cp -a "$DIST/index.html" "$DEST/index.html"
cp -a "$DIST/ui-manifest.json" "$DEST/ui-manifest.json"

echo "✅ web UI v$VERSION published to $DEST"
echo "   index sha256: $INDEX_SHA"
if [[ -n "$SIGNATURE" ]]; then
  echo "   manifest: signed (ECDSA P-256)"
else
  echo "   manifest: UNSIGNED"
fi
