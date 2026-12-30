import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Captions, Check, ChevronDown, Copy, Download, Magnet, Pause, Play, RefreshCw, RotateCcw } from "lucide-react";
import {
  directPlayLabel,
  getPlayerDiagnostics,
  hasInternalPlayer,
  isNativeApp,
  openExternalUrl,
  playDirectVideo,
  playInternalVideo,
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
import {
  findDownloadByUrl,
  hasOfflineDownloads,
  listOfflineDownloads,
  resumeOfflineDownload,
  startOfflineDownload,
  type OfflineDownload,
} from "../lib/offline-downloads";
import {
  fetchSubtitles,
  pickBestSubtitle,
  subtitleFileUrl,
  subtitleForDirectRow,
  type SubtitleOption,
} from "../lib/subtitles";
import {
  episodeLabelFa,
  nextEpisodeRef,
  pickNextEpisodeFile,
} from "../lib/next-episode";
import { episodeRange, pickQueueFile } from "../lib/download-queue";
import {
  episodeMediaKey,
  movieMediaKey,
  recordEpisodePlay,
  recordMoviePlay,
  type PlayVia,
} from "../lib/play-history";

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

function downloadButtonLabel(state: OfflineDownload | null): string {
  if (!state) return "دانلود";
  switch (state.status) {
    case "queued":
      return "در صف";
    case "downloading":
      return state.progress >= 0 ? `${toPersianDigits(state.progress)}٪` : "در حال دانلود";
    case "paused":
      return "متوقف";
    case "completed":
      return "دانلود شد";
    case "failed":
    case "missing":
      return "تلاش دوباره";
  }
}

function DirectRow({
  item,
  playLabel,
  internalSupported,
  subtitleAttached,
  downloadState,
  onPlay,
  onPlayInternal,
  onDownload,
}: {
  item: DirectSource;
  playLabel: string;
  internalSupported: boolean;
  subtitleAttached: boolean;
  downloadState: OfflineDownload | null;
  onPlay: () => void;
  onPlayInternal: () => void;
  onDownload: () => void;
}) {
  const primaryLabel = internalSupported ? "پخش داخلی" : playLabel;
  const primaryAction = internalSupported ? onPlayInternal : onPlay;
  return (
    <div className="rounded-xl border border-edge/10 bg-black/20 px-2.5 py-2">
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={primaryAction}
        aria-label={`${primaryLabel}: ${item.filename}`}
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
            <span className="text-micro font-medium text-sky-300">{primaryLabel}</span>
            {subtitleAttached && (
              <span className="rounded-full bg-violet-400/12 px-1.5 py-0.5 text-micro font-medium text-violet-300">
                + زیرنویس فارسی
              </span>
            )}
          </span>
          <span className="block truncate text-micro text-muted" dir="ltr" style={{ unicodeBidi: "isolate" }}>
            {item.filename}
          </span>
        </span>
      </button>
      <button
        type="button"
        onClick={onDownload}
        aria-label={`دانلود آفلاین: ${item.filename}`}
        className={`flex shrink-0 items-center gap-1 rounded-lg px-2 py-1.5 text-micro font-semibold ${
          downloadState?.status === "completed"
            ? "bg-emerald-400/12 text-emerald-300"
            : downloadState?.status === "paused" ||
                downloadState?.status === "failed" ||
                downloadState?.status === "missing"
              ? "bg-amber-400/12 text-amber-300"
              : "bg-sky-400/12 text-sky-300"
        }`}
      >
        {downloadState?.status === "completed" ? (
          <Check className="h-3.5 w-3.5" strokeWidth={2} />
        ) : downloadState?.status === "paused" ? (
          <Pause className="h-3.5 w-3.5" strokeWidth={2} />
        ) : downloadState?.status === "failed" ||
          downloadState?.status === "missing" ? (
          <RotateCcw className="h-3.5 w-3.5" strokeWidth={2} />
        ) : (
          <Download className="h-3.5 w-3.5" strokeWidth={2} />
        )}
        {downloadButtonLabel(downloadState)}
      </button>
      <CopyButton text={item.url} label="کپی کردن لینک مستقیم" />
    </div>
    {internalSupported && (
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={onPlayInternal}
          className="flex items-center gap-1.5 rounded-lg bg-emerald-400/15 px-3 py-1.5 text-micro font-semibold text-emerald-200"
        >
          <Play className="h-3.5 w-3.5" fill="currentColor" strokeWidth={0} />
          پخش داخلی
        </button>
        <button
          type="button"
          onClick={onPlay}
          className="flex items-center gap-1.5 rounded-lg bg-white/8 px-3 py-1.5 text-micro font-semibold text-ink-100"
        >
          {playLabel}
        </button>
        <span className="text-micro text-muted">
          پخش داخلی ادامهٔ پخش و زیرنویس فارسی دارد؛ اگر کدک فایل روی گوشی باز نشد، MX Player را بزنید.
        </span>
      </div>
    )}
    </div>
  );
}

function TorrentRow({ item, onPlay }: { item: TorrentSource; onPlay?: () => void }) {
  const target = item.magnet || item.url;
  return (
    <div className="flex items-center gap-2 rounded-xl border border-edge/10 bg-black/20 px-2.5 py-2">
      <button
        type="button"
        onClick={() => {
          if (!target) return;
          onPlay?.();
          openExternalUrl(target);
        }}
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


function SubtitleMeta({ item }: { item: SubtitleOption }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5 text-micro text-muted">
      {item.downloads > 0 && <span>{toPersianDigits(item.downloads)} دانلود</span>}
      {item.rating > 0 && (
        <span dir="ltr" style={{ unicodeBidi: "isolate" }}>
          ★ {item.rating.toFixed(1)}
        </span>
      )}
      <span dir="ltr" style={{ unicodeBidi: "isolate" }}>
        {item.format.toUpperCase()}
      </span>
      {item.hearingImpaired && <span>با توضیح صدا</span>}
    </span>
  );
}

/**
 * «زیرنویس فارسی»: auto-picked best Persian subtitle for this title/episode,
 * attached to MX Player when a direct (non-soft-sub) row plays. The user can
 * switch it off or pick another release when timings do not line up.
 */
function SubtitleSection({
  type,
  tmdbId,
  season,
  episode,
  releaseHint,
  enabled,
  onEnabledChange,
  chosen,
  onChoose,
  hasTorrent,
}: {
  type: "movie" | "tv";
  tmdbId: number;
  season: number;
  episode: number;
  releaseHint: string;
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
  chosen: SubtitleOption | null;
  onChoose: (item: SubtitleOption) => void;
  hasTorrent: boolean;
}) {
  const [listOpen, setListOpen] = useState(false);
  const query = useQuery({
    queryKey: ["subtitles", type, tmdbId, type === "tv" ? season : 0, type === "tv" ? episode : 0],
    queryFn: () => fetchSubtitles(type, tmdbId, season, episode, releaseHint),
    staleTime: 30 * 60 * 1000,
    retry: 0,
  });
  const items = query.data?.items ?? [];
  const effective = chosen && items.some((item) => item.id === chosen.id)
    ? chosen
    : pickBestSubtitle(items, releaseHint);

  return (
    <div className="space-y-2 rounded-xl border border-violet-400/15 bg-violet-500/6 px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-caption font-semibold text-ink-100">
          <Captions className="h-4 w-4 text-violet-300" strokeWidth={1.9} />
          زیرنویس فارسی
          {items.length > 0 && (
            <span className="rounded-full bg-violet-400/12 px-2 py-0.5 text-micro font-medium text-violet-300">
              {toPersianDigits(items.length)} گزینه
            </span>
          )}
        </h3>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="زیرنویس فارسی هنگام پخش"
          onClick={() => onEnabledChange(!enabled)}
          className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
            enabled ? "bg-violet-400/70" : "bg-white/12"
          }`}
        >
          <span
            className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${
              enabled ? "right-[22px]" : "right-0.5"
            }`}
          />
        </button>
      </div>

      {query.isLoading && (
        <p role="status" className="text-caption text-muted">
          در حال جستجوی زیرنویس فارسی…
        </p>
      )}
      {(query.isError || query.data?.status === "error") && (
        <div className="text-caption text-amber-200">
          <p>دریافت زیرنویس فارسی ناموفق بود.</p>
          <button type="button" onClick={() => query.refetch()} className="mt-1 underline underline-offset-2">
            تلاش دوباره
          </button>
        </div>
      )}
      {query.data && query.data.status !== "error" && items.length === 0 && (
        <p className="text-caption text-muted">زیرنویس فارسی پیدا نشد.</p>
      )}

      {effective && (
        <div className="space-y-1.5">
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1">
              <span
                className="block truncate text-caption text-white"
                dir="ltr"
                style={{ unicodeBidi: "isolate", textAlign: "right" }}
                title={effective.release}
              >
                {effective.release}
              </span>
              <SubtitleMeta item={effective} />
            </span>
            <CopyButton text={subtitleFileUrl(effective)} label="کپی کردن لینک زیرنویس فارسی" />
          </div>
          <p className="text-micro leading-relaxed text-muted">
            {enabled
              ? "هنگام پخش فایل مستقیم، این زیرنویس خودکار به MX Player داده می‌شود (ردیف‌های زیرنویس‌چسبیده بدون آن پخش می‌شوند)."
              : "زیرنویس خاموش است؛ فایل مستقیم بدون زیرنویس اضافه پخش می‌شود."}
            {hasTorrent &&
              " برای تورنت، لینک زیرنویس را با دکمهٔ کپی بگیرید و در پخش‌کننده اضافه کنید."}
          </p>
          {items.length > 1 && (
            <button
              type="button"
              aria-expanded={listOpen}
              onClick={() => setListOpen((value) => !value)}
              className="flex items-center gap-1 text-caption text-violet-300 underline-offset-2 hover:underline"
            >
              انتخاب زیرنویس دیگر
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${listOpen ? "rotate-180" : ""}`}
                strokeWidth={1.8}
              />
            </button>
          )}
          {listOpen && (
            <div className="space-y-1.5">
              {items.slice(0, 10).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={item.id === effective.id}
                  onClick={() => {
                    onChoose(item);
                    setListOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-right ${
                    item.id === effective.id
                      ? "border-violet-400/40 bg-violet-400/10"
                      : "border-edge/10 bg-black/20"
                  }`}
                >
                  {item.id === effective.id && (
                    <Check className="h-3.5 w-3.5 shrink-0 text-violet-300" strokeWidth={2} />
                  )}
                  <span className="min-w-0 flex-1">
                    <span
                      className="block truncate text-caption text-white"
                      dir="ltr"
                      style={{ unicodeBidi: "isolate", textAlign: "right" }}
                      title={item.release}
                    >
                      {item.release}
                    </span>
                    <SubtitleMeta item={item} />
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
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
  posterUrl,
  title,
  originalTitle,
  posterPath,
  autoOpen = false,
  onSelectionChange,
}: {
  type: "movie" | "tv";
  tmdbId: number;
  seasons?: SeasonOption[];
  defaultSeason?: number;
  defaultEpisode?: number;
  posterUrl?: string | null;
  /** Title/poster recorded into «ادامه تماشا» when a source actually plays. */
  title?: string;
  originalTitle?: string | null;
  posterPath?: string | null;
  /** Open expanded (calendar / continue-watching deep link). */
  autoOpen?: boolean;
  /** Reports the selected episode while open, for episode share links. */
  onSelectionChange?: (selection: { season: number; episode: number; open: boolean }) => void;
}) {
  const [open, setOpen] = useState(autoOpen);
  const [season, setSeason] = useState(defaultSeason);
  const [episode, setEpisode] = useState(defaultEpisode);
  const [subtitleEnabled, setSubtitleEnabled] = useState(true);
  const [downloads, setDownloads] = useState<OfflineDownload[]>([]);
  const [downloadNotice, setDownloadNotice] = useState("");
  const [queueCount, setQueueCount] = useState(5);
  const [queueBusy, setQueueBusy] = useState(false);
  const navigate = useNavigate();
  const downloadsSupported = hasOfflineDownloads();

  // Keep each row's download state (progress/done) fresh while open.
  useEffect(() => {
    if (!open || !downloadsSupported) return;
    const refresh = () => setDownloads(listOfflineDownloads()?.items ?? []);
    refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, [open, downloadsSupported]);
  const [chosenSubtitle, setChosenSubtitle] = useState<SubtitleOption | null>(null);

  useEffect(() => {
    onSelectionChange?.({ season, episode, open });
  }, [season, episode, open, onSelectionChange]);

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
  const internalSupported = useMemo(() => hasInternalPlayer(), []);
  const directHint = internalSupported
    ? "«پخش داخلی» فایل را داخل خود اپ با زیرنویس فارسی پخش می‌کند و موقعیت پخش برای ادامهٔ بعدی ذخیره می‌شود؛ «پخش با MX Player» هم کنار هر فایل هست."
    : diagnostics && diagnostics.mxPackages.length > 0
      ? "با ضربه روی هر فایل، پخش مستقیم در MX Player گوشی شروع می‌شود."
      : diagnostics
        ? "MX Player روی گوشی پیدا نشد؛ با ضربه روی هر فایل انتخاب پخش‌کننده باز می‌شود و دکمهٔ کپی لینک هم کنار هر فایل هست."
        : isNativeApp()
          ? "با ضربه روی هر فایل، انتخاب پخش‌کنندهٔ گوشی باز می‌شود و دکمهٔ کپی لینک هم کنار هر فایل هست."
          : "با ضربه روی هر فایل، لینک مستقیم باز می‌شود؛ در اپ اندروید با پخش‌کنندهٔ گوشی پخش می‌شود.";
  const data = query.data;
  const total = (data?.ccloud.items.length ?? 0) + (data?.torrentio.items.length ?? 0);
  // Release hint for subtitle ranking: the first direct file that would
  // actually receive the subtitle (not a burned-in soft-sub row).
  const releaseHint =
    data?.ccloud.items.find((item) => item.kind !== "softsub")?.filename ??
    data?.torrentio.items[0]?.filename ??
    "";
  const subtitleQuery = useQuery({
    queryKey: ["subtitles", type, tmdbId, type === "tv" ? season : 0, type === "tv" ? episode : 0],
    queryFn: () => fetchSubtitles(type, tmdbId, season, episode, releaseHint),
    enabled: open && Boolean(data),
    staleTime: 30 * 60 * 1000,
    retry: 0,
  });
  const subtitleItems = subtitleQuery.data?.items ?? [];
  const effectiveSubtitle =
    chosenSubtitle && subtitleItems.some((item) => item.id === chosenSubtitle.id)
      ? chosenSubtitle
      : pickBestSubtitle(subtitleItems, releaseHint);
  // «قسمت بعد»: prefetch the next episode's sources + subtitles while the
  // panel is open, so the internal player can autoplay it (cancellable
  // countdown) when a real file exists. Without a resolved file the
  // player only gets the label and shows an honest next-episode button.
  const nextRef =
    type === "tv" && internalSupported
      ? nextEpisodeRef(seasonOptions, season, episode)
      : null;
  const nextSourcesQuery = useQuery({
    queryKey: ["sources", type, tmdbId, nextRef?.season ?? 0, nextRef?.episode ?? 0],
    queryFn: () => fetchSources(type, tmdbId, nextRef!.season, nextRef!.episode),
    enabled: open && Boolean(nextRef),
    staleTime: 30 * 60 * 1000,
    retry: 0,
  });
  const nextSubtitleQuery = useQuery({
    queryKey: ["subtitles", type, tmdbId, nextRef?.season ?? 0, nextRef?.episode ?? 0],
    queryFn: () =>
      fetchSubtitles(type, tmdbId, nextRef!.season, nextRef!.episode, ""),
    enabled: open && Boolean(nextRef) && Boolean(nextSourcesQuery.data),
    staleTime: 30 * 60 * 1000,
    retry: 0,
  });
  const subtitleChoices = subtitleItems.map((item) => ({
    url: subtitleFileUrl(item),
    name: "فارسی",
  }));

  const displayTitle = data
    ? data.type === "tv"
      ? `${data.title} S${String(data.season ?? season).padStart(2, "0")}E${String(
          data.episode ?? episode,
        ).padStart(2, "0")}`
      : data.title
    : "";

  // Explicit play signal for «ادامه تماشا»: only an actual play/open counts,
  // never merely viewing this panel or starting a download.
  const recordPlay = (via: PlayVia) => {
    const playedTitle = title || data?.title;
    if (!playedTitle) return;
    if (type === "tv") {
      recordEpisodePlay({
        showId: tmdbId,
        title: playedTitle,
        originalTitle: originalTitle ?? null,
        posterPath: posterPath ?? null,
        season: data?.season ?? season,
        episode: data?.episode ?? episode,
        via,
      });
    } else {
      recordMoviePlay({
        movieId: tmdbId,
        title: playedTitle,
        originalTitle: originalTitle ?? null,
        posterPath: posterPath ?? null,
        via,
      });
    }
  };

  const handleDownload = (
    item: DirectSource,
    attached: { url: string; name: string } | null,
  ) => {
    if (!downloadsSupported) {
      // Plain browser: no in-app storage; open the file and say so.
      setDownloadNotice(
        isNativeApp()
          ? "برای دانلود آفلاین اپ را به آخرین نسخه به‌روز کنید؛ فعلاً لینک فایل باز شد."
          : "دانلود آفلاین فقط داخل اپ اندروید است؛ در مرورگر لینک فایل باز شد و دکمهٔ کپی هم کنارش هست.",
      );
      openExternalUrl(item.url);
      return;
    }
    const existing = findDownloadByUrl(downloads, item.url);
    if (
      existing &&
      (existing.status === "downloading" ||
        existing.status === "queued" ||
        existing.status === "completed")
    ) {
      navigate("/downloads");
      return;
    }
    if (existing) {
      // Paused/failed/missing: resume from the partial file, never duplicate.
      resumeOfflineDownload(existing.id);
      setDownloadNotice("دانلود از همان‌جا ادامه پیدا کرد.");
      setDownloads(listOfflineDownloads()?.items ?? []);
      return;
    }
    const result = startOfflineDownload({
      url: item.url,
      title: displayTitle,
      filename: item.filename,
      type,
      tmdbId,
      season: type === "tv" ? (data?.season ?? season) : 0,
      episode: type === "tv" ? (data?.episode ?? episode) : 0,
      quality: item.quality,
      kind: item.kind,
      posterUrl: posterUrl ?? "",
      subtitleUrl: attached?.url ?? "",
      subtitleName: attached?.name ?? "فارسی",
    });
    if (result?.ok) {
      setDownloadNotice(
        result.duplicate
          ? "این فایل از قبل در دانلودها هست."
          : attached
            ? "دانلود شروع شد؛ زیرنویس فارسی هم همراهش دانلود می‌شود."
            : "دانلود شروع شد و در پس‌زمینه ادامه دارد.",
      );
      setDownloads(listOfflineDownloads()?.items ?? []);
    } else {
      setDownloadNotice(result?.error || "شروع دانلود ممکن نشد؛ دوباره تلاش کنید.");
    }
  };

  /**
   * «افزودن چند قسمت به صف»: from the selected episode, fetch each next
   * episode's direct files and enqueue the best Persian file (dub first,
   * up to 1080p) with its subtitle when needed. Sequential on purpose —
   * the sources API is bounded and the queue itself downloads one by one.
   */
  const handleQueueAdd = async () => {
    if (type !== "tv" || queueBusy) return;
    if (!downloadsSupported) {
      setDownloadNotice(
        isNativeApp()
          ? "برای صف دانلود اپ را به آخرین نسخه به‌روز کنید."
          : "صف دانلود آفلاین فقط داخل اپ اندروید است.",
      );
      return;
    }
    const refs = episodeRange(seasonOptions, season, episode, queueCount);
    setQueueBusy(true);
    let added = 0;
    let skipped = 0;
    let failed = 0;
    try {
      for (const ref of refs) {
        setDownloadNotice(
          `در حال افزودن به صف… فصل ${toPersianDigits(ref.season)} قسمت ${toPersianDigits(ref.episode)}`,
        );
        try {
          const payload =
            ref.season === season && ref.episode === episode && data
              ? data
              : await fetchSources(type, tmdbId, ref.season, ref.episode);
          const file = pickQueueFile(payload.ccloud.items);
          if (!file) {
            failed += 1;
            continue;
          }
          const existing = findDownloadByUrl(
            listOfflineDownloads()?.items ?? [],
            file.url,
          );
          if (
            existing &&
            (existing.status === "queued" ||
              existing.status === "downloading" ||
              existing.status === "completed" ||
              existing.status === "paused")
          ) {
            skipped += 1;
            continue;
          }
          let subtitleUrl = "";
          if (file.kind !== "softsub" && file.kind !== "dub" && subtitleEnabled) {
            try {
              const subs = await fetchSubtitles(
                type, tmdbId, ref.season, ref.episode, file.filename,
              );
              const best = pickBestSubtitle(subs.items, file.filename);
              if (best) subtitleUrl = subtitleFileUrl(best);
            } catch {
              /* subtitle is best-effort; the video still queues */
            }
          }
          const result = startOfflineDownload({
            url: file.url,
            title: `${payload.title} S${String(ref.season).padStart(2, "0")}E${String(ref.episode).padStart(2, "0")}`,
            filename: file.filename,
            type,
            tmdbId,
            season: ref.season,
            episode: ref.episode,
            quality: file.quality,
            kind: file.kind,
            posterUrl: posterUrl ?? "",
            subtitleUrl,
            subtitleName: "فارسی",
          });
          if (result?.ok && !result.duplicate) added += 1;
          else if (result?.duplicate) skipped += 1;
          else failed += 1;
        } catch {
          failed += 1;
        }
      }
    } finally {
      setQueueBusy(false);
      setDownloads(listOfflineDownloads()?.items ?? []);
    }
    setDownloadNotice(
      `${toPersianDigits(added)} قسمت به صف دانلود اضافه شد` +
        (skipped ? `؛ ${toPersianDigits(skipped)} قسمت از قبل بود` : "") +
        (failed ? `؛ برای ${toPersianDigits(failed)} قسمت فایل مستقیم پیدا نشد` : "") +
        ". ترتیب و توقف/ادامه در صفحهٔ «دانلودها» است.",
    );
  };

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
                setChosenSubtitle(null);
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
              onChange={(event) => {
                setEpisode(Number(event.target.value));
                setChosenSubtitle(null);
              }}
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

      {open && type === "tv" && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-sky-400/15 bg-sky-500/5 px-3 py-2">
          <span className="text-caption font-semibold text-sky-200">
            صف دانلود چندقسمتی
          </span>
          <label className="flex items-center gap-1.5 text-caption text-muted">
            از این قسمت،
            <select
              value={queueCount}
              onChange={(event) => setQueueCount(Number(event.target.value))}
              className="rounded-lg border border-edge/15 bg-black/30 px-2 py-1 text-caption text-white"
              aria-label="تعداد قسمت برای صف دانلود"
            >
              {[3, 5, 10].map((count) => (
                <option key={count} value={count}>
                  {toPersianDigits(count)} قسمت
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={queueBusy}
            onClick={() => void handleQueueAdd()}
            className="rounded-lg bg-sky-400/15 px-3.5 py-1.5 text-caption font-semibold text-sky-200 disabled:opacity-50"
          >
            {queueBusy ? "در حال افزودن…" : "افزودن به صف"}
          </button>
          <span className="text-micro text-muted">
            بهترین فایل فارسی هر قسمت (دوبله در اولویت، تا 1080) یکی‌یکی دانلود می‌شود.
          </span>
        </div>
      )}

      {open && downloadNotice && !data && (
        <p role="status" className="text-caption text-sky-200">
          {downloadNotice}
        </p>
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
            {data.ccloud.items.map((item) => {
              const attached = subtitleForDirectRow(
                item.kind,
                subtitleEnabled,
                effectiveSubtitle,
              );
              return (
                <DirectRow
                  key={item.url}
                  item={item}
                  playLabel={playLabel}
                  internalSupported={internalSupported}
                  subtitleAttached={Boolean(attached)}
                  downloadState={findDownloadByUrl(downloads, item.url)}
                  onPlay={() => {
                    recordPlay("stream");
                    playDirectVideo(item.url, displayTitle, attached);
                  }}
                  onPlayInternal={() => {
                    recordPlay("internal");
                    const nextFile = nextRef
                      ? pickNextEpisodeFile(
                          nextSourcesQuery.data?.ccloud.items ?? [],
                          item.kind,
                        )
                      : null;
                    const nextSubtitleItems =
                      nextSubtitleQuery.data?.items ?? [];
                    const nextAttached =
                      nextFile && subtitleEnabled
                        ? subtitleForDirectRow(
                            nextFile.kind,
                            true,
                            pickBestSubtitle(
                              nextSubtitleItems,
                              nextFile.filename,
                            ),
                          )
                        : null;
                    const started = playInternalVideo({
                      url: item.url,
                      title: displayTitle,
                      subtitle: attached,
                      // All options ride along for mid-playback switching;
                      // burned-in rows get none (would double the text).
                      subtitleOptions:
                        item.kind === "softsub" ? [] : subtitleChoices,
                      mediaKey:
                        type === "tv"
                          ? episodeMediaKey(
                              tmdbId,
                              data.season ?? season,
                              data.episode ?? episode,
                            )
                          : movieMediaKey(tmdbId),
                      nextEpisode:
                        nextRef && nextFile
                          ? {
                              url: nextFile.url,
                              title: `${data.title} ${episodeLabelFa(nextRef.season, nextRef.episode)}`,
                              subtitle: nextAttached,
                              subtitleOptions:
                                nextFile.kind === "softsub"
                                  ? []
                                  : nextSubtitleItems.map((option) => ({
                                      url: subtitleFileUrl(option),
                                      name: "فارسی",
                                    })),
                              mediaKey: episodeMediaKey(
                                tmdbId,
                                nextRef.season,
                                nextRef.episode,
                              ),
                            }
                          : null,
                      nextEpisodeLabel: nextRef
                        ? episodeLabelFa(nextRef.season, nextRef.episode)
                        : "",
                    });
                    if (!started) {
                      // Shell rejected it: never leave a tap doing nothing.
                      playDirectVideo(item.url, displayTitle, attached);
                    }
                  }}
                  onDownload={() => handleDownload(item, attached)}
                />
              );
            })}
            {data.ccloud.items.length > 0 && (
              <p className="text-micro leading-relaxed text-muted">
                {directHint}{" "}
                {downloadsSupported
                  ? "دکمهٔ «دانلود» فایل را روی گوشی ذخیره می‌کند تا بدون اینترنت پخش شود."
                  : "دانلود آفلاین داخل اپ اندروید است؛ در مرورگر دکمهٔ دانلود لینک فایل را باز می‌کند."}{" "}
                {downloadsSupported && (
                  <Link to="/downloads" className="text-sky-300 underline-offset-2 hover:underline">
                    مشاهدهٔ دانلودها
                  </Link>
                )}
              </p>
            )}
            {downloadNotice && (
              <p role="status" className="text-caption text-sky-200">
                {downloadNotice}
              </p>
            )}
          </div>

          <SubtitleSection
            type={type}
            tmdbId={tmdbId}
            season={season}
            episode={episode}
            releaseHint={releaseHint}
            enabled={subtitleEnabled}
            onEnabledChange={setSubtitleEnabled}
            chosen={chosenSubtitle}
            onChoose={setChosenSubtitle}
            hasTorrent={data.torrentio.items.length > 0}
          />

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
              <TorrentRow
                key={`${item.magnet || item.url}-${index}`}
                item={item}
                onPlay={() => recordPlay("torrent")}
              />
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
