import { useEffect, useMemo } from "react";
import { useFavorites } from "../hooks/useFavorites";
import { useFavoriteEpisodes } from "../hooks/useFavoriteEpisodes";
import { useScheduleContext } from "../hooks/ScheduleContext";
import { favoriteKey } from "../lib/favorites";
import { getSettings } from "../lib/settings";
import { syncAvailabilityWatchlist } from "../lib/native";

/**
 * Keeps the native dub/sub alert checker in sync with the followed series.
 * Only TMDB favourites can be checked (the availability API is keyed by TMDB
 * id); a legacy TVMaze-only favourite joins once it migrates to TMDB. Series
 * whose reminder is switched off are left out entirely.
 */
export function AvailabilityWatchlist() {
  const favorites = useFavorites();
  const episodes = useFavoriteEpisodes();
  const schedule = useScheduleContext();

  const items = useMemo(() => {
    const seen = new Set<number>();
    const out: Array<{ id: number; title: string }> = [];
    for (const favorite of favorites.items) {
      if (favorite.source !== "tmdb" || favorite.reminderEnabled === false) continue;
      if (seen.has(favorite.showId)) continue;
      seen.add(favorite.showId);
      const key = favoriteKey(favorite.showId, favorite.source);
      const show =
        schedule.shows.find((item) => favoriteKey(item.id, item.source ?? "tmdb") === key) ??
        episodes.byKey.get(key);
      out.push({ id: favorite.showId, title: show?.title ?? `سریال ${favorite.showId}` });
    }
    return out.slice(0, 60);
  }, [favorites.items, schedule.shows, episodes.byKey]);

  useEffect(() => {
    const settings = getSettings();
    syncAvailabilityWatchlist(items, {
      enabled: settings.quietHoursEnabled,
      start: settings.quietStart,
      end: settings.quietEnd,
    });
  }, [items]);

  return null;
}
