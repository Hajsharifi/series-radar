import { beforeEach, describe, expect, it } from "vitest";
import { STORAGE_KEYS } from "../storage-keys";
import {
  dismissContinueCard,
  episodePlayKey,
  loadPlayHistory,
  normalizePlayHistory,
  recordEpisodePlay,
  recordMoviePlay,
  visiblePlayedEpisodes,
  visiblePlayedMovies,
} from "../play-history";

class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

let store: MemoryStorage;

beforeEach(() => {
  store = new MemoryStorage();
  Object.defineProperty(globalThis, "localStorage", { value: store, configurable: true });
  Object.defineProperty(globalThis, "window", {
    value: new EventTarget(),
    configurable: true,
  });
});

describe("play history storage / migration", () => {
  it("starts empty and survives corrupt or legacy payloads", () => {
    expect(loadPlayHistory().episodes).toEqual({});
    store.setItem(STORAGE_KEYS.playHistory, "{broken json");
    expect(loadPlayHistory().episodes).toEqual({});
    expect(normalizePlayHistory(null).version).toBe(1);
    expect(normalizePlayHistory([1, 2]).episodes).toEqual({});
    expect(normalizePlayHistory("nope").movies).toEqual({});
  });

  it("keeps valid entries and drops broken siblings", () => {
    const history = normalizePlayHistory({
      version: 1,
      episodes: {
        "tmdb:7": {
          showId: 7, title: "سریال", season: 2, episode: 3,
          playedAt: "2026-12-27T10:00:00.000Z", via: "download",
        },
        "tmdb:8": { showId: 8, title: "", season: 0, episode: 1, playedAt: "x" },
        junk: "nope",
      },
      movies: {
        "movie:9": { movieId: 9, title: "فیلم", playedAt: "2026-12-26T10:00:00.000Z" },
      },
      dismissed: { "tmdb:7": "2026-12-27T11:00:00.000Z", bad: 42 },
    });
    expect(Object.keys(history.episodes)).toEqual(["tmdb:7"]);
    expect(history.episodes["tmdb:7"].via).toBe("download");
    expect(Object.keys(history.movies)).toEqual(["movie:9"]);
    expect(history.dismissed).toEqual({ "tmdb:7": "2026-12-27T11:00:00.000Z" });
  });
});

describe("recording plays", () => {
  it("newest play per series wins and rows sort by recency", () => {
    recordEpisodePlay({
      showId: 7, title: "الف", season: 2, episode: 3,
      playedAt: "2026-12-27T10:00:00.000Z", via: "stream",
    });
    recordEpisodePlay({
      showId: 8, title: "ب", season: 1, episode: 1,
      playedAt: "2026-12-27T12:00:00.000Z", via: "download",
    });
    recordEpisodePlay({
      showId: 7, title: "الف", season: 2, episode: 4,
      playedAt: "2026-12-27T13:00:00.000Z", via: "stream",
    });
    const visible = visiblePlayedEpisodes(loadPlayHistory());
    expect(visible.map((entry) => entry.showId)).toEqual([7, 8]);
    expect(visible[0].episode).toBe(4);
    // Persisted under the canonical personal key.
    expect(store.getItem(STORAGE_KEYS.playHistory)).toContain('"tmdb:7"');
  });

  it("ignores invalid plays", () => {
    recordEpisodePlay({ showId: 0, title: "x", season: 1, episode: 1, via: "stream" });
    recordEpisodePlay({ showId: 7, title: "x", season: 0, episode: 1, via: "stream" });
    expect(loadPlayHistory().episodes).toEqual({});
  });

  it("dismissal hides the card until the title is played again", () => {
    recordEpisodePlay({
      showId: 7, title: "الف", season: 2, episode: 3,
      playedAt: "2026-12-27T10:00:00.000Z", via: "stream",
    });
    dismissContinueCard(episodePlayKey(7));
    expect(visiblePlayedEpisodes(loadPlayHistory())).toEqual([]);
    // History itself is kept, only the card is hidden.
    expect(loadPlayHistory().episodes["tmdb:7"].episode).toBe(3);
    recordEpisodePlay({
      showId: 7, title: "الف", season: 2, episode: 4,
      playedAt: new Date(Date.now() + 60_000).toISOString(), via: "stream",
    });
    expect(visiblePlayedEpisodes(loadPlayHistory())).toHaveLength(1);
  });

  it("movies are tracked separately for re-play", () => {
    recordMoviePlay({
      movieId: 9, title: "فیلم", playedAt: "2026-12-27T10:00:00.000Z", via: "stream",
    });
    expect(visiblePlayedMovies(loadPlayHistory()).map((entry) => entry.movieId)).toEqual([9]);
    expect(visiblePlayedEpisodes(loadPlayHistory())).toEqual([]);
  });
});
