import { afterEach, describe, expect, it, vi } from "vitest";
import { getUiSourceInfo, uiSourceLabel } from "../native";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getUiSourceInfo", () => {
  it("parses the remote source report from the Android shell", () => {
    vi.stubGlobal("window", {
      AndroidReminders: {
        uiSourceInfo: () =>
          JSON.stringify({
            source: "remote",
            appVersion: "1.26.0",
            fetchedAt: 1730000000000,
          }),
      },
      open: vi.fn(),
    });

    expect(getUiSourceInfo()).toEqual({
      source: "remote",
      appVersion: "1.26.0",
      appVersionCode: 0,
      fetchedAt: 1730000000000,
    });
  });

  it("returns null on the web and on an older shell without the method", () => {
    vi.stubGlobal("window", { open: vi.fn() });
    expect(getUiSourceInfo()).toBeNull();

    vi.stubGlobal("window", { AndroidReminders: {}, open: vi.fn() });
    expect(getUiSourceInfo()).toBeNull();
  });

  it("returns null on invalid JSON", () => {
    vi.stubGlobal("window", {
      AndroidReminders: { uiSourceInfo: () => "not json" },
      open: vi.fn(),
    });
    expect(getUiSourceInfo()).toBeNull();
  });

  it("returns null when the bridge throws", () => {
    vi.stubGlobal("window", {
      AndroidReminders: {
        uiSourceInfo: () => {
          throw new Error("boom");
        },
      },
      open: vi.fn(),
    });
    expect(getUiSourceInfo()).toBeNull();
  });

  it("returns null on an unknown source value", () => {
    vi.stubGlobal("window", {
      AndroidReminders: {
        uiSourceInfo: () =>
          JSON.stringify({ source: "sideloaded", appVersion: "1.0.0", fetchedAt: 1 }),
      },
      open: vi.fn(),
    });
    expect(getUiSourceInfo()).toBeNull();
  });

  it("defaults a bad appVersion and fetchedAt instead of failing", () => {
    vi.stubGlobal("window", {
      AndroidReminders: {
        uiSourceInfo: () =>
          JSON.stringify({ source: "bundled", appVersion: 42, fetchedAt: "yesterday" }),
      },
      open: vi.fn(),
    });
    expect(getUiSourceInfo()).toEqual({ source: "bundled", appVersion: "", appVersionCode: 0, fetchedAt: 0 });
  });
});

describe("uiSourceLabel", () => {
  it("labels each source honestly", () => {
    expect(uiSourceLabel({ source: "remote", appVersion: "1.26.0", appVersionCode: 90, fetchedAt: 1 }, true)).toBe(
      "آنلاین — آخرین نسخهٔ وب",
    );
    expect(uiSourceLabel({ source: "cached", appVersion: "", appVersionCode: 0, fetchedAt: 0 }, true)).toBe(
      "آخرین نسخهٔ آنلاین (حافظهٔ گوشی)",
    );
    expect(uiSourceLabel({ source: "bundled", appVersion: "", appVersionCode: 0, fetchedAt: 0 }, true)).toBe(
      "داخل اپ — آفلاین",
    );
  });

  it("never claims online when the shell did not answer", () => {
    expect(uiSourceLabel(null, true)).toBe("نامشخص");
    expect(uiSourceLabel(null, false)).toBe("وب");
  });
});