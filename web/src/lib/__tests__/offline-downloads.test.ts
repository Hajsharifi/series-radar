import { afterEach, describe, expect, it, vi } from "vitest";
import {
  downloadStatusLabel,
  findDownloadByUrl,
  formatBytesFa,
  hasOfflineDownloads,
  listOfflineDownloads,
  pauseOfflineDownload,
  playOfflineDownload,
  startOfflineDownload,
  type OfflineDownload,
} from "../offline-downloads";

afterEach(() => {
  vi.unstubAllGlobals();
});

const ITEM = {
  id: "abc",
  url: "https://files.example/Dune.mkv",
  title: "Dune: Part Two",
  filename: "Dune.mkv",
  status: "downloading",
  bytesDownloaded: 450,
  totalBytes: 1000,
  error: "",
  type: "movie",
  tmdbId: 693134,
  season: 0,
  episode: 0,
  quality: "1080p",
  kind: "",
  posterUrl: "",
  hasSubtitle: true,
  subtitleError: "",
  localUri: "content://com.serieradar.app.fileprovider/videos/Dune.mkv",
  createdAt: 1,
};

function stubBridge(overrides: Record<string, unknown> = {}) {
  const bridge = {
    startDownload: vi.fn((_payload: string) =>
      JSON.stringify({ ok: true, id: "abc", status: "queued", duplicate: false, error: "" }),
    ),
    listDownloads: vi.fn(() =>
      JSON.stringify({ items: [ITEM], totalStoredBytes: 450, freeBytes: 9999 }),
    ),
    pauseDownload: vi.fn(() => true),
    resumeDownload: vi.fn(() => true),
    cancelDownload: vi.fn(() => true),
    deleteDownload: vi.fn(() => true),
    playDownload: vi.fn(() => true),
    ...overrides,
  };
  vi.stubGlobal("window", { AndroidReminders: bridge, open: vi.fn() });
  return bridge;
}

describe("offline downloads bridge", () => {
  it("starts a download with metadata and subtitle through the bridge", () => {
    const bridge = stubBridge();
    expect(hasOfflineDownloads()).toBe(true);

    const result = startOfflineDownload({
      url: "https://files.example/Dune.mkv",
      title: "Dune: Part Two",
      filename: "Dune.mkv",
      type: "movie",
      tmdbId: 693134,
      quality: "1080p",
      subtitleUrl: "https://radar.example/fa.srt",
      subtitleName: "فارسی",
    });

    expect(result).toEqual({
      ok: true,
      id: "abc",
      status: "queued",
      duplicate: false,
      error: "",
    });
    const payload = JSON.parse(bridge.startDownload.mock.calls[0][0] as string);
    expect(payload).toMatchObject({
      url: "https://files.example/Dune.mkv",
      tmdbId: 693134,
      subtitleUrl: "https://radar.example/fa.srt",
    });
  });

  it("parses the list, computes progress and finds by URL", () => {
    stubBridge();
    const list = listOfflineDownloads();
    expect(list?.totalStoredBytes).toBe(450);
    expect(list?.items[0].progress).toBe(45);
    expect(list?.items[0].hasSubtitle).toBe(true);
    expect(findDownloadByUrl(list?.items ?? [], ITEM.url)?.id).toBe("abc");
    expect(findDownloadByUrl(list?.items ?? [], "https://x.example/y.mkv")).toBeNull();
  });

  it("drops malformed items and survives malformed bridge output", () => {
    stubBridge({
      listDownloads: () =>
        JSON.stringify({ items: [{ nope: true }, ITEM], totalStoredBytes: "x" }),
    });
    expect(listOfflineDownloads()?.items).toHaveLength(1);

    stubBridge({ listDownloads: () => "not json" });
    expect(listOfflineDownloads()).toBeNull();
  });

  it("pause/play go through the bridge", () => {
    const bridge = stubBridge();
    expect(pauseOfflineDownload("abc")).toBe(true);
    expect(playOfflineDownload("abc")).toBe(true);
    expect(bridge.pauseDownload).toHaveBeenCalledWith("abc");
    expect(bridge.playDownload).toHaveBeenCalledWith("abc");
  });

  it("is unavailable in a plain browser and on an older shell", () => {
    vi.stubGlobal("window", { open: vi.fn() });
    expect(hasOfflineDownloads()).toBe(false);
    expect(listOfflineDownloads()).toBeNull();
    expect(
      startOfflineDownload({
        url: "https://files.example/Dune.mkv",
        title: "Dune",
        filename: "Dune.mkv",
        type: "movie",
        tmdbId: 1,
      }),
    ).toBeNull();

    // Older shell: bridge exists but has no downloads methods.
    vi.stubGlobal("window", { AndroidReminders: {}, open: vi.fn() });
    expect(hasOfflineDownloads()).toBe(false);
    expect(pauseOfflineDownload("abc")).toBe(false);
  });
});

describe("download labels and sizes", () => {
  const base = { ...ITEM, progress: 45 } as unknown as OfflineDownload;

  it("labels every status in Persian", () => {
    expect(downloadStatusLabel({ ...base, status: "downloading" })).toContain("۴۵٪");
    expect(downloadStatusLabel({ ...base, status: "paused" })).toBe("متوقف شده");
    expect(downloadStatusLabel({ ...base, status: "completed" })).toBe("دانلود شده");
    expect(downloadStatusLabel({ ...base, status: "failed" })).toBe("دانلود ناموفق");
    expect(downloadStatusLabel({ ...base, status: "missing" })).toBe("فایل پیدا نشد");
    expect(downloadStatusLabel({ ...base, status: "queued" })).toBe("در صف دانلود");
  });

  it("formats byte sizes in Persian", () => {
    expect(formatBytesFa(0)).toBe("۰ بایت");
    expect(formatBytesFa(700 * 1024 * 1024)).toBe("۷۰۰ مگابایت");
    expect(formatBytesFa(1.4 * 1024 * 1024 * 1024)).toBe("۱٫۴ گیگابایت");
    expect(formatBytesFa(3 * 1024 * 1024 * 1024)).toBe("۳ گیگابایت");
  });
});
