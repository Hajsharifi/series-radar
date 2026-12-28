/**
 * Play history — the honest basis of «ادامه تماشا» (continue watching).
 *
 * Playback in MX Player (external app) has no readable position, so for
 * that path this store records only explicit signals the app itself sees:
 * the user pressed play on a direct file, opened a torrent source, or
 * played a downloaded file offline, and the UI offers the *next* aired
 * episode. The internal player is different: it reports its real position
 * back through the bridge, stored here as positionMs/durationMs so the
 * card can honestly say «ادامه از ۲۳:۴۵». Marking watched stays the user's
 * own action and lives in episode-tracking.
 *
 * One entry per series (the latest play wins) and per movie. Removing a
 * card dismisses it until the title is played again — history is kept, so
 * a stray tap never destroys progress.
 */

import { STORAGE_KEYS } from "./storage-keys";

export type PlayVia = "stream" | "download" | "torrent" | "internal";

export interface PlayedEpisode {
  showId: number;
  title: string;
  originalTitle?: string | null;
  posterPath?: string | null;
  posterOriginal?: string | null;
  season: number;
  episode: number;
  playedAt: string;
  via: PlayVia;
  /** Internal-player resume point (real position, unlike MX Player). */
  positionMs?: number;
  durationMs?: number;
}

export interface PlayedMovie {
  movieId: number;
  title: string;
  originalTitle?: string | null;
  posterPath?: string | null;
  posterOriginal?: string | null;
  playedAt: string;
  via: PlayVia;
  /** Internal-player resume point (real position, unlike MX Player). */
  positionMs?: number;
  durationMs?: number;
}

export interface PlayHistory {
  version: 1;
  /** Keyed by `tmdb:<showId>`. */
  episodes: Record<string, PlayedEpisode>;
  /** Keyed by `movie:<movieId>`. */
  movies: Record<string, PlayedMovie>;
  /** Continue-watching dismissals: card key -> ISO time of removal. */
  dismissed: Record<string, string>;
}

export const PLAY_HISTORY_EVENT = "sr-play-history-changed";
export const EMPTY_PLAY_HISTORY: PlayHistory = {
  version: 1,
  episodes: {},
  movies: {},
  dismissed: {},
};

export function episodePlayKey(showId: number): string {
  return `tmdb:${showId}`;
}

export function moviePlayKey(movieId: number): string {
  return `movie:${movieId}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validEpisode(value: unknown): PlayedEpisode | null {
  if (!isRecord(value)) return null;
  const { showId, title, season, episode, playedAt } = value;
  if (
    typeof showId !== "number" || showId <= 0 ||
    typeof title !== "string" || !title ||
    typeof season !== "number" || season < 1 ||
    typeof episode !== "number" || episode < 1 ||
    typeof playedAt !== "string" || Number.isNaN(Date.parse(playedAt))
  ) {
    return null;
  }
  return {
    showId,
    title,
    originalTitle: typeof value.originalTitle === "string" ? value.originalTitle : null,
    posterPath: typeof value.posterPath === "string" ? value.posterPath : null,
    posterOriginal: typeof value.posterOriginal === "string" ? value.posterOriginal : null,
    season,
    episode,
    playedAt,
    via:
      value.via === "download" || value.via === "torrent" || value.via === "internal"
        ? value.via
        : "stream",
    positionMs: validPosition(value.positionMs),
    durationMs: validPosition(value.durationMs),
  };
}

function validPosition(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

function validMovie(value: unknown): PlayedMovie | null {
  if (!isRecord(value)) return null;
  const { movieId, title, playedAt } = value;
  if (
    typeof movieId !== "number" || movieId <= 0 ||
    typeof title !== "string" || !title ||
    typeof playedAt !== "string" || Number.isNaN(Date.parse(playedAt))
  ) {
    return null;
  }
  return {
    movieId,
    title,
    originalTitle: typeof value.originalTitle === "string" ? value.originalTitle : null,
    posterPath: typeof value.posterPath === "string" ? value.posterPath : null,
    posterOriginal: typeof value.posterOriginal === "string" ? value.posterOriginal : null,
    playedAt,
    via:
      value.via === "download" || value.via === "torrent" || value.via === "internal"
        ? value.via
        : "stream",
    positionMs: validPosition(value.positionMs),
    durationMs: validPosition(value.durationMs),
  };
}

/**
 * Parse whatever is on disk into the current shape. Unknown/legacy/corrupt
 * payloads degrade to an empty history instead of throwing — and a valid
 * entry is never dropped because a sibling entry is broken.
 */
export function normalizePlayHistory(raw: unknown): PlayHistory {
  if (!isRecord(raw)) return { ...EMPTY_PLAY_HISTORY, episodes: {}, movies: {}, dismissed: {} };
  const episodes: Record<string, PlayedEpisode> = {};
  if (isRecord(raw.episodes)) {
    for (const value of Object.values(raw.episodes)) {
      const entry = validEpisode(value);
      if (entry) episodes[episodePlayKey(entry.showId)] = entry;
    }
  }
  const movies: Record<string, PlayedMovie> = {};
  if (isRecord(raw.movies)) {
    for (const value of Object.values(raw.movies)) {
      const entry = validMovie(value);
      if (entry) movies[moviePlayKey(entry.movieId)] = entry;
    }
  }
  const dismissed: Record<string, string> = {};
  if (isRecord(raw.dismissed)) {
    for (const [key, value] of Object.entries(raw.dismissed)) {
      if (typeof value === "string" && !Number.isNaN(Date.parse(value))) {
        dismissed[key] = value;
      }
    }
  }
  return { version: 1, episodes, movies, dismissed };
}

export function loadPlayHistory(
  store: Pick<Storage, "getItem"> = localStorage,
): PlayHistory {
  try {
    const raw = store.getItem(STORAGE_KEYS.playHistory);
    return raw ? normalizePlayHistory(JSON.parse(raw)) : normalizePlayHistory(null);
  } catch {
    return normalizePlayHistory(null);
  }
}

export function savePlayHistory(
  history: PlayHistory,
  store: Pick<Storage, "setItem"> = localStorage,
): void {
  try {
    store.setItem(STORAGE_KEYS.playHistory, JSON.stringify(history));
  } catch {
    /* storage may be full — the in-memory state still works */
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(PLAY_HISTORY_EVENT));
  }
}

export function subscribePlayHistory(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(PLAY_HISTORY_EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(PLAY_HISTORY_EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}

/** Record an explicit episode play; the newest play per series wins. */
export function recordEpisodePlay(
  entry: Omit<PlayedEpisode, "playedAt"> & { playedAt?: string },
): void {
  if (!entry.showId || entry.season < 1 || entry.episode < 1) return;
  const history = loadPlayHistory();
  const playedAt = entry.playedAt ?? new Date().toISOString();
  const key = episodePlayKey(entry.showId);
  const existing = history.episodes[key];
  // The newest play signal wins, even a rewatch of an older episode:
  // «قسمت بعد» is defined from the last thing actually played.
  if (!existing || existing.playedAt <= playedAt) {
    history.episodes[key] = { ...entry, playedAt };
  }
  savePlayHistory(history);
}

export function recordMoviePlay(
  entry: Omit<PlayedMovie, "playedAt"> & { playedAt?: string },
): void {
  if (!entry.movieId) return;
  const history = loadPlayHistory();
  history.movies[moviePlayKey(entry.movieId)] = {
    ...entry,
    playedAt: entry.playedAt ?? new Date().toISOString(),
  };
  savePlayHistory(history);
}

/** Hide a continue-watching card until the title is played again. */
export function dismissContinueCard(key: string): void {
  const history = loadPlayHistory();
  history.dismissed[key] = new Date().toISOString();
  savePlayHistory(history);
}

export function isDismissed(history: PlayHistory, key: string, playedAt: string): boolean {
  const dismissedAt = history.dismissed[key];
  return Boolean(dismissedAt && dismissedAt >= playedAt);
}

/** Visible series entries, most recently played first. */
export function visiblePlayedEpisodes(history: PlayHistory): PlayedEpisode[] {
  return Object.values(history.episodes)
    .filter((entry) => !isDismissed(history, episodePlayKey(entry.showId), entry.playedAt))
    .sort((a, b) => b.playedAt.localeCompare(a.playedAt));
}

export function visiblePlayedMovies(history: PlayHistory): PlayedMovie[] {
  return Object.values(history.movies)
    .filter((entry) => !isDismissed(history, moviePlayKey(entry.movieId), entry.playedAt))
    .sort((a, b) => b.playedAt.localeCompare(a.playedAt));
}

/** Replace the whole history (backup restore). */
export function replacePlayHistory(raw: unknown): void {
  savePlayHistory(normalizePlayHistory(raw));
}

/** Called by «حذف همهٔ داده‌های شخصی». */
export function resetPlayHistory(): void {
  try {
    localStorage.removeItem(STORAGE_KEYS.playHistory);
  } catch {
    /* ignore */
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(PLAY_HISTORY_EVENT));
  }
}

/** Resume key the internal player stores positions under. */
export function episodeMediaKey(showId: number, season: number, episode: number): string {
  return `tv:${showId}:s${season}e${episode}`;
}

export function movieMediaKey(movieId: number): string {
  return `movie:${movieId}`;
}

export interface InternalProgressLike {
  mediaKey: string;
  positionMs: number;
  durationMs: number;
  updatedAt: number;
}

/**
 * Folds internal-player resume points (read from the Android shell) into
 * play history. The native store is authoritative for positions: a title
 * whose position disappeared there (finished, or pruned) loses its stored
 * position here too, so «ادامه تماشا» never promises a stale resume point.
 * Returns true when anything changed.
 */
export function syncInternalProgress(entries: InternalProgressLike[]): boolean {
  const byKey = new Map(entries.map((entry) => [entry.mediaKey, entry]));
  const history = loadPlayHistory();
  let changed = false;
  const apply = (
    entry: PlayedEpisode | PlayedMovie,
    mediaKey: string,
  ): void => {
    const progress = byKey.get(mediaKey);
    const positionMs = progress && progress.positionMs > 10_000
      ? progress.positionMs
      : undefined;
    const durationMs = positionMs && progress && progress.durationMs > 0
      ? progress.durationMs
      : undefined;
    if (entry.positionMs !== positionMs || entry.durationMs !== durationMs) {
      entry.positionMs = positionMs;
      entry.durationMs = durationMs;
      changed = true;
    }
  };
  for (const entry of Object.values(history.episodes)) {
    apply(entry, episodeMediaKey(entry.showId, entry.season, entry.episode));
  }
  for (const entry of Object.values(history.movies)) {
    apply(entry, movieMediaKey(entry.movieId));
  }
  if (changed) savePlayHistory(history);
  return changed;
}

/** «۲۳:۴۵» clock label for a resume point (Persian digits). */
export function formatPositionFa(positionMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(positionMs / 1000));
  const seconds = totalSeconds % 60;
  const minutes = Math.floor(totalSeconds / 60) % 60;
  const hours = Math.floor(totalSeconds / 3600);
  const pad = (value: number) => String(value).padStart(2, "0");
  const text = hours > 0
    ? `${hours}:${pad(minutes)}:${pad(seconds)}`
    : `${pad(minutes)}:${pad(seconds)}`;
  return text.replace(/\d/g, (digit) => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]);
}
