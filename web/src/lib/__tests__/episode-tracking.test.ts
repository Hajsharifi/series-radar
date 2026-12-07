import { beforeEach, describe, expect, it } from "vitest";
import { STORAGE_KEYS } from "../storage-keys";
import { clearPersonalStores, notifyPersonalStoresCleared } from "../data-reset";
import {
  EMPTY_EPISODE_TRACKING,
  loadEpisodeTracking,
  resetEpisodeTracking,
  saveEpisodeTracking,
  subscribeEpisodeTracking,
} from "../episode-tracking";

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

class FakeWindow extends EventTarget {}

let store: MemoryStorage;
let window: FakeWindow;

beforeEach(() => {
  store = new MemoryStorage();
  window = new FakeWindow();
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true });
  Object.defineProperty(globalThis, "window", { value: window, configurable: true });
});

describe("watched episodes store", () => {
  it("reads the current key and migrates namespaced and legacy entries", () => {
    store.setItem(STORAGE_KEYS.episodeTracking, JSON.stringify({ "tmdb:1": [10], "tvmaze:2": [20] }));
    expect(loadEpisodeTracking(store)).toEqual({ "tmdb:1": [10], "tmdb:2": [20] });

    const legacy = new MemoryStorage();
    legacy.setItem(STORAGE_KEYS.episodeTrackingLegacy, JSON.stringify({ 7: [30] }));
    expect(loadEpisodeTracking(legacy)).toEqual({ "tmdb:7": [30] });
  });

  it("resets the store and tells every subscriber it changed", () => {
    store.setItem(STORAGE_KEYS.episodeTracking, JSON.stringify({ "tmdb:1": [10] }));
    let calls = 0;
    const unsubscribe = subscribeEpisodeTracking(() => {
      calls += 1;
    });
    resetEpisodeTracking();
    expect(calls).toBe(1);
    expect(store.getItem(STORAGE_KEYS.episodeTracking)).toBeNull();
    expect(loadEpisodeTracking(store)).toEqual(EMPTY_EPISODE_TRACKING);
    unsubscribe();
    resetEpisodeTracking();
    expect(calls).toBe(1);
  });

  it("notifies on the same event the personal-data reset fires", () => {
    // «حذف همهٔ داده‌های شخصی» must reach a mounted consumer of watched episodes.
    let calls = 0;
    subscribeEpisodeTracking(() => {
      calls += 1;
    });
    notifyPersonalStoresCleared(window);
    expect(calls).toBe(1);
  });

  it("cannot resurrect deleted progress after the reset", () => {
    const seeded = { "tmdb:1": [10, 11], "tmdb:2": [20] };
    store.setItem(STORAGE_KEYS.episodeTracking, JSON.stringify(seeded));

    // A component that already mounted still holds `seeded` in memory. The fix
    // is that the hook re-reads from the store on the event, so its next write
    // starts from the cleared state instead of writing the stale map back.
    clearPersonalStores(store);
    notifyPersonalStoresCleared(window);
    expect(loadEpisodeTracking(store)).toEqual(EMPTY_EPISODE_TRACKING);

    const afterClear = loadEpisodeTracking(store);
    saveEpisodeTracking(store, { ...afterClear, "tmdb:1": [10] });
    expect(loadEpisodeTracking(store)).toEqual({ "tmdb:1": [10] });
  });
});