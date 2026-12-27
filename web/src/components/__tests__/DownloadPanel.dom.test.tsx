import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { DownloadPanel } from "../DownloadPanel";
import type { DownloadPayload } from "../../lib/downloads";

const KEY = "series:tmdb:224377";
let payload: DownloadPayload | undefined;

vi.mock("../../hooks/useDownloads", () => ({
  useDownloads: () => ({
    items: payload ? { [KEY]: payload } : {},
    loading: false,
    refreshing: false,
    error: null,
    refresh: vi.fn(),
  }),
}));

const SOURCE = {
  kind: "series" as const,
  title: "Harry Potter",
  url: "https://www.myf2ms.top/series/harry-potter/",
  mirrorUrl: "https://www.daneshpaz.top/series/harry-potter/",
  donyayeUrl: "https://donyayeserial-new1.top/?s=Harry+Potter",
};

afterEach(() => {
  cleanup();
  payload = undefined;
});

describe("DownloadPanel source buttons", () => {
  it("shows both buttons when found with no direct links (screenshot state)", () => {
    payload = {
      key: KEY,
      status: "found",
      checkedAt: "2026-12-27T21:18:23Z",
      source: SOURCE,
      seasons: [],
      linksUnavailable: true,
    };
    render(<DownloadPanel keyName={KEY} />);
    expect(screen.getByText("باز کردن در daneshpaz.top")).toBeTruthy();
    expect(screen.getByText("جستجو در دنیای سریال")).toBeTruthy();
  });

  it("shows both buttons when found with direct links", () => {
    payload = {
      key: KEY,
      status: "found",
      checkedAt: "2026-12-27T21:18:23Z",
      source: { ...SOURCE, kind: "movie" },
      groups: [
        {
          id: "g1",
          label: "دوبله فارسی",
          kind: "dubbled",
          items: [
            {
              id: "i1",
              quality: "1080p",
              links: [
                {
                  id: "l1",
                  url: "https://files.example/movie.mkv",
                  label: "دانلود",
                  filename: "movie.mkv",
                },
              ],
            },
          ],
        },
      ],
    };
    render(<DownloadPanel keyName={KEY} />);
    expect(screen.getByText("باز کردن در daneshpaz.top")).toBeTruthy();
    expect(screen.getByText("جستجو در دنیای سریال")).toBeTruthy();
  });

  it("shows the Donyaye search button when nothing matched", () => {
    payload = {
      key: KEY,
      status: "none",
      checkedAt: "2026-12-27T21:18:23Z",
      donyayeUrl: SOURCE.donyayeUrl,
    };
    render(<DownloadPanel keyName={KEY} />);
    expect(screen.getByText("جستجو در دنیای سریال")).toBeTruthy();
  });

  it("shows the Donyaye search button on source error", () => {
    payload = {
      key: KEY,
      status: "error",
      checkedAt: "2026-12-27T21:18:23Z",
      error: "source down",
      donyayeUrl: SOURCE.donyayeUrl,
    };
    render(<DownloadPanel keyName={KEY} />);
    expect(screen.getByText("جستجو در دنیای سریال")).toBeTruthy();
  });
});
