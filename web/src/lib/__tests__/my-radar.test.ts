import { describe, expect, it } from "vitest";
import { buildMyRadarRows } from "../my-radar";
import type { Movie, Show } from "../../types";

const show = {
  id: 10,
  title: "نمایش تست",
  category: "returning",
  network: "شبکه",
  nextEpisode: { airdate: "2026-12-20" },
} as Show;

const movie = {
  id: 20,
  title: "فیلم تست",
  releaseDate: "2026-01-01",
  theatricalDate: "2026-01-01",
  digitalDate: "2026-02-01",
} as Movie;

describe("buildMyRadarRows", () => {
  it("keeps a starred series visible even when it is not in the schedule", () => {
    const rows = buildMyRadarRows({
      favorites: [{ showId: 999, source: "tmdb" }],
      shows: [],
      movies: [],
      movieFavorites: [],
      trackedMovies: [],
      episodeTracking: {},
      today: "2026-12-08",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].title).toBe("سریال 999");
    expect(rows[0].action).toBe("تاریخ اعلام نشده");
    expect(rows[0].path).toBe("/tv/999");
  });

  it("reports the next episode and the watched count", () => {
    const rows = buildMyRadarRows({
      favorites: [{ showId: 10, source: "tmdb" }],
      shows: [show],
      movies: [],
      movieFavorites: [],
      trackedMovies: [],
      episodeTracking: { "tmdb:10": [1, 2, 3] },
      today: "2026-12-08",
    });
    expect(rows[0].action).toBe("قسمت بعدی: 2026-12-20");
    expect(rows[0].watched).toBe(3);
  });

  it("merges the two movie-tracking stores without duplicating a title", () => {
    const rows = buildMyRadarRows({
      favorites: [],
      shows: [],
      movies: [movie],
      movieFavorites: [{ movieId: 20 }],
      trackedMovies: [{ movieId: 20 }],
      episodeTracking: {},
      today: "2026-12-08",
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].kind).toBe("movie");
    expect(rows[0].action).toBe("کیفیت منتشر شد");
  });

  it("keeps a movie that the catalog no longer lists", () => {
    const rows = buildMyRadarRows({
      favorites: [],
      shows: [],
      movies: [],
      movieFavorites: [{ movieId: 77 }],
      trackedMovies: [],
      episodeTracking: {},
      today: "2026-12-08",
    });
    expect(rows[0].title).toBe("فیلم 77");
    expect(rows[0].action).toBe("تاریخ نامشخص");
  });
});
