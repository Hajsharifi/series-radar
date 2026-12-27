import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Captions, Check, ChevronDown, Copy, Magnet, Play, RefreshCw } from "lucide-react";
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
import {
  fetchSubtitles,
  pickBestSubtitle,
  subtitleFileUrl,
  subtitleForDirectRow,
  type SubtitleOption,
} from "../lib/subtitles";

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
  playLabel,
  subtitleAttached,
  onPlay,
}: {
  item: DirectSource;
  playLabel: string;
  subtitleAttached: boolean;
  onPlay: () => void;
}) {
  return (
    <div className="flex items-center gap-2 rounded-xl border border-edge/10 bg-black/20 px-2.5 py-2">
      <button
        type="button"
        onClick={onPlay}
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
  const [subtitleEnabled, setSubtitleEnabled] = useState(true);
  const [chosenSubtitle, setChosenSubtitle] = useState<SubtitleOption | null>(null);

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
                  subtitleAttached={Boolean(attached)}
                  onPlay={() =>
                    playDirectVideo(
                      item.url,
                      data.type === "tv"
                        ? `${data.title} S${String(data.season ?? season).padStart(2, "0")}E${String(
                            data.episode ?? episode,
                          ).padStart(2, "0")}`
                        : data.title,
                      attached,
                    )
                  }
                />
              );
            })}
            {data.ccloud.items.length > 0 && (
              <p className="text-micro text-muted">{directHint}</p>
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
