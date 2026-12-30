# وضعیت امضا و چرخش کلید Series Radar

> بررسی v1.28.0 (۲۰۲۶-۱۲-۳۰): مهاجرت از کلید debug **قبلاً انجام شده است**.
> همهٔ APKهای منتشرشده (از جمله v1.27.0 روی سرور و GitHub) با کلید خصوصی
> «Series Radar Release» امضا شده‌اند و درجا روی هم نصب می‌شوند. در این مرحله
> یک کلید خصوصی تازه هم به‌عنوان نامزد چرخش/جایگزین آماده شد، ولی استفاده
> نشده و نیازی به مهاجرت فوری نیست.

## وضعیت فعلی (تأییدشده با apksigner)

| مورد | مقدار |
|---|---|
| گواهی امضای فعلی | `CN=Series Radar Release, O=Hajsharifi, C=IR` |
| اثر انگشت SHA-256 | `835b0667cd4cfff13b40c94df41247b6ad5416d56e0226d3d99644b38618f352` |
| محل کلید فعلی | فقط GitHub Actions secrets ‏(`SERIES_RADAR_KEYSTORE_BASE64` و پسوردها)؛ روی سرور نیست |
| `debug.keystore` ریپو | برای release استفاده نمی‌شود؛ بیلد release بدون کلید خصوصی عمداً fail می‌شود (`build.gradle.kts`) و workflow انتشار هم بدون secret خطا می‌دهد |

پیامد عملی: APK release را فقط GitHub Actions (با push/tag تأییدشده) می‌تواند
با امضای فعلی بسازد، یا بیلد محلی وقتی فایل کلید فعلی و پسوردش را آرش خودش
روی سرور بگذارد. APKای که با debug یا کلید تازه امضا شود روی نسخهٔ نصب‌شده
نصب نمی‌شود.

## کلید تازهٔ آماده‌شده در v1.28.0

| مورد | مقدار |
|---|---|
| فایل keystore | `/root/.android-keys/series-radar-release.jks` (فقط روی سرور، mode 600) |
| فایل پسورد | `/root/.android-keys/series-radar-release.pass` (mode 600، هرگز در چت/گیت) |
| alias | `series-radar` |
| نوع | RSA 4096، اعتبار ۱۰۰۰۰ روز، PKCS12 |
| اثر انگشت SHA-256 گواهی | `f0b58849130b01090f355d34c33ba683216fb0480bd9e0e3e3f83bc1eb8e90a6` |

این کلید فقط وقتی لازم می‌شود که کلید فعلی گم/افشا شود یا آرش چرخش کلید
بخواهد. از هر دو فایل باید پشتیبان رمزگذاری‌شده بیرون از سرور گرفته شود.

## هزینهٔ چرخش کلید (اگر روزی انجام شود)

اندروید APK با امضای متفاوت را روی نسخهٔ قبلی نصب نمی‌کند. پس در نسخهٔ
چرخش، هر کاربر یک‌بار باید: از اپ پشتیبان بگیرد، APK جدید را دانلود کند،
نسخهٔ قبلی را حذف کند، APK جدید را نصب کند و پشتیبان را Import کند.
همین راهنما داخل اپ هست: تنظیمات ← «نصب دستی هنگام تغییر کلید امضا».
بعد از چرخش، به‌روزرسانی‌ها دوباره درجا نصب می‌شوند و برگشت به کلید قبلی
ممکن نیست مگر با حذف/نصب دوبارهٔ دیگر.

## مراحل چرخش (فقط با تصمیم صریح آرش)

1. GitHub secrets با کلید تازه به‌روز شوند (مقادیر را آرش خودش وارد می‌کند):
   `SERIES_RADAR_KEYSTORE_BASE64`، `SERIES_RADAR_KEYSTORE_PASSWORD`،
   `SERIES_RADAR_KEY_ALIAS` ‏(= `series-radar`)، `SERIES_RADAR_KEY_PASSWORD`
   و `SERIES_RADAR_CERT_SHA256` ‏(= اثر انگشت کلید تازه در جدول بالا).
2. نسخهٔ چرخش با `versionCode` بزرگ‌تر ساخته و در CHANGELOG صریحاً
   «تغییر کلید امضا — نصب دستی یک‌باره» اعلام شود.
3. بیلد محلی سرور با متغیرهای محیطی امضا شود (پسورد از فایل خوانده می‌شود):

   ```bash
   export SERIES_RADAR_KEYSTORE=/root/.android-keys/series-radar-release.jks
   export SERIES_RADAR_KEY_ALIAS=series-radar
   export SERIES_RADAR_KEYSTORE_PASSWORD="$(cat /root/.android-keys/series-radar-release.pass)"
   export SERIES_RADAR_KEY_PASSWORD="$SERIES_RADAR_KEYSTORE_PASSWORD"
   ```

4. قبل از انتشار، signer با `apksigner verify --print-certs` با گواهی کلید
   تازه مقایسه شود.
5. لینک دانلود مستقیم HTTPS و راهنمای نصب دستی هم‌زمان اعلام شود.
