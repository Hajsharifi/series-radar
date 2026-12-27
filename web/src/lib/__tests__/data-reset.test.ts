import { beforeEach, describe, expect, it } from "vitest";
import { CACHE_KEYS, PERSONAL_KEYS, STORAGE_KEYS } from "../storage-keys";
import { subscribeSearchHistory } from "../searchHistory";
import {
  cacheKeyTargets,
  clearDataCaches,
  clearPersonalStores,
  notifyPersonalStoresCleared,
  personalStoresConfirmText,
} from "../data-reset";
import { loadEpisodeTracking, subscribeEpisodeTracking } from "../episode-tracking";

/**
 * Independent fixtures: the keys each destructive action MUST cover, written out
 * by hand. If a key is dropped from a group the test fails instead of passing
 * because the implementation and the fixture agreed on the omission.
 */
const EXPECTED_PERSONAL_KEYS: readonly string[] = [
  "sr:favorites:v2",
  "sr:favorites:v1",
  "sr:favorites:migrated-to-tmdb:v2",
  "sr:favorites:migrated-to-tmdb:v1",
  "sr:movie-favorites:v1",
  "sr:movie-track:v1",
  "sr:episode-tracking:v2",
  "sr:episode-tracking:v1",
  "sr:movie-removals:v1",
  "sr:movie-removals-dismissed:v1",
  "sr:search-history:v1",
  "sr:downloads:seen:v1",
  "sr:featured-dismissed:v1",
  "sr:play-history:v1",
  "sr:taste-profile:v1",
  "sr:shared-lists:v1",
];

const EXPECTED_CACHE_KEYS: readonly string[] = [
  "sr:schedule:v3",
  "sr:schedule:v1",
  "sr:minute:v2",
  "sr:boxoffice:v1",
  "sr:tmdbtv:v5",
  "sr:net:v1:",
  "sr:movies:v2:",
  "sr:movies:v1:",
];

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

let target: FakeWindow;

beforeEach(() => {
  target = new FakeWindow();
  Object.defineProperty(globalThis, "localStorage", { value: new MemoryStorage(), configurable: true });
  Object.defineProperty(globalThis, "window", { value: target, configurable: true });
});

class FakeWindow extends EventTarget {}

describe("cache key coverage", () => {
  it("covers every key the fixture lists", () => {
    expect([...CACHE_KEYS].sort()).toEqual([...EXPECTED_CACHE_KEYS].sort());
    expect([...cacheKeyTargets()].sort()).toEqual([...EXPECTED_CACHE_KEYS].sort());
  });

  it("covers every personal key the fixture lists", () => {
    expect([...PERSONAL_KEYS].sort()).toEqual([...EXPECTED_PERSONAL_KEYS].sort());
  });
});

describe("clear data caches", () => {
  it("removes the keys the app actually writes", () => {
    for (const key of EXPECTED_CACHE_KEYS) localStorage.setItem(key, "sentinel");
    // Derived per-URL and per-tab entries.
    localStorage.setItem(STORAGE_KEYS.networkPrefix + "https://x/api", "sentinel");
    localStorage.setItem(STORAGE_KEYS.moviesPrefix + "quality", "sentinel");
    expect(localStorage.length).toBe(EXPECTED_CACHE_KEYS.length + 2);

    clearDataCaches(localStorage as unknown as Storage);

    expect(localStorage.length).toBe(0);
  });

  it("keeps personal stores and preferences", () => {
    localStorage.setItem(STORAGE_KEYS.favorites, "[]");
    localStorage.setItem(STORAGE_KEYS.settings, "{}");
    localStorage.setItem(STORAGE_KEYS.schedule, "sentinel");

    clearDataCaches(localStorage as unknown as Storage);

    expect(localStorage.getItem(STORAGE_KEYS.favorites)).toBe("[]");
    expect(localStorage.getItem(STORAGE_KEYS.settings)).toBe("{}");
    expect(localStorage.getItem(STORAGE_KEYS.schedule)).toBeNull();
  });
});

describe("clear all stars", () => {
  it("leaves no personal store behind", () => {
    for (const key of EXPECTED_PERSONAL_KEYS) localStorage.setItem(key, "sentinel");
    // Watched progress, removal history, search history and downloads seen are
    // personal data too — they used to survive the button.
    expect(localStorage.length).toBe(EXPECTED_PERSONAL_KEYS.length);

    clearPersonalStores(localStorage as unknown as Storage);

    for (const key of EXPECTED_PERSONAL_KEYS) {
      expect(localStorage.getItem(key), key).toBeNull();
    }
    expect(localStorage.length).toBe(0);
  });

  it("keeps preferences and cached data", () => {
    localStorage.setItem(STORAGE_KEYS.settings, "{}");
    localStorage.setItem(STORAGE_KEYS.amoled, "true");
    localStorage.setItem(STORAGE_KEYS.schedule, "sentinel");

    clearPersonalStores(localStorage as unknown as Storage);

    expect(localStorage.getItem(STORAGE_KEYS.settings)).toBe("{}");
    expect(localStorage.getItem(STORAGE_KEYS.amoled)).toBe("true");
    expect(localStorage.getItem(STORAGE_KEYS.schedule)).toBe("sentinel");
  });

  it("lists exactly what it deletes in the confirm dialog", () => {
    const text = personalStoresConfirmText();
    for (const key of EXPECTED_PERSONAL_KEYS) {
      expect(text).toContain(labelFor(key));
    }
    // A label with no key behind it would promise something it does not do.
    expect(text.split("\n").length - 2).toBe(EXPECTED_PERSONAL_KEYS.length);
  });
});

function labelFor(key: string): string {
  const labels = personalStoresConfirmText().split("\n").slice(2);
  return labels[EXPECTED_PERSONAL_KEYS.indexOf(key)] ?? "";
}

describe("reset resyncs a mounted consumer", () => {
  it("tells the watched-episode store and hands it the cleared state", () => {
    localStorage.setItem(STORAGE_KEYS.episodeTracking, JSON.stringify({ "tmdb:1": [10, 11] }));
    let calls = 0;
    subscribeEpisodeTracking(() => {
      calls += 1;
    });

    clearPersonalStores(localStorage as unknown as Storage);
    notifyPersonalStoresCleared(target);

    expect(calls).toBe(1);
    // The state the hook re-reads is the cleared one, so its next write cannot
    // resurrect the watched list.
    expect(loadEpisodeTracking(localStorage)).toEqual({});
  });

  it("tells the search history store", () => {
    localStorage.setItem(STORAGE_KEYS.searchHistory, JSON.stringify(["بازی"]));
    let calls = 0;
    subscribeSearchHistory(() => {
      calls += 1;
    });

    clearPersonalStores(localStorage as unknown as Storage);
    notifyPersonalStoresCleared(target);

    expect(calls).toBe(1);
    expect(localStorage.getItem(STORAGE_KEYS.searchHistory)).toBeNull();
  });
});

describe("storage key classification", () => {
  it("treats a derived per-URL cache entry as cache", () => {
    expect(STORAGE_KEYS.networkPrefix + "https://x").toMatch(/^sr:/);
    expect(CACHE_KEYS).toContain(STORAGE_KEYS.networkPrefix);
  });
});