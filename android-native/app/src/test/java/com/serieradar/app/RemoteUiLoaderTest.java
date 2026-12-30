package com.serieradar.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Arrays;

/** Pure-logic guards for the remote UI loader (no Android runtime needed). */
public class RemoteUiLoaderTest {

    private static final String VALID_INDEX_CORE =
            "<!doctype html><html><head>"
                    + "<script type=\"module\" src=\"./assets/index-abc.js\"></script>"
                    + "</head><body><div id=\"root\"></div></body></html>";

    @Test
    public void remotePathMapsIndexAssetsAndRootFiles() {
        assertEquals("/", RemoteUiLoader.remotePathFor("/assets/web/index.html"));
        assertEquals("/assets/index-DK7RNcGc.js",
                RemoteUiLoader.remotePathFor("/assets/web/assets/index-DK7RNcGc.js"));
        assertEquals("/assets/app.v2-1_test.js",
                RemoteUiLoader.remotePathFor("/assets/web/assets/app.v2-1_test.js"));

        String[] extensions = {"js", "css", "woff2", "woff", "png", "svg", "json", "map"};
        for (String extension : extensions) {
            assertEquals("/assets/app." + extension,
                    RemoteUiLoader.remotePathFor("/assets/web/assets/app." + extension));
        }

        assertEquals("/favicon.svg",
                RemoteUiLoader.remotePathFor("/assets/web/favicon.svg"));
        assertEquals("/icons.svg",
                RemoteUiLoader.remotePathFor("/assets/web/icons.svg"));
        assertEquals("/manifest.webmanifest",
                RemoteUiLoader.remotePathFor("/assets/web/manifest.webmanifest"));
        assertEquals("/robots.txt",
                RemoteUiLoader.remotePathFor("/assets/web/robots.txt"));
        assertEquals("/sitemap.xml",
                RemoteUiLoader.remotePathFor("/assets/web/sitemap.xml"));
    }

    @Test
    public void remotePathRejectsUnsafeOrUnknownPaths() {
        assertNull(RemoteUiLoader.remotePathFor(null));
        assertNull(RemoteUiLoader.remotePathFor(""));
        assertNull(RemoteUiLoader.remotePathFor("/api/items"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/index.html/"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/index.html?x=1"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/index.html#top"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/../secret"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/../secret.js"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/a..b.js"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/sub/app.js"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/app.html"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/app.txt"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/.hidden.js"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/-bad.js"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/_bad.js"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/app.js?x=1"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/app.js#frag"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/a%2ejs"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/a\\b.js"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/favicon.svg?x=1"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/favicon.svg#frag"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/other.txt"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/foo/favicon.svg"));
    }

    @Test
    public void mimeTypesAreCaseInsensitiveAndIgnoreQueryFragment() {
        assertEquals("text/html", RemoteUiLoader.mimeTypeFor("index.html"));
        assertEquals("text/html", RemoteUiLoader.mimeTypeFor("index.HTML?x=1"));
        assertEquals("application/javascript",
                RemoteUiLoader.mimeTypeFor("/assets/app.JS?v=1#frag"));
        assertEquals("text/css", RemoteUiLoader.mimeTypeFor("app.css"));
        assertEquals("image/svg+xml", RemoteUiLoader.mimeTypeFor("favicon.svg"));
        assertEquals("font/woff2", RemoteUiLoader.mimeTypeFor("font.woff2"));
        assertEquals("font/woff", RemoteUiLoader.mimeTypeFor("font.woff"));
        assertEquals("image/png", RemoteUiLoader.mimeTypeFor("icon.png"));
        assertEquals("application/json", RemoteUiLoader.mimeTypeFor("data.json"));
        assertEquals("application/manifest+json",
                RemoteUiLoader.mimeTypeFor("manifest.webmanifest"));
        assertEquals("text/plain", RemoteUiLoader.mimeTypeFor("robots.txt"));
        assertEquals("application/xml", RemoteUiLoader.mimeTypeFor("sitemap.xml"));
        assertEquals("application/json", RemoteUiLoader.mimeTypeFor("app.js.map"));
        assertEquals("application/octet-stream",
                RemoteUiLoader.mimeTypeFor("archive.bin"));
        assertEquals("application/octet-stream", RemoteUiLoader.mimeTypeFor("noext"));
        assertEquals("application/octet-stream", RemoteUiLoader.mimeTypeFor(null));
    }

    @Test
    public void validIndexHtmlRequiresMarkersAndBounds() {
        assertTrue(RemoteUiLoader.isValidIndexHtml(validIndex(200)));
        assertTrue(RemoteUiLoader.isValidIndexHtml(validIndex(524288)));

        assertFalse(RemoteUiLoader.isValidIndexHtml(null));
        assertFalse(RemoteUiLoader.isValidIndexHtml(VALID_INDEX_CORE));
        assertFalse(RemoteUiLoader.isValidIndexHtml(validIndex(199)));
        assertFalse(RemoteUiLoader.isValidIndexHtml(validIndex(524289)));

        String embedded = validIndex(300);
        assertFalse(RemoteUiLoader.isValidIndexHtml(
                embedded.replace("id=\"root\"", "id=\"xxxx\"")));
        assertFalse(RemoteUiLoader.isValidIndexHtml(
                embedded.replace("./assets/", "./xxxxx/")));
        assertFalse(RemoteUiLoader.isValidIndexHtml(
                embedded.replace("<script", "<xxxxx")));

        String captivePortal = "<!doctype html><html><body>"
                + "<h1>Wi-Fi Login</h1><form action=\"/login\">"
                + "<input name=\"user\"><button>Connect</button></form>"
                + "<p>" + " ".repeat(220) + "</p></body></html>";
        assertFalse(RemoteUiLoader.isValidIndexHtml(captivePortal));
    }

    @Test
    public void referencedAssetsKeepsFirstSeenOrderAndDeduplicates() {
        String html = "<script src=\"./assets/index-abc.js\"></script>"
                + "<link rel=\"stylesheet\" href=\"/assets/index-abc.css\">"
                + "<script>import(\"./assets/chunk-1.js\")</script>"
                + "<link rel=\"modulepreload\" href=\"./assets/index-abc.js\">"
                + "<img src=\"/assets/logo.png?v=1\">"
                + "<script src=\"./assets/sub/nested.js\"></script>"
                + "<link rel=\"preload\" href=\"download/assets/ignored.js\">";

        assertEquals(Arrays.asList(
                        "index-abc.js",
                        "index-abc.css",
                        "chunk-1.js",
                        "logo.png"),
                RemoteUiLoader.referencedAssets(html));

        assertTrue(RemoteUiLoader.referencedAssets(null).isEmpty());
        assertTrue(RemoteUiLoader.referencedAssets("<html></html>").isEmpty());
    }

    @Test
    public void criticalAssetsAreBundledJsAndCssOnly() {
        assertTrue(RemoteUiLoader.isCriticalAsset("/assets/web/assets/index-abc.js"));
        assertTrue(RemoteUiLoader.isCriticalAsset("/assets/web/assets/index-abc.css"));
        assertTrue(RemoteUiLoader.isCriticalAsset("/assets/web/assets/app.JS"));

        assertFalse(RemoteUiLoader.isCriticalAsset(null));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/assets/font.woff2"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/assets/logo.png"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/assets/app.js.map"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/assets/app.json"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/assets/"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/app.js"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/assets/app.js?x=1"));
    }

    private static String validIndex(int length) {
        if (VALID_INDEX_CORE.length() >= length) return VALID_INDEX_CORE;
        return VALID_INDEX_CORE + " ".repeat(length - VALID_INDEX_CORE.length());
    }
}
