import { describe, expect, it } from "vitest";
import {
  pickBestSubtitle,
  subtitleForDirectRow,
  type SubtitleOption,
} from "../subtitles";

function option(partial: Partial<SubtitleOption>): SubtitleOption {
  return {
    id: "os:1",
    provider: "opensubtitles",
    release: "",
    filename: "fa.srt",
    language: "fa",
    format: "srt",
    downloads: 0,
    rating: 0,
    hearingImpaired: false,
    score: 0,
    url: "/api/subtitles/file.srt?type=movie&tmdb_id=1&sub=os%3A1",
    ...partial,
  };
}

describe("pickBestSubtitle", () => {
  it("returns null when there is nothing to pick", () => {
    expect(pickBestSubtitle([])).toBeNull();
  });

  it("keeps the server ranking without a release hint", () => {
    const items = [option({ id: "os:1", score: 90 }), option({ id: "os:2", score: 10 })];
    expect(pickBestSubtitle(items)?.id).toBe("os:1");
  });

  it("prefers the subtitle matching the file being played", () => {
    const items = [
      option({ id: "os:1", score: 90, release: "Movie.2024.WEB-DL" }),
      option({ id: "os:2", score: 80, release: "Movie.2024.1080p.BluRay.x264-GRP" }),
    ];
    expect(
      pickBestSubtitle(items, "Movie.2024.1080p.BluRay.x264-GRP.mkv")?.id,
    ).toBe("os:2");
  });
});

describe("subtitleForDirectRow", () => {
  const chosen = option({});

  it("attaches for plain and dubbed rows when enabled", () => {
    expect(subtitleForDirectRow("", true, chosen)?.name).toBe("فارسی");
    expect(subtitleForDirectRow("dub", true, chosen)?.url).toContain(
      "/api/subtitles/file.srt",
    );
  });

  it("never attaches when off, unchosen, or already soft-subtitled", () => {
    expect(subtitleForDirectRow("", false, chosen)).toBeNull();
    expect(subtitleForDirectRow("", true, null)).toBeNull();
    expect(subtitleForDirectRow("softsub", true, chosen)).toBeNull();
  });
});
