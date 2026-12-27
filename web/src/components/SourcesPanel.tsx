import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Copy, Magnet, Play, RefreshCw } from "lucide-react";
import {
  directPlayLabel,
  getPlayerDiagnostics,
  isNativeApp,
  openExternalUrl,
  playDirectVideo,
  type PlayerDiagnostics,
} from "../lib/native";
import { toPersianDigits } from "../lib/date";
import {
  directKindLabel,
  fetchSources,
  type DirectSource,
  type SourceSection,
  type TorrentSource,
} from "../lib/sources";

export interface SeasonOption {
  season: number;
  episodes: number;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        navigator.clipboard?.writeText(text).then(
          () => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
          },
          () => setCopied(false),
        );
      }}
      className="shrink-0 rounded-lg p-1.5 text-muted hover:bg-white/6 hover:text-white"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" strokeWidth={1.8} />}
    </button>
  );
}

function SectionState<T>({
  section,
  emptyText,
  errorText,
  onRetry,
}: {
  section: SourceSection<T>;
  emptyText: string;
  errorText: string;
  onRetry: () => void;
}) {
  if (section.status === "error") {
    return (
      <div className="rounded-xl border border-amber-400/15 bg-amber-500/8 px-3 py-2 text-caption text-amber-200">
        <p>{errorText}</p>
        <button type="button" onClick={onRetry} className="mt-1 underline underline-offset-2">
          تلاش دوباره
        </button>
      </div>
    );
  }
  if (section.status === "empty") {
    return <p className="text-caption text-muted">{emptyText}</p>;
  }
  return null;
}

function DirectRow({
  item,
  playTitle,
  playLabel,
}: {
  item: DirectSource;
  playTitle: string;
  playLabel: string;
}) {
  return (
    <div className="flex items-center gap-2 rounded-xl border border-edge/10 bg-black/20 px-2.5 py-2">
      <button
        type="button"
        onClick={() => playDirectVideo(item.url, playTitle)}
        aria-label={`${playLabel}: ${item.filename}`}
        className="flex min-w-0 flex-1 items-center gap-2 text-right"
        title={item.filename}
      >
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-emerald-400/15 text-emerald-300">
          <Play className="h-3.5 w-3.5" fill="currentColor" strokeWidth={0} />
        </span>
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="text-caption font-semibold text-white" dir="ltr" style={{ unicodeBidi: "isolate" }}>
              {item.quality}
            </span>
            <span
              className={`rounded-full px-1.5 py-0.5 text-micro font-medium ${
                item.kind === "dub"
                  ? "bg-sky-400/12 text-sky-300"
                  : "bg-emerald-400/12 text-emerald-300"
              }`}
            >
              {directKindLabel(item.kind)}
            </span>
            <span className="text-micro font-medium text-sky-300">{playLabel}</span>
          </span>
          <span className="block truncate text-micro text-muted" dir="ltr" style={{ unicodeBidi: "isolate" }}>
            {item.filename}
          </span>
        </span>
      </button>
      <CopyButton text={item.url} label="کپی کردن لینک مستقیم" />
    </div>
  );
}

function TorrentRow({ item }: { item: TorrentSource }) {
  const target = item.magnet || item.url;
  return (
    <div className="flex items-center gap-2 rounded-xl border border-edge/10 bg-black/20 px-2.5 py-2">
      <button
        type="button"
        onClick={() => target && openExternalUrl(target)}
        className="flex min-w-0 flex-1 items-center gap-2 text-right"
        title={item.release}
      >
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-amber-400/15 text-amber-300">
          <Magnet className="h-3.5 w-3.5" strokeWidth={1.9} />
        </span>
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-1.5 text-caption">
            <span className="font-semibold text-white" dir="ltr" style={{ unicodeBidi: "isolate" }}>
              {item.quality}
            </span>
            {item.size && (
              <span className="text-micro text-muted" dir="ltr" style={{ unicodeBidi: "isolate" }}>
                {item.size}
              </span>
            )}
            {item.seeders > 0 && (
              <span className="text-micro text-emerald-300">
                {toPersianDigits(item.seeders)} سیدر
              </span>
            )}
          </span>
          <span className="block truncate text-micro text-muted" dir="ltr" style={{ unicodeBidi: "isolate" }}>
            {item.release}
          </span>
        </span>
      </button>
      {target && <CopyButton text={target} label="کپی کردن لینک مگنت" />}
    </div>
  );
}

/**
 * «منابع پخش»: CCloud direct Persian files + Torrentio magnets for this
 * title. Collapsed by default so opening a detail page never waits on two
 * third-party catalogues; the fetch starts when the user expands it.
 */
export function SourcesPanel({
  type,
  tmdbId,
  seasons = [],
  defaultSeason = 1,
  defaultEpisode = 1,
}: {
  type: "movie" | "tv";
  tmdbId: number;
  seasons?: SeasonOption[];
  defaultSeason?: number;
  defaultEpisode?: number;
}) {
  const [open, setOpen] = useState(false);
  const [season, setSeason] = useState(defaultSeason);
  const [episode, setEpisode] = useState(defaultEpisode);

  const seasonOptions = useMemo(
    () => (seasons.length > 0 ? seasons : [{ season: defaultSeason, episodes: defaultEpisode }]),
    [seasons, defaultSeason, defaultEpisode],
  );
  const episodeCount =
    seasonOptions.find((option) => option.season === season)?.episodes ?? defaultEpisode;

  const query = useQuery({
    queryKey: ["sources", type, tmdbId, type === "tv" ? season : 0, type === "tv" ? episode : 0],
    queryFn: () => fetchSources(type, tmdbId, season, episode),
    enabled: open && Number.isFinite(tmdbId) && tmdbId > 0,
    staleTime: 30 * 60 * 1000,
    retry: 0,
  });
  const diagnostics: PlayerDiagnostics | null = useMemo(() => getPlayerDiagnostics(), []);
  const playLabel = directPlayLabel(diagnostics);
  const directHint =
    diagnostics && diagnostics.mxPackages.length > 0
      ? "با ضربه روی هر فایل، پخش مستقیم در MX Player گوشی شروع می‌شود."
      : diagnostics
        ? "MX Player روی گوشی پیدا نشد؛ با ضربه روی هر فایل انتخاب پخش‌کننده باز می‌شود و دکمهٔ کپی لینک هم کنار هر فایل هست."
        : isNativeApp()
          ? "با ضربه روی هر فایل، انتخاب پخش‌کنندهٔ گوشی باز می‌شود و دکمهٔ کپی لینک هم کنار هر فایل هست."
          : "با ضربه روی هر فایل، لینک مستقیم باز می‌شود؛ در اپ اندروید با پخش‌کنندهٔ گوشی پخش می‌شود.";
  const data = query.data;
  const total = (data?.ccloud.items.length ?? 0) + (data?.torrentio.items.length ?? 0);

  return (
    <section className="space-y-3 rounded-card border border-sky-400/15 bg-panel/70 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex items-center gap-2 text-right"
        >
          <Play className="h-4 w-4 text-sky-300" fill="currentColor" strokeWidth={0} />
          <h2 className="text-sm font-bold text-white">منابع پخش</h2>
          {data && total > 0 && (
            <span className="rounded-full bg-sky-400/12 px-2 py-0.5 text-micro font-medium text-sky-300">
              {toPersianDigits(total)} منبع
            </span>
          )}
          <ChevronDown
            className={`h-4 w-4 text-muted transition-transform ${open ? "rotate-180" : ""}`}
            strokeWidth={1.8}
          />
        </button>
        {open && (
          <button
            type="button"
            onClick={() => query.refetch()}
            disabled={query.isFetching}
            aria-label="بررسی دوباره منابع پخش"
            className="rounded-lg p-1.5 text-muted hover:bg-white/6 hover:text-white disabled:opacity-40"
          >
            <RefreshCw className={`h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`} strokeWidth={1.8} />
          </button>
        )}
      </div>

      {!open && (
        <p className="text-caption text-muted">
          فایل مستقیم دوبله و زیرنویس چسبیده و منابع تورنت این عنوان را نشان بده.
        </p>
      )}

      {open && type === "tv" && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5 text-caption text-muted">
            فصل
            <select
              value={season}
              onChange={(event) => {
                setSeason(Number(event.target.value));
                setEpisode(1);
              }}
              className="rounded-lg border border-edge/15 bg-black/30 px-2 py-1 text-caption text-white"
            >
              {seasonOptions.map((option) => (
                <option key={option.season} value={option.season}>
                  {toPersianDigits(option.season)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-caption text-muted">
            قسمت
            <select
              value={Math.min(episode, episodeCount)}
              onChange={(event) => setEpisode(Number(event.target.value))}
              className="rounded-lg border border-edge/15 bg-black/30 px-2 py-1 text-caption text-white"
            >
              {Array.from({ length: Math.max(1, episodeCount) }, (_, index) => index + 1).map(
                (number) => (
                  <option key={number} value={number}>
                    {toPersianDigits(number)}
                  </option>
                ),
              )}
            </select>
          </label>
        </div>
      )}

      {open && query.isLoading && (
        <p role="status" className="text-caption text-muted">
          در حال جستجوی منابع پخش…
        </p>
      )}

      {open && query.isError && (
        <div className="rounded-xl border border-amber-400/15 bg-amber-500/8 px-3 py-2 text-caption text-amber-200">
          <p>دریافت منابع پخش ناموفق بود؛ اتصال را بررسی کنید.</p>
          <button type="button" onClick={() => query.refetch()} className="mt-1 underline underline-offset-2">
            تلاش دوباره
          </button>
        </div>
      )}

      {open && data && (
        <div className="space-y-4">
          <div className="space-y-2">
            <h3 className="text-caption font-semibold text-ink-100">
              مستقیم فارسی <span className="text-muted">(CCloud)</span>
            </h3>
            <SectionState
              section={data.ccloud}
              emptyText="برای این عنوان فایل مستقیم فارسی پیدا نشد."
              errorText="منبع مستقیم فارسی در دسترس نیست."
              onRetry={() => query.refetch()}
            />
            {data.ccloud.items.map((item) => (
              <DirectRow
                key={item.url}
                item={item}
                playTitle={
                  data.type === "tv"
                    ? `${data.title} S${String(data.season ?? season).padStart(2, "0")}E${String(
                        data.episode ?? episode,
                      ).padStart(2, "0")}`
                    : data.title
                }
                playLabel={playLabel}
              />
            ))}
            {data.ccloud.items.length > 0 && (
              <p className="text-micro text-muted">{directHint}</p>
            )}
          </div>

          <div className="space-y-2">
            <h3 className="text-caption font-semibold text-ink-100">
              تورنت <span className="text-muted">(Torrentio)</span>
            </h3>
            <SectionState
              section={data.torrentio}
              emptyText="برای این عنوان منبع تورنتی پیدا نشد."
              errorText="منبع تورنت در دسترس نیست."
              onRetry={() => query.refetch()}
            />
            {data.torrentio.items.map((item, index) => (
              <TorrentRow key={`${item.magnet || item.url}-${index}`} item={item} />
            ))}
            {data.torrentio.items.length > 0 && (
              <p className="text-micro text-muted">
                با ضربه روی هر منبع، لینک مگنت در اپ تورنت گوشی باز میشود؛ دکمه کپی هم کنارش هست.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export default SourcesPanel;
