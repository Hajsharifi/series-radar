import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type { DownloadPayload, DownloadStatus, DownloadsResponse } from "../downloads";

class MemoryStorage {
  private data = new Map<string, string>();
  getItem(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
  clear() {
    this.data.clear();
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
  });
  vi.resetModules();
});

describe("download payload status contract", () => {
  it("supports found, none, pending, and error outcomes", () => {
    expectTypeOf<DownloadStatus>().toEqualTypeOf<"found" | "none" | "pending" | "error">();
  });

  it("does not cache pending or error download responses", async () => {
    const dl = await import("../downloads");
    const response = (status: DownloadStatus): DownloadsResponse => ({
      items: [{ key: `movie:${status}`, status, checkedAt: "2026-11-19T00:00:00Z" }],
    });

    expect(dl.isCacheableDownloadsResponse(response("found"))).toBe(true);
    expect(dl.isCacheableDownloadsResponse(response("none"))).toBe(true);
    expect(dl.isCacheableDownloadsResponse(response("pending"))).toBe(false);
    expect(dl.isCacheableDownloadsResponse(response("error"))).toBe(false);
  });

  it("does not persist pending or error responses in the offline snapshot", async () => {
    const dl = await import("../downloads");
    const offline = await import("../offline");
    const url = "https://api.test/api/downloads/match?keys=movie:1";
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        items: [{ key: "movie:1", status: "pending", checkedAt: "2026-11-19T00:00:00Z" }],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    try {
      await offline.cachedFetchJson(url, 1000, dl.isCacheableDownloadsResponse);
      expect(localStorage.getItem("sr:net:v1:" + url)).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not persist pending responses through the offline cache wrapper", async () => {
    const dl = await import("../downloads");
    const offline = await import("../offline");
    const url = "https://api.test/downloads?keys=movie:1";
    const pending = { items: [{ key: "movie:1", status: "pending", checkedAt: "2026-11-19T00:00:00Z" }] };
    const found = { items: [{ key: "movie:1", status: "found", checkedAt: "2026-11-19T00:00:00Z" }] };
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => pending });

    vi.stubGlobal("fetch", fetchMock);
    try {
      await offline.cachedFetchJson(url, 1000, dl.isCacheableDownloadsResponse);
      expect(localStorage.getItem("sr:net:v1:" + url)).toBeNull();

      fetchMock.mockResolvedValue({ ok: true, json: async () => found });
      await offline.cachedFetchJson(url, 1000, dl.isCacheableDownloadsResponse);
      expect(localStorage.getItem("sr:net:v1:" + url)).not.toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("only exposes links and seen markers for found payloads", async () => {
    const dl = await import("../downloads");
    const link = { id: "a", url: "https://x/a.mkv", label: "دانلود", filename: "a.mkv" };
    const payload = (status: DownloadStatus): DownloadPayload => ({
      key: `movie:${status}`,
      status,
      checkedAt: "2026-11-19T00:00:00Z",
      groups: [{
        id: "g",
        label: "دوبله",
        kind: "dubbled",
        items: [{ id: "i", quality: "1080p", links: [link] }],
      }],
    });

    for (const status of ["found", "none", "pending", "error"] as const) {
      const item = payload(status);
      const expectedLinks = status === "found" ? [link] : [];
      expect(dl.payloadLinks(item)).toEqual(expectedLinks);
      expect(dl.payloadLinkCount(item)).toBe(expectedLinks.length);
      expect(dl.unseenLinkIds(item.key, item)).toEqual(expectedLinks.map((entry) => entry.id));

      dl.markDownloadsSeen(item.key, item);
      if (status !== "found") {
        expect(dl.unseenLinkIds(item.key, payload("found"))).toEqual(["a"]);
      }
    }
  });
});

describe("download link helpers", () => {
  it("builds and parses stable keys", async () => {
    const dl = await import("../downloads");
    expect(dl.movieDownloadKey(603692)).toBe("movie:603692");
    expect(dl.seriesDownloadKey(95396, "tmdb")).toBe("series:tmdb:95396");
    expect(dl.seriesDownloadKey(82)).toBe("series:tmdb:82");
    expect(dl.parseDownloadKey("series:tvmaze:82")).toEqual({
      kind: "series",
      source: "tvmaze",
      id: 82,
    });
    expect(dl.parseDownloadKey("movie:x")).toBeNull();
    expect(dl.parseDownloadKey("series:imdb:82")).toBeNull();
  });

  it("collects movie and series links from either payload shape", async () => {
    const dl = await import("../downloads");
    const link = (id: string) => ({ id, url: `https://x/${id}.mkv`, label: "دانلود", filename: `${id}.mkv` });
    const movie = {
      key: "movie:1",
      status: "found" as const,
      checkedAt: "2026-11-19T00:00:00Z",
      groups: [{ id: "g", label: "دوبله", kind: "dubbled" as const, items: [
        { id: "i", quality: "1080p", links: [link("a"), link("b")] },
      ] }],
    };
    const series = {
      key: "series:tmdb:2",
      status: "found" as const,
      checkedAt: "2026-11-19T00:00:00Z",
      seasons: [{ number: 1, label: "فصل 1", groups: [{
        id: "g", label: "زیرنویس", kind: "hardsub" as const,
        episodes: [{ season: 1, number: 1, label: "قسمت 01", quality: "1080p", links: [link("c")] }],
      }] }],
    };
    expect(dl.payloadLinks(movie).map((item) => item.id)).toEqual(["a", "b"]);
    expect(dl.payloadLinkCount(series)).toBe(1);
    expect(dl.payloadLinks(undefined)).toEqual([]);
  });

  it("marks links seen so the same link is not reported twice", async () => {
    const dl = await import("../downloads");
    const link = (id: string) => ({ id, url: `https://x/${id}.mkv`, label: "دانلود", filename: `${id}.mkv` });
    const payload = {
      key: "movie:1",
      status: "found" as const,
      checkedAt: "2026-11-19T00:00:00Z",
      groups: [{ id: "g", label: "دوبله", kind: "dubbled" as const, items: [
        { id: "i", quality: "1080p", links: [link("a"), link("b")] },
      ] }],
    };
    expect(dl.unseenLinkIds("movie:1", payload)).toEqual(["a", "b"]);
    dl.markDownloadsSeen("movie:1", payload);
    expect(dl.unseenLinkIds("movie:1", payload)).toEqual([]);
    const extended = {
      ...payload,
      groups: [{ ...payload.groups[0], items: [
        { ...payload.groups[0].items[0], links: [link("a"), link("b"), link("c")] },
      ] }],
    };
    expect(dl.unseenLinkIds("movie:1", extended)).toEqual(["c"]);
  });

  it("maps keys back to in-app detail routes", async () => {
    const dl = await import("../downloads");
    expect(dl.detailRouteFor("movie:603692")).toBe("/movie/603692");
    expect(dl.detailRouteFor("series:tmdb:95396")).toBe("/tv/95396");
    expect(dl.detailRouteFor("series:tvmaze:82")).toBe("/tv/82");
    expect(dl.detailRouteFor("bad")).toBeNull();
  });
});
