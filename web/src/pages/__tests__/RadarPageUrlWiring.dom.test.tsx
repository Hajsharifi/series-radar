import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { RadarPage } from "../RadarPage";
import {
  RADAR_URL_DEFAULTS,
  readLocalRadarState,
  writeLocalRadarState,
} from "../../lib/radar-url";
import { shareView } from "../../lib/share";

vi.mock("../../hooks/useFavorites", () => ({
  useFavorites: () => ({ toggle: vi.fn(), items: [] }),
}));
vi.mock("../../hooks/ScheduleContext", () => ({
  useScheduleContext: () => ({ shows: [], refresh: vi.fn() }),
}));
vi.mock("../../hooks/useSchedule", () => ({
  filterShows: () => [],
  groupShows: () => ({ thisWeek: [], thisMonth: [], later: [] }),
  useDebounced: (value: string) => value,
  useFavoriteKeys: () => new Set<string>(),
  useNowTicker: () => Date.now(),
}));
vi.mock("../../hooks/useFavoriteEpisodes", () => ({
  useFavoriteEpisodes: () => ({ items: [] }),
}));
vi.mock("../../hooks/useLiveTV", () => ({
  useLiveTVSections: () => ({ onTheAir: [], airingToday: [] }),
}));
vi.mock("../../hooks/useMovies", () => ({
  useMovieFavorites: () => ({
    items: [],
    isFavorite: () => false,
    toggle: vi.fn(),
  }),
}));
vi.mock("../../hooks/usePullToRefresh", () => ({
  usePullToRefresh: () => undefined,
}));
vi.mock("../../lib/showcase", () => ({
  fetchShowcase: () => Promise.resolve([]),
}));
vi.mock("../../lib/boxoffice", () => ({
  fetchBoxOffice: () =>
    Promise.resolve({ payload: { weekend: [], yearly: [] } }),
}));
vi.mock("../../lib/share", () => ({
  shareView: vi.fn(),
}));

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="location">{location.search}</output>;
}

function renderAt(search: string) {
  window.history.replaceState({}, "", "/");
  return render(
    <MemoryRouter initialEntries={[`/${search}`]}>
      <RadarPage />
      <LocationProbe />
    </MemoryRouter>,
  );
}

describe("RadarPage URL wiring", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    writeLocalRadarState(RADAR_URL_DEFAULTS);
    vi.mocked(shareView).mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("resets every radar param and clears the local mirror", () => {
    renderAt("?genre=Drama&country=KR&sort=rating&view=compact");

    fireEvent.click(screen.getByRole("button", { name: /بازنشانی فیلترها/ }));

    expect(screen.getByTestId("location").textContent).toBe("");
    expect(readLocalRadarState()).toEqual(RADAR_URL_DEFAULTS);

    // A cleared filter must not come back on the next paint.
    expect(screen.queryByRole("button", { name: /بازنشانی فیلترها/ })).toBeNull();
  });

  it("gives the in-panel clear only the six filters, keeping sort and view", () => {
    renderAt("?genre=Drama&sort=rating&view=compact");

    fireEvent.click(screen.getByRole("button", { name: "فیلترها" }));

    fireEvent.click(screen.getByRole("button", { name: "پاک کردن" }));

    const search = screen.getByTestId("location").textContent ?? "";
    expect(search).toContain("sort=rating");
    expect(search).toContain("view=compact");
    expect(search).not.toContain("genre=Drama");
  });

  it("shares the current view and copies when the native sheet is unavailable", async () => {
    vi.mocked(shareView).mockResolvedValue("copied");
    renderAt("?genre=Drama&sort=rating");

    fireEvent.click(screen.getByRole("button", { name: /اشتراک نما/ }));

    await screen.findByText("لینک کپی شد");
    expect(vi.mocked(shareView)).toHaveBeenCalledTimes(1);
    const [url, title] = vi.mocked(shareView).mock.calls[0];
    expect(title).toBe("رادار سریال‌ها");
    expect(url).toContain("#/?");
    expect(url).toContain("genre=Drama");
    expect(url).toContain("sort=rating");
  });

  it("does not overwrite the local mirror when opening a shared link", () => {
    writeLocalRadarState({
      ...RADAR_URL_DEFAULTS,
      country: "US",
      view: "list",
    });

    renderAt("?genre=Drama");

    expect(readLocalRadarState()).toEqual({
      ...RADAR_URL_DEFAULTS,
      country: "US",
      view: "list",
    });
  });
});
