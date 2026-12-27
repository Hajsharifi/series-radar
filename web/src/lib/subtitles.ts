import { apiUrl } from "./api";
import { cachedFetchJson } from "./offline";

/** Automatic Persian subtitles (server-ranked, normalized to UTF-8 SRT). */

export interface SubtitleOption {
  id: string;
  provider: string;
  release: string;
  filename: string;
  language: string;
  format: string;
  downloads: number;
  rating: number;
  hearingImpaired: boolean;
  score: number;
  /** Path on our API origin; absolutize with subtitleFileUrl(). */
  url: string;
}

export interface SubtitlesResponse {
  type: "movie" | "tv";
  tmdbId: number;
  season: number | null;
  episode: number | null;
  title: string;
  year: number | null;
  imdbId: string | null;
  status: "ok" | "empty" | "error";
  providers: Record<string, string>;
  items: SubtitleOption[];
}

export async function fetchSubtitles(
  type: "movie" | "tv",
  tmdbId: number,
  season = 0,
  episode = 0,
  releaseHint = "",
): Promise<SubtitlesResponse> {
  const params = new URLSearchParams({ type, tmdb_id: String(tmdbId) });
  if (type === "tv") {
    params.set("season", String(season || 1));
    params.set("episode", String(episode || 1));
  }
  if (releaseHint) params.set("release", releaseHint.slice(0, 200));
  return cachedFetchJson<SubtitlesResponse>(
    apiUrl(`/api/subtitles?${params.toString()}`),
    30000,
    (data) => data.status !== "error",
  );
}

/** Absolute URL MX Player fetches the normalized .srt from. */
export function subtitleFileUrl(option: SubtitleOption): string {
  return apiUrl(option.url);
}

const RELEASE_TOKENS = [
  "2160p", "1080p", "720p", "480p", "bluray", "blu-ray", "web-dl", "webdl",
  "webrip", "hdtv", "dvdrip", "x264", "x265", "hevc", "remux", "atmos",
];

/**
 * Auto-pick: the server already ranks by downloads/rating/trust; when the
 * file about to play is known, a subtitle whose release tokens match it
 * (same quality/source/group) wins, because its timings line up.
 */
export function pickBestSubtitle(
  items: SubtitleOption[],
  releaseHint = "",
): SubtitleOption | null {
  if (items.length === 0) return null;
  const hint = releaseHint.toLowerCase();
  if (!hint) return items[0];
  const group = hint.match(/-([a-z0-9]+)(?:\.[a-z0-9]{2,4})?$/)?.[1];
  let best = items[0];
  let bestScore = -Infinity;
  for (const item of items) {
    const text = `${item.release} ${item.filename}`.toLowerCase();
    let score = item.score;
    for (const token of RELEASE_TOKENS) {
      if (hint.includes(token) && text.includes(token)) score += 6;
    }
    if (group && group.length >= 3 && text.includes(group)) score += 15;
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  return best;
}

/** Subtitle to attach for one direct row, or null when it must not attach:
 * toggle off, nothing chosen, or the row already has burned-in subtitles. */
export function subtitleForDirectRow(
  kind: "dub" | "softsub" | "",
  enabled: boolean,
  chosen: SubtitleOption | null,
): { url: string; name: string } | null {
  if (!enabled || !chosen || kind === "softsub") return null;
  return { url: subtitleFileUrl(chosen), name: "فارسی" };
}
