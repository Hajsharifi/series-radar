import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { SourcesPanel } from "../SourcesPanel";

const SOURCES = {
  type: "movie",
  tmdbId: 693134,
  season: null,
  episode: null,
  title: "Dune: Part Two",
  year: 2024,
  imdbId: "tt15239678",
  ccloud: {
    status: "ok",
    items: [
      {
        url: "https://files.example/Dune.Part.Two.2024.1080p.mkv",
        quality: "1080p",
        kind: "",
        label: "1080",
        filename: "Dune.Part.Two.2024.1080p.mkv",
      },
      {
        url: "https://files.example/Dune.Part.Two.2024.softsub.mkv",
        quality: "720p",
        kind: "softsub",
        label: "720 زیرنویس چسبیده",
        filename: "Dune.Part.Two.2024.softsub.mkv",
      },
    ],
  },
  torrentio: { status: "empty", items: [] },
};

const SUBTITLES = {
  type: "movie",
  tmdbId: 693134,
  season: null,
  episode: null,
  title: "Dune: Part Two",
  year: 2024,
  imdbId: "tt15239678",
  status: "ok",
  providers: { opensubtitles: "ok", stremio: "ok", subdl: "disabled" },
  items: [
    {
      id: "os:111",
      provider: "opensubtitles",
      release: "Dune.Part.Two.2024.1080p.BluRay",
      filename: "Dune.fa.srt",
      language: "fa",
      format: "srt",
      downloads: 5000,
      rating: 8,
      hearingImpaired: false,
      score: 90,
      url: "/api/subtitles/file.srt?type=movie&tmdb_id=693134&sub=os%3A111",
    },
  ],
};

function stubFetch(subtitles: unknown = SUBTITLES) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const data = url.includes("/api/subtitles") ? subtitles : SOURCES;
    return { ok: true, status: 200, json: async () => data };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SourcesPanel type="movie" tmdbId={693134} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { AndroidReminders?: unknown }).AndroidReminders;
});

describe("SourcesPanel Persian subtitles", () => {
  it("auto-picks a subtitle and attaches it to the plain direct row only", async () => {
    stubFetch();
    const playInMxPlayerWithSubtitle = vi.fn();
    const playInMxPlayer = vi.fn();
    // native.ts reads window.AndroidReminders
    (window as unknown as { AndroidReminders: unknown }).AndroidReminders = {
      playInMxPlayer,
      playInMxPlayerWithSubtitle,
      playerDiagnostics: () =>
        JSON.stringify({
          mxPackages: ["com.mxtech.videoplayer.ad"],
          mxInChooser: true,
          videoPlayerCount: 2,
          lastPlayPath: "",
          lastPlayError: "",
          lastPlaySubtitle: false,
        }),
    };

    renderPanel();
    fireEvent.click(screen.getByText("منابع پخش"));
    expect(await screen.findByText("زیرنویس فارسی")).toBeTruthy();
    expect(await screen.findByText("Dune.Part.Two.2024.1080p.BluRay")).toBeTruthy();
    expect(await screen.findByText("+ زیرنویس فارسی")).toBeTruthy();

    fireEvent.click(screen.getByTitle("Dune.Part.Two.2024.1080p.mkv"));
    expect(playInMxPlayerWithSubtitle).toHaveBeenCalledWith(
      "https://files.example/Dune.Part.Two.2024.1080p.mkv",
      "Dune: Part Two",
      expect.stringContaining("/api/subtitles/file.srt"),
      "فارسی",
    );

    // The burned-in soft-sub row plays without the extra subtitle.
    fireEvent.click(screen.getByTitle("Dune.Part.Two.2024.softsub.mkv"));
    expect(playInMxPlayer).toHaveBeenCalledWith(
      "https://files.example/Dune.Part.Two.2024.softsub.mkv",
      "Dune: Part Two",
    );
  });

  it("shows the empty state when no Persian subtitle exists", async () => {
    stubFetch({ ...SUBTITLES, status: "empty", items: [] });
    renderPanel();
    fireEvent.click(screen.getByText("منابع پخش"));
    expect(await screen.findByText("زیرنویس فارسی پیدا نشد.")).toBeTruthy();
  });

  it("starts an offline download with the Persian subtitle from a direct row", async () => {
    stubFetch();
    const startDownload = vi.fn((_payload: string) =>
      JSON.stringify({ ok: true, id: "x1", status: "queued", duplicate: false, error: "" }),
    );
    (window as unknown as { AndroidReminders: unknown }).AndroidReminders = {
      playInMxPlayer: vi.fn(),
      playerDiagnostics: () =>
        JSON.stringify({
          mxPackages: ["com.mxtech.videoplayer.ad"],
          mxInChooser: true,
          videoPlayerCount: 2,
          lastPlayPath: "",
          lastPlayError: "",
          lastPlaySubtitle: false,
        }),
      startDownload,
      listDownloads: () =>
        JSON.stringify({ items: [], totalStoredBytes: 0, freeBytes: 0 }),
    };

    renderPanel();
    fireEvent.click(screen.getByText("منابع پخش"));
    expect(await screen.findByText("+ زیرنویس فارسی")).toBeTruthy();
    const buttons = await screen.findAllByLabelText(/دانلود آفلاین/);
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[0]);

    expect(startDownload).toHaveBeenCalledOnce();
    const payload = JSON.parse(startDownload.mock.calls[0][0] as string);
    expect(payload).toMatchObject({
      url: "https://files.example/Dune.Part.Two.2024.1080p.mkv",
      title: "Dune: Part Two",
      filename: "Dune.Part.Two.2024.1080p.mkv",
      type: "movie",
      tmdbId: 693134,
    });
    expect(payload.subtitleUrl).toContain("/api/subtitles/file.srt");
    expect(await screen.findByText(/دانلود شروع شد/)).toBeTruthy();
  });
});
