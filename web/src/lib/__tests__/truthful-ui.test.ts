import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import {
  REMINDER_QUIET_END_HOUR,
  REMINDER_QUIET_START_HOUR,
  reminderWindowNote,
  tehranClock,
  toPersianDigits,
} from "../date";
import { SCHEDULE_FULL_REFRESH_HOURS } from "../tvmaze";
import {
  getMovieFavorites,
  isMovieFavorite,
  subscribeMovieFavorites,
  toggleMovieFavorite,
} from "../movie-favorites";
import { UNKNOWN_CLOCK, entryBadge, entryClock, entrySource, providesBroadcastTime } from "../calendar-entry";

const SRC = fileURLToPath(new URL("../../", import.meta.url));

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules") continue;
    const full = `${dir}/${entry}`;
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

const FILES = sourceFiles(SRC);
const read = (relativePath: string) => readFileSync(`${SRC}${relativePath}`, "utf8");

class MemoryStorage {
  data = new Map<string, string>();
  get length() {
    return this.data.size;
  }
  key(index: number) {
    return [...this.data.keys()][index] ?? null;
  }
  getItem(key: string) {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string) {
    this.data.set(key, String(value));
  }
  removeItem(key: string) {
    this.data.delete(key);
  }
}

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", { value: new MemoryStorage(), configurable: true });
  Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true });
});

describe("favourite toggling is observable", () => {
  it("adds, reports and removes a movie star through the store the pages read", () => {
    // «فیلمهای پیشنهادی» now toggles this store; «ستارهٔ من» reads the same one.
    expect(isMovieFavorite(603)).toBe(false);

    let changes = 0;
    const unsubscribe = subscribeMovieFavorites(() => {
      changes += 1;
    });

    toggleMovieFavorite(603, true);
    expect(isMovieFavorite(603)).toBe(true);
    expect(getMovieFavorites().map((item) => item.movieId)).toEqual([603]);
    expect(changes).toBe(1);

    toggleMovieFavorite(603, false);
    expect(isMovieFavorite(603)).toBe(false);
    expect(getMovieFavorites()).toEqual([]);
    expect(changes).toBe(2);
    unsubscribe();
  });
});

describe("no inert controls", () => {
  it("has no favourite toggle left wired to an empty handler", () => {
    // Acceptance criterion from the brief, verified over every source file.
    const inert = FILES.filter((file) => /onToggleFavorite=\{\(\) => \{\}\}/.test(readFileSync(file, "utf8")));
    expect(inert).toEqual([]);
  });

  it("has no ternary whose two branches are identical", () => {
    // The CalendarPage and DownloadsWatchlist bugs were exactly this shape.
    const pattern = /\?\s*("(?:[^"\\]|\\.)*")\s*:\s*\1/g;
    const broken = FILES.filter((file) => pattern.test(readFileSync(file, "utf8")));
    expect(broken).toEqual([]);
  });
});

describe("calendar provenance", () => {
  const tvmaze = { source: "tvmaze" as const, airstamp: "2027-03-21T17:00:00Z", airtime: "20:30" };
  const tmdb = { source: "tmdb" as const, airstamp: "2027-03-21T12:00:00Z", airtime: null };

  it("shows the radar badge and the real clock for a TVMaze entry", () => {
    expect(entrySource(tvmaze)).toBe("tvmaze");
    expect(providesBroadcastTime(tvmaze)).toBe(true);
    expect(entryClock(tvmaze)).toBe(tehranClock(tvmaze.airstamp));
    expect(entryBadge({ kind: "series", source: "tvmaze" }).text).toBe("رادار");
  });

  it("shows the on-the-air badge and no fabricated clock for a TMDB entry", () => {
    expect(entrySource(tmdb)).toBe("tmdb");
    expect(providesBroadcastTime(tmdb)).toBe(false);
    expect(entryClock(tmdb)).toBe(UNKNOWN_CLOCK);
    expect(entryBadge({ kind: "series", source: "tmdb" }).text).toBe("روی آنتن");
  });
});

describe("navigation", () => {
  it("offers گیشه in exactly one place", () => {
    const layout = read("components/Layout.tsx");
    const navTargets = [...layout.matchAll(/to: "(\/[^"]+)"/g)].map((match) => match[1]);
    const menuTargets = layout
      .split("<Link")
      .filter((chunk) => chunk.includes('role="menuitem"'))
      .map((chunk) => /to="(\/[^"]+)"/.exec(chunk)?.[1])
      .filter((value): value is string => Boolean(value));
    expect(menuTargets).toEqual(["/downloads", "/settings"]);
    expect(navTargets).toContain("/boxoffice");
    for (const target of menuTargets) {
      expect(navTargets).not.toContain(target);
    }
  });
});

describe("copy derived from the code it describes", () => {
  it("renders the reminder window from the constants the alarms use", () => {
    expect(REMINDER_QUIET_START_HOUR).toBe(8);
    expect(REMINDER_QUIET_END_HOUR).toBe(22);
    expect(reminderWindowNote()).toBe("۰۸:۰۰ تا ۲۲:۰۰");
    const settings = read("pages/SettingsPage.tsx");
    expect(settings).toContain("reminderWindowNote()");
    expect(settings).not.toMatch(/۰۸:۰۰ تا ۲۲:۰۰/);
  });

  it("quotes the real refresh cadence instead of a hardcoded one", () => {
    // refreshNearby() only re-buckets the cached schedule locally; the network
    // fetch happens on the six-hour full refresh (FULL_TTL_MS in lib/tvmaze).
    const settings = read("pages/SettingsPage.tsx");
    // Only the schedule freshness paragraph; other sections quote their own
    // (different) background-check cadences.
    const freshness = /برنامهٔ روی همین گوشی[\s\S]*?هستند\./.exec(settings)?.[0] ?? "";
    expect(freshness).toContain("SCHEDULE_FULL_REFRESH_HOURS");
    expect(freshness).not.toMatch(/هر ۶ ساعت/);
    expect(settings).not.toContain("هر دقیقه بررسی می‌شود");
  });

  it("spells the cadence out the way the settings module stores it", () => {
    expect(SCHEDULE_FULL_REFRESH_HOURS).toBe(6);
    expect(toPersianDigits(SCHEDULE_FULL_REFRESH_HOURS)).toBe("۶");
  });
});