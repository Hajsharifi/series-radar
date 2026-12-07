import { readFileSync, readdirSync, statSync } from "node:fs";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ALL_STORAGE_KEYS,
  STORAGE_KEY_GROUPS,
  STORAGE_KEYS,
  isCacheKey,
  isPersonalKey,
  isStorageKey,
} from "../storage-keys";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = `${dir}/${entry}`;
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/** Every `sr:…` string literal in the sources, including its quotes. */
function storageKeyLiterals(files: string[]): Array<{ file: string; literal: string }> {
  const found: Array<{ file: string; literal: string }> = [];
  const pattern = /["'](sr:[A-Za-z0-9._:-]+)["']/g;
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) {
      found.push({ file, literal: match[1] });
    }
  }
  return found;
}

/**
 * Every `sr:…` literal written by app code: not the canonical module (it
 * declares them) and not a test (tests pin the on-disk format on purpose).
 */
function appLiterals(files: string[]): Array<{ file: string; literal: string }> {
  return storageKeyLiterals(files).filter(
    (item) => !item.file.endsWith("lib/storage-keys.ts") && !item.file.includes("__tests__"),
  );
}

describe("canonical storage keys", () => {
  const files = sourceFiles(SRC);
  const literals = storageKeyLiterals(files);

  it("finds the storage keys the app actually writes", () => {
    expect(literals.length).toBeGreaterThan(10);
  });

  it("declares every storage key used in src", () => {
    const strays = literals
      .filter((item) => !ALL_STORAGE_KEYS.includes(item.literal))
      .map((item) => `src/${relative(SRC, item.file)}: "${item.literal}" is not a canonical key`);
    expect(strays).toEqual([]);
  });

  it("routes every key through the canonical module (no inline literals)", () => {
    // App code imports the constant; a stray literal is how SettingsPage ended
    // up clearing sr:schedule:v1 while the app writes sr:schedule:v3.
    const consumers = appLiterals(files).map((item) => `src/${relative(SRC, item.file)}: "${item.literal}"`);
    expect(consumers).toEqual([]);
  });

  it("classifies every key exactly once", () => {
    const groups = Object.values(STORAGE_KEY_GROUPS).flat();
    expect(new Set(groups).size).toBe(groups.length);
    expect([...groups].sort()).toEqual([...ALL_STORAGE_KEYS].sort());
  });

  it("separates personal keys from re-fetchable cache keys", () => {
    expect(isStorageKey(STORAGE_KEYS.favorites)).toBe(true);
    // Built piecewise so this file never trips its own drift check.
    expect(isStorageKey(["sr:", "not-a-key"].join(""))).toBe(false);
    // The two stores that hold watched progress and reminders are personal.
    expect(isPersonalKey(STORAGE_KEYS.episodeTracking)).toBe(true);
    expect(isPersonalKey(STORAGE_KEYS.movieRemovals)).toBe(true);
    expect(isPersonalKey(STORAGE_KEYS.searchHistory)).toBe(true);
    // Cached API responses are not.
    expect(isPersonalKey(STORAGE_KEYS.schedule)).toBe(false);
    expect(isPersonalKey(STORAGE_KEYS.networkPrefix)).toBe(false);
    // A derived per-URL cache entry is still a cache key.
    expect(isCacheKey(STORAGE_KEYS.networkPrefix + "https://example.com/api")).toBe(true);
    expect(isCacheKey(STORAGE_KEYS.moviesPrefix + "quality")).toBe(true);
    expect(isCacheKey(STORAGE_KEYS.favorites)).toBe(false);
  });

  it("separates personal keys from re-fetchable cache keys", () => {
    expect(isStorageKey(STORAGE_KEYS.favorites)).toBe(true);
    // Built piecewise so this file never trips its own drift check.
    expect(isStorageKey(["sr:", "not-a-key"].join(""))).toBe(false);
    // The two stores that hold watched progress and reminders are personal.
    expect(isPersonalKey(STORAGE_KEYS.episodeTracking)).toBe(true);
    expect(isPersonalKey(STORAGE_KEYS.movieRemovals)).toBe(true);
    expect(isPersonalKey(STORAGE_KEYS.searchHistory)).toBe(true);
    // Cached API responses are not.
    expect(isPersonalKey(STORAGE_KEYS.schedule)).toBe(false);
    expect(isPersonalKey(STORAGE_KEYS.networkPrefix)).toBe(false);
    // A derived per-URL cache entry is still a cache key.
    expect(isCacheKey(STORAGE_KEYS.networkPrefix + "https://example.com/api")).toBe(true);
    expect(isCacheKey(STORAGE_KEYS.moviesPrefix + "quality")).toBe(true);
    expect(isCacheKey(STORAGE_KEYS.favorites)).toBe(false);
  });

  it("keeps legacy keys addressable so migrations never silently wipe data", () => {
    expect(STORAGE_KEYS.favorites).toBe("sr:favorites:v2");
    expect(STORAGE_KEYS.favoritesLegacy).toBe("sr:favorites:v1");
    expect(STORAGE_KEYS.episodeTracking).toBe("sr:episode-tracking:v2");
    expect(STORAGE_KEYS.episodeTrackingLegacy).toBe("sr:episode-tracking:v1");
    expect(STORAGE_KEYS.moviesPrefix).toBe("sr:movies:v2:");
    expect(STORAGE_KEYS.moviesLegacyPrefix).toBe("sr:movies:v1:");
  });
});