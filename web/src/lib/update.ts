import { apiUrl } from "./api";

/**
 * In-app update manifest, served from our own HTTPS origin
 * (/apk/update.json next to the APK itself). The manifest always
 * describes the latest *published signed* release — version, versionCode,
 * sha256 and signer fingerprint — so the Android shell can verify the
 * downloaded file (checksum + signer) before it ever reaches the
 * installer. A remote-UI build newer than the published APK therefore
 * correctly reports «آخرین نسخه» instead of promising an install that
 * cannot happen in place.
 */

export interface UpdateManifest {
  version: string;
  versionCode: number;
  url: string;
  sha256: string;
  signerSha256: string;
  sizeBytes: number;
  notesFa: string;
}

export const UPDATE_MANIFEST_URL = apiUrl("/apk/update.json");

const HEX_64 = /^[0-9a-f]{64}$/;

/** Strict manifest validation; anything malformed is «no update info». */
export function parseUpdateManifest(value: unknown): UpdateManifest | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const version = typeof record.version === "string" ? record.version.trim() : "";
  const versionCode = Number(record.versionCode);
  const url = typeof record.url === "string" ? record.url.trim() : "";
  const sha256 = typeof record.sha256 === "string"
    ? record.sha256.trim().toLowerCase() : "";
  const signerSha256 = typeof record.signerSha256 === "string"
    ? record.signerSha256.trim().toLowerCase() : "";
  if (!/^\d+\.\d+\.\d+$/.test(version)) return null;
  if (!Number.isInteger(versionCode) || versionCode <= 0) return null;
  if (!url.startsWith("https://radar.hajsharifi.online:8443/apk/")
      || !url.endsWith(".apk")) return null;
  if (!HEX_64.test(sha256) || !HEX_64.test(signerSha256)) return null;
  return {
    version,
    versionCode,
    url,
    sha256,
    signerSha256,
    sizeBytes: Math.max(0, Number(record.sizeBytes) || 0),
    notesFa: typeof record.notesFa === "string" ? record.notesFa : "",
  };
}

/**
 * An update is offered only when the manifest versionCode is newer than
 * the installed shell's. When the shell version is unknown (plain web),
 * fall back to comparing against the UI bundle version so the web page
 * still tells the truth.
 */
export function isUpdateAvailable(
  manifest: UpdateManifest,
  installedVersionCode: number | null,
  uiVersion: string,
): boolean {
  if (installedVersionCode !== null && installedVersionCode > 0) {
    return manifest.versionCode > installedVersionCode;
  }
  return compareVersions(manifest.version, uiVersion) > 0;
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((part) => Number(part) || 0);
  const pb = b.split(".").map((part) => Number(part) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  }
  return 0;
}

export async function fetchUpdateManifest(): Promise<UpdateManifest | null> {
  const response = await fetch(UPDATE_MANIFEST_URL, { cache: "no-store" });
  if (!response.ok) return null;
  return parseUpdateManifest(await response.json());
}
