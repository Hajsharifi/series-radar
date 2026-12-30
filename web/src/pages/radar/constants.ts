/**
 * Radar page constants + pure helpers, split out of RadarPage.tsx (v1.30)
 * so the page component only carries state and layout. No behaviour change.
 */

import type { ShowFilters } from "../../hooks/useSchedule";
import { CATEGORY_LABEL } from "../../lib/labels";
import type { RadarSort } from "../../lib/radar-url";
import type { Show } from "../../types";

export const FILTERS: Array<{ key: ShowFilters["category"]; label: string }> = [
  { key: "all", label: "همه" },
  { key: "new", label: CATEGORY_LABEL.new },
  { key: "returning", label: CATEGORY_LABEL.returning },
];

export const GENRES = ["Drama", "Comedy", "Crime", "Thriller", "Sci-Fi", "Fantasy", "Animation", "Documentary"];

export const SORT_OPTIONS: Array<{ key: RadarSort; label: string }> = [
  { key: "date", label: "تاریخ پخش" },
  { key: "rating", label: "امتیاز" },
  { key: "popularity", label: "محبوبیت" },
  { key: "alphabetical", label: "الفبا" },
];

export const UNSCRIPTED_GENRES = new Set([
  "Reality", "Talk Show", "Talk", "Game Show", "رئالیتی", "تاک‌شو", "مسابقه",
]);

export function isUnscripted(show: Show): boolean {
  return (show.genres ?? []).some((genre) => UNSCRIPTED_GENRES.has(genre));
}

export const LANGUAGE_FILTERS = [
  { key: "all", label: "همهٔ زبان‌ها" },
  { key: "en", label: "انگلیسی" },
  { key: "ko", label: "کره‌ای" },
  { key: "ja", label: "ژاپنی" },
  { key: "es", label: "اسپانیایی" },
  { key: "tr", label: "ترکی" },
  { key: "hi", label: "هندی" },
  { key: "ar", label: "عربی" },
];

export const COUNTRY_FILTERS = [
  { key: "all", label: "همهٔ کشورها" },
  { key: "US", label: "آمریکا" },
  { key: "GB", label: "بریتانیا" },
  { key: "KR", label: "کره جنوبی" },
  { key: "JP", label: "ژاپن" },
  { key: "ES", label: "اسپانیا" },
  { key: "TR", label: "ترکیه" },
  { key: "IN", label: "هند" },
  { key: "CA", label: "کانادا" },
  { key: "AU", label: "استرالیا" },
  { key: "FR", label: "فرانسه" },
  { key: "DE", label: "آلمان" },
];

export function languageKey(value?: string | null): string {
  if (!value) return "";
  const key = value.trim().toLowerCase();
  const map: Record<string, string> = {
    en: "en", english: "en",
    ko: "ko", korean: "ko",
    ja: "ja", japanese: "ja",
    es: "es", spanish: "es",
    tr: "tr", turkish: "tr",
    hi: "hi", hindi: "hi",
    ar: "ar", arabic: "ar",
  };
  return map[key] ?? key;
}
