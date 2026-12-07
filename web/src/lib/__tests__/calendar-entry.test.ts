import { describe, expect, it } from "vitest";
import {
  UNKNOWN_CLOCK,
  byClock,
  entryBadge,
  entryClock,
  entrySource,
  providesBroadcastTime,
} from "../calendar-entry";
import { tehranClock } from "../date";
import type { CalendarItem } from "../calendar-entry";

/** A TVMaze entry: a real wall-clock airtime. */
const tvmazeShow = {
  source: "tvmaze" as const,
  airstamp: "2027-03-21T17:00:00Z",
  airtime: "20:30",
};

/** A TMDB entry: our API gives a date-only placeholder, never a time. */
const tmdbShow = {
  source: "tmdb" as const,
  airstamp: "2027-03-21T12:00:00Z",
  airtime: null,
};

describe("calendar provenance", () => {
  it("keeps each entry's own source", () => {
    expect(entrySource(tvmazeShow)).toBe("tvmaze");
    expect(entrySource(tmdbShow)).toBe("tmdb");
    // A cached entry with no source is TMDB, the only source our API serves.
    expect(entrySource({ airstamp: "2027-03-21T12:00:00Z" })).toBe("tmdb");
  });

  it("surfaces the clock when the source provides one", () => {
    expect(providesBroadcastTime(tvmazeShow)).toBe(true);
    expect(entryClock(tvmazeShow)).toBe(tehranClock(tvmazeShow.airstamp));
    expect(entryClock(tvmazeShow)).toBe("۲۰:۳۰");
  });

  it("never fabricates a clock for a date-only TMDB stamp", () => {
    // tmdb-tv.ts builds airstamp as `${airDate}T12:00:00Z`; rendering it would
    // tell the user "۱۲:۰۰" — a time no source ever published.
    expect(providesBroadcastTime(tmdbShow)).toBe(false);
    expect(entryClock(tmdbShow)).toBe(UNKNOWN_CLOCK);
    // The stamp exists (it drives the day bucket) but is not a broadcast time.
    expect(tmdbShow.airstamp).not.toBeNull();
  });

  it("surfaces a clock for a TMDB entry that does carry an airtime", () => {
    expect(entryClock({ source: "tmdb", airtime: "21:00", airstamp: "2027-03-21T17:30:00Z" })).toBe("۲۱:۰۰");
  });
});

describe("calendar badges", () => {
  it("labels the radar source and the on-the-air source", () => {
    expect(entryBadge({ kind: "series", source: "tvmaze" }).text).toBe("رادار");
    expect(entryBadge({ kind: "series", source: "tmdb" }).text).toBe("روی آنتن");
  });

  it("labels a movie by its release kind", () => {
    expect(entryBadge({ kind: "movie", subtitle: "اکران سینمایی", source: "tmdb" }).text).toBe("اکران");
    expect(entryBadge({ kind: "movie", subtitle: "انتشار دیجیتال", source: "tmdb" }).text).toBe("دیجیتال");
    // A movie with an unknown subtitle still gets a movie badge, not a series one.
    expect(entryBadge({ kind: "movie", subtitle: "یکشنبه", source: "tmdb" }).text).toBe("اکران");
  });
});

describe("calendar ordering", () => {
  const item = (clock: string, title: string): CalendarItem => ({
    key: title,
    day: "2027-03-21",
    title,
    subtitle: "",
    clock,
    path: "/",
    source: "tmdb",
    kind: "series",
    favorite: false,
  });

  it("puts entries with a real airtime before unknown clocks", () => {
    const unknown = item(UNKNOWN_CLOCK, "الف");
    const known = item("۲۰:۳۰", "ب");
    expect([unknown, known].sort(byClock)).toEqual([known, unknown]);
  });

  it("orders equal clocks by Persian title", () => {
    const first = item("۲۰:۳۰", "الف");
    const second = item("۲۰:۳۰", "ب");
    expect([second, first].sort(byClock).map((entry) => entry.title)).toEqual(["الف", "ب"]);
  });
});