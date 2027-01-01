package com.serieradar.app;

import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Pure logic for the internal (Media3) player: subtitle timing shifts,
 * resume/finished decisions, media-key sanitizing and speed snapping.
 * No Android imports, so every rule is unit-testable on the JVM.
 */
final class PlayerLogic {

    private PlayerLogic() {
    }

    /** Speeds offered by the player's speed button, slowest first. */
    static final float[] SPEEDS = {0.5f, 0.75f, 1.0f, 1.25f, 1.5f, 1.75f, 2.0f};

    /** Subtitle offset bounds: beyond ±30s the subtitle is simply wrong. */
    static final long MAX_SUBTITLE_OFFSET_MS = 30_000L;

    // One SRT timing line: "00:01:02,500 --> 00:01:04,000" (dot separator and
    // a missing hour part are tolerated; trailing position metadata after the
    // end time is preserved).
    private static final Pattern TIMING_LINE = Pattern.compile(
            "^(\\s*)(?:(\\d{1,3}):)?([0-5]?\\d):([0-5]?\\d)[,.](\\d{1,3})"
                    + "(\\s*-->\\s*)"
                    + "(?:(\\d{1,3}):)?([0-5]?\\d):([0-5]?\\d)[,.](\\d{1,3})"
                    + "(.*)$");

    /**
     * Shifts every cue timing in an SRT document by {@code offsetMs}
     * (positive = subtitles appear later). Times clamp at zero; cue text,
     * numbering and blank lines are preserved byte-for-byte. A null/empty
     * document or a zero offset returns the input ("" for null).
     */
    static String shiftSrt(String srt, long offsetMs) {
        if (srt == null) return "";
        if (offsetMs == 0 || srt.isEmpty()) return srt;
        long offset = Math.max(-MAX_SUBTITLE_OFFSET_MS,
                Math.min(MAX_SUBTITLE_OFFSET_MS, offsetMs));
        String[] lines = srt.split("\n", -1);
        StringBuilder out = new StringBuilder(srt.length() + 64);
        for (int i = 0; i < lines.length; i++) {
            if (i > 0) out.append('\n');
            out.append(shiftLine(lines[i], offset));
        }
        return out.toString();
    }

    private static String shiftLine(String line, long offsetMs) {
        boolean crlf = line.endsWith("\r");
        String body = crlf ? line.substring(0, line.length() - 1) : line;
        Matcher matcher = TIMING_LINE.matcher(body);
        if (!matcher.matches()) return line;
        long start = toMs(matcher.group(2), matcher.group(3), matcher.group(4), matcher.group(5));
        long end = toMs(matcher.group(7), matcher.group(8), matcher.group(9), matcher.group(10));
        long shiftedStart = Math.max(0L, start + offsetMs);
        long shiftedEnd = Math.max(shiftedStart, end + offsetMs);
        return matcher.group(1)
                + formatMs(shiftedStart)
                + matcher.group(6)
                + formatMs(shiftedEnd)
                + matcher.group(11)
                + (crlf ? "\r" : "");
    }

    private static long toMs(String hours, String minutes, String seconds, String millis) {
        long h = hours == null ? 0 : Long.parseLong(hours);
        long m = Long.parseLong(minutes);
        long s = Long.parseLong(seconds);
        String padded = (millis + "000").substring(0, 3);
        return ((h * 60 + m) * 60 + s) * 1000 + Long.parseLong(padded);
    }

    private static String formatMs(long ms) {
        long totalSeconds = ms / 1000;
        long millis = ms % 1000;
        long seconds = totalSeconds % 60;
        long minutes = (totalSeconds / 60) % 60;
        long hours = totalSeconds / 3600;
        return String.format(Locale.ROOT, "%02d:%02d:%02d,%03d",
                hours, minutes, seconds, millis);
    }

    /** A title counts as finished inside its last minute (credits). */
    static final long FINISHED_REMAINING_MS = 60_000L;

    /** Never seek into the final second; players end instead of resuming. */
    static final long SEEK_END_CAP_MS = 1_000L;

    /**
     * True when the viewer effectively finished the title (DarkNama
     * pattern, issue #32): at least 95% watched, or at most 60 seconds
     * remaining. The 60-second rule only applies to titles longer than
     * two minutes, so a short clip is not "finished" halfway through;
     * the 95% rule still governs those.
     */
    static boolean isFinished(long positionMs, long durationMs) {
        if (durationMs <= 0 || positionMs < 0) return false;
        if (positionMs >= (long) (durationMs * 0.95)) return true;
        return durationMs > 2 * FINISHED_REMAINING_MS
                && durationMs - positionMs <= FINISHED_REMAINING_MS;
    }

    /**
     * Where playback should resume: the saved position only when it is a
     * real mid-title point (past the opening seconds, not finished).
     * Anything else starts from the beginning. The result is capped one
     * second before the end so a resume seek never lands on the credits
     * edge that immediately ends playback.
     */
    static long resumePositionMs(long savedMs, long durationMs) {
        if (savedMs <= 10_000L) return 0L;
        if (isFinished(savedMs, durationMs)) return 0L;
        return clampSeekTargetMs(savedMs, durationMs);
    }

    /** Clamps a seek target to [0, duration - 1s] (no cap if unknown). */
    static long clampSeekTargetMs(long targetMs, long durationMs) {
        long target = Math.max(0L, targetMs);
        if (durationMs > SEEK_END_CAP_MS) {
            target = Math.min(target, durationMs - SEEK_END_CAP_MS);
        }
        return target;
    }

    /**
     * Media keys come from the web UI (e.g. "tv:123:s1e2", "movie:456",
     * "download:<id>"); keep only a safe alphabet so a key can never act as
     * a path or break the progress store.
     */
    static String sanitizeMediaKey(String key) {
        if (key == null) return "";
        String clean = key.replaceAll("[^A-Za-z0-9:._-]", "");
        if (clean.length() > 120) clean = clean.substring(0, 120);
        return clean;
    }

    /** Snaps an arbitrary speed to the nearest offered step. */
    static float clampSpeed(float speed) {
        float best = 1.0f;
        float bestDiff = Float.MAX_VALUE;
        for (float candidate : SPEEDS) {
            float diff = Math.abs(candidate - speed);
            if (diff < bestDiff) {
                bestDiff = diff;
                best = candidate;
            }
        }
        return best;
    }

    /** Next speed in the cycle (wraps from 2x back to 0.5x). */
    static float nextSpeed(float speed) {
        float current = clampSpeed(speed);
        for (int i = 0; i < SPEEDS.length; i++) {
            if (SPEEDS[i] == current) return SPEEDS[(i + 1) % SPEEDS.length];
        }
        return 1.0f;
    }

    /** Persian label for a speed, e.g. «۱٫۵×» (digits localized by caller). */
    static String speedLabel(float speed) {
        float snapped = clampSpeed(speed);
        if (snapped == Math.floor(snapped)) {
            return String.format(Locale.ROOT, "%.0f×", snapped);
        }
        String text = String.format(Locale.ROOT, "%.2f", snapped)
                .replaceAll("0+$", "").replaceAll("\\.$", "");
        return text + "×";
    }

    /** Persian digits for player chrome (times, offsets, speeds). */
    static String toPersianDigits(String text) {
        if (text == null) return "";
        StringBuilder out = new StringBuilder(text.length());
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c >= '0' && c <= '9') out.append((char) ('۰' + (c - '0')));
            else if (c == '.') out.append('٫');
            else out.append(c);
        }
        return out.toString();
    }

    /** «۱:۰۲:۰۳» / «۰۲:۰۳» clock label for the seek bar area. */
    static String formatClockFa(long ms) {
        if (ms < 0) ms = 0;
        long totalSeconds = ms / 1000;
        long seconds = totalSeconds % 60;
        long minutes = (totalSeconds / 60) % 60;
        long hours = totalSeconds / 3600;
        String text = hours > 0
                ? String.format(Locale.ROOT, "%d:%02d:%02d", hours, minutes, seconds)
                : String.format(Locale.ROOT, "%02d:%02d", minutes, seconds);
        return toPersianDigits(text);
    }

    /** Subtitle text sizes (fraction of player height), smallest first. */
    static final float[] SUBTITLE_FONT_SIZES = {0.04f, 0.055f, 0.07f, 0.085f};

    /** Snaps an arbitrary subtitle size to the nearest offered step. */
    static float clampSubtitleFontSize(float size) {
        float best = SUBTITLE_FONT_SIZES[1];
        float bestDiff = Float.MAX_VALUE;
        for (float candidate : SUBTITLE_FONT_SIZES) {
            float diff = Math.abs(candidate - size);
            if (diff < bestDiff) {
                bestDiff = diff;
                best = candidate;
            }
        }
        return best;
    }

    /** Next subtitle size in the cycle (wraps from largest to smallest). */
    static float nextSubtitleFontSize(float size) {
        float current = clampSubtitleFontSize(size);
        for (int i = 0; i < SUBTITLE_FONT_SIZES.length; i++) {
            if (SUBTITLE_FONT_SIZES[i] == current) {
                return SUBTITLE_FONT_SIZES[(i + 1) % SUBTITLE_FONT_SIZES.length];
            }
        }
        return SUBTITLE_FONT_SIZES[1];
    }

    /** Persian label for a subtitle size step («ریز/معمولی/درشت/خیلی درشت»). */
    static String subtitleFontSizeLabelFa(float size) {
        float snapped = clampSubtitleFontSize(size);
        if (snapped == SUBTITLE_FONT_SIZES[0]) return "ریز";
        if (snapped == SUBTITLE_FONT_SIZES[1]) return "معمولی";
        if (snapped == SUBTITLE_FONT_SIZES[2]) return "درشت";
        return "خیلی درشت";
    }

    /** Autoplay-next countdown length; long enough to cancel comfortably. */
    static final int NEXT_EPISODE_COUNTDOWN_SECONDS = 10;

    /**
     * Whether the ended episode should roll into the next one: only when
     * a real next file was resolved by the web layer and the viewer did
     * not cancel during the countdown.
     */
    static boolean shouldAutoplayNext(boolean hasNextFile, boolean cancelled) {
        return hasNextFile && !cancelled;
    }

    // ------------------------------------------------- playback error retry
    // Classified bounded retry (DarkNama pattern, issue #32): at most two
    // automatic retries, only for transient network/timeout failures and
    // HTTP 408/429/5xx, resuming from the same position. A dead link
    // (404 / file-not-found), a decoder failure or an unsupported format
    // will not heal by retrying, so those surface immediately with a
    // Persian message matched to the error class.

    static final int ERROR_CLASS_NETWORK = 1;
    static final int ERROR_CLASS_HTTP_TRANSIENT = 2;
    static final int ERROR_CLASS_NOT_FOUND = 3;
    static final int ERROR_CLASS_DECODE = 4;
    static final int ERROR_CLASS_FORMAT = 5;
    static final int ERROR_CLASS_OTHER = 6;

    /** Maximum automatic retries before the error overlay is shown. */
    static final int MAX_AUTO_RETRIES = 2;

    // Media3 PlaybackException error-code ranges (compile-time constants
    // mirrored here so this class stays free of Android/Media3 imports):
    // IO 2000-2999, parsing 3000-3999, decoding 4000-4999.
    private static final int ERR_IO_NETWORK_FAILED = 2001;
    private static final int ERR_IO_NETWORK_TIMEOUT = 2002;
    private static final int ERR_IO_BAD_HTTP_STATUS = 2004;
    private static final int ERR_IO_FILE_NOT_FOUND = 2005;

    /**
     * Classifies a Media3 playback error. {@code httpStatusCode} is the
     * HTTP status behind a bad-status error, or 0 when unknown.
     */
    static int classifyPlaybackError(int errorCode, int httpStatusCode) {
        if (errorCode == ERR_IO_NETWORK_FAILED
                || errorCode == ERR_IO_NETWORK_TIMEOUT) {
            return ERROR_CLASS_NETWORK;
        }
        if (errorCode == ERR_IO_BAD_HTTP_STATUS) {
            if (httpStatusCode == 404 || httpStatusCode == 410) {
                return ERROR_CLASS_NOT_FOUND;
            }
            if (httpStatusCode == 408 || httpStatusCode == 429
                    || (httpStatusCode >= 500 && httpStatusCode <= 599)) {
                return ERROR_CLASS_HTTP_TRANSIENT;
            }
            // Other 4xx (403/401/...) and unknown statuses do not heal.
            return ERROR_CLASS_OTHER;
        }
        if (errorCode == ERR_IO_FILE_NOT_FOUND) {
            return ERROR_CLASS_NOT_FOUND;
        }
        if (errorCode >= 4000 && errorCode <= 4999) {
            return ERROR_CLASS_DECODE;
        }
        if (errorCode >= 3000 && errorCode <= 3999) {
            return ERROR_CLASS_FORMAT;
        }
        return ERROR_CLASS_OTHER;
    }

    /** Only transient network / HTTP failures are worth an auto-retry. */
    static boolean isRetryableErrorClass(int errorClass) {
        return errorClass == ERROR_CLASS_NETWORK
                || errorClass == ERROR_CLASS_HTTP_TRANSIENT;
    }

    /** Increasing delay before retry attempt 1, 2, ... (1-based). */
    static long retryDelayMs(int attempt) {
        if (attempt <= 1) return 2_000L;
        return 5_000L;
    }

    /** Persian error message matched to the error class. */
    static String playbackErrorMessageFa(int errorClass) {
        switch (errorClass) {
            case ERROR_CLASS_NETWORK:
                return "اتصال به فایل قطع شد. اینترنت گوشی را بررسی کنید و "
                        + "دوباره تلاش کنید؛ یا همین فایل را با MX Player باز کنید.";
            case ERROR_CLASS_HTTP_TRANSIENT:
                return "سرور فایل موقتاً جواب نمی‌دهد یا شلوغ است. چند لحظه "
                        + "دیگر دوباره تلاش کنید؛ یا همین فایل را با MX Player باز کنید.";
            case ERROR_CLASS_NOT_FOUND:
                return "این فایل روی سرور پیدا نشد؛ احتمالاً لینک پخش منقضی "
                        + "شده است. به صفحهٔ عنوان برگردید و فایل را دوباره "
                        + "انتخاب کنید تا لینک تازه ساخته شود.";
            case ERROR_CLASS_DECODE:
                return "پخش داخلی این فایل را روی گوشی شما نمی‌تواند باز کند "
                        + "(کدک‌هایی مثل HEVC یا صدای AC3/DTS به گوشی بستگی دارند). "
                        + "همین فایل و زیرنویس فارسی را با MX Player باز کنید.";
            case ERROR_CLASS_FORMAT:
                return "قالب این فایل برای پخش داخلی پشتیبانی نمی‌شود. "
                        + "همین فایل و زیرنویس فارسی را با MX Player باز کنید.";
            default:
                return "پخش داخلی ناموفق بود. دوباره تلاش کنید یا همین فایل "
                        + "و زیرنویس فارسی را با MX Player باز کنید.";
        }
    }

    /**
     * Referer header for stream requests: the stream URL's own origin
     * (scheme://host[:port]/), which file hosts that check Referer
     * expect. Returns null for non-HTTP or unparsable URLs so no bogus
     * header is sent. Applied through the shared HTTP data-source
     * factory, so HLS segments and cross-protocol redirects carry the
     * same User-Agent/Referer as the playlist request.
     */
    static String streamReferer(String url) {
        if (url == null) return null;
        String trimmed = url.trim();
        int schemeEnd = trimmed.indexOf("://");
        if (schemeEnd <= 0) return null;
        String scheme = trimmed.substring(0, schemeEnd).toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) return null;
        String rest = trimmed.substring(schemeEnd + 3);
        int pathStart = rest.indexOf('/');
        String authority = pathStart >= 0 ? rest.substring(0, pathStart) : rest;
        int queryStart = authority.indexOf('?');
        if (queryStart >= 0) authority = authority.substring(0, queryStart);
        int userInfo = authority.lastIndexOf('@');
        if (userInfo >= 0) authority = authority.substring(userInfo + 1);
        if (authority.isEmpty() || authority.contains(" ")) return null;
        return scheme + "://" + authority + "/";
    }
}
