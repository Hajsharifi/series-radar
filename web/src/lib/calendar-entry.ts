/**
 * Calendar entry derivation: which source an entry came from, whether that
 * source publishes a broadcast time, and how the entry is labelled and ordered.
 *
 * Kept free of React so the provenance rules are testable: a TVMaze entry
 * carries a real wall clock, while our API's TMDB entries only ever carry a
 * date (`tmdb-tv.ts` builds airstamp as `${airDate}T12:00:00Z`). Rendering that
 * placeholder as a clock would fabricate an airtime, so it becomes
 * `UNKNOWN_CLOCK` — but the date still drives the day the entry is filed under.
 */

import { tehranClock } from "./date";

export type CalendarSource = "tmdb" | "tvmaze";

export interface CalendarItem {
  key: string;
  day: string;
  title: string;
  subtitle: string;
  clock: string;
  path: string;
  source: CalendarSource;
  kind: "series" | "movie";
  posterPath?: string | null;
  posterOriginal?: string | null;
  favorite: boolean;
}

export const UNKNOWN_CLOCK = "زمان اعلام نشده";

/** The fields that decide provenance; a full `Show` satisfies it. */
export interface CalendarShow {
  source?: CalendarSource | null;
  airstamp?: string | null;
  airtime?: string | null;
}

/** Which source produced this entry (a cached entry without one is TMDB). */
export function entrySource(show: CalendarShow): CalendarSource {
  return show.source === "tvmaze" ? "tvmaze" : "tmdb";
}

/** True when the source really publishes a broadcast time for this entry. */
export function providesBroadcastTime(show: CalendarShow): boolean {
  if (entrySource(show) === "tvmaze") return true;
  // A TMDB entry only counts when it carries an explicit airtime.
  return typeof show.airtime === "string" && show.airtime.trim().length > 0;
}

/** The clock to show: the real airtime, or the explicit "unknown" label. */
export function entryClock(show: CalendarShow): string {
  if (providesBroadcastTime(show) && show.airstamp) {
    return show.airtime ? toPersianClock(show.airtime) : tehranClock(show.airstamp);
  }
  return UNKNOWN_CLOCK;
}

/** "20:30" → "۲۰:۳۰" (the API/legacy data stores 24h times as digits). */
function toPersianClock(airtime: string): string {
  return airtime.replace(/\d/g, (digit) => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]);
}

/** Badge for an entry: movies are labelled by release kind, series by source. */
export function entryBadge(item: Partial<Pick<CalendarItem, "kind" | "subtitle" | "source">>): {
  text: string;
  className: string;
} {
  if (item.kind === "movie") {

    return item.subtitle === "انتشار دیجیتال"
      ? { text: "دیجیتال", className: "bg-emerald-400/90 text-emerald-950" }
      : { text: "اکران", className: "bg-sky-400/90 text-sky-950" };
  }
  return entrySource(item) === "tvmaze"
    ? { text: "رادار", className: "bg-amber-400/90 text-ink-950" }
    : { text: "روی آنتن", className: "bg-sky-400/90 text-sky-950" };
}

/** Entries with a real airtime first, unknown clocks last, then by title. */
export function byClock(a: CalendarItem, b: CalendarItem): number {
  const aKnown = a.clock === UNKNOWN_CLOCK ? 1 : 0;
  const bKnown = b.clock === UNKNOWN_CLOCK ? 1 : 0;
  if (aKnown !== bKnown) return aKnown - bKnown;
  return a.clock.localeCompare(b.clock) || a.title.localeCompare(b.title, "fa");
}