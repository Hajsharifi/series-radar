import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ChevronDown, Copy, ListPlus, Share2, Trash2 } from "lucide-react";
import { Button } from "./ui";
import { useFavorites } from "../hooks/useFavorites";
import { useMovieFavorites } from "../hooks/useMovies";
import { cachedFetchJson } from "../lib/offline";
import { API_BASE } from "../lib/api";
import { toPersianDigits } from "../lib/date";
import { copyText, shareResultLabel, shareText, type ShareResult } from "../lib/share";
import {
  SHARED_LIST_MAX_ITEMS,
  applySharedList,
  buildSharedListText,
  decodeSharedList,
  encodeSharedList,
  sharedItemKey,
  type SharedItem,
} from "../lib/share-list";
import {
  deleteSharedList,
  getSharedLists,
  subscribeSharedLists,
  type SavedSharedList,
} from "../lib/shared-lists";

/**
 * «اشتراک لیست» on the stars page: export starred titles (all or a subset)
 * as a link/code with a name, paste someone else's code to import it, and
 * manage lists saved from earlier imports. No account, no server storage:
 * the list itself travels inside the link fragment / code.
 */
export function ShareWatchlistPanel() {
  const navigate = useNavigate();
  const favorites = useFavorites();
  const movieFavorites = useMovieFavorites();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("لیست من");
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [generated, setGenerated] = useState<{ code: string; link: string; text: string } | null>(
    null,
  );
  const [error, setError] = useState("");
  const [status, setStatus] = useState<ShareResult | "idle">("idle");
  const [paste, setPaste] = useState("");
  const [pasteError, setPasteError] = useState("");
  const [savedLists, setSavedLists] = useState<SavedSharedList[]>(() => getSharedLists());
  const [expandedList, setExpandedList] = useState<string | null>(null);
  const [listMessage, setListMessage] = useState("");

  useEffect(() => subscribeSharedLists(() => setSavedLists(getSharedLists())), []);

  const exportable = useMemo<SharedItem[]>(() => {
    const series = favorites.items
      .filter((item) => item.source === "tmdb")
      .map((item) => ({ kind: "tv" as const, id: item.showId }));
    const movies = movieFavorites.items.map((item) => ({
      kind: "movie" as const,
      id: item.movieId,
    }));
    return [...series, ...movies];
  }, [favorites.items, movieFavorites.items]);
  const legacyCount = favorites.items.filter((item) => item.source !== "tmdb").length;

  // Default: everything selected. A stored selection is intersected with the
  // current stars so un-starring something can never export a ghost title.
  const effectiveSelected = useMemo(() => {
    const all = new Set(exportable.map(sharedItemKey));
    if (selected === null) return all;
    return new Set([...selected].filter((key) => all.has(key)));
  }, [exportable, selected]);

  // Resolve display titles once the panel opens (cached API responses).
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      const entries = await Promise.all(
        exportable.map(async (item): Promise<[string, string] | null> => {
          const key = sharedItemKey(item);
          if (titles[key]) return null;
          try {
            const data = await cachedFetchJson<{ title?: string }>(
              `${API_BASE}/api/${item.kind === "tv" ? "tv" : "movie"}/${item.id}`,
              15000,
            );
            return data?.title ? [key, data.title] : null;
          } catch {
            return null;
          }
        }),
      );
      if (cancelled) return;
      const found = entries.filter((entry): entry is [string, string] => entry !== null);
      if (found.length > 0) {
        setTitles((prev) => ({ ...prev, ...Object.fromEntries(found) }));
      }
    })();
    return () => {
      cancelled = true;
    };
    // titles intentionally excluded: only fetch for newly seen stars.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, exportable]);

  const toggleItem = (key: string) => {
    const next = new Set(effectiveSelected);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setSelected(next);
    setGenerated(null);
  };

  const selectScope = (scope: "all" | "tv" | "movie") => {
    setSelected(
      new Set(
        exportable
          .filter((item) => scope === "all" || item.kind === scope)
          .map(sharedItemKey),
      ),
    );
    setGenerated(null);
  };

  const onGenerate = () => {
    const items = exportable
      .filter((item) => effectiveSelected.has(sharedItemKey(item)))
      .map((item) => ({ ...item, title: titles[sharedItemKey(item)] }));
    const encoded = encodeSharedList(name, items);
    if (!encoded.ok) {
      setError(encoded.error);
      setGenerated(null);
      return;
    }
    setError("");
    setStatus("idle");
    setGenerated({
      code: encoded.code,
      link: encoded.link,
      text: buildSharedListText({ name: name.trim() || "لیست من", items }, encoded.code),
    });
  };

  const onShareGenerated = async () => {
    if (!generated) return;
    setStatus(await shareText(generated.text, `لیست «${name.trim() || "لیست من"}»`));
  };

  const onCopy = async (value: string) => {
    setStatus((await copyText(value)) ? "copied" : "failed");
  };

  const onImportPaste = () => {
    const decoded = decodeSharedList(paste);
    if (!decoded.ok) {
      setPasteError(decoded.error);
      return;
    }
    setPasteError("");
    const code = paste.match(/SR1\.[A-Za-z0-9_-]+\.[0-9a-f]{8}/)?.[0];
    if (code) navigate(`/shared?d=${code}`);
  };

  const onAddSavedToStars = (list: SavedSharedList) => {
    const applied = applySharedList(list.items, "merge");
    setListMessage(
      `از لیست «${list.name}»: ${toPersianDigits(applied.added)} عنوان به ستاره‌ها اضافه شد` +
        (applied.skipped > 0
          ? ` و ${toPersianDigits(applied.skipped)} عنوان از قبل بود.`
          : "."),
    );
  };

  const statusLabel = shareResultLabel(status);

  return (
    <section className="rounded-card border border-edge/10 bg-panel/70 p-4">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 text-right"
      >
        <span className="flex items-center gap-2">
          <Share2 className="h-4 w-4 text-amber-300" strokeWidth={1.8} />
          <span className="text-sm font-bold text-white">اشتراک لیست</span>
          {savedLists.length > 0 && (
            <span className="rounded-full bg-amber-400/12 px-2 py-0.5 text-micro font-medium text-amber-300">
              {toPersianDigits(savedLists.length)} لیست ذخیره‌شده
            </span>
          )}
        </span>
        <ChevronDown
          className={`h-4 w-4 text-muted transition-transform ${open ? "rotate-180" : ""}`}
          strokeWidth={1.8}
        />
      </button>
      {!open && (
        <p className="mt-1 text-caption text-muted">
          ستاره‌هایت را با یک لینک یا کد برای دوستت بفرست، یا کد لیست او را اینجا وارد کن؛ بدون حساب و
          بدون ذخیره روی سرور.
        </p>
      )}

      {open && (
        <div className="mt-4 space-y-5">
          {/* Export */}
          <div className="space-y-3">
            <h3 className="text-xs font-bold text-ink-100">فرستادن لیست من</h3>
            {exportable.length === 0 ? (
              <p className="text-caption text-muted">
                هنوز عنوان ستاره‌داری نداری که بفرستی؛ اول چند سریال یا فیلم را ستاره کن.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      setGenerated(null);
                    }}
                    maxLength={60}
                    placeholder="نام لیست"
                    aria-label="نام لیست اشتراکی"
                    className="min-w-40 flex-1 rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-sm text-white placeholder:text-muted focus:border-amber-400/60 focus:outline-none"
                    dir="auto"
                  />
                  <div className="flex gap-1.5">
                    {(
                      [
                        ["all", "همه"],
                        ["tv", "فقط سریال"],
                        ["movie", "فقط فیلم"],
                      ] as const
                    ).map(([scope, label]) => (
                      <button
                        key={scope}
                        type="button"
                        onClick={() => selectScope(scope)}
                        className="rounded-lg bg-white/6 px-2.5 py-1.5 text-caption text-ink-200 active:bg-white/12"
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="max-h-56 space-y-1 overflow-y-auto rounded-xl border border-white/6 bg-black/20 p-2">
                  {exportable.map((item) => {
                    const key = sharedItemKey(item);
                    const checked = effectiveSelected.has(key);
                    return (
                      <label
                        key={key}
                        className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-xs text-ink-100 active:bg-white/6"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleItem(key)}
                          className="h-4 w-4 shrink-0 accent-amber-400"
                        />
                        <span className="min-w-0 flex-1 truncate" dir="auto">
                          {titles[key] ||
                            (item.kind === "tv" ? `سریال ${item.id}` : `فیلم ${item.id}`)}
                        </span>
                        <span className="shrink-0 text-micro text-muted">
                          {item.kind === "tv" ? "سریال" : "فیلم"}
                        </span>
                      </label>
                    );
                  })}
                </div>
                <p className="text-micro text-muted">
                  {toPersianDigits(effectiveSelected.size)} از {toPersianDigits(exportable.length)}{" "}
                  عنوان انتخاب شده · حداکثر {toPersianDigits(SHARED_LIST_MAX_ITEMS)} عنوان در هر لیست
                  {legacyCount > 0 &&
                    ` · ${toPersianDigits(legacyCount)} ستارهٔ قدیمی TVMaze در لینک اشتراکی نمی‌آید`}
                </p>
                <Button variant="primary" size="sm" onClick={onGenerate}>
                  <Share2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                  ساختن لینک اشتراکی
                </Button>
                {error && (
                  <p role="alert" className="text-caption text-rose-300">
                    {error}
                  </p>
                )}
                {generated && (
                  <div className="space-y-2 rounded-xl border border-emerald-400/20 bg-emerald-500/8 p-3">
                    <p className="break-all text-micro leading-relaxed text-emerald-100" dir="ltr">
                      {generated.link}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="primary" size="sm" onClick={() => void onShareGenerated()}>
                        <Share2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                        اشتراک‌گذاری
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void onCopy(generated.link)}
                      >
                        <Copy className="h-3.5 w-3.5" strokeWidth={1.8} />
                        کپی لینک
                      </Button>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void onCopy(generated.code)}
                      >
                        <Copy className="h-3.5 w-3.5" strokeWidth={1.8} />
                        کپی کد
                      </Button>
                    </div>
                    <p className="text-micro leading-relaxed text-muted">
                      اگر پیام‌رسان لینک بلند را خراب کرد، «کپی کد» را بفرست تا گیرنده همین‌جا
                      بچسباندش.
                    </p>
                    {statusLabel && (
                      <p role="status" className="text-caption text-emerald-300">
                        {statusLabel}
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {/* Import by paste */}
          <div className="space-y-2 border-t border-edge/10 pt-4">
            <h3 className="text-xs font-bold text-ink-100">وارد کردن لیست دوستت</h3>
            <textarea
              value={paste}
              onChange={(event) => setPaste(event.target.value)}
              placeholder="لینک یا کد لیست (SR1.…) را اینجا بچسبان"
              aria-label="لینک یا کد لیست اشتراکی"
              rows={3}
              className="w-full rounded-xl border border-white/10 bg-black/30 px-3 py-2 text-xs text-white placeholder:text-muted focus:border-amber-400/60 focus:outline-none"
              dir="auto"
            />
            {pasteError && (
              <p role="alert" className="text-caption text-rose-300">
                {pasteError}
              </p>
            )}
            <Button variant="secondary" size="sm" onClick={onImportPaste} disabled={!paste.trim()}>
              <ListPlus className="h-3.5 w-3.5" strokeWidth={1.8} />
              پیش‌نمایش و وارد کردن
            </Button>
          </div>

          {/* Saved lists */}
          {savedLists.length > 0 && (
            <div className="space-y-2 border-t border-edge/10 pt-4">
              <h3 className="text-xs font-bold text-ink-100">لیست‌های ذخیره‌شده</h3>
              {listMessage && (
                <p role="status" className="text-caption text-emerald-300">
                  {listMessage}
                </p>
              )}
              {savedLists.map((list) => (
                <div key={list.id} className="rounded-xl border border-white/6 bg-black/20 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedList(expandedList === list.id ? null : list.id)
                      }
                      aria-expanded={expandedList === list.id}
                      className="min-w-0 text-right"
                    >
                      <span className="block truncate text-xs font-bold text-white" dir="auto">
                        {list.name}
                      </span>
                      <span className="text-micro text-muted">
                        {toPersianDigits(list.items.length)} عنوان
                      </span>
                    </button>
                    <div className="flex gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onAddSavedToStars(list)}
                      >
                        <ListPlus className="h-3.5 w-3.5" strokeWidth={1.8} />
                        افزودن به ستاره‌ها
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        aria-label={`حذف لیست ${list.name}`}
                        onClick={() => deleteSharedList(list.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                      </Button>
                    </div>
                  </div>
                  {expandedList === list.id && (
                    <ul className="mt-2 space-y-1 border-t border-white/6 pt-2">
                      {list.items.map((item) => (
                        <li key={sharedItemKey(item)}>
                          <Link
                            to={item.kind === "tv" ? `/tv/${item.id}` : `/movie/${item.id}`}
                            className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs text-ink-100 active:bg-white/6"
                          >
                            <span className="min-w-0 truncate" dir="auto">
                              {item.title ||
                                (item.kind === "tv" ? `سریال ${item.id}` : `فیلم ${item.id}`)}
                            </span>
                            <span className="shrink-0 text-micro text-muted">
                              {item.kind === "tv" ? "سریال" : "فیلم"}
                            </span>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
