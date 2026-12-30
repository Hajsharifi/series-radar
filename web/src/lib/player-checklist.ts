import { STORAGE_KEYS } from "./storage-keys";

/**
 * On-device test checklist for the internal Media3 player (v1.28.0).
 *
 * The player can only really be verified on the phone (codecs, rotation,
 * subtitle rendering), so Settings carries a short checklist the user ticks
 * off after trying each behaviour once. Ticks live in localStorage on this
 * device only; nothing is sent anywhere.
 */

export interface PlayerChecklistItem {
  id: string;
  title: string;
  hint: string;
}

export const PLAYER_CHECKLIST_ITEMS: readonly PlayerChecklistItem[] = [
  {
    id: "playback",
    title: "پخش داخلی شروع می‌شود",
    hint: "از «منابع پخش» یک فایل مستقیم را با «پخش داخلی» باز کن؛ تصویر و صدا بدون گیرکردن پخش شود.",
  },
  {
    id: "persian-subtitle",
    title: "زیرنویس فارسی درست دیده می‌شود",
    hint: "زیرنویس فارسی روی تصویر بیاید، راست‌چین و خوانا باشد و با دکمهٔ زیرنویس خاموش/روشن شود.",
  },
  {
    id: "resume",
    title: "ادامهٔ پخش از همان‌جا (resume)",
    hint: "وسط پخش خارج شو و دوباره همان قسمت را باز کن؛ پخش از همان دقیقه ادامه پیدا کند.",
  },
  {
    id: "rotation",
    title: "چرخش و تمام‌صفحهٔ افقی",
    hint: "گوشی را بچرخان؛ پلیر افقی و تمام‌صفحه بماند و کنترل‌ها درست دیده شوند.",
  },
  {
    id: "seek-speed",
    title: "پرش و سرعت پخش",
    hint: "پرش ۱۰ثانیه‌ای جلو/عقب و تغییر سرعت پخش (۰٫۵ تا ۲ برابر) کار کند.",
  },
  {
    id: "error-fallback",
    title: "پیام خطای فارسی و راه MX Player",
    hint: "اگر فایلی پخش نشد، پیام فارسی روشن بیاید و دکمهٔ «پخش با MX Player» همان فایل و زیرنویس را ببرد.",
  },
] as const;

export type PlayerChecklistState = Record<string, boolean>;

const VALID_IDS = new Set(PLAYER_CHECKLIST_ITEMS.map((item) => item.id));

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadPlayerChecklist(): PlayerChecklistState {
  const store = storage();
  if (!store) return {};
  try {
    const raw = store.getItem(STORAGE_KEYS.playerChecklist);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const state: PlayerChecklistState = {};
    for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (VALID_IDS.has(id) && value === true) state[id] = true;
    }
    return state;
  } catch {
    return {};
  }
}

export function savePlayerChecklist(state: PlayerChecklistState): void {
  const store = storage();
  if (!store) return;
  try {
    const clean: PlayerChecklistState = {};
    for (const item of PLAYER_CHECKLIST_ITEMS) {
      if (state[item.id]) clean[item.id] = true;
    }
    store.setItem(STORAGE_KEYS.playerChecklist, JSON.stringify(clean));
  } catch {
    // A full/blocked localStorage must never break Settings.
  }
}

export function togglePlayerChecklistItem(
  state: PlayerChecklistState,
  id: string,
): PlayerChecklistState {
  if (!VALID_IDS.has(id)) return state;
  const next = { ...state };
  if (next[id]) delete next[id];
  else next[id] = true;
  savePlayerChecklist(next);
  return next;
}

export function resetPlayerChecklist(): PlayerChecklistState {
  savePlayerChecklist({});
  return {};
}

export function playerChecklistProgress(state: PlayerChecklistState): {
  done: number;
  total: number;
  complete: boolean;
} {
  const total = PLAYER_CHECKLIST_ITEMS.length;
  const done = PLAYER_CHECKLIST_ITEMS.filter((item) => state[item.id]).length;
  return { done, total, complete: done === total };
}
