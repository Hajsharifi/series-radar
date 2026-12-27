import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SEARCH_FILTERS,
  discoverParams,
  filtersFromParams,
  filtersToParams,
  genresForType,
  hasActiveFilters,
  loadPersistedFilters,
  persistFilters,
  toggleGenre,
  type SearchFilters,
} from "../search-filters";

const FULL: SearchFilters = {
  type: "movie",
  genres: [28, 18],
  yearFrom: "2015",
  yearTo: "2024",
  rating: "7",
  dubOnly: true,
  subOnly: false,
  sort: "rating",
};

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
});

describe("search filter state", () => {
  it("toggles genres multi-select with a cap", () => {
    expect(toggleGenre([], 28)).toEqual([28]);
    expect(toggleGenre([28, 18], 35)).toEqual([28, 18, 35]);
    expect(toggleGenre([28, 18], 28)).toEqual([18]);
    expect(toggleGenre([1, 2, 3, 4, 5], 6)).toHaveLength(5);
  });

  it("offers taxonomy-appropriate genres per type", () => {
    expect(genresForType("movie").map((g) => g.id)).toContain(28);
    expect(genresForType("tv").map((g) => g.id)).toContain(10759);
    expect(genresForType("tv").map((g) => g.id)).not.toContain(10749);
    expect(genresForType("all").every((g) => g.name.length > 0)).toBe(true);
  });

  it("detects active filters", () => {
    expect(hasActiveFilters(DEFAULT_SEARCH_FILTERS)).toBe(false);
    expect(hasActiveFilters(FULL)).toBe(true);
    expect(hasActiveFilters({ ...DEFAULT_SEARCH_FILTERS, dubOnly: true })).toBe(true);
  });

  it("persists and reloads the last filters", () => {
    persistFilters(FULL);
    expect(loadPersistedFilters()).toEqual(FULL);
  });

  it("sanitizes a corrupted persisted copy", () => {
    localStorage.setItem(
      "sr:search-filters:v1",
      JSON.stringify({ type: "bogus", genres: [28, -1, "x"], rating: "42", sort: "no" }),
    );
    const loaded = loadPersistedFilters();
    expect(loaded.type).toBe("all");
    expect(loaded.genres).toEqual([28]);
    expect(loaded.rating).toBe("");
    expect(loaded.sort).toBe("popularity");
  });

  it("round-trips through URL params", () => {
    const params = filtersToParams(FULL, "dune");
    expect(params.get("q")).toBe("dune");
    expect(filtersFromParams(params)).toEqual(FULL);
    expect(filtersFromParams(new URLSearchParams("q=dune"))).toBeNull();
  });

  it("reads legacy single genre/year params", () => {
    const parsed = filtersFromParams(new URLSearchParams("genre=28&year=2020&type=tv"));
    expect(parsed?.genres).toEqual([28]);
    expect(parsed?.yearFrom).toBe("2020");
    expect(parsed?.yearTo).toBe("2020");
    expect(parsed?.type).toBe("tv");
  });

  it("builds /api/discover params composing query and filters", () => {
    expect(discoverParams(FULL, "dune")).toEqual({
      type: "movie",
      sort: "rating",
      q: "dune",
      genres: "28,18",
      year_from: "2015",
      year_to: "2024",
      rating: "7",
      dub: "1",
    });
    // A one-character query is not a text search yet.
    expect(discoverParams(DEFAULT_SEARCH_FILTERS, "d")).toEqual({
      type: "all",
      sort: "popularity",
    });
  });
});
