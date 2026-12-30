/**
 * Home-screen widget data (v1.30): today's and tomorrow's episodes of
 * starred shows first (Tehran days), falling back to the next upcoming
 * items with an honest day label when nothing airs today/tomorrow.
 * Pure selection, unit-tested; NativeReminders feeds it schedule data.
 */

export interface WidgetCandidate {
  id: number;
  title: string;
  subtitle: string;
  type: "series" | "movie";
  posterUrl?: string;
  /** Tehran calendar day YYYY-MM-DD the episode/movie lands on. */
  day: string;
  /** Sort instant (ms). */
  at: number;
}

export interface WidgetItem {
  id: number;
  title: string;
  subtitle: string;
  type: "series" | "movie";
  posterUrl?: string;
  dayLabel: string;
}

export const WIDGET_MAX_ITEMS = 6;

export function shiftDayIso(day: string, delta: number): string {
  const date = new Date(`${day}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + delta);
  return date.toISOString().slice(0, 10);
}

/**
 * @param today Tehran today YYYY-MM-DD
 * @param weekdayLabel label for days beyond tomorrow (e.g. weekday name)
 */
export function selectWidgetItems(
  candidates: WidgetCandidate[],
  today: string,
  weekdayLabel: (day: string) => string,
  max = WIDGET_MAX_ITEMS,
): WidgetItem[] {
  const tomorrow = shiftDayIso(today, 1);
  const sorted = [...candidates]
    .filter((item) => item.day >= today && item.title)
    .sort((a, b) => a.at - b.at || a.title.localeCompare(b.title));
  const seen = new Set<string>();
  const deduped = sorted.filter((item) => {
    const key = `${item.type}:${item.id}:${item.day}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const near = deduped.filter(
    (item) => item.day === today || item.day === tomorrow,
  );
  const chosen = (near.length > 0 ? near : deduped).slice(0, max);
  return chosen.map((item) => ({
    id: item.id,
    title: item.title,
    subtitle: item.subtitle,
    type: item.type,
    posterUrl: item.posterUrl,
    dayLabel:
      item.day === today
        ? "امروز"
        : item.day === tomorrow
          ? "فردا"
          : weekdayLabel(item.day),
  }));
}
