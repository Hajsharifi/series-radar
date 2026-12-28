import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Check, Play, X } from "lucide-react";
import { Poster } from "./Poster";
import { SectionHeader } from "./ui";
import {
  episodeCode,
  episodeLabelFa,
  fetchCalendar,
  nextEpisodeToWatch,
  relativeDayLabel,
  shiftDay,
  tehranToday,
  type CalendarShow,
} from "../lib/calendar";
import { jalaliFromDay, toPersianDigits } from "../lib/date";
import {
  dismissContinueCard,
  episodePlayKey,
  formatPositionFa,
  loadPlayHistory,
  moviePlayKey,
  subscribePlayHistory,
  visiblePlayedEpisodes,
  visiblePlayedMovies,
  type PlayedEpisode,
  type PlayedMovie,
} from "../lib/play-history";
import { useEpisodeTracking } from "../hooks/useEpisodeTracking";
import type { Show } from "../types";

/**
 * «ادامه تماشا»: built only from explicit play signals recorded by the app
 * (direct play, torrent open, offline play). MX Player's position cannot be
 * read back, so for that path the card offers the next aired episode after
 * the last one played. The internal player reports its real position, so
 * its cards honestly show «ادامه از ۲۳:۴۵» with a progress bar.
 */
export function ContinueWatching() {
  const [history, setHistory] = useState(() => loadPlayHistory());
  const tracking = useEpisodeTracking();

  useEffect(() => subscribePlayHistory(() => setHistory(loadPlayHistory())), []);

  const episodes = useMemo(() => visiblePlayedEpisodes(history).slice(0, 12), [history]);
  const movies = useMemo(() => visiblePlayedMovies(history).slice(0, 6), [history]);

  // Nothing played yet: render nothing (and never touch the query layer).
  if (episodes.length === 0 && movies.length === 0) return null;
  return (
    <ContinueWatchingRow episodes={episodes} movies={movies} tracking={tracking} />
  );
}

function ContinueWatchingRow({
  episodes,
  movies,
  tracking,
}: {
  episodes: PlayedEpisode[];
  movies: PlayedMovie[];
  tracking: ReturnType<typeof useEpisodeTracking>;
}) {
  const today = tehranToday();
  const ids = episodes.map((entry) => entry.showId);
  // The last-played season (full list) plus the following one, so the next
  // episode is found even across a season boundary.
  const extra = episodes.flatMap((entry) => [
    `${entry.showId}:${entry.season}`,
    `${entry.showId}:${entry.season + 1}`,
  ]);
  const query = useQuery({
    queryKey: ["continueWatching", ids.join(","), extra.join(","), today],
    queryFn: () => fetchCalendar(ids, shiftDay(today, -13), shiftDay(today, 13), extra),
    enabled: ids.length > 0,
    staleTime: 30 * 60 * 1000,
    gcTime: 6 * 60 * 60 * 1000,
    retry: 1,
  });
  const showsById = useMemo(() => {
    const map = new Map<number, CalendarShow>();
    for (const show of query.data?.shows ?? []) map.set(show.id, show);
    return map;
  }, [query.data]);

  return (
    <section>
      <SectionHeader
        className="mb-3"
        title="ادامه تماشا"
        description="بر اساس آخرین قسمتی که از داخل اپ پخش کردی؛ پخش داخلی موقعیت دقیق را نگه می‌دارد، MX Player نه"
      />
      <div className="space-y-2">
        {episodes.map((entry) => (
          <EpisodeCard
            key={episodePlayKey(entry.showId)}
            entry={entry}
            show={showsById.get(entry.showId)}
            loading={query.isLoading}
            today={today}
            watchedIds={new Set(tracking.getWatched("tmdb", entry.showId))}
            onToggleWatched={(episodeId) =>
              tracking.toggleWatched("tmdb", entry.showId, episodeId)
            }
          />
        ))}
        {movies.map((entry) => (
          <MovieCardRow key={moviePlayKey(entry.movieId)} entry={entry} />
        ))}
      </div>
    </section>
  );
}

function posterShow(
  id: number,
  title: string,
  posterPath?: string | null,
  posterOriginal?: string | null,
): Show {
  return {
    id,
    title,
    posterPath: posterPath ?? null,
    posterOriginal: posterOriginal ?? posterPath ?? null,
    category: "returning",
    source: "tmdb",
  } as Show;
}

function EpisodeCard({
  entry,
  show,
  loading,
  today,
  watchedIds,
  onToggleWatched,
}: {
  entry: PlayedEpisode;
  show?: CalendarShow;
  loading: boolean;
  today: string;
  watchedIds: ReadonlySet<number>;
  onToggleWatched: (episodeId: number) => void;
}) {
  const result = nextEpisodeToWatch(show, entry, watchedIds, today);
  const title = show?.title || entry.title;
  const next = result.next;
  const lastPlayedEpisode = show?.episodes.find(
    (episode) => episode.season === entry.season && episode.number === entry.episode,
  );
  const lastPlayedWatched = Boolean(
    lastPlayedEpisode?.id && watchedIds.has(lastPlayedEpisode.id),
  );
  const progress =
    result.airedInSeason > 0
      ? Math.min(100, Math.round((result.playedInSeason / result.airedInSeason) * 100))
      : 0;

  return (
    <article className="relative overflow-hidden rounded-card border border-edge/10 bg-panel/80">
      <div className="flex items-center gap-3 p-3">
        <Link to={`/tv/${entry.showId}`} className="sr-no-tap shrink-0">
          <Poster
            show={posterShow(
              entry.showId,
              title,
              show?.posterPath ?? entry.posterPath,
              show?.backdropPath ?? entry.posterOriginal,
            )}
            className="h-16 w-12 rounded-control"
            rounded="rounded-control"
          />
        </Link>
        <div className="min-w-0 flex-1">
          <p className="line-clamp-1 text-sm font-semibold text-white" dir="auto">
            {title}
          </p>
          <p className="mt-0.5 text-caption text-ink-300">
            آخرین پخش: {episodeLabelFa(entry.season, entry.episode)}
            <span className="mx-1 text-muted" dir="ltr">
              {episodeCode(entry.season, entry.episode)}
            </span>
          </p>
          {entry.positionMs ? (
            <p className="mt-0.5 text-caption font-medium text-emerald-300">
              ادامه از {formatPositionFa(entry.positionMs)}
              {entry.durationMs
                ? ` از ${formatPositionFa(entry.durationMs)}`
                : ""}{" "}
              (پخش داخلی)
            </p>
          ) : null}
          {entry.positionMs && entry.durationMs ? (
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all"
                style={{
                  width: `${Math.min(100, Math.round((entry.positionMs / entry.durationMs) * 100))}%`,
                }}
              />
            </div>
          ) : null}
          {loading && !show ? (
            <p className="mt-0.5 text-caption text-muted">در حال بررسی قسمت بعد…</p>
          ) : next ? (
            <p className="mt-0.5 text-caption font-medium text-sky-300">
              قسمت بعد: {episodeLabelFa(next.season, next.number)}
              {next.name ? <span dir="auto"> · {next.name}</span> : null}
            </p>
          ) : result.caughtUp ? (
            <p className="mt-0.5 text-caption font-medium text-emerald-300">
              به‌روز هستی
              {result.upcoming?.airdate
                ? ` · قسمت بعد ${relativeDayLabel(result.upcoming.airdate, today)} (${jalaliFromDay(result.upcoming.airdate)})`
                : ""}
            </p>
          ) : (
            <p className="mt-0.5 text-caption text-muted">
              قسمت بعد مشخص نشد؛ از صفحهٔ سریال ادامه بده.
            </p>
          )}
          {result.airedInSeason > 0 && (
            <div className="mt-1.5">
              <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-sky-400 transition-all"
                  style={{ width: `${progress}%` }}
                />
              </div>
              <p className="mt-1 text-micro text-muted">
                فصل {toPersianDigits(result.progressSeason)}: تا قسمت{" "}
                {toPersianDigits(result.playedInSeason)} از{" "}
                {toPersianDigits(result.airedInSeason)} قسمت پخش‌شده
                {result.watchedInSeason > 0
                  ? ` · ${toPersianDigits(result.watchedInSeason)} قسمت علامت دیده‌شده دارد`
                  : ""}
              </p>
            </div>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-2">
            {entry.positionMs ? (
              <Link
                to={`/tv/${entry.showId}?season=${entry.season}&episode=${entry.episode}&sources=1`}
                className="sr-no-tap flex items-center gap-1.5 rounded-xl bg-emerald-400/15 px-3 py-1.5 text-caption font-semibold text-emerald-200"
              >
                <Play className="h-3.5 w-3.5" fill="currentColor" strokeWidth={0} />
                ادامهٔ همین قسمت
              </Link>
            ) : null}
            {next ? (
              <Link
                to={`/tv/${entry.showId}?season=${next.season}&episode=${next.number}&sources=1`}
                className="sr-no-tap flex items-center gap-1.5 rounded-xl bg-sky-400/15 px-3 py-1.5 text-caption font-semibold text-sky-200"
              >
                <Play className="h-3.5 w-3.5" fill="currentColor" strokeWidth={0} />
                پخش قسمت بعد
              </Link>
            ) : (
              <Link
                to={`/tv/${entry.showId}`}
                className="sr-no-tap rounded-xl bg-white/8 px-3 py-1.5 text-caption font-semibold text-white"
              >
                صفحهٔ سریال
              </Link>
            )}
            {lastPlayedEpisode?.id ? (
              <button
                type="button"
                aria-pressed={lastPlayedWatched}
                onClick={() => onToggleWatched(lastPlayedEpisode.id!)}
                className={`sr-no-tap flex items-center gap-1 rounded-xl px-3 py-1.5 text-caption font-medium ${
                  lastPlayedWatched
                    ? "bg-emerald-400/15 text-emerald-200"
                    : "bg-white/8 text-ink-200"
                }`}
              >
                <Check className="h-3.5 w-3.5" strokeWidth={2} />
                {lastPlayedWatched ? "دیده شد" : "قسمت قبلی را دیدم"}
              </button>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          aria-label={`حذف ${title} از ادامه تماشا`}
          onClick={() => dismissContinueCard(episodePlayKey(entry.showId))}
          className="sr-no-tap shrink-0 rounded-lg p-1.5 text-muted hover:bg-white/6 hover:text-white"
        >
          <X className="h-4 w-4" strokeWidth={1.8} />
        </button>
      </div>
    </article>
  );
}

function MovieCardRow({ entry }: { entry: PlayedMovie }) {
  return (
    <article className="relative overflow-hidden rounded-card border border-edge/10 bg-panel/80">
      <div className="flex items-center gap-3 p-3">
        <Link to={`/movie/${entry.movieId}`} className="sr-no-tap shrink-0">
          <Poster
            show={posterShow(entry.movieId, entry.title, entry.posterPath, entry.posterOriginal)}
            className="h-16 w-12 rounded-control"
            rounded="rounded-control"
          />
        </Link>
        <div className="min-w-0 flex-1">
          <p className="line-clamp-1 text-sm font-semibold text-white" dir="auto">
            {entry.title}
          </p>
          <p className="mt-0.5 text-caption text-ink-300">
            {entry.positionMs
              ? `فیلم · ادامه از ${formatPositionFa(entry.positionMs)} (پخش داخلی)`
              : "فیلم · اخیراً پخش شده"}
          </p>
          {entry.positionMs && entry.durationMs ? (
            <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all"
                style={{
                  width: `${Math.min(100, Math.round((entry.positionMs / entry.durationMs) * 100))}%`,
                }}
              />
            </div>
          ) : null}
          <div className="mt-2">
            <Link
              to={`/movie/${entry.movieId}?sources=1`}
              className="sr-no-tap inline-flex items-center gap-1.5 rounded-xl bg-sky-400/15 px-3 py-1.5 text-caption font-semibold text-sky-200"
            >
              <Play className="h-3.5 w-3.5" fill="currentColor" strokeWidth={0} />
              {entry.positionMs ? "ادامهٔ پخش" : "پخش دوباره"}
            </Link>
          </div>
        </div>
        <button
          type="button"
          aria-label={`حذف ${entry.title} از ادامه تماشا`}
          onClick={() => dismissContinueCard(moviePlayKey(entry.movieId))}
          className="sr-no-tap shrink-0 rounded-lg p-1.5 text-muted hover:bg-white/6 hover:text-white"
        >
          <X className="h-4 w-4" strokeWidth={1.8} />
        </button>
      </div>
    </article>
  );
}
