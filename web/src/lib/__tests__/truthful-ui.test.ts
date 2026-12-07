import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { REMINDER_QUIET_END_HOUR, REMINDER_QUIET_START_HOUR, reminderWindowNote } from "../date";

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

describe("truthful UI", () => {
  it("has no inert favourite toggle left in web/src", () => {
    const inert = FILES.filter((file) => /onToggleFavorite=\{\(\) => \{\}\}/.test(readFileSync(file, "utf8")));
    expect(inert).toEqual([]);
  });

  it("has no ternary whose two branches are identical", () => {
    const pattern = /\?\s*("(?:[^"\\]|\\.)*")\s*:\s*\1/g;
    const broken = FILES.filter((file) => pattern.test(readFileSync(file, "utf8")));
    expect(broken).toEqual([]);
  });

  it("derives the calendar entry source from the show, not a constant", () => {
    const calendar = read("pages/CalendarPage.tsx");
    expect(calendar).toContain('show.source === "tvmaze" ? "tvmaze" : "tmdb"');
    // Only the radar source (TVMaze) carries an airtime.
    expect(calendar).toContain('source === "tvmaze" ? tehranClock(show.airstamp) : UNKNOWN_CLOCK');
  });

  it("keeps گیشه in exactly one navigation surface", () => {
    const layout = read("components/Layout.tsx");
    const navTargets = [...layout.matchAll(/to: "(\/[^"]+)"/g)].map((match) => match[1]);
    // The overflow menu is the only other place a route is offered.
    const menuTargets = layout
      .split("<Link")
      .filter((chunk) => chunk.includes('role="menuitem"'))
      .map((chunk) => /to="(\/[^"]+)"/.exec(chunk)?.[1])
      .filter((value): value is string => Boolean(value));
    expect(menuTargets).toEqual(["/settings"]);
    expect(navTargets).toContain("/boxoffice");
    for (const target of menuTargets) {
      expect(navTargets).not.toContain(target);
    }
  });

  it("derives the reminder window copy from the same constants the alarms use", () => {
    expect(REMINDER_QUIET_START_HOUR).toBe(8);
    expect(REMINDER_QUIET_END_HOUR).toBe(22);
    expect(reminderWindowNote()).toBe("۰۸:۰۰ تا ۲۲:۰۰");
    const settings = read("pages/SettingsPage.tsx");
    expect(settings).toContain("reminderWindowNote()");
    expect(settings).not.toMatch(/۰۸:۰۰ تا ۲۲:۰۰/);
  });

  it("does not claim a per-minute network check", () => {
    // refreshNearby() only re-buckets the cached schedule locally; the network
    // fetch happens on the six-hour full refresh.
    const settings = read("pages/SettingsPage.tsx");
    expect(settings).not.toContain("هر دقیقه بررسی می‌شود");
    expect(settings).toContain("هر ۶ ساعت");
  });
});