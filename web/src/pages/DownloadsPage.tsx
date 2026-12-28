import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Captions,
  Download,
  HardDrive,
  Pause,
  Play,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { toPersianDigits } from "../lib/date";
import { hasInternalPlayer, isNativeApp, playInternalVideo } from "../lib/native";
import {
  deleteOfflineDownload,
  downloadStatusLabel,
  formatBytesFa,
  hasOfflineDownloads,
  listOfflineDownloads,
  pauseOfflineDownload,
  playOfflineDownload,
  resumeOfflineDownload,
  type OfflineDownload,
  type OfflineDownloadsList,
} from "../lib/offline-downloads";
import { EmptyState } from "../components/StateViews";
import {
  episodeMediaKey,
  movieMediaKey,
  recordEpisodePlay,
  recordMoviePlay,
  type PlayVia,
} from "../lib/play-history";

/**
 * «دانلودها»: CCloud files downloaded onto the phone for offline playback.
 * Polls the Android bridge once a second while visible; the downloads
 * themselves run in a foreground service, so leaving this page (or the app)
 * does not stop them.
 */
/** Offline playback counts for «ادامه تماشا» exactly like a streamed play. */
function recordOfflinePlay(item: OfflineDownload, via: PlayVia = "download"): void {
  // Download titles carry an "SxxExx" suffix for episodes; the card title
  // is refreshed from the calendar batch, so this is only a fallback.
  const title = item.title.replace(/\s+S\d{2}E\d{2}$/, "");
  if (item.type === "tv" && item.tmdbId > 0 && item.season > 0 && item.episode > 0) {
    recordEpisodePlay({
      showId: item.tmdbId,
      title,
      season: item.season,
      episode: item.episode,
      via,
    });
  } else if (item.type === "movie" && item.tmdbId > 0) {
    recordMoviePlay({ movieId: item.tmdbId, title, via });
  }
}

export function DownloadsPage() {
  const [data, setData] = useState<OfflineDownloadsList | null>(() =>
    listOfflineDownloads(),
  );
  const supported = hasOfflineDownloads();

  const refresh = useCallback(() => {
    setData(listOfflineDownloads());
  }, []);

  useEffect(() => {
    if (!supported) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [refresh, supported]);

  if (!supported) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 px-4 py-6">
        <h2 className="flex items-center gap-2 text-lg font-bold text-white">
          <Download className="h-5 w-5 text-sky-300" strokeWidth={1.9} />
          دانلودها
        </h2>
        <EmptyState
          title={
            isNativeApp()
              ? "این نسخه از اپ دانلود آفلاین ندارد"
              : "دانلود آفلاین فقط داخل اپ اندروید است"
          }
          description={
            isNativeApp()
              ? "اپ را به آخرین نسخه به‌روز کنید تا فایل‌های مستقیم روی گوشی دانلود و بدون اینترنت پخش شوند."
              : "در مرورگر نمی‌شود فایل را داخل اپ نگه داشت؛ لینک مستقیم هر فایل از صفحهٔ همان عنوان قابل باز کردن و کپی است. برای دانلود و پخش آفلاین، اپ اندروید رادار را باز کنید."
          }
        />
      </div>
    );
  }

  const items = data?.items ?? [];

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-lg font-bold text-white">
          <Download className="h-5 w-5 text-sky-300" strokeWidth={1.9} />
          دانلودها
          {items.length > 0 && (
            <span className="rounded-full bg-sky-400/12 px-2 py-0.5 text-micro font-medium text-sky-300">
              {toPersianDigits(items.length)} فایل
            </span>
          )}
        </h2>
        <p className="flex items-center gap-1.5 text-caption text-muted">
          <HardDrive className="h-4 w-4" strokeWidth={1.8} />
          فضای دانلودها: {formatBytesFa(data?.totalStoredBytes ?? 0)}
          {data && data.freeBytes > 0 && (
            <> · فضای خالی گوشی: {formatBytesFa(data.freeBytes)}</>
          )}
        </p>
      </div>

      <p className="text-caption leading-relaxed text-muted">
        فایل‌های دانلودشده روی خود گوشی می‌مانند و بدون اینترنت (حتی در حالت
        پرواز) پخش می‌شوند؛ «پخش داخلی» داخل خود اپ با زیرنویس فارسی و ادامهٔ
        پخش است و MX Player هم به‌عنوان جایگزین کنارش هست. دانلود در پس‌زمینه
        ادامه دارد و با بستن اپ قطع نمی‌شود.
      </p>

      {items.length === 0 ? (
        <EmptyState
          title="هنوز چیزی دانلود نشده"
          description="از صفحهٔ فیلم یا سریال، بخش «منابع پخش»، کنار هر فایل مستقیم دکمهٔ دانلود را بزنید."
          action={
            <Link
              to="/search"
              className="rounded-xl bg-sky-400/15 px-4 py-2 text-caption font-semibold text-sky-200"
            >
              جستجوی عنوان
            </Link>
          }
        />
      ) : (
        <div className="space-y-2.5">
          {items.map((item) => (
            <DownloadRow key={item.id} item={item} onChanged={refresh} />
          ))}
        </div>
      )}
    </div>
  );
}

function DownloadRow({
  item,
  onChanged,
}: {
  item: OfflineDownload;
  onChanged: () => void;
}) {
  const active = item.status === "downloading" || item.status === "queued";
  const detailRoute =
    item.tmdbId > 0 ? `/${item.type === "tv" ? "tv" : "movie"}/${item.tmdbId}` : null;
  const episodeLabel =
    item.type === "tv" && item.season > 0
      ? `فصل ${toPersianDigits(item.season)} قسمت ${toPersianDigits(item.episode)}`
      : null;

  const remove = () => {
    const question =
      item.status === "completed"
        ? `«${item.title}» از گوشی حذف شود؟ فضای فایل آزاد می‌شود.`
        : `دانلود «${item.title}» لغو و فایل ناقصش حذف شود؟`;
    if (!window.confirm(question)) return;
    deleteOfflineDownload(item.id);
    onChanged();
  };

  return (
    <article className="rounded-card border border-edge/10 bg-panel/70 p-3">
      <div className="flex items-start gap-3">
        {item.posterUrl ? (
          <img
            src={item.posterUrl}
            alt=""
            loading="lazy"
            className="h-16 w-11 shrink-0 rounded-lg object-cover"
          />
        ) : (
          <span className="grid h-16 w-11 shrink-0 place-items-center rounded-lg bg-white/5 text-muted">
            <Download className="h-5 w-5" strokeWidth={1.7} />
          </span>
        )}
        <div className="min-w-0 flex-1 space-y-1">
          {detailRoute ? (
            <Link to={detailRoute} className="block truncate font-semibold text-white">
              {item.title}
            </Link>
          ) : (
            <p className="truncate font-semibold text-white">{item.title}</p>
          )}
          <p className="flex flex-wrap items-center gap-1.5 text-micro text-muted">
            {episodeLabel && <span>{episodeLabel}</span>}
            {item.quality && (
              <span dir="ltr" style={{ unicodeBidi: "isolate" }}>
                {item.quality}
              </span>
            )}
            <span>
              {formatBytesFa(item.bytesDownloaded)}
              {item.totalBytes > 0 && <> از {formatBytesFa(item.totalBytes)}</>}
            </span>
            {item.hasSubtitle && (
              <span className="flex items-center gap-1 rounded-full bg-violet-400/12 px-1.5 py-0.5 font-medium text-violet-300">
                <Captions className="h-3 w-3" strokeWidth={1.9} />
                زیرنویس فارسی
              </span>
            )}
          </p>
          <p
            className={`text-caption font-medium ${
              item.status === "completed"
                ? "text-emerald-300"
                : item.status === "failed" || item.status === "missing"
                  ? "text-amber-300"
                  : "text-sky-300"
            }`}
          >
            {downloadStatusLabel(item)}
          </p>
          {item.filename && (
            <p
              className="truncate text-micro text-muted"
              dir="ltr"
              style={{ unicodeBidi: "isolate", textAlign: "right" }}
              title={item.filename}
            >
              {item.filename}
            </p>
          )}
          {item.error && item.status !== "completed" && (
            <p className="text-micro leading-relaxed text-amber-200">{item.error}</p>
          )}
          {item.subtitleError && !item.hasSubtitle && (
            <p className="text-micro text-muted">{item.subtitleError}</p>
          )}
        </div>
      </div>

      {(active || item.status === "paused") && (
        <div
          className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10"
          role="progressbar"
          aria-label={`پیشرفت دانلود ${item.title}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={item.progress >= 0 ? item.progress : undefined}
        >
          <div
            className={`h-full rounded-full transition-all ${
              item.status === "paused" ? "bg-amber-400/70" : "bg-sky-400"
            } ${item.progress < 0 ? "w-1/3 animate-pulse" : ""}`}
            style={item.progress >= 0 ? { width: `${item.progress}%` } : undefined}
          />
        </div>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {item.status === "completed" && hasInternalPlayer() && (
          <>
            <button
              type="button"
              onClick={() => {
                recordOfflinePlay(item, "internal");
                const started = playInternalVideo({
                  title: item.title,
                  mediaKey:
                    item.type === "tv" && item.tmdbId > 0 && item.season > 0
                      ? episodeMediaKey(item.tmdbId, item.season, item.episode)
                      : item.type === "movie" && item.tmdbId > 0
                        ? movieMediaKey(item.tmdbId)
                        : `download:${item.id}`,
                  downloadId: item.id,
                });
                if (!started) playOfflineDownload(item.id);
              }}
              className="flex items-center gap-1.5 rounded-xl bg-emerald-400/15 px-3.5 py-2 text-caption font-semibold text-emerald-200"
            >
              <Play className="h-4 w-4" fill="currentColor" strokeWidth={0} />
              پخش داخلی
            </button>
            <button
              type="button"
              onClick={() => {
                recordOfflinePlay(item);
                playOfflineDownload(item.id);
              }}
              className="flex items-center gap-1.5 rounded-xl bg-white/8 px-3.5 py-2 text-caption font-semibold text-ink-100"
            >
              پخش با MX Player
            </button>
          </>
        )}
        {item.status === "completed" && !hasInternalPlayer() && (
          <button
            type="button"
            onClick={() => {
              recordOfflinePlay(item);
              playOfflineDownload(item.id);
            }}
            className="flex items-center gap-1.5 rounded-xl bg-emerald-400/15 px-3.5 py-2 text-caption font-semibold text-emerald-200"
          >
            <Play className="h-4 w-4" fill="currentColor" strokeWidth={0} />
            پخش آفلاین
          </button>
        )}
        {active && (
          <button
            type="button"
            onClick={() => {
              pauseOfflineDownload(item.id);
              onChanged();
            }}
            className="flex items-center gap-1.5 rounded-xl bg-white/8 px-3.5 py-2 text-caption font-semibold text-white"
          >
            <Pause className="h-4 w-4" strokeWidth={1.9} />
            توقف
          </button>
        )}
        {(item.status === "paused" ||
          item.status === "failed" ||
          item.status === "missing") && (
          <button
            type="button"
            onClick={() => {
              resumeOfflineDownload(item.id);
              onChanged();
            }}
            className="flex items-center gap-1.5 rounded-xl bg-sky-400/15 px-3.5 py-2 text-caption font-semibold text-sky-200"
          >
            <RotateCcw className="h-4 w-4" strokeWidth={1.9} />
            {item.status === "paused" ? "ادامه دانلود" : "تلاش دوباره"}
          </button>
        )}
        <button
          type="button"
          onClick={remove}
          aria-label={`حذف ${item.title}`}
          className="mr-auto flex items-center gap-1.5 rounded-xl bg-rose-400/10 px-3 py-2 text-caption font-medium text-rose-300"
        >
          <Trash2 className="h-4 w-4" strokeWidth={1.8} />
          {active ? "لغو دانلود" : "حذف"}
        </button>
      </div>
    </article>
  );
}

export default DownloadsPage;
