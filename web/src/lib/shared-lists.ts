/**
 * Named lists saved on this device from shared watchlists.
 *
 * The app has no custom-list model and no accounts, so an imported list can
 * either merge into the stars or be kept here as its own named list. Stored
 * locally only, capped so a flood of imports cannot grow storage unbounded.
 */
import { STORAGE_KEYS } from "./storage-keys";
import {
  SHARED_LIST_MAX_ITEMS,
  SHARED_LIST_MAX_NAME_LENGTH,
  normalizeSharedItems,
  type SharedItem,
} from "./share-list";

export const SHARED_LISTS_MAX = 20;
const EVENT = "sr-shared-lists-changed";

export interface SavedSharedList {
  id: string;
  name: string;
  createdAt: string;
  items: SharedItem[];
}

function normalizeList(value: unknown): SavedSharedList | null {
  if (!value || typeof value !== "object") return null;
  const row = value as Partial<SavedSharedList>;
  if (typeof row.id !== "string" || !row.id) return null;
  if (typeof row.name !== "string" || !row.name.trim()) return null;
  const items = normalizeSharedItems(Array.isArray(row.items) ? row.items : []);
  if (items.length === 0 || items.length > SHARED_LIST_MAX_ITEMS) return null;
  return {
    id: row.id,
    name: row.name.trim().slice(0, SHARED_LIST_MAX_NAME_LENGTH),
    createdAt: typeof row.createdAt === "string" ? row.createdAt : new Date().toISOString(),
    items,
  };
}

export function getSharedLists(): SavedSharedList[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.sharedLists);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeList)
      .filter((item): item is SavedSharedList => item !== null)
      .slice(0, SHARED_LISTS_MAX);
  } catch {
    return [];
  }
}

function write(lists: SavedSharedList[]): void {
  try {
    localStorage.setItem(STORAGE_KEYS.sharedLists, JSON.stringify(lists.slice(0, SHARED_LISTS_MAX)));
  } catch {
    /* storage full/blocked: the UI still reports from memory */
  }
  window.dispatchEvent(new Event(EVENT));
}

export type SaveSharedListResult =
  | { ok: true; list: SavedSharedList; replaced: boolean }
  | { ok: false; error: string };

/** Saving under an existing name replaces that list instead of duplicating it. */
export function saveSharedList(name: string, items: SharedItem[]): SaveSharedListResult {
  const cleanName = (name || "").trim().slice(0, SHARED_LIST_MAX_NAME_LENGTH);
  const unique = normalizeSharedItems(items);
  if (!cleanName) return { ok: false, error: "برای لیست یک نام بگذار." };
  if (unique.length === 0) return { ok: false, error: "لیست خالی ذخیره نمی‌شود." };
  if (unique.length > SHARED_LIST_MAX_ITEMS) {
    return { ok: false, error: "این لیست بیش از حد بزرگ است." };
  }
  const lists = getSharedLists();
  const existingIndex = lists.findIndex((item) => item.name === cleanName);
  if (existingIndex < 0 && lists.length >= SHARED_LISTS_MAX) {
    return {
      ok: false,
      error: "حداکثر ۲۰ لیست ذخیره می‌شود؛ اول یکی از لیست‌های قبلی را حذف کن.",
    };
  }
  const list: SavedSharedList = {
    id:
      existingIndex >= 0
        ? lists[existingIndex].id
        : `shared-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: cleanName,
    createdAt: new Date().toISOString(),
    items: unique,
  };
  if (existingIndex >= 0) lists[existingIndex] = list;
  else lists.unshift(list);
  write(lists);
  return { ok: true, list, replaced: existingIndex >= 0 };
}

export function deleteSharedList(id: string): void {
  write(getSharedLists().filter((item) => item.id !== id));
}

/** Backup restore path: replace all saved lists with validated rows. */
export function replaceSharedLists(lists: unknown): void {
  if (!Array.isArray(lists)) return;
  write(
    lists
      .map(normalizeList)
      .filter((item): item is SavedSharedList => item !== null)
      .slice(0, SHARED_LISTS_MAX),
  );
}

export function subscribeSharedLists(listener: () => void): () => void {
  window.addEventListener(EVENT, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener("storage", listener);
  };
}
