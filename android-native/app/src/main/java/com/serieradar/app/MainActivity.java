package com.serieradar.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlarmManager;
import android.app.DownloadManager;
import android.content.BroadcastReceiver;
import android.content.ComponentName;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebChromeClient.FileChooserParams;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebViewClient;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.Toast;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import androidx.webkit.WebViewAssetLoader;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.security.MessageDigest;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

public class MainActivity extends Activity {

    private static final int NOTIFICATION_PERMISSION_REQUEST = 42;
    private static final String PREFS_NAME = "serieradar_prefs";
    private static final String KEY_PERMISSIONS_UPFRONT = "permissions_requested_upfront";
    private static final String KEY_PENDING_DOWNLOAD = "pending_update_download_id";
    private static final String KEY_PENDING_APK = "pending_update_apk";
    private static final String KEY_PENDING_URL = "pending_update_url";
    private static final String KEY_PENDING_VERSION = "pending_update_version";
    private static final String KEY_PENDING_SHA256 = "pending_update_sha256";
    private static final String KEY_PENDING_SIGNER = "pending_update_signer";

    /** Bundled UI shell; also the origin the remote UI is served under. */
    private static final String BUNDLED_UI_URL =
            "https://appassets.androidplatform.net/assets/web/index.html";

    private WebView webView;
    private RemoteUiLoader remoteUiLoader;
    private boolean bundledFallbackDone = false;
    private String pendingRoute = null;
    private boolean pageLoaded = false;
    private ValueCallback<Uri[]> fileChooserCallback = null;
    private static final int FILE_CHOOSER_REQUEST = 9001;

    // In-app APK update state.
    private BroadcastReceiver downloadReceiver;
    private long pendingDownloadId = -1L;
    private File pendingApk;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        int background = Color.parseColor("#070B16");
        getWindow().setStatusBarColor(background);
        getWindow().setNavigationBarColor(background);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getWindow().getDecorView().setSystemUiVisibility(0);
        }

        pendingRoute = routeFrom(getIntent());
        resumePendingUpdate();

        webView = new WebView(this);
        webView.setBackgroundColor(background);
        // targetSdk 35 enforces edge-to-edge on Android 15+: keep the web
        // UI clear of the status/navigation bars with inset padding on a
        // background-colored wrapper, instead of content sliding under
        // the bars. On older Android the insets are simply zero here.
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(background);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, insets) -> {
            Insets bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars()
                            | WindowInsetsCompat.Type.displayCutout());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return insets;
        });
        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportZoom(false);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setTextZoom(100);

        // Local assets are served through WebViewAssetLoader (no file:// access).
        settings.setAllowFileAccessFromFileURLs(false);
        settings.setAllowUniversalAccessFromFileURLs(false);

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        // Remote UI updates: RemoteUiLoader fetches the freshest web UI from
        // our own origin and serves it under this same appassets origin (so
        // localStorage, the bridge and navigation are unchanged); anything it
        // cannot provide falls through to the bundled assets below. If a
        // critical chunk fails before the page has booted, reload once from
        // the bundled shell instead of leaving a blank screen.
        remoteUiLoader = new RemoteUiLoader(this, path -> runOnUiThread(() -> {
            if (pageLoaded || bundledFallbackDone || webView == null) return;
            bundledFallbackDone = true;
            remoteUiLoader.forceBundled();
            webView.loadUrl(BUNDLED_UI_URL);
        }));

        webView.addJavascriptInterface(new ReminderBridge(), "AndroidReminders");

        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url.startsWith("data:")) {
                try {
                    int comma = url.indexOf(',');
                    String meta = url.substring(5, comma);
                    String payload = url.substring(comma + 1);
                    byte[] bytes = meta.contains("base64")
                            ? android.util.Base64.decode(payload, android.util.Base64.DEFAULT)
                            : payload.getBytes(java.nio.charset.StandardCharsets.UTF_8);
                    String name = contentDisposition == null ? "series-radar-backup.json"
                            : contentDisposition.replaceAll(".*filename=\"?([^\"\\;]+).*", "$1");
                    saveBytes(name, bytes, mimetype == null ? "application/octet-stream" : mimetype);
                } catch (Exception ignored) {
                }
                return;
            }
            openExternalLink(url);
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme();
                if ("https".equals(scheme) && "appassets.androidplatform.net".equals(uri.getHost())) {
                    return false; // let the asset loader handle it
                }
                if ("http".equals(scheme) || "https".equals(scheme)) {
                    openExternalLink(uri.toString());
                    return true;
                }
                return true; // block everything else
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("https".equals(uri.getScheme())
                        && "appassets.androidplatform.net".equals(uri.getHost())) {
                    WebResourceResponse remote = remoteUiLoader.handle(uri.getPath());
                    if (remote != null) return remote;
                }
                return assetLoader.shouldInterceptRequest(uri);
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                pageLoaded = false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                openPendingRoute();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request,
                                        WebResourceError error) {
                // Main-frame failure before boot (e.g. the bundled shell
                // itself errored): one bundled reload, never a loop.
                if (request.isForMainFrame() && !pageLoaded && !bundledFallbackDone
                        && remoteUiLoader.source() != RemoteUiLoader.Source.BUNDLED) {
                    bundledFallbackDone = true;
                    remoteUiLoader.forceBundled();
                    view.loadUrl(BUNDLED_UI_URL);
                }
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                fileChooserCallback = callback;
                Intent intent = params.createIntent();
                try {
                    startActivityForResult(intent, FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception ignored) {
                    if (fileChooserCallback != null) {
                        fileChooserCallback.onReceiveValue(null);
                        fileChooserCallback = null;
                    }
                    return false;
                }
            }
        });

        webView.loadUrl(BUNDLED_UI_URL);

        // Request required permissions upfront once, on first launch.
        requestUpfrontPermissions();
    }

    /** One-time upfront permission request: notifications + exact alarms. */
    private void requestUpfrontPermissions() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        if (prefs.getBoolean(KEY_PERMISSIONS_UPFRONT, false)) return;
        prefs.edit().putBoolean(KEY_PERMISSIONS_UPFRONT, true).apply();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(
                        new String[]{Manifest.permission.POST_NOTIFICATIONS},
                        NOTIFICATION_PERMISSION_REQUEST);
            }
        }
        openExactAlarmSettingsInternal();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == NOTIFICATION_PERMISSION_REQUEST) {
            openExactAlarmSettingsInternal();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_REQUEST && fileChooserCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getData() != null) {
                    results = new Uri[] { data.getData() };
                } else if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                }
            }
            fileChooserCallback.onReceiveValue(results);
            fileChooserCallback = null;
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String route = routeFrom(intent);
        if (route != null && !route.isEmpty()) {
            pendingRoute = route;
            openPendingRoute();
        }
    }

    /** Notification payloads carry an in-app hash route; App Links carry a URL. */
    private String routeFrom(Intent intent) {
        if (intent == null) return null;
        String route = intent.getStringExtra("route");
        if (route != null && !route.isEmpty()) return sanitizeRoute(route);
        Uri data = intent.getData();
        if (data != null) {
            String mapped = routeFromUri(data);
            if (mapped != null) return mapped;
        }
        int showId = intent.getIntExtra("showId", 0);
        return showId > 0 ? "/show/" + showId : null;
    }

    /** Maps a verified App Link to an internal hash route, allowlist only. */
    private String routeFromUri(Uri uri) {
        if (!"https".equals(uri.getScheme())) return null;
        if (!"radar.hajsharifi.online".equals(uri.getHost())) return null;
        // Share links carry the route in the fragment:
        // https://radar.hajsharifi.online:8443/#/tv/123?season=1&episode=2
        // and shared watchlists as /#/shared?d=SR1.… (never sent to a server).
        String fragment = uri.getFragment();
        if (fragment != null && fragment.startsWith("/")) {
            return sanitizeRoute(fragment);
        }
        String path = uri.getPath() == null ? "/" : uri.getPath();
        if (path.equals("/calendar")) return "/calendar";
        if (path.equals("/favorites")) return "/favorites";
        if (path.equals("/search")) {
            String q = uri.getQueryParameter("q");
            return q == null || q.isEmpty() ? "/search" : "/search?q=" + Uri.encode(q);
        }
        if (path.equals("/shared")) {
            String d = uri.getQueryParameter("d");
            return d == null ? null : sanitizeRoute("/shared?d=" + d);
        }
        String[] parts = path.split("/");
        // ["", "tv", "<id>"] or ["", "movie", "<id>"]
        if (parts.length == 3 && ("tv".equals(parts[1]) || "movie".equals(parts[1]))) {
            String id = parts[2];
            if (!id.matches("[0-9]{1,12}")) return null;
            StringBuilder route = new StringBuilder("/").append(parts[1]).append("/").append(id);
            String season = uri.getQueryParameter("season");
            String episode = uri.getQueryParameter("episode");
            String sources = uri.getQueryParameter("sources");
            StringBuilder query = new StringBuilder();
            if (season != null && season.matches("[0-9]{1,3}")) {
                query.append(query.length() == 0 ? "?" : "&").append("season=").append(season);
            }
            if (episode != null && episode.matches("[0-9]{1,4}")) {
                query.append(query.length() == 0 ? "?" : "&").append("episode=").append(episode);
            }
            if ("1".equals(sources)) {
                query.append(query.length() == 0 ? "?" : "&").append("sources=1");
            }
            return route.append(query).toString();
        }
        return null;
    }

    /**
     * A route is a hash path, never JavaScript. Allowlist only, with the
     * shared-watchlist payload pinned to its SR1 code shape. Pure logic so
     * unit tests can pin it without an Android runtime.
     */
    static String sanitizeRoute(String route) {
        if (route == null || route.length() > 10000) return null;
        if (!route.startsWith("/")) return null;
        for (int i = 0; i < route.length(); i++) {
            char c = route.charAt(i);
            if (c < 0x20 || c == '"' || c == '\'' || c == '\\' || c == '<' || c == '>' || c == ' ') {
                return null;
            }
        }
        if (route.startsWith("/shared")) {
            // /shared?d=SR1.<base64url>.<checksum> and nothing else.
            return route.matches("/shared\\?d=SR1\\.[A-Za-z0-9_-]+\\.[0-9a-f]{8}") ? route : null;
        }
        if (route.length() > 500) return null;
        if (route.matches("/(tv|movie|show)/[0-9]{1,12}(\\?(season=[0-9]{1,3}&?|episode=[0-9]{1,4}&?|sources=1&?)*)?")) {
            return route;
        }
        for (String allowed : new String[]{"/calendar", "/search", "/favorites", "/settings", "/downloads", "/my-radar", "/movies"}) {
            if (route.equals(allowed) || route.startsWith(allowed + "?")) return route;
        }
        return null;
    }

    /** Fragment of a share link ("#/tv/123?…") to an internal route, or null. */
    static String routeFromFragment(String fragment) {
        if (fragment == null) return null;
        String route = fragment.startsWith("#") ? fragment.substring(1) : fragment;
        return sanitizeRoute(route);
    }

    private void openPendingRoute() {
        if (!pageLoaded || pendingRoute == null || pendingRoute.isEmpty() || webView == null) return;
        String route = pendingRoute;
        pendingRoute = null;
        String safe = sanitizeRoute(route);
        if (safe == null) return;
        webView.evaluateJavascript("window.location.hash = " + JSONObject.quote("#" + safe) + ";", null);
    }

    private void requestNotificationPermissionInternal() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return;
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                == PackageManager.PERMISSION_GRANTED) {
            return;
        }
        runOnUiThread(() -> requestPermissions(
                new String[]{Manifest.permission.POST_NOTIFICATIONS},
                NOTIFICATION_PERMISSION_REQUEST));
    }

    private void openExactAlarmSettingsInternal() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return;
        AlarmManager manager = (AlarmManager) getSystemService(ALARM_SERVICE);
        if (manager == null || manager.canScheduleExactAlarms()) return;
        runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                intent.putExtra("android.provider.extra.PACKAGE_NAME", getPackageName());
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (Exception ignored) {
                /* some ROMs hide this screen */
            }
        });
    }

    /** Opens external links (trailer, GitHub) in the proper external app. */
    private void openExternalLink(String url) {
        if (url == null) return;
        Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (Exception ignored) {
            return;
        }
        String scheme = uri.getScheme();
        // magnet: links from the sources panel open in the user's torrent app.
        if (!"http".equals(scheme) && !"https".equals(scheme) && !"magnet".equals(scheme)) return;
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, uri);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception ignored) {
            /* no browser installed */
        }
    }

    /**
     * Validates a share request from the WebView: non-empty text, bounded
     * sizes. Returns {subject, text} or null. Pure logic for unit tests.
     */
    static String[] sharePayload(String title, String text) {
        if (text == null) return null;
        String cleanText = text.trim();
        if (cleanText.isEmpty() || cleanText.length() > 12000) return null;
        String cleanTitle = title == null ? "" : title.trim();
        if (cleanTitle.length() > 200) cleanTitle = cleanTitle.substring(0, 200);
        return new String[]{cleanTitle, cleanText};
    }

    /** Android share sheet (ACTION_SEND text/plain chooser). */
    private void openShareSheet(String title, String text) {
        try {
            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType("text/plain");
            if (!title.isEmpty()) {
                intent.putExtra(Intent.EXTRA_SUBJECT, title);
                intent.putExtra(Intent.EXTRA_TITLE, title);
            }
            intent.putExtra(Intent.EXTRA_TEXT, text);
            Intent chooser = Intent.createChooser(intent, "اشتراک‌گذاری");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(chooser);
        } catch (Exception ignored) {
            Toast.makeText(this, "اشتراک‌گذاری ممکن نشد", Toast.LENGTH_SHORT).show();
        }
    }

    // MX Player editions live in MxPlayerLauncher (shared with the internal
    // player's one-tap fallback).

    /** Only plain http(s) URLs with a host may reach an external player. */
    static boolean isHttpVideoUrl(String url) {
        if (url == null || url.length() > 8192) return false;
        try {
            java.net.URI uri = new java.net.URI(url.trim());
            String scheme = uri.getScheme();
            return ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                    && uri.getHost() != null && !uri.getHost().isEmpty()
                    && uri.getUserInfo() == null;
        } catch (Exception ignored) {
            return false;
        }
    }

    /** MIME type from the URL path extension; MX Player keys off this. */
    static String videoMimeTypeForUrl(String url) {
        String path = url == null ? "" : url;
        int cut = path.length();
        int q = path.indexOf('?');
        if (q >= 0) cut = Math.min(cut, q);
        int h = path.indexOf('#');
        if (h >= 0) cut = Math.min(cut, h);
        path = path.substring(0, cut).toLowerCase(java.util.Locale.ROOT);
        if (path.endsWith(".mkv")) return "video/x-matroska";
        if (path.endsWith(".mp4") || path.endsWith(".m4v")) return "video/mp4";
        if (path.endsWith(".webm")) return "video/webm";
        if (path.endsWith(".avi")) return "video/x-msvideo";
        if (path.endsWith(".mov")) return "video/quicktime";
        if (path.endsWith(".ts") || path.endsWith(".m2ts") || path.endsWith(".mts")) return "video/mp2t";
        if (path.endsWith(".m3u8")) return "application/x-mpegURL";
        if (path.endsWith(".flv")) return "video/x-flv";
        if (path.endsWith(".wmv")) return "video/x-ms-wmv";
        if (path.endsWith(".3gp")) return "video/3gpp";
        return "video/*";
    }

    private boolean isPackageInstalled(String packageName) {
        return MxPlayerLauncher.isPackageInstalled(this, packageName);
    }

    /**
     * The generic "open this video link" intent. The MIME type is video/*
     * on purpose: an extension-derived type such as video/x-matroska over http
     * is not registered by every player (MX Player included on some
     * builds), which silently dropped MX Player from the chooser.
     */
    static Intent genericVideoIntent(Uri uri) {
        return MxPlayerLauncher.genericVideoIntent(uri);
    }

    /** Distinct packages that can open an http(s) video link on this phone. */
    private java.util.Set<String> videoPlayerPackages() {
        return MxPlayerLauncher.videoPlayerPackages(this);
    }

    /**
     * MX Player editions actually present: installed per PackageManager
     * (visible thanks to the manifest <queries> entries) or able to resolve
     * a generic video link. The only real MX Player packages are .ad (free)
     * and .pro; beta/regional builds reuse them.
     */
    private java.util.List<String> detectedMxPackages(java.util.Set<String> players) {
        return MxPlayerLauncher.detectedMxPackages(this, players);
    }

    private static final String KEY_LAST_PLAY_PATH = "last_play_path";
    private static final String KEY_LAST_PLAY_ERROR = "last_play_error";
    private static final String KEY_LAST_PLAY_SUBTITLE = "last_play_subtitle";

    /** Remembers which intent path the last tap took, for diagnostics. */
    private void recordPlayAttempt(String path, String error) {
        recordPlayAttempt(path, error, false);
    }

    private void recordPlayAttempt(String path, String error, boolean subtitleAttached) {
        try {
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
                    .putString(KEY_LAST_PLAY_PATH, path)
                    .putString(KEY_LAST_PLAY_ERROR, error == null ? "" : error)
                    .putBoolean(KEY_LAST_PLAY_SUBTITLE, subtitleAttached)
                    .apply();
        } catch (Exception ignored) {
            /* diagnostics must never break playback */
        }
    }

    /** JSON for the web UI: which MX Player editions exist, how many video
     * players Android offers for an http(s) video link, and which intent
     * path the last play tap took (with the error class, if any). */
    private String playerDiagnosticsJson() {
        try {
            java.util.Set<String> players = videoPlayerPackages();
            java.util.List<String> mx = detectedMxPackages(players);
            boolean mxInChooser = false;
            for (String packageName : mx) {
                if (players.contains(packageName)) mxInChooser = true;
            }
            JSONObject out = new JSONObject();
            out.put("mxPackages", new JSONArray(mx));
            out.put("mxInChooser", mxInChooser);
            out.put("videoPlayerCount", players.size());
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
            out.put("lastPlayPath", prefs.getString(KEY_LAST_PLAY_PATH, ""));
            out.put("lastPlayError", prefs.getString(KEY_LAST_PLAY_ERROR, ""));
            out.put("lastPlaySubtitle", prefs.getBoolean(KEY_LAST_PLAY_SUBTITLE, false));
            return out.toString();
        } catch (Exception ignored) {
            return "{\"mxPackages\":[],\"mxInChooser\":false,\"videoPlayerCount\":0}";
        }
    }


    /** Display name for an attached subtitle: control-free, bounded. */
    static String sanitizeSubtitleName(String name) {
        String clean = name == null ? ""
                : name.replaceAll("[\\p{Cntrl}]", " ").trim();
        if (clean.length() > 60) clean = clean.substring(0, 60).trim();
        return clean.isEmpty() ? "فارسی" : clean;
    }

    /** Filename MX Player sees for the subtitle; always ends in .srt. */
    static String subtitleFileName(String name) {
        String base = sanitizeSubtitleName(name)
                .replaceAll("[^\\p{L}\\p{N}._-]+", "-")
                .replaceAll("^-+|-+$", "");
        if (base.toLowerCase(java.util.Locale.ROOT).endsWith(".srt")) {
            base = base.substring(0, base.length() - 4);
        }
        return (base.isEmpty() ? "fa" : base) + ".srt";
    }

    /**
     * Attaches a Persian subtitle to a player intent. MX Player's documented
     * API takes "subs" (Uri[]), "subs.name" (String[]) and "subs.filename"
     * (String[]); the subtitle itself is fetched by MX Player from our API
     * origin as a normalized UTF-8 .srt over HTTPS. "subtitles_location" is
     * VLC's equivalent, so the generic chooser path benefits too. Unknown
     * extras are ignored by other players.
     */
    private static void attachSubtitle(Intent intent, Uri subtitleUri, String subtitleName) {
        MxPlayerLauncher.attachSubtitle(intent, subtitleUri, subtitleName);
    }

    /**
     * Plays a direct (CCloud) file in MX Player on the phone. The file hosts
     * only answer Iranian networks, so playback must happen on-device, never
     * through the server. MX Player is addressed by its documented explicit
     * ActivityScreen component first (bypasses intent-filter matching, which
     * is what kept it out of the chooser), then by package with a generic
     * video/* intent. If no MX Player edition is present (or it refuses),
     * fall back to the generic player chooser so a tap never silently does
     * nothing, and say so when MX Player simply is not installed.
     */
    private void playInMxPlayer(String url, String title) {
        playInMxPlayer(url, title, null, null);
    }

    private void playInMxPlayer(String url, String title,
                                String subtitleUrl, String subtitleName) {
        if (!isHttpVideoUrl(url)) return;
        // A bad subtitle URL must never block playback: it is dropped and
        // the file plays alone, exactly like before this feature.
        Uri subtitleUri = isHttpVideoUrl(subtitleUrl)
                ? Uri.parse(subtitleUrl.trim()) : null;
        playUri(Uri.parse(url.trim()), title, subtitleUri, subtitleName, false, url);
    }

    /**
     * Shared MX Player handoff for streamed (http) and downloaded
     * (content://) files: explicit ActivityScreen component first, then
     * package-targeted generic intent, then the player chooser. Downloaded
     * subtitles ride along as a granted content:// URI in the same extras
     * MX Player already accepts for streamed subtitles.
     */
    private void playUri(Uri uri, String title, Uri subtitleUri,
                         String subtitleName, boolean localFile, String fallbackUrl) {
        MxPlayerLauncher.Result result = MxPlayerLauncher.launch(
                this, uri, title, subtitleUri, subtitleName, localFile, fallbackUrl);
        recordPlayAttempt(result.path, result.error, subtitleUri != null);
    }


    /** Generic intent for a downloaded file (content://, no BROWSABLE). */
    private Intent localVideoIntent(Uri uri) {
        return MxPlayerLauncher.localVideoIntent(uri);
    }

    /**
     * «پخش داخلی»: opens PlayerActivity (Media3 ExoPlayer) for a streamed
     * CCloud file or a downloaded offline file, with the Persian subtitle
     * attached. Payload (JSON from the web UI):
     * {url, title, subtitleUrl, subtitleName, mediaKey, downloadId}.
     * Validation: streamed files must be plain http(s) with a host and no
     * credentials; downloaded files are resolved from DownloadStore by id,
     * so the web layer can never point the player at an arbitrary path.
     * Returns false when the request is invalid or the file is gone, so the
     * web UI can fall back to MX Player.
     */
    private boolean playInternal(String payloadJson) {
        try {
            JSONObject payload = new JSONObject(payloadJson == null ? "{}" : payloadJson);
            String title = payload.optString("title", "");
            String mediaKey = PlayerLogic.sanitizeMediaKey(payload.optString("mediaKey", ""));
            String downloadId = payload.optString("downloadId", "").trim();

            Intent intent = new Intent(this, PlayerActivity.class);
            if (!downloadId.isEmpty()) {
                JSONObject item = DownloadStore.find(getApplicationContext(), downloadId);
                if (item == null) return false;
                File video = DownloadStore.videoFile(getApplicationContext(), item);
                if (!video.exists() || video.length() == 0) {
                    runOnUiThread(() -> Toast.makeText(this,
                            "فایل دانلودشده روی گوشی پیدا نشد", Toast.LENGTH_LONG).show());
                    return false;
                }
                intent.putExtra(PlayerActivity.EXTRA_LOCAL_PATH, video.getAbsolutePath());
                File subtitle = DownloadStore.subtitleFile(getApplicationContext(), item);
                if (subtitle != null && subtitle.exists() && subtitle.length() > 0) {
                    intent.putExtra(PlayerActivity.EXTRA_SUBTITLE_LOCAL_PATH,
                            subtitle.getAbsolutePath());
                }
                if (title.isEmpty()) title = item.optString("title", "");
                if (mediaKey.isEmpty()) mediaKey = "download:" + downloadId;
                intent.putExtra(PlayerActivity.EXTRA_SUBTITLE_NAME,
                        item.optString("subtitleName", "فارسی"));
            } else {
                String url = payload.optString("url", "").trim();
                if (!isHttpVideoUrl(url)) return false;
                intent.putExtra(PlayerActivity.EXTRA_URL, url);
                String subtitleUrl = payload.optString("subtitleUrl", "").trim();
                if (isHttpVideoUrl(subtitleUrl)) {
                    intent.putExtra(PlayerActivity.EXTRA_SUBTITLE_URL, subtitleUrl);
                }
                intent.putExtra(PlayerActivity.EXTRA_SUBTITLE_NAME,
                        payload.optString("subtitleName", "فارسی"));
            }
            // Subtitle choices for mid-playback switching + resolved next
            // episode for autoplay. URLs are re-validated in the player;
            // a bad next-episode URL is dropped here so autoplay is never
            // promised on garbage.
            org.json.JSONArray options = payload.optJSONArray("subtitleOptions");
            if (options != null && options.length() > 0) {
                intent.putExtra(PlayerActivity.EXTRA_SUBTITLE_OPTIONS,
                        options.toString());
            }
            JSONObject next = payload.optJSONObject("nextEpisode");
            if (next != null && isHttpVideoUrl(next.optString("url", ""))) {
                intent.putExtra(PlayerActivity.EXTRA_NEXT_EPISODE, next.toString());
            }
            String nextLabel = payload.optString("nextEpisodeLabel", "").trim();
            if (nextLabel.matches("S\\d{1,3}E\\d{1,4}")) {
                intent.putExtra(PlayerActivity.EXTRA_NEXT_LABEL, nextLabel);
            }
            intent.putExtra(PlayerActivity.EXTRA_TITLE, title);
            intent.putExtra(PlayerActivity.EXTRA_MEDIA_KEY, mediaKey);
            runOnUiThread(() -> {
                recordPlayAttempt("internal", "",
                        intent.hasExtra(PlayerActivity.EXTRA_SUBTITLE_URL)
                                || intent.hasExtra(PlayerActivity.EXTRA_SUBTITLE_LOCAL_PATH));
                startActivity(intent);
            });
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    /**
     * Plays a finished offline download in MX Player (airplane-mode safe:
     * video and Persian subtitle are both local files handed over as
     * granted content:// URIs). Returns false when the file is gone.
     */
    private boolean playDownload(String id) {
        JSONObject item = DownloadStore.find(getApplicationContext(), id);
        if (item == null) return false;
        File video = DownloadStore.videoFile(getApplicationContext(), item);
        if (!video.exists() || video.length() == 0) {
            runOnUiThread(() -> Toast.makeText(this,
                    "فایل دانلودشده روی گوشی پیدا نشد", Toast.LENGTH_LONG).show());
            return false;
        }
        Uri videoUri;
        Uri subtitleUri = null;
        try {
            videoUri = FileProvider.getUriForFile(getApplicationContext(),
                    "com.serieradar.app.fileprovider", video);
            File subtitle = DownloadStore.subtitleFile(getApplicationContext(), item);
            if (subtitle != null && subtitle.exists() && subtitle.length() > 0) {
                subtitleUri = FileProvider.getUriForFile(getApplicationContext(),
                        "com.serieradar.app.fileprovider", subtitle);
            }
        } catch (Exception ignored) {
            return false;
        }
        String subtitleName = item.optString("subtitleName", "فارسی");
        final Uri finalVideoUri = videoUri;
        final Uri finalSubtitleUri = subtitleUri;
        runOnUiThread(() -> playUri(finalVideoUri, item.optString("title", ""),
                finalSubtitleUri, subtitleName, true, null));
        return true;
    }

    private long appVersionCode() {
        try {
            android.content.pm.PackageInfo info =
                    getPackageManager().getPackageInfo(getPackageName(), 0);
            return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? info.getLongVersionCode() : info.versionCode;
        } catch (Exception ignored) {
            return 0L;
        }
    }

    private String appVersionName() {
        try {
            String name = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            return name == null ? "" : name;
        } catch (Exception ignored) {
            return "";
        }
    }

    private void setBarsColor(String color) {
        try {
            int parsed = Color.parseColor(color);
            getWindow().setStatusBarColor(parsed);
            getWindow().setNavigationBarColor(parsed);
        } catch (Exception ignored) {
            /* keep current colors */
        }
    }

    /**
     * Verified in-app update from the manifest on our own origin: the APK
     * is downloaded, then its sha256 and signer fingerprint must match
     * the manifest before the installer ever sees it. Returns false when
     * the request itself is invalid (untrusted URL / malformed digests).
     */
    private boolean downloadApkVerified(String url, String version,
                                        String sha256, String signerSha256) {
        if (!UpdateLogic.isTrustedUpdateUrl(url)
                || !UpdateLogic.isValidVersionLabel(version)
                || UpdateLogic.normalizeHexDigest(sha256).isEmpty()
                || UpdateLogic.normalizeHexDigest(signerSha256).isEmpty()) {
            return false;
        }
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
                .putString(KEY_PENDING_SHA256,
                        UpdateLogic.normalizeHexDigest(sha256))
                .putString(KEY_PENDING_SIGNER,
                        UpdateLogic.normalizeHexDigest(signerSha256))
                .apply();
        runOnUiThread(() -> downloadApk(url, version));
        return true;
    }

    private static String sha256Hex(File file) {
        try (FileInputStream in = new FileInputStream(file)) {
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                digest.update(buffer, 0, read);
            }
            StringBuilder out = new StringBuilder();
            for (byte b : digest.digest()) {
                out.append(String.format(java.util.Locale.ROOT, "%02x", b));
            }
            return out.toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    /** Signer certificate sha256 of an APK file, "" when unreadable. */
    private String apkSignerSha256(File apk) {
        try {
            int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    ? android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES
                    : android.content.pm.PackageManager.GET_SIGNATURES;
            android.content.pm.PackageInfo info = getPackageManager()
                    .getPackageArchiveInfo(apk.getAbsolutePath(), flags);
            if (info == null) return "";
            android.content.pm.Signature[] signatures;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                    && info.signingInfo != null) {
                signatures = info.signingInfo.getApkContentsSigners();
            } else {
                signatures = info.signatures;
            }
            if (signatures == null || signatures.length == 0) return "";
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            StringBuilder out = new StringBuilder();
            for (byte b : digest.digest(signatures[0].toByteArray())) {
                out.append(String.format(java.util.Locale.ROOT, "%02x", b));
            }
            return out.toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    /**
     * Gate before the installer: when the manifest digests are on record,
     * a checksum or signer mismatch deletes the file and says so in
     * Persian instead of installing. No digests on record (legacy plain
     * download path) installs as before.
     */
    private boolean verifyPendingApk(File apk) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String expectedSha = prefs.getString(KEY_PENDING_SHA256, null);
        String expectedSigner = prefs.getString(KEY_PENDING_SIGNER, null);
        if (expectedSha == null || expectedSigner == null) return true;
        boolean ok = UpdateLogic.verifyDownloadedApk(
                expectedSha, sha256Hex(apk),
                expectedSigner, apkSignerSha256(apk));
        prefs.edit().remove(KEY_PENDING_SHA256)
                .remove(KEY_PENDING_SIGNER).apply();
        if (!ok) {
            try {
                if (apk.exists()) apk.delete();
            } catch (Exception ignored) {
                /* best effort */
            }
            runOnUiThread(() -> Toast.makeText(this,
                    "فایل به‌روزرسانی با checksum یا امضای مورد انتظار جور نبود و نصب نشد",
                    Toast.LENGTH_LONG).show());
        }
        return ok;
    }

    /** Downloads the release APK via DownloadManager, then opens the installer. */
    private void downloadApk(String url, String version) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getPackageManager().canRequestPackageInstalls()) {
            // Remember the request so returning from the settings screen
            // resumes the download instead of asking the user to tap again.
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
                    .putString(KEY_PENDING_URL, url)
                    .putString(KEY_PENDING_VERSION, version)
                    .apply();
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES);
                intent.setData(Uri.parse("package:" + getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (Exception ignored) {
                openExternalLink(url);
            }
            return;
        }
        // Only allow APK downloads from trusted hosts over HTTPS.
        Uri apkUri;
        try {
            apkUri = Uri.parse(url);
        } catch (Exception ignored) {
            return;
        }
        if (!"https".equals(apkUri.getScheme())) {
            openExternalLink(url);
            return;
        }
        String host = apkUri.getHost();
        boolean trustedHost = host != null && (
                host.equals("github.com") ||
                host.equals("objects.githubusercontent.com") ||
                host.equals("release-assets.githubusercontent.com") ||
                host.equals("radar.hajsharifi.online"));
        if (!trustedHost) {
            openExternalLink(url);
            return;
        }
        if (version == null || !version.matches("[0-9A-Za-z._-]+")) {
            return;
        }
        try {
            File dir = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "updates");
            if (!dir.exists() && !dir.mkdirs()) return;
            File target = new File(dir, "series-radar-" + version + ".apk");
            if (target.exists() && !target.delete()) return;
            pendingApk = target;

            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
            request.setTitle("Series Radar " + version);
            request.setDescription("در حال دانلود بستهٔ به‌روزرسانی…");
            request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            request.setDestinationUri(Uri.fromFile(target));

            DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
            if (manager == null) return;
            pendingDownloadId = manager.enqueue(request);
            getSharedPreferences(PREFS_NAME, MODE_PRIVATE).edit()
                    .putLong(KEY_PENDING_DOWNLOAD, pendingDownloadId)
                    .putString(KEY_PENDING_APK, target.getAbsolutePath())
                    .remove(KEY_PENDING_URL)
                    .remove(KEY_PENDING_VERSION)
                    .apply();

            if (downloadReceiver != null) {
                try { unregisterReceiver(downloadReceiver); } catch (Exception ignored) { }
            }
            downloadReceiver = new BroadcastReceiver() {
                @Override
                public void onReceive(Context context, Intent intent) {
                    if (pendingDownloadId < 0 || pendingApk == null) return;
                    long id = intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L);
                    if (id != pendingDownloadId) return;
                    if (verifyPendingApk(pendingApk)) {
                        installApk(pendingApk, url);
                    }
                }
            };
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(downloadReceiver, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE), Context.RECEIVER_NOT_EXPORTED);
            } else {
                registerReceiver(downloadReceiver, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE));
            }
        } catch (Exception ignored) {
            openExternalLink(url);
        }
    }

    /** A completed download or a returning user must both reach the installer. */
    private void resumePendingUpdate() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        String url = prefs.getString(KEY_PENDING_URL, null);
        String version = prefs.getString(KEY_PENDING_VERSION, null);
        if (url != null && version != null
                && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && getPackageManager().canRequestPackageInstalls()) {
            prefs.edit().remove(KEY_PENDING_URL).remove(KEY_PENDING_VERSION).apply();
            downloadApk(url, version);
            return;
        }
        long id = prefs.getLong(KEY_PENDING_DOWNLOAD, -1L);
        String path = prefs.getString(KEY_PENDING_APK, null);
        if (id < 0 || path == null) return;
        DownloadManager manager = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
        if (manager == null) return;
        try (android.database.Cursor cursor = manager.query(
                new DownloadManager.Query().setFilterById(id))) {
            if (cursor == null || !cursor.moveToFirst()) return;
            int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            if (status != DownloadManager.STATUS_SUCCESSFUL) return;
            File apk = new File(path);
            if (!apk.exists()) return;
            if (verifyPendingApk(apk)) {
                installApk(apk, null);
            }
            prefs.edit().remove(KEY_PENDING_DOWNLOAD).remove(KEY_PENDING_APK).apply();
        } catch (Exception ignored) {
            /* keep the pending state for the next launch */
        }
    }

    private void installApk(File apk, String fallbackUrl) {
        try {
            Uri uri;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                uri = FileProvider.getUriForFile(
                        getApplicationContext(),
                        "com.serieradar.app.fileprovider",
                        apk);
            } else {
                uri = Uri.fromFile(apk);
            }
            Intent install = new Intent(Intent.ACTION_VIEW);
            install.setDataAndType(uri, "application/vnd.android.package-archive");
            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(install);
        } catch (Exception ignored) {
            if (fallbackUrl != null) openExternalLink(fallbackUrl);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumePendingUpdate();
        // Returning from the internal player (or anywhere): let the web UI
        // fold the native resume points into «ادامه تماشا» right away.
        if (webView != null && pageLoaded) {
            webView.evaluateJavascript(
                    "window.dispatchEvent(new Event('sr-internal-progress'));", null);
        }
    }

    @Override
    protected void onDestroy() {
        if (downloadReceiver != null) {
            try { unregisterReceiver(downloadReceiver); } catch (Exception ignored) { }
        }
        super.onDestroy();
    }

    private class ReminderBridge {
        @JavascriptInterface
        public void sync(String payload) {
            ReminderScheduler.sync(getApplicationContext(), payload);
        }

        @JavascriptInterface
        public void syncMovieWatchlist(String payload) {
            WatchlistScheduler.sync(getApplicationContext(), payload);
        }

        @JavascriptInterface
        public String backgroundCheckStatus() {
            return WatchlistScheduler.statusJson(getApplicationContext());
        }

        @JavascriptInterface
        public void checkMovieWatchlistNow() {
            WatchlistScheduler.triggerNow(getApplicationContext());
        }

        @JavascriptInterface
        public void syncDownloadWatchlist(String payload) {
            DownloadsScheduler.sync(getApplicationContext(), payload);
            // Check right away when the starred list changes, so a newly
            // starred title does not wait up to an hour for its first notice.
            // triggerNow is internally throttled to one run per 30 seconds.
            DownloadsScheduler.triggerNow(getApplicationContext());
        }

        @JavascriptInterface
        public String downloadLinksStatus() {
            return DownloadsScheduler.statusJson(getApplicationContext());
        }

        @JavascriptInterface
        public void checkDownloadLinksNow() {
            DownloadsScheduler.triggerNow(getApplicationContext());
        }

        @JavascriptInterface
        public void syncAvailabilityWatchlist(String payload) {
            AvailabilityScheduler.sync(getApplicationContext(), payload);
            // Check right away when the followed list changes, so a newly
            // followed series does not wait up to an hour (throttled to 30s).
            AvailabilityScheduler.triggerNow(getApplicationContext());
        }

        @JavascriptInterface
        public String availabilityStatus() {
            return AvailabilityScheduler.statusJson(getApplicationContext());
        }

        @JavascriptInterface
        public void checkAvailabilityNow() {
            AvailabilityScheduler.triggerNow(getApplicationContext());
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            requestNotificationPermissionInternal();
        }

        @JavascriptInterface
        public void openExactAlarmSettings() {
            runOnUiThread(() -> {
                boolean opened = false;
                // Primary: dedicated exact-alarm permission screen (Android 12+).
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    try {
                        Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
                        intent.putExtra("android.provider.extra.PACKAGE_NAME", getPackageName());
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                        opened = true;
                    } catch (Exception ignored) {
                        /* some ROMs hide this screen - try fallbacks */
                    }
                }
                // Fallback 1: app notification settings (works on all Android 8+).
                if (!opened && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    try {
                        Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                        intent.putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName());
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                        opened = true;
                    } catch (Exception ignored) {
                        /* keep trying */
                    }
                }
                // Fallback 2: generic app details screen.
                if (!opened) {
                    try {
                        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                        intent.setData(Uri.parse("package:" + getPackageName()));
                        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        startActivity(intent);
                    } catch (Exception ignored) {
                        /* nothing else we can do */
                    }
                }
            });
        }

        @JavascriptInterface
        public boolean shareText(String title, String text) {
            String[] payload = sharePayload(title, text);
            if (payload == null) return false;
            runOnUiThread(() -> openShareSheet(payload[0], payload[1]));
            return true;
        }

        @JavascriptInterface
        public void openExternal(String url) {
            runOnUiThread(() -> openExternalLink(url));
        }

        @JavascriptInterface
        public void playInMxPlayer(String url, String title) {
            runOnUiThread(() -> MainActivity.this.playInMxPlayer(url, title));
        }

        @JavascriptInterface
        public void playInMxPlayerWithSubtitle(String url, String title,
                                               String subtitleUrl, String subtitleName) {
            runOnUiThread(() -> MainActivity.this.playInMxPlayer(
                    url, title, subtitleUrl, subtitleName));
        }

        @JavascriptInterface
        public String playerDiagnostics() {
            return MainActivity.this.playerDiagnosticsJson();
        }

        /** Where the running web UI came from (remote/cached/bundled) plus
         * the Android shell version, so Settings can show version skew. */
        @JavascriptInterface
        public String uiSourceInfo() {
            try {
                JSONObject out = new JSONObject();
                out.put("source", remoteUiLoader.source().name()
                        .toLowerCase(java.util.Locale.ROOT));
                out.put("appVersion", appVersionName());
                out.put("appVersionCode", appVersionCode());
                out.put("fetchedAt", remoteUiLoader.sourceFetchedAt());
                out.put("hashStatus", remoteUiLoader.hashStatus());
                out.put("uiVersion", remoteUiLoader.uiVersion());
                out.put("indexSha256", remoteUiLoader.indexSha256());
                return out.toString();
            } catch (Exception ignored) {
                return "{\"source\":\"bundled\",\"appVersion\":\"\",\"fetchedAt\":0}";
            }
        }

        @JavascriptInterface
        public String startDownload(String payloadJson) {
            return OfflineDownloads.start(getApplicationContext(), payloadJson);
        }

        @JavascriptInterface
        public String listDownloads() {
            return OfflineDownloads.listJson(getApplicationContext());
        }

        @JavascriptInterface
        public boolean pauseDownload(String id) {
            return OfflineDownloads.pause(getApplicationContext(), id);
        }

        @JavascriptInterface
        public boolean resumeDownload(String id) {
            return OfflineDownloads.resume(getApplicationContext(), id);
        }

        @JavascriptInterface
        public boolean cancelDownload(String id) {
            return OfflineDownloads.delete(getApplicationContext(), id);
        }

        @JavascriptInterface
        public boolean deleteDownload(String id) {
            return OfflineDownloads.delete(getApplicationContext(), id);
        }

        /** Move a queued download up/down in the queue (v1.30). */
        @JavascriptInterface
        public boolean moveDownload(String id, int direction) {
            return OfflineDownloads.move(getApplicationContext(), id, direction);
        }

        /** Save a PNG (weekly card) from base64 into Downloads (v1.30). */
        @JavascriptInterface
        public boolean saveImageFile(String filename, String base64Png) {
            try {
                if (base64Png == null || base64Png.length() > 8_000_000) {
                    return false;
                }
                String name = filename == null ? "series-radar-week.png" : filename;
                if (!name.matches("[A-Za-z0-9._-]{1,80}\\.png")) {
                    name = "series-radar-week.png";
                }
                byte[] bytes = android.util.Base64.decode(
                        base64Png, android.util.Base64.DEFAULT);
                if (bytes.length < 8
                        || (bytes[0] & 0xFF) != 0x89
                        || bytes[1] != 'P' || bytes[2] != 'N' || bytes[3] != 'G') {
                    return false;
                }
                return saveBytes(name, bytes, "image/png",
                        "کارت تصویری در Downloads ذخیره شد");
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean playDownload(String id) {
            return MainActivity.this.playDownload(id);
        }

        /** Internal Media3 player; false = invalid request, web falls back. */
        @JavascriptInterface
        public boolean playInternal(String payloadJson) {
            return MainActivity.this.playInternal(payloadJson);
        }

        /** Resume points from the internal player, for «ادامه تماشا». */
        @JavascriptInterface
        public String internalPlaybackProgress() {
            return PlayerProgressStore.listJson(getApplicationContext());
        }

        @JavascriptInterface
        public void setSystemBarsColor(String color) {
            runOnUiThread(() -> setBarsColor(color));
        }

        @JavascriptInterface
        public boolean downloadAndInstallVerified(String url, String version,
                                                  String sha256,
                                                  String signerSha256) {
            return downloadApkVerified(url, version, sha256, signerSha256);
        }

        @JavascriptInterface
        public void downloadAndInstall(String url, String version) {
            runOnUiThread(() -> downloadApk(url, version));
        }

        @JavascriptInterface
        public void updateWidgetData(String json) {
            try {
                JSONArray items = new JSONArray(json);
                WidgetProvider.saveWidgetData(getApplicationContext(), items);
            } catch (Exception e) {
                // ignore
            }
        }

        @JavascriptInterface
        public boolean saveCalendarFile(String filename, String content) {
            return saveCalendar(filename, content);
        }

        @JavascriptInterface
        public boolean saveBackupFile(String filename, String content) {
            return saveFile(filename, content, "application/json", "فایل پشتیبان در Downloads ذخیره شد");
        }
    }

    /** Saves an .ics file where the user can find it without extra permissions. */
    private boolean saveCalendar(String filename, String content) {
        return saveFile(filename, content, "text/calendar", "فایل تقویم در Downloads ذخیره شد");
    }

    /** Generic file saver used by calendar, backup export, etc. */
    private boolean saveFile(String filename, String content, String mime, String toastMessage) {
        return saveBytes(filename, content.getBytes(StandardCharsets.UTF_8), mime, toastMessage);
    }

    private boolean saveBytes(String filename, byte[] bytes, String mime) {
        return saveBytes(filename, bytes, mime, "فایل ذخیره شد");
    }

    private boolean saveBytes(String filename, byte[] bytes, String mime, String toastMessage) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContentValues values = new ContentValues();
                values.put(MediaStore.Downloads.DISPLAY_NAME, filename);
                values.put(MediaStore.Downloads.MIME_TYPE, mime);
                values.put(MediaStore.Downloads.IS_PENDING, 1);
                Uri uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (uri == null) return false;
                try (OutputStream out = getContentResolver().openOutputStream(uri)) {
                    if (out == null) return false;
                    out.write(bytes);
                }
                values.clear();
                values.put(MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(uri, values, null, null);
                runOnUiThread(() -> Toast.makeText(this, toastMessage, Toast.LENGTH_LONG).show());
                return true;
            }
            File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) dir = new File(getFilesDir(), "downloads");
            if (!dir.exists() && !dir.mkdirs()) return false;
            File target = new File(dir, filename);
            try (FileOutputStream out = new FileOutputStream(target)) {
                out.write(bytes);
            }
            final String path = target.getAbsolutePath();
            runOnUiThread(() -> Toast.makeText(this, toastMessage + ": " + path, Toast.LENGTH_LONG).show());
            return true;
        } catch (Exception error) {
            runOnUiThread(() -> Toast.makeText(this, "ذخیرهٔ فایل ممکن نشد", Toast.LENGTH_SHORT).show());
            return false;
        }
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
