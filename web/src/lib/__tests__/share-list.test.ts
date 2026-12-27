import { beforeEach, describe, expect, it } from "vitest";
import {
  SHARED_LIST_MAX_ITEMS,
  applySharedList,
  buildSharedListLink,
  buildSharedListText,
  buildTitleShare,
  decodeSharedList,
  encodeSharedList,
  extractSharedCode,
  planSharedMerge,
  sharedChecksum,
} from "../share-list";
import { getFavorites, addFavorite } from "../favorites";
import { getMovieFavorites, addMovieFavorite } from "../movie-favorites";
import { deleteSharedList, getSharedLists, saveSharedList } from "../shared-lists";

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

const ITEMS = [
  { kind: "tv" as const, id: 94997, title: "خاندان اژدها" },
  { kind: "movie" as const, id: 603, title: "ماتریکس" },
  { kind: "tv" as const, id: 1399, title: "بازی تاج‌وتخت" },
];

describe("shared list encode/decode", () => {
  it("round-trips name, kinds, ids and Persian titles", () => {
    const encoded = encodeSharedList("بهترین‌های من", ITEMS);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) return;
    expect(encoded.code).toMatch(/^SR1\.[A-Za-z0-9_-]+\.[0-9a-f]{8}$/);
    expect(encoded.link).toBe(
      `https://radar.hajsharifi.online:8443/#/shared?d=${encoded.code}`,
    );
    const decoded = decodeSharedList(encoded.code);
    expect(decoded).toEqual({
      ok: true,
      list: { name: "بهترین‌های من", items: ITEMS },
    });
  });

  it("extracts the code from a full link and from share text", () => {
    const encoded = encodeSharedList("لیست", ITEMS);
    if (!encoded.ok) throw new Error("encode failed");
    expect(extractSharedCode(encoded.link)).toBe(encoded.code);
    const text = buildSharedListText({ name: "لیست", items: ITEMS }, encoded.code);
    expect(text).toContain(encoded.link);
    expect(decodeSharedList(text).ok).toBe(true);
    expect(decodeSharedList(`  ${encoded.link}  `).ok).toBe(true);
  });

  it("dedupes by kind+id on encode and keeps same id across kinds", () => {
    const encoded = encodeSharedList("x", [
      { kind: "tv", id: 10 },
      { kind: "tv", id: 10 },
      { kind: "movie", id: 10 },
    ]);
    if (!encoded.ok) throw new Error("encode failed");
    const decoded = decodeSharedList(encoded.code);
    expect(decoded.ok && decoded.list.items).toEqual([
      { kind: "tv", id: 10 },
      { kind: "movie", id: 10 },
    ]);
  });

  it("rejects empty and oversized lists with a clear error", () => {
    expect(encodeSharedList("x", []).ok).toBe(false);
    const many = Array.from({ length: SHARED_LIST_MAX_ITEMS + 1 }, (_, i) => ({
      kind: "tv" as const,
      id: i + 1,
    }));
    const encoded = encodeSharedList("x", many);
    expect(encoded.ok).toBe(false);
    if (!encoded.ok) expect(encoded.error).toContain("۱۰۰");
  });

  it("rejects corrupt, truncated and tampered codes gracefully", () => {
    const encoded = encodeSharedList("لیست", ITEMS);
    if (!encoded.ok) throw new Error("encode failed");
    const [prefix, payload, checksum] = encoded.code.split(".");
    // Truncated payload: checksum no longer matches.
    expect(decodeSharedList(`${prefix}.${payload.slice(0, -4)}.${checksum}`).ok).toBe(false);
    // Tampered checksum.
    expect(decodeSharedList(`${prefix}.${payload}.00000000`).ok).toBe(false);
    // Not a code at all.
    expect(decodeSharedList("سلام دنیا").ok).toBe(false);
    expect(decodeSharedList("").ok).toBe(false);
    expect(decodeSharedList("SR1.!!!.12345678").ok).toBe(false);
  });

  it("rejects a well-checksummed but invalid payload", () => {
    const payload = btoa(JSON.stringify({ v: 2, n: "x", i: [[0, 1]] }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    const code = `SR1.${payload}.${sharedChecksum(payload)}`;
    expect(decodeSharedList(code).ok).toBe(false);
    const badItems = btoa(JSON.stringify({ v: 1, n: "x", i: [[9, 1]] }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    expect(
      decodeSharedList(`SR1.${badItems}.${sharedChecksum(badItems)}`).ok,
    ).toBe(false);
  });
});

describe("title share links", () => {
  it("builds a production hash link for a series episode with sources", () => {
    const share = buildTitleShare({
      kind: "tv",
      id: 94997,
      title: "خاندان اژدها",
      originalTitle: "House of the Dragon",
      season: 2,
      episode: 3,
      sources: true,
    });
    expect(share.url).toBe(
      "https://radar.hajsharifi.online:8443/#/tv/94997?season=2&episode=3&sources=1",
    );
    expect(share.text).toContain("خاندان اژدها");
    expect(share.text).toContain("فصل ۲ قسمت ۳");
    expect(share.text).toContain(share.url);
  });

  it("builds a plain movie link without episode params", () => {
    const share = buildTitleShare({ kind: "movie", id: 603, title: "ماتریکس" });
    expect(share.url).toBe("https://radar.hajsharifi.online:8443/#/movie/603");
    expect(buildSharedListLink("SR1.x.12345678")).toContain("/#/shared?d=SR1.x.12345678");
  });
});

describe("merge semantics", () => {
  it("plans additions and skips without touching existing stars", () => {
    const plan = planSharedMerge(ITEMS, new Set(["tv:94997"]));
    expect(plan.added).toBe(2);
    expect(plan.skipped).toBe(1);
    expect(plan.toAdd.map((item) => item.id)).toEqual([603, 1399]);
  });

  it("merge adds only new titles and never wipes local data", () => {
    addFavorite(94997, "tmdb", "خاندان اژدها");
    addFavorite(555, "tmdb", "سریال خودم");
    addMovieFavorite(777);
    const result = applySharedList(ITEMS, "merge");
    expect(result).toEqual({ added: 2, skipped: 1, removed: 0 });
    expect(getFavorites().map((item) => item.showId).sort((a, b) => a - b)).toEqual([
      555, 1399, 94997,
    ]);
    expect(getMovieFavorites().map((item) => item.movieId).sort((a, b) => a - b)).toEqual([
      603, 777,
    ]);
    // Importing again is a no-op with honest counts.
    expect(applySharedList(ITEMS, "merge")).toEqual({ added: 0, skipped: 3, removed: 0 });
  });

  it("replace swaps only the kinds present in the list", () => {
    addFavorite(555, "tmdb", "سریال خودم");
    addMovieFavorite(777);
    const moviesOnly = applySharedList([{ kind: "movie", id: 603 }], "replace");
    expect(moviesOnly.removed).toBe(1);
    // Series stars survive a movies-only replace.
    expect(getFavorites().map((item) => item.showId)).toEqual([555]);
    expect(getMovieFavorites().map((item) => item.movieId)).toEqual([603]);
  });
});

describe("saved shared lists", () => {
  it("saves, replaces by name, and deletes named lists", () => {
    const first = saveSharedList("لیست دوست", ITEMS);
    expect(first.ok).toBe(true);
    expect(getSharedLists()).toHaveLength(1);
    const second = saveSharedList("لیست دوست", [{ kind: "movie", id: 603 }]);
    expect(second.ok && second.replaced).toBe(true);
    expect(getSharedLists()).toHaveLength(1);
    expect(getSharedLists()[0].items).toEqual([{ kind: "movie", id: 603 }]);
    deleteSharedList(getSharedLists()[0].id);
    expect(getSharedLists()).toEqual([]);
  });
});
