import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SourcesHealthCard } from "../SourcesHealthCard";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SourcesHealthCard", () => {
  it("renders Persian status, domain and last check per source", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          checkedAt: new Date().toISOString(),
          items: [
            {
              id: "film2media",
              label: "Film2Media",
              status: "ok",
              domain: "www.myf2ms.top",
              checkedAt: new Date().toISOString(),
              detail: "",
            },
            {
              id: "donyaye",
              label: "دنیای سریال",
              status: "degraded",
              domain: "donyayeserial-new1.top",
              checkedAt: null,
              detail: "",
            },
            {
              id: "ccloud",
              label: "CCloud",
              status: "down",
              domain: "server-hi-speed-iran.info",
              checkedAt: new Date().toISOString(),
              detail: "",
            },
          ],
        }),
      })),
    );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <SourcesHealthCard />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("سلامت منابع پخش")).toBeTruthy();
    expect(await screen.findByText("دنیای سریال")).toBeTruthy();
    expect(screen.getByText("www.myf2ms.top")).toBeTruthy();
    expect(screen.getByText("سالم")).toBeTruthy();
    expect(screen.getByText("ناپایدار")).toBeTruthy();
    expect(screen.getByText("قطع")).toBeTruthy();
    expect(screen.getByText("هنوز بررسی نشده")).toBeTruthy();
  });
});
