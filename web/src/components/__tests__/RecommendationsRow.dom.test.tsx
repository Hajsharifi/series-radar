import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RecommendationsRow } from "../RecommendationsRow";
import { resetAvailabilityForTests } from "../../lib/availability";

const PROFILE = {
  seedCount: 2,
  coldStart: false,
  topGenres: [
    { key: "drama", labelFa: "درام", weight: 4, share: 0.6, count: 2 },
    { key: "crime", labelFa: "جنایی", weight: 2, share: 0.4, count: 1 },
  ],
  typeShare: { movie: 0, tv: 1 },
  preferredType: "tv",
  medianYear: 2012,
  eraDecade: 2010,
  ratingFloor: 8.4,
  avgRating: 8.7,
  seeds: [],
};

function item(id: number, title: string) {
  return {
    mediaType: "tv",
    id,
    title,
    originalTitle: title,
    posterPath: `/p${id}.jpg`,
    firstAirDate: "2015-01-01",
    rating: 8.5,
    votes: 1000,
    genreIds: [18, 80],
    matchedGenresFa: ["درام", "جنایی"],
    reasonFa: "چون درام و جنایی دوست داری",
    reasonsFa: ["چون درام و جنایی دوست داری"],
  };
}

function mockFetch(coldStart = false) {
  const fetchMock = vi.fn(async (url: string) => {
    if (String(url).includes("/api/availability")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          items: [1, 2].map((id) => ({
            type: "tv",
            tmdbId: id,
            status: "ok",
            dub: id === 1,
            sub: false,
            latestEpisode: null,
            checkedAt: "2026-12-27T00:00:00Z",
          })),
        }),
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        items: [item(1, "سریال یک"), item(2, "سریال دو")],
        profile: { ...PROFILE, coldStart },
        coldStart,
        partial: false,
        aiUsed: false,
        page: 1,
      }),
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderRow() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <RecommendationsRow />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  resetAvailabilityForTests();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RecommendationsRow", () => {
  it("shows personalized cards with Persian reasons and badges; dismiss persists", async () => {
    localStorage.setItem(
      "sr:favorites:v2",
      JSON.stringify([
        { showId: 1396, source: "tmdb", reminderEnabled: true, reminderLeadHours: 24, addedAt: "2026-01-01T00:00:00Z" },
        { showId: 66732, source: "tmdb", reminderEnabled: true, reminderLeadHours: 24, addedAt: "2026-01-02T00:00:00Z" },
      ]),
    );
    mockFetch();
    renderRow();
    expect(await screen.findByText("پیشنهاد برای تو")).toBeTruthy();
    expect(await screen.findByText("سریال یک")).toBeTruthy();
    expect(screen.getAllByText("چون درام و جنایی دوست داری").length).toBe(2);
    expect(await screen.findByText("دوبله")).toBeTruthy();

    fireEvent.click(screen.getAllByText("علاقه ندارم")[0]);
    expect(await screen.findByText("سریال دو")).toBeTruthy();
    await vi.waitFor(() => {
      expect(screen.queryByText("سریال یک")).toBeNull();
    });
    expect(localStorage.getItem("sr:taste-profile:v1")).toContain("tv:1");
  });

  it("cold start is honest popular titles with a starring hint", async () => {
    mockFetch(true);
    renderRow();
    expect(
      await screen.findByText(/چند عنوان را ستاره کن تا پیشنهادها شخصی شوند/),
    ).toBeTruthy();
  });

  it("opt-out hides the row and sends no seeds", async () => {
    localStorage.setItem(
      "sr:settings:v1",
      JSON.stringify({ personalizationEnabled: false }),
    );
    const fetchMock = mockFetch();
    const { container } = renderRow();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(container.textContent).toBe("");
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).includes("/api/recommendations"),
      ),
    ).toBe(false);
  });
});
