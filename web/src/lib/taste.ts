/**
 * Taste profile signals + «پیشنهاد برای تو» client (Stage 6).
 *
 * Everything personal stays on the device: stars, watched episodes and
 * play history are read from their existing stores and reduced here to
 * bounded TMDB seed ids with weights plus an exclude list. Local stores
 * keep ids, not genres, so genre/type/era profile computation and ranking
 * happen on our own API (`/api/recommendations`), which resolves the seed
 * metadata from TMDB. No account, no server-side profile: the same seeds
 * always produce the same request, and turning personalization off in
 * Settings means no seeds are sent at all.
 *
 * Signal weights: a star is the strongest explicit signal, an explicit
 * play is nearly as strong, and watched-episode count grows with how much
 * of a series was actually watched. There is no user rating store and no
 * recorded dub/sub choice in play history, so neither is invented here;
 * dub/sub only boosts candidates that already fit.
 */

import { useEffect, useState } from "react";
import { apiUrl } from "./api";
import { loadEpisodeTracking } from "./episode-tracking";
import { getFavorites } from "./favorites";
import { getMovieFavorites } from "./movie-favorites";
import { getTrackedMovies } from "./movie-track";
import { loadPlayHistory } from "./play-history";
import { STORAGE_KEYS } from "./storage-keys";
import { getSettings } from "./settings";

export type TasteMediaType = "movie" | "tv";

export interface TasteSeed {
  type: TasteMediaType;
  id: number;
  weight: number;
}

export interface TasteSignals {
  /** Strongest seeds first, capped for the request. */
  seeds: TasteSeed[];
  /** Everything that must never be recommended back. */
  exclude: string[];
  counts: {
    starredShows: number;
    starredMovies: number;
    watchedShows: number;
    watchedEpisodes: number;
    playedTitles: number;
  };
  /** Fewer than two usable seeds: the row is popular titles, honestly. */
  coldStart: boolean;
}

export interface TasteStore {
  version: 1;
  /** «علاقه ندارم» keys, e.g. "tv:1396". */
  dismissed: string[];
  /** Seed keys muted by «بازنشانی پروفایل سلیقه» until re-enabled. */
  mutedSeeds: string[];
  resetAt?: string | null;
}

export const TASTE_PROFILE_EVENT = "sr-taste-profile-changed";
export const MAX_TASTE_SEEDS = 12;
const MAX_EXCLUDE = 300;
const MAX_DISMISSED = 300;

export function tasteKey(type: TasteMediaType, id: number): string {
  return `${type}:${id}`;
}

function validKeys(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const keys: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const match = /^(movie|tv):(\d+)$/.exec(entry);
    if (match && Number(match[2]) > 0 && !keys.includes(entry)) keys.push(entry);
  }
  return keys;
}

export function normalizeTasteStore(raw: unknown): TasteStore {
  const record =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return {
    version: 1,
    dismissed: validKeys(record.dismissed).slice(-MAX_DISMISSED),
    mutedSeeds: validKeys(record.mutedSeeds),
    resetAt: typeof record.resetAt === "string" ? record.resetAt : null,
  };
}

export function loadTasteStore(
  store: Pick<Storage, "getItem"> = localStorage,
): TasteStore {
  try {
    const raw = store.getItem(STORAGE_KEYS.tasteProfile);
    return normalizeTasteStore(raw ? JSON.parse(raw) : null);
  } catch {
    return normalizeTasteStore(null);
  }
}

export function saveTasteStore(next: TasteStore): void {
  try {
    localStorage.setItem(
      STORAGE_KEYS.tasteProfile,
      JSON.stringify(normalizeTasteStore(next)),
    );
  } catch {
    /* storage may be full — the in-memory state still works */
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(TASTE_PROFILE_EVENT));
  }
}

export function subscribeTasteStore(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(TASTE_PROFILE_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(TASTE_PROFILE_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

/** «علاقه ندارم»: never recommend this title again (persisted). */
export function dismissRecommendation(type: TasteMediaType, id: number): void {
  const store = loadTasteStore();
  const key = tasteKey(type, id);
  if (!store.dismissed.includes(key)) store.dismissed.push(key);
  saveTasteStore(store);
}

/**
 * «بازنشانی پروفایل سلیقه»: mute every current seed and clear dismissals,
 * without touching stars/watched/play history. New stars after the reset
 * personalize again; «فعال‌سازی دوباره» unmutes everything.
 */
export function resetTasteProfile(currentSeedKeys: string[]): void {
  saveTasteStore({
    version: 1,
    dismissed: [],
    mutedSeeds: validKeys(currentSeedKeys),
    resetAt: new Date().toISOString(),
  });
}

export function clearTasteReset(): void {
  const store = loadTasteStore();
  saveTasteStore({ ...store, mutedSeeds: [], resetAt: null });
}

export interface TasteSignalInput {
  /** TMDB show ids starred by the user. */
  starredShowIds: number[];
  starredMovieIds: number[];
  /** tmdb show id -> watched episode count. */
  watchedEpisodesByShow: Record<number, number>;
  playedShowIds: number[];
  playedMovieIds: number[];
  /** Watchlisted movie ids: excluded, but not a taste seed. */
  trackedMovieIds?: number[];
  dismissed?: string[];
  mutedSeeds?: string[];
}

/** Pure signal reduction (unit-tested): weights, caps, exclusion, cold start. */
export function buildTasteSignals(input: TasteSignalInput): TasteSignals {
  const weights = new Map<string, TasteSeed>();
  const add = (type: TasteMediaType, id: number, weight: number) => {
    if (!id || id <= 0) return;
    const key = tasteKey(type, id);
    const existing = weights.get(key);
    if (existing) existing.weight = Math.min(6, existing.weight + weight);
    else weights.set(key, { type, id, weight: Math.min(6, weight) });
  };

  for (const id of input.starredShowIds) add("tv", id, 3);
  for (const id of input.starredMovieIds) add("movie", id, 3);
  for (const id of input.playedShowIds) add("tv", id, 2.5);
  for (const id of input.playedMovieIds) add("movie", id, 2.5);
  let watchedEpisodes = 0;
  let watchedShows = 0;
  for (const [rawId, count] of Object.entries(input.watchedEpisodesByShow)) {
    const id = Number(rawId);
    if (!id || !count || count <= 0) continue;
    watchedShows += 1;
    watchedEpisodes += count;
    // One watched episode is a weak signal; a whole season is a strong one.
    add("tv", id, 1 + Math.min(2, count / 20));
  }

  const muted = new Set(input.mutedSeeds ?? []);
  const seeds = [...weights.values()]
    .filter((seed) => !muted.has(tasteKey(seed.type, seed.id)))
    .sort((a, b) => b.weight - a.weight || a.id - b.id)
    .slice(0, MAX_TASTE_SEEDS);

  const exclude = new Set<string>(weights.keys());
  for (const id of input.trackedMovieIds ?? []) {
    if (id > 0) exclude.add(tasteKey("movie", id));
  }
  for (const key of validKeys(input.dismissed ?? [])) exclude.add(key);

  return {
    seeds,
    exclude: [...exclude].slice(0, MAX_EXCLUDE),
    counts: {
      starredShows: input.starredShowIds.length,
      starredMovies: input.starredMovieIds.length,
      watchedShows,
      watchedEpisodes,
      playedTitles: input.playedShowIds.length + input.playedMovieIds.length,
    },
    coldStart: seeds.length < 2,
  };
}

/** Read every existing local store; nothing is migrated or wiped. */
export function collectTasteSignals(store: TasteStore = loadTasteStore()): TasteSignals {
  const history = loadPlayHistory();
  const tracking = loadEpisodeTracking(localStorage);
  const watched: Record<number, number> = {};
  for (const [key, episodes] of Object.entries(tracking)) {
    const match = /^tmdb:(\d+)$/.exec(key);
    if (match && Array.isArray(episodes)) watched[Number(match[1])] = episodes.length;
  }
  return buildTasteSignals({
    // TVMaze-only stars have no TMDB id to seed from; they still count
    // nowhere here rather than seeding the wrong title by id collision.
    starredShowIds: getFavorites()
      .filter((item) => item.source === "tmdb")
      .map((item) => item.showId),
    starredMovieIds: getMovieFavorites().map((item) => item.movieId),
    watchedEpisodesByShow: watched,
    playedShowIds: Object.values(history.episodes).map((entry) => entry.showId),
    playedMovieIds: Object.values(history.movies).map((entry) => entry.movieId),
    trackedMovieIds: getTrackedMovies().map((item) => item.movieId),
    dismissed: store.dismissed,
    mutedSeeds: store.mutedSeeds,
  });
}

export interface RecommendationItem {
  mediaType: TasteMediaType;
  id: number;
  title: string;
  originalTitle?: string | null;
  posterPath?: string | null;
  backdropPath?: string | null;
  releaseDate?: string | null;
  firstAirDate?: string | null;
  rating?: number | null;
  votes?: number | null;
  popularity?: number | null;
  genreIds?: number[];
  matchedGenresFa?: string[];
  viaSeedTitle?: string | null;
  availability?: { dub: boolean; sub: boolean } | null;
  score?: number;
  reasonFa: string;
  reasonsFa?: string[];
  aiReasonFa?: string;
}

export interface TasteProfile {
  seedCount: number;
  coldStart: boolean;
  topGenres: Array<{
    key: string;
    labelFa: string;
    weight: number;
    share: number;
    count: number;
  }>;
  typeShare: { movie: number; tv: number };
  preferredType: "movie" | "tv" | "both" | null;
  medianYear: number | null;
  eraDecade: number | null;
  ratingFloor: number | null;
  avgRating: number | null;
  seeds: Array<{
    type: TasteMediaType;
    id: number;
    title: string;
    originalTitle?: string | null;
    weight: number;
  }>;
}

export interface RecommendationsPayload {
  items: RecommendationItem[];
  profile: TasteProfile;
  coldStart: boolean;
  partial: boolean;
  aiUsed: boolean;
  page: number;
}

export function recommendationsUrl(
  signals: TasteSignals,
  page: number,
  aiReasons = true,
): string {
  const params = new URLSearchParams();
  if (signals.seeds.length) {
    params.set(
      "seeds",
      signals.seeds.map((seed) => `${seed.type}:${seed.id}:${seed.weight}`).join(","),
    );
  }
  if (signals.exclude.length) params.set("exclude", signals.exclude.join(","));
  params.set("page", String(Math.min(5, Math.max(1, page))));
  // Off = the server must not call the free model at all (heuristic only).
  if (!aiReasons) params.set("ai", "0");
  return apiUrl(`/api/recommendations?${params.toString()}`);
}

/** Client-side safety net: never render an excluded/dismissed title. */
export function filterRecommendations(
  items: RecommendationItem[],
  exclude: string[],
): RecommendationItem[] {
  const blocked = new Set(exclude);
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = tasteKey(item.mediaType, item.id);
    if (!item.id || !item.title || blocked.has(key) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function fetchRecommendations(
  signals: TasteSignals,
  page: number,
): Promise<RecommendationsPayload> {
  const response = await fetch(
    recommendationsUrl(signals, page, getSettings().aiReasonsEnabled),
  );
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = (await response.json()) as RecommendationsPayload;
  return { ...data, items: filterRecommendations(data.items ?? [], signals.exclude) };
}


const RECOMMENDATIONS_CACHE_MS = 30 * 60 * 1000;
const recommendationsCache = new Map<
  string,
  { at: number; data: RecommendationsPayload }
>();

/**
 * Fetch hook with a small module cache. Deliberately not react-query:
 * the row must render (or quietly not render) on any screen, including
 * ones without a QueryClientProvider, and never break the home screen.
 */
export function useRecommendations(
  signals: TasteSignals,
  page: number,
  enabled: boolean,
): {
  data: RecommendationsPayload | undefined;
  isLoading: boolean;
  isError: boolean;
} {
  const signature =
    signals.seeds.map((seed) => `${seed.type}:${seed.id}:${seed.weight}`).join(",") +
    "|" +
    signals.exclude.join(",") +
    "|" +
    page +
    "|" +
    (getSettings().aiReasonsEnabled ? "ai" : "noai");
  const [state, setState] = useState<{
    data: RecommendationsPayload | undefined;
    isLoading: boolean;
    isError: boolean;
  }>(() => {
    const cached = recommendationsCache.get(signature);
    return cached && Date.now() - cached.at < RECOMMENDATIONS_CACHE_MS
      ? { data: cached.data, isLoading: false, isError: false }
      : { data: undefined, isLoading: enabled, isError: false };
  });

  useEffect(() => {
    if (!enabled) {
      setState({ data: undefined, isLoading: false, isError: false });
      return;
    }
    const cached = recommendationsCache.get(signature);
    if (cached && Date.now() - cached.at < RECOMMENDATIONS_CACHE_MS) {
      setState({ data: cached.data, isLoading: false, isError: false });
      return;
    }
    let cancelled = false;
    setState((current) => ({ ...current, isLoading: true, isError: false }));
    fetchRecommendations(signals, page)
      .then((data) => {
        recommendationsCache.set(signature, { at: Date.now(), data });
        if (!cancelled) setState({ data, isLoading: false, isError: false });
      })
      .catch(() => {
        if (!cancelled) {
          setState({ data: undefined, isLoading: false, isError: true });
        }
      });
    return () => {
      cancelled = true;
    };
    // signature captures seeds/exclude/page; signals identity changes per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature, enabled]);

  return state;
}
