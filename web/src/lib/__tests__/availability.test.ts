import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  peekAvailability,
  requestAvailability,
  resetAvailabilityForTests,
} from "../availability";

function okResponse(items: unknown[]) {
  return {
    ok: true,
    status: 200,
    json: async () => ({ items }),
  } as Response;
}

function item(type: string, tmdbId: number, dub: boolean, sub: boolean) {
  return {
    type,
    tmdbId,
    status: "ok",
    dub,
    sub,
    latestEpisode: null,
    checkedAt: "2026-12-27T00:00:00Z",
  };
}

beforeEach(() => {
  resetAvailabilityForTests();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("availability store", () => {
  it("batches many card asks into one deduped request", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const items = decodeURIComponent(url.split("items=")[1]).split(",");
      return okResponse(
        items.map((key) => {
          const [type, id] = key.split(":");
          return item(type, Number(id), true, false);
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    for (let id = 1; id <= 20; id += 1) requestAvailability("tv", id);
    requestAvailability("tv", 1); // duplicate ask from another card
    requestAvailability("movie", 693134);
    await vi.advanceTimersByTimeAsync(300);

    // 21 unique titles in chunks of 12; the duplicate ask adds nothing.
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const asked = fetchMock.mock.calls.flatMap((call) =>
      decodeURIComponent((call[0] as string).split("items=")[1]).split(","),
    );
    expect(asked).toHaveLength(21);
    expect(new Set(asked).size).toBe(21);
    expect(peekAvailability("tv", 1)).toMatchObject({ dub: true, sub: false });
    expect(peekAvailability("movie", 693134)).toMatchObject({ dub: true });
  });

  it("chunks large screens and serves repeats from cache", async () => {
    const fetchMock = vi.fn(async () => okResponse([]));
    vi.stubGlobal("fetch", fetchMock);

    for (let id = 1; id <= 85; id += 1) requestAvailability("movie", id);
    await vi.advanceTimersByTimeAsync(300);
    expect(fetchMock).toHaveBeenCalledTimes(8); // chunks of 12: 12*7 + 1

    // Unanswered ids are remembered as failures, not refetched per render.
    requestAvailability("movie", 1);
    await vi.advanceTimersByTimeAsync(300);
    expect(fetchMock).toHaveBeenCalledTimes(8);
    expect(peekAvailability("movie", 1)).toBeUndefined();
  });

  it("caches answers so a second screen does not refetch", async () => {
    const fetchMock = vi.fn(async () => okResponse([item("tv", 95396, true, true)]));
    vi.stubGlobal("fetch", fetchMock);

    requestAvailability("tv", 95396);
    await vi.advanceTimersByTimeAsync(300);
    requestAvailability("tv", 95396);
    await vi.advanceTimersByTimeAsync(300);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(peekAvailability("tv", 95396)).toMatchObject({ dub: true, sub: true });
  });

  it("degrades silently when the API is down or an item errors", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(
        okResponse([{ ...item("tv", 2, false, false), status: "error" }]),
      );
    vi.stubGlobal("fetch", fetchMock);

    requestAvailability("tv", 1);
    await vi.advanceTimersByTimeAsync(300);
    expect(peekAvailability("tv", 1)).toBeUndefined();

    requestAvailability("tv", 2);
    await vi.advanceTimersByTimeAsync(300);
    expect(peekAvailability("tv", 2)).toBeUndefined();
  });

  it("ignores invalid ids", async () => {
    const fetchMock = vi.fn(async () => okResponse([]));
    vi.stubGlobal("fetch", fetchMock);
    requestAvailability("tv", 0);
    requestAvailability("movie", -5);
    await vi.advanceTimersByTimeAsync(300);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
