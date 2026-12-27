import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { DownloadsPage } from "../DownloadsPage";

const DOWNLOADING = {
  id: "a1",
  url: "https://files.example/Dune.mkv",
  title: "Dune: Part Two",
  filename: "Dune.mkv",
  status: "downloading",
  bytesDownloaded: 450 * 1024 * 1024,
  totalBytes: 1000 * 1024 * 1024,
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
  localUri: "",
  createdAt: 2,
};

const COMPLETED = {
  ...DOWNLOADING,
  id: "b2",
  url: "https://files.example/Show.S01E01.mkv",
  title: "Show S01E01",
  filename: "Show.S01E01.mkv",
  status: "completed",
  bytesDownloaded: 700 * 1024 * 1024,
  totalBytes: 700 * 1024 * 1024,
  type: "tv",
  season: 1,
  episode: 1,
  createdAt: 1,
};

function stubBridge(items: unknown[]) {
  const bridge = {
    startDownload: vi.fn(() => JSON.stringify({ ok: true })),
    listDownloads: vi.fn(() =>
      JSON.stringify({
        items,
        totalStoredBytes: 1150 * 1024 * 1024,
        freeBytes: 20 * 1024 * 1024 * 1024,
      }),
    ),
    pauseDownload: vi.fn(() => true),
    resumeDownload: vi.fn(() => true),
    cancelDownload: vi.fn(() => true),
    deleteDownload: vi.fn(() => true),
    playDownload: vi.fn(() => true),
  };
  (window as unknown as { AndroidReminders: unknown }).AndroidReminders = bridge;
  return bridge;
}

function renderPage() {
  return render(
    <MemoryRouter>
      <DownloadsPage />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  delete (window as unknown as { AndroidReminders?: unknown }).AndroidReminders;
  vi.restoreAllMocks();
});

describe("DownloadsPage", () => {
  it("shows progress, storage, pause and offline play", () => {
    const bridge = stubBridge([DOWNLOADING, COMPLETED]);
    renderPage();

    expect(screen.getByText("Dune: Part Two")).toBeTruthy();
    expect(screen.getByText(/در حال دانلود… ۴۵٪/)).toBeTruthy();
    expect(screen.getByRole("progressbar")).toBeTruthy();
    expect(screen.getByText(/فضای دانلودها/)).toBeTruthy();
    expect(screen.getAllByText("زیرنویس فارسی").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByText("توقف"));
    expect(bridge.pauseDownload).toHaveBeenCalledWith("a1");

    fireEvent.click(screen.getByText("پخش آفلاین"));
    expect(bridge.playDownload).toHaveBeenCalledWith("b2");
  });

  it("deletes only after confirmation", () => {
    const bridge = stubBridge([COMPLETED]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    renderPage();

    fireEvent.click(screen.getByText("حذف"));
    expect(confirm).toHaveBeenCalled();
    expect(bridge.deleteDownload).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByText("حذف"));
    expect(bridge.deleteDownload).toHaveBeenCalledWith("b2");
  });

  it("shows the empty state", () => {
    stubBridge([]);
    renderPage();
    expect(screen.getByText("هنوز چیزی دانلود نشده")).toBeTruthy();
  });

  it("explains the browser fallback honestly", () => {
    renderPage();
    expect(screen.getByText("دانلود آفلاین فقط داخل اپ اندروید است")).toBeTruthy();
  });
});
