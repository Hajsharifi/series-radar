import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Shuffle, Star, X } from "lucide-react";
import { Poster } from "./Poster";
import { AvailabilityBadgeRow } from "./AvailabilityBadges";
import { SectionHeader } from "./ui";
import { toPersianDigits } from "../lib/date";
import { getSettings, subscribeSettings } from "../lib/settings";
import {
  collectTasteSignals,
  dismissRecommendation,
  loadTasteStore,
  subscribeTasteStore,
  tasteKey,
  useRecommendations,
} from "../lib/taste";

/**
 * «پیشنهاد برای تو» home row (Stage 6).
 *
 * Seeds come from the device's own stars/watched/play history; ranking is
 * server-assisted because local stores keep ids, not genres. Cold start
 * shows popular titles with an honest hint instead of fake personalization.
 * Any failure renders nothing — the home screen must never break for this.
 */
export function RecommendationsRow() {
  const [page, setPage] = useState(1);
  const [storeVersion, setStoreVersion] = useState(0);
  const [enabled, setEnabled] = useState(() => getSettings().personalizationEnabled);

  useEffect(
    () =>
      subscribeTasteStore(() => setStoreVersion((version) => version + 1)),
    [],
  );
  useEffect(
    () =>
      subscribeSettings(() =>
        setEnabled(getSettings().personalizationEnabled),
      ),
    [],
  );
  // Stars/watched/play changes re-seed the row without a reload.
  useEffect(() => {
    const bump = () => setStoreVersion((version) => version + 1);
    const events = [
      "sr-favorites-changed",
      "sr-movie-favorites-changed",
      "sr-play-history-changed",
      "sr-episode-tracking-changed",
    ];
    events.forEach((event) => window.addEventListener(event, bump));
    return () => events.forEach((event) => window.removeEventListener(event, bump));
  }, []);

  // storeVersion invalidates on every local-store change above; reading
  // the stores during render is cheap and always current.
  void storeVersion;
  const signals = collectTasteSignals(loadTasteStore());
  const query = useRecommendations(signals, page, enabled);

  if (!enabled) return null;
  const items = query.data?.items ?? [];
  if (query.isError || (!query.isLoading && items.length === 0)) return null;

  const profile = query.data?.profile;
  const coldStart = query.data?.coldStart ?? signals.coldStart;
  const topGenres = profile?.topGenres.slice(0, 3).map((genre) => genre.labelFa) ?? [];
  const description = coldStart
    ? "فعلاً محبوب‌ترین‌ها؛ چند عنوان را ستاره کن تا پیشنهادها شخصی شوند"
    : topGenres.length
      ? `بر اساس ستاره‌ها و تماشاهایت: ${topGenres.join("، ")}`
      : "بر اساس ستاره‌ها و تماشاهایت";

  return (
    <section>
      <SectionHeader
        className="mb-3"
        title="پیشنهاد برای تو"
        description={description}
        action={
          <button
            type="button"
            aria-label="پیشنهادهای دیگر"
            title="پیشنهادهای دیگر"
            onClick={() => setPage((current) => (current >= 5 ? 1 : current + 1))}
            className="sr-no-tap inline-flex min-h-9 items-center gap-1.5 rounded-control border border-edge/15 bg-white/5 px-3 text-caption font-semibold text-copy active:bg-white/10"
          >
            <Shuffle className="h-3.5 w-3.5" />
            تازه کن
          </button>
        }
      />
      {query.isLoading ? (
        <div className="sr-hide-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1" aria-hidden>
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="w-[136px] shrink-0">
              <div className="aspect-[2/3] w-full animate-pulse rounded-card bg-white/6" />
              <div className="mt-2 h-3 w-3/4 animate-pulse rounded bg-white/6" />
            </div>
          ))}
        </div>
      ) : (
        <div className="sr-hide-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1">
          {items.map((item) => {
            const year = (item.releaseDate || item.firstAirDate || "").slice(0, 4);
            return (
              <article key={tasteKey(item.mediaType, item.id)} className="w-[136px] shrink-0">
                <div className="relative">
                  <Link
                    to={item.mediaType === "tv" ? `/tv/${item.id}` : `/movie/${item.id}`}
                    className="sr-no-tap block"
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
                  </Link>
                  <button
                    type="button"
                    aria-label={`علاقه ندارم: ${item.title}`}
                    title="علاقه ندارم"
                    onClick={() => dismissRecommendation(item.mediaType, item.id)}
                    className="sr-no-tap absolute start-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-white/90 backdrop-blur active:bg-black/75"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <Link
                  to={item.mediaType === "tv" ? `/tv/${item.id}` : `/movie/${item.id}`}
                  className="mt-1 line-clamp-2 block text-caption font-semibold text-white"
                  dir="auto"
                >
                  {item.title}
                </Link>
                <AvailabilityBadgeRow type={item.mediaType} id={item.id} />
                <p className="flex items-center gap-2 text-micro text-muted">
                  <span>{item.mediaType === "tv" ? "سریال" : "فیلم"}</span>
                  {typeof item.rating === "number" && item.rating > 0 && (
                    <span className="inline-flex items-center gap-0.5 font-bold text-brand">
                      <Star className="h-3 w-3" fill="currentColor" strokeWidth={0} />
                      {toPersianDigits(item.rating.toFixed(1))}
                    </span>
                  )}
                  {year && <span className="tabular-nums">{toPersianDigits(year)}</span>}
                </p>
                <p className="mt-0.5 line-clamp-2 text-micro leading-relaxed text-ink-300">
                  {item.aiReasonFa && (
                    <span className="me-1 rounded-md bg-violet-400/15 px-1 py-px font-semibold text-violet-300">
                      دلیل هوشمند
                    </span>
                  )}
                  {item.reasonFa}
                </p>
                <button
                  type="button"
                  onClick={() => dismissRecommendation(item.mediaType, item.id)}
                  className="sr-no-tap mt-1 text-micro font-semibold text-muted underline-offset-2 active:text-copy"
                >
                  علاقه ندارم
                </button>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
