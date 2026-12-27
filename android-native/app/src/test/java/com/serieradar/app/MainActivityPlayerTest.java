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
