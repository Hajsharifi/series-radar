/**
 * Release calendar + continue-watching derivation.
 *
 * Data comes from the bounded `/api/calendar` batch (episodes inside the
 * visible window, the aired part of the latest season, and any season the
 * client explicitly asks for). Everything here is pure date/episode logic
 * over that payload so grouping, week navigation and the next-episode rule
 * are testable without React or the network.
 *
 * Dates are plain `YYYY-MM-DD` air days in Tehran terms. TMDB publishes a
 * date, not a broadcast clock, so no airtime is ever invented: entries are
 * labelled «امروز» / «فردا» / «دیروز» / weekday / Jalali date.
 */

import { API_BASE } from "./api";
import { jalaliFromDay, tehranNow, toIsoDay, toPersianDigits } from "./date";
import { cachedFetchJson } from "./offline";

export interface CalendarEpisode {
  id: number | null;
  season: number;
  number: number;
  name?: string | null;
  airdate?: string | null;
}

export interface CalendarSeasonStat {
  season: number;
  total: number;
  aired: number;
}

export interface CalendarShow {
  id: number;
  title: string;
  originalTitle?: string | null;
  posterPath?: string | null;
  backdropPath?: string | null;
  status?: string | null;
  numberOfSeasons?: number | null;
  nextEpisode?: CalendarEpisode | null;
  lastAired?: CalendarEpisode | null;
  seasonStats: CalendarSeasonStat[];
  episodes: CalendarEpisode[];
  error?: boolean;
}

export interface CalendarPayload {
  from: string;
  to: string;
  today: string;
  shows: CalendarShow[];
}

export function tehranToday(): string {
  const now = tehranNow();
  return toIsoDay({ y: now.y, m: now.m, d: now.d });
}

/** Shift a plain day by whole days (UTC arithmetic, no timezone drift). */
export function shiftDay(day: string, days: number): string {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return toIsoDay({
    y: date.getUTCFullYear(),
    m: date.getUTCMonth() + 1,
    d: date.getUTCDate(),
  });
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function dayDiff(from: string, to: string): number {
  const parse = (day: string) => {
    const [y, m, d] = day.split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((parse(to) - parse(from)) / 86_400_000);
}

const WEEKDAYS_FA = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];

/** Persian weekday name of a plain day. */
export function weekdayFa(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return WEEKDAYS_FA[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export interface CalendarDay {
  key: string;
  weekday: string;
  jalali: string;
  relative: string;
  isToday: boolean;
  isPast: boolean;
}

/**
 * The Persian week (Saturday…Friday) containing today, shifted by
 * `weekOffset` whole weeks. Negative offsets show recent episodes,
 * positive ones upcoming weeks.
 */
export function weekDays(weekOffset: number, today: string = tehranToday()): CalendarDay[] {
  const [y, m, d] = today.split("-").map(Number);
  const utcWeekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun … 6=Sat
  const sinceSaturday = (utcWeekday + 1) % 7;
  const start = shiftDay(today, -sinceSaturday + weekOffset * 7);
  return Array.from({ length: 7 }, (_, index) => {
    const key = shiftDay(start, index);
    return {
      key,
      weekday: weekdayFa(key),
      jalali: jalaliFromDay(key),
      relative: relativeDayLabel(key, today),
      isToday: key === today,
      isPast: key < today,
    };
  });
}

/** «امروز» / «فردا» / «دیروز» / weekday within a week / Jalali date. */
export function relativeDayLabel(day: string, today: string = tehranToday()): string {
  const diff = dayDiff(today, day);
  if (diff === 0) return "امروز";
  if (diff === 1) return "فردا";
  if (diff === -1) return "دیروز";
  if (diff > 1 && diff < 7) return weekdayFa(day);
  if (diff < -1 && diff > -7) return weekdayFa(day);
  return jalaliFromDay(day);
}

/** `S02E05` plus the Persian فصل/قسمت wording used across the app. */
export function episodeCode(season: number, episode: number): string {
  return `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;
}

export function episodeLabelFa(season: number, episode: number): string {
  return `فصل ${toPersianDigits(season)} · قسمت ${toPersianDigits(episode)}`;
}

export interface CalendarEntry {
  key: string;
  day: string;
  showId: number;
  title: string;
  originalTitle?: string | null;
  posterPath?: string | null;
  posterOriginal?: string | null;
  season: number;
  episode: number;
  episodeName?: string | null;
  /** Detail page with the sources panel preselected to this episode. */
  path: string;
}

/**
 * Flatten the batch into calendar entries inside `days`. Several episodes
 * of one show in the same week all appear (a double episode or a daily
 * show); exact duplicates from overlapping sources collapse.
 */
export function calendarEntries(
  shows: CalendarShow[],
  days: Array<Pick<CalendarDay, "key">>,
): CalendarEntry[] {
  const valid = new Set(days.map((day) => day.key));
  const seen = new Set<string>();
  const entries: CalendarEntry[] = [];
  for (const show of shows) {
    if (show.error) continue;
    for (const episode of show.episodes ?? []) {
      if (!episode.airdate || !valid.has(episode.airdate)) continue;
      const key = `${show.id}:${episode.season}:${episode.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        key,
        day: episode.airdate,
        showId: show.id,
        title: show.title,
        originalTitle: show.originalTitle,
        posterPath: show.posterPath,
        posterOriginal: show.backdropPath ?? show.posterPath,
        season: episode.season,
        episode: episode.number,
        episodeName: episode.name,
        path: `/tv/${show.id}?season=${episode.season}&episode=${episode.number}&sources=1`,
      });
    }
  }
  return entries.sort(
    (a, b) =>
      a.day.localeCompare(b.day) ||
      a.title.localeCompare(b.title, "fa") ||
      a.season - b.season ||
      a.episode - b.episode,
  );
}

export function groupEntriesByDay(entries: CalendarEntry[]): Map<string, CalendarEntry[]> {
  const map = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    const list = map.get(entry.day);
    if (list) list.push(entry);
    else map.set(entry.day, [entry]);
  }
  return map;
}

/** Fetch the bounded calendar batch. `extra` = `id:season` pairs. */
export async function fetchCalendar(
  ids: number[],
  from: string,
  to: string,
  extra: string[] = [],
): Promise<CalendarPayload> {
  const params = new URLSearchParams({
    ids: ids.slice(0, 50).join(","),
    from,
    to,
  });
  if (extra.length > 0) params.set("extra", extra.slice(0, 50).join(","));
  return cachedFetchJson<CalendarPayload>(
    `${API_BASE}/api/calendar?${params.toString()}`,
    20000,
  );
}

// --- continue watching -----------------------------------------------------

export interface NextEpisodeResult {
  /** The aired episode to offer next, or null when caught up / unknown. */
  next: CalendarEpisode | null;
  /** True when nothing aired is left after the last-played episode. */
  caughtUp: boolean;
  /** Announced future episode, when the show has one. */
  upcoming: CalendarEpisode | null;
  /** Season the progress bar describes (next episode's, else last played). */
  progressSeason: number;
  /** Aired episodes in that season (0 when unknown). */
  airedInSeason: number;
  /** Episodes of that season at or before the last-played position. */
  playedInSeason: number;
  /** Watched-marked episodes in that season. */
  watchedInSeason: number;
}

function position(episode: Pick<CalendarEpisode, "season" | "number">): number {
  return episode.season * 10000 + episode.number;
}

/**
 * The continue-watching rule, from explicit signals only:
 * next = first *aired* episode after the last-played one, skipping any the
 * user already marked watched. When none is left the user is caught up
 * («به‌روز هستی») and the announced next episode, if any, is reported
 * separately instead of being offered as playable.
 */
export function nextEpisodeToWatch(
  show: CalendarShow | undefined,
  lastPlayed: { season: number; episode: number },
  watchedEpisodeIds: ReadonlySet<number> = new Set(),
  today: string = tehranToday(),
): NextEpisodeResult {
  const episodes = [...(show?.episodes ?? [])]
    .filter((episode) => episode.season > 0 && episode.number > 0)
    .sort((a, b) => position(a) - position(b));
  const lastPosition = position({ season: lastPlayed.season, number: lastPlayed.episode });
  const aired = episodes.filter(
    (episode) => episode.airdate && episode.airdate <= today,
  );
  const next =
    aired.find(
      (episode) =>
        position(episode) > lastPosition &&
        !(episode.id && watchedEpisodeIds.has(episode.id)),
    ) ?? null;

  const upcomingRaw = show?.nextEpisode ?? null;
  const upcoming =
    upcomingRaw && upcomingRaw.airdate && upcomingRaw.airdate > today
      ? {
          id: upcomingRaw.id ?? null,
          season: upcomingRaw.season,
          number: upcomingRaw.number,
          name: upcomingRaw.name,
          airdate: upcomingRaw.airdate,
        }
      : null;

  const progressSeason = next?.season ?? lastPlayed.season;
  const stat = show?.seasonStats?.find((item) => item.season === progressSeason);
  const seasonAired = aired.filter((episode) => episode.season === progressSeason);
  const airedInSeason = stat?.aired ?? seasonAired.length;
  const playedInSeason =
    progressSeason === lastPlayed.season
      ? Math.min(lastPlayed.episode, airedInSeason || lastPlayed.episode)
      : 0;
  const watchedInSeason = seasonAired.filter(
    (episode) => episode.id && watchedEpisodeIds.has(episode.id),
  ).length;

  return {
    next,
    caughtUp: next === null && Boolean(show) && !show?.error,
    upcoming,
    progressSeason,
    airedInSeason,
    playedInSeason,
    watchedInSeason,
  };
}
