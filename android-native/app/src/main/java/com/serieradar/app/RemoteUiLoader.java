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
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;

/**
 * Loads the web UI from our own origin while serving it under the bundled
 * appassets origin, so storage and the JS bridge keep working. Bundled assets
 * remain the offline fallback when neither the remote index nor a complete
 * cached index is usable.
 */
public final class RemoteUiLoader {

    public enum Source { REMOTE, CACHED, BUNDLED }

    public interface FallbackListener {
        void onCriticalAssetFailed(String path);
    }

    static final String REMOTE_BASE = "https://radar.hajsharifi.online:8443";

    private static final String INDEX_APP_PATH = "/assets/web/index.html";
    private static final String ASSET_APP_PREFIX = "/assets/web/assets/";
    private static final String ROOT_APP_PREFIX = "/assets/web/";
    private static final String ASSET_REMOTE_PREFIX = "/assets/";
    private static final String USER_AGENT = "SeriesRadar-Android";

    private static final String CACHE_CONTROL_INDEX = "no-cache, no-store";
    private static final String CACHE_CONTROL_IMMUTABLE =
            "public, max-age=31536000, immutable";
    private static final String CACHE_CONTROL_ROOT = "no-cache";

    private static final int MAX_INDEX_BYTES = 512 * 1024;
    private static final int MAX_ASSET_BYTES = 8 * 1024 * 1024;
    private static final int MAX_ROOT_BYTES = 1024 * 1024;
    private static final long SEVEN_DAYS_MS = 7L * 24L * 60L * 60L * 1000L;
    private static final long MAX_CACHE_BYTES = 40L * 1024L * 1024L;

    private static final Set<String> ROOT_FILES = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList(
                    "favicon.svg",
                    "icons.svg",
                    "manifest.webmanifest",
                    "robots.txt",
                    "sitemap.xml"
            )));

    private static final Set<String> ASSET_EXTENSIONS = Collections.unmodifiableSet(
            new HashSet<>(Arrays.asList(
                    "js", "css", "woff2", "woff", "png", "svg", "json", "map"
            )));

    private static final Pattern ASSET_NAME =
            Pattern.compile("[A-Za-z0-9][A-Za-z0-9._-]*");

    // Matches ./assets/<name> or /assets/<name> without taking a directory
    // segment from a nested path or "something/assets/" as an asset reference.
    private static final Pattern ASSET_REFERENCE = Pattern.compile(
            "(?:\\./|(?<![A-Za-z0-9])/)assets/([A-Za-z0-9][A-Za-z0-9._-]*)"
                    + "(?![A-Za-z0-9._/-])");

    private final File cacheDir;
    private final File assetsDir;
    private final FallbackListener listener;
    private final Object indexLock = new Object();

    private volatile Source source = Source.BUNDLED;
    private volatile long sourceFetchedAt = 0L;
    private volatile boolean forcedBundled = false;
    // Hash-pin state of the last index check (v1.30): verified / legacy /
    // rejected, plus the manifest UI version and index hash for Settings.
    private volatile UiHashPin.Status hashStatus = UiHashPin.Status.LEGACY;
    private volatile String uiVersion = "";
    private volatile String indexSha256 = "";

    public RemoteUiLoader(Context context, FallbackListener listener) {
        this.cacheDir = new File(context.getCacheDir(), "remote-web");
        this.assetsDir = new File(cacheDir, "assets");
        this.listener = listener;
    }

    public WebResourceResponse handle(String path) {
        try {
            String remotePath = remotePathFor(path);
            if (remotePath == null) return null;
            if ("/".equals(remotePath)) return handleIndex();
            if (remotePath.startsWith(ASSET_REMOTE_PREFIX)) {
                String name = remotePath.substring(ASSET_REMOTE_PREFIX.length());
                return handleAsset(path, name);
            }
            return handleRootFile(path, remotePath);
        } catch (Throwable ignored) {
            // WebView callbacks must never see an exception from the loader.
            return null;
        }
    }

    public Source source() {
        return source;
    }

    public long sourceFetchedAt() {
        return sourceFetchedAt;
    }

    /** verified / legacy / rejected — shown in Settings ← درباره. */
    public String hashStatus() {
        return hashStatus.name().toLowerCase(Locale.ROOT);
    }

    public String uiVersion() {
        return uiVersion;
    }

    public String indexSha256() {
        return indexSha256;
    }

    public void forceBundled() {
        forcedBundled = true;
        synchronized (indexLock) {
            markBundledLocked();
        }
    }

    private WebResourceResponse handleIndex() {
        synchronized (indexLock) {
            if (forcedBundled) {
                markBundledLocked();
                return null;
            }
            try {
                IndexFetch fetched = fetchIndex();
                if (fetched != null && !forcedBundled) {
                    boolean stored = writeAtomic(indexFile(), fetched.bytes);
                    if (forcedBundled) {
                        markBundledLocked();
                        return null;
                    }
                    source = Source.REMOTE;
                    sourceFetchedAt = System.currentTimeMillis();
                    if (stored) startPrune(fetched.html);
                    return webResponse(INDEX_APP_PATH, fetched.bytes, CACHE_CONTROL_INDEX);
                }
            } catch (Throwable ignored) {
                // Fall through to the cached/bundled fallback below.
            }
            if (forcedBundled) {
                markBundledLocked();
                return null;
            }
            return serveCachedIndexLocked();
        }
    }

    private WebResourceResponse serveCachedIndexLocked() {
        try {
            File index = indexFile();
            if (!index.isFile()) {
                markBundledLocked();
                return null;
            }
            byte[] bytes = readFileBounded(index, MAX_INDEX_BYTES);
            String html = new String(bytes, StandardCharsets.UTF_8);
            if (!isValidIndexHtml(html)) {
                markBundledLocked();
                return null;
            }
            // A cached index that was hash-verified when stored must still
            // match its stored signed manifest; a tampered cache is dropped
            // to the bundled UI instead of being served.
            File manifest = manifestFile();
            if (manifest.isFile()) {
                String manifestJson = new String(
                        readFileBounded(manifest, 16 * 1024),
                        StandardCharsets.UTF_8);
                UiHashPin.Result pin = UiHashPin.verify(bytes, manifestJson);
                if (pin.status == UiHashPin.Status.REJECTED) {
                    hashStatus = pin.status;
                    markBundledLocked();
                    return null;
                }
                if (hashStatus != UiHashPin.Status.REJECTED) {
                    hashStatus = pin.status;
                    uiVersion = pin.version;
                    indexSha256 = pin.indexSha256;
                }
            }
            for (String name : referencedAssets(html)) {
                File asset = new File(assetsDir, name);
                if (!asset.isFile() || asset.length() == 0) {
                    markBundledLocked();
                    return null;
                }
            }
            source = Source.CACHED;
            sourceFetchedAt = index.lastModified();
            return webResponse(INDEX_APP_PATH, bytes, CACHE_CONTROL_INDEX);
        } catch (Throwable ignored) {
            markBundledLocked();
            return null;
        }
    }

    private WebResourceResponse handleAsset(String appPath, String name) {
        if (forcedBundled) return null;

        File cached = new File(assetsDir, name);
        try {
            if (cached.isFile() && cached.length() > 0) {
                byte[] bytes = readFileBounded(cached, MAX_ASSET_BYTES);
                if (bytes.length > 0) {
                    return webResponse(appPath, bytes, CACHE_CONTROL_IMMUTABLE);
                }
            }
        } catch (Throwable ignored) {
            // Unreadable cache counts as a miss; try the remote copy.
        }

        // The index fetch already failed this session: avoid hammering the
        // network once per asset and let WebView use the bundled files.
        if (source == Source.BUNDLED) return null;

        try {
            HttpResult result = httpGet(
                    REMOTE_BASE + ASSET_REMOTE_PREFIX + name, 2000, 5000, MAX_ASSET_BYTES);
            if (result != null && isPlausibleAsset(name, result)) {
                if (forcedBundled) return null;
                writeAtomic(cached, result.body);
                return webResponse(appPath, result.body, CACHE_CONTROL_IMMUTABLE);
            }
        } catch (Throwable ignored) {
            // Reported below if this is a critical asset.
        }

        if (isCriticalAsset(appPath)) notifyCriticalFailure(appPath);
        return null;
    }

    private WebResourceResponse handleRootFile(String appPath, String remotePath) {
        if (forcedBundled || source == Source.BUNDLED) return null;

        String name = remotePath.substring(1);
        File cached = new File(cacheDir, name);
        try {
            HttpResult result = httpGet(REMOTE_BASE + remotePath, 1500, 3000, MAX_ROOT_BYTES);
            if (result != null) {
                if (forcedBundled || source == Source.BUNDLED) return null;
                writeAtomic(cached, result.body);
                return webResponse(appPath, result.body, CACHE_CONTROL_ROOT);
            }
        } catch (Throwable ignored) {
            // Fall back to the last cached copy below.
        }

        if (forcedBundled || source == Source.BUNDLED) return null;
        try {
            if (cached.isFile()) {
                byte[] bytes = readFileBounded(cached, MAX_ROOT_BYTES);
                return webResponse(appPath, bytes, CACHE_CONTROL_ROOT);
            }
        } catch (Throwable ignored) {
            // Missing/unreadable root cache: use the bundled copy.
        }
        return null;
    }

    private IndexFetch fetchIndex() throws IOException {
        // Hash pin (v1.30): fetch the signed manifest first. A missing
        // manifest is a legacy deploy and keeps the old behaviour; a
        // manifest whose hash/signature does not verify rejects the remote
        // index and the caller falls back to cached/bundled.
        String manifestJson = null;
        try {
            HttpResult manifest = httpGet(
                    REMOTE_BASE + "/ui-manifest.json", 1500, 3000, 16 * 1024);
            if (manifest != null) {
                manifestJson = new String(manifest.body, StandardCharsets.UTF_8);
            }
        } catch (Throwable ignored) {
            manifestJson = null;
        }
        HttpResult result = httpGet(REMOTE_BASE + "/", 1500, 3000, MAX_INDEX_BYTES);
        if (result == null) return null;
        if (!isHtmlContentType(result.contentType)) return null;
        String html = new String(result.body, StandardCharsets.UTF_8);
        if (!isValidIndexHtml(html)) return null;
        UiHashPin.Result pin = UiHashPin.verify(result.body, manifestJson);
        hashStatus = pin.status;
        uiVersion = pin.version;
        indexSha256 = pin.indexSha256;
        if (pin.status == UiHashPin.Status.REJECTED) return null;
        if (pin.status == UiHashPin.Status.VERIFIED && manifestJson != null) {
            writeAtomic(manifestFile(),
                    manifestJson.getBytes(StandardCharsets.UTF_8));
        } else {
            // Legacy deploy: a stale stored manifest must not reject the
            // legacy cached index on the next offline start.
            try {
                manifestFile().delete();
            } catch (Throwable ignored) {
            }
        }
        return new IndexFetch(result.body, html);
    }

    private File manifestFile() {
        return new File(cacheDir, "ui-manifest.json");
    }

    private static HttpResult httpGet(String urlText, int connectTimeoutMs,
                                      int readTimeoutMs, int maxBytes) throws IOException {
        HttpURLConnection connection = null;
        try {
            URL url = new URL(urlText);
            connection = (HttpURLConnection) url.openConnection();
            connection.setConnectTimeout(connectTimeoutMs);
            connection.setReadTimeout(readTimeoutMs);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("GET");
            connection.setRequestProperty("Accept-Encoding", "gzip");
            connection.setRequestProperty("User-Agent", USER_AGENT);
            connection.setUseCaches(false);
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) return null;

            String contentType = connection.getHeaderField("Content-Type");
            InputStream raw = connection.getInputStream();
            InputStream stream = raw;
            try {
                String encoding = connection.getContentEncoding();
                if (encoding != null
                        && encoding.toLowerCase(Locale.ROOT).contains("gzip")) {
                    stream = new GZIPInputStream(raw);
                }
                byte[] body = readBounded(stream, maxBytes);
                return new HttpResult(body, contentType);
            } finally {
                try {
                    stream.close();
                } catch (Throwable ignored) {
                }
            }
        } finally {
            if (connection != null) {
                try {
                    connection.disconnect();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private static byte[] readBounded(InputStream in, int maxBytes) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        int total = 0;
        int read;
        while ((read = in.read(buffer)) != -1) {
            total += read;
            if (total > maxBytes) throw new IOException("Response too large");
            out.write(buffer, 0, read);
        }
        return out.toByteArray();
    }

    private static byte[] readFileBounded(File file, int maxBytes) throws IOException {
        if (file.length() > maxBytes) throw new IOException("File too large");
        try (FileInputStream in = new FileInputStream(file)) {
            return readBounded(in, maxBytes);
        }
    }

    private static boolean writeAtomic(File target, byte[] data) {
        if (target == null || data == null) return false;
        File parent = target.getParentFile();
        File tmp = null;
        try {
            if (parent != null && !parent.isDirectory()
                    && !parent.mkdirs() && !parent.isDirectory()) {
                return false;
            }
            String prefix = target.getName() + ".";
            if (prefix.length() < 3) prefix = "tmp" + prefix;
            tmp = File.createTempFile(prefix, ".tmp", parent);
            try (FileOutputStream out = new FileOutputStream(tmp)) {
                out.write(data);
                out.flush();
                try {
                    out.getFD().sync();
                } catch (IOException ignored) {
                }
            }
            if (!tmp.renameTo(target)) return false;
            tmp = null;
            return true;
        } catch (Throwable ignored) {
            return false;
        } finally {
            if (tmp != null) {
                try {
                    if (tmp.exists()) tmp.delete();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    private void startPrune(String html) {
        try {
            final Set<String> keep = new HashSet<>(referencedAssets(html));
            Thread thread = new Thread(() -> pruneAssetCache(keep), "remote-web-prune");
            thread.setDaemon(true);
            thread.start();
        } catch (Throwable ignored) {
            // Cache pruning is best-effort maintenance.
        }
    }

    private void pruneAssetCache(Set<String> keep) {
        try {
            File[] files = assetsDir.listFiles();
            if (files == null) return;

            long cutoff = System.currentTimeMillis() - SEVEN_DAYS_MS;
            for (File file : files) {
                if (file == null || !file.isFile() || isTempFile(file)) continue;
                if (keep.contains(file.getName())) continue;
                if (file.lastModified() < cutoff) file.delete();
            }

            long total = totalCacheSize(cacheDir);
            if (total <= MAX_CACHE_BYTES) return;

            // Still over budget: drop the oldest unreferenced assets, even if
            // they are newer than seven days. Referenced files are never evicted.
            File[] remainingFiles = assetsDir.listFiles();
            if (remainingFiles == null) return;
            List<File> unreferenced = new ArrayList<>();
            for (File file : remainingFiles) {
                if (file == null || !file.isFile() || isTempFile(file)) continue;
                if (!keep.contains(file.getName())) unreferenced.add(file);
            }
            unreferenced.sort((a, b) -> {
                int byAge = Long.compare(a.lastModified(), b.lastModified());
                return byAge != 0 ? byAge : a.getName().compareTo(b.getName());
            });
            for (File file : unreferenced) {
                if (total <= MAX_CACHE_BYTES) break;
                long length = file.length();
                if (file.delete()) total -= length;
            }
        } catch (Throwable ignored) {
            // Best-effort background cleanup.
        }
    }

    private static boolean isTempFile(File file) {
        return file.getName().endsWith(".tmp");
    }

    private static long totalCacheSize(File dir) {
        if (dir == null || !dir.exists()) return 0L;
        if (dir.isFile()) return dir.length();
        File[] files = dir.listFiles();
        if (files == null) return 0L;
        long total = 0L;
        for (File file : files) {
            if (file == null) continue;
            total += file.isDirectory() ? totalCacheSize(file) : file.length();
        }
        return total;
    }

    private File indexFile() {
        return new File(cacheDir, "index.html");
    }

    private void markBundledLocked() {
        source = Source.BUNDLED;
        sourceFetchedAt = 0L;
    }

    private void notifyCriticalFailure(String path) {
        if (listener == null) return;
        try {
            listener.onCriticalAssetFailed(path);
        } catch (Throwable ignored) {
            // A faulty listener must not break asset handling.
        }
    }

    private static boolean isPlausibleAsset(String name, HttpResult result) {
        if (result == null || result.body == null) return false;
        String ext = extensionOf(name);
        if ("js".equals(ext) || "css".equals(ext)) {
            if (looksLikeHtml(result.body)) return false;
        }
        return isPlausibleContentType(ext, result.contentType);
    }

    private static boolean looksLikeHtml(byte[] body) {
        int start = 0;
        if (body.length >= 3
                && (body[0] & 0xFF) == 0xEF
                && (body[1] & 0xFF) == 0xBB
                && (body[2] & 0xFF) == 0xBF) {
            start = 3;
        }
        while (start < body.length && (body[start] & 0xFF) <= 0x20) start++;
        return startsWithIgnoreCase(body, start, "<!doctype")
                || startsWithIgnoreCase(body, start, "<html");
    }

    private static boolean startsWithIgnoreCase(byte[] data, int offset, String prefix) {
        if (offset + prefix.length() > data.length) return false;
        for (int i = 0; i < prefix.length(); i++) {
            int b = data[offset + i] & 0xFF;
            if (b >= 'A' && b <= 'Z') b += 'a' - 'A';
            if (b != prefix.charAt(i)) return false;
        }
        return true;
    }

    private static boolean isPlausibleContentType(String ext, String contentType) {
        if (contentType == null) return true;
        String mime = contentType.trim().toLowerCase(Locale.ROOT);
        int semi = mime.indexOf(';');
        if (semi >= 0) mime = mime.substring(0, semi).trim();
        boolean octet = mime.contains("octet-stream");
        if ("js".equals(ext)) {
            return mime.contains("javascript") || mime.contains("ecmascript") || octet;
        }
        if ("css".equals(ext)) {
            return mime.contains("css") || octet;
        }
        if ("woff2".equals(ext)) {
            return mime.contains("woff2") || octet;
        }
        return true;
    }

    private static boolean isHtmlContentType(String contentType) {
        if (contentType == null) return true;
        String mime = contentType.trim().toLowerCase(Locale.ROOT);
        if (mime.isEmpty()) return true;
        int semi = mime.indexOf(';');
        if (semi >= 0) mime = mime.substring(0, semi).trim();
        return "text/html".equals(mime) || "application/xhtml+xml".equals(mime);
    }

    private static WebResourceResponse webResponse(String path, byte[] bytes,
                                                   String cacheControl) {
        String mime = mimeTypeFor(path);
        boolean text = isTextMime(mime);
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Type", text ? mime + "; charset=utf-8" : mime);
        headers.put("Cache-Control", cacheControl);
        return new WebResourceResponse(
                mime,
                text ? "utf-8" : null,
                200,
                "OK",
                headers,
                new ByteArrayInputStream(bytes));
    }

    private static boolean isTextMime(String mime) {
        return "text/html".equals(mime)
                || "application/javascript".equals(mime)
                || "text/css".equals(mime)
                || "image/svg+xml".equals(mime)
                || "application/json".equals(mime)
                || "text/plain".equals(mime)
                || "application/xml".equals(mime)
                || "application/manifest+json".equals(mime);
    }

    static String remotePathFor(String path) {
        if (path == null || path.isEmpty()) return null;
        if (path.indexOf('?') >= 0 || path.indexOf('#') >= 0
                || path.indexOf('\\') >= 0 || path.indexOf('%') >= 0
                || path.contains("..")) {
            return null;
        }
        if (INDEX_APP_PATH.equals(path)) return "/";
        if (path.startsWith(ASSET_APP_PREFIX)) {
            String name = path.substring(ASSET_APP_PREFIX.length());
            if (!isValidAssetName(name)) return null;
            return ASSET_REMOTE_PREFIX + name;
        }
        if (path.startsWith(ROOT_APP_PREFIX)) {
            String name = path.substring(ROOT_APP_PREFIX.length());
            if (ROOT_FILES.contains(name)) return "/" + name;
        }
        return null;
    }

    private static boolean isValidAssetName(String name) {
        if (name == null || name.contains("..") || !ASSET_NAME.matcher(name).matches()) {
            return false;
        }
        return ASSET_EXTENSIONS.contains(extensionOf(name));
    }

    static String mimeTypeFor(String path) {
        if (path == null) return "application/octet-stream";
        String ext = extensionOf(stripQueryAndFragment(path));
        switch (ext) {
            case "html":
                return "text/html";
            case "js":
                return "application/javascript";
            case "css":
                return "text/css";
            case "svg":
                return "image/svg+xml";
            case "woff2":
                return "font/woff2";
            case "woff":
                return "font/woff";
            case "png":
                return "image/png";
            case "json":
                return "application/json";
            case "webmanifest":
                return "application/manifest+json";
            case "txt":
                return "text/plain";
            case "xml":
                return "application/xml";
            case "map":
                return "application/json";
            default:
                return "application/octet-stream";
        }
    }

    private static String stripQueryAndFragment(String path) {
        int end = path.length();
        int query = path.indexOf('?');
        if (query >= 0) end = query;
        int fragment = path.indexOf('#');
        if (fragment >= 0 && fragment < end) end = fragment;
        return path.substring(0, end);
    }

    private static String extensionOf(String path) {
        if (path == null) return "";
        int slash = path.lastIndexOf('/');
        int dot = path.lastIndexOf('.');
        if (dot <= slash || dot == path.length() - 1) return "";
        return path.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    static boolean isValidIndexHtml(String html) {
        if (html == null) return false;
        int length = html.length();
        return length >= 200 && length <= 524288
                && html.contains("id=\"root\"")
                && html.contains("./assets/")
                && html.contains("<script");
    }

    static List<String> referencedAssets(String html) {
        if (html == null) return Collections.emptyList();
        LinkedHashSet<String> names = new LinkedHashSet<>();
        Matcher matcher = ASSET_REFERENCE.matcher(html);
        while (matcher.find()) {
            names.add(matcher.group(1));
        }
        return new ArrayList<>(names);
    }

    static boolean isCriticalAsset(String path) {
        if (path == null || !path.startsWith(ASSET_APP_PREFIX)) return false;
        String lower = path.toLowerCase(Locale.ROOT);
        return lower.endsWith(".js") || lower.endsWith(".css");
    }

    private static final class HttpResult {
        final byte[] body;
        final String contentType;

        HttpResult(byte[] body, String contentType) {
            this.body = body;
            this.contentType = contentType;
        }
    }

    private static final class IndexFetch {
        final byte[] bytes;
        final String html;

        IndexFetch(byte[] bytes, String html) {
            this.bytes = bytes;
            this.html = html;
        }
    }
}
