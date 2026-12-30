/**
 * Showcase / suggestions / suggested-movies sections of the radar home,
 * split out of RadarPage.tsx (v1.30). Purely presentational: the page owns
 * data fetching and passes everything in. No behaviour change.
 */

import { Link } from "react-router-dom";
import { MovieCard } from "../../components/MovieCard";
import { Poster } from "../../components/Poster";
import { Button, SectionHeader } from "../../components/ui";
import type { FeaturedSuggestion } from "../../lib/featured";
import type { ShowcaseItem } from "../../lib/showcase";
import type { Movie } from "../../types";

export function RadarShowcaseSections({
  showcase,
  suggestions,
  radarMovies,
  favoriteMovieIds,
  onDismissSuggestion,
  onToggleMovieFavorite,
}: {
  showcase: ShowcaseItem[];
  suggestions: FeaturedSuggestion[];
  radarMovies: Movie[];
  favoriteMovieIds: Set<number>;
  onDismissSuggestion: (key: string) => void;
  onToggleMovieFavorite: (movieId: number) => void;
}) {
  return (
    <>
      {showcase.length > 0 && (
        <section>
          <SectionHeader
            className="mb-3"
            title="جدید و محبوب در سایت"
            description="بهروزرسانی هر ۶ ساعت از صفحهٔ اصلی سایت"
          />
          <div className="sr-hide-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1">
            {showcase.map((item) => (
              <a
                key={item.url}
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                className="relative w-[120px] shrink-0"
              >
                <div className="overflow-hidden rounded-card border border-edge/10 bg-panel/80 shadow-card">
                  <img
                    src={item.posterUrl}
                    alt={item.title}
                    loading="lazy"
                    className="aspect-[2/3] w-full object-cover"
                  />
                </div>
                <p className="mt-1 line-clamp-2 text-center text-micro text-muted">{item.title}</p>
              </a>
            ))}
          </div>
        </section>
      )}

      {suggestions.length > 0 && (
        <section>
          <SectionHeader
            className="mb-3"
            title="پیشنهاد رادار"
            description="بر اساس ستاره‌ها و سلیقهٔ تو، فقط روی همین دستگاه"
          />
          <div className="space-y-2">
            {suggestions.map(({ show, reasons }) => (
              <div
                key={`${show.source ?? "tmdb"}:${show.id}`}
                className="flex flex-wrap items-center gap-3 rounded-card border border-edge/10 bg-panel/70 p-3"
              >
                <Link to={`/tv/${show.id}`} className="sr-no-tap shrink-0">
                  <Poster show={show} className="h-[54px] w-[38px]" rounded="rounded-lg" />
                </Link>
                <Link to={`/tv/${show.id}`} className="min-w-0 flex-1 truncate text-copy hover:text-brand">
                  {show.title}
                </Link>
                <span className="rounded-full bg-white/6 px-2.5 py-1 text-caption text-ink-200">
                  {reasons[0] ?? "پیشنهاد محلی"}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => onDismissSuggestion(`${show.source ?? "tmdb"}:${show.id}`)}
                >
                  خبر ندارم
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {radarMovies.length > 0 && (
        <section>
          <SectionHeader
            className="mb-3"
            title="فیلمهای پیشنهادی"
            description="گیشهٔ خوب یا کیفیت دیجیتال آمده، با امتیاز بالا"
          />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {radarMovies.map((movie) => (
              <MovieCard
                key={movie.id}
                movie={movie}
                tab="quality"
                favorite={favoriteMovieIds.has(movie.id)}
                onToggleFavorite={(item) => onToggleMovieFavorite(item.id)}
              />
            ))}
          </div>
        </section>
      )}

    </>
  );
}
