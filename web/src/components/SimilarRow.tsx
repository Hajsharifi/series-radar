import { Link } from "react-router-dom";
import { Star } from "lucide-react";
import { Poster } from "./Poster";
import { AvailabilityBadgeRow } from "./AvailabilityBadges";
import { toPersianDigits } from "../lib/date";

export interface SimilarItem {
  id: number;
  title: string;
  originalTitle?: string | null;
  posterPath?: string | null;
  backdropPath?: string | null;
  rating?: number | null;
  releaseDate?: string | null;
  firstAirDate?: string | null;
}

/**
 * «شبیه این» row for movie/series detail pages (TMDB recommendations,
 * server-cached). Cards carry the same dub/sub badges as list cards and
 * open the title's detail page. Renders nothing when there is nothing
 * similar — an empty row must never take space on the detail page.
 */
export function SimilarRow({
  type,
  items,
}: {
  type: "movie" | "tv";
  items: SimilarItem[];
}) {
  const visible = items.filter((item) => item.id && item.title);
  if (!visible.length) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-title text-white">شبیه این</h2>
      <div className="sr-hide-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1">
        {visible.map((item) => {
          const year = (item.releaseDate || item.firstAirDate || "").slice(0, 4);
          return (
            <Link
              key={item.id}
              to={type === "tv" ? `/tv/${item.id}` : `/movie/${item.id}`}
              className="sr-no-tap w-[120px] shrink-0"
            >
              <Poster
                show={{
                  id: item.id,
                  title: item.title,
                  posterPath: item.posterPath,
                  posterOriginal: item.backdropPath,
                  category: "returning",
                  source: "tmdb",
                }}
                className="aspect-[2/3] w-full"
              />
              <p className="mt-1 line-clamp-2 text-caption font-semibold text-white" dir="auto">
                {item.title}
              </p>
              {item.originalTitle && item.originalTitle !== item.title && (
                <p className="truncate text-micro text-muted" dir="auto">
                  {item.originalTitle}
                </p>
              )}
              <AvailabilityBadgeRow type={type} id={item.id} />
              <p className="flex items-center gap-2 text-micro text-muted">
                {typeof item.rating === "number" && item.rating > 0 && (
                  <span className="inline-flex items-center gap-0.5 font-bold text-brand">
                    <Star className="h-3 w-3" fill="currentColor" strokeWidth={0} />
                    {toPersianDigits(item.rating.toFixed(1))}
                  </span>
                )}
                {year && <span className="tabular-nums">{toPersianDigits(year)}</span>}
              </p>
            </Link>
          );
        })}
      </div>
    </section>
  );
}
