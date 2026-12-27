import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useFavorites } from "../hooks/useFavorites";
import { useScheduleContext } from "../hooks/ScheduleContext";
import {
  filterShows,
  groupShows,
  useDebounced,
  useFavoriteKeys,
  useNowTicker,
  type ShowFilters,
} from "../hooks/useSchedule";
import { useFavoriteEpisodes } from "../hooks/useFavoriteEpisodes";

import { useLiveTVSections } from "../hooks/useLiveTV";
import { useMovieFavorites } from "../hooks/useMovies";
import { usePullToRefresh } from "../hooks/usePullToRefresh";
import { CATEGORY_LABEL, genreLabel } from "../lib/labels";

import { favoriteKey } from "../lib/favorites";
import { countNonDefaultFilters } from "../lib/radar-filters";
import { radarGroupLimit } from "../lib/radar-group-limit";
import {
  RADAR_URL_DEFAULTS,
  clearRadarParams,
  hasRadarParams,
  isRadarDefault,
  parseRadarParams,
  readLocalRadarState,
  serializeRadarParams,
  writeLocalRadarState,
  type RadarSort,
  type RadarUrlState,
} from "../lib/radar-url";
import { shareView, type ShareResult } from "../lib/share";
import { rankFeaturedSuggestions, canonicalGenre } from "../lib/featured";
import { useFeaturedDismissed } from "../hooks/useFeaturedDismissed";
import {
  toPersianDigits,
  jalaliFromStamp,
  dateAfterDays,
  toIsoDay,
} from "../lib/date";
import type { Movie, Show } from "../types";
import { ShowCard, ShowRow } from "../components/ShowCard";
import { CompactShowRow } from "../components/CompactShowRow";
import { MovieCard } from "../components/MovieCard";
import { fetchBoxOffice } from "../lib/boxoffice";
import { fetchShowcase, type ShowcaseItem } from "../lib/showcase";
import { EmptyState, SkeletonCards } from "../components/StateViews";
import { LayoutGrid, List, Radar, RefreshCw, RotateCcw, Rows3, Search, Share2, SlidersHorizontal, X } from "lucide-react";
import { Button, Chip, Input, SectionHeader } from "../components/ui";
import { Poster } from "../components/Poster";
import { ContinueWatching } from "../components/ContinueWatching";
import { RecommendationsRow } from "../components/RecommendationsRow";

const FILTERS: Array<{ key: ShowFilters["category"]; label: string }> = [
  { key: "all", label: "همه" },
  { key: "new", label: CATEGORY_LABEL.new },
  { key: "returning", label: CATEGORY_LABEL.returning },
];

const GENRES = ["Drama", "Comedy", "Crime", "Thriller", "Sci-Fi", "Fantasy", "Animation", "Documentary"];

const SORT_OPTIONS: Array<{ key: RadarSort; label: string }> = [
  { key: "date", label: "تاریخ پخش" },
  { key: "rating", label: "امتیاز" },
  { key: "popularity", label: "محبوبیت" },
  { key: "alphabetical", label: "الفبا" },
];

const UNSCRIPTED_GENRES = new Set([
  "Reality", "Talk Show", "Talk", "Game Show", "رئالیتی", "تاک‌شو", "مسابقه",
]);

function isUnscripted(show: Show): boolean {
  return (show.genres ?? []).some((genre) => UNSCRIPTED_GENRES.has(genre));
}

const LANGUAGE_FILTERS = [
  { key: "all", label: "همهٔ زبان‌ها" },
  { key: "en", label: "انگلیسی" },
  { key: "ko", label: "کره‌ای" },
  { key: "ja", label: "ژاپنی" },
  { key: "es", label: "اسپانیایی" },
  { key: "tr", label: "ترکی" },
  { key: "hi", label: "هندی" },
  { key: "ar", label: "عربی" },
];

const COUNTRY_FILTERS = [
  { key: "all", label: "همهٔ کشورها" },
  { key: "US", label: "آمریکا" },
  { key: "GB", label: "بریتانیا" },
  { key: "KR", label: "کره جنوبی" },
  { key: "JP", label: "ژاپن" },
  { key: "ES", label: "اسپانیا" },
  { key: "TR", label: "ترکیه" },
  { key: "IN", label: "هند" },
  { key: "CA", label: "کانادا" },
  { key: "AU", label: "استرالیا" },
  { key: "FR", label: "فرانسه" },
  { key: "DE", label: "آلمان" },
];

function languageKey(value?: string | null): string {
  if (!value) return "";
  const key = value.trim().toLowerCase();
  const map: Record<string, string> = {
    en: "en", english: "en",
    ko: "ko", korean: "ko",
    ja: "ja", japanese: "ja",
    es: "es", spanish: "es",
    tr: "tr", turkish: "tr",
    hi: "hi", hindi: "hi",
    ar: "ar", arabic: "ar",
  };
  return map[key] ?? key;
}

export function RadarPage() {
  const schedule = useScheduleContext();
  const now = useNowTicker(60_000);
  const favorites = useFavorites();
  const favoriteKeys = useFavoriteKeys();
  const [searchParams, setSearchParams] = useSearchParams();

  // The URL is the source of truth when it carries radar state; otherwise the
  // local mirror supplies the user's last view.
  const radarState = useMemo<RadarUrlState>(
    () => parseRadarParams(searchParams, readLocalRadarState()),
    [searchParams],
  );
  const {
    category,
    onlyPopular,
    hideUnscripted,
    language,
    country,
    genre,
    sort: sortBy,
    view,
  } = radarState;

  const [search, setSearch] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [shareStatus, setShareStatus] = useState<ShareResult | "idle">("idle");
  const shareStatusTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (shareStatusTimer.current !== null) window.clearTimeout(shareStatusTimer.current);
    },
    [],
  );

  const filters = useMemo<ShowFilters>(
    () => ({ search: "", category, onlyPopular }),
    [category, onlyPopular],
  );

  // The local mirror is written by user actions only (`updateRadarState`,
  // `clearFilters`, `clearFilterPanel`). Adopting a shared link must not
  // overwrite the recipient's own remembered view.

  // A local-first cold start has no radar query yet; put the remembered view
  // into the URL so the address bar always describes what is on screen.
  useEffect(() => {
    if (hasRadarParams(searchParams)) return;
    const local = readLocalRadarState();
    if (isRadarDefault(local)) return;
    setSearchParams(
      (prev) => {
        const params = clearRadarParams(prev);
        serializeRadarParams(local).forEach((value, key) => params.set(key, value));
        return params;
      },
      { replace: true },
    );
  }, [searchParams, setSearchParams]);

  function updateRadarState(patch: Partial<RadarUrlState>) {
    const next = { ...radarState, ...patch };
    writeLocalRadarState(next);
    setSearchParams(
      (prev) => {
        const params = clearRadarParams(prev);
        serializeRadarParams(next).forEach((value, key) => params.set(key, value));
        return params;
      },
      { replace: true },
    );
  }

  usePullToRefresh(() => schedule.refresh(), { threshold: 80 });

  const debouncedSearch = useDebounced(search, 250);
  const effectiveFilters = useMemo(() => ({ ...filters, search: debouncedSearch }), [filters, debouncedSearch]);

  const filtered = useMemo(() => {
    // A text search should always reach the whole catalogue, even when the
    // "popular only" toggle is on.
    const scoped = { ...effectiveFilters, onlyPopular: effectiveFilters.onlyPopular && !effectiveFilters.search };
    let base = filterShows(schedule.shows, scoped, now);
    if (genre) base = base.filter((show) => (show.genres ?? []).includes(genre));
    if (hideUnscripted) base = base.filter((show) => !isUnscripted(show));
    if (language !== "all") base = base.filter((show) => languageKey(show.language) === language);
    if (country !== "all") base = base.filter((show) => (show.countryCode ?? "").toUpperCase() === country);
    // Apply the chosen sort after filtering (filterShows already sorts by date).
    if (sortBy === "rating") {
      base = [...base].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || (b.votes ?? 0) - (a.votes ?? 0));
    } else if (sortBy === "popularity") {
      base = [...base].sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0));
    } else if (sortBy === "alphabetical") {
      base = [...base].sort((a, b) => a.title.localeCompare(b.title, "fa"));
    }
    return base;
  }, [schedule.shows, effectiveFilters, genre, hideUnscripted, language, country, sortBy]);

  const groups = useMemo(() => groupShows(filtered, now), [filtered, now]);
  const todayLabel = useMemo(() => jalaliFromStamp(new Date(now).toISOString()), [now]);

  const toggle = useCallback(
    (show: Show) => favorites.toggle(show.id, show.source ?? "tmdb", [show.title, show.originalTitle ?? ""]),
    [favorites],
  );
  const isFavorite = useCallback(
    (show: Show) => favoriteKeys.has(favoriteKey(show.id, show.source ?? "tmdb")),
    [favoriteKeys],
  );

  // Narrowing filters hide the featured sections; content preferences do not.
  const hasNarrowingFilters = filters.category !== "all" || !!genre || !!debouncedSearch;
  const isAllView = filters.category === "all" && genre === null && !debouncedSearch;
  const groupLimit = radarGroupLimit(view, isAllView);
  const activeFilterCount = countNonDefaultFilters({
    category: filters.category,
    onlyPopular: filters.onlyPopular,
    genre,
    hideUnscripted,
    language,
    country,
  });
  const hasFilters = activeFilterCount > 0;
  const hasNonDefaultRadarState = !isRadarDefault(radarState);

  const shareStatusLabel =
    shareStatus === "copied"
      ? "لینک کپی شد"
      : shareStatus === "shared"
        ? "نما به اشتراک گذاشته شد"
        : shareStatus === "failed"
          ? "اشتراک‌گذاری ممکن نشد"
          : "";

  // Reset clears every radar param — the six filters, sort and view — and
  // writes the defaults to the local mirror in the same action, so a cleared
  // filter cannot come back on unmount.
  function clearFilters() {
    setSearch("");
    writeLocalRadarState(RADAR_URL_DEFAULTS);
    setSearchParams(clearRadarParams(searchParams), { replace: true });
  }

  // The in-panel «پاک کردن» only resets the six filters; sort and view are
  // display preferences the user picked independently and must survive it.
  function clearFilterPanel() {
    setSearch("");
    updateRadarState({
      category: RADAR_URL_DEFAULTS.category,
      onlyPopular: RADAR_URL_DEFAULTS.onlyPopular,
      hideUnscripted: RADAR_URL_DEFAULTS.hideUnscripted,
      language: RADAR_URL_DEFAULTS.language,
      country: RADAR_URL_DEFAULTS.country,
      genre: RADAR_URL_DEFAULTS.genre,
    });
  }

  async function handleShare() {
    const base = window.location.href.split("#")[0];
    const query = serializeRadarParams(radarState).toString();
    const url = `${base}#/${query ? `?${query}` : ""}`;
    const result = await shareView(url, "رادار سریال‌ها");
    setShareStatus(result);
    if (result === "shared" || result === "copied") {
      if (shareStatusTimer.current !== null) window.clearTimeout(shareStatusTimer.current);
      shareStatusTimer.current = window.setTimeout(() => {
        shareStatusTimer.current = null;
        setShareStatus("idle");
      }, 2200);
    }
  }

  // Live TV hooks
  const liveTV = useLiveTVSections();
  const favoriteEpisodes = useFavoriteEpisodes();
  const movieFavorites = useMovieFavorites();
  const featuredDismissed = useFeaturedDismissed();
  const favoriteGenres = useMemo(() => {
    const genres = new Set<string>();
    for (const show of schedule.shows) {
      if (!favoriteKeys.has(favoriteKey(show.id, show.source ?? "tmdb"))) continue;
      for (const genre of show.genres ?? []) {
        const canonical = canonicalGenre(genre);
        if (canonical) genres.add(genre);
      }
    }
    return [...genres];
  }, [schedule.shows, favoriteKeys]);
  const suggestions = useMemo(() => {
    // Personalisation stays on-device and needs a taste signal to be meaningful.
    if (favorites.items.length < 3) return [];
    return rankFeaturedSuggestions(schedule.shows, {
      favoriteKeys,
      favoriteGenres,
      dismissedKeys: featuredDismissed.keys,
      limit: 6,
    });
  }, [favorites.items.length, schedule.shows, favoriteKeys, favoriteGenres, featuredDismissed.keys]);

  const [radarMovies, setRadarMovies] = useState<Movie[]>([]);
  const [showcase, setShowcase] = useState<ShowcaseItem[]>([]);
  useEffect(() => {
    let cancelled = false;
    fetchShowcase(false).then((items) => { if (!cancelled) setShowcase(items); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    let cancelled = false;
    fetchBoxOffice(false)
      .then((res) => {
        if (cancelled) return;
        const entries = [...(res.payload.weekend ?? []), ...(res.payload.yearly ?? [])];
        const seen = new Set<number>();
        const movies: Movie[] = [];
        for (const e of entries) {
          if (!e.id || seen.has(e.id)) continue;
          const eAny = e as any;
          if ((e.rating ?? 0) < 7 && !(e.cinemaScore && e.cinemaScore.startsWith("A"))) continue;
          // Only recommend films with a good box-office showing OR already-available quality.
          const goodBox = (e.weekendGross ?? 0) > 0 || (e.worldwide ?? 0) > 20_000_000;
          if (!goodBox && !eAny.digitalDate) continue;
          seen.add(e.id);
          movies.push({
            id: e.id,
            title: e.title,
            originalTitle: e.title,
            overview: (e as any).tmdbOverview ?? "",
            posterPath: e.posterPath ?? null,
            backdropPath: null,
            releaseDate: e.releaseDate ?? null,
            theatricalDate: e.releaseDate ?? null,
            rating: e.rating ?? null,
            votes: null,
            popularity: null,
            language: null,
            genreIds: [],
            genres: e.genres ?? [],
            digitalDate: null,
            cinemaScore: e.cinemaScore ?? null,
            mediaType: "movie",
            source: "tmdb",
            category: "announced" as any,
          } as Movie);
        }
        movies.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
        setRadarMovies(movies.slice(0, 4));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const thisWeek = useMemo(() => {
    const weekLater = now + 7 * 86_400_000;
    return favoriteEpisodes.items
      .filter((show) => {
        if (!show.airstamp) return false;
        const at = new Date(show.airstamp).getTime();
        if (at < now - 6 * 3_600_000 || at > weekLater) return false;
        if (hideUnscripted && isUnscripted(show)) return false;
        if (language !== "all" && languageKey(show.language) !== language) return false;
        if (country !== "all" && (show.countryCode ?? "").toUpperCase() !== country) return false;
        return true;
      })
      .sort((a, b) => (a.airstamp ?? "").localeCompare(b.airstamp ?? ""))
      .slice(0, 10);
  }, [favoriteEpisodes.items, now, hideUnscripted, language, country]);

  // (featured TV suggestions removed — replaced by site showcase posters)

  // Filter live TV sections with content preferences and date filtering for airingToday
  const today = toIsoDay(dateAfterDays(0)); // refreshed by the minute ticker re-render
  const filteredOnTheAir = useMemo(() => {
    return liveTV.onTheAir.filter((show) => {
      if (!favoriteKeys.has(favoriteKey(show.id, "tmdb"))) return false;
      if (hideUnscripted && isUnscripted(show)) return false;
      if (language !== "all" && languageKey(show.language) !== language) return false;
      if (country !== "all" && (show.countryCode ?? "").toUpperCase() !== country) return false;
      return true;
    }).slice(0, 10);
  }, [liveTV.onTheAir, favoriteKeys, hideUnscripted, language, country]);

  const filteredAiringToday = useMemo(() => {
    return liveTV.airingToday.filter((show) => {
      if (!favoriteKeys.has(favoriteKey(show.id, "tmdb"))) return false;
      const next = show.nextEpisode;
      if (next?.airdate !== today) return false;
      if (hideUnscripted && isUnscripted(show)) return false;
      if (language !== "all" && languageKey(show.language) !== language) return false;
      if (country !== "all" && (show.countryCode ?? "").toUpperCase() !== country) return false;
      return true;
    }).slice(0, 10);
  }, [liveTV.airingToday, favoriteKeys, hideUnscripted, language, country, today]);

  // Deduplicate between onTheAir and airingToday (prefer airingToday)
  const dedupedOnTheAir = useMemo(() => {
    const airingTodayIds = new Set(filteredAiringToday.map(s => s.id));
    return filteredOnTheAir.filter(s => !airingTodayIds.has(s.id));
  }, [filteredOnTheAir, filteredAiringToday]);

  return (
    <div className="space-y-6">
      <section className="space-y-4">
        <div>
          <p className="text-label text-brand/90">
            امروز به وقت تهران · {todayLabel}
          </p>
          <h1 className="mt-1 text-display text-copy">
            سریال‌هایی که زیر رادار شما هستند
          </h1>
          <p className="mt-1.5 max-w-xl text-body leading-relaxed text-muted">
            فصل جدید سریال‌های قدیمی و قسمت‌های تازه، با تاریخ شمسی و یادآوری.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="جست‌وجوی سریال، شبکه یا ژانر"
            aria-label="جست‌وجوی سریال، شبکه یا ژانر"
            leadingIcon={<Search className="h-4 w-4" strokeWidth={1.8} />}
            trailing={search ? (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="پاک کردن جست‌وجو"
                className="grid h-8 w-8 place-items-center rounded-full text-muted hover:text-white"
              >
                <X className="h-4 w-4" strokeWidth={1.8} />
              </button>
            ) : undefined}
          />
          </div>
          <select
            value={sortBy}
            onChange={(event) => updateRadarState({ sort: event.target.value as RadarSort })}
            aria-label="مرتب سازی"
            className="h-10 shrink-0 rounded-control border border-edge/12 bg-black/20 px-2 text-caption text-ink-200 focus:border-brand/60 focus:outline-none"
          >
            {SORT_OPTIONS.map((item) => (
              <option key={item.key} value={item.key}>{item.label}</option>
            ))}
          </select>
          <Button
            variant="secondary"
            size="icon"
            aria-label="فیلترها"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen((value) => !value)}
            className="relative shrink-0"
          >
            <SlidersHorizontal className="h-4 w-4" strokeWidth={1.8} />
            {activeFilterCount > 0 && (
              <span className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-brand px-1 text-micro font-bold text-ink-950">
                {toPersianDigits(activeFilterCount)}
              </span>
            )}
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {hasNonDefaultRadarState && (
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.8} />
              بازنشانی فیلترها
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={() => { void handleShare(); }}>
            <Share2 className="h-3.5 w-3.5" strokeWidth={1.8} />
            اشتراک نما
          </Button>
          {shareStatusLabel && (
            <span role="status" aria-live="polite" className="text-caption text-muted">
              {shareStatusLabel}
            </span>
          )}
        </div>

        {filtersOpen && (
          <div className="sr-pop space-y-4 rounded-card border border-edge/10 bg-panel/80 p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="text-title text-copy">فیلترها</p>
              {activeFilterCount > 0 && (
                <Button variant="ghost" size="sm" onClick={clearFilterPanel}>
                  پاک کردن
                </Button>
              )}
            </div>

            <div>
              <p className="text-label text-muted">دسته</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {FILTERS.map((item) => (
                  <Chip
                    key={item.key}
                    selected={filters.category === item.key}
                    onClick={() => updateRadarState({ category: item.key })}
                  >
                    {item.label}
                  </Chip>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <Chip
                tone="info"
                selected={filters.onlyPopular}
                onClick={() => updateRadarState({ onlyPopular: !onlyPopular })}
              >
                فقط محبوب‌ها
              </Chip>
              <Chip
                tone="success"
                selected={hideUnscripted}
                onClick={() => updateRadarState({ hideUnscripted: !hideUnscripted })}
              >
                بدون رئالیتی/تاک‌شو
              </Chip>
            </div>

            <div>
              <p className="text-label text-muted">ژانر</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Chip tone="neutral" selected={genre === null} onClick={() => updateRadarState({ genre: null })}>
                  همه ژانرها
                </Chip>
                {GENRES.map((item) => (
                  <Chip
                    key={item}
                    tone="neutral"
                    selected={genre === item}
                    onClick={() => updateRadarState({ genre: genre === item ? null : item })}
                  >
                    {genreLabel(item)}
                  </Chip>
                ))}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="text-label text-muted">
                زبان
                <select
                  value={language}
                  onChange={(event) => updateRadarState({ language: event.target.value })}
                  className="mt-1.5 h-10 w-full rounded-control border border-edge/12 bg-black/20 px-3 text-body text-copy focus:border-brand/60 focus:outline-none"
                >
                  {LANGUAGE_FILTERS.map((item) => (
                    <option key={item.key} value={item.key}>{item.label}</option>
                  ))}
                </select>
              </label>
              <label className="text-label text-muted">
                کشور
                <select
                  value={country}
                  onChange={(event) => updateRadarState({ country: event.target.value })}
                  className="mt-1.5 h-10 w-full rounded-control border border-edge/12 bg-black/20 px-3 text-body text-copy focus:border-brand/60 focus:outline-none"
                >
                  {COUNTRY_FILTERS.map((item) => (
                    <option key={item.key} value={item.key}>{item.label}</option>
                  ))}
                </select>
              </label>
            </div>
          </div>
        )}
      </section>

      {!hasNarrowingFilters && <ContinueWatching />}

      {!hasNarrowingFilters && <RecommendationsRow />}

      {showcase.length > 0 && !hasNarrowingFilters && (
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

      {suggestions.length > 0 && !hasNarrowingFilters && (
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
                  onClick={() => featuredDismissed.dismiss(`${show.source ?? "tmdb"}:${show.id}`)}
                >
                  خبر ندارم
                </Button>
              </div>
            ))}
          </div>
        </section>
      )}

      {radarMovies.length > 0 && !hasNarrowingFilters && (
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
                favorite={movieFavorites.ids.has(movie.id)}
                onToggleFavorite={(item) => movieFavorites.toggle(item.id)}
              />
            ))}
          </div>
        </section>
      )}

      {/* Live TV - On the Air */}
      {dedupedOnTheAir.length > 0 && !hasNarrowingFilters && (
        <section>
          <SectionHeader className="mb-3" title="در حال پخش" description="روی آنتن" />
          <div className="sr-hide-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1">
            {dedupedOnTheAir.map((show: typeof liveTV.onTheAir[0]) => (
              <div key={show.id} className="w-[136px] shrink-0">
                <ShowCard show={show} favorite={isFavorite(show)} onToggleFavorite={toggle} />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Live TV - Airing Today */}
      {filteredAiringToday.length > 0 && !hasNarrowingFilters && (
        <section>
          <SectionHeader className="mb-3" title="امروز پخش می‌شود" description="قسمت تازه" />
          <div className="sr-hide-scrollbar -mx-4 flex gap-3 overflow-x-auto px-4 pb-1">
            {filteredAiringToday.map((show: typeof liveTV.airingToday[0]) => (
              <div key={show.id} className="w-[136px] shrink-0">
                <ShowCard show={show} favorite={isFavorite(show)} onToggleFavorite={toggle} />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* This Week - Personal Calendar */}
      {thisWeek.length > 0 && !hasNarrowingFilters && (
        <section>
          <SectionHeader
            className="mb-3"
            title="این هفته"
            description="قسمت‌های پیش‌رو و فصل‌های جدید ستاره‌ها"
          />
          <div className="space-y-2">
            {thisWeek.map((show) => {
              const next = show.nextEpisode;
              return (
                <Link
                  key={show.favoriteKey}
                  to={`/tv/${show.id}`}
                  className="block"
                >
                  <article className="relative overflow-hidden rounded-card border border-edge/10 bg-panel/80">
                    <div className="flex items-center gap-3 p-3">
                      <Poster show={show} className="h-16 w-12 shrink-0 rounded-control" rounded="rounded-control" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="rounded-full bg-sky-400/90 px-2 py-0.5 text-micro font-bold text-sky-950">سریال</span>
                          <span className="text-caption text-ink-300">{show.title}</span>
                        </div>
                        <p className="text-sm font-medium text-white line-clamp-1" dir="auto">
                          {next?.name || `قسمت ${toPersianDigits(next?.number ?? 0)}`}
                        </p>
                        <div className="mt-1 flex items-center gap-2">
                          {next?.season && next?.number && (
                            <span className="text-caption text-muted">
                              فصل {toPersianDigits(next.season)} • قسمت {toPersianDigits(next.number)}
                            </span>
                          )}
                          {show.airstamp && (
                            <span className="text-caption text-brand">
                              {jalaliFromStamp(show.airstamp)}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </article>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      <section>
        <SectionHeader
          className="mb-4"
          title={schedule.loading ? "در حال دریافت برنامه" : `${toPersianDigits(filtered.length)} سریال زیر رادار`}
          description={
            hasFilters
              ? "فیلترها اعمال شده‌اند"
              : sortBy === "date"
                ? "بر اساس زمان پخش به وقت تهران"
                : "بر اساس مرتب‌سازی انتخابی"
          }
          action={
            <div className="flex items-center gap-1">
              <Button
                variant={view === "grid" ? "secondary" : "ghost"}
                size="icon"
                className="h-9 w-9"
                aria-label="نمایش کارت‌ها"
                onClick={() => updateRadarState({ view: "grid" })}
              >
                <LayoutGrid className="h-4 w-4" strokeWidth={1.8} />
              </Button>
              <Button
                variant={view === "list" ? "secondary" : "ghost"}
                size="icon"
                className="h-9 w-9"
                aria-label="نمایش فهرستی"
                onClick={() => updateRadarState({ view: "list" })}
              >
                <List className="h-4 w-4" strokeWidth={1.8} />
              </Button>
              <Button
                variant={view === "compact" ? "secondary" : "ghost"}
                size="icon"
                className="h-9 w-9"
                aria-label="نمایش فشرده"
                onClick={() => updateRadarState({ view: "compact" })}
              >
                <Rows3 className="h-4 w-4" strokeWidth={1.8} />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-9"
                aria-label="به‌روزرسانی داده‌ها"
                onClick={schedule.refresh}
              >
                <RefreshCw className={`h-4 w-4 ${schedule.refreshing ? "animate-spin" : ""}`} strokeWidth={1.8} />
              </Button>
            </div>
          }
        />

        {schedule.error && (
          <div className="mb-4 rounded-control border border-danger/25 bg-danger/10 px-3 py-2 text-caption text-danger flex items-center justify-between gap-2">
            <span>{schedule.error} — دادهٔ ذخیره‌شده نمایش داده می‌شود.</span>
            <Button
              variant="ghost"
              size="sm"
              onClick={schedule.refresh}
              disabled={schedule.refreshing}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${schedule.refreshing ? "animate-spin" : ""}`} strokeWidth={1.8} />
              تلاش مجدد
            </Button>
          </div>
        )}

        {schedule.loading && schedule.shows.length <= 6 ? (
          <SkeletonCards count={8} />
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={<Radar className="h-5 w-5" strokeWidth={1.8} />}
            title="سریالی با این فیلترها پیدا نشد"
            description="فیلترها را پاک کنید، «فقط محبوب‌ها» را خاموش کنید یا عبارت دیگری جست‌وجو کنید."
            compact
            action={hasFilters ? (
              <Button variant="primary" size="sm" onClick={clearFilters}>
                پاک کردن فیلترها
              </Button>
            ) : undefined}
          />
        ) : view === "grid" ? (
          <div className="space-y-6">
            {groups.map((group) => {
              const isExpanded = expandedGroups.has(group.key);
              const displayShows = groupLimit === null || isExpanded ? group.shows : group.shows.slice(0, groupLimit);
              const hiddenCount = groupLimit === null ? 0 : Math.max(0, group.shows.length - groupLimit);
              const hasMore = hiddenCount > 0 && !isExpanded;
              return (
                <div key={group.key}>
                  <div className="mb-2.5 flex items-baseline gap-2">
                    <h3 className="text-title font-bold text-white">{group.title}</h3>
                    <span className="text-caption text-muted">{toPersianDigits(group.shows.length)} سریال</span>
                  </div>
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                    {displayShows.map((show) => (
                      <ShowCard
                        key={show.id}
                        show={show}
                        favorite={isFavorite(show)}
                        onToggleFavorite={toggle}
                      />
                    ))}
                  </div>
                  {hasMore && (
                    <button
                      type="button"
                      onClick={() => setExpandedGroups((prev) => new Set(prev).add(group.key))}
                      className="mt-2 w-full rounded-control border border-edge/12 bg-white/4 px-3 py-1.5 text-caption text-ink-200 hover:bg-white/8"
                    >
                      نمایش {toPersianDigits(hiddenCount)} مورد دیگر
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : view === "compact" ? (
          <div className="space-y-6">
            {groups.map((group) => {
              const isExpanded = expandedGroups.has(group.key);
              const displayShows = groupLimit === null || isExpanded ? group.shows : group.shows.slice(0, groupLimit);
              const hiddenCount = groupLimit === null ? 0 : Math.max(0, group.shows.length - groupLimit);
              const hasMore = hiddenCount > 0 && !isExpanded;
              return (
                <div key={group.key}>
                  <div className="mb-2 flex items-baseline gap-2">
                    <h3 className="text-title font-bold text-white">{group.title}</h3>
                    <span className="text-caption text-muted">{toPersianDigits(group.shows.length)} سریال</span>
                  </div>
                  <div className="space-y-1">
                    {displayShows.map((show) => (
                      <CompactShowRow
                        key={show.id}
                        show={show}
                        favorite={isFavorite(show)}
                        onToggleFavorite={toggle}
                      />
                    ))}
                  </div>
                  {hasMore && (
                    <button
                      type="button"
                      onClick={() => setExpandedGroups((prev) => new Set(prev).add(group.key))}
                      className="mt-2 w-full rounded-control border border-edge/12 bg-white/4 px-3 py-1.5 text-caption text-ink-200 hover:bg-white/8"
                    >
                      نمایش {toPersianDigits(hiddenCount)} مورد دیگر
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <div className="space-y-6">
            {groups.map((group) => {
              const isExpanded = expandedGroups.has(group.key);
              const displayShows = groupLimit === null || isExpanded ? group.shows : group.shows.slice(0, groupLimit);
              const hiddenCount = groupLimit === null ? 0 : Math.max(0, group.shows.length - groupLimit);
              const hasMore = hiddenCount > 0 && !isExpanded;
              return (
                <div key={group.key}>
                  <div className="mb-2.5 flex items-baseline gap-2">
                    <h3 className="text-title font-bold text-white">{group.title}</h3>
                    <span className="text-caption text-muted">{toPersianDigits(group.shows.length)} سریال</span>
                  </div>
                  <div className="space-y-2">
                    {displayShows.map((show) => (
                      <ShowRow
                        key={show.id}
                        show={show}
                        favorite={isFavorite(show)}
                        onToggleFavorite={toggle}
                      />
                    ))}
                  </div>
                  {hasMore && (
                    <button
                      type="button"
                      onClick={() => setExpandedGroups((prev) => new Set(prev).add(group.key))}
                      className="mt-2 w-full rounded-control border border-edge/12 bg-white/4 px-3 py-1.5 text-caption text-ink-200 hover:bg-white/8"
                    >
                      نمایش {toPersianDigits(hiddenCount)} مورد دیگر
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="rounded-card border border-edge/10 bg-panel/60 p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h3 className="text-title text-white">دربارهٔ رادار</h3>
            <p className="mt-1 text-caption leading-relaxed text-muted">
              دادهها از TMDB گرفته میشوند و هر ۶ ساعت بهروزرسانی میشوند. TMDB ساعت دقیق پخش نمیدهد؛ بنابراین فقط تاریخ قسمت نمایش داده میشود و یادآورها ساعت ۹ صبح تهران در روز پخش تنظیم میشوند.
            </p>
          </div>
          <Link to="/settings" className="shrink-0 rounded-control border border-edge/10 bg-white/5 px-3 py-1.5 text-caption text-ink-200">
            تنظیمات
          </Link>
        </div>
      </section>
    </div>
  );
}export default RadarPage;
