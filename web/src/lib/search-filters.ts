/**
 * Advanced search/discover filter state (Stage 5).
 *
 * One state object drives both modes of the search page: with a text query
 * the filters narrow the search pool, without one they drive TMDB discover
 * browsing — the server (`/api/discover`) applies them either way, so the
 * two modes can never disagree. The last used filters persist locally
 * (localStorage) and mirror into the URL for shareable links; URL params
 * win over the persisted copy so a shared link renders what it says.
 *
 * The rating filter is TMDB's vote average, labelled «امتیاز TMDB» in the
 * UI — it is not IMDb (IMDb numbers only exist per-title via OMDB).
 */
import { STORAGE_KEYS } from "./storage-keys";

export type SearchMediaType = "movie" | "tv" | "all";
export type SearchSort = "popularity" | "date" | "rating" | "name";

export interface SearchFilters {
  type: SearchMediaType;
  /** TMDB genre ids, multi-select (AND semantics server-side). */
  genres: number[];
  yearFrom: string;
  yearTo: string;
  /** Minimum TMDB vote average, "" = any. */
  rating: string;
  dubOnly: boolean;
  subOnly: boolean;
  sort: SearchSort;
}

export const DEFAULT_SEARCH_FILTERS: SearchFilters = {
  type: "all",
  genres: [],
  yearFrom: "",
  yearTo: "",
  rating: "",
  dubOnly: false,
  subOnly: false,
  sort: "popularity",
};

export const GENRE_MAP: Record<number, string> = {
  28: "اکشن",
  12: "ماجراجویی",
  16: "انیمیشن",
  35: "کمدی",
  80: "جنایی",
  99: "مستند",
  18: "دراما",
  10751: "خانوادگی",
  14: "فانتزی",
  36: "تاریخی",
  27: "ترسناک",
  10402: "موزیکال",
  9648: "معمایی",
  10749: "رومانتیک",
  878: "علمی-تخیلی",
  10770: "فیلم تلویزیونی",
  53: "هیجان‌انگیز",
  10752: "جنگی",
  37: "وسترن",
  10759: "اکشن و ماجراجویی",
  10762: "کودک",
  10763: "خبری",
  10764: "رئالیتی",
  10765: "علمی-تخیلی و فانتزی",
  10766: "سوپر اوپرا",
  10767: "تاک‌شو",
  10768: "جنگ و سیاست",
};

export function getGenreName(id: number): string {
  return GENRE_MAP[id] || String(id);
}

const MOVIE_GENRE_IDS = [
  28, 12, 16, 35, 80, 99, 18, 10751, 14, 36, 27, 10402, 9648, 10749, 878,
  53, 10752, 37,
];
const TV_GENRE_IDS = [
  10759, 16, 35, 80, 99, 18, 10751, 10762, 9648, 10765, 10766, 10764,
  10767, 10768, 37,
];

/**
 * Genres offered for a type. Movie and TV taxonomies differ on TMDB; for
 * «همه» the movie-side ids are canonical and the server translates them
 * for TV (اکشن 28 → 10759 و مانند آن).
 */
export function genresForType(type: SearchMediaType): { id: number; name: string }[] {
  const ids = type === "tv" ? TV_GENRE_IDS : MOVIE_GENRE_IDS;
  return ids.map((id) => ({ id, name: GENRE_MAP[id] }));
}

export const SORT_OPTIONS: { value: SearchSort; label: string }[] = [
  { value: "popularity", label: "محبوب‌ترین" },
  { value: "date", label: "جدیدترین" },
  { value: "rating", label: "بهترین امتیاز" },
  { value: "name", label: "نام" },
];

export const RATING_OPTIONS = [
  { value: "", label: "همه" },
  { value: "6", label: "۶+" },
  { value: "7", label: "۷+" },
  { value: "8", label: "۸+" },
  { value: "9", label: "۹+" },
] as const;

export function toggleGenre(genres: number[], id: number): number[] {
  return genres.includes(id)
    ? genres.filter((genre) => genre !== id)
    : [...genres, id].slice(0, 5);
}

export function hasActiveFilters(filters: SearchFilters): boolean {
  return Boolean(
    filters.genres.length ||
      filters.yearFrom ||
      filters.yearTo ||
      filters.rating ||
      filters.dubOnly ||
      filters.subOnly ||
      filters.sort !== "popularity",
  );
}

function sanitize(raw: Partial<SearchFilters> | null | undefined): SearchFilters {
  const value = raw ?? {};
  const year = (v: unknown) =>
    typeof v === "string" && /^(19|20)\d{2}$/.test(v) ? v : "";
  return {
    type: value.type === "movie" || value.type === "tv" ? value.type : "all",
    genres: Array.isArray(value.genres)
      ? [...new Set(value.genres.filter((g) => Number.isInteger(g) && g > 0))].slice(0, 5)
      : [],
    yearFrom: year(value.yearFrom),
    yearTo: year(value.yearTo),
    rating:
      typeof value.rating === "string" && ["6", "7", "8", "9"].includes(value.rating)
        ? value.rating
        : "",
    dubOnly: value.dubOnly === true,
    subOnly: value.subOnly === true,
    sort: SORT_OPTIONS.some((opt) => opt.value === value.sort)
      ? (value.sort as SearchSort)
      : "popularity",
  };
}

export function loadPersistedFilters(): SearchFilters {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.searchFilters);
    if (!raw) return { ...DEFAULT_SEARCH_FILTERS };
    return sanitize(JSON.parse(raw) as Partial<SearchFilters>);
  } catch {
    return { ...DEFAULT_SEARCH_FILTERS };
  }
}

export function persistFilters(filters: SearchFilters): void {
  try {
    localStorage.setItem(STORAGE_KEYS.searchFilters, JSON.stringify(sanitize(filters)));
  } catch {
    /* storage unavailable; filters still work for this session */
  }
}

/** URL params -> filters, or null when the URL carries no filter state. */
export function filtersFromParams(params: URLSearchParams): SearchFilters | null {
  const keys = ["type", "genres", "genre", "year_from", "year_to", "year", "rating", "dub", "sub", "sort"];
  if (!keys.some((key) => params.has(key))) return null;
  const legacyYear = params.get("year") || "";
  return sanitize({
    type: (params.get("type") as SearchMediaType) || "all",
    genres: (params.get("genres") || params.get("genre") || "")
      .split(",")
      .map((part) => Number(part.trim()))
      .filter((id) => Number.isInteger(id) && id > 0),
    yearFrom: params.get("year_from") || legacyYear,
    yearTo: params.get("year_to") || legacyYear,
    rating: params.get("rating") || "",
    dubOnly: params.get("dub") === "1",
    subOnly: params.get("sub") === "1",
    sort: (params.get("sort") as SearchSort) || "popularity",
  });
}

export function filtersToParams(filters: SearchFilters, query: string): URLSearchParams {
  const params = new URLSearchParams();
  if (query.trim()) params.set("q", query.trim());
  if (filters.type !== "all") params.set("type", filters.type);
  if (filters.genres.length) params.set("genres", filters.genres.join(","));
  if (filters.yearFrom) params.set("year_from", filters.yearFrom);
  if (filters.yearTo) params.set("year_to", filters.yearTo);
  if (filters.rating) params.set("rating", filters.rating);
  if (filters.dubOnly) params.set("dub", "1");
  if (filters.subOnly) params.set("sub", "1");
  if (filters.sort !== "popularity") params.set("sort", filters.sort);
  return params;
}

/** Query string for GET /api/discover (page added by the hook). */
export function discoverParams(filters: SearchFilters, query: string): Record<string, string> {
  const params: Record<string, string> = {
    type: filters.type,
    sort: filters.sort,
  };
  if (query.trim().length >= 2) params.q = query.trim();
  if (filters.genres.length) params.genres = filters.genres.join(",");
  if (filters.yearFrom) params.year_from = filters.yearFrom;
  if (filters.yearTo) params.year_to = filters.yearTo;
  if (filters.rating) params.rating = filters.rating;
  if (filters.dubOnly) params.dub = "1";
  if (filters.subOnly) params.sub = "1";
  return params;
}
