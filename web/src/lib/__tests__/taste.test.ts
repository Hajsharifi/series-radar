import { beforeEach, describe, expect, it } from "vitest";
import {
  buildTasteSignals,
  clearTasteReset,
  dismissRecommendation,
  filterRecommendations,
  loadTasteStore,
  normalizeTasteStore,
  recommendationsUrl,
  resetTasteProfile,
  type RecommendationItem,
} from "../taste";
import { getSettings, setPersonalizationEnabled } from "../settings";

class MemoryStorage {
  data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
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
  Object.defineProperty(globalThis, "window", {
    value: new EventTarget(),
    configurable: true,
  });
});

describe("taste signal weights", () => {
  it("combines stars, plays and watched episodes, capped per title", () => {
    const signals = buildTasteSignals({
      starredShowIds: [1396],
      starredMovieIds: [603],
      watchedEpisodesByShow: { 1396: 62, 66732: 3 },
      playedShowIds: [1396],
      playedMovieIds: [],
      trackedMovieIds: [999],
    });
    const byKey = new Map(signals.seeds.map((s) => [`${s.type}:${s.id}`, s.weight]));
    // Star 3 + play 2.5 + watched 3, capped at 6.
    expect(byKey.get("tv:1396")).toBe(6);
    expect(byKey.get("movie:603")).toBe(3);
    // Three watched episodes is a weak signal.
    expect(byKey.get("tv:66732")).toBeCloseTo(1.15);
    expect(signals.seeds[0].id).toBe(1396);
    expect(signals.coldStart).toBe(false);
    expect(signals.counts).toMatchObject({
      starredShows: 1,
      starredMovies: 1,
      watchedShows: 2,
      watchedEpisodes: 65,
      playedTitles: 1,
    });
    // Everything known is excluded from recommendations, watchlist too.
    expect(signals.exclude).toEqual(
      expect.arrayContaining(["tv:1396", "movie:603", "tv:66732", "movie:999"]),
    );
  });

  it("cold start with fewer than two seeds, dismissals excluded", () => {
    const empty = buildTasteSignals({
      starredShowIds: [],
      starredMovieIds: [],
      watchedEpisodesByShow: {},
      playedShowIds: [],
      playedMovieIds: [],
      dismissed: ["tv:42"],
    });
    expect(empty.coldStart).toBe(true);
    expect(empty.seeds).toEqual([]);
    expect(empty.exclude).toEqual(["tv:42"]);

    const one = buildTasteSignals({
      starredShowIds: [1396],
      starredMovieIds: [],
      watchedEpisodesByShow: {},
      playedShowIds: [],
      playedMovieIds: [],
    });
    expect(one.coldStart).toBe(true);
  });

  it("muted seeds (profile reset) stop seeding but stay excluded", () => {
    const signals = buildTasteSignals({
      starredShowIds: [1396, 66732],
      starredMovieIds: [],
      watchedEpisodesByShow: {},
      playedShowIds: [],
      playedMovieIds: [],
      mutedSeeds: ["tv:1396", "tv:66732"],
    });
    expect(signals.seeds).toEqual([]);
    expect(signals.coldStart).toBe(true);
    expect(signals.exclude).toEqual(expect.arrayContaining(["tv:1396", "tv:66732"]));
  });
});

describe("taste store", () => {
  it("persists dismissals and reset, and re-enables", () => {
    dismissRecommendation("tv", 42);
    dismissRecommendation("tv", 42);
    expect(loadTasteStore().dismissed).toEqual(["tv:42"]);

    resetTasteProfile(["tv:1396", "movie:603"]);
    const reset = loadTasteStore();
    expect(reset.dismissed).toEqual([]);
    expect(reset.mutedSeeds).toEqual(["tv:1396", "movie:603"]);
    expect(reset.resetAt).toBeTruthy();

    clearTasteReset();
    expect(loadTasteStore().mutedSeeds).toEqual([]);
  });

  it("normalizes corrupt payloads instead of throwing", () => {
    expect(normalizeTasteStore(null).dismissed).toEqual([]);
    expect(
      normalizeTasteStore({ dismissed: ["tv:1", "bogus", "tv:1", 7], mutedSeeds: "x" })
        .dismissed,
    ).toEqual(["tv:1"]);
  });
});

describe("recommendations request + client filter", () => {
  it("builds a bounded seed/exclude URL", () => {
    const signals = buildTasteSignals({
      starredShowIds: [1396, 66732],
      starredMovieIds: [],
      watchedEpisodesByShow: {},
      playedShowIds: [],
      playedMovieIds: [],
      dismissed: ["movie:7"],
    });
    const url = recommendationsUrl(signals, 99);
    expect(url).toContain("/api/recommendations?");
    expect(url).toContain(encodeURIComponent("tv:1396:3"));
    expect(url).toContain(encodeURIComponent("movie:7"));
    expect(url).toContain("page=5"); // clamped
  });

  it("never renders excluded, dismissed or duplicate titles", () => {
    const item = (id: number): RecommendationItem => ({
      mediaType: "tv",
      id,
      title: `T${id}`,
      reasonFa: "دلیل",
    });
    const kept = filterRecommendations([item(1), item(2), item(2), item(3)], [
      "tv:2",
    ]);
    expect(kept.map((entry) => entry.id)).toEqual([1, 3]);
  });
});

describe("personalization opt-out", () => {
  it("defaults on and persists off", () => {
    expect(getSettings().personalizationEnabled).toBe(true);
    setPersonalizationEnabled(false);
    expect(getSettings().personalizationEnabled).toBe(false);
    setPersonalizationEnabled(true);
    expect(getSettings().personalizationEnabled).toBe(true);
  });
});
