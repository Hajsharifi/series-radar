import { afterEach, describe, expect, it, vi } from "vitest";
import { shareView } from "../share";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("shareView", () => {
  it("uses the native share sheet when available", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share });

    await expect(shareView("https://example.test/#/?genre=Drama", "رادار")).resolves.toBe("shared");
    expect(share).toHaveBeenCalledWith({
      title: "رادار",
      url: "https://example.test/#/?genre=Drama",
    });
  });

  it("falls back to the clipboard when the share sheet is missing", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await expect(shareView("https://example.test/#/", "رادار")).resolves.toBe("copied");
    expect(writeText).toHaveBeenCalledWith("https://example.test/#/");
  });

  it("falls back to the clipboard when sharing fails for a non-cancel reason", async () => {
    const share = vi.fn().mockRejectedValue(new Error("boom"));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share, clipboard: { writeText } });

    await expect(shareView("https://example.test/#/", "رادار")).resolves.toBe("copied");
    expect(writeText).toHaveBeenCalledWith("https://example.test/#/");
  });

  it("does not copy when the user cancels the share sheet", async () => {
    const share = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error("cancel"), { name: "AbortError" }));
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { share, clipboard: { writeText } });

    await expect(shareView("https://example.test/#/", "رادار")).resolves.toBe("cancelled");
    expect(writeText).not.toHaveBeenCalled();
  });

  it("reports failure when neither share nor clipboard is available", async () => {
    vi.stubGlobal("navigator", {});

    await expect(shareView("https://example.test/#/", "رادار")).resolves.toBe("failed");
  });
});
