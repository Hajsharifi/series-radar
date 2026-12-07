import { describe, expect, it } from "vitest";
import { seedSnapshot } from "../tvmaze";

describe("bundled schedule seed", () => {
  it("is not empty, so a first-ever offline launch shows a real slate", () => {
    const snapshot = seedSnapshot();
    expect(snapshot.source).toBe("seed");
    expect(snapshot.items.length).toBeGreaterThanOrEqual(5);
  });

  it("has a valid future-ish air date and no duplicate ids", () => {
    const { items } = seedSnapshot();
    const ids = new Set(items.map((show) => show.id));
    expect(ids.size).toBe(items.length);
    for (const show of items) {
      expect(show.airstamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(Number.isNaN(new Date(show.airstamp as string).getTime())).toBe(false);
      expect(show.source).toBe("tmdb");
    }
  });
});
