import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { SimilarRow } from "../SimilarRow";
import { resetAvailabilityForTests } from "../../lib/availability";

beforeEach(() => {
  resetAvailabilityForTests();
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        items: [
          {
            type: "movie",
            tmdbId: 11,
            status: "ok",
            dub: true,
            sub: false,
            latestEpisode: null,
            checkedAt: "2026-12-27T00:00:00Z",
          },
        ],
      }),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SimilarRow", () => {
  it("renders «شبیه این» cards with badges linking to detail", async () => {
    render(
      <MemoryRouter>
        <SimilarRow
          type="movie"
          items={[
            { id: 11, title: "فیلم مشابه", originalTitle: "Similar", rating: 8.2, releaseDate: "2021-01-01" },
          ]}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("شبیه این")).toBeTruthy();
    expect(screen.getByText("فیلم مشابه")).toBeTruthy();
    expect(await screen.findByText("دوبله")).toBeTruthy();
    expect(screen.getByRole("link").getAttribute("href")).toBe("/movie/11");
  });

  it("hides itself when empty", () => {
    const { container } = render(
      <MemoryRouter>
        <SimilarRow type="tv" items={[]} />
      </MemoryRouter>,
    );
    expect(container.textContent).toBe("");
  });
});
