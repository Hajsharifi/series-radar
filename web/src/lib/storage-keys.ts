/**
 * Canonical storage keys for everything `web/src` keeps on the device.
 *
 * Every key lives under the `sr:` prefix in localStorage (the UI-state module
 * uses the same prefix in sessionStorage). Nothing here leaves the device:
 * there are no accounts, no server-side profiles and no analytics keys.
 *
 * Rules this module exists to enforce:
 * - A key is declared exactly once, here, and every other file imports it.
 *   `src/lib/__tests__/storage-keys.test.ts` fails the build when a `sr:…`
 *   literal shows up anywhere else.
 * - A key is never renamed in place: the previous name stays addressable as a
 *   `…Legacy` constant so migrations can read it and users keep their data.
 * - Personal keys (stars, watched episodes, search history) and cache keys
 *   (re-fetchable API responses) are listed separately, so a destructive
 *   action can never wipe a personal store by accident — and vice versa.
 */

export const STORAGE_KEYS = {
  // --- personal: created by the user on this device, exported by backup -----
  favorites: "sr:favorites:v2",
  favoritesLegacy: "sr:favorites:v1",
  /** Marker for the one-time TVMaze → TMDB favourites migration. */
  favoritesMigration: "sr:favorites:migrated-to-tmdb:v2",
  favoritesMigrationLegacy: "sr:favorites:migrated-to-tmdb:v1",
  movieFavorites: "sr:movie-favorites:v1",
  /** Watched-episode progress, keyed by `tmdb:<showId>`. */
  movieTrack: "sr:movie-track:v1",
  episodeTracking: "sr:episode-tracking:v2",
  /** Last-played episode/movie per title («ادامه تماشا»), explicit plays only. */
  playHistory: "sr:play-history:v1",
  episodeTrackingLegacy: "sr:episode-tracking:v1",
  /** Movies the user removed from the catalogue, plus their "don't ask again" flag. */
  movieRemovals: "sr:movie-removals:v1",
  movieRemovalsDismissed: "sr:movie-removals-dismissed:v1",
  searchHistory: "sr:search-history:v1",
  /** Last advanced-search filters, restored on the search page. */
  searchFilters: "sr:search-filters:v1",
  /** Download links already notified about, so a link only alerts once. */
  downloadsSeen: "sr:downloads:seen:v1",
  /** Showcases the user dismissed. */
  featuredDismissed: "sr:featured-dismissed:v1",
  /** Taste profile: «علاقه ندارم» dismissals + seeds muted by a reset. */
  tasteProfile: "sr:taste-profile:v1",
  /** Named lists saved from shared watchlists (imported, kept separate). */
  sharedLists: "sr:shared-lists:v1",
  settings: "sr:settings:v1",
  amoled: "sr:amoled:v1",
  errorLog: "sr:error-log:v1",
  /** Ticked items of the on-phone internal-player test checklist. */
  playerChecklist: "sr:player-checklist:v1",

  // --- cache: re-fetchable responses, safe to drop --------------------------
  schedule: "sr:schedule:v3",
  scheduleLegacy: "sr:schedule:v1",
  /** Bookkeeping for the cheap local tick (no network traffic). */
  minute: "sr:minute:v2",
  boxoffice: "sr:boxoffice:v1",
  tmdbTv: "sr:tmdbtv:v5",
  /** One entry per requested URL: `sr:net:v1:<url>`. */
  networkPrefix: "sr:net:v1:",
  /** One entry per movie tab snapshot: `sr:movies:v2:<tab>`. */
  moviesPrefix: "sr:movies:v2:",
  moviesLegacyPrefix: "sr:movies:v1:",
  /** Persisted UI state, kept in sessionStorage: `sr:ui:<key>`. */
  uiPrefix: "sr:ui:",
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];

/** Every declared key and prefix, in declaration order. */
export const ALL_STORAGE_KEYS: readonly string[] = Object.values(STORAGE_KEYS);

/** Stores the user built here. Losing them loses something irreplaceable. */
export const PERSONAL_KEYS: readonly string[] = [
  STORAGE_KEYS.favorites,
  STORAGE_KEYS.favoritesLegacy,
  STORAGE_KEYS.favoritesMigration,
  STORAGE_KEYS.favoritesMigrationLegacy,
  STORAGE_KEYS.movieFavorites,
  STORAGE_KEYS.movieTrack,
  STORAGE_KEYS.episodeTracking,
  STORAGE_KEYS.episodeTrackingLegacy,
  STORAGE_KEYS.playHistory,
  STORAGE_KEYS.movieRemovals,
  STORAGE_KEYS.movieRemovalsDismissed,
  STORAGE_KEYS.searchHistory,
  STORAGE_KEYS.downloadsSeen,
  STORAGE_KEYS.featuredDismissed,
  STORAGE_KEYS.tasteProfile,
  STORAGE_KEYS.sharedLists,
];

/** Preferences, not user content: resetting them restores defaults. */
export const PREFERENCE_KEYS: readonly string[] = [
  STORAGE_KEYS.settings,
  STORAGE_KEYS.amoled,
  STORAGE_KEYS.searchFilters,
  STORAGE_KEYS.playerChecklist,
];

/** Cached responses and per-URL prefixes. Dropping them only costs a refetch. */
export const CACHE_KEYS: readonly string[] = [
  STORAGE_KEYS.schedule,
  STORAGE_KEYS.scheduleLegacy,
  STORAGE_KEYS.minute,
  STORAGE_KEYS.boxoffice,
  STORAGE_KEYS.tmdbTv,
  STORAGE_KEYS.networkPrefix,
  STORAGE_KEYS.moviesPrefix,
  STORAGE_KEYS.moviesLegacyPrefix,
];

/** Local diagnostics and session state: neither content nor a cache. */
export const LOCAL_KEYS: readonly string[] = [STORAGE_KEYS.errorLog, STORAGE_KEYS.uiPrefix];

export const STORAGE_KEY_GROUPS: Readonly<Record<string, readonly string[]>> = {
  personal: PERSONAL_KEYS,
  preference: PREFERENCE_KEYS,
  cache: CACHE_KEYS,
  local: LOCAL_KEYS,
};

export function isStorageKey(value: string): boolean {
  return ALL_STORAGE_KEYS.includes(value);
}

export function isPersonalKey(value: string): boolean {
  return PERSONAL_KEYS.includes(value);
}

export function isCacheKey(value: string): boolean {
  return CACHE_KEYS.some((key) => value === key || value.startsWith(key));
}