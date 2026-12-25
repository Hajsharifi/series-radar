import { afterEach, describe, expect, it, vi } from "vitest";
import { playDirectVideo } from "../native";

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
