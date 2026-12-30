import { beforeEach, describe, expect, it } from "vitest";
import {
  PLAYER_CHECKLIST_ITEMS,
  loadPlayerChecklist,
  playerChecklistProgress,
  resetPlayerChecklist,
  togglePlayerChecklistItem,
} from "../player-checklist";
import { STORAGE_KEYS } from "../storage-keys";

class MemoryStorage {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  getItem(key: string) { return this.data.has(key) ? this.data.get(key)! : null; }
  setItem(key: string, value: string) { this.data.set(key, String(value)); }
  removeItem(key: string) { this.data.delete(key); }
  clear() { this.data.clear(); }
}

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
  });
});

describe("player checklist", () => {
  it("covers playback, Persian subtitle, resume and rotation", () => {
    const ids = PLAYER_CHECKLIST_ITEMS.map((item) => item.id);
    expect(ids).toContain("playback");
    expect(ids).toContain("persian-subtitle");
    expect(ids).toContain("resume");
    expect(ids).toContain("rotation");
    for (const item of PLAYER_CHECKLIST_ITEMS) {
      expect(item.title.length).toBeGreaterThan(0);
      expect(item.hint.length).toBeGreaterThan(0);
    }
  });

  it("persists ticks on the device and reloads them", () => {
    let state = loadPlayerChecklist();
    expect(playerChecklistProgress(state)).toEqual({
      done: 0,
      total: PLAYER_CHECKLIST_ITEMS.length,
      complete: false,
    });
    state = togglePlayerChecklistItem(state, "playback");
    state = togglePlayerChecklistItem(state, "resume");
    expect(loadPlayerChecklist()).toEqual({ playback: true, resume: true });
    expect(localStorage.getItem(STORAGE_KEYS.playerChecklist)).toContain("playback");
    state = togglePlayerChecklistItem(state, "playback");
    expect(loadPlayerChecklist()).toEqual({ resume: true });
  });

  it("ignores unknown ids and corrupt storage", () => {
    const state = togglePlayerChecklistItem({}, "nope");
    expect(state).toEqual({});
    localStorage.setItem(STORAGE_KEYS.playerChecklist, "{broken");
    expect(loadPlayerChecklist()).toEqual({});
    localStorage.setItem(
      STORAGE_KEYS.playerChecklist,
      JSON.stringify({ playback: true, bogus: true, resume: "yes" }),
    );
    expect(loadPlayerChecklist()).toEqual({ playback: true });
  });

  it("reports completion and resets", () => {
    let state = {};
    for (const item of PLAYER_CHECKLIST_ITEMS) {
      state = togglePlayerChecklistItem(state, item.id);
    }
    expect(playerChecklistProgress(state).complete).toBe(true);
    expect(resetPlayerChecklist()).toEqual({});
    expect(loadPlayerChecklist()).toEqual({});
  });
});
