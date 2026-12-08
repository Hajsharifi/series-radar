import type { Movie, Show } from "../types";
import { movieStage } from "./movies";

export type MyRadarKind = "series" | "movie";

export interface MyRadarRow {
  key: string;
  kind: MyRadarKind;
  id: number;
  title: string;
  subtitle: string;
  /** The single thing the user should do next, in plain Persian. */
  action: string;
  path: string;
  watched: number;
  /** ISO day when the next event is known, for the .ics export. */
  day?: string;
  /** TMDB poster path, when the title is in the live catalog. */
  poster?: string | null;
}

interface FavoriteLike {
  showId: number;
  source?: string;
}

interface MovieRef {
  movieId: number;
}

export interface MyRadarInput {
  favorites: FavoriteLike[];
  shows: Show[];
  movies: Movie[];
  movieFavorites: MovieRef[];
  trackedMovies: MovieRef[];
  episodeTracking: Record<string, number[]>;
  today: string;
}

function nextActionForShow(show: Show | undefined, watched: number): string {
  const next = show?.nextEpisode;
  if (next?.airdate) return `قسمت بعدی: ${next.airdate}`;
  if (watched > 0) return `${watched} قسمت دیده شده`;
  return "تاریخ اعلام نشده";
}

function nextActionForMovie(movie: Movie | undefined, today: string): string {
  if (!movie) return "تاریخ نامشخص";
  switch (movieStage(movie, today)) {
    case "available":
      return "کیفیت منتشر شد";
    case "quality":
      return "منتظر کیفیت خوب";
    case "upcoming":
      return movie.theatricalDate ?? movie.releaseDate
        ? `به‌زودی: ${movie.theatricalDate ?? movie.releaseDate}`
        : "به‌زودی";
    case "expired":
      return "پایان پیگیری";
    default:
      return "تاریخ نامشخص";
  }
}

/**
 * One row per tracked title — nothing that the user starred may be invisible.
 * Pure so the merge/dedupe rules are testable without a DOM.
 */
export function buildMyRadarRows(input: MyRadarInput): MyRadarRow[] {
  const { favorites, shows, movies, movieFavorites, trackedMovies, episodeTracking, today } = input;
  const showById = new Map(shows.map((show) => [show.id, show]));
  const movieById = new Map(movies.map((movie) => [movie.id, movie]));

  const rows: MyRadarRow[] = [];
  const seen = new Set<string>();

  for (const favorite of favorites) {
    const source = favorite.source === "tvmaze" ? "tvmaze" : "tmdb";
    const key = `series:${source}:${favorite.showId}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const show = showById.get(favorite.showId);
    const watched = (episodeTracking[`tmdb:${favorite.showId}`] ?? []).length;
    rows.push({
      key,
      kind: "series",
      id: favorite.showId,
      title: show?.title ?? `سریال ${favorite.showId}`,
      subtitle: show?.network ?? show?.genres?.[0] ?? "سریال",
      action: nextActionForShow(show, watched),
      path: `/tv/${favorite.showId}`,
      watched,
      day: show?.nextEpisode?.airdate ?? undefined,
      poster: show?.posterPath ?? null,
    });
  }

  const movieIds = new Set<number>();
  for (const item of movieFavorites) movieIds.add(item.movieId);
  for (const item of trackedMovies) movieIds.add(item.movieId);

  for (const movieId of movieIds) {
    const key = `movie:${movieId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const movie = movieById.get(movieId);
    rows.push({
      key,
      kind: "movie",
      id: movieId,
      title: movie?.title ?? `فیلم ${movieId}`,
      subtitle: movie?.genres?.[0] ?? "فیلم",
      action: nextActionForMovie(movie, today),
      path: `/movie/${movieId}`,
      watched: 0,
      day: movie?.digitalDate ?? movie?.theatricalDate ?? movie?.releaseDate ?? undefined,
      poster: movie?.posterPath ?? null,
    });
  }

  return rows.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "series" ? -1 : 1;
    return a.title.localeCompare(b.title, "fa");
  });
}
