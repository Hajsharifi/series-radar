import { describe, expect, it } from "vitest";
import {
  calendarEntries,
  episodeCode,
  groupEntriesByDay,
  nextEpisodeToWatch,
  relativeDayLabel,
  weekDays,
  type CalendarShow,
} from "../calendar";

// 2026-12-27 is a Sunday; the Persian week runs Sat 2026-12-26 … Fri 2027-01-01.
const TODAY = "2026-12-27";

function show(episodes: CalendarShow["episodes"], extra: Partial<CalendarShow> = {}): CalendarShow {
  return {
    id: 7,
    title: "سریال نمونه",
    posterPath: "/p.jpg",
    seasonStats: [{ season: 2, total: 6, aired: 4 }],
    episodes,
    ...extra,
  };
}

const EPISODES = [
  { id: 201, season: 2, number: 1, name: "آغاز", airdate: "2026-12-02" },
  { id: 202, season: 2, number: 2, name: null, airdate: "2026-12-09" },
  { id: 203, season: 2, number: 3, name: null, airdate: "2026-12-23" },
  { id: 204, season: 2, number: 4, name: null, airdate: "2026-12-26" },
  { id: 205, season: 2, number: 5, name: null, airdate: "2026-12-30" },
  { id: 206, season: 2, number: 6, name: null, airdate: "2027-01-06" },
];

describe("Persian week", () => {
  it("starts on Saturday and labels today", () => {
    const days = weekDays(0, TODAY);
    expect(days.map((day) => day.key)).toEqual([
      "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29",
      "2026-12-30", "2026-12-31", "2027-01-01",
    ]);
    expect(days[0].weekday).toBe("شنبه");
    expect(days[1].isToday).toBe(true);
    expect(days[1].relative).toBe("امروز");
    expect(days[0].isPast).toBe(true);
    // Jalali display, not Gregorian.
    expect(days[1].jalali).toContain("دی");
  });

  it("navigates whole weeks backwards (recent) and forwards (upcoming)", () => {
    expect(weekDays(-1, TODAY)[0].key).toBe("2026-12-19");
    expect(weekDays(-1, TODAY)[6].key).toBe("2026-12-25");
    expect(weekDays(1, TODAY)[0].key).toBe("2027-01-02");
    expect(weekDays(2, TODAY)[0].key).toBe("2027-01-09");
  });

  it("labels relative days honestly", () => {
    expect(relativeDayLabel("2026-12-27", TODAY)).toBe("امروز");
    expect(relativeDayLabel("2026-12-28", TODAY)).toBe("فردا");
    expect(relativeDayLabel("2026-12-26", TODAY)).toBe("دیروز");
    expect(relativeDayLabel("2026-12-30", TODAY)).toBe("چهارشنبه");
    expect(relativeDayLabel("2027-02-01", TODAY)).toContain("بهمن");
  });
});

describe("calendar entries", () => {
  it("keeps several episodes of one show in a week and dedupes repeats", () => {
    const days = weekDays(0, TODAY);
    const entries = calendarEntries([show(EPISODES), show(EPISODES)], days);
    // S02E04 (Sat, recent) and S02E05 (Wed, upcoming); the rest is outside.
    expect(entries.map((entry) => episodeCode(entry.season, entry.episode))).toEqual([
      "S02E04",
      "S02E05",
    ]);
    expect(entries[0].path).toBe("/tv/7?season=2&episode=4&sources=1");
    const grouped = groupEntriesByDay(entries);
    expect(grouped.get("2026-12-26")).toHaveLength(1);
    expect(grouped.get("2026-12-30")).toHaveLength(1);
  });

  it("shows last week's episodes when navigating back", () => {
    const entries = calendarEntries([show(EPISODES)], weekDays(-1, TODAY));
    expect(entries.map((entry) => entry.episode)).toEqual([3]);
  });

  it("skips broken shows and dateless episodes", () => {
    const broken = show(EPISODES, { error: true });
    const dateless = show([{ id: 1, season: 1, number: 1, airdate: null }]);
    expect(calendarEntries([broken, dateless], weekDays(0, TODAY))).toEqual([]);
  });
});

describe("next episode to watch", () => {
  it("offers the first aired episode after the last played one", () => {
    const result = nextEpisodeToWatch(show(EPISODES), { season: 2, episode: 3 }, new Set(), TODAY);
    expect(result.next?.number).toBe(4);
    expect(result.caughtUp).toBe(false);
    expect(result.progressSeason).toBe(2);
    expect(result.airedInSeason).toBe(4);
    expect(result.playedInSeason).toBe(3);
  });

  it("skips episodes already marked watched", () => {
    const result = nextEpisodeToWatch(
      show(EPISODES),
      { season: 2, episode: 3 },
      new Set([204]),
      TODAY,
    );
    // S02E05 has not aired yet, so skipping the watched S02E04 = caught up.
    expect(result.next).toBeNull();
    expect(result.caughtUp).toBe(true);
    expect(result.watchedInSeason).toBe(1);
  });

  it("crosses a season boundary", () => {
    const episodes = [
      { id: 110, season: 1, number: 10, airdate: "2026-12-20" },
      { id: 201, season: 2, number: 1, airdate: "2026-12-26" },
      { id: 202, season: 2, number: 2, airdate: "2027-01-02" },
    ];
    const result = nextEpisodeToWatch(
      show(episodes, { seasonStats: [{ season: 2, total: 2, aired: 1 }] }),
      { season: 1, episode: 10 },
      new Set(),
      TODAY,
    );
    expect(result.next).toMatchObject({ season: 2, number: 1 });
    expect(result.progressSeason).toBe(2);
    expect(result.playedInSeason).toBe(0);
  });

  it("reports caught-up with the announced upcoming episode, never as playable", () => {
    const result = nextEpisodeToWatch(
      show(EPISODES, {
        nextEpisode: { id: 205, season: 2, number: 5, airdate: "2026-12-30" },
      }),
      { season: 2, episode: 4 },
      new Set(),
      TODAY,
    );
    expect(result.next).toBeNull();
    expect(result.caughtUp).toBe(true);
    expect(result.upcoming).toMatchObject({ season: 2, number: 5, airdate: "2026-12-30" });
    expect(result.playedInSeason).toBe(4);
  });

  it("does not claim caught-up when the show data is missing", () => {
    const result = nextEpisodeToWatch(undefined, { season: 1, episode: 1 }, new Set(), TODAY);
    expect(result.next).toBeNull();
    expect(result.caughtUp).toBe(false);
  });
});
