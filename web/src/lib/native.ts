export interface NativeReminder {
  id: number;
  title: string;
  /** Epoch milliseconds (already converted from 09:00 Tehran). */
  triggerAt: number;
  body: string;
  /** Series and movies may share numeric ids, so the kind keeps alarms apart. */
  kind?: "show" | "movie" | "movie_track" | "movie_theatrical";
  /** In-app hash route opened when the notification is tapped. */
  route?: string;
}

interface AndroidReminderBridge {
  sync(payload: string): void;
  requestNotificationPermission?(): void;
  openExactAlarmSettings?(): void;
  updateWidgetData?(json: string): void;
  syncMovieWatchlist?(json: string): void;
  backgroundCheckStatus?(): string;
  checkMovieWatchlistNow?(): void;
  syncDownloadWatchlist?(json: string): void;
  downloadLinksStatus?(): string;
  checkDownloadLinksNow?(): void;
  syncAvailabilityWatchlist?(json: string): void;
  availabilityStatus?(): string;
  checkAvailabilityNow?(): void;
  openExternal?(url: string): void;
  playInMxPlayer?(url: string, title: string): void;
  playInMxPlayerWithSubtitle?(
    url: string,
    title: string,
    subtitleUrl: string,
    subtitleName: string,
  ): void;
  playerDiagnostics?(): string;
  uiSourceInfo?(): string;
  startDownload?(payloadJson: string): string;
  listDownloads?(): string;
  pauseDownload?(id: string): boolean;
  resumeDownload?(id: string): boolean;
  cancelDownload?(id: string): boolean;
  deleteDownload?(id: string): boolean;
  playDownload?(id: string): boolean;
  moveDownload?(id: string, direction: number): boolean;
  saveImageFile?(filename: string, base64Png: string): boolean;
  playInternal?(payloadJson: string): boolean;
  internalPlaybackProgress?(): string;
  downloadAndInstall?(url: string, version: string): void;
  downloadAndInstallVerified?(
    url: string,
    version: string,
    sha256: string,
    signerSha256: string,
  ): boolean;
  saveCalendarFile?(filename: string, content: string): boolean;
  saveBackupFile?(filename: string, content: string): boolean;
  shareText?(title: string, text: string): boolean;
  setSystemBarsColor?(color: string): void;
}

declare global {
  interface Window {
    AndroidReminders?: AndroidReminderBridge;
  }
}

export function isNativeApp(): boolean {
  return typeof window !== "undefined" && Boolean(window.AndroidReminders);
}

/** Hands the upcoming favorited premieres to the Android AlarmManager. */
export function syncNativeReminders(items: NativeReminder[]): void {
  if (!isNativeApp()) return;
  try {
    window.AndroidReminders?.sync(JSON.stringify(items));
  } catch {
    /* bridge must never break the UI */
  }
}

export function requestNotificationPermission(): void {
  if (!isNativeApp()) return;
  try {
    window.AndroidReminders?.requestNotificationPermission?.();
  } catch {
    /* ignore */
  }
}

/** Opens Android's "alarms & reminders" screen so 09:00 stays exact. */
export function openExactAlarmSettings(): void {
  if (!isNativeApp()) return;
  try {
    window.AndroidReminders?.openExactAlarmSettings?.();
  } catch {
    /* ignore */
  }
}

/** Opens a URL in the user's browser / YouTube app instead of a WebView iframe. */
export function openExternalUrl(url: string): void {
  if (!url) return;
  if (isNativeApp()) {
    try {
      if (window.AndroidReminders?.openExternal) {
        window.AndroidReminders.openExternal(url);
        return;
      }
    } catch {
      /* fall through to browser */
    }
  }
  window.open(url, "_blank", "noopener");
}

export interface PlayerDiagnostics {
  /** MX Player editions found on the phone (e.g. com.mxtech.videoplayer.ad). */
  mxPackages: string[];
  /** Whether MX Player also resolves a generic http(s) video/* link. */
  mxInChooser: boolean;
  /** How many apps Android offers for an http(s) video link. */
  videoPlayerCount: number;
  /** Intent path the last play tap took (explicit/package/chooser/...). */
  lastPlayPath: string;
  /** Error class from the last failed intent attempt, if any. */
  lastPlayError: string;
  /** Whether the last play tap carried a Persian subtitle to the player. */
  lastPlaySubtitle: boolean;
}

/** Asks the Android shell which video players the phone really has.
 * Null on the web, on an older shell without the bridge, or on any error:
 * the UI must then not promise MX Player. */
export function getPlayerDiagnostics(): PlayerDiagnostics | null {
  if (!isNativeApp()) return null;
  try {
    const raw = window.AndroidReminders?.playerDiagnostics?.();
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PlayerDiagnostics>;
    if (!Array.isArray(value.mxPackages)) return null;
    return {
      mxPackages: value.mxPackages.filter(
        (name): name is string => typeof name === "string" && name.length > 0,
      ),
      mxInChooser: Boolean(value.mxInChooser),
      videoPlayerCount: Number(value.videoPlayerCount) || 0,
      lastPlayPath: typeof value.lastPlayPath === "string" ? value.lastPlayPath : "",
      lastPlayError: typeof value.lastPlayError === "string" ? value.lastPlayError : "",
      lastPlaySubtitle: Boolean(value.lastPlaySubtitle),
    };
  } catch {
    return null;
  }
}

/** Honest play label: MX Player is named only when the phone has it. */
export function directPlayLabel(diagnostics: PlayerDiagnostics | null): string {
  return diagnostics && diagnostics.mxPackages.length > 0
    ? "پخش با MX Player"
    : "پخش با پخش‌کننده گوشی";
}

export interface PlaySubtitle {
  /** Absolute https URL of the normalized .srt on our API origin. */
  url: string;
  name: string;
}

/** Plays a direct video file in MX Player on the phone (Android app only),
 * optionally handing it a Persian subtitle URL. In a plain browser, or on
 * an older shell without the subtitle bridge, the file simply plays/opens
 * without the subtitle rather than not at all. */
export function playDirectVideo(
  url: string,
  title: string,
  subtitle?: PlaySubtitle | null,
): void {
  if (!url) return;
  if (isNativeApp()) {
    try {
      if (subtitle?.url && window.AndroidReminders?.playInMxPlayerWithSubtitle) {
        window.AndroidReminders.playInMxPlayerWithSubtitle(
          url,
          title,
          subtitle.url,
          subtitle.name || "فارسی",
        );
        return;
      }
      if (window.AndroidReminders?.playInMxPlayer) {
        window.AndroidReminders.playInMxPlayer(url, title);
        return;
      }
    } catch {
      /* fall through to browser */
    }
  }
  window.open(url, "_blank", "noopener");
}

export interface SubtitleChoice {
  url: string;
  name: string;
}

/** Next episode the player may autoplay (real file already resolved). */
export interface NextEpisodePlay {
  url: string;
  title: string;
  subtitle?: PlaySubtitle | null;
  subtitleOptions?: SubtitleChoice[];
  mediaKey: string;
}

export interface InternalPlayRequest {
  /** Streamed CCloud file (http/https). Omit when downloadId is set. */
  url?: string;
  title: string;
  subtitle?: PlaySubtitle | null;
  /**
   * Every Persian subtitle option for this title/episode, so the player
   * can switch subtitles mid-playback without leaving. When no subtitle
   * is attached yet, the player auto-picks the first option itself.
   */
  subtitleOptions?: SubtitleChoice[];
  /** Resume key, e.g. "tv:123:s1e2" / "movie:456" / "download:<id>". */
  mediaKey: string;
  /** Downloaded offline file id; the shell resolves the local path itself. */
  downloadId?: string;
  /** Resolved next episode for autoplay-next (countdown, cancellable). */
  nextEpisode?: NextEpisodePlay | null;
  /**
   * Label of the next episode (e.g. "S01E03") when it exists but no
   * playable file was resolved: the player then shows an honest
   * «قسمت بعد» button instead of autoplay.
   */
  nextEpisodeLabel?: string;
}

/** True only when the installed shell really has the internal player. */
export function hasInternalPlayer(): boolean {
  return isNativeApp() && typeof window.AndroidReminders?.playInternal === "function";
}

/**
 * «پخش داخلی»: plays in the app's own Media3 player with the Persian
 * subtitle attached and resume. False on the web, on an older shell, or
 * when the shell rejects the request — callers then fall back to MX Player
 * so a tap never silently does nothing.
 */
export function playInternalVideo(request: InternalPlayRequest): boolean {
  if (!hasInternalPlayer()) return false;
  if (!request.downloadId && !request.url) return false;
  try {
    return window.AndroidReminders?.playInternal?.(JSON.stringify({
      url: request.url ?? "",
      title: request.title,
      subtitleUrl: request.subtitle?.url ?? "",
      subtitleName: request.subtitle?.name ?? "فارسی",
      subtitleOptions: (request.subtitleOptions ?? []).slice(0, 20),
      mediaKey: request.mediaKey,
      downloadId: request.downloadId ?? "",
      nextEpisode: request.nextEpisode
        ? {
            url: request.nextEpisode.url,
            title: request.nextEpisode.title,
            subtitleUrl: request.nextEpisode.subtitle?.url ?? "",
            subtitleName: request.nextEpisode.subtitle?.name ?? "فارسی",
            subtitleOptions: (request.nextEpisode.subtitleOptions ?? []).slice(0, 20),
            mediaKey: request.nextEpisode.mediaKey,
          }
        : null,
      nextEpisodeLabel: request.nextEpisodeLabel ?? "",
    })) === true;
  } catch {
    return false;
  }
}

export interface InternalProgressEntry {
  mediaKey: string;
  positionMs: number;
  durationMs: number;
  updatedAt: number;
}

/**
 * Resume points recorded by the internal player. Empty on the web / older
 * shell / malformed output. The web layer folds these into «ادامه تماشا»
 * (see syncInternalProgress in play-history).
 */
export function getInternalPlaybackProgress(): InternalProgressEntry[] {
  if (!isNativeApp()) return [];
  try {
    const raw = window.AndroidReminders?.internalPlaybackProgress?.();
    if (!raw) return [];
    const value = JSON.parse(raw) as unknown;
    if (!Array.isArray(value)) return [];
    const entries: InternalProgressEntry[] = [];
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      const mediaKey = typeof record.mediaKey === "string" ? record.mediaKey : "";
      const positionMs = Number(record.positionMs);
      if (!mediaKey || !Number.isFinite(positionMs) || positionMs <= 0) continue;
      entries.push({
        mediaKey,
        positionMs,
        durationMs: Math.max(0, Number(record.durationMs) || 0),
        updatedAt: Math.max(0, Number(record.updatedAt) || 0),
      });
    }
    return entries;
  } catch {
    return [];
  }
}

/** Opens the Android share sheet (ACTION_SEND chooser). False on web or on
 * an older shell without the bridge, so callers can fall back. */
export function shareViaNative(title: string, text: string): boolean {
  if (!isNativeApp() || !text) return false;
  try {
    return window.AndroidReminders?.shareText?.(title, text) === true;
  } catch {
    return false;
  }
}

/** Downloads the GitHub release APK and hands it to the package installer. */
/** Saves an .ics file through the native Downloads bridge. Returns false on web. */
export function saveCalendarFile(filename: string, content: string): boolean {
  if (!isNativeApp()) return false;
  try {
    return window.AndroidReminders?.saveCalendarFile?.(filename, content) === true;
  } catch {
    return false;
  }
}

export function saveBackupFile(filename: string, content: string): boolean {
  if (!isNativeApp()) return false;
  try {
    if (window.AndroidReminders?.saveBackupFile) {
      return window.AndroidReminders.saveBackupFile(filename, content) === true;
    }
    return window.AndroidReminders?.saveCalendarFile?.(filename, content) === true;
  } catch {
    return false;
  }
}

export function downloadAndInstallApk(url: string, version: string): void {
  if (!isNativeApp()) {
    window.open(url, "_blank", "noopener");
    return;
  }
  try {
    window.AndroidReminders?.downloadAndInstall?.(url, version);
  } catch {
    window.open(url, "_blank", "noopener");
  }
}

/**
 * Verified in-app update: the shell downloads the APK and only hands it
 * to the installer after its sha256 and signer fingerprint match the
 * update manifest. False on the web or an older shell without the
 * verified bridge — callers must then not promise a verified install.
 */
export function downloadAndInstallVerifiedApk(
  url: string,
  version: string,
  sha256: string,
  signerSha256: string,
): boolean {
  if (!isNativeApp()) return false;
  try {
    return window.AndroidReminders?.downloadAndInstallVerified?.(
      url, version, sha256, signerSha256,
    ) === true;
  } catch {
    return false;
  }
}

export function hasVerifiedUpdateBridge(): boolean {
  return isNativeApp()
    && typeof window.AndroidReminders?.downloadAndInstallVerified === "function";
}

/** Keeps the Android status/navigation bars in sync with the AMOLED theme. */
export function setSystemBarsColor(color: string): void {
  try {
    window.AndroidReminders?.setSystemBarsColor?.(color);
  } catch {
    /* ignore */
  }
}

/** Gives the native background checker the starred movies. It only needs to
 * act on films whose digital date was unknown when the app was last open -
 * known dates already have an exact alarm. */
export interface WatchedMovie {
  id: number;
  title: string;
  digitalDate: string;
  stage: string;
}

export function syncMovieWatchlist(items: WatchedMovie[]): void {
  if (!isNativeApp()) return;
  try {
    window.AndroidReminders?.syncMovieWatchlist?.(JSON.stringify(items));
  } catch {
    /* bridge must never break the UI */
  }
}

export interface BackgroundCheckStatus {
  /** Epoch milliseconds of the last background attempt, 0 if never. */
  lastCheck: number;
  /** Whether that attempt reached the movie API successfully. */
  lastOk: boolean;
  /** Number of starred movies handed to the background checker. */
  watched: number;
  /** Whether a periodic check is currently armed. */
  armed: boolean;
}

/** Reads the native watchlist checker's status (synchronous bridge call). */
export function getBackgroundCheckStatus(): BackgroundCheckStatus | null {
  if (!isNativeApp()) return null;
  try {
    const raw = window.AndroidReminders?.backgroundCheckStatus?.();
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<BackgroundCheckStatus>;
    return {
      lastCheck: Number(value.lastCheck) || 0,
      lastOk: Boolean(value.lastOk),
      watched: Number(value.watched) || 0,
      armed: Boolean(value.armed),
    };
  } catch {
    return null;
  }
}

/** Asks the native checker to run now (throttled to one check / 30s). */
export function checkMovieWatchlistNow(): void {
  if (!isNativeApp()) return;
  try {
    window.AndroidReminders?.checkMovieWatchlistNow?.();
  } catch {
    /* ignore */
  }
}

/** A starred title handed to the hourly download-link checker. */
export interface DownloadWatchItem {
  key: string;
  title: string;
  kind: "movie" | "series";
  source?: "tmdb" | "tvmaze";
  archived?: boolean;
}

export interface DownloadQuietSettings {
  enabled: boolean;
  start: string;
  end: string;
}

export function syncDownloadWatchlist(
  items: DownloadWatchItem[],
  quiet?: DownloadQuietSettings,
): void {
  if (!isNativeApp()) return;
  try {
    window.AndroidReminders?.syncDownloadWatchlist?.(JSON.stringify({
      items,
      quiet: quiet ?? { enabled: false, start: "23:00", end: "07:00" },
    }));
  } catch {
    /* bridge must never break the UI */
  }
}

export interface DownloadCheckStatus {
  lastCheck: number;
  lastOk: boolean;
  watched: number;
  armed: boolean;
  notified: number;
}

/** Status of the separate hourly download-link worker. */
export function getDownloadCheckStatus(): DownloadCheckStatus | null {
  if (!isNativeApp()) return null;
  try {
    const raw = window.AndroidReminders?.downloadLinksStatus?.();
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<DownloadCheckStatus>;
    return {
      lastCheck: Number(value.lastCheck) || 0,
      lastOk: Boolean(value.lastOk),
      watched: Number(value.watched) || 0,
      armed: Boolean(value.armed),
      notified: Number(value.notified) || 0,
    };
  } catch {
    return null;
  }
}

/** Asks the download-link checker to run now (throttled natively). */
export function checkDownloadLinksNow(): void {
  if (!isNativeApp()) return;
  try {
    window.AndroidReminders?.checkDownloadLinksNow?.();
  } catch {
    /* ignore */
  }
}

/** A followed (starred) TMDB series handed to the dub/sub alert checker. */
export interface AvailabilityWatchItem {
  id: number;
  title: string;
}

export function syncAvailabilityWatchlist(
  items: AvailabilityWatchItem[],
  quiet?: DownloadQuietSettings,
): void {
  if (!isNativeApp()) return;
  try {
    window.AndroidReminders?.syncAvailabilityWatchlist?.(JSON.stringify({
      items,
      quiet: quiet ?? { enabled: false, start: "23:00", end: "07:00" },
    }));
  } catch {
    /* bridge must never break the UI */
  }
}

export interface AvailabilityCheckStatus {
  lastCheck: number;
  lastOk: boolean;
  watched: number;
  armed: boolean;
  notified: number;
}

/** Status of the hourly dub/sub new-episode checker. */
export function getAvailabilityCheckStatus(): AvailabilityCheckStatus | null {
  if (!isNativeApp()) return null;
  try {
    const raw = window.AndroidReminders?.availabilityStatus?.();
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<AvailabilityCheckStatus>;
    return {
      lastCheck: Number(value.lastCheck) || 0,
      lastOk: Boolean(value.lastOk),
      watched: Number(value.watched) || 0,
      armed: Boolean(value.armed),
      notified: Number(value.notified) || 0,
    };
  } catch {
    return null;
  }
}

/** Asks the dub/sub checker to run now (throttled natively). */
export function checkAvailabilityNow(): void {
  if (!isNativeApp()) return;
  try {
    window.AndroidReminders?.checkAvailabilityNow?.();
  } catch {
    /* ignore */
  }
}

/** Sends widget data (next 3 upcoming items) to Android widget. */
export function updateWidgetData(items: Array<{
  id: number;
  title: string;
  subtitle: string;
  type: "series" | "movie";
  posterUrl?: string;
  /** «امروز» / «فردا» / weekday label (v1.30 widget). */
  dayLabel?: string;
}>): void {
  if (!isNativeApp()) return;
  try {
    window.AndroidReminders?.updateWidgetData?.(JSON.stringify(items));
  } catch {
    /* ignore */
  }
}

export interface UiSourceInfo {
  /** Where the Android shell loaded the web UI from. */
  source: "remote" | "cached" | "bundled";
  /** The shell's own app version. */
  appVersion: string;
  /** The shell's versionCode (0 when an older shell does not report it). */
  appVersionCode: number;
  /** Epoch milliseconds of the last successful remote fetch. */
  fetchedAt: number;
  /** Hash-pin state (v1.30 shell): verified / legacy / rejected / unknown. */
  hashStatus: "verified" | "legacy" | "rejected" | "unknown";
  /** UI version from the signed manifest, "" when unknown. */
  uiVersion: string;
  /** SHA-256 hex of the checked index, "" when unknown. */
  indexSha256: string;
}

/** Asks the Android shell where the loaded web UI came from.
 * Null on the web, on an older shell without the bridge method, or on any
 * invalid answer: the UI must then stay silent rather than guess. */
export function getUiSourceInfo(): UiSourceInfo | null {
  if (!isNativeApp()) return null;
  try {
    const raw = window.AndroidReminders?.uiSourceInfo?.();
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<UiSourceInfo>;
    if (value.source !== "remote" && value.source !== "cached" && value.source !== "bundled") {
      return null;
    }
    return {
      source: value.source,
      appVersion: typeof value.appVersion === "string" ? value.appVersion : "",
      appVersionCode:
        typeof value.appVersionCode === "number" && Number.isFinite(value.appVersionCode)
          ? value.appVersionCode
          : 0,
      fetchedAt:
        typeof value.fetchedAt === "number" && Number.isFinite(value.fetchedAt)
          ? value.fetchedAt
          : 0,
      hashStatus:
        value.hashStatus === "verified" ||
        value.hashStatus === "legacy" ||
        value.hashStatus === "rejected"
          ? value.hashStatus
          : "unknown",
      uiVersion: typeof value.uiVersion === "string" ? value.uiVersion : "",
      indexSha256:
        typeof value.indexSha256 === "string" ? value.indexSha256 : "",
    };
  } catch {
    return null;
  }
}

/** Persian hash-pin label for Settings ← درباره. */
export function hashStatusLabel(info: UiSourceInfo | null): string {
  if (!info || info.hashStatus === "unknown") return "در نسخهٔ بعدی اپ";
  if (info.hashStatus === "verified") {
    return info.uiVersion
      ? `تأییدشده با امضای سرور (نسخهٔ رابط ${info.uiVersion})`
      : "تأییدشده با امضای سرور";
  }
  if (info.hashStatus === "rejected") {
    return "رابط آنلاین رد شد (hash جور نبود)؛ نسخهٔ ذخیره‌شده/داخل اپ باز شد";
  }
  return "بدون hash منتشرشده (رفتار قبلی)";
}

/** Saves a PNG into Downloads via the shell (weekly card). False on web/old shell. */
export function saveImageFileNative(filename: string, base64Png: string): boolean {
  if (!isNativeApp()) return false;
  try {
    return window.AndroidReminders?.saveImageFile?.(filename, base64Png) === true;
  } catch {
    return false;
  }
}

export function hasSaveImageFile(): boolean {
  return isNativeApp() && typeof window.AndroidReminders?.saveImageFile === "function";
}

/** Honest source label: never claims "online" unless the shell said so. */
export function uiSourceLabel(info: UiSourceInfo | null, native: boolean): string {
  if (!info) return native ? "نامشخص" : "وب";
  if (info.source === "remote") return "آنلاین — آخرین نسخهٔ وب";
  if (info.source === "cached") return "آخرین نسخهٔ آنلاین (حافظهٔ گوشی)";
  return "داخل اپ — آفلاین";
}
