/**
 * Multi-episode download queue helpers (v1.30), built on the existing
 * offline downloads: which episodes to enqueue, which direct file to pick
 * per episode, how the queue is ordered for display, storage totals and
 * the «قسمت دیده‌شده را حذف کن؟» suggestion. Pure functions, unit-tested;
 * the actual downloading stays in the Android foreground service (one file
 * at a time, FIFO by persisted queueOrder).
 */

import type { OfflineDownload } from "./offline-downloads";
import type { DirectSource } from "./sources";
import type { PlayHistory } from "./play-history";

export interface SeasonOptionLike {
  season: number;
  episodes: number;
}

export interface EpisodeRef {
  season: number;
  episode: number;
}

/**
 * `count` episode refs starting at (season, episode), crossing into the
 * next seasons when the current one runs out. Stops at the last known
 * episode; unknown seasons yield just the starting ref.
 */
export function episodeRange(
  seasons: SeasonOptionLike[],
  season: number,
  episode: number,
  count: number,
): EpisodeRef[] {
  const refs: EpisodeRef[] = [];
  const wanted = Math.max(1, Math.min(20, Math.floor(count) || 1));
  const sorted = [...seasons]
    .filter((option) => option.season > 0 && option.episodes > 0)
    .sort((a, b) => a.season - b.season);
  let currentSeason = season;
  let currentEpisode = Math.max(1, episode);
  while (refs.length < wanted) {
    const option = sorted.find((entry) => entry.season === currentSeason);
    if (!option) {
      if (refs.length === 0) refs.push({ season, episode: currentEpisode });
      break;
    }
    if (currentEpisode > option.episodes) {
      const next = sorted.find((entry) => entry.season > currentSeason);
      if (!next) break;
      currentSeason = next.season;
      currentEpisode = 1;
      continue;
    }
    refs.push({ season: currentSeason, episode: currentEpisode });
    currentEpisode += 1;
  }
  return refs;
}

function kindRank(kind: DirectSource["kind"]): number {
  // Persian dub first, then burned-in subtitle, then plain file (+srt).
  if (kind === "dub") return 0;
  if (kind === "softsub") return 1;
  return 2;
}

function qualityRank(quality: string): number {
  const match = /(\d{3,4})/.exec(quality || "");
  const value = match ? Number(match[1]) : 0;
  // 1080p is the sweet spot; 2160p files are huge on phone storage.
  if (value === 1080) return 0;
  if (value === 720) return 1;
  if (value === 480 || value === 360) return 2;
  if (value >= 1440) return 3;
  return 4;
}

/** Best direct file for a queue add, or null when the episode has none. */
export function pickQueueFile(items: DirectSource[]): DirectSource | null {
  const usable = items.filter((item) => item.url);
  if (usable.length === 0) return null;
  return [...usable].sort(
    (a, b) =>
      kindRank(a.kind) - kindRank(b.kind) ||
      qualityRank(a.quality) - qualityRank(b.quality),
  )[0];
}

const STATUS_RANK: Record<OfflineDownload["status"], number> = {
  downloading: 0,
  queued: 1,
  paused: 2,
  failed: 3,
  missing: 3,
  completed: 4,
};

/**
 * Display order mirroring the shell: active first, queued in queue order
 * (queuePosition from the shell when present), then the rest newest first.
 * Older shells send no queuePosition; their list order is kept for ties.
 */
export function sortDownloadsForQueue(
  items: OfflineDownload[],
): OfflineDownload[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => {
      const rank = STATUS_RANK[a.item.status] - STATUS_RANK[b.item.status];
      if (rank !== 0) return rank;
      if (a.item.status === "queued" && b.item.status === "queued") {
        const pa = a.item.queuePosition || 0;
        const pb = b.item.queuePosition || 0;
        if (pa > 0 && pb > 0 && pa !== pb) return pa - pb;
        return a.index - b.index;
      }
      return b.item.createdAt - a.item.createdAt || a.index - b.index;
    })
    .map(({ item }) => item);
}

export interface StorageSummary {
  /** Bytes of completed files. */
  completedBytes: number;
  /** Bytes of partial (queued/downloading/paused/failed) files. */
  partialBytes: number;
  completedCount: number;
  activeCount: number;
}

export function storageSummary(items: OfflineDownload[]): StorageSummary {
  const summary: StorageSummary = {
    completedBytes: 0,
    partialBytes: 0,
    completedCount: 0,
    activeCount: 0,
  };
  for (const item of items) {
    if (item.status === "completed") {
      summary.completedBytes += item.bytesDownloaded;
      summary.completedCount += 1;
    } else if (item.status !== "missing") {
      summary.partialBytes += item.bytesDownloaded;
    }
    if (item.status === "downloading" || item.status === "queued") {
      summary.activeCount += 1;
    }
  }
  return summary;
}

/**
 * Completed downloads the user has already played on this phone (play
 * history: same/later episode of the show, or the movie itself). These are
 * only ever *suggested* for deletion with explicit confirmation — nothing
 * is removed silently.
 */
export function watchedDownloads(
  items: OfflineDownload[],
  history: PlayHistory,
): OfflineDownload[] {
  return items.filter((item) => {
    if (item.status !== "completed" || item.tmdbId <= 0) return false;
    if (item.type === "movie") {
      return Boolean(history.movies[`movie:${item.tmdbId}`]);
    }
    const played = history.episodes[`tmdb:${item.tmdbId}`];
    if (!played) return false;
    if (played.season !== item.season) return played.season > item.season;
    return played.episode >= item.episode;
  });
}
