import { useState } from "react";
import { Check, Clapperboard, RotateCcw } from "lucide-react";
import { toPersianDigits } from "../lib/date";
import {
  PLAYER_CHECKLIST_ITEMS,
  loadPlayerChecklist,
  playerChecklistProgress,
  resetPlayerChecklist,
  togglePlayerChecklistItem,
  type PlayerChecklistState,
} from "../lib/player-checklist";

/**
 * «چک‌لیست تست پلیر داخلی» — ticked on the phone after trying each player
 * behaviour once. State persists in localStorage (see lib/player-checklist).
 */
export function PlayerChecklistCard() {
  const [state, setState] = useState<PlayerChecklistState>(() => loadPlayerChecklist());
  const { done, total, complete } = playerChecklistProgress(state);
  const percent = total === 0 ? 0 : Math.round((done / total) * 100);

  return (
    <section
      aria-label="چک‌لیست تست پلیر داخلی"
      className="rounded-card border border-edge/10 bg-panel/70 p-4"
    >
      <div className="mb-1 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-title text-white">
          <Clapperboard className="h-4.5 w-4.5 text-amber-300" aria-hidden />
          چک‌لیست تست پلیر داخلی
        </h2>
        <span
          className={`rounded-full px-2 py-0.5 text-micro font-medium ${
            complete ? "bg-emerald-400/12 text-emerald-300" : "bg-amber-400/12 text-amber-200"
          }`}
        >
          {toPersianDigits(done)} از {toPersianDigits(total)}
        </span>
      </div>
      <p className="text-caption leading-relaxed text-muted">
        پلیر داخلی فقط روی خود گوشی معلوم می‌شود. هر مورد را یک‌بار امتحان کن و تیک بزن؛
        تیک‌ها روی همین گوشی ذخیره می‌شوند.
      </p>

      <div
        className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/8"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        aria-label="پیشرفت چک‌لیست پلیر"
      >
        <div
          className={`h-full rounded-full transition-all duration-500 ${
            complete ? "bg-emerald-400" : "bg-amber-400"
          }`}
          style={{ width: `${percent}%` }}
        />
      </div>

      <ul className="mt-2 divide-y divide-white/6">
        {PLAYER_CHECKLIST_ITEMS.map((item) => {
          const checked = Boolean(state[item.id]);
          return (
            <li key={item.id}>
              <button
                type="button"
                role="checkbox"
                aria-checked={checked}
                aria-label={item.title}
                onClick={() => setState((prev) => togglePlayerChecklistItem(prev, item.id))}
                className="flex w-full items-start gap-3 py-3 text-start active:opacity-80"
              >
                <span
                  aria-hidden
                  className={`mt-0.5 flex h-5.5 w-5.5 shrink-0 items-center justify-center rounded-md border transition ${
                    checked
                      ? "border-emerald-400 bg-emerald-400 text-emerald-950"
                      : "border-white/25 bg-white/5 text-transparent"
                  }`}
                >
                  <Check className="h-3.5 w-3.5" strokeWidth={3} />
                </span>
                <span className="min-w-0">
                  <span
                    className={`block text-body font-medium transition ${
                      checked ? "text-muted line-through decoration-emerald-400/60" : "text-copy"
                    }`}
                  >
                    {item.title}
                  </span>
                  <span className="mt-0.5 block text-caption leading-relaxed text-muted">
                    {item.hint}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      {complete ? (
        <p className="mt-1 rounded-xl border border-emerald-400/25 bg-emerald-500/10 px-3 py-2 text-caption text-emerald-200">
          همهٔ موارد پلیر روی این گوشی تأیید شد. 🎬
        </p>
      ) : null}

      {done > 0 ? (
        <button
          type="button"
          onClick={() => setState(resetPlayerChecklist())}
          className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-ink-200 active:bg-white/10"
        >
          <RotateCcw className="h-3.5 w-3.5" aria-hidden />
          از اول چک کن
        </button>
      ) : null}
    </section>
  );
}
