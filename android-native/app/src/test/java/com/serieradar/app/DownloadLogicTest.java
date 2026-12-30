package com.serieradar.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Pure-logic guards for offline downloads (no Android runtime needed). */
public class DownloadLogicTest {

    @Test
    public void filenameIsSanitizedKeepingPersianAndExtension() {
        assertEquals("فیلم من 2024.mkv",
                DownloadLogic.sanitizeFilename("فیلم من: 2024.mkv", "x"));
        assertEquals("movie.mp4",
                DownloadLogic.sanitizeFilename("../../movie.mp4", "x"));
        assertEquals("c.mkv",
                DownloadLogic.sanitizeFilename("a/b\\c.mkv", "x"));
        assertEquals("Dune Part Two.mkv",
                DownloadLogic.sanitizeFilename("", "Dune: Part Two"));
        assertEquals("video.mkv", DownloadLogic.sanitizeFilename(null, null));
        assertEquals("stream.mkv",
                DownloadLogic.sanitizeFilename("stream", "x"));
        assertTrue(DownloadLogic.sanitizeFilename(
                "x".repeat(300) + ".mkv", "x").length() <= 180);
    }

    @Test
    public void subtitleSitsNextToVideoWithSameBase() {
        assertEquals("Film.2024.fa.srt",
                DownloadLogic.subtitleFilenameFor("Film.2024.mkv"));
        assertEquals("فیلم.fa.srt",
                DownloadLogic.subtitleFilenameFor("فیلم.mp4"));
    }

    @Test
    public void progressHandlesUnknownTotal() {
        assertEquals(-1, DownloadLogic.progressPercent(50, 0));
        assertEquals(0, DownloadLogic.progressPercent(0, 100));
        assertEquals(45, DownloadLogic.progressPercent(45, 100));
        assertEquals(100, DownloadLogic.progressPercent(150, 100));
    }

    @Test
    public void rangeHeaderOnlyWhenPartialExists() {
        assertNull(DownloadLogic.rangeHeader(0));
        assertEquals("bytes=1024-", DownloadLogic.rangeHeader(1024));
    }

    @Test
    public void contentRangeParsing() {
        assertEquals(1234, DownloadLogic.parseContentRangeTotal("bytes 100-199/1234"));
        assertEquals(1234, DownloadLogic.parseContentRangeTotal("bytes */1234"));
        assertEquals(-1, DownloadLogic.parseContentRangeTotal("bytes 100-199/*"));
        assertEquals(-1, DownloadLogic.parseContentRangeTotal(null));
        assertEquals(100, DownloadLogic.parseContentRangeStart("bytes 100-199/1234"));
        assertEquals(-1, DownloadLogic.parseContentRangeStart("bytes */1234"));
    }

    @Test
    public void resumeDecisions() {
        // Server continues exactly where the partial file ends.
        assertEquals(DownloadLogic.ResumeAction.APPEND,
                DownloadLogic.resumeAction(100, 206, "bytes 100-199/200", 200));
        // Server continues from the wrong offset: never append blindly.
        assertEquals(DownloadLogic.ResumeAction.RESTART,
                DownloadLogic.resumeAction(100, 206, "bytes 0-199/200", 200));
        // Range ignored, full body sent.
        assertEquals(DownloadLogic.ResumeAction.RESTART,
                DownloadLogic.resumeAction(100, 200, null, 200));
        // Already complete.
        assertEquals(DownloadLogic.ResumeAction.COMPLETE,
                DownloadLogic.resumeAction(200, 416, "bytes */200", 200));
        // Partial larger than the real file: start over.
        assertEquals(DownloadLogic.ResumeAction.RESTART,
                DownloadLogic.resumeAction(300, 416, "bytes */200", 200));
        // Server error keeps the partial for a later retry.
        assertEquals(DownloadLogic.ResumeAction.FAIL,
                DownloadLogic.resumeAction(100, 503, null, 200));
        assertEquals(DownloadLogic.ResumeAction.APPEND,
                DownloadLogic.resumeAction(0, 206, "bytes 0-199/200", 200));
    }

    @Test
    public void duplicateBlockingStatuses() {
        assertTrue(DownloadLogic.blocksDuplicate(DownloadLogic.STATUS_DOWNLOADING));
        assertTrue(DownloadLogic.blocksDuplicate(DownloadLogic.STATUS_QUEUED));
        assertTrue(DownloadLogic.blocksDuplicate(DownloadLogic.STATUS_PAUSED));
        assertTrue(DownloadLogic.blocksDuplicate(DownloadLogic.STATUS_COMPLETED));
        assertFalse(DownloadLogic.blocksDuplicate(DownloadLogic.STATUS_FAILED));
        assertFalse(DownloadLogic.blocksDuplicate(DownloadLogic.STATUS_MISSING));
    }

    @Test
    public void titleIsBoundedAndControlFree() {
        assertEquals("بدون عنوان", DownloadLogic.sanitizeTitle(null));
        assertEquals("a b", DownloadLogic.sanitizeTitle("ab"));
        assertTrue(DownloadLogic.sanitizeTitle("x".repeat(300)).length() <= 200);
    }

    @Test
    public void queueOrderAppendsAtEnd() {
        assertEquals(1L, DownloadLogic.nextQueueOrder(null));
        assertEquals(1L, DownloadLogic.nextQueueOrder(new long[0]));
        assertEquals(6L, DownloadLogic.nextQueueOrder(new long[]{3, 5, 1}));
    }

    @Test
    public void queueComparatorRanksActiveThenQueuedByOrder() {
        // Downloading before queued, queued before paused/completed.
        assertTrue(DownloadLogic.compareQueue("downloading", 9, 1,
                "queued", 1, 2) < 0);
        assertTrue(DownloadLogic.compareQueue("queued", 1, 1,
                "paused", 0, 9) < 0);
        assertTrue(DownloadLogic.compareQueue("paused", 0, 1,
                "completed", 0, 9) < 0);
        // Inside the queue the persisted order wins over creation time.
        assertTrue(DownloadLogic.compareQueue("queued", 2, 100,
                "queued", 3, 1) < 0);
        assertTrue(DownloadLogic.compareQueue("queued", 3, 1,
                "queued", 2, 100) > 0);
        // Completed: newest first.
        assertTrue(DownloadLogic.compareQueue("completed", 0, 100,
                "completed", 0, 1) < 0);
    }
}
