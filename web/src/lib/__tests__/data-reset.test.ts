import { beforeEach, describe, expect, it } from "vitest";
import {
  PERSONAL_KEYS,
  STORAGE_KEYS,
  isCacheKey,
} from "../storage-keys";
import {
  cacheKeyTargets,
  clearDataCaches,
  clearPersonalStores,
  personalStoresConfirmText,
} from "../data-reset";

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
  Object.defineProperty(globalThis, "localStorage", { value: new MemoryStorage(), configurable: true });
});

describe("clear data caches", () => {
  it("removes the keys the app actually writes", () => {
    for (const key of cacheKeyTargets()) localStorage.setItem(key, "sentinel");
    // Derived per-URL and per-tab entries.
    localStorage.setItem(STORAGE_KEYS.networkPrefix + "https://x/api", "sentinel");
    localStorage.setItem(STORAGE_KEYS.moviesPrefix + "quality", "sentinel");
    expect(localStorage.length).toBe(cacheKeyTargets().length + 2);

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
    for (const key of PERSONAL_KEYS) localStorage.setItem(key, "sentinel");
    // Watched progress, removal history, search history and downloads seen are
    // personal data too — they used to survive the button.
    expect(localStorage.length).toBe(PERSONAL_KEYS.length);

    clearPersonalStores(localStorage as unknown as Storage);

    for (const key of PERSONAL_KEYS) {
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
    for (const key of PERSONAL_KEYS) {
      expect(text).toContain(labelFor(key));
    }
    // A label with no key behind it would promise something it does not do.
    expect(text.split("\n").length - 2).toBe(PERSONAL_KEYS.length);
  });
});

function labelFor(key: string): string {
  const labels = personalStoresConfirmText().split("\n").slice(2);
  return labels[PERSONAL_KEYS.indexOf(key)] ?? "";
}

describe("storage key classification", () => {
  it("treats a derived per-URL cache entry as cache", () => {
    expect(isCacheKey(STORAGE_KEYS.networkPrefix + "https://x")).toBe(true);
    expect(isCacheKey(STORAGE_KEYS.favorites)).toBe(false);
  });
});