/**
 * Sharing titles and watchlists without accounts or server storage.
 *
 * A shared watchlist travels inside the link itself: the payload sits in the
 * URL fragment (`#/shared?d=SR1.…`), so it never reaches server logs, and the
 * same code can be pasted as plain text when a messaging app mangles long
 * links. Format: `SR1.<base64url(JSON)>.<fnv1a-checksum>` where the JSON is
 * `{ v: 1, n: <list name>, i: [[kind, tmdbId, title?], …] }` with kind
 * 0 = series, 1 = movie. Titles ride along only so the import preview can
 * render instantly (and offline); posters are resolved through the API.
 */
import { addFavorite, getFavorites, replaceFavorites } from "./favorites";
import { addMovieFavorite, getMovieFavorites, replaceMovieFavorites } from "./movie-favorites";
import { toPersianDigits } from "./date";

export const PRODUCTION_WEB_BASE = "https://radar.hajsharifi.online:8443";
export const SHARED_LIST_MAX_ITEMS = 100;
export const SHARED_LIST_MAX_CODE_LENGTH = 9000;
export const SHARED_LIST_MAX_NAME_LENGTH = 60;

export type SharedKind = "tv" | "movie";

export interface SharedItem {
  kind: SharedKind;
  id: number;
  title?: string;
}

export interface SharedList {
  name: string;
  items: SharedItem[];
}

export type EncodeResult =
  | { ok: true; code: string; link: string }
  | { ok: false; error: string };

export type DecodeResult =
  | { ok: true; list: SharedList }
  | { ok: false; error: string };

export function sharedItemKey(item: Pick<SharedItem, "kind" | "id">): string {
  return `${item.kind}:${item.id}`;
}

/** FNV-1a 32-bit over the payload text; catches truncated/mangled codes. */
export function sharedChecksum(payload: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < payload.length; index += 1) {
    hash ^= payload.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): string {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

/** Dedupe by kind+id and drop anything that is not a positive TMDB id. */
export function normalizeSharedItems(items: SharedItem[]): SharedItem[] {
  const seen = new Set<string>();
  const unique: SharedItem[] = [];
  for (const item of items) {
    if (!item || (item.kind !== "tv" && item.kind !== "movie")) continue;
    if (!Number.isInteger(item.id) || item.id <= 0 || item.id > 999_999_999) continue;
    const key = sharedItemKey(item);
    if (seen.has(key)) continue;
    seen.add(key);
    const title = typeof item.title === "string" ? item.title.trim().slice(0, 80) : "";
    unique.push(title ? { kind: item.kind, id: item.id, title } : { kind: item.kind, id: item.id });
  }
  return unique;
}

export function encodeSharedList(name: string, items: SharedItem[]): EncodeResult {
  const cleanName = (name || "").trim().slice(0, SHARED_LIST_MAX_NAME_LENGTH) || "لیست من";
  const unique = normalizeSharedItems(items);
  if (unique.length === 0) {
    return { ok: false, error: "لیست خالی است؛ اول چند عنوان ستاره کن یا انتخاب کن." };
  }
  if (unique.length > SHARED_LIST_MAX_ITEMS) {
    return {
      ok: false,
      error: `حداکثر ${toPersianDigits(SHARED_LIST_MAX_ITEMS)} عنوان در یک لیست اشتراکی جا می‌شود؛ ${toPersianDigits(unique.length - SHARED_LIST_MAX_ITEMS)} عنوان را کم کن.`,
    };
  }
  const payload = toBase64Url(
    JSON.stringify({
      v: 1,
      n: cleanName,
      i: unique.map((item) => [
        item.kind === "movie" ? 1 : 0,
        item.id,
        ...(item.title ? [item.title] : []),
      ]),
    }),
  );
  const code = `SR1.${payload}.${sharedChecksum(payload)}`;
  if (code.length > SHARED_LIST_MAX_CODE_LENGTH) {
    return {
      ok: false,
      error: "این لیست برای لینک اشتراکی خیلی بزرگ است؛ چند عنوان را کم کن و دوباره بساز.",
    };
  }
  return { ok: true, code, link: buildSharedListLink(code) };
}

export function buildSharedListLink(code: string): string {
  return `${PRODUCTION_WEB_BASE}/#/shared?d=${code}`;
}

const CODE_PATTERN = /SR1\.[A-Za-z0-9_-]+\.[0-9a-f]{8}/;

/** Pulls the code out of a pasted link, a full share text, or a bare code. */
export function extractSharedCode(input: string): string | null {
  if (!input) return null;
  const match = input.match(CODE_PATTERN);
  return match ? match[0] : null;
}

export function decodeSharedList(input: string): DecodeResult {
  const code = extractSharedCode((input || "").trim());
  if (!code) {
    return { ok: false, error: "کد لیست پیدا نشد؛ لینک یا کد کامل (شروع‌شونده با SR1.) را بچسبان." };
  }
  if (code.length > SHARED_LIST_MAX_CODE_LENGTH) {
    return { ok: false, error: "این کد بیش از حد بزرگ است و معتبر نیست." };
  }
  const [, payload, checksum] = code.split(".");
  if (!payload || sharedChecksum(payload) !== checksum) {
    return { ok: false, error: "این کد ناقص یا خراب شده است؛ کد کامل را دوباره کپی کن." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromBase64Url(payload));
  } catch {
    return { ok: false, error: "این کد خوانا نیست؛ ممکن است وسط راه خراب شده باشد." };
  }
  const data = parsed as { v?: unknown; n?: unknown; i?: unknown };
  if (!data || data.v !== 1 || !Array.isArray(data.i)) {
    return { ok: false, error: "نسخهٔ این لیست اشتراکی پشتیبانی نمی‌شود." };
  }
  if (data.i.length > SHARED_LIST_MAX_ITEMS) {
    return {
      ok: false,
      error: `این لیست بیش از ${toPersianDigits(SHARED_LIST_MAX_ITEMS)} عنوان دارد و وارد نمی‌شود.`,
    };
  }
  const items: SharedItem[] = [];
  for (const row of data.i) {
    if (!Array.isArray(row) || row.length < 2) {
      return { ok: false, error: "محتوای این لیست معتبر نیست." };
    }
    const [kindCode, id, title] = row as [unknown, unknown, unknown];
    if (kindCode !== 0 && kindCode !== 1) {
      return { ok: false, error: "محتوای این لیست معتبر نیست." };
    }
    items.push({
      kind: kindCode === 1 ? "movie" : "tv",
      id: typeof id === "number" ? id : Number.NaN,
      title: typeof title === "string" ? title : undefined,
    });
  }
  const unique = normalizeSharedItems(items);
  if (unique.length === 0 || unique.length !== items.length) {
    return { ok: false, error: "محتوای این لیست معتبر نیست." };
  }
  const name =
    typeof data.n === "string" && data.n.trim()
      ? data.n.trim().slice(0, SHARED_LIST_MAX_NAME_LENGTH)
      : "لیست اشتراکی";
  return { ok: true, list: { name, items: unique } };
}

/** Persian share text for a watchlist: link first, bare code as the fallback. */
export function buildSharedListText(list: SharedList, code: string): string {
  return [
    `لیست «${list.name}» از رادار سریال‌ها (${toPersianDigits(list.items.length)} عنوان):`,
    buildSharedListLink(code),
    "",
    "اگر لینک باز نشد، این کد را در بخش ستاره‌های اپ بچسبان:",
    code,
  ].join("\n");
}

export interface TitleShareInput {
  kind: SharedKind;
  id: number;
  title: string;
  originalTitle?: string | null;
  /** Episode context, only when the sources panel episode is selected. */
  season?: number | null;
  episode?: number | null;
  sources?: boolean;
}

export function buildTitleShare(input: TitleShareInput): { url: string; text: string } {
  const params = new URLSearchParams();
  const hasEpisode =
    input.kind === "tv" &&
    Number.isInteger(input.season) &&
    Number.isInteger(input.episode) &&
    (input.season ?? 0) > 0 &&
    (input.episode ?? 0) > 0;
  if (hasEpisode) {
    params.set("season", String(input.season));
    params.set("episode", String(input.episode));
  }
  if (input.sources || hasEpisode) params.set("sources", "1");
  const query = params.toString();
  const route = `/${input.kind === "tv" ? "tv" : "movie"}/${input.id}${query ? `?${query}` : ""}`;
  const url = `${PRODUCTION_WEB_BASE}/#${route}`;
  const kindLabel = input.kind === "tv" ? "سریال" : "فیلم";
  const original =
    input.originalTitle && input.originalTitle !== input.title ? ` (${input.originalTitle})` : "";
  const episodeLabel = hasEpisode
    ? ` — فصل ${toPersianDigits(input.season ?? 0)} قسمت ${toPersianDigits(input.episode ?? 0)}`
    : "";
  const text = `${kindLabel} «${input.title}»${original}${episodeLabel} را در رادار سریال‌ها ببین:\n${url}`;
  return { url, text };
}

/** Keys of everything already starred, in shared-item key form. */
export function starredKeys(): Set<string> {
  const keys = new Set<string>();
  for (const item of getFavorites()) {
    if (item.source === "tmdb") keys.add(`tv:${item.showId}`);
  }
  for (const item of getMovieFavorites()) keys.add(`movie:${item.movieId}`);
  return keys;
}

export interface MergePlan {
  toAdd: SharedItem[];
  added: number;
  skipped: number;
}

/**
 * Pure merge planning: what would be added given the current stars.
 * Duplicates inside the payload and already-starred titles are skipped;
 * nothing local is ever removed by a merge.
 */
export function planSharedMerge(items: SharedItem[], existing: Set<string>): MergePlan {
  const unique = normalizeSharedItems(items);
  const toAdd = unique.filter((item) => !existing.has(sharedItemKey(item)));
  return { toAdd, added: toAdd.length, skipped: unique.length - toAdd.length };
}

export interface ApplyResult {
  added: number;
  skipped: number;
  removed: number;
}

/**
 * Applies an imported list. `merge` only adds. `replace` (explicit confirm
 * in the UI) swaps the starred series/movies for the list contents, but only
 * for the kinds actually present in the list, so importing a movies-only
 * list can never wipe starred series.
 */
export function applySharedList(items: SharedItem[], mode: "merge" | "replace"): ApplyResult {
  const unique = normalizeSharedItems(items);
  if (mode === "merge") {
    const plan = planSharedMerge(unique, starredKeys());
    for (const item of plan.toAdd) {
      if (item.kind === "tv") addFavorite(item.id, "tmdb", item.title);
      else addMovieFavorite(item.id);
    }
    return { added: plan.added, skipped: plan.skipped, removed: 0 };
  }
  const series = unique.filter((item) => item.kind === "tv");
  const movies = unique.filter((item) => item.kind === "movie");
  const before = starredKeys();
  let removed = 0;
  if (series.length > 0) {
    removed += getFavorites().filter(
      (item) => item.source === "tmdb" && !series.some((entry) => entry.id === item.showId),
    ).length;
    replaceFavorites([
      // Legacy TVMaze rows are not described by a TMDB list; keep them.
      ...getFavorites().filter((item) => item.source !== "tmdb"),
      ...series.map((item) => ({ showId: item.id, source: "tmdb" as const, identity: item.title })),
    ]);
  }
  if (movies.length > 0) {
    removed += getMovieFavorites().filter(
      (item) => !movies.some((entry) => entry.id === item.movieId),
    ).length;
    replaceMovieFavorites(movies.map((item) => ({ movieId: item.id })));
  }
  const added = unique.filter((item) => !before.has(sharedItemKey(item))).length;
  return { added, skipped: unique.length - added, removed };
}
