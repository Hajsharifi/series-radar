import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RADAR_URL_DEFAULTS,
  clearRadarParams,
  hasRadarParams,
  isRadarDefault,
  parseRadarParams,
  readLocalRadarState,
  serializeRadarParams,
  writeLocalRadarState,
  type RadarUrlState,
} from "../radar-url";

/** A deliberately non-default local mirror, used to prove the URL wins. */
const LOCAL: RadarUrlState = {
  category: "new",
  onlyPopular: true,
  hideUnscripted: false,
  language: "en",
  country: "US",
  genre: "Comedy",
  sort: "popularity",
  view: "list",
};

describe("radar URL state", () => {
  it("cold-loads the shared view from the query", () => {
    const state = parseRadarParams(new URLSearchParams("genre=Drama&country=KR&sort=rating"), LOCAL);
    expect(state).toEqual({
      ...RADAR_URL_DEFAULTS,
      genre: "Drama",
      country: "KR",
      sort: "rating",
    });
  });

  it("uses the local mirror only when the URL carries no radar state", () => {
    expect(parseRadarParams(new URLSearchParams(""), LOCAL)).toEqual(LOCAL);
    expect(parseRadarParams(new URLSearchParams("utm_source=x"), LOCAL)).toEqual(LOCAL);
  });

  it("does not let the local mirror leak into a shared link", () => {
    // A link with one radar param must render the same view for everyone,
    // regardless of what the recipient last chose locally.
    const state = parseRadarParams(new URLSearchParams("view=list"), LOCAL);
    expect(state.genre).toBeNull();
    expect(state.country).toBe("all");
    expect(state.language).toBe("all");
    expect(state.onlyPopular).toBe(false);
    expect(state.view).toBe("list");
  });

  it("serializes only non-default values", () => {
    const params = serializeRadarParams({
      ...RADAR_URL_DEFAULTS,
      genre: "Drama",
      country: "KR",
      sort: "rating",
    });
    expect(params.toString()).toBe("country=KR&genre=Drama&sort=rating");
  });

  it("serializes the defaults to an empty query", () => {
    expect(serializeRadarParams(RADAR_URL_DEFAULTS).toString()).toBe("");
    expect(isRadarDefault(RADAR_URL_DEFAULTS)).toBe(true);
    expect(isRadarDefault(LOCAL)).toBe(false);
  });

  it("round-trips every field", () => {
    const params = serializeRadarParams(LOCAL);
    expect(parseRadarParams(params, RADAR_URL_DEFAULTS)).toEqual(LOCAL);
  });

  it("ignores invalid sort and view values", () => {
    const state = parseRadarParams(new URLSearchParams("sort=nope&view=wide"), RADAR_URL_DEFAULTS);
    expect(state.sort).toBe("date");
    expect(state.view).toBe("grid");
  });

  it("clears every radar param and leaves unrelated ones", () => {
    const params = new URLSearchParams(
      "genre=Drama&country=KR&sort=rating&view=list&category=new&popular=1&unscripted=0&language=en&utm_source=x",
    );
    const cleared = clearRadarParams(params);
    expect(cleared.toString()).toBe("utm_source=x");
    expect(hasRadarParams(cleared)).toBe(false);
    // The original is untouched so callers can keep using it.
    expect(hasRadarParams(params)).toBe(true);
  });

  it("detects radar params", () => {
    expect(hasRadarParams(new URLSearchParams("view=list"))).toBe(true);
    expect(hasRadarParams(new URLSearchParams("utm_source=x"))).toBe(false);
  });

  it("writes the local mirror to defaults so a reset cannot resurrect", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, String(value)),
      removeItem: (key: string) => data.delete(key),
    });

    writeLocalRadarState(LOCAL);
    expect(readLocalRadarState()).toEqual(LOCAL);

    writeLocalRadarState(RADAR_URL_DEFAULTS);
    expect(readLocalRadarState()).toEqual(RADAR_URL_DEFAULTS);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
