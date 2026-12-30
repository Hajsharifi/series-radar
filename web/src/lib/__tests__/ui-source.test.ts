import { afterEach, describe, expect, it, vi } from "vitest";
import { getUiSourceInfo, hashStatusLabel, uiSourceLabel } from "../native";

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
      hashStatus: "unknown",
      uiVersion: "",
      indexSha256: "",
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
    expect(getUiSourceInfo()).toEqual({
      source: "bundled", appVersion: "", appVersionCode: 0, fetchedAt: 0,
      hashStatus: "unknown", uiVersion: "", indexSha256: "",
    });
  });
});

describe("uiSourceLabel", () => {
  it("labels each source honestly", () => {
    expect(uiSourceLabel({ source: "remote", appVersion: "1.26.0", appVersionCode: 90, fetchedAt: 1, hashStatus: "unknown", uiVersion: "", indexSha256: "" }, true)).toBe(
      "آنلاین — آخرین نسخهٔ وب",
    );
    expect(uiSourceLabel({ source: "cached", appVersion: "", appVersionCode: 0, fetchedAt: 0, hashStatus: "unknown", uiVersion: "", indexSha256: "" }, true)).toBe(
      "آخرین نسخهٔ آنلاین (حافظهٔ گوشی)",
    );
    expect(uiSourceLabel({ source: "bundled", appVersion: "", appVersionCode: 0, fetchedAt: 0, hashStatus: "unknown", uiVersion: "", indexSha256: "" }, true)).toBe(
      "داخل اپ — آفلاین",
    );
  });

  it("never claims online when the shell did not answer", () => {
    expect(uiSourceLabel(null, true)).toBe("نامشخص");
    expect(uiSourceLabel(null, false)).toBe("وب");
  });
});
describe("hash pin status (v1.30)", () => {
  it("parses the verified hash report from the shell", () => {
    vi.stubGlobal("window", {
      AndroidReminders: {
        uiSourceInfo: () =>
          JSON.stringify({
            source: "remote",
            appVersion: "1.30.0",
            appVersionCode: 94,
            fetchedAt: 1730000000000,
            hashStatus: "verified",
            uiVersion: "1.30.0",
            indexSha256: "a".repeat(64),
          }),
      },
      open: vi.fn(),
    });
    const info = getUiSourceInfo();
    expect(info?.hashStatus).toBe("verified");
    expect(info?.uiVersion).toBe("1.30.0");
    expect(hashStatusLabel(info)).toContain("تأییدشده");
  });

  it("labels rejected and legacy honestly", () => {
    const base = {
      source: "cached" as const, appVersion: "1.30.0", appVersionCode: 94,
      fetchedAt: 0, uiVersion: "", indexSha256: "",
    };
    expect(hashStatusLabel({ ...base, hashStatus: "rejected" })).toContain("رد شد");
    expect(hashStatusLabel({ ...base, hashStatus: "legacy" })).toContain("بدون hash");
    expect(hashStatusLabel(null)).toContain("نسخهٔ بعدی");
  });
});
