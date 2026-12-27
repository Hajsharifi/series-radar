import { useEffect, useSyncExternalStore } from "react";
import { apiUrl } from "./api";

/**
 * Dub/sub availability for title cards, fetched in batches.
 *
 * Every card asks this store for its own title; the store debounces and
 * dedupes those asks into one /api/availability request per screen (chunked
 * at 12, so the first cards badge first), caches answers in memory + localStorage, and never lets a failure
 * break a list — an unknown title simply shows no badge.
 */

export type AvailabilityMediaType = "movie" | "tv";

export interface LatestEpisodeAvailability {
  season: number;
  episode: number;
  airDate: string | null;
  dub: boolean;
  sub: boolean;
}

export interface Availability {
  dub: boolean;
  sub: boolean;
  latestEpisode: LatestEpisodeAvailability | null;
  checkedAt: string;
}

interface CacheEntry {
  /** null = last check failed; retry after the short error TTL. */
  value: Availability | null;
  at: number;
}

const STORAGE_KEY = "sr-availability-v1";
const FRESH_MS = 3 * 60 * 60 * 1000;
const ERROR_RETRY_MS = 5 * 60 * 1000;
const DEBOUNCE_MS = 200;
const CHUNK = 12;
const MAX_PERSISTED = 500;

const cache = new Map<string, CacheEntry>();
const queue = new Set<string>();
const inFlight = new Set<string>();
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let hydrated = false;

export function availabilityKey(type: AvailabilityMediaType, id: number): string {
  return `${type}:${id}`;
}

function hydrate(): void {
  if (hydrated) return;
  hydrated = true;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, CacheEntry>;
    const now = Date.now();
    for (const [key, entry] of Object.entries(parsed)) {
      if (entry && entry.value && now - entry.at < 24 * 60 * 60 * 1000) {
        cache.set(key, entry);
      }
    }
  } catch {
    /* a broken cache must never break the lists */
  }
}

function persist(): void {
  try {
    const entries = [...cache.entries()]
      .filter(([, entry]) => entry.value)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_PERSISTED);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* storage full/unavailable: memory cache still works */
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

function isFresh(entry: CacheEntry | undefined): boolean {
  if (!entry) return false;
  const age = Date.now() - entry.at;
  return entry.value ? age < FRESH_MS : age < ERROR_RETRY_MS;
}

async function flush(): Promise<void> {
  timer = null;
  const keys = [...queue].filter((key) => !inFlight.has(key) && !isFresh(cache.get(key)));
  queue.clear();
  for (let start = 0; start < keys.length; start += CHUNK) {
    const chunk = keys.slice(start, start + CHUNK);
    chunk.forEach((key) => inFlight.add(key));
    try {
      const response = await fetch(
        apiUrl(`/api/availability?items=${encodeURIComponent(chunk.join(","))}`),
      );
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as {
        items?: Array<{
          type: AvailabilityMediaType;
          tmdbId: number;
          status: string;
          dub: boolean;
          sub: boolean;
          latestEpisode: LatestEpisodeAvailability | null;
          checkedAt: string;
        }>;
      };
      const answered = new Set<string>();
      for (const item of data.items ?? []) {
        const key = availabilityKey(item.type, item.tmdbId);
        answered.add(key);
        cache.set(key, {
          value:
            item.status === "ok"
              ? {
                  dub: Boolean(item.dub),
                  sub: Boolean(item.sub),
                  latestEpisode: item.latestEpisode ?? null,
                  checkedAt: item.checkedAt,
                }
              : null,
          at: Date.now(),
        });
      }
      for (const key of chunk) {
        if (!answered.has(key)) cache.set(key, { value: null, at: Date.now() });
      }
    } catch {
      for (const key of chunk) cache.set(key, { value: null, at: Date.now() });
    } finally {
      chunk.forEach((key) => inFlight.delete(key));
    }
    persist();
    emit();
  }
}

/** Ask for one title; the actual request is batched with its neighbours. */
export function requestAvailability(type: AvailabilityMediaType, id: number): void {
  if (!id || id <= 0) return;
  hydrate();
  const key = availabilityKey(type, id);
  if (isFresh(cache.get(key)) || inFlight.has(key) || queue.has(key)) return;
  queue.add(key);
  if (timer === null) timer = setTimeout(() => void flush(), DEBOUNCE_MS);
}

export function peekAvailability(
  type: AvailabilityMediaType,
  id: number,
): Availability | undefined {
  hydrate();
  return cache.get(availabilityKey(type, id))?.value ?? undefined;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Badge data for one card; undefined while unknown or unavailable. */
export function useAvailability(
  type: AvailabilityMediaType,
  id: number,
  enabled = true,
): Availability | undefined {
  useEffect(() => {
    if (enabled) requestAvailability(type, id);
  }, [type, id, enabled]);
  return useSyncExternalStore(
    subscribe,
    () => (enabled ? peekAvailability(type, id) : undefined),
    () => undefined,
  );
}

/** Test seam: clear every cache/queue so cases cannot leak into each other. */
export function resetAvailabilityForTests(): void {
  cache.clear();
  queue.clear();
  inFlight.clear();
  hydrated = true;
  if (timer !== null) clearTimeout(timer);
  timer = null;
}
