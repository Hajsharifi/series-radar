package com.serieradar.app;

import android.content.Context;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;

/**
 * Serves the web UI fresh from our own origin ({@link #REMOTE_BASE}) under the
 * same appassets.androidplatform.net origin the WebView already trusts, so
 * localStorage, the JS bridge and navigation keep working unchanged. The
 * assets bundled in the APK stay the offline fallback: whenever the remote
 * (and the local cache) cannot provide a valid index.html, handle() returns
 * null and MainActivity's WebViewAssetLoader serves the bundled copy.
 *
 * handle() is called from WebView background threads, so all mutable state is
 * volatile and every cache write goes through a temp file + rename. The
 * method never throws: any problem means "serve bundled".
 */
public final class RemoteUiLoader {

    /** The only host ever fetched; URLs are built from this constant + a validated path. */
    static final String REMOTE_BASE = "https://radar.hajsharifi.online:8443";

    private static final String INDEX_APP_PATH = "/assets/web/index.html";
    private static final String WEB_PREFIX = "/assets/web/";
    private static final String ASSETS_PREFIX = "/assets/web/assets/";
    private static final String REMOTE_ASSETS_PREFIX = "/assets/";
    private static final String CACHE_DIR_NAME = "remote-web";

    /** Files served from the remote origin root (same names as in the APK assets). */
    private static final Set<String> ROOT_FILES = new HashSet<>(Arrays.asList(
            "favicon.svg", "icons.svg", "manifest.webmanifest", "robots.txt", "sitemap.xml"));

    /** Extensions allowed for hashed assets under /assets/web/assets/. */
    private static final Set<String> ASSET_EXTENSIONS = new HashSet<>(Arrays.asList(
            "js", "css", "woff2", "woff", "png", "svg", "json", "map"));

    private static final Pattern ASSET_NAME = Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]*");
    /** Matches ./assets/<name> or /assets/<name> (not e.g. "download/assets/<name>"). */
    private static final Pattern ASSET_REF = Pattern.compile(
            "(?:\\./|(?<![A-Za-z0-9]))/assets/([A-Za-z0-9][A-Za-z0-9._-]*)");

    private static final int MIN_INDEX_LENGTH = 200;
    private static final int MAX_INDEX_LENGTH = 524288;
    private static final int MAX_INDEX_BYTES = 512 * 1024;
    private static final int MAX_ASSET_BYTES = 8 * 1024 * 1024;
    private static final int MAX_ROOT_BYTES = 1024 * 1024;
    private static final long MAX_CACHE_BYTES = 40L * 1024 * 1024;
    private static final long PRUNE_AGE_MS = 7L * 24 * 60 * 60 * 1000;

    /** Where the index currently being served came from. */
    public enum Source { REMOTE, CACHED, BUNDLED }

    /** Notified when a critical (js/css) asset could not be fetched or cached. */
    public interface FallbackListener {
        void onCriticalAssetFailed(String path);
    }

    private final Context appContext;
    private final FallbackListener listener;

    private volatile boolean forceBundled;
    private volatile Source source = Source.BUNDLED;
    private volatile long sourceFetchedAt = 0L;
    /** Set after a failed asset fetch so later assets fail fast instead of timing out one by one. */
    private volatile boolean networkDown;
    private final AtomicBoolean pruning = new AtomicBoolean(false);

    public RemoteUiLoader(Context context, FallbackListener listener) {
        this.appContext = context.getApplicationContext();
        this.listener = listener;
    }

    public Source source() {
        return source;
    }

    /** Epoch ms when the served remote/cached index was fetched; 0 for bundled. */
    public long sourceFetchedAt() {
        return sourceFetchedAt;
    }

    /** Permanently disables remote/cached serving; everything falls back to the APK. */
    public void forceBundled() {
        forceBundled = true;
        source = Source.BUNDLED;
        sourceFetchedAt = 0L;
    }

    /**
     * Called from WebView's shouldInterceptRequest for appassets paths.
     * Returns a response to serve, or null to let WebViewAssetLoader serve
     * the bundled asset. Never throws.
     */
    public WebResourceResponse handle(String path) {
        try {
            String remote = remotePathFor(path);
            if (remote == null) return null;
            if (forceBundled) return null;
            File root = cacheRoot();
            if (root == null) return null;
            if ("/".equals(remote)) return handleIndex(root);
            if (remote.startsWith(REMOTE_ASSETS_PREFIX)) {
                return handleAsset(root, path, remote.substring(REMOTE_ASSETS_PREFIX.length()));
            }
            return handleRootFile(root, remote.substring(1));
        } catch (Throwable ignored) {
            // Any unexpected problem means "serve bundled".
            return null;
        }
    }

    // --- path helpers (pure, unit-tested) ---------------------------------

    /**
     * Maps an appassets URL path to the path under REMOTE_BASE, or null when
     * the path must not be fetched remotely (traversal, nesting, queries,
     * percent-encoding, backslashes, unknown files, /api/... etc.).
     */
    static String remotePathFor(String path) {
        if (path == null) return null;
        if (path.indexOf('?') >= 0 || path.indexOf('#') >= 0
                || path.indexOf('\\') >= 0 || path.indexOf('%') >= 0) {
            return null;
        }
        if (INDEX_APP_PATH.equals(path)) return "/";
        if (path.startsWith(ASSETS_PREFIX)) {
            String name = path.substring(ASSETS_PREFIX.length());
            if (name.length() > 128 || name.indexOf('/') >= 0) return null;
            if (!ASSET_NAME.matcher(name).matches()) return null;
            if (!ASSET_EXTENSIONS.contains(extensionOf(name))) return null;
            return REMOTE_ASSETS_PREFIX + name;
        }
        if (path.startsWith(WEB_PREFIX)) {
            String name = path.substring(WEB_PREFIX.length());
            if (ROOT_FILES.contains(name)) return "/" + name;
        }
        return null;
    }

    /** MIME type for a path/extension (query or fragment ignored), case-insensitive. */
    static String mimeTypeFor(String path) {
        if (path == null) return "application/octet-stream";
        switch (extensionOf(path)) {
            case "html": return "text/html";
            case "js": return "application/javascript";
            case "css": return "text/css";
            case "svg": return "image/svg+xml";
            case "woff2": return "font/woff2";
            case "woff": return "font/woff";
            case "png": return "image/png";
            case "json": return "application/json";
            case "webmanifest": return "application/manifest+json";
            case "txt": return "text/plain";
            case "xml": return "application/xml";
            case "map": return "application/json";
            default: return "application/octet-stream";
        }
    }

    /**
     * Guards against captive-portal or truncated HTML being served as the app
     * shell: the real shell is a small HTML file containing the React root,
     * the hashed asset references and at least one script tag.
     */
    static boolean isValidIndexHtml(String html) {
        if (html == null) return false;
        int len = html.length();
        if (len < MIN_INDEX_LENGTH || len > MAX_INDEX_LENGTH) return false;
        if (!html.contains("id=\"root\"")) return false;
        if (!html.contains("./assets/")) return false;
        return html.toLowerCase(Locale.ROOT).contains("<script");
    }

    /** Distinct asset file names referenced as ./assets/<name> or /assets/<name>, first-seen order. */
    static List<String> referencedAssets(String html) {
        List<String> result = new ArrayList<>();
        if (html == null) return result;
        Set<String> seen = new HashSet<>();
        Matcher m = ASSET_REF.matcher(html);
        while (m.find()) {
            String name = m.group(1);
            if (seen.add(name)) result.add(name);
        }
        return result;
    }

    /** True for js/css under /assets/web/assets/ — losing these breaks the whole UI. */
    static boolean isCriticalAsset(String path) {
        if (path == null) return false;
        if (!path.startsWith(ASSETS_PREFIX)) return false;
        String lower = path.toLowerCase(Locale.ROOT);
        return lower.endsWith(".js") || lower.endsWith(".css");
    }

    private static String extensionOf(String path) {
        String p = path;
        int cut = p.indexOf('?');
        if (cut >= 0) p = p.substring(0, cut);
        cut = p.indexOf('#');
        if (cut >= 0) p = p.substring(0, cut);
        int dot = p.lastIndexOf('.');
        if (dot < 0 || dot == p.length() - 1) return "";
        return p.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    // --- index -------------------------------------------------------------

    private WebResourceResponse handleIndex(File root) {
        if (forceBundled) {
            source = Source.BUNDLED;
            sourceFetchedAt = 0L;
            return null;
        }
        try {
            Fetched fetched = fetch(REMOTE_BASE + "/", 1500, 3000, MAX_INDEX_BYTES);
            String contentType = fetched.contentType;
            if (contentType != null
                    && !contentType.toLowerCase(Locale.ROOT).contains("html")) {
                throw new IOException("non-html content type");
            }
            String html = new String(fetched.body, StandardCharsets.UTF_8);
            if (isValidIndexHtml(html)) {
                tryWriteAtomic(new File(root, "index.html"), fetched.body);
                source = Source.REMOTE;
                sourceFetchedAt = System.currentTimeMillis();
                networkDown = false;
                schedulePrune(referencedAssets(html));
                return serveResponse("text/html", "no-cache, no-store", fetched.body);
            }
        } catch (Exception ignored) {
            // fall through to the cached index
        }
        // Remote failed: serve the cached index only when it is valid and every
        // asset it references is already cached, otherwise the UI would render
        // half broken — the bundled shell is the safer fallback.
        File cachedIndex = new File(root, "index.html");
        byte[] cached = readFileBounded(cachedIndex, MAX_INDEX_BYTES);
        if (cached != null) {
            String cachedHtml = new String(cached, StandardCharsets.UTF_8);
            if (isValidIndexHtml(cachedHtml) && allAssetsCached(root, referencedAssets(cachedHtml))) {
                source = Source.CACHED;
                sourceFetchedAt = cachedIndex.lastModified();
                return serveResponse("text/html", "no-cache, no-store", cached);
            }
        }
        source = Source.BUNDLED;
        sourceFetchedAt = 0L;
        return null;
    }

    // --- hashed assets ------------------------------------------------------

    private WebResourceResponse handleAsset(File root, String appPath, String name) {
        if (forceBundled) return null;
        File cached = new File(new File(root, "assets"), name);
        if (cached.isFile() && cached.length() > 0) {
            byte[] body = readFileBounded(cached, MAX_ASSET_BYTES);
            if (body != null) {
                return serveResponse(mimeTypeFor(name), "public, max-age=31536000, immutable", body);
            }
        }
        if (source == Source.BUNDLED || networkDown) {
            // The index fetch (or an earlier asset fetch) already failed this
            // session; don't hammer the network per asset — bundled copies
            // (or the fallback listener for critical chunks) take over.
            if (networkDown && source != Source.BUNDLED) notifyCritical(appPath);
            return null;
        }
        try {
            Fetched fetched = fetch(REMOTE_BASE + REMOTE_ASSETS_PREFIX + name,
                    2000, 5000, MAX_ASSET_BYTES);
            if (!plausibleAsset(fetched, name)) throw new IOException("implausible asset body");
            tryWriteAtomic(cached, fetched.body);
            return serveResponse(mimeTypeFor(name), "public, max-age=31536000, immutable",
                    fetched.body);
        } catch (Exception ignored) {
            networkDown = true;
        }
        notifyCritical(appPath);
        return null;
    }

    private void notifyCritical(String appPath) {
        if (!isCriticalAsset(appPath)) return;
        try {
            if (listener != null) listener.onCriticalAssetFailed(appPath);
        } catch (Exception listenerIgnored) {
            // a broken listener must not break the request
        }
    }

    /** Rejects captive-portal HTML bodies and implausible Content-Types. */
    private static boolean plausibleAsset(Fetched fetched, String name) {
        String ext = extensionOf(name);
        if ("js".equals(ext) || "css".equals(ext)) {
            String head = headOf(fetched.body).toLowerCase(Locale.ROOT);
            if (head.startsWith("<!doctype") || head.startsWith("<html")) return false;
        }
        String contentType = fetched.contentType;
        if (contentType == null) return true;
        String ct = contentType.toLowerCase(Locale.ROOT);
        if ("js".equals(ext)) {
            return ct.contains("javascript") || ct.contains("ecmascript") || ct.contains("octet-stream");
        }
        if ("css".equals(ext)) {
            return ct.contains("css") || ct.contains("octet-stream");
        }
        if ("woff2".equals(ext)) {
            return ct.contains("font/woff2") || ct.contains("octet-stream");
        }
        return true;
    }

    private static String headOf(byte[] body) {
        int len = Math.min(body.length, 64);
        return new String(body, 0, len, StandardCharsets.UTF_8).trim();
    }

    // --- root files (favicon.svg etc.) --------------------------------------

    private WebResourceResponse handleRootFile(File root, String name) {
        if (forceBundled || source == Source.BUNDLED) return null;
        File cached = new File(root, name);
        if (networkDown) {
            byte[] body = readFileBounded(cached, MAX_ROOT_BYTES);
            return body == null ? null : serveResponse(mimeTypeFor(name), "no-cache", body);
        }
        try {
            Fetched fetched = fetch(REMOTE_BASE + "/" + name, 1500, 3000, MAX_ROOT_BYTES);
            tryWriteAtomic(cached, fetched.body);
            return serveResponse(mimeTypeFor(name), "no-cache", fetched.body);
        } catch (Exception ignored) {
            // fall through to the cached copy
        }
        if (cached.isFile() && cached.length() > 0) {
            byte[] body = readFileBounded(cached, MAX_ROOT_BYTES);
            if (body != null) return serveResponse(mimeTypeFor(name), "no-cache", body);
        }
        return null;
    }

    // --- cache plumbing ------------------------------------------------------

    private File cacheRoot() {
        File base = appContext.getCacheDir();
        return base == null ? null : new File(base, CACHE_DIR_NAME);
    }

    private static boolean allAssetsCached(File root, List<String> names) {
        File dir = new File(root, "assets");
        for (String name : names) {
            File f = new File(dir, name);
            if (!f.isFile() || f.length() == 0) return false;
        }
        return true;
    }

    /** Best-effort cache store: a full disk must not lose a fetched body. */
    private static void tryWriteAtomic(File target, byte[] data) {
        try {
            writeAtomic(target, data);
        } catch (Exception ignored) {
            // serving from memory still works; next launch just refetches
        }
    }

    /** Write via temp file + rename so a crash mid-write can't corrupt the cache. */
    private static void writeAtomic(File target, byte[] data) throws IOException {
        File dir = target.getParentFile();
        if (dir != null && !dir.exists() && !dir.mkdirs() && !dir.isDirectory()) {
            throw new IOException("cannot create cache dir " + dir);
        }
        File tmp = new File(dir, target.getName() + "." + Thread.currentThread().getId()
                + "." + System.nanoTime() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            out.write(data);
        }
        if (!tmp.renameTo(target)) {
            // Some filesystems refuse to overwrite an existing target; retry once.
            //noinspection ResultOfMethodCallIgnored
            target.delete();
            if (!tmp.renameTo(target)) {
                //noinspection ResultOfMethodCallIgnored
                tmp.delete();
                throw new IOException("rename failed: " + tmp);
            }
        }
    }

    private static byte[] readFileBounded(File f, int maxBytes) {
        if (f == null || !f.isFile() || f.length() > maxBytes) return null;
        try (InputStream in = new FileInputStream(f)) {
            return readBounded(in, maxBytes);
        } catch (IOException ignored) {
            return null;
        }
    }

    private static byte[] readBounded(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream buf = new ByteArrayOutputStream(Math.min(maxBytes, 64 * 1024));
        byte[] chunk = new byte[8192];
        int total = 0;
        int n;
        while ((n = in.read(chunk)) != -1) {
            total += n;
            if (total > maxBytes) throw new IOException("response too large");
            buf.write(chunk, 0, n);
        }
        return buf.toByteArray();
    }

    private static final class Fetched {
        final byte[] body;
        final String contentType;

        Fetched(byte[] body, String contentType) {
            this.body = body;
            this.contentType = contentType;
        }
    }

    /** GET with gzip decode, no redirects, exact-200 only, bounded body. */
    private static Fetched fetch(String urlStr, int connectTimeoutMs, int readTimeoutMs,
                                 int maxBytes) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(urlStr).openConnection();
        try {
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Accept-Encoding", "gzip");
            conn.setRequestProperty("User-Agent", "SeriesRadar-Android");
            int status = conn.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) {
                throw new IOException("unexpected status " + status);
            }
            InputStream in = conn.getInputStream();
            if ("gzip".equalsIgnoreCase(conn.getContentEncoding())) {
                in = new GZIPInputStream(in);
            }
            return new Fetched(readBounded(in, maxBytes), conn.getContentType());
        } finally {
            conn.disconnect();
        }
    }

    // --- pruning -------------------------------------------------------------

    private void schedulePrune(List<String> referenced) {
        if (!pruning.compareAndSet(false, true)) return; // only one pruner at a time
        final Set<String> keep = new HashSet<>(referenced);
        Thread t = new Thread(() -> {
            try {
                File root = cacheRoot();
                if (root != null) prune(new File(root, "assets"), root, keep);
            } catch (Exception ignored) {
            } finally {
                pruning.set(false);
            }
        }, "remote-web-prune");
        t.setDaemon(true);
        t.start();
    }

    /**
     * Deletes cached asset files not referenced by the current index and
     * older than 7 days; if the cache still exceeds 40MB, keeps deleting the
     * oldest unreferenced files until it fits.
     */
    private static void prune(File assetsDir, File root, Set<String> keep) {
        File[] files = assetsDir.listFiles();
        if (files == null) return;
        long now = System.currentTimeMillis();
        List<File> unreferenced = new ArrayList<>();
        for (File f : files) {
            if (!f.isFile() || keep.contains(f.getName())) continue;
            unreferenced.add(f);
            if (now - f.lastModified() > PRUNE_AGE_MS) {
                //noinspection ResultOfMethodCallIgnored
                f.delete();
            }
        }
        long total = dirSize(root);
        if (total > MAX_CACHE_BYTES) {
            unreferenced.sort(Comparator.comparingLong(File::lastModified));
            for (File f : unreferenced) {
                if (total <= MAX_CACHE_BYTES) break;
                long len = f.length();
                //noinspection ResultOfMethodCallIgnored
                if (f.delete()) total -= len;
            }
        }
    }

    private static long dirSize(File dir) {
        File[] files = dir.listFiles();
        if (files == null) return 0;
        long total = 0;
        for (File f : files) {
            total += f.isDirectory() ? dirSize(f) : f.length();
        }
        return total;
    }

    // --- responses -------------------------------------------------------------

    private static WebResourceResponse serveResponse(String mimeType, String cacheControl,
                                                    byte[] body) {
        boolean text = isTextMime(mimeType);
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Type", text ? mimeType + "; charset=utf-8" : mimeType);
        headers.put("Cache-Control", cacheControl);
        return new WebResourceResponse(mimeType, text ? "utf-8" : null,
                200, "OK", headers, new ByteArrayInputStream(body));
    }

    /** html/css/js/json/txt/xml/svg/webmanifest are served as utf-8 text. */
    private static boolean isTextMime(String mime) {
        if (mime == null) return false;
        if (mime.startsWith("text/")) return true;
        return "application/javascript".equals(mime)
                || "application/json".equals(mime)
                || "application/manifest+json".equals(mime)
                || "application/xml".equals(mime)
                || "image/svg+xml".equals(mime);
    }
}