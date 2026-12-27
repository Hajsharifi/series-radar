package com.serieradar.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

/** Pure-logic guards for sharing + deep-link routes (no Android runtime). */
public class MainActivityShareTest {

    @Test
    public void sharePayloadTrimsAndBounds() {
        assertArrayEquals(
                new String[]{"عنوان", "متن اشتراکی"},
                MainActivity.sharePayload("  عنوان  ", "  متن اشتراکی  "));
        assertArrayEquals(
                new String[]{"", "متن"},
                MainActivity.sharePayload(null, "متن"));
        assertNull(MainActivity.sharePayload("عنوان", null));
        assertNull(MainActivity.sharePayload("عنوان", "   "));
        assertNull(MainActivity.sharePayload("عنوان", "x".repeat(12001)));
        String[] capped = MainActivity.sharePayload("t".repeat(300), "متن");
        assertEquals(200, capped[0].length());
    }

    @Test
    public void titleAndEpisodeRoutesAreAccepted() {
        assertEquals("/tv/94997", MainActivity.sanitizeRoute("/tv/94997"));
        assertEquals(
                "/tv/94997?season=2&episode=3&sources=1",
                MainActivity.sanitizeRoute("/tv/94997?season=2&episode=3&sources=1"));
        assertEquals("/movie/603", MainActivity.sanitizeRoute("/movie/603"));
        assertEquals("/favorites", MainActivity.sanitizeRoute("/favorites"));
        assertEquals(
                "/downloads?focus=tv%3A94997",
                MainActivity.sanitizeRoute("/downloads?focus=tv%3A94997"));
    }

    @Test
    public void sharedWatchlistRouteIsPinnedToCodeShape() {
        String route = "/shared?d=SR1.eyJ2IjoxfQ.12345678";
        assertEquals(route, MainActivity.sanitizeRoute(route));
        assertNull(MainActivity.sanitizeRoute("/shared?d=hello"));
        assertNull(MainActivity.sanitizeRoute("/shared?d=SR1.abc.1234567"));
        assertNull(MainActivity.sanitizeRoute("/shared?d=SR1.abc.12345678&x=1"));
        assertNull(MainActivity.sanitizeRoute("/shared"));
    }

    @Test
    public void fragmentShareLinksMapToRoutes() {
        assertEquals(
                "/tv/94997?season=1&episode=2&sources=1",
                MainActivity.routeFromFragment("#/tv/94997?season=1&episode=2&sources=1"));
        assertEquals(
                "/shared?d=SR1.eyJ2IjoxfQ.12345678",
                MainActivity.routeFromFragment("#/shared?d=SR1.eyJ2IjoxfQ.12345678"));
        assertNull(MainActivity.routeFromFragment("#/admin"));
        assertNull(MainActivity.routeFromFragment(null));
        assertNull(MainActivity.routeFromFragment(""));
    }

    @Test
    public void scriptAndUnknownRoutesAreRejected() {
        assertNull(MainActivity.sanitizeRoute("/tv/1\";alert(1);//"));
        assertNull(MainActivity.sanitizeRoute("/tv/abc"));
        assertNull(MainActivity.sanitizeRoute("https://evil.example/tv/1"));
        assertNull(MainActivity.sanitizeRoute("/settings/../tv/1"));
        assertNull(MainActivity.sanitizeRoute(null));
        assertNull(MainActivity.sanitizeRoute(""));
    }
}
