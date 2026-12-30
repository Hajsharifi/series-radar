import { describe, expect, it } from "vitest";
import {
  episodeRange,
  pickQueueFile,
  sortDownloadsForQueue,
  storageSummary,
  watchedDownloads,
} from "../download-queue";
import type { OfflineDownload } from "../offline-downloads";
import type { PlayHistory } from "../play-history";

function item(partial: Partial<OfflineDownload>): OfflineDownload {
  return {
    id: "x", url: "https://example.com/a.mkv", title: "T", filename: "a.mkv",
    status: "completed", bytesDownloaded: 100, totalBytes: 100, progress: 100,
    error: "", type: "tv", tmdbId: 1, season: 1, episode: 1, quality: "720p",
    kind: "dub", posterUrl: "", hasSubtitle: false, subtitleError: "",
    localUri: "", createdAt: 0, queuePosition: 0, ...partial,
  };
}

describe("episodeRange", () => {
  const seasons = [
    { season: 1, episodes: 3 },
    { season: 2, episodes: 2 },
  ];
  it("crosses into the next season", () => {
    expect(episodeRange(seasons, 1, 2, 4)).toEqual([
      { season: 1, episode: 2 },
      { season: 1, episode: 3 },
      { season: 2, episode: 1 },
      { season: 2, episode: 2 },
    ]);
  });
  it("stops at the last known episode and caps the count", () => {
    expect(episodeRange(seasons, 2, 2, 10)).toEqual([
      { season: 2, episode: 2 },
    ]);
    expect(episodeRange([], 1, 5, 3)).toEqual([{ season: 1, episode: 5 }]);
  });
});

describe("pickQueueFile", () => {
  it("prefers dub, then 1080p over 2160p", () => {
    const file = pickQueueFile([
      { url: "u1", quality: "2160p", kind: "softsub", label: "", filename: "a" },
      { url: "u2", quality: "720p", kind: "dub", label: "", filename: "b" },
      { url: "u3", quality: "1080p", kind: "dub", label: "", filename: "c" },
    ]);
    expect(file?.url).toBe("u3");
    expect(pickQueueFile([])).toBeNull();
  });
});

describe("queue display order + storage", () => {
  it("orders active, queued by position, then completed newest first", () => {
    const items = [
      item({ id: "done-old", status: "completed", createdAt: 1 }),
      item({ id: "q2", status: "queued", queuePosition: 3, createdAt: 9 }),
      item({ id: "active", status: "downloading", queuePosition: 1 }),
      item({ id: "q1", status: "queued", queuePosition: 2, createdAt: 2 }),
      item({ id: "done-new", status: "completed", createdAt: 5 }),
    ];
    expect(sortDownloadsForQueue(items).map((i) => i.id)).toEqual([
      "active", "q1", "q2", "done-new", "done-old",
    ]);
  });

  it("summarises completed vs partial bytes", () => {
    const summary = storageSummary([
      item({ status: "completed", bytesDownloaded: 300 }),
      item({ status: "queued", bytesDownloaded: 50 }),
      item({ status: "missing", bytesDownloaded: 999 }),
    ]);
    expect(summary.completedBytes).toBe(300);
    expect(summary.partialBytes).toBe(50);
    expect(summary.activeCount).toBe(1);
  });
});

describe("watchedDownloads suggestion", () => {
  const history: PlayHistory = {
    version: 1,
    episodes: {
      "tmdb:1": {
        showId: 1, title: "T", season: 1, episode: 3,
        playedAt: "2026-12-30T00:00:00Z", via: "internal",
      },
    },
    movies: {
      "movie:9": { movieId: 9, title: "M", playedAt: "2026-12-30T00:00:00Z", via: "download" },
    },
    dismissed: {},
  };
  it("suggests played episodes/movies only, never unwatched or partial", () => {
    const items = [
      item({ id: "e2", episode: 2 }),
      item({ id: "e5", episode: 5 }),
      item({ id: "partial", episode: 1, status: "paused" }),
      item({ id: "movie", type: "movie", tmdbId: 9 }),
      item({ id: "other", tmdbId: 77, episode: 1 }),
    ];
    expect(watchedDownloads(items, history).map((i) => i.id)).toEqual([
      "e2", "movie",
    ]);
  });
});
