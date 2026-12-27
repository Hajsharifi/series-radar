package com.serieradar.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * Pure-logic tests for RemoteUiLoader's static helpers (no Android runtime
 * needed): path mapping/validation, MIME types, index-HTML validation, asset
 * reference extraction and the critical-asset rule.
 */
public class RemoteUiLoaderTest {

    // --- remotePathFor ------------------------------------------------------

    @Test
    public void remotePathForMapsIndexToRoot() {
        assertEquals("/", RemoteUiLoader.remotePathFor("/assets/web/index.html"));
    }

    @Test
    public void remotePathForMapsHashedAssets() {
        assertEquals("/assets/index-DK7RNcGc.js",
                RemoteUiLoader.remotePathFor("/assets/web/assets/index-DK7RNcGc.js"));
        assertEquals("/assets/app-9x8y.css",
                RemoteUiLoader.remotePathFor("/assets/web/assets/app-9x8y.css"));
        assertEquals("/assets/font-Ab1.woff2",
                RemoteUiLoader.remotePathFor("/assets/web/assets/font-Ab1.woff2"));
        assertEquals("/assets/font-Ab1.woff",
                RemoteUiLoader.remotePathFor("/assets/web/assets/font-Ab1.woff"));
        assertEquals("/assets/hero-A1.png",
                RemoteUiLoader.remotePathFor("/assets/web/assets/hero-A1.png"));
        assertEquals("/assets/logo.svg",
                RemoteUiLoader.remotePathFor("/assets/web/assets/logo.svg"));
        assertEquals("/assets/data.json",
                RemoteUiLoader.remotePathFor("/assets/web/assets/data.json"));
        assertEquals("/assets/index-DK7RNcGc.js.map",
                RemoteUiLoader.remotePathFor("/assets/web/assets/index-DK7RNcGc.js.map"));
    }

    @Test
    public void remotePathForMapsRootFiles() {
        assertEquals("/favicon.svg", RemoteUiLoader.remotePathFor("/assets/web/favicon.svg"));
        assertEquals("/icons.svg", RemoteUiLoader.remotePathFor("/assets/web/icons.svg"));
        assertEquals("/manifest.webmanifest",
                RemoteUiLoader.remotePathFor("/assets/web/manifest.webmanifest"));
        assertEquals("/robots.txt", RemoteUiLoader.remotePathFor("/assets/web/robots.txt"));
        assertEquals("/sitemap.xml", RemoteUiLoader.remotePathFor("/assets/web/sitemap.xml"));
    }

    @Test
    public void remotePathForRejectsUnsafePaths() {
        assertNull(RemoteUiLoader.remotePathFor(null));
        assertNull(RemoteUiLoader.remotePathFor(""));
        assertNull(RemoteUiLoader.remotePathFor("/"));
        // anything outside /assets/web/
        assertNull(RemoteUiLoader.remotePathFor("/api/data"));
        assertNull(RemoteUiLoader.remotePathFor("/etc/passwd"));
        // traversal and nesting
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/../secret.txt"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/../index.html"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/sub/app.js"));
        // query strings, fragments, percent-encoding, backslashes
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/index.html?v=2"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/index.html#frag"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/we%20ird.js"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/a\\b.js"));
        // missing leading slash
        assertNull(RemoteUiLoader.remotePathFor("assets/web/index.html"));
        // unknown extensions and non-asset root files
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/app.exe"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/notes.txt"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/index.html/"));
        // names must start with an alphanumeric
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/.hidden.js"));
        assertNull(RemoteUiLoader.remotePathFor("/assets/web/assets/-leading.js"));
    }

    // --- mimeTypeFor --------------------------------------------------------

    @Test
    public void mimeTypeForKnownExtensions() {
        assertEquals("text/html", RemoteUiLoader.mimeTypeFor("index.html"));
        assertEquals("application/javascript", RemoteUiLoader.mimeTypeFor("index-DK7RNcGc.js"));
        assertEquals("text/css", RemoteUiLoader.mimeTypeFor("app.css"));
        assertEquals("image/svg+xml", RemoteUiLoader.mimeTypeFor("favicon.svg"));
        assertEquals("font/woff2", RemoteUiLoader.mimeTypeFor("font.woff2"));
        assertEquals("font/woff", RemoteUiLoader.mimeTypeFor("font.woff"));
        assertEquals("image/png", RemoteUiLoader.mimeTypeFor("hero.png"));
        assertEquals("application/json", RemoteUiLoader.mimeTypeFor("data.json"));
        assertEquals("application/manifest+json", RemoteUiLoader.mimeTypeFor("manifest.webmanifest"));
        assertEquals("text/plain", RemoteUiLoader.mimeTypeFor("robots.txt"));
        assertEquals("application/xml", RemoteUiLoader.mimeTypeFor("sitemap.xml"));
        assertEquals("application/json", RemoteUiLoader.mimeTypeFor("index-DK7RNcGc.js.map"));
    }

    @Test
    public void mimeTypeForFallbackAndCaseAndQuery() {
        assertEquals("application/octet-stream", RemoteUiLoader.mimeTypeFor("blob.bin"));
        assertEquals("application/octet-stream", RemoteUiLoader.mimeTypeFor("noextension"));
        assertEquals("application/octet-stream", RemoteUiLoader.mimeTypeFor(null));
        // case-insensitive extension, query/fragment ignored
        assertEquals("application/javascript", RemoteUiLoader.mimeTypeFor("A.JS"));
        assertEquals("text/html", RemoteUiLoader.mimeTypeFor("index.HTML?v=2"));
        assertEquals("text/css", RemoteUiLoader.mimeTypeFor("app.CSS#x"));
    }

    // --- isValidIndexHtml ----------------------------------------------------

    private static String validIndex() {
        StringBuilder sb = new StringBuilder();
        sb.append("<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">")
                .append("<title>Series Radar</title></head><body><div id=\"root\">")
                .append("</div><script type=\"module\" src=\"./assets/index-DK7RNcGc.js\">"
                + "</script></body></html>");
        while (sb.length() < 220) sb.append("<!-- pad -->");
        return sb.toString();
    }

    @Test
    public void isValidIndexHtmlAcceptsRealShell() {
        assertTrue(RemoteUiLoader.isValidIndexHtml(validIndex()));
    }

    @Test
    public void isValidIndexHtmlRejectsNullShortAndOversized() {
        assertFalse(RemoteUiLoader.isValidIndexHtml(null));
        assertFalse(RemoteUiLoader.isValidIndexHtml(""));
        // has the markers but is far below the 200-char minimum
        assertFalse(RemoteUiLoader.isValidIndexHtml(
                "<div id=\"root\"></div><script src=\"./assets/a.js\"></script>"));
        // oversize: above the 524288-char maximum
        StringBuilder big = new StringBuilder(validIndex());
        while (big.length() <= 524288) big.append('x');
        assertFalse(RemoteUiLoader.isValidIndexHtml(big.toString()));
    }

    @Test
    public void isValidIndexHtmlRejectsCaptivePortal() {
        String portal = "<html><head><title>Router login</title></head><body>"
                + "Please log in to the wifi network to continue browsing the internet. "
                + "Username: ______ Password: ______ [Connect] [Cancel] "
                + "Copyright (c) 2026 Example Networks Inc. All rights reserved."
                + "</body></html>";
        // pad past the minimum length so the rejection is about the markers
        StringBuilder sb = new StringBuilder(portal);
        while (sb.length() < 220) sb.append("padding padding padding ");
        assertFalse(RemoteUiLoader.isValidIndexHtml(sb.toString()));
        // a truncated real shell (missing the script tag / asset refs) is also rejected
        assertFalse(RemoteUiLoader.isValidIndexHtml(
                "<!doctype html><html><body><div id=\"root\"></div></body></html>"
                        + "<!-- more content here to pass the length check --><!-- x -->"));
    }

    // --- referencedAssets -----------------------------------------------------

    @Test
    public void referencedAssetsExtractsDedupesAndKeepsOrder() {
        String html = "<script src=\"./assets/index-DK7RNcGc.js\"></script>"
                + "<link rel=\"stylesheet\" href=\"./assets/app-9x8y.css\">"
                // duplicate reference must not appear twice
                + "<script type=\"module\" src=\"./assets/index-DK7RNcGc.js\"></script>"
                + "<img src=\"/assets/hero-A1.png\">"
                // not an /assets/ reference: ignored
                + "<link rel=\"icon\" href=\"/favicon.svg\">"
                + "<link rel=\"preload\" href=\"./assets/lazy-B2.js.map\" as=\"script\">"
                // dynamic concatenation produces no name: ignored
                + "<script>fetch(\"./assets/\" + name)</script>";
        List<String> expected = Arrays.asList(
                "index-DK7RNcGc.js", "app-9x8y.css", "hero-A1.png", "lazy-B2.js.map");
        assertEquals(expected, RemoteUiLoader.referencedAssets(html));
    }

    @Test
    public void referencedAssetsHandlesNullAndEmpty() {
        assertEquals(Collections.emptyList(), RemoteUiLoader.referencedAssets(null));
        assertEquals(Collections.emptyList(), RemoteUiLoader.referencedAssets("<div id=\"root\">"));
    }

    // --- isCriticalAsset --------------------------------------------------------

    @Test
    public void isCriticalAssetForJsAndCss() {
        assertTrue(RemoteUiLoader.isCriticalAsset("/assets/web/assets/index-DK7RNcGc.js"));
        assertTrue(RemoteUiLoader.isCriticalAsset("/assets/web/assets/app-9x8y.css"));
    }

    @Test
    public void isCriticalAssetRejectsOthers() {
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/assets/hero-A1.png"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/assets/font.woff2"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/assets/data.json"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/index.html"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/assets/web/favicon.svg"));
        assertFalse(RemoteUiLoader.isCriticalAsset("/api/data"));
        assertFalse(RemoteUiLoader.isCriticalAsset(null));
    }
}