import { describe, expect, it } from "vitest";
import {
  compareVersions,
  isUpdateAvailable,
  parseUpdateManifest,
} from "../update";
import { parseSourcesHealth, sourceStatusLabelFa } from "../sources-health";
import {
  episodeLabelFa,
  nextEpisodeRef,
  pickNextEpisodeFile,
} from "../next-episode";
import type { DirectSource } from "../sources";

const MANIFEST = {
  version: "1.27.0",
  versionCode: 91,
  url: "https://radar.hajsharifi.online:8443/apk/series-radar-1.27.0.apk",
  sha256: "979db87dc8c7fa4517c35a8c4987467a86d2cb563cd5cfc9961df7955a089438",
  signerSha256:
    "835b0667cd4cfff13b40c94df41247b6ad5416d56e0226d3d99644b38618f352",
  sizeBytes: 6071076,
  notesFa: "یادداشت",
};

describe("update manifest", () => {
  it("parses the published manifest shape", () => {
    const parsed = parseUpdateManifest(MANIFEST);
    expect(parsed?.version).toBe("1.27.0");
    expect(parsed?.versionCode).toBe(91);
  });

  it("rejects foreign hosts, bad hashes and bad versions", () => {
    expect(parseUpdateManifest({ ...MANIFEST, url: "https://evil.example/x.apk" })).toBeNull();
    expect(parseUpdateManifest({ ...MANIFEST, sha256: "xyz" })).toBeNull();
    expect(parseUpdateManifest({ ...MANIFEST, signerSha256: "" })).toBeNull();
    expect(parseUpdateManifest({ ...MANIFEST, version: "latest" })).toBeNull();
    expect(parseUpdateManifest(null)).toBeNull();
  });

  it("offers an update only for a newer versionCode", () => {
    const parsed = parseUpdateManifest(MANIFEST)!;
    expect(isUpdateAvailable(parsed, 90, "1.29.0")).toBe(true);
    expect(isUpdateAvailable(parsed, 91, "1.29.0")).toBe(false);
    // Remote UI newer than the published APK must not promise an update.
    expect(isUpdateAvailable(parsed, 93, "1.29.0")).toBe(false);
    expect(isUpdateAvailable(parsed, null, "1.26.0")).toBe(true);
    expect(isUpdateAvailable(parsed, null, "1.29.0")).toBe(false);
  });

  it("compares versions numerically", () => {
    expect(compareVersions("1.29.0", "1.27.0")).toBeGreaterThan(0);
    expect(compareVersions("1.9.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("1.27.0", "1.27.0")).toBe(0);
  });
});

describe("sources health", () => {
  it("parses items and normalizes unknown statuses", () => {
    const parsed = parseSourcesHealth({
      checkedAt: "2026-12-30T00:00:00Z",
      items: [
        { id: "ccloud", label: "CCloud", status: "ok", domain: "a.example", checkedAt: null, detail: "" },
        { id: "x", label: "X", status: "weird", domain: "", checkedAt: null, detail: "" },
        { label: "no id" },
      ],
    });
    expect(parsed?.items).toHaveLength(2);
    expect(parsed?.items[1].status).toBe("unknown");
    expect(sourceStatusLabelFa("down")).toBe("قطع");
    expect(parseSourcesHealth({ items: [] })).toBeNull();
  });
});

describe("next episode", () => {
  const seasons = [
    { season: 1, episodes: 8 },
    { season: 2, episodes: 10 },
  ];

  it("advances within and across seasons, then stops", () => {
    expect(nextEpisodeRef(seasons, 1, 3)).toEqual({ season: 1, episode: 4 });
    expect(nextEpisodeRef(seasons, 1, 8)).toEqual({ season: 2, episode: 1 });
    expect(nextEpisodeRef(seasons, 2, 10)).toBeNull();
    expect(episodeLabelFa(2, 3)).toBe("S02E03");
  });

  it("prefers the same kind, then a subtitle-friendly file", () => {
    const file = (kind: DirectSource["kind"], url: string): DirectSource => ({
      url, kind, quality: "1080p", label: "", filename: url,
    });
    const items = [file("softsub", "a"), file("", "b"), file("dub", "c")];
    expect(pickNextEpisodeFile(items, "dub")?.url).toBe("c");
    expect(pickNextEpisodeFile(items, "")?.url).toBe("b");
    expect(pickNextEpisodeFile([file("softsub", "a")], "dub")?.url).toBe("a");
    expect(pickNextEpisodeFile([], "dub")).toBeNull();
  });
});
