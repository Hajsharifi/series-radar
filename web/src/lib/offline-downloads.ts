import { toPersianDigits } from "./date";
import { isNativeApp } from "./native";

/**
 * Offline downloads of CCloud direct files, handled by the Android shell
 * (foreground service + HTTP Range resume; files stay on the phone and play
 * in MX Player with the downloaded Persian subtitle). In a plain browser
 * there is no bridge: callers fall back to opening/copying the link and say
 * so honestly.
 */

export type OfflineDownloadStatus =
  | "queued"
  | "downloading"
  | "paused"
  | "completed"
  | "failed"
  | "missing";

export interface OfflineDownload {
  id: string;
  url: string;
  title: string;
  filename: string;
  status: OfflineDownloadStatus;
  bytesDownloaded: number;
  totalBytes: number;
  /** 0..100, or -1 when the server never reported a total size. */
  progress: number;
  error: string;
  type: "movie" | "tv";
  tmdbId: number;
  season: number;
  episode: number;
  quality: string;
  kind: string;
  posterUrl: string;
  hasSubtitle: boolean;
  subtitleError: string;
  localUri: string;
  createdAt: number;
  /** 1-based position in the active queue (0 = not queued; older shells omit it). */
  queuePosition: number;
}

export interface OfflineDownloadsList {
  items: OfflineDownload[];
  totalStoredBytes: number;
  freeBytes: number;
}

export interface StartDownloadRequest {
  url: string;
  title: string;
  filename: string;
  type: "movie" | "tv";
  tmdbId: number;
  season?: number;
  episode?: number;
  quality?: string;
  kind?: string;
  posterUrl?: string;
  subtitleUrl?: string;
  subtitleName?: string;
}

export interface StartDownloadResult {
  ok: boolean;
  id: string;
  status: string;
  duplicate: boolean;
  error: string;
}

const STATUSES: OfflineDownloadStatus[] = [
  "queued",
  "downloading",
  "paused",
  "completed",
  "failed",
  "missing",
];

function bridge() {
  return typeof window !== "undefined" ? window.AndroidReminders : undefined;
}

/** True only when the installed shell really has the downloads bridge. */
export function hasOfflineDownloads(): boolean {
  return isNativeApp() && typeof bridge()?.startDownload === "function";
}

export function startOfflineDownload(
  request: StartDownloadRequest,
): StartDownloadResult | null {
  if (!hasOfflineDownloads()) return null;
  try {
    const raw = bridge()?.startDownload?.(JSON.stringify(request));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<StartDownloadResult>;
    return {
      ok: Boolean(value.ok),
      id: typeof value.id === "string" ? value.id : "",
      status: typeof value.status === "string" ? value.status : "",
      duplicate: Boolean(value.duplicate),
      error: typeof value.error === "string" ? value.error : "",
    };
  } catch {
    return null;
  }
}

function parseItem(value: unknown): OfflineDownload | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  const id = typeof item.id === "string" ? item.id : "";
  const url = typeof item.url === "string" ? item.url : "";
  if (!id || !url) return null;
  const status = STATUSES.includes(item.status as OfflineDownloadStatus)
    ? (item.status as OfflineDownloadStatus)
    : "failed";
  const bytesDownloaded = Math.max(0, Number(item.bytesDownloaded) || 0);
  const totalBytes = Math.max(0, Number(item.totalBytes) || 0);
  return {
    id,
    url,
    title: typeof item.title === "string" && item.title ? item.title : "بدون عنوان",
    filename: typeof item.filename === "string" ? item.filename : "",
    status,
    bytesDownloaded,
    totalBytes,
    progress:
      totalBytes > 0
        ? Math.min(100, Math.floor((bytesDownloaded * 100) / totalBytes))
        : -1,
    error: typeof item.error === "string" ? item.error : "",
    type: item.type === "tv" ? "tv" : "movie",
    tmdbId: Number(item.tmdbId) || 0,
    season: Number(item.season) || 0,
    episode: Number(item.episode) || 0,
    quality: typeof item.quality === "string" ? item.quality : "",
    kind: typeof item.kind === "string" ? item.kind : "",
    posterUrl: typeof item.posterUrl === "string" ? item.posterUrl : "",
    hasSubtitle: Boolean(item.hasSubtitle),
    subtitleError: typeof item.subtitleError === "string" ? item.subtitleError : "",
    localUri: typeof item.localUri === "string" ? item.localUri : "",
    createdAt: Number(item.createdAt) || 0,
    queuePosition: Math.max(0, Number(item.queuePosition) || 0),
  };
}

/** Null in a plain browser / older shell; empty list when nothing stored. */
export function listOfflineDownloads(): OfflineDownloadsList | null {
  if (!hasOfflineDownloads()) return null;
  try {
    const raw = bridge()?.listDownloads?.();
    if (!raw) return null;
    const value = JSON.parse(raw) as {
      items?: unknown;
      totalStoredBytes?: unknown;
      freeBytes?: unknown;
    };
    const items = Array.isArray(value.items)
      ? value.items
          .map(parseItem)
          .filter((item): item is OfflineDownload => item !== null)
      : [];
    return {
      items,
      totalStoredBytes: Math.max(0, Number(value.totalStoredBytes) || 0),
      freeBytes: Math.max(0, Number(value.freeBytes) || 0),
    };
  } catch {
    return null;
  }
}

function callBridge(method: "pauseDownload" | "resumeDownload" | "cancelDownload" | "deleteDownload" | "playDownload", id: string): boolean {
  if (!hasOfflineDownloads() || !id) return false;
  try {
    return bridge()?.[method]?.(id) === true;
  } catch {
    return false;
  }
}

export function pauseOfflineDownload(id: string): boolean {
  return callBridge("pauseDownload", id);
}

export function resumeOfflineDownload(id: string): boolean {
  return callBridge("resumeDownload", id);
}

export function cancelOfflineDownload(id: string): boolean {
  return callBridge("cancelDownload", id);
}

export function deleteOfflineDownload(id: string): boolean {
  return callBridge("deleteDownload", id);
}

/** Hands the downloaded file (+ Persian subtitle) to MX Player. */
export function playOfflineDownload(id: string): boolean {
  return callBridge("playDownload", id);
}

/** True when the shell supports reordering the queue (v1.30+). */
export function hasQueueReorder(): boolean {
  return hasOfflineDownloads() && typeof bridge()?.moveDownload === "function";
}

/** Move a queued download one step up (-1) or down (+1). */
export function moveOfflineDownload(id: string, direction: -1 | 1): boolean {
  if (!hasQueueReorder() || !id) return false;
  try {
    return bridge()?.moveDownload?.(id, direction) === true;
  } catch {
    return false;
  }
}

export function findDownloadByUrl(
  items: OfflineDownload[],
  url: string,
): OfflineDownload | null {
  return items.find((item) => item.url === url) ?? null;
}

export function downloadStatusLabel(item: OfflineDownload): string {
  switch (item.status) {
    case "queued":
      return "در صف دانلود";
    case "downloading":
      return item.progress >= 0
        ? `در حال دانلود… ${toPersianDigits(item.progress)}٪`
        : "در حال دانلود…";
    case "paused":
      return "متوقف شده";
    case "completed":
      return "دانلود شده";
    case "missing":
      return "فایل پیدا نشد";
    case "failed":
      return "دانلود ناموفق";
  }
}

/** Persian byte size: «۱٫۴ گیگابایت» / «۷۰۰ مگابایت». */
export function formatBytesFa(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "۰ بایت";
  const units = ["بایت", "کیلوبایت", "مگابایت", "گیگابایت", "ترابایت"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const text = value >= 100 || unit === 0
    ? String(Math.round(value))
    : value.toFixed(1).replace(/\.0$/, "");
  return `${toPersianDigits(text.replace(".", "٫"))} ${units[unit]}`;
}
