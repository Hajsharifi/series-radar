import { getFavorites, replaceFavorites } from "./favorites";
import { isNativeApp, saveBackupFile } from "./native";
import { getMovieFavorites, replaceMovieFavorites } from "./movie-favorites";
import { getTrackedMovies } from "./movie-track";
import { STORAGE_KEYS } from "./storage-keys";
import { notifyEpisodeTrackingChanged } from "./episode-tracking";
import {
  loadTasteStore,
  normalizeTasteStore,
  saveTasteStore,
  type TasteStore,
} from "./taste";
import { getSharedLists, replaceSharedLists, type SavedSharedList } from "./shared-lists";
import {
  loadPlayHistory,
  replacePlayHistory,
  type PlayHistory,
} from "./play-history";

export interface BackupData {
  version: number;
  exportedAt: string;
  favorites: ReturnType<typeof getFavorites>;
  movieFavorites: ReturnType<typeof getMovieFavorites>;
  trackedMovies: ReturnType<typeof getTrackedMovies>;
  /** Watched episode ids, namespaced by `tmdb:` / `tvmaze:`. */
  episodeTracking?: Record<string, number[]>;
  /** Last-played titles for «ادامه تماشا». */
  playHistory?: PlayHistory;
  /** Taste dismissals/reset state for «پیشنهاد برای تو». */
  tasteProfile?: TasteStore;
  /** Named lists saved from shared watchlists. */
  sharedLists?: SavedSharedList[];
}

const EPISODE_KEY = STORAGE_KEYS.episodeTracking;

export function exportBackup(): BackupData {
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    favorites: getFavorites(),
    movieFavorites: getMovieFavorites(),
    trackedMovies: getTrackedMovies(),
    episodeTracking: readEpisodeTracking(),
    playHistory: loadPlayHistory(),
    tasteProfile: loadTasteStore(),
    sharedLists: getSharedLists(),
  };
}

function readEpisodeTracking(): Record<string, number[]> {
  try {
    const parsed = JSON.parse(localStorage.getItem(EPISODE_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function downloadBackup(): void {
  const data = exportBackup();
  const text = JSON.stringify(data, null, 2);
  const filename = `radar-backup-${new Date().toISOString().slice(0, 10)}.json`;
  if (isNativeApp()) {
    try {
      if (saveBackupFile(filename, text)) return;
    } catch {
      /* fall through to browser download */
    }
  }
  const blob = new Blob([text], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function importBackup(jsonText: string): { ok: boolean; error?: string } {
  try {
    const data = JSON.parse(jsonText) as BackupData;
    if (!data.version || !data.favorites || !data.movieFavorites || !data.trackedMovies) {
      return { ok: false, error: "فرمت فایل معتبر نیست" };
    }
    replaceFavorites(data.favorites);
    localStorage.removeItem(STORAGE_KEYS.favoritesLegacy);
    replaceMovieFavorites(data.movieFavorites);
    localStorage.setItem(STORAGE_KEYS.movieTrack, JSON.stringify(data.trackedMovies));
    if (data.playHistory) {
      replacePlayHistory(data.playHistory);
    }
    if (data.sharedLists) {
      replaceSharedLists(data.sharedLists);
    }
    if (data.tasteProfile) {
      saveTasteStore(normalizeTasteStore(data.tasteProfile));
    }
    if (data.episodeTracking) {
      localStorage.setItem(EPISODE_KEY, JSON.stringify(data.episodeTracking));
      notifyEpisodeTrackingChanged();
    }
    window.dispatchEvent(new Event("sr-favorites-changed"));
    window.dispatchEvent(new Event("sr-movie-track-changed"));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: "خطا در پردازش فایل: " + (e instanceof Error ? e.message : String(e)) };
  }
}

export function readBackupFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}