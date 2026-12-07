/**
 * Watched-episode progress, kept out of the React hook so the reset path is
 * testable: the store owns the event, so a consumer that is still mounted
 * re-reads the cleared state instead of writing its stale map back over it.
 */

import { STORAGE_KEYS } from "./storage-keys";

export type EpisodeTrackingState = Record<string, number[]>;

export const EPISODE_TRACKING_EVENT = "sr-episode-tracking-changed";
export const EMPTY_EPISODE_TRACKING: EpisodeTrackingState = {};

function read(store: Pick<Storage, "getItem">, key: string): unknown {
  try {
    const raw = store.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** Current key first, then the legacy shapes (migrated, never deleted). */
export function loadEpisodeTracking(store: Pick<Storage, "getItem">): EpisodeTrackingState {
  const parsed = read(store, STORAGE_KEYS.episodeTracking);
  if (parsed && typeof parsed === "object") {
    const state = parsed as EpisodeTrackingState;
    // TVMaze and TMDB show ids can collide, so `tvmaze:` keys are migrated.
    const migrated: EpisodeTrackingState = {};
    for (const [key, episodes] of Object.entries(state)) {
      const tmdbKey = key.startsWith("tvmaze:") ? "tmdb:" + key.slice("tvmaze:".length) : key;
      if (Array.isArray(episodes) && !migrated[tmdbKey]) migrated[tmdbKey] = episodes;
    }
    return migrated;
  }
  const legacy = read(store, STORAGE_KEYS.episodeTrackingLegacy);
  if (legacy && typeof legacy === "object") {
    const migrated: EpisodeTrackingState = {};
    for (const [showId, episodes] of Object.entries(legacy as Record<string, unknown>)) {
      if (Array.isArray(episodes)) migrated[`tmdb:${Number(showId)}`] = episodes as number[];
    }
    return migrated;
  }
  return EMPTY_EPISODE_TRACKING;
}

export function saveEpisodeTracking(store: Pick<Storage, "setItem">, state: EpisodeTrackingState): void {
  try {
    store.setItem(STORAGE_KEYS.episodeTracking, JSON.stringify(state));
  } catch {
    /* storage may be full — the in-memory state still works */
  }
}

export function notifyEpisodeTrackingChanged(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EPISODE_TRACKING_EVENT));
}

export function subscribeEpisodeTracking(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(EPISODE_TRACKING_EVENT, listener);
  return () => window.removeEventListener(EPISODE_TRACKING_EVENT, listener);
}

/** Called by «حذف همهٔ داده‌های شخصی»: drop progress and tell the screens. */
export function resetEpisodeTracking(): void {
  try {
    localStorage.removeItem(STORAGE_KEYS.episodeTracking);
    localStorage.removeItem(STORAGE_KEYS.episodeTrackingLegacy);
  } catch {
    /* ignore */
  }
  notifyEpisodeTrackingChanged();
}