import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { relativeSyncLabel } from "../lib/date";
import {
  fetchSourcesHealth,
  sourceStatusLabelFa,
  type SourceHealthStatus,
} from "../lib/sources-health";

const STATUS_STYLE: Record<SourceHealthStatus, string> = {
  ok: "bg-emerald-400/12 text-emerald-300",
  degraded: "bg-amber-400/12 text-amber-300",
  down: "bg-red-400/12 text-red-300",
  unconfigured: "bg-white/8 text-ink-300",
  unknown: "bg-white/8 text-ink-300",
};

const STATUS_DOT: Record<SourceHealthStatus, string> = {
  ok: "bg-emerald-400",
  degraded: "bg-amber-400",
  down: "bg-red-400",
  unconfigured: "bg-ink-400",
  unknown: "bg-ink-400",
};

/**
 * «سلامت منابع»: Film2Media, دنیای سریال, CCloud and the subtitle
 * providers — status, current domain and last check, from the server's
 * cached probes. Domain rotation or an outage is also alerted on
 * Telegram server-side; this card is the on-phone view of the same data.
 */
export function SourcesHealthCard() {
  const [refreshing, setRefreshing] = useState(false);
  const query = useQuery({
    queryKey: ["sources-health"],
    queryFn: () => fetchSourcesHealth(false),
    staleTime: 10 * 60 * 1000,
    retry: 0,
  });
  const health = query.data;

  async function refresh() {
    setRefreshing(true);
    try {
      const fresh = await fetchSourcesHealth(true);
      if (fresh) query.refetch();
    } finally {
      setRefreshing(false);
    }
  }

  return (
    <section className="rounded-card border border-edge/10 bg-panel/70 p-4">
      <div className="mb-1 flex items-center justify-between gap-2">
        <h2 className="text-sm font-bold text-white">سلامت منابع پخش</h2>
        <button
          type="button"
          onClick={refresh}
          disabled={refreshing || query.isFetching}
          aria-label="بررسی دوباره سلامت منابع"
          className="rounded-lg p-1.5 text-muted hover:bg-white/6 hover:text-white disabled:opacity-40"
        >
          <RefreshCw
            className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`}
            strokeWidth={1.8}
          />
        </button>
      </div>
      <p className="mb-2 text-caption leading-relaxed text-muted">
        وضعیت و دامنهٔ فعلی منابع دانلود و زیرنویس؛ با چرخش دامنه یا قطع منبع،
        هشدار تلگرام هم فرستاده می‌شود.
      </p>
      {query.isLoading && (
        <p role="status" className="text-caption text-muted">
          در حال بررسی منابع…
        </p>
      )}
      {!query.isLoading && !health && (
        <p className="text-caption text-amber-200">
          بررسی سلامت منابع ممکن نشد؛ اتصال را بررسی کنید.
        </p>
      )}
      {health && (
        <ul className="divide-y divide-white/6">
          {health.items.map((item) => (
            <li key={item.id} className="flex items-center gap-2.5 py-2.5">
              <span
                aria-hidden
                className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[item.status]}`}
              />
              <div className="min-w-0 flex-1">
                <p className="text-body font-medium text-copy">{item.label}</p>
                <p className="truncate text-micro text-muted" dir="ltr">
                  {item.domain || "—"}
                </p>
              </div>
              <div className="shrink-0 text-left">
                <span
                  className={`rounded-full px-2 py-0.5 text-micro font-medium ${STATUS_STYLE[item.status]}`}
                >
                  {sourceStatusLabelFa(item.status)}
                </span>
                <p className="mt-1 text-micro text-muted">
                  {item.checkedAt
                    ? relativeSyncLabel(item.checkedAt)
                    : "هنوز بررسی نشده"}
                </p>
              </div>
            </li>
          ))}
        </ul>
      )}
      {health?.checkedAt && (
        <p className="mt-2 text-micro text-muted">
          آخرین بررسی کلی: {relativeSyncLabel(health.checkedAt)}
        </p>
      )}
    </section>
  );
}
