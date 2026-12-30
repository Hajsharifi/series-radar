import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getInternalPlaybackProgress,
  hasInternalPlayer,
  playInternalVideo,
} from "../native";
import {
  episodeMediaKey,
  formatPositionFa,
  loadPlayHistory,
  movieMediaKey,
  recordEpisodePlay,
  recordMoviePlay,
  syncInternalProgress,
} from "../play-history";

class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playInternalVideo", () => {
  it("hands url, subtitle and media key to the internal player", () => {
    const playInternal = vi.fn((_payload: string) => true);
    vi.stubGlobal("window", { AndroidReminders: { playInternal }, open: vi.fn() });

    expect(hasInternalPlayer()).toBe(true);
    const started = playInternalVideo({
      url: "http://host.example/movie.mkv",
      title: "Dune S01E02",
      subtitle: { url: "https://radar.example/fa.srt", name: "فارسی" },
      mediaKey: episodeMediaKey(7, 1, 2),
    });

    expect(started).toBe(true);
    expect(JSON.parse(playInternal.mock.calls[0][0])).toEqual({
      url: "http://host.example/movie.mkv",
      title: "Dune S01E02",
      subtitleUrl: "https://radar.example/fa.srt",
      subtitleName: "فارسی",
      subtitleOptions: [],
      mediaKey: "tv:7:s1e2",
      downloadId: "",
      nextEpisode: null,
      nextEpisodeLabel: "",
    });
  });

  it("plays a downloaded file by id, without a url", () => {
    const playInternal = vi.fn((_payload: string) => true);
    vi.stubGlobal("window", { AndroidReminders: { playInternal }, open: vi.fn() });

    expect(
      playInternalVideo({ title: "فیلم", mediaKey: "movie:9", downloadId: "abc" }),
    ).toBe(true);
    const payload = JSON.parse(playInternal.mock.calls[0][0]);
    expect(payload.downloadId).toBe("abc");
    expect(payload.url).toBe("");
  });

  it("is unavailable on the web and on an older shell (caller falls back)", () => {
    vi.stubGlobal("window", { open: vi.fn() });
    expect(hasInternalPlayer()).toBe(false);
    expect(
      playInternalVideo({ url: "https://h.example/a.mkv", title: "x", mediaKey: "movie:1" }),
    ).toBe(false);

    vi.stubGlobal("window", { AndroidReminders: {}, open: vi.fn() });
    expect(hasInternalPlayer()).toBe(false);
    expect(
      playInternalVideo({ url: "https://h.example/a.mkv", title: "x", mediaKey: "movie:1" }),
    ).toBe(false);
  });

  it("reports shell rejection and bridge errors as false", () => {
    vi.stubGlobal("window", {
      AndroidReminders: { playInternal: () => false },
      open: vi.fn(),
    });
    expect(
      playInternalVideo({ url: "file:///etc/passwd", title: "x", mediaKey: "movie:1" }),
    ).toBe(false);

    vi.stubGlobal("window", {
      AndroidReminders: {
        playInternal: () => {
          throw new Error("boom");
        },
      },
      open: vi.fn(),
    });
    expect(
      playInternalVideo({ url: "https://h.example/a.mkv", title: "x", mediaKey: "movie:1" }),
    ).toBe(false);
  });
});

describe("getInternalPlaybackProgress", () => {
  it("parses and validates native resume points", () => {
    vi.stubGlobal("window", {
      AndroidReminders: {
        internalPlaybackProgress: () =>
          JSON.stringify([
            { mediaKey: "tv:7:s1e2", positionMs: 600000, durationMs: 3600000, updatedAt: 5 },
            { mediaKey: "", positionMs: 10, durationMs: 10, updatedAt: 5 },
            { mediaKey: "movie:9", positionMs: -3, durationMs: 10, updatedAt: 5 },
            "junk",
          ]),
      },
      open: vi.fn(),
    });
    expect(getInternalPlaybackProgress()).toEqual([
      { mediaKey: "tv:7:s1e2", positionMs: 600000, durationMs: 3600000, updatedAt: 5 },
    ]);
  });

  it("returns empty on the web and on malformed output", () => {
    vi.stubGlobal("window", { open: vi.fn() });
    expect(getInternalPlaybackProgress()).toEqual([]);
    vi.stubGlobal("window", {
      AndroidReminders: { internalPlaybackProgress: () => "not json" },
      open: vi.fn(),
    });
    expect(getInternalPlaybackProgress()).toEqual([]);
  });
});

describe("syncInternalProgress", () => {
  it("folds resume points into continue watching and clears finished ones", () => {
    Object.defineProperty(globalThis, "window", {
      value: new EventTarget(),
      configurable: true,
    });
    recordEpisodePlay({
      showId: 7, title: "سریال", season: 1, episode: 2, via: "internal",
    });
    recordMoviePlay({ movieId: 9, title: "فیلم", via: "internal" });

    const changed = syncInternalProgress([
      { mediaKey: episodeMediaKey(7, 1, 2), positionMs: 1_425_000, durationMs: 3_600_000, updatedAt: 10 },
      { mediaKey: movieMediaKey(9), positionMs: 60_000, durationMs: 7_200_000, updatedAt: 10 },
    ]);
    expect(changed).toBe(true);
    let history = loadPlayHistory();
    expect(history.episodes["tmdb:7"].positionMs).toBe(1_425_000);
    expect(history.episodes["tmdb:7"].durationMs).toBe(3_600_000);
    expect(history.movies["movie:9"].positionMs).toBe(60_000);

    // Native store no longer has the episode (finished): position clears,
    // the play signal itself stays for «قسمت بعد».
    syncInternalProgress([
      { mediaKey: movieMediaKey(9), positionMs: 60_000, durationMs: 7_200_000, updatedAt: 10 },
    ]);
    history = loadPlayHistory();
    expect(history.episodes["tmdb:7"].positionMs).toBeUndefined();
    expect(history.episodes["tmdb:7"].episode).toBe(2);
    expect(history.movies["movie:9"].positionMs).toBe(60_000);
  });

  it("formats resume clocks in Persian digits", () => {
    expect(formatPositionFa(1_425_000)).toBe("۲۳:۴۵");
    expect(formatPositionFa(3_723_000)).toBe("۱:۰۲:۰۳");
  });
});
