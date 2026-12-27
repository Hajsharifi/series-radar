import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { BookmarkPlus, ListPlus, Replace, Star } from "lucide-react";
import { Button } from "../components/ui";
import { BackButton } from "../components/BackButton";
import { cachedFetchJson } from "../lib/offline";
import { API_BASE } from "../lib/api";
import { posterProxyUrl } from "../lib/poster";
import { toPersianDigits } from "../lib/date";
import {
  applySharedList,
  decodeSharedList,
  planSharedMerge,
  sharedItemKey,
  starredKeys,
  type SharedItem,
} from "../lib/share-list";
import { saveSharedList } from "../lib/shared-lists";

interface PreviewItem extends SharedItem {
  displayTitle: string;
  poster: string | null;
  year: string;
}

/**
 * Import preview for a shared watchlist link (`#/shared?d=SR1.…`).
 * Nothing changes until the user picks an action: merge into the stars
 * (never removes anything), keep it as a separate named list, or replace
 * (two-step confirm, only for the kinds present in the list).
 */
export default function SharedListPage() {
  const [searchParams] = useSearchParams();
  const code = searchParams.get("d") ?? "";
  const decoded = useMemo(() => decodeSharedList(code), [code]);
  const [resolved, setResolved] = useState<{ code: string; items: PreviewItem[] } | null>(null);
  const [result, setResult] = useState("");
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [done, setDone] = useState(false);

  const list = decoded.ok ? decoded.list : null;

  // Instant preview from the payload titles; posters/years resolve after.
  const preview: PreviewItem[] =
    resolved?.code === code
      ? resolved.items
      : (list?.items ?? []).map((item) => ({
          ...item,
          displayTitle: item.title || (item.kind === "tv" ? `سریال ${item.id}` : `فیلم ${item.id}`),
          poster: null,
          year: "",
        }));
  const resolving = Boolean(list) && resolved?.code !== code;

  useEffect(() => {
    if (!list) return;
    let cancelled = false;
    void (async () => {
      const resolved = await Promise.all(
        list.items.map(async (item): Promise<PreviewItem> => {
          const fallback: PreviewItem = {
            ...item,
            displayTitle: item.title || (item.kind === "tv" ? `سریال ${item.id}` : `فیلم ${item.id}`),
            poster: null,
            year: "",
          };
          try {
            const data = await cachedFetchJson<{
              title?: string;
              posterPath?: string | null;
              firstAirDate?: string | null;
              releaseDate?: string | null;
            }>(`${API_BASE}/api/${item.kind === "tv" ? "tv" : "movie"}/${item.id}`, 15000);
            if (!data) return fallback;
            const day = data.firstAirDate || data.releaseDate || "";
            return {
              ...fallback,
              displayTitle: data.title || fallback.displayTitle,
              poster: data.posterPath ? posterProxyUrl(data.posterPath, "w185") : null,
              year: day.slice(0, 4),
            };
          } catch {
            return fallback;
          }
        }),
      );
      if (!cancelled) setResolved({ code, items: resolved });
    })();
    return () => {
      cancelled = true;
    };
  }, [list, code]);

  if (!decoded.ok || !list) {
    return (
      <div className="space-y-4">
        <BackButton className="text-muted" />
        <div className="rounded-card border border-amber-400/20 bg-panel/70 px-4 py-12 text-center">
          <p className="text-sm font-semibold text-white">این لینک لیست معتبر نیست</p>
          <p className="mx-auto mt-2 max-w-sm text-xs leading-relaxed text-muted">
            {decoded.ok ? "" : decoded.error} اگر کد را دستی کپی کرده‌ای، مطمئن شو کامل آمده باشد؛
            کد با SR1. شروع می‌شود.
          </p>
          <Link
            to="/favorites"
            className="mt-5 inline-block rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-ink-950"
          >
            رفتن به ستاره‌های من
          </Link>
        </div>
      </div>
    );
  }

  const existing = starredKeys();
  const plan = planSharedMerge(list.items, existing);
  const seriesCount = list.items.filter((item) => item.kind === "tv").length;
  const movieCount = list.items.length - seriesCount;

  const onMerge = () => {
    const applied = applySharedList(list.items, "merge");
    setDone(true);
    setResult(
      `${toPersianDigits(applied.added)} عنوان به ستاره‌هایت اضافه شد` +
        (applied.skipped > 0
          ? ` و ${toPersianDigits(applied.skipped)} عنوان از قبل ستاره‌دار بود و رد شد.`
          : "."),
    );
  };

  const onSave = () => {
    const saved = saveSharedList(
      list.name,
      preview.map((item) => ({ kind: item.kind, id: item.id, title: item.displayTitle })),
    );
    if (saved.ok) {
      setDone(true);
      setResult(
        saved.replaced
          ? `لیست «${list.name}» به‌روز شد و در بخش ستاره‌ها هست.`
          : `لیست «${list.name}» جدا ذخیره شد و در بخش ستاره‌ها می‌بینی‌اش.`,
      );
    } else {
      setResult(saved.error);
    }
  };

  const onReplace = () => {
    const applied = applySharedList(list.items, "replace");
    setDone(true);
    setConfirmReplace(false);
    setResult(
      `جایگزین شد: ${toPersianDigits(applied.added)} عنوان تازه آمد، ` +
        `${toPersianDigits(applied.skipped)} عنوان از قبل بود و ` +
        `${toPersianDigits(applied.removed)} عنوان از ستاره‌ها حذف شد.`,
    );
  };

  return (
    <div className="space-y-5">
      <BackButton className="text-muted" />
      <header>
        <p className="text-caption font-semibold text-amber-300">لیست اشتراکی</p>
        <h1 className="mt-1 text-xl font-extrabold text-white" dir="auto">
          {list.name}
        </h1>
        <p className="mt-1 text-xs text-muted">
          {toPersianDigits(list.items.length)} عنوان · {toPersianDigits(seriesCount)} سریال،{" "}
          {toPersianDigits(movieCount)} فیلم
          {plan.skipped > 0 &&
            ` · ${toPersianDigits(plan.skipped)} عنوانش از قبل در ستاره‌های تو هست`}
          {resolving && " · در حال گرفتن پوسترها…"}
        </p>
      </header>

      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
        {preview.map((item) => {
          const already = existing.has(sharedItemKey(item));
          return (
            <Link
              key={sharedItemKey(item)}
              to={item.kind === "tv" ? `/tv/${item.id}` : `/movie/${item.id}`}
              className="group"
            >
              <div className="relative aspect-[2/3] overflow-hidden rounded-xl border border-edge/10 bg-white/5">
                {item.poster ? (
                  <img
                    src={item.poster}
                    alt=""
                    loading="lazy"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="grid h-full place-items-center px-2 text-center text-caption text-muted">
                    {item.kind === "tv" ? "سریال" : "فیلم"}
                  </div>
                )}
                {already && (
                  <span className="absolute right-1.5 top-1.5 inline-flex items-center gap-0.5 rounded-full bg-amber-400 px-1.5 py-0.5 text-micro font-bold text-ink-950">
                    <Star className="h-2.5 w-2.5" fill="currentColor" strokeWidth={0} />
                    داری
                  </span>
                )}
              </div>
              <p className="mt-1.5 line-clamp-2 text-caption font-semibold text-ink-100" dir="auto">
                {item.displayTitle}
              </p>
              <p className="text-micro text-muted">
                {item.kind === "tv" ? "سریال" : "فیلم"}
                {item.year ? ` · ${toPersianDigits(item.year)}` : ""}
              </p>
            </Link>
          );
        })}
      </div>

      {result && (
        <p
          role="status"
          className="rounded-xl border border-emerald-400/20 bg-emerald-500/8 px-3 py-2.5 text-xs leading-relaxed text-emerald-200"
        >
          {result}
        </p>
      )}

      {!done && (
        <section className="space-y-2 rounded-card border border-edge/10 bg-panel/70 p-4">
          <h2 className="text-sm font-bold text-white">با این لیست چه کار کنم؟</h2>
          <p className="text-caption leading-relaxed text-muted">
            ادغام هیچ‌چیز از ستاره‌های فعلی‌ات کم نمی‌کند. ذخیرهٔ جدا هم ستاره‌ها را دست نمی‌زند.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button variant="primary" size="sm" onClick={onMerge}>
              <ListPlus className="h-3.5 w-3.5" strokeWidth={1.8} />
              افزودن به ستاره‌های من ({toPersianDigits(plan.added)} تازه)
            </Button>
            <Button variant="secondary" size="sm" onClick={onSave}>
              <BookmarkPlus className="h-3.5 w-3.5" strokeWidth={1.8} />
              ذخیره به‌عنوان لیست جدا
            </Button>
            {!confirmReplace ? (
              <Button variant="danger" size="sm" onClick={() => setConfirmReplace(true)}>
                <Replace className="h-3.5 w-3.5" strokeWidth={1.8} />
                جایگزینی ستاره‌ها
              </Button>
            ) : (
              <>
                <span className="w-full text-caption leading-relaxed text-rose-200">
                  مطمئنی؟ ستاره‌های فعلی
                  {seriesCount > 0 && movieCount > 0
                    ? " (سریال و فیلم)"
                    : seriesCount > 0
                      ? " سریال"
                      : " فیلم"}{" "}
                  با این لیست جایگزین می‌شوند و بقیه حذف می‌شوند.
                </span>
                <Button variant="danger" size="sm" onClick={onReplace}>
                  بله، جایگزین کن
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmReplace(false)}>
                  انصراف
                </Button>
              </>
            )}
          </div>
        </section>
      )}

      {done && (
        <Link
          to="/favorites"
          className="inline-block rounded-lg bg-amber-400 px-4 py-2 text-xs font-semibold text-ink-950"
        >
          دیدن ستاره‌های من
        </Link>
      )}
    </div>
  );
}
