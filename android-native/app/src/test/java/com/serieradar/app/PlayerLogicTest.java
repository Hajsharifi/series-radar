package com.serieradar.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Pure-logic guards for the internal player (no Android runtime needed). */
public class PlayerLogicTest {

    private static final String SRT =
            "1\n"
                    + "00:00:01,000 --> 00:00:03,500\n"
                    + "سلام دنیا\n"
                    + "\n"
                    + "2\n"
                    + "00:01:02,250 --> 00:01:04,000\n"
                    + "خط دوم\n"
                    + "با ادامه\n";

    @Test
    public void shiftsSubtitleTimingsLater() {
        String shifted = PlayerLogic.shiftSrt(SRT, 1500);
        assertTrue(shifted.contains("00:00:02,500 --> 00:00:05,000"));
        assertTrue(shifted.contains("00:01:03,750 --> 00:01:05,500"));
        assertTrue(shifted.contains("سلام دنیا"));
        assertTrue(shifted.contains("با ادامه"));
    }

    @Test
    public void shiftsSubtitleTimingsEarlierAndClampsAtZero() {
        String shifted = PlayerLogic.shiftSrt(SRT, -2000);
        assertTrue(shifted.contains("00:00:00,000 --> 00:00:01,500"));
        assertTrue(shifted.contains("00:01:00,250 --> 00:01:02,000"));
    }

    @Test
    public void zeroOffsetAndNullAreSafe() {
        assertEquals(SRT, PlayerLogic.shiftSrt(SRT, 0));
        assertEquals("", PlayerLogic.shiftSrt(null, 1000));
        assertEquals("", PlayerLogic.shiftSrt("", 1000));
    }

    @Test
    public void toleratesDotSeparatorAndMissingHours() {
        String shifted = PlayerLogic.shiftSrt(
                "1\n01:02.500 --> 01:04.000\nمتن\n", 500);
        assertTrue(shifted.contains("00:01:03,000 --> 00:01:04,500"));
    }

    @Test
    public void doesNotTouchCueTextThatLooksLikeNumbers() {
        String srt = "1\n00:00:10,000 --> 00:00:12,000\nساعت 12:30 بود\n";
        String shifted = PlayerLogic.shiftSrt(srt, 1000);
        assertTrue(shifted.contains("00:00:11,000 --> 00:00:13,000"));
        assertTrue(shifted.contains("ساعت 12:30 بود"));
    }

    @Test
    public void offsetIsBounded() {
        String shifted = PlayerLogic.shiftSrt(SRT, 999_999);
        // Clamped to +30s, not +999s.
        assertTrue(shifted.contains("00:00:31,000 --> 00:00:33,500"));
    }

    @Test
    public void resumeOnlyForRealMidTitlePositions() {
        assertEquals(0, PlayerLogic.resumePositionMs(0, 3_600_000));
        assertEquals(0, PlayerLogic.resumePositionMs(5_000, 3_600_000));
        assertEquals(600_000, PlayerLogic.resumePositionMs(600_000, 3_600_000));
        // Effectively finished: start over.
        assertEquals(0, PlayerLogic.resumePositionMs(3_590_000, 3_600_000));
        assertEquals(0, PlayerLogic.resumePositionMs(3_500_000, 3_600_000));
        // Unknown duration: trust a mid-title saved point.
        assertEquals(600_000, PlayerLogic.resumePositionMs(600_000, 0));
    }

    @Test
    public void finishedDetection() {
        assertTrue(PlayerLogic.isFinished(3_598_000, 3_600_000));
        assertTrue(PlayerLogic.isFinished(3_450_000, 3_600_000));
        assertFalse(PlayerLogic.isFinished(600_000, 3_600_000));
        assertFalse(PlayerLogic.isFinished(600_000, 0));
        assertFalse(PlayerLogic.isFinished(-1, 3_600_000));
    }

    @Test
    public void finishedAtSixtySecondsRemaining() {
        // Issue #32: finished = 95% watched OR 60s remaining. For a
        // 10-minute title 95% is 30s remaining, so the 60s rule bites
        // first: exactly 60s left is finished, 61s left is not.
        assertTrue(PlayerLogic.isFinished(540_000, 600_000));
        assertFalse(PlayerLogic.isFinished(539_000, 600_000));
        assertEquals(0, PlayerLogic.resumePositionMs(540_000, 600_000));
        assertEquals(539_000, PlayerLogic.resumePositionMs(539_000, 600_000));
        // Short clip: the 60s rule must not finish it halfway; 95% rules.
        assertFalse(PlayerLogic.isFinished(35_000, 90_000));
        assertTrue(PlayerLogic.isFinished(86_000, 90_000));
    }

    @Test
    public void seekTargetCappedOneSecondBeforeEnd() {
        assertEquals(599_000, PlayerLogic.clampSeekTargetMs(600_000, 600_000));
        assertEquals(599_000, PlayerLogic.clampSeekTargetMs(999_000, 600_000));
        assertEquals(0, PlayerLogic.clampSeekTargetMs(-5_000, 600_000));
        assertEquals(123_000, PlayerLogic.clampSeekTargetMs(123_000, 600_000));
        // Unknown duration: no cap, only the zero floor.
        assertEquals(123_000, PlayerLogic.clampSeekTargetMs(123_000, 0));
    }

    @Test
    public void onlyTransientErrorsRetry() {
        // Network / timeout retry.
        assertEquals(PlayerLogic.ERROR_CLASS_NETWORK,
                PlayerLogic.classifyPlaybackError(2001, 0));
        assertEquals(PlayerLogic.ERROR_CLASS_NETWORK,
                PlayerLogic.classifyPlaybackError(2002, 0));
        // HTTP 408/429/5xx retry; 404/410 and other 4xx never do.
        assertEquals(PlayerLogic.ERROR_CLASS_HTTP_TRANSIENT,
                PlayerLogic.classifyPlaybackError(2004, 408));
        assertEquals(PlayerLogic.ERROR_CLASS_HTTP_TRANSIENT,
                PlayerLogic.classifyPlaybackError(2004, 429));
        assertEquals(PlayerLogic.ERROR_CLASS_HTTP_TRANSIENT,
                PlayerLogic.classifyPlaybackError(2004, 500));
        assertEquals(PlayerLogic.ERROR_CLASS_HTTP_TRANSIENT,
                PlayerLogic.classifyPlaybackError(2004, 503));
        assertEquals(PlayerLogic.ERROR_CLASS_NOT_FOUND,
                PlayerLogic.classifyPlaybackError(2004, 404));
        assertEquals(PlayerLogic.ERROR_CLASS_NOT_FOUND,
                PlayerLogic.classifyPlaybackError(2005, 0));
        assertEquals(PlayerLogic.ERROR_CLASS_OTHER,
                PlayerLogic.classifyPlaybackError(2004, 403));
        assertEquals(PlayerLogic.ERROR_CLASS_OTHER,
                PlayerLogic.classifyPlaybackError(2004, 0));
        // Decode (4xxx) and parsing/format (3xxx) never retry.
        assertEquals(PlayerLogic.ERROR_CLASS_DECODE,
                PlayerLogic.classifyPlaybackError(4003, 0));
        assertEquals(PlayerLogic.ERROR_CLASS_FORMAT,
                PlayerLogic.classifyPlaybackError(3003, 0));
        assertTrue(PlayerLogic.isRetryableErrorClass(
                PlayerLogic.ERROR_CLASS_NETWORK));
        assertTrue(PlayerLogic.isRetryableErrorClass(
                PlayerLogic.ERROR_CLASS_HTTP_TRANSIENT));
        assertFalse(PlayerLogic.isRetryableErrorClass(
                PlayerLogic.ERROR_CLASS_NOT_FOUND));
        assertFalse(PlayerLogic.isRetryableErrorClass(
                PlayerLogic.ERROR_CLASS_DECODE));
        assertFalse(PlayerLogic.isRetryableErrorClass(
                PlayerLogic.ERROR_CLASS_FORMAT));
        assertFalse(PlayerLogic.isRetryableErrorClass(
                PlayerLogic.ERROR_CLASS_OTHER));
    }

    @Test
    public void retryBudgetAndIncreasingDelay() {
        assertEquals(2, PlayerLogic.MAX_AUTO_RETRIES);
        assertTrue(PlayerLogic.retryDelayMs(2) > PlayerLogic.retryDelayMs(1));
        // Every class has its own Persian message; none is empty.
        for (int cls = 1; cls <= 6; cls++) {
            assertFalse(PlayerLogic.playbackErrorMessageFa(cls).isEmpty());
        }
        assertFalse(PlayerLogic.playbackErrorMessageFa(
                PlayerLogic.ERROR_CLASS_NOT_FOUND).equals(
                PlayerLogic.playbackErrorMessageFa(
                        PlayerLogic.ERROR_CLASS_NETWORK)));
    }

    @Test
    public void streamRefererIsUrlOrigin() {
        assertEquals("https://cdn.example.com/",
                PlayerLogic.streamReferer(
                        "https://cdn.example.com/movie/file.mkv?token=x"));
        assertEquals("http://host.example:8080/",
                PlayerLogic.streamReferer("http://host.example:8080/a/b.m3u8"));
        assertEquals("https://cdn.example.com/",
                PlayerLogic.streamReferer("https://user@cdn.example.com/f.mkv"));
        assertEquals(null, PlayerLogic.streamReferer("file:///sdcard/a.mkv"));
        assertEquals(null, PlayerLogic.streamReferer(""));
        assertEquals(null, PlayerLogic.streamReferer(null));
        assertEquals(null, PlayerLogic.streamReferer("not a url"));
    }

    @Test
    public void mediaKeyIsSanitized() {
        assertEquals("tv:123:s1e2", PlayerLogic.sanitizeMediaKey("tv:123:s1e2"));
        assertEquals("movie:456", PlayerLogic.sanitizeMediaKey("movie:456"));
        assertEquals("downloadabc", PlayerLogic.sanitizeMediaKey("download/abc"));
        assertEquals("", PlayerLogic.sanitizeMediaKey(null));
        assertFalse(PlayerLogic.sanitizeMediaKey("../../etc/passwd").contains("/"));
        assertTrue(PlayerLogic.sanitizeMediaKey("x".repeat(300)).length() <= 120);
    }

    @Test
    public void speedSnapsAndCycles() {
        assertEquals(1.0f, PlayerLogic.clampSpeed(1.1f), 0.001f);
        assertEquals(1.5f, PlayerLogic.clampSpeed(1.4f), 0.001f);
        assertEquals(2.0f, PlayerLogic.clampSpeed(9f), 0.001f);
        assertEquals(0.5f, PlayerLogic.clampSpeed(0.1f), 0.001f);
        assertEquals(1.25f, PlayerLogic.nextSpeed(1.0f), 0.001f);
        assertEquals(0.5f, PlayerLogic.nextSpeed(2.0f), 0.001f);
    }

    @Test
    public void persianClockAndDigits() {
        assertEquals("۰۲:۰۳", PlayerLogic.formatClockFa(123_000));
        assertEquals("۱:۰۲:۰۳", PlayerLogic.formatClockFa(3_723_000));
        assertEquals("۱٫۵×", PlayerLogic.toPersianDigits(PlayerLogic.speedLabel(1.5f)));
        assertEquals("۲×", PlayerLogic.toPersianDigits(PlayerLogic.speedLabel(2.0f)));
    }

    @Test
    public void subtitleFontSizeSnapsCyclesAndLabels() {
        assertEquals(0.055f, PlayerLogic.clampSubtitleFontSize(0.05f), 0.0001f);
        assertEquals(0.04f, PlayerLogic.clampSubtitleFontSize(0.01f), 0.0001f);
        assertEquals(0.085f, PlayerLogic.clampSubtitleFontSize(0.5f), 0.0001f);
        assertEquals(0.07f, PlayerLogic.nextSubtitleFontSize(0.055f), 0.0001f);
        assertEquals(0.04f, PlayerLogic.nextSubtitleFontSize(0.085f), 0.0001f);
        assertEquals("معمولی", PlayerLogic.subtitleFontSizeLabelFa(0.055f));
        assertEquals("خیلی درشت", PlayerLogic.subtitleFontSizeLabelFa(0.085f));
    }

    @Test
    public void autoplayNextNeedsFileAndNoCancel() {
        assertTrue(PlayerLogic.shouldAutoplayNext(true, false));
        assertFalse(PlayerLogic.shouldAutoplayNext(true, true));
        assertFalse(PlayerLogic.shouldAutoplayNext(false, false));
        assertEquals(10, PlayerLogic.NEXT_EPISODE_COUNTDOWN_SECONDS);
    }
}
