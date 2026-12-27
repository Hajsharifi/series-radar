package com.serieradar.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Pure-logic guards for the MX Player handoff (no Android runtime needed). */
public class MainActivityPlayerTest {

    @Test
    public void acceptsPlainHttpVideoUrls() {
        assertTrue(MainActivity.isHttpVideoUrl("https://host.example/movie.mkv"));
        assertTrue(MainActivity.isHttpVideoUrl("http://host.example/movie.mp4?token=abc"));
    }

    @Test
    public void rejectsNonHttpAndCredentialedUrls() {
        assertFalse(MainActivity.isHttpVideoUrl("magnet:?xt=urn:btih:abc"));
        assertFalse(MainActivity.isHttpVideoUrl("file:///sdcard/movie.mkv"));
        assertFalse(MainActivity.isHttpVideoUrl("https://user:pass@host.example/movie.mkv"));
        assertFalse(MainActivity.isHttpVideoUrl("https:///movie.mkv"));
        assertFalse(MainActivity.isHttpVideoUrl(null));
        assertFalse(MainActivity.isHttpVideoUrl(""));
    }

    @Test
    public void subtitleNameIsSanitizedAndBounded() {
        assertEquals("فارسی", MainActivity.sanitizeSubtitleName("فارسی"));
        assertEquals("فارسی", MainActivity.sanitizeSubtitleName(null));
        assertEquals("فارسی", MainActivity.sanitizeSubtitleName("  "));
        assertEquals("a b", MainActivity.sanitizeSubtitleName("a\u0001b"));
        assertTrue(MainActivity.sanitizeSubtitleName("x".repeat(100)).length() <= 60);
    }

    @Test
    public void subtitleFileNameAlwaysEndsInSrt() {
        assertEquals("فارسی.srt", MainActivity.subtitleFileName("فارسی"));
        assertEquals("فارسی.srt", MainActivity.subtitleFileName(null));
        assertEquals("Persian.srt", MainActivity.subtitleFileName("Persian.srt"));
        assertEquals("a-b.srt", MainActivity.subtitleFileName("a/b"));
    }

    @Test
    public void subtitleUrlUsesSameHttpGuardAsVideo() {
        assertTrue(MainActivity.isHttpVideoUrl(
                "https://radar.example/api/subtitles/file.srt?type=movie&sub=os%3A1"));
        assertFalse(MainActivity.isHttpVideoUrl("file:///sdcard/fa.srt"));
    }

    @Test
    public void mimeTypeComesFromExtensionIgnoringQuery() {
        assertEquals("video/x-matroska",
                MainActivity.videoMimeTypeForUrl("https://h.example/a.MKV?x=1"));
        assertEquals("video/mp4",
                MainActivity.videoMimeTypeForUrl("https://h.example/a.mp4"));
        assertEquals("video/*",
                MainActivity.videoMimeTypeForUrl("https://h.example/stream"));
        assertEquals("video/*", MainActivity.videoMimeTypeForUrl(null));
    }
}
