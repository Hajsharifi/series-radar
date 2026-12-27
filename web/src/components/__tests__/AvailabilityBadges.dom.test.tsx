import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { AvailabilityBadgeRow, AvailabilityBadges } from "../AvailabilityBadges";
import { resetAvailabilityForTests } from "../../lib/availability";

function stubAvailability(dub: boolean, sub: boolean) {
  const fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      items: [
        {
          type: "tv",
          tmdbId: 95396,
          status: "ok",
          dub,
          sub,
          latestEpisode: null,
          checkedAt: "2026-12-27T00:00:00Z",
        },
      ],
    }),
  }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  resetAvailabilityForTests();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AvailabilityBadges", () => {
  it("shows both badges when dub and soft-sub exist", async () => {
    stubAvailability(true, true);
    render(<AvailabilityBadges type="tv" id={95396} />);
    expect(await screen.findByText("دوبله")).toBeTruthy();
    expect(await screen.findByText("زیرنویس‌چسبیده")).toBeTruthy();
  });

  it("shows only the dub badge when there is no soft-sub", async () => {
    stubAvailability(true, false);
    render(<AvailabilityBadges type="tv" id={95396} />);
    expect(await screen.findByText("دوبله")).toBeTruthy();
    expect(screen.queryByText("زیرنویس‌چسبیده")).toBeNull();
  });

  it("renders nothing (but keeps the reserved row) when neither exists", async () => {
    stubAvailability(false, false);
    const { container } = render(<AvailabilityBadgeRow type="tv" id={95396} />);
    await vi.waitFor(() => expect(container.querySelector(".min-h-5")).toBeTruthy());
    expect(screen.queryByText("دوبله")).toBeNull();
    expect(screen.queryByText("زیرنویس‌چسبیده")).toBeNull();
  });

  it("does not fetch for non-TMDB rows", async () => {
    const fetchMock = stubAvailability(true, true);
    render(<AvailabilityBadges type="tv" id={95396} enabled={false} />);
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByText("دوبله")).toBeNull();
  });
});
