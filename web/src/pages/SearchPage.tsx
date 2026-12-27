import { useState, useEffect, useCallback } from "react";
import { useSearchParams, Link } from "react-router-dom";
import {
  useDiscoverSearch,
  useSearchSuggestion,
  type SearchResult,
} from "../hooks/useSearch";
import {
  DEFAULT_SEARCH_FILTERS,
  RATING_OPTIONS,
  SORT_OPTIONS,
  filtersFromParams,
  filtersToParams,
  genresForType,
  getGenreName,
  hasActiveFilters,
  loadPersistedFilters,
  persistFilters,
  toggleGenre,
  type SearchFilters,
  type SearchMediaType,
} from "../lib/search-filters";
import { Poster } from "../components/Poster";
import { EmptyState, SkeletonCards } from "../components/StateViews";
import { SearchX, SlidersHorizontal, Star } from "lucide-react";
import { toPersianDigits, jalaliFromDay } from "../lib/date";
import { useSearchHistory } from "../lib/searchHistory";
import { useMovieCatalog } from "../hooks/useMovies";
import { movieStage, movieStageLabel, tehranTodayISO } from "../lib/movies";
import type { Movie } from "../types";
import { AvailabilityBadgeRow } from "../components/AvailabilityBadges";

const YEARS = Array.from({ length: 57 }, (_, i) => 2026 - i);

export default function SearchPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [query, setQuery] = useState(searchParams.get("q") || "");
  // URL params win (shared link); otherwise restore the last used filters.
  const [filters, setFilters] = useState<SearchFilters>(
    () => filtersFromParams(searchParams) ?? loadPersistedFilters(),
  );
  const [showFilters, setShowFilters] = useState(false);
  const [history, remember, clearHistory] = useSearchHistory();

  const catalog = useMovieCatalog();
  const { suggestion } = useSearchSuggestion(query, filters.type);
  const discover = useDiscoverSearch(filters, query);

  const isLive = query.trim().length >= 2;
  const pages = discover.data?.pages ?? [];
  const results: SearchResult[] = pages.flatMap((page) => page.items);
  const loading = discover.isFetching && !discover.isFetchingNextPage;
  const error = discover.isError;
  const canLoadMore = Boolean(discover.hasNextPage);
  const loadingMore = discover.isFetchingNextPage;
  const partial = pages.some((page) => page.partial);
  const filterNotApplied = pages.some((page) => !page.availabilityFilterApplied);
  const poolChecked = pages.reduce((sum, page) => sum + (page.poolChecked || 0), 0);
  const active = hasActiveFilters(filters);

  // Persist last filters locally + mirror into the URL for share/back.
  useEffect(() => {
    persistFilters(filters);
  }, [filters]);
  useEffect(() => {
    setSearchParams(filtersToParams(filters, query), { replace: true });
  }, [query, filters, setSearchParams]);

  const update = useCallback(
    <K extends keyof SearchFilters>(key: K, value: SearchFilters[K]) => {
      setFilters((prev) => ({ ...prev, [key]: value }));
    },
    [],
  );

  const clearAll = () => {
    setQuery("");
    setFilters({ ...DEFAULT_SEARCH_FILTERS });
  };

  const chip = (selected: boolean) =>
    `shrink-0 rounded-lg px-2.5 py-1 text-caption ${
      selected ? "bg-white/15 text-white" : "bg-white/5 text-muted"
    }`;

  return (
    <div className="space-y-5">
      <header className="space-y-3">
        <div>
          <p className="text-caption font-medium tracking-wide text-amber-300/90">جستجو و کشف</p>
          <h1 className="mt-1 text-2xl font-extrabold leading-snug text-white">
            هر چه دنبالش هستید، <span className="text-amber-300">اینجا</span>
          </h1>
          <p className="mt-1.5 text-xs leading-relaxed text-muted">
            فیلم و سریال را جستجو کنید یا با فیلترها کشف کنید؛ فیلترها روی نتیجهٔ جستجو هم اعمال می‌شوند.
          </p>
        </div>

        <div className="relative">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onBlur={() => remember(query)}
            onKeyDown={(e) => {
              if (e.key === "Enter") remember(query);
            }}
            placeholder="نام فیلم یا سریال… (حداقل ۲ حرف)" aria-label="نام فیلم یا سریال… (حداقل ۲ حرف)"
            className="w-full rounded-card border border-white/10 bg-black/30 py-3 pr-11 pl-10 text-sm text-white placeholder:text-muted focus:border-amber-400/60 focus:outline-none"
            autoFocus
          />
          <svg className="pointer-events-none absolute right-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="پاک کردن جستجو"
              className="absolute left-3 top-1/2 grid h-7 w-7 -translate-y-1/2 place-items-center rounded-full text-sm text-muted hover:bg-white/10"
            >
              ✕
            </button>
          )}
        </div>

        {suggestion && (
          <button
            type="button"
            onClick={() => {
              setQuery(suggestion.text);
              remember(suggestion.text);
            }}
            className="w-full rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-right text-xs text-amber-200"
          >
            منظورت «<span className="font-bold">{suggestion.text}</span>» بود؟ بزن تا جستجو شود
          </button>
        )}

        {!isLive && history.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-caption text-muted">جستجوهای اخیر:</span>
            {history.map((item) => (
              <button
                key={item}
                type="button"
                onClick={() => setQuery(item)}
                className="sr-no-tap rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-caption text-ink-200 active:bg-white/10"
              >
                {item}
              </button>
            ))}
            <button type="button" onClick={clearHistory} className="text-caption text-muted underline">
              پاک کردن
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {(["all", "movie", "tv"] as SearchMediaType[]).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => update("type", t)}
              aria-pressed={filters.type === t}
              className={`sr-no-tap rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                filters.type === t ? "bg-amber-400 text-ink-950" : "border border-white/10 bg-white/5 text-ink-300"
              }`}
            >
              {t === "all" ? "همه" : t === "movie" ? "فیلم" : "سریال"}
            </button>
          ))}
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            aria-expanded={showFilters}
            className={`sr-no-tap mr-auto inline-flex items-center gap-1 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
              showFilters || active
                ? "bg-sky-400/20 text-sky-200 ring-1 ring-sky-400/40"
                : "border border-white/10 bg-white/5 text-ink-300"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.8} />
            فیلترها {active ? "•" : ""}
          </button>
        </div>

        {showFilters && (
          <div className="space-y-3 rounded-card border border-edge/10 bg-black/20 p-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-20 shrink-0 text-caption text-muted">نسخهٔ فارسی</span>
              <button
                type="button"
                aria-pressed={filters.dubOnly}
                onClick={() => update("dubOnly", !filters.dubOnly)}
                className={chip(filters.dubOnly)}
              >
                فقط دوبله‌دار
              </button>
              <button
                type="button"
                aria-pressed={filters.subOnly}
                onClick={() => update("subOnly", !filters.subOnly)}
                className={chip(filters.subOnly)}
              >
                فقط زیرنویس‌چسبیده‌دار
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-20 shrink-0 text-caption text-muted">ژانر</span>
              <div className="sr-hide-scrollbar flex flex-1 gap-1.5 overflow-x-auto">
                {genresForType(filters.type).map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    aria-pressed={filters.genres.includes(g.id)}
                    onClick={() => update("genres", toggleGenre(filters.genres, g.id))}
                    className={chip(filters.genres.includes(g.id))}
                  >
                    {g.name}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-20 shrink-0 text-caption text-muted">سال انتشار</span>
              <label className="flex items-center gap-1 text-caption text-muted">
                از
                <select
                  aria-label="سال انتشار از"
                  value={filters.yearFrom}
                  onChange={(e) => update("yearFrom", e.target.value)}
                  className="rounded-lg bg-white/5 px-2 py-1 text-caption text-white"
                >
                  <option value="">همه</option>
                  {YEARS.map((y) => (
                    <option key={y} value={y}>{toPersianDigits(String(y))}</option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1 text-caption text-muted">
                تا
                <select
                  aria-label="سال انتشار تا"
                  value={filters.yearTo}
                  onChange={(e) => update("yearTo", e.target.value)}
                  className="rounded-lg bg-white/5 px-2 py-1 text-caption text-white"
                >
                  <option value="">همه</option>
                  {YEARS.map((y) => (
                    <option key={y} value={y}>{toPersianDigits(String(y))}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-20 shrink-0 text-caption text-muted">امتیاز TMDB</span>
              <div className="flex flex-1 gap-1.5">
                {RATING_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={filters.rating === opt.value}
                    onClick={() => update("rating", opt.value)}
                    className={chip(filters.rating === opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="w-20 shrink-0 text-caption text-muted">مرتب‌سازی</span>
              <div className="flex flex-1 flex-wrap gap-1.5">
                {SORT_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={filters.sort === opt.value}
                    onClick={() => update("sort", opt.value)}
                    className={chip(filters.sort === opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            {(active || query) && (
              <button type="button" onClick={clearAll} className="text-caption text-amber-400">
                پاک کردن همهٔ فیلترها
              </button>
            )}
          </div>
        )}
      </header>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-white">
            {loading && results.length === 0
              ? "در حال بارگذاری…"
              : `${toPersianDigits(results.length)} نتیجه`}
          </h2>
          {!loading && (
            <span className="text-caption text-muted">
              {isLive
                ? active
                  ? "جستجو + فیلتر"
                  : "نتیجهٔ جستجو"
                : active
                  ? "نتایج فیلترشده"
                  : "محبوب‌ترین‌ها"}
            </span>
          )}
        </div>

        {(filters.dubOnly || filters.subOnly) && poolChecked > 0 && !filterNotApplied && (
          <p className="text-caption leading-relaxed text-muted">
            فیلتر دوبله/زیرنویس روی {toPersianDigits(poolChecked)} عنوان برترِ همین فیلترها بررسی شد؛
            با «بارگذاری بیشتر» عنوان‌های بعدی هم بررسی می‌شوند.
          </p>
        )}
        {filterNotApplied && (
          <p className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            بررسی دوبله/زیرنویس فعلاً در دسترس نیست؛ نتایج بدون این فیلتر نشان داده می‌شوند.
          </p>
        )}
        {!filterNotApplied && partial && (
          <p className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            وضعیت دوبله/زیرنویس بعضی عنوان‌ها مشخص نشد؛ نتیجه ممکن است کامل نباشد.
          </p>
        )}
        {error && (
          <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
            ارتباط با سرور برقرار نشد — دوباره تلاش کنید.
          </div>
        )}

        {loading && results.length === 0 ? (
          <SkeletonCards count={6} />
        ) : results.length === 0 ? (
          <EmptyState
            icon={<SearchX className="h-5 w-5" strokeWidth={1.8} />}
            title="نتیجه‌ای پیدا نشد"
            description={
              filters.dubOnly || filters.subOnly
                ? "در عنوان‌های بررسی‌شده نسخهٔ فارسی پیدا نشد؛ فیلترها را کمتر کنید یا «بارگذاری بیشتر» را بزنید."
                : "عبارت دیگری امتحان کنید یا فیلترها را تغییر دهید."
            }
            compact
          />
        ) : null}
        {results.length === 0 && canLoadMore && !loading && (
          <button
            type="button"
            onClick={() => discover.fetchNextPage()}
            disabled={loadingMore}
            className="w-full rounded-xl border border-edge/10 bg-panel/60 py-2.5 text-xs font-semibold text-ink-200 active:bg-white/5 disabled:opacity-60"
          >
            {loadingMore ? "در حال بررسی عنوان‌های بعدی…" : "بررسی عنوان‌های بعدی"}
          </button>
        )}
        {results.length > 0 && !(loading && results.length === 0) ? (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {results.map((item, i) => (
                <SearchResultCard key={`${item.mediaType}-${item.id}-${i}`} item={item} byId={catalog.byId} />
              ))}
            </div>
            {canLoadMore && (
              <button
                type="button"
                onClick={() => discover.fetchNextPage()}
                disabled={loadingMore}
                className="mt-3 w-full rounded-xl border border-edge/10 bg-panel/60 py-2.5 text-xs font-semibold text-ink-200 active:bg-white/5 disabled:opacity-60"
              >
                {loadingMore ? "در حال بارگذاری…" : "بارگذاری بیشتر"}
              </button>
            )}
          </>
        ) : null}
      </section>
    </div>
  );
}

function SearchResultCard({ item, byId }: { item: SearchResult; byId: Map<number, Movie> }) {
  const isTV = item.mediaType
    ? item.mediaType === "tv"
    : Boolean(item.firstAirDate && !item.releaseDate);
  const date = item.firstAirDate || item.releaseDate;
  const genreNames = item.genres?.length
    ? item.genres.slice(0, 2).join(" · ")
    : (item.genreIds ?? []).slice(0, 2).map(getGenreName).join(" · ");

  const known = !isTV ? byId.get(item.id) : undefined;
  const stage = known ? movieStage(known) : null;
  const upcomingByDate = !isTV && Boolean(item.releaseDate && item.releaseDate > tehranTodayISO());
  const movieLabel = isTV
    ? null
    : stage
      ? movieStageLabel(stage)
      : upcomingByDate
        ? "به‌زودی"
        : "اکران‌شده";
  const movieTone = stage === "quality"
    ? "bg-amber-400/90 text-amber-950"
    : stage === "upcoming" || upcomingByDate
      ? "bg-sky-400/90 text-sky-950"
      : stage === "available"
        ? "bg-emerald-400/90 text-emerald-950"
        : "bg-violet-400/90 text-violet-950";
  const badgeClass =
    "rounded-full px-2 py-0.5 text-micro font-bold " +
    (isTV ? "bg-sky-400/90 text-sky-950" : movieTone);

  return (
    <Link to={isTV ? `/tv/${item.id}` : `/movie/${item.id}`} className="sr-no-tap block">
      <article className="sr-card-hover group relative flex h-full flex-col overflow-hidden rounded-card border border-edge/10 bg-panel/85">
        <div className="relative">
          <Poster
            show={{
              id: item.id,
              title: item.title || "",
              posterPath: item.posterPath,
              posterOriginal: item.backdropPath,
              category: "returning" as const,
            }}
            className="aspect-[2/3] w-full"
          />
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-ink-950 via-ink-950/50 to-transparent" />
          <span className={`absolute right-2 top-2 ${badgeClass}`}>{isTV ? "سریال" : "فیلم"}</span>
          {movieLabel && (
            <span className={`absolute right-2 top-8 rounded-full px-2 py-0.5 text-micro font-bold ${movieTone}`}>{movieLabel}</span>
          )}
          {typeof item.rating === "number" && item.rating > 0 && (
            <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-lg bg-black/65 px-1.5 py-0.5 text-micro font-bold text-brand backdrop-blur">
              <Star className="h-3 w-3" fill="currentColor" strokeWidth={0} /> {toPersianDigits(item.rating.toFixed(1))}
            </span>
          )}
        </div>
        <div className="flex flex-1 flex-col gap-1 p-2.5">
          <h3 className="line-clamp-2 min-h-[2.4em] text-sm font-bold leading-snug text-white" dir="auto">
            {item.title || "بدون عنوان"}
          </h3>
          {item.originalTitle && item.originalTitle !== item.title && (
            <p className="truncate text-micro text-muted" dir="auto">{item.originalTitle}</p>
          )}
          {item.overview && (
            <p className="line-clamp-2 text-micro leading-relaxed text-muted" dir="auto">
              {item.overview}
            </p>
          )}
          <AvailabilityBadgeRow type={isTV ? "tv" : "movie"} id={item.id} />
          <div className="mt-auto flex items-center justify-between gap-1 pt-1 text-micro text-muted">
            <span className="truncate">{genreNames || "—"}</span>
            {date && <span className="shrink-0 tabular-nums">{jalaliFromDay(date)}</span>}
          </div>
        </div>
      </article>
    </Link>
  );
}
