import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Download, Film, Radar, Tv } from "lucide-react";
import { useFavorites } from "../hooks/useFavorites";
import { useEpisodeTracking } from "../hooks/useEpisodeTracking";
import { useMovieCatalog, useMovieFavorites } from "../hooks/useMovies";
import {
  getTrackedMovies,
  removeTrackedMovie,
  subscribeTrackedMovies,
} from "../lib/movie-track";
import { removeMovieFavorite } from "../lib/movie-favorites";
import { removeFavorite } from "../lib/favorites";
import { buildMyRadarRows, type MyRadarKind } from "../lib/my-radar";
import { toPersianDigits } from "../lib/date";
import { posterProxyUrl } from "../lib/poster";
import { tehranTodayISO } from "../lib/movies";
import { buildIcs, downloadTextFile, icsFilename } from "../lib/ics";
import { downloadBackup } from "../lib/backup";
import { saveCalendarFile } from "../lib/native";
import { Button, Chip } from "../components/ui";
import { EmptyState } from "../components/StateViews";

type Tab = "all" | MyRadarKind;

const TABS: Array<{ key: Tab; label: string }> = [
  { key: "all", label: "همه" },
  { key: "series", label: "سریال‌ها" },
  { key: "movie", label: "فیلم‌ها" },
];

export default function MyRadarPage() {
  const favorites = useFavorites();
  const movieFavorites = useMovieFavorites();
  const catalog = useMovieCatalog();
  const episodeTracking = useEpisodeTracking();
  const [tracked, setTracked] = useState(() => getTrackedMovies());
  const [tab, setTab] = useState<Tab>("all");
  const [message, setMessage] = useState("");

  useEffect(() => subscribeTrackedMovies(() => setTracked(getTrackedMovies())), []);

  const rows = useMemo(
    () =>
      buildMyRadarRows({
        favorites: favorites.items,
        shows: [],
        movies: catalog.all,
        movieFavorites: movieFavorites.items,
        trackedMovies: tracked,
        episodeTracking: episodeTracking.state,
        today: tehranTodayISO(),
      }),
    [favorites.items, catalog.all, movieFavorites.items, tracked, episodeTracking.state],
  );

  const visible = tab === "all" ? rows : rows.filter((row) => row.kind === tab);

  function removeRow(kind: MyRadarKind, id: number) {
    if (kind === "series") removeFavorite(id, "tmdb");
    else {
      removeMovieFavorite(id);
      removeTrackedMovie(id);
    }
  }

  function exportJson() {
    downloadBackup();
    setMessage("پروندهٔ پشتیبان ساخته شد.");
  }

  function exportIcs() {
    const events = rows
      .filter((row) => row.day)
      .map((row) => ({
        key: row.key,
        day: row.day as string,
        title: row.title,
        subtitle: row.subtitle,
      }));
    if (events.length === 0) {
      setMessage("هنوز تاریخی برای خروجی تقویم اعلام نشده است.");
      return;
    }
    const content = buildIcs(events, "رادار من");
    const filename = icsFilename("my-radar");
    const saved = saveCalendarFile(filename, content);
    if (!saved) downloadTextFile(filename, content, "text/calendar");
    setMessage("فایل تقویم ساخته شد.");
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-title text-white">رادار من</h1>
          <p className="mt-1 text-body text-muted">
            هر چیزی که دنبال می‌کنی، با اقدام بعدی‌اش — هیچ موردی پنهان نمی‌ماند.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={exportJson}>
            <Download className="h-3.5 w-3.5" />
            پشتیبان
          </Button>
          <Button variant="secondary" size="sm" onClick={exportIcs}>
            <Download className="h-3.5 w-3.5" />
            تقویم
          </Button>
        </div>
      </header>

      <div className="flex flex-wrap items-center gap-2">
        {TABS.map((item) => (
          <Chip key={item.key} selected={tab === item.key} onClick={() => setTab(item.key)}>
            {item.label}
          </Chip>
        ))}
        <span className="text-caption text-muted">
          {toPersianDigits(visible.length)} مورد
        </span>
      </div>

      {message && (
        <p role="status" className="rounded-card border border-edge/10 bg-panel/70 px-3 py-2 text-caption text-copy">
          {message}
        </p>
      )}

      {visible.length === 0 ? (
        <EmptyState
          title="هنوز چیزی اینجا نیست"
          description="سریال یا فیلمی را ستاره کن تا اینجا با اقدام بعدی‌اش ظاهر شود."
          action={
            <Link to="/" className="text-brand">
              رفتن به رادار
            </Link>
          }
        />
      ) : (
        <ul className="space-y-2">
          {visible.map((row) => (
            <li
              key={row.key}
              className="flex flex-wrap items-center gap-3 rounded-card border border-edge/10 bg-panel/70 p-3"
            >
              <span className="grid h-[60px] w-[42px] shrink-0 place-items-center overflow-hidden rounded-lg bg-white/5 text-brand">
                {row.poster ? (
                  <img
                    src={posterProxyUrl(row.poster, "w185")}
                    alt={row.title}
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  row.kind === "series" ? <Tv className="h-4 w-4" /> : <Film className="h-4 w-4" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <Link to={row.path} className="block truncate text-copy hover:text-brand">
                  {row.title}
                </Link>
                <p className="truncate text-caption text-muted">{row.subtitle}</p>
              </div>
              <span className="rounded-full bg-white/6 px-2.5 py-1 text-caption text-ink-200">
                {row.action}
              </span>
              <Button variant="ghost" size="sm" onClick={() => removeRow(row.kind, row.id)}>
                حذف
              </Button>
            </li>
          ))}
        </ul>
      )}

      <p className="flex items-center gap-1.5 text-caption text-muted">
        <Radar className="h-3.5 w-3.5" />
        این فهرست کاملاً روی دستگاه ساخته می‌شود.
      </p>
    </div>
  );
}
