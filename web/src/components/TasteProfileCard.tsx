import { useEffect, useState } from "react";
import { toPersianDigits } from "../lib/date";
import {
  getSettings,
  setAiReasonsEnabled,
  setPersonalizationEnabled,
  subscribeSettings,
} from "../lib/settings";
import {
  clearTasteReset,
  collectTasteSignals,
  loadTasteStore,
  resetTasteProfile,
  subscribeTasteStore,
  tasteKey,
  useRecommendations,
} from "../lib/taste";

/**
 * «پروفایل سلیقه» in Settings: what the recommendations are based on,
 * with opt-out and reset. The profile is derived on demand from the
 * device's stars/watched/play history — there is no stored server profile
 * to delete; reset mutes the current seeds on this device.
 */
export function TasteProfileCard() {
  const [version, setVersion] = useState(0);
  const [enabled, setEnabled] = useState(() => getSettings().personalizationEnabled);
  const [aiEnabled, setAiEnabled] = useState(() => getSettings().aiReasonsEnabled);
  const [message, setMessage] = useState("");

  useEffect(() => subscribeTasteStore(() => setVersion((v) => v + 1)), []);
  useEffect(
    () =>
      subscribeSettings(() => {
        setEnabled(getSettings().personalizationEnabled);
        setAiEnabled(getSettings().aiReasonsEnabled);
      }),
    [],
  );

  void version; // re-render trigger for taste-store changes
  const store = loadTasteStore();
  const signals = collectTasteSignals(store);
  const query = useRecommendations(signals, 1, enabled);
  const profile = query.data?.profile;
  const counts = signals.counts;
  const muted = store.mutedSeeds.length > 0;

  function toggle(next: boolean) {
    setPersonalizationEnabled(next);
    setEnabled(next);
    setMessage(
      next
        ? "پیشنهاد شخصی فعال شد."
        : "پیشنهاد شخصی خاموش شد؛ دیگر هیچ بذری از گوشی فرستاده نمی‌شود.",
    );
  }

  function toggleAi(next: boolean) {
    setAiReasonsEnabled(next);
    setAiEnabled(next);
    setMessage(
      next
        ? "دلیل هوشمند فعال شد؛ فقط ژانرها و نام عنوان‌های پیشنهادی به مدل رایگان سرور خودمان می‌رود."
        : "دلیل هوشمند خاموش شد؛ دلیل‌ها فقط با قاعدهٔ محلی ساخته می‌شوند و هیچ درخواستی به مدل نمی‌رود.",
    );
  }

  function reset() {
    if (
      !window.confirm(
        "پروفایل سلیقه بازنشانی شود؟ ستاره‌ها و سابقهٔ تماشا پاک نمی‌شوند؛ فقط پیشنهادها از نو و بدون تکیه بر عنوان‌های فعلی ساخته می‌شوند.",
      )
    ) {
      return;
    }
    resetTasteProfile(signals.seeds.map((seed) => tasteKey(seed.type, seed.id)));
    setMessage("پروفایل سلیقه بازنشانی شد؛ چند عنوان تازه ستاره کن تا دوباره شخصی شود.");
  }

  return (
    <section className="rounded-card border border-edge/10 bg-panel/70 p-4">
      <h2 className="mb-2 text-sm font-bold text-white">پروفایل سلیقه</h2>
      <p className="text-caption leading-relaxed text-muted">
        «پیشنهاد برای تو» از ستاره‌ها، قسمت‌های دیده‌شده و آخرین پخش‌های همین گوشی ساخته
        می‌شود. فقط شناسهٔ چند عنوان برتر برای محاسبهٔ ژانرها به سرور خودمان فرستاده
        می‌شود؛ حساب کاربری و پروفایل ذخیره‌شده‌ای روی سرور نیست.
      </p>

      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-caption text-muted">پیشنهاد شخصی</span>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          onClick={() => toggle(!enabled)}
          className={`sr-no-tap relative h-7 w-12 shrink-0 rounded-full transition ${
            enabled ? "bg-emerald-400/80" : "bg-white/15"
          }`}
        >
          <span
            className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${
              enabled ? "start-6" : "start-1"
            }`}
          />
        </button>
      </div>

      {enabled && (
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-caption text-muted">
            دلیل هوشمند با مدل رایگان سرور
            {query.data && (
              <span className="block text-micro text-muted">
                {aiEnabled
                  ? query.data.aiUsed
                    ? "آخرین پیشنهادها دلیل هوشمند دارند."
                    : "مدل الان در دسترس نبود؛ دلیل‌ها محلی ساخته شدند."
                  : "خاموش است؛ دلیل‌ها محلی‌اند."}
              </span>
            )}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={aiEnabled}
            aria-label="دلیل هوشمند با مدل رایگان سرور"
            onClick={() => toggleAi(!aiEnabled)}
            className={`sr-no-tap relative h-7 w-12 shrink-0 rounded-full transition ${
              aiEnabled ? "bg-violet-400/80" : "bg-white/15"
            }`}
          >
            <span
              className={`absolute top-1 h-5 w-5 rounded-full bg-white transition-all ${
                aiEnabled ? "start-6" : "start-1"
              }`}
            />
          </button>
        </div>
      )}

      {enabled && (
        <>
          <p className="mt-3 text-caption leading-relaxed text-muted">
            مبنا: {toPersianDigits(counts.starredShows)} سریال و{" "}
            {toPersianDigits(counts.starredMovies)} فیلم ستاره‌شده،{" "}
            {toPersianDigits(counts.watchedEpisodes)} قسمت دیده‌شده از{" "}
            {toPersianDigits(counts.watchedShows)} سریال و{" "}
            {toPersianDigits(counts.playedTitles)} عنوان پخش‌شده.
            {store.dismissed.length > 0 &&
              ` ${toPersianDigits(store.dismissed.length)} پیشنهاد هم با «علاقه ندارم» کنار گذاشته شده.`}
          </p>

          {query.isLoading && (
            <p className="mt-2 text-caption text-muted">در حال محاسبهٔ پروفایل…</p>
          )}
          {query.isError && (
            <p className="mt-2 text-caption text-muted">
              محاسبهٔ پروفایل الان ممکن نشد؛ پیشنهادها با اتصال بعدی برمی‌گردند.
            </p>
          )}
          {profile && profile.coldStart && (
            <p className="mt-2 text-caption leading-relaxed text-muted">
              هنوز دادهٔ کافی نیست: چند سریال یا فیلم را ستاره کن تا ژانرهای مورد علاقه‌ات
              اینجا دیده شوند و پیشنهادها شخصی شوند.
            </p>
          )}
          {profile && !profile.coldStart && (
            <div className="mt-3 space-y-2">
              {profile.topGenres.map((genre) => (
                <div key={genre.key} className="flex items-center gap-2">
                  <span className="w-24 shrink-0 text-caption text-copy">{genre.labelFa}</span>
                  <span className="h-2 flex-1 overflow-hidden rounded-full bg-white/8">
                    <span
                      className="block h-full rounded-full bg-brand"
                      style={{ width: `${Math.max(4, Math.round(genre.share * 100))}%` }}
                    />
                  </span>
                  <span className="w-16 shrink-0 text-end text-micro text-muted">
                    {toPersianDigits(Math.round(genre.share * 100))}٪ ·{" "}
                    {toPersianDigits(genre.count)} عنوان
                  </span>
                </div>
              ))}
              <p className="pt-1 text-caption leading-relaxed text-muted">
                {profile.preferredType === "tv" && "بیشتر سریال می‌بینی. "}
                {profile.preferredType === "movie" && "بیشتر فیلم می‌بینی. "}
                {profile.preferredType === "both" && "فیلم و سریال را تقریباً برابر می‌بینی. "}
                {profile.eraDecade &&
                  `دورهٔ محبوبت حدود دههٔ ${toPersianDigits(profile.eraDecade)} است. `}
                {profile.ratingFloor &&
                  `امتیاز TMDB عنوان‌های محبوبت معمولاً از ${toPersianDigits(profile.ratingFloor.toFixed(1))} پایین‌تر نیست.`}
              </p>
              {profile.seeds.length > 0 && (
                <p className="text-micro leading-relaxed text-muted" dir="auto">
                  {profile.seeds
                    .slice(0, 5)
                    .map((seed) => seed.originalTitle || seed.title)
                    .join(" · ")}
                </p>
              )}
            </div>
          )}

          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={reset}
              className="rounded-lg border border-white/10 bg-white/5 px-3.5 py-2 text-xs text-ink-200 active:bg-white/10"
            >
              بازنشانی پروفایل سلیقه
            </button>
            {muted && (
              <button
                type="button"
                onClick={() => {
                  clearTasteReset();
                  setMessage("پروفایل قبلی دوباره فعال شد.");
                }}
                className="rounded-lg border border-emerald-400/25 bg-emerald-500/10 px-3.5 py-2 text-xs text-emerald-200"
              >
                فعال‌سازی دوبارهٔ پروفایل قبلی
              </button>
            )}
          </div>
        </>
      )}
      {message && <p className="mt-2 text-caption text-emerald-300">{message}</p>}
    </section>
  );
}
