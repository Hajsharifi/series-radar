import { apiUrl } from "./api";
import { cachedFetchJson } from "./offline";

/** Playback sources for one title: CCloud direct files + Torrentio magnets. */

export interface DirectSource {
  url: string;
  quality: string;
  kind: "dub" | "softsub" | "";
  label: string;
  filename: string;
}

export interface TorrentSource {
  quality: string;
  release: string;
  filename: string;
  seeders: number;
  size: string;
  provider: string;
  magnet: string;
  url: string;
}

export interface SourceSection<T> {
  status: "ok" | "empty" | "error";
  items: T[];
  error?: string;
}

export interface SourcesResponse {
  type: "movie" | "tv";
  tmdbId: number;
  season: number | null;
  episode: number | null;
  title: string;
  year: number | null;
  imdbId: string | null;
  ccloud: SourceSection<DirectSource>;
  torrentio: SourceSection<TorrentSource>;
}

export async function fetchSources(
  type: "movie" | "tv",
  tmdbId: number,
  season = 0,
  episode = 0,
): Promise<SourcesResponse> {
  const params = new URLSearchParams({ type, tmdb_id: String(tmdbId) });
  if (type === "tv") {
    params.set("season", String(season || 1));
    params.set("episode", String(episode || 1));
  }
  // Listing two third-party catalogues can be slow; never cache an error
  // section as an offline snapshot.
  return cachedFetchJson<SourcesResponse>(
    apiUrl(`/api/sources?${params.toString()}`),
    30000,
    (data) => data.ccloud.status !== "error" || data.torrentio.status !== "error",
  );
}

export function directKindLabel(kind: DirectSource["kind"]): string {
  if (kind === "dub") return "دوبله فارسی";
  if (kind === "softsub") return "زیرنویس چسبیده";
  return "مستقیم";
}
