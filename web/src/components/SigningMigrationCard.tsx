import { KeyRound } from "lucide-react";

/**
 * One-time manual-install guide for the future signing-key migration.
 * Truthful framing: current releases are signed with a private key (held in
 * GitHub Actions secrets, not in the repo) and install in place; the steps
 * below are only needed if a future key rotation is explicitly announced.
 */
export function SigningMigrationCard() {
  return (
    <section
      aria-label="راهنمای نصب دستی هنگام تغییر کلید امضا"
      className="rounded-card border border-edge/10 bg-panel/70 p-4"
    >
      <h2 className="flex items-center gap-2 text-title text-white">
        <KeyRound className="h-4.5 w-4.5 text-sky-300" aria-hidden />
        نصب دستی هنگام تغییر کلید امضا
      </h2>
      <p className="mt-1 text-caption leading-relaxed text-muted">
        نسخه‌های فعلی با کلید خصوصی امضا می‌شوند و درجا روی هم نصب می‌شوند؛ کاری لازم نیست.
        فقط اگر روزی تغییر کلید امضا صریحاً اعلام شد، یک‌بار این مراحل را انجام بده:
      </p>
      <ol className="mt-3 space-y-2.5">
        {[
          "اول از همین صفحهٔ تنظیمات، «دانلود پشتیبان» را بزن تا ستاره‌ها و یادآورها در فایل پشتیبان ذخیره شوند.",
          "فایل APK نسخهٔ جدید را دانلود کن، ولی هنوز نصبش نکن.",
          "نسخهٔ قبلی اپ را از گوشی حذف کن. (حذف اپ داده‌های داخلش را پاک می‌کند؛ برای همین پشتیبان مرحلهٔ ۱ مهم است.)",
          "APK جدید را نصب کن؛ اگر اندروید دربارهٔ نصب از منبع ناشناس پرسید، اجازه بده.",
          "اپ جدید را باز کن و از «پشتیبان‌گیری و بازیابی» همان فایل پشتیبان را Import کن تا ستاره‌ها و یادآورها برگردند.",
          "از آن به بعد به‌روزرسانی‌ها دوباره مثل قبل روی هم نصب می‌شوند؛ این حذف و نصب فقط یک‌بار است.",
        ].map((step, index) => (
          <li key={step} className="flex items-start gap-2.5">
            <span
              aria-hidden
              className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-400/15 text-micro font-bold text-sky-200"
            >
              {["۱", "۲", "۳", "۴", "۵", "۶"][index]}
            </span>
            <span className="text-caption leading-relaxed text-copy">{step}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
