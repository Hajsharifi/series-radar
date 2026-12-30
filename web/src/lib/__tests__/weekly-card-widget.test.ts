import { describe, expect, it } from "vitest";
import { buildWeeklyCardModel, WEEKLY_CARD_MAX_ITEMS } from "../weekly-card";
import { selectWidgetItems, type WidgetCandidate } from "../widget-items";
import type { CalendarDay, CalendarEntry } from "../calendar";

const days: CalendarDay[] = [
  { key: "2026-12-26", weekday: "شنبه", jalali: "۵ دی", relative: "", isToday: false, isPast: true },
  { key: "2026-12-30", weekday: "چهارشنبه", jalali: "۹ دی", relative: "امروز", isToday: true, isPast: false },
  { key: "2027-01-01", weekday: "جمعه", jalali: "۱۱ دی", relative: "", isToday: false, isPast: false },
];

function entry(day: string, title: string, episode = 1): CalendarEntry {
  return {
    key: `${day}-${title}-${episode}`, day, showId: 1, title,
    season: 1, episode, path: "/tv/1",
  };
}

describe("buildWeeklyCardModel", () => {
  it("groups by day, labels today and counts overflow honestly", () => {
    const entries = [
      entry("2026-12-26", "الف"),
      entry("2026-12-30", "ب", 2),
      ...Array.from({ length: WEEKLY_CARD_MAX_ITEMS }, (_, i) =>
        entry("2027-01-01", `ج${i}`, i + 1),
      ),
    ];
    const model = buildWeeklyCardModel(days, entries, "۵ تا ۱۱ دی", "این هفته");
    expect(model.title).toContain("این هفته");
    expect(model.total).toBe(entries.length);
    expect(model.lines[1].dayLabel).toBe("امروز");
    expect(model.lines[1].items[0]).toContain("قسمت");
    expect(model.overflow).toBe(2);
  });

  it("empty week stays empty", () => {
    const model = buildWeeklyCardModel(days, [], "۵ تا ۱۱ دی", "این هفته");
    expect(model.lines).toEqual([]);
    expect(model.total).toBe(0);
  });
});

describe("selectWidgetItems", () => {
  const candidate = (partial: Partial<WidgetCandidate>): WidgetCandidate => ({
    id: 1, title: "T", subtitle: "s", type: "series",
    day: "2026-12-30", at: 0, ...partial,
  });

  it("prefers today/tomorrow starred episodes with day labels", () => {
    const items = selectWidgetItems(
      [
        candidate({ id: 3, title: "بعدی", day: "2027-01-05", at: 300 }),
        candidate({ id: 2, title: "فردا", day: "2026-12-31", at: 200 }),
        candidate({ id: 1, title: "امروز", day: "2026-12-30", at: 100 }),
        candidate({ id: 4, title: "گذشته", day: "2026-12-29", at: 50 }),
      ],
      "2026-12-30",
      () => "جمعه",
    );
    expect(items.map((i) => [i.title, i.dayLabel])).toEqual([
      ["امروز", "امروز"],
      ["فردا", "فردا"],
    ]);
  });

  it("falls back to next upcoming with weekday label and dedupes", () => {
    const items = selectWidgetItems(
      [
        candidate({ id: 1, day: "2027-01-02", at: 10 }),
        candidate({ id: 1, day: "2027-01-02", at: 10 }),
      ],
      "2026-12-30",
      () => "شنبه",
    );
    expect(items).toHaveLength(1);
    expect(items[0].dayLabel).toBe("شنبه");
  });
});
