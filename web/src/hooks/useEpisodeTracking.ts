import { useCallback, useEffect, useState } from "react";
import {
  EMPTY_EPISODE_TRACKING,
  loadEpisodeTracking,
  notifyEpisodeTrackingChanged,
  saveEpisodeTracking,
  subscribeEpisodeTracking,
  type EpisodeTrackingState,
} from "../lib/episode-tracking";
import { STORAGE_KEYS } from "../lib/storage-keys";

/** Source namespaces for watched episodes: TMDB ids only. */
export type TrackSource = "tmdb";

export type { EpisodeTrackingState };

function keyOf(source: TrackSource, showId: number): string {
  return `${source}:${showId}`;
}

export function useEpisodeTracking() {
  const [state, setState] = useState<EpisodeTrackingState>(() => loadEpisodeTracking(localStorage));

  useEffect(() => {
    saveEpisodeTracking(localStorage, state);
  }, [state]);

  // A personal-data reset (or another screen) can change the store behind this
  // hook's back. Re-reading keeps the in-memory map from overwriting the
  // cleared progress on the next toggle.
  useEffect(
    () =>
      subscribeEpisodeTracking(() => {
        setState(loadEpisodeTracking(localStorage));
      }),
    [],
  );

  const getWatched = useCallback(
    (source: TrackSource, showId: number): number[] => state[keyOf(source, showId)] || [],
    [state],
  );

  const isWatched = useCallback(
    (source: TrackSource, showId: number, episodeId: number): boolean =>
      (state[keyOf(source, showId)] || []).includes(episodeId),
    [state],
  );

  const toggleWatched = useCallback((source: TrackSource, showId: number, episodeId: number) => {
    const key = keyOf(source, showId);
    setState((prev) => {
      const watched = prev[key] || [];
      return {
        ...prev,
        [key]: watched.includes(episodeId) ? watched.filter((id) => id !== episodeId) : [...watched, episodeId],
      };
    });
  }, []);

  const setWatched = useCallback((source: TrackSource, showId: number, episodeIds: number[]) => {
    setState((prev) => ({ ...prev, [keyOf(source, showId)]: episodeIds }));
  }, []);

  const clearShow = useCallback((source: TrackSource, showId: number) => {
    setState((prev) => {
      const next = { ...prev };
      delete next[keyOf(source, showId)];
      return next;
    });
  }, []);

  /** Wipes watched progress on this device and tells every open screen. */
  const clearAll = useCallback(() => {
    try {
      localStorage.removeItem(STORAGE_KEYS.episodeTracking);
      localStorage.removeItem(STORAGE_KEYS.episodeTrackingLegacy);
    } catch {
      /* ignore */
    }
    setState(EMPTY_EPISODE_TRACKING);
    notifyEpisodeTrackingChanged();
  }, []);

  return { state, getWatched, isWatched, toggleWatched, setWatched, clearShow, clearAll };
}