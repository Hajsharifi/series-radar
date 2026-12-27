import { afterEach, describe, expect, it, vi } from "vitest";
import { directPlayLabel, getPlayerDiagnostics, playDirectVideo } from "../native";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playDirectVideo", () => {
  it("hands the file to MX Player through the Android bridge", () => {
    const playInMxPlayer = vi.fn();
    vi.stubGlobal("window", { AndroidReminders: { playInMxPlayer }, open: vi.fn() });

    playDirectVideo("https://host.example/movie.mkv", "Dune: Part Two");

    expect(playInMxPlayer).toHaveBeenCalledWith(
      "https://host.example/movie.mkv",
      "Dune: Part Two",
    );
  });

  it("hands the Persian subtitle to MX Player when chosen", () => {
    const playInMxPlayerWithSubtitle = vi.fn();
    const playInMxPlayer = vi.fn();
    vi.stubGlobal("window", {
      AndroidReminders: { playInMxPlayer, playInMxPlayerWithSubtitle },
      open: vi.fn(),
    });

    playDirectVideo("https://host.example/movie.mkv", "Dune", {
      url: "https://radar.example/api/subtitles/file.srt?sub=os%3A1",
      name: "فارسی",
    });

    expect(playInMxPlayerWithSubtitle).toHaveBeenCalledWith(
      "https://host.example/movie.mkv",
      "Dune",
      "https://radar.example/api/subtitles/file.srt?sub=os%3A1",
      "فارسی",
    );
    expect(playInMxPlayer).not.toHaveBeenCalled();
  });

  it("still plays without subtitle on an older shell", () => {
    const playInMxPlayer = vi.fn();
    vi.stubGlobal("window", { AndroidReminders: { playInMxPlayer }, open: vi.fn() });

    playDirectVideo("https://host.example/movie.mkv", "Dune", {
      url: "https://radar.example/fa.srt",
      name: "فارسی",
    });

    expect(playInMxPlayer).toHaveBeenCalledWith("https://host.example/movie.mkv", "Dune");
  });

  it("opens the link normally in a plain browser", () => {
    const open = vi.fn();
    vi.stubGlobal("window", { open });

    playDirectVideo("https://host.example/movie.mp4", "Dune: Part Two");

    expect(open).toHaveBeenCalledWith(
      "https://host.example/movie.mp4",
      "_blank",
      "noopener",
    );
  });

  it("falls back to opening the link when the bridge throws", () => {
    const open = vi.fn();
    vi.stubGlobal("window", {
      AndroidReminders: {
        playInMxPlayer: () => {
          throw new Error("boom");
        },
      },
      open,
    });

    playDirectVideo("https://host.example/movie.mp4", "Dune: Part Two");

    expect(open).toHaveBeenCalledOnce();
  });
});

describe("getPlayerDiagnostics", () => {
  it("parses the Android shell diagnostics", () => {
    vi.stubGlobal("window", {
      AndroidReminders: {
        playerDiagnostics: () =>
          JSON.stringify({
            mxPackages: ["com.mxtech.videoplayer.ad"],
            mxInChooser: true,
            videoPlayerCount: 3,
            lastPlayPath: "explicit:com.mxtech.videoplayer.ad",
            lastPlayError: "",
            lastPlaySubtitle: true,
          }),
      },
      open: vi.fn(),
    });

    expect(getPlayerDiagnostics()).toEqual({
      mxPackages: ["com.mxtech.videoplayer.ad"],
      mxInChooser: true,
      videoPlayerCount: 3,
      lastPlayPath: "explicit:com.mxtech.videoplayer.ad",
      lastPlayError: "",
      lastPlaySubtitle: true,
    });
  });

  it("returns null on the web and on an older shell", () => {
    vi.stubGlobal("window", { open: vi.fn() });
    expect(getPlayerDiagnostics()).toBeNull();

    vi.stubGlobal("window", { AndroidReminders: {}, open: vi.fn() });
    expect(getPlayerDiagnostics()).toBeNull();
  });

  it("returns null on malformed bridge output", () => {
    vi.stubGlobal("window", {
      AndroidReminders: { playerDiagnostics: () => "not json" },
      open: vi.fn(),
    });
    expect(getPlayerDiagnostics()).toBeNull();
  });
});

describe("directPlayLabel", () => {
  it("names MX Player only when it is detected", () => {
    expect(
      directPlayLabel({
        mxPackages: ["com.mxtech.videoplayer.pro"],
        mxInChooser: false,
        videoPlayerCount: 2,
        lastPlayPath: "",
        lastPlayError: "",
        lastPlaySubtitle: false,
      }),
    ).toBe("پخش با MX Player");
    expect(
      directPlayLabel({
        mxPackages: [],
        mxInChooser: false,
        videoPlayerCount: 2,
        lastPlayPath: "",
        lastPlayError: "",
        lastPlaySubtitle: false,
      }),
    ).toBe("پخش با پخش‌کننده گوشی");
    expect(directPlayLabel(null)).toBe("پخش با پخش‌کننده گوشی");
  });
});
