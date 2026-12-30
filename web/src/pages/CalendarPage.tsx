import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronLeft, ChevronRight, ImageDown, Share2, Star, X } from "lucide-react";
import { useFavorites } from "../hooks/useFavorites";
import { useMovieCatalog, useMovieFavorites } from "../hooks/useMovies";
import { usePullToRefresh } from "../hooks/usePullToRefresh";
import {
  calendarEntries,
  episodeCode,
  episodeLabelFa,
  fetchCalendar,
  groupEntriesByDay,
  relativeDayLabel,
  shiftDay,
  tehranToday,
  weekDays,
  type CalendarDay,
  type CalendarEntry,
} from "../lib/calendar";
import {
  jalaliDateParts,
  jalaliFromDay,
  jalaliParts,
  toPersianDigits,
} from "../lib/date";
import { movieStage } from "../lib/movies";
import { useAvailability } from "../lib/availability";
import { Poster } from "../components/Poster";
import { buildIcs, downloadTextFile, icsFilename } from "../lib/ics";
import { EmptyState } from "../components/StateViews";
import {
  hasSaveImageFile,
  isNativeApp,
  saveCalendarFile,
  saveImageFileNative,
} from "../lib/native";
import {
  blobToBase64,
  buildWeeklyCardModel,
  canvasToPngBlob,
  drawWeeklyCard,
} from "../lib/weekly-card";
import type { Show } from "../types";

/**
 * تقویم پخش: قسمت‌های سریال‌های ستاره‌شده در هفتهٔ جاری (شنبه تا جمعه،
 * شمسی) با امکان رفتن به هفته‌های قبل (قسمت‌های اخیر) و بعد، به‌علاوهٔ
 * اکران/انتشار دیجیتال فیلم‌های ستاره‌شده. دادهٔ قسمت‌ها از دستهٔ محدود
 * `/api/calendar` می‌آید؛ تاریخ پخش فقط روز است و ساعت ساخته نمی‌شود.
 */

interface MovieEntry {
  key: string;
  day: string;
  movieId: number;
  title: string;
  subtitle: string;
  posterPath?: string | null;
  posterOriginal?: string | null;
}

function monthDays(today: string): CalendarDay[] {
  const [y, m, d] = today.split("-").map(Number);
  const todayJalali = jalaliParts(new Date(y, m - 1, d, 12));
  const start = shiftDay(today, -(todayJalali.jd - 1));
  const days: CalendarDay[] = [];
  for (let index = 0; index < 32; index += 1) {
    const key = shiftDay(start, index);
    const [ky, km, kd] = key.split("-").map(Number);
    const jalali = jalaliParts(new Date(ky, km - 1, kd, 12));
    if (index > 0 && jalali.jd === 1) break;
    days.push({
      key,
      weekday: "",
      jalali: jalaliFromDay(key),
      relative: relativeDayLabel(key, today),
      isToday: key === today,
      isPast: key < today,
    });
  }
  return days;
}

/**
 * Dub/sub chips for one aired episode. Availability is title-level with a
 * latest-episode marker, so a chip is shown only when that marker has
 * reached this episode — a future episode never claims a dub that cannot
 * exist yet.
 */
function EpisodeAvailability({ entry, today }: { entry: CalendarEntry; today: string }) {
  const availability = useAvailability("tv", entry.showId, entry.day <= today);
  if (entry.day > today || !availability || (!availability.dub && !availability.sub)) {
    return null;
  }
  const latest = availability.latestEpisode;
  if (
    latest &&
    (latest.season < entry.season ||
      (latest.season === entry.season && latest.episode < entry.episode))
  ) {
    return null;
  }
  const chip =
    "inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-micro font-semibold ring-1";
  return (
    <>
      {availability.dub && (
        <span className={`${chip} bg-emerald-400/15 text-emerald-200 ring-emerald-400/30`}>
          دوبله
        </span>
      )}
      {availability.sub && (
        <span className={`${chip} bg-sky-400/15 text-sky-200 ring-sky-400/30`}>
          زیرنویس‌چسبیده
        </span>
      )}
    </>
  );
}

export default function CalendarPage() {
  const favorites = useFavorites();
  const movieFavorites = useMovieFavorites();
  const catalog = useMovieCatalog();
  const [view, setView] = useState<"week" | "month">("week");
  const [weekOffset, setWeekOffset] = useState(0);
  const [notice, setNotice] = useState("");
  const [cardUrl, setCardUrl] = useState<string | null>(null);
  const [cardBlob, setCardBlob] = useState<Blob | null>(null);
  const today = tehranToday();

  const days = useMemo(
    () => (view === "week" ? weekDays(weekOffset, today) : monthDays(today)),
    [view, weekOffset, today],
  );
  const from = days[0].key;
  const to = days[days.length - 1].key;

  // Only TMDB favourites have TMDB ids the calendar batch can resolve; a
  // legacy TVMaze favourite joins once the startup migration maps it.
  const favoriteIds = useMemo(() => {
    const seen = new Set<number>();
    for (const item of favorites.items) {
      if (item.source === "tmdb" && item.showId > 0) seen.add(item.showId);
    }
    return [...seen].slice(0, 50);
  }, [favorites.items]);

  const query = useQuery({
    queryKey: ["calendar", favoriteIds.join(","), from, to],
    queryFn: () => fetchCalendar(favoriteIds, from, to),
    enabled: favoriteIds.length > 0,
    staleTime: 30 * 60 * 1000,
    gcTime: 6 * 60 * 60 * 1000,
    retry: 1,
  });

  usePullToRefresh(() => void query.refetch(), { threshold: 80 });

  const entries = useMemo(
    () => calendarEntries(query.data?.shows ?? [], days),
    [query.data, days],
  );
  const byDay = useMemo(() => groupEntriesByDay(entries), [entries]);

  const movieEntries = useMemo(() => {
    const valid = new Set(days.map((day) => day.key));
    const result: MovieEntry[] = [];
    for (const movie of catalog.all) {
      if (!movieFavorites.ids.has(movie.id)) continue;
      const stage = movieStage(movie, today);
      let day: string | null = null;
      let subtitle = "";
      if (stage === "upcoming") {
        day = movie.theatricalDate ?? movie.releaseDate ?? null;
        subtitle = "اکران سینمایی";
      } else if (stage === "quality" && movie.digitalDate && movie.digitalDate > today) {
        day = movie.digitalDate;
        subtitle = "انتشار دیجیتال";
      }
      if (!day || !valid.has(day)) continue;
      result.push({
        key: `movie-${movie.id}-${subtitle}-${day}`,
        day,
        movieId: movie.id,
        title: movie.title,
        subtitle,
        posterPath: movie.posterPath,
        posterOriginal: movie.backdropPath,
      });
    }
    return result;
  }, [catalog.all, movieFavorites.ids, days, today]);

  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of entries) map.set(entry.day, (map.get(entry.day) ?? 0) + 1);
    for (const entry of movieEntries) map.set(entry.day, (map.get(entry.day) ?? 0) + 1);
    return map;
  }, [entries, movieEntries]);

  const rangeKey = `${view}:${from}`;
  const [picked, setPicked] = useState<{ range: string; day: string } | null>(null);
  const selected =
    picked && picked.range === rangeKey && days.some((day) => day.key === picked.day)
      ? picked.day
      : days.find((day) => day.isToday)?.key ??
        days.find((day) => counts.has(day.key))?.key ??
        days[0].key;
  const selectedDay = days.find((day) => day.key === selected) ?? days[0];
  const visible = byDay.get(selected) ?? [];
  const visibleMovies = movieEntries.filter((entry) => entry.day === selected);

  const monthLabel = useMemo(() => {
    if (view !== "month") return "";
    const [y, m, d] = days[0].key.split("-").map(Number);
    const parts = jalaliDateParts(new Date(y, m - 1, d, 12));
    return `${parts.month} ${parts.year}`;
  }, [view, days]);

  const leadingBlanks =
    view === "month"
      ? (new Date(`${days[0].key}T12:00:00Z`).getUTCDay() + 1) % 7
      : 0;

  function exportCalendar() {
    const items = [
      ...entries.map((entry) => ({
        key: entry.key,
        day: entry.day,
        title: entry.title,
        subtitle: episodeLabelFa(entry.season, entry.episode),
        clock: "زمان اعلام نشده",
      })),
      ...movieEntries.map((entry) => ({
        key: entry.key,
        day: entry.day,
        title: entry.title,
        subtitle: entry.subtitle,
        clock: "زمان اعلام نشده",
      })),
    ];
    if (items.length === 0) {
      setNotice("موردی برای خروجی وجود ندارد.");
      return;
    }
    const content = buildIcs(items);
    const filename = icsFilename();
    if (isNativeApp() && saveCalendarFile(filename, content)) {
      setNotice("فایل تقویم ذخیره شد.");
      window.setTimeout(() => setNotice(""), 4000);
      return;
    }
    downloadTextFile(filename, content, "text/calendar;charset=utf-8");
    setNotice("فایل تقویم دانلود شد.");
    window.setTimeout(() => setNotice(""), 4000);
  }

  async function makeWeeklyCard() {
    const model = buildWeeklyCardModel(
      days,
      entries,
      `${jalaliFromDay(from)} تا ${jalaliFromDay(to)}`,
      view === "week" ? weekTitle : "این ماه",
    );
    const canvas = document.createElement("canvas");
    try {
      await document.fonts?.ready;
    } catch {
      /* fallback font is fine */
    }
    drawWeeklyCard(canvas, model);
    const blob = await canvasToPngBlob(canvas);
    if (!blob) {
      setNotice("ساختن کارت تصویری ممکن نشد.");
      return;
    }
    if (cardUrl) URL.revokeObjectURL(cardUrl);
    setCardBlob(blob);
    setCardUrl(URL.createObjectURL(blob));
  }

  async function shareWeeklyCard() {
    if (!cardBlob) return;
    const file = new File([cardBlob], "series-radar-week.png", {
      type: "image/png",
    });
    const nav = navigator as Navigator & {
      canShare?: (data: { files: File[] }) => boolean;
      share?: (data: { files: File[]; title: string; text: string }) => Promise<void>;
    };
    if (nav.canShare?.({ files: [file] }) && nav.share) {
      try {
        await nav.share({
          files: [file],
          title: "قسمت‌های این هفته",
          text: "قسمت‌های این هفتهٔ سریال‌های ستاره‌شده‌ام در رادار سریال",
        });
        return;
      } catch {
        /* user cancelled or share failed: fall through to save */
      }
    }
    await saveWeeklyCard();
  }

  async function saveWeeklyCard() {
    if (!cardBlob) return;
    if (hasSaveImageFile()) {
      const base64 = await blobToBase64(cardBlob);
      if (saveImageFileNative("series-radar-week.png", base64)) {
        setNotice("کارت تصویری در پوشهٔ Downloads ذخیره شد.");
        return;
      }
    }
    const url = URL.createObjectURL(cardBlob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "series-radar-week.png";
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    setNotice(
      isNativeApp()
        ? "ذخیرهٔ مستقیم تصویر در نسخهٔ بعدی اپ می‌آید؛ اگر دانلود شروع نشد، از کارت اسکرین‌شات بگیر."
        : "کارت تصویری دانلود شد.",
    );
  }

  const weekTitle =
    weekOffset === 0
      ? "این هفته"
      : weekOffset === -1
        ? "هفتهٔ قبل"
        : weekOffset === 1
          ? "هفتهٔ بعد"
          : weekOffset < 0
            ? `${toPersianDigits(-weekOffset)} هفته قبل`
            : `${toPersianDigits(weekOffset)} هفته بعد`;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-caption font-medium tracking-wide text-amber-300/90">
            {view === "week" ? `برنامهٔ هفتگی · ${weekTitle}` : "برنامهٔ ماهانه"}
          </p>
          <h1 className="mt-1 text-2xl font-extrabold text-white">تقویم سریال‌ها و فیلم‌ها</h1>
          <p className="mt-1.5 text-xs leading-relaxed text-ink-300">
            قسمت‌های اخیر و پیش‌روی سریال‌های ستاره‌شده و اکران فیلم‌های ستاره‌شده، به تاریخ
            شمسی و وقت تهران. با ضربه روی هر قسمت، منابع پخش همان قسمت باز می‌شود.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setView(view === "week" ? "month" : "week")}
            className="rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-caption text-ink-200"
          >
            {view === "week" ? "نمای ماهانه" : "نمای هفتگی"}
          </button>
          <button
            type="button"
            onClick={exportCalendar}
            className="rounded-lg bg-emerald-400 px-3 py-2 text-caption font-semibold text-emerald-950"
          >
            خروجی تقویم
          </button>
          <button
            type="button"
            onClick={() => void makeWeeklyCard()}
            className="flex items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-2 text-caption font-semibold text-amber-950"
          >
            <ImageDown className="h-4 w-4" strokeWidth={2} />
            کارت تصویری هفته
          </button>
        </div>
      </header>

      {notice && (
        <p
          role="status"
          className="rounded-xl border border-emerald-400/20 bg-emerald-500/8 px-3 py-2 text-caption text-emerald-200"
        >
          {notice}
        </p>
      )}

      {view === "week" && (
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => setWeekOffset((value) => Math.max(-8, value - 1))}
            disabled={weekOffset <= -8}
            className="sr-no-tap flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-caption text-ink-200 disabled:opacity-40"
          >
            <ChevronRight className="h-4 w-4" strokeWidth={1.8} />
            هفتهٔ قبل
          </button>
          {weekOffset !== 0 ? (
            <button
              type="button"
              onClick={() => setWeekOffset(0)}
              className="sr-no-tap rounded-lg bg-amber-400/15 px-3 py-2 text-caption font-semibold text-amber-200"
            >
              برگشت به این هفته
            </button>
          ) : (
            <span className="text-caption text-muted">
              {jalaliFromDay(from)} تا {jalaliFromDay(to)}
            </span>
          )}
          <button
            type="button"
            onClick={() => setWeekOffset((value) => Math.min(8, value + 1))}
            disabled={weekOffset >= 8}
            className="sr-no-tap flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-caption text-ink-200 disabled:opacity-40"
          >
            هفتهٔ بعد
            <ChevronLeft className="h-4 w-4" strokeWidth={1.8} />
          </button>
        </div>
      )}

      {view === "week" ? (
        <div className="sr-hide-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 pb-1">
          {days.map((day) => {
            const count = counts.get(day.key) ?? 0;
            const active = selected === day.key;
            return (
              <button
                key={day.key}
                type="button"
                aria-pressed={active}
                onClick={() => setPicked({ range: rangeKey, day: day.key })}
                className={`sr-no-tap flex w-[74px] shrink-0 flex-col items-center rounded-card border px-2 py-2.5 transition ${
                  active ? "border-amber-400/60 bg-amber-400/15" : "border-edge/10 bg-panel/70"
                }`}
              >
                <span
                  className={`text-caption font-semibold ${active ? "text-amber-200" : "text-ink-300"}`}
                >
                  {day.isToday ? "امروز" : day.weekday}
                </span>
                <span className="mt-1 text-micro leading-tight text-muted">{day.jalali}</span>
                <span className="mt-1.5 grid h-5 min-w-5 place-items-center rounded-full bg-white/8 px-1 text-micro font-bold text-white">
                  {toPersianDigits(count)}
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <div className="rounded-card border border-edge/10 bg-panel/70 p-3">
          <div className="mb-2 flex items-center justify-between">
            <h2 className="text-sm font-bold text-white">{monthLabel}</h2>
            <span className="text-caption text-muted">{toPersianDigits(days.length)} روز</span>
          </div>
          <div className="grid grid-cols-7 gap-1 text-center">
            {["ش", "ی", "د", "س", "چ", "پ", "ج"].map((label) => (
              <span key={label} className="py-1 text-micro text-muted">
                {label}
              </span>
            ))}
            {Array.from({ length: leadingBlanks }).map((_, index) => (
              <span key={`blank-${index}`} />
            ))}
            {days.map((day) => {
              const count = counts.get(day.key) ?? 0;
              const active = selected === day.key;
              const dayNumber = day.jalali.split(" ")[0];
              return (
                <button
                  key={day.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setPicked({ range: rangeKey, day: day.key })}
                  className={`sr-no-tap flex min-h-12 flex-col items-center justify-center rounded-xl border text-caption transition ${
                    active
                      ? "border-amber-400/60 bg-amber-400/15 text-amber-100"
                      : day.isToday
                        ? "border-sky-400/40 bg-sky-400/10 text-sky-100"
                        : "border-edge/10 bg-black/20 text-ink-200"
                  }`}
                >
                  <span className="font-bold">{dayNumber}</span>
                  {count > 0 && (
                    <span className="mt-0.5 rounded-full bg-white/10 px-1.5 text-micro text-white">
                      {toPersianDigits(count)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex items-center justify-between">
        <h2 className="text-sm font-bold text-white">
          {selectedDay.isToday
            ? "امروز"
            : `${relativeDayLabel(selected, today)} · ${selectedDay.jalali}`}{" "}
          · {toPersianDigits(visible.length + visibleMovies.length)} مورد
        </h2>
        <span className="sr-no-tap flex items-center gap-1 rounded-full bg-amber-400/15 px-3 py-1.5 text-caption font-semibold text-amber-200">
          <Star className="h-3.5 w-3.5" fill="currentColor" strokeWidth={0} />
          فقط ستاره‌ها
        </span>
      </div>

      {favoriteIds.length === 0 && movieFavorites.ids.size === 0 ? (
        <EmptyState
          icon={<CalendarDays className="h-5 w-5" strokeWidth={1.8} />}
          title="هنوز سریالی ستاره‌دار نکرده‌ای"
          description="یک سریال در حال پخش را با دکمهٔ ستاره دنبال کن تا قسمت‌هایش اینجا در تقویم هفته دیده شود."
          compact
        />
      ) : query.isLoading && entries.length === 0 ? (
        <p role="status" className="rounded-card bg-panel/70 px-4 py-10 text-center text-sm text-ink-300">
          در حال دریافت برنامهٔ پخش…
        </p>
      ) : query.isError && entries.length === 0 ? (
        <div className="rounded-xl border border-amber-400/15 bg-amber-500/8 px-3 py-3 text-caption text-amber-200">
          دریافت تقویم ناموفق بود؛ اتصال را بررسی کنید.
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="mr-2 underline underline-offset-2"
          >
            تلاش دوباره
          </button>
        </div>
      ) : visible.length === 0 && visibleMovies.length === 0 ? (
        <EmptyState
          icon={<CalendarDays className="h-5 w-5" strokeWidth={1.8} />}
          title="موردی برای این روز ثبت نشده"
          description="روز دیگری را از بالا انتخاب کنید یا با «هفتهٔ قبل/بعد» هفته‌های دیگر را ببینید. سریال‌های ستاره‌شدهٔ در حال پخش اینجا می‌آیند."
          compact
        />
      ) : (
        <div className="space-y-2">
          {visible.map((entry) => (
            <Link key={entry.key} to={entry.path} className="sr-no-tap block">
              <article className="flex items-center gap-3 rounded-card border border-edge/10 bg-panel/80 p-3">
                <Poster
                  show={
                    {
                      id: entry.showId,
                      title: entry.title,
                      posterPath: entry.posterPath,
                      posterOriginal: entry.posterOriginal,
                      category: "returning",
                      source: "tmdb",
                    } as Show
                  }
                  className="h-16 w-12 shrink-0 rounded-xl"
                  rounded="rounded-xl"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full bg-sky-400/90 px-2 py-0.5 text-micro font-bold text-sky-950">
                      {relativeDayLabel(entry.day, today)}
                    </span>
                    <span className="text-micro text-muted" dir="ltr">
                      {episodeCode(entry.season, entry.episode)}
                    </span>
                    <EpisodeAvailability entry={entry} today={today} />
                  </div>
                  <p className="mt-1 line-clamp-1 text-sm font-semibold text-white" dir="auto">
                    {entry.title}
                  </p>
                  <p className="mt-0.5 text-caption text-ink-300">
                    {episodeLabelFa(entry.season, entry.episode)}
                    {entry.episodeName ? <span dir="auto"> · {entry.episodeName}</span> : null}
                  </p>
                </div>
                <span className="shrink-0 text-caption font-semibold text-amber-300">
                  {jalaliFromDay(entry.day)}
                </span>
              </article>
            </Link>
          ))}
          {visibleMovies.map((entry) => (
            <Link key={entry.key} to={`/movie/${entry.movieId}`} className="sr-no-tap block">
              <article className="flex items-center gap-3 rounded-card border border-edge/10 bg-panel/80 p-3">
                <Poster
                  show={
                    {
                      id: entry.movieId,
                      title: entry.title,
                      posterPath: entry.posterPath,
                      posterOriginal: entry.posterOriginal,
                      category: "returning",
                      source: "tmdb",
                    } as Show
                  }
                  className="h-16 w-12 shrink-0 rounded-xl"
                  rounded="rounded-xl"
                />
                <div className="min-w-0 flex-1">
                  <span
                    className={`rounded-full px-2 py-0.5 text-micro font-bold ${
                      entry.subtitle === "انتشار دیجیتال"
                        ? "bg-emerald-400/90 text-emerald-950"
                        : "bg-sky-400/90 text-sky-950"
                    }`}
                  >
                    {entry.subtitle}
                  </span>
                  <p className="mt-1 line-clamp-1 text-sm font-semibold text-white" dir="auto">
                    {entry.title}
                  </p>
                  <p className="mt-0.5 text-caption text-ink-300">
                    {relativeDayLabel(entry.day, today)}
                  </p>
                </div>
                <span className="shrink-0 text-caption font-semibold text-amber-300">
                  {jalaliFromDay(entry.day)}
                </span>
              </article>
            </Link>
          ))}
        </div>
      )}

      {cardUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="کارت تصویری هفته"
          onClick={() => setCardUrl(null)}
        >
          <div
            className="max-h-full w-full max-w-sm space-y-3 overflow-y-auto"
            onClick={(event) => event.stopPropagation()}
          >
            <img
              src={cardUrl}
              alt="کارت تصویری قسمت‌های هفته"
              className="w-full rounded-2xl border border-white/10"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void shareWeeklyCard()}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2.5 text-caption font-bold text-amber-950"
              >
                <Share2 className="h-4 w-4" strokeWidth={2} />
                اشتراک‌گذاری
              </button>
              <button
                type="button"
                onClick={() => void saveWeeklyCard()}
                className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-white/10 px-4 py-2.5 text-caption font-semibold text-white"
              >
                <ImageDown className="h-4 w-4" strokeWidth={2} />
                ذخیرهٔ تصویر
              </button>
              <button
                type="button"
                aria-label="بستن کارت تصویری"
                onClick={() => setCardUrl(null)}
                className="rounded-xl bg-white/10 px-3 py-2.5 text-white"
              >
                <X className="h-4 w-4" strokeWidth={2} />
              </button>
            </div>
          </div>
        </div>
      )}

      <p className="text-caption leading-relaxed text-ink-300">
        تاریخ قسمت‌ها از TMDB با تصحیح TVMaze می‌آید و فقط روز پخش اعلام شده است؛ ساعت دقیق
        پخش برای این منبع‌ها وجود ندارد و ساخته نمی‌شود. بج دوبله/زیرنویس‌چسبیده فقط برای
        قسمت‌های پخش‌شده‌ای می‌آید که نسخهٔ فارسی‌شان رسیده باشد.
      </p>
    </div>
  );
}
