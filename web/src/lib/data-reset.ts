/**
 * Destructive data actions, kept out of the page components so they can be
 * tested: one function per user-visible button in Settings.
 *
 * Keys come from `./storage-keys` — the previous Settings code removed
 * `sr:schedule:v1` while the app writes `sr:schedule:v3`, so the cache button
 * looked like it worked and changed nothing.
 */

import {
  CACHE_KEYS,
  PERSONAL_KEYS,
  STORAGE_KEYS,
  isCacheKey,
} from "./storage-keys";
import { EPISODE_TRACKING_EVENT } from "./episode-tracking";
import { PLAY_HISTORY_EVENT } from "./play-history";
import { SEARCH_HISTORY_EVENT } from "./searchHistory";

/** What «حذف همهٔ ستاره‌ها» deletes, in the order the confirm dialog lists it. */
export const PERSONAL_STORE_LABELS: Readonly<Record<string, string>> = {
  [STORAGE_KEYS.favorites]: "ستاره‌های سریال",
  [STORAGE_KEYS.favoritesLegacy]: "ستاره‌های سریال (قدیمی)",
  [STORAGE_KEYS.favoritesMigration]: "علامت مهاجرت ستاره‌ها",
  [STORAGE_KEYS.favoritesMigrationLegacy]: "علامت مهاجرت قدیمی",
  [STORAGE_KEYS.movieFavorites]: "ستاره‌های فیلم",
  [STORAGE_KEYS.movieTrack]: "فیلم‌های زیر نظر",
  [STORAGE_KEYS.episodeTracking]: "قسمت‌های دیده‌شده",
  [STORAGE_KEYS.episodeTrackingLegacy]: "قسمت‌های دیده‌شده (قدیمی)",
  [STORAGE_KEYS.playHistory]: "ادامه تماشا (آخرین پخش‌ها)",
  [STORAGE_KEYS.movieRemovals]: "تاریخچهٔ فیلم‌های حذف‌شده",
  [STORAGE_KEYS.movieRemovalsDismissed]: "فیلم‌های «دیگر نپرس»",
  [STORAGE_KEYS.searchHistory]: "تاریخچهٔ جستجو",
  [STORAGE_KEYS.downloadsSeen]: "لینک‌های دانلود اعلام‌شده",
  [STORAGE_KEYS.featuredDismissed]: "کاروسل‌های بسته‌شده",
  [STORAGE_KEYS.tasteProfile]: "پروفایل سلیقه (پیشنهادهای ردشده)",
  [STORAGE_KEYS.sharedLists]: "لیست‌های اشتراکی ذخیره‌شده",
};

/** Events the stores fire when their key changes, so the UI resyncs. Every
 * store with an open screen must appear here, or a mounted component keeps
 * serving the pre-clear values and writes them back on its next update —
 * which is how deleted watched episodes came back. */
const PERSONAL_STORE_EVENTS: readonly string[] = [
  "sr-favorites-changed",
  "sr-movie-favorites-changed",
  "sr-movie-track-changed",
  "sr-movie-removals-changed",
  EPISODE_TRACKING_EVENT,
  PLAY_HISTORY_EVENT,
  SEARCH_HISTORY_EVENT,
  "sr-taste-profile-changed",
  "sr-shared-lists-changed",
];

/** Storage keys the cache button clears: exact keys plus their prefixes. */
export function cacheKeyTargets(): readonly string[] {
  return CACHE_KEYS;
}

/** Drops every cached (re-fetchable) response. Nothing personal is touched. */
export function clearDataCaches(store: Pick<Storage, "removeItem" | "key" | "length">): void {
  for (const key of cacheKeyTargets()) store.removeItem(key);
  const stale: string[] = [];
  for (let index = 0; index < store.length; index += 1) {
    const key = store.key(index);
    if (key && isCacheKey(key)) stale.push(key);
  }
  for (const key of stale) store.removeItem(key);
}

/** Deletes every personal store, including the ones that survived before. */
export function clearPersonalStores(store: Pick<Storage, "removeItem">): void {
  for (const key of PERSONAL_KEYS) store.removeItem(key);
}

/** Persian confirm text listing exactly what the button deletes. */
export function personalStoresConfirmText(): string {
  const labels = PERSONAL_KEYS.map((key) => PERSONAL_STORE_LABELS[key]).filter(Boolean);
  return `همهٔ داده‌های شخصی روی این گوشی پاک شود؟\n\n${labels.join("\n")}`;
}

/** Tells open screens the stores changed. */
export function notifyPersonalStoresCleared(target: Pick<Window, "dispatchEvent">): void {
  // Each store's subscribers listen on `window` for its own event, so one
  // dispatch per event reaches every mounted consumer exactly once.
  for (const event of PERSONAL_STORE_EVENTS) {
    target.dispatchEvent(new Event(event));
  }
}