import { apiUrl } from "./api";

/** «سلامت منابع» — cached server probes of the playback sources. */

export type SourceHealthStatus =
  | "ok"
  | "degraded"
  | "down"
  | "unconfigured"
  | "unknown";

export interface SourceHealthItem {
  id: string;
  label: string;
  status: SourceHealthStatus;
  domain: string;
  checkedAt: string | null;
  detail: string;
}

export interface SourcesHealth {
  checkedAt: string | null;
  items: SourceHealthItem[];
}

const STATUSES: SourceHealthStatus[] = [
  "ok", "degraded", "down", "unconfigured", "unknown",
];

export function parseSourcesHealth(value: unknown): SourcesHealth | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items)) return null;
  const items: SourceHealthItem[] = [];
  for (const raw of record.items) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id : "";
    const label = typeof item.label === "string" ? item.label : id;
    if (!id || !label) continue;
    items.push({
      id,
      label,
      status: STATUSES.includes(item.status as SourceHealthStatus)
        ? (item.status as SourceHealthStatus)
        : "unknown",
      domain: typeof item.domain === "string" ? item.domain : "",
      checkedAt: typeof item.checkedAt === "string" ? item.checkedAt : null,
      detail: typeof item.detail === "string" ? item.detail : "",
    });
  }
  if (items.length === 0) return null;
  return {
    checkedAt: typeof record.checkedAt === "string" ? record.checkedAt : null,
    items,
  };
}

export async function fetchSourcesHealth(
  refresh = false,
): Promise<SourcesHealth | null> {
  const response = await fetch(
    apiUrl(`/api/sources/health${refresh ? "?refresh=1" : ""}`),
    { cache: "no-store" },
  );
  if (!response.ok) return null;
  return parseSourcesHealth(await response.json());
}

export function sourceStatusLabelFa(status: SourceHealthStatus): string {
  switch (status) {
    case "ok":
      return "سالم";
    case "degraded":
      return "ناپایدار";
    case "down":
      return "قطع";
    case "unconfigured":
      return "پیکربندی نشده";
    default:
      return "نامشخص";
  }
}
