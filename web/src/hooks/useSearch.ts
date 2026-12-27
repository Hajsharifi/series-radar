import { useQuery, useInfiniteQuery } from "@tanstack/react-query";
import { useState, useEffect } from "react";
import { cachedFetchJson } from "../lib/offline";
import { API_BASE } from "../lib/api";
import {
  discoverParams,
  type SearchFilters,
  type SearchMediaType,
} from "../lib/search-filters";

const API = API_BASE;

export type { SearchFilters, SearchMediaType, SearchSort } from "../lib/search-filters";
export {
  GENRE_MAP,
  RATING_OPTIONS,
  SORT_OPTIONS,
  getGenreName,
  genresForType,
} from "../lib/search-filters";

export interface SearchResult {
  id: number;
  title: string;
  mediaType?: "movie" | "tv";
  source?: "tmdb";
  originalTitle?: string;
  overview?: string;
  posterPath?: string | null;
  backdropPath?: string | null;
  firstAirDate?: string | null;
  releaseDate?: string | null;
  rating?: number | null;
  votes?: number | null;
  popularity?: number | null;
  language?: string | null;
  genreIds?: number[];
  genres?: string[];
  status?: string | null;
  networks?: { name: string }[];
  networkNames?: string[];
  imdbRating?: string | null;
  imdbId?: string | null;
  matchScore?: number;
  /** Present when the server checked availability for a dub/sub filter. */
  availability?: { dub: boolean; sub: boolean };
}

interface MultiSearchResponse {
  items: SearchResult[];
  suggestion?: { text: string; type?: "movie" | "tv" } | null;
  queries?: string[];
}

export interface DiscoverPage {
  items: SearchResult[];
  page: number;
  totalPages: number;
  totalResults: number;
  /** Availability check was incomplete (some titles unknown / timed out). */
  partial: boolean;
  /** False when dub/sub filtering could not run and items are unfiltered. */
  availabilityFilterApplied: boolean;
  /** Candidate pool size the dub/sub filter actually checked (bounded). */
  poolChecked: number;
}

async function fetchMulti(query: string, type: SearchMediaType) {
  const url = `${API}/api/search/multi?q=${encodeURIComponent(query)}&type=${type}`;
  return cachedFetchJson<MultiSearchResponse>(url);
}

/** Debounced query text, shared by suggestion + discover so they agree. */
export function useDebouncedQuery(query: string): string {
  const [debounced, setDebounced] = useState(query.trim());
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);
  return debounced;
}

/** Did-you-mean suggestion for the typed query (results come from discover). */
export function useSearchSuggestion(query: string, type: SearchMediaType = "all") {
  const debouncedQuery = useDebouncedQuery(query);
  const search = useQuery({
    queryKey: ["search", "multi", debouncedQuery, type],
    queryFn: () => fetchMulti(debouncedQuery, type),
    enabled: debouncedQuery.length >= 2,
    staleTime: 5 * 60 * 1000,
  });
  return { suggestion: search.data?.suggestion || null };
}

/**
 * Unified results: text search (when q >= 2 chars) composed with filters,
 * otherwise filtered discover browsing. Both go through /api/discover so
 * genre/year/rating/dub/sub/sort behave identically in the two modes.
 */
export function useDiscoverSearch(filters: SearchFilters, query: string) {
  const debouncedQuery = useDebouncedQuery(query);
  const params = discoverParams(filters, debouncedQuery);
  return useInfiniteQuery({
    queryKey: ["discover", params],
    initialPageParam: 1,
    queryFn: async ({ pageParam }): Promise<DiscoverPage> => {
      const queryString = new URLSearchParams({
        ...params,
        page: String(pageParam),
      }).toString();
      const data = await cachedFetchJson<DiscoverPage>(
        `${API}/api/discover?${queryString}`,
      );
      return {
        ...data,
        items: (data.items || []).map((item) => ({
          ...item,
          source: "tmdb" as const,
          mediaType: item.mediaType === "tv" ? ("tv" as const) : ("movie" as const),
        })),
      };
    },
    getNextPageParam: (last) =>
      last.page < last.totalPages ? last.page + 1 : undefined,
    staleTime: 5 * 60 * 1000,
  });
}
