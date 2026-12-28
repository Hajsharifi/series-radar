package com.serieradar.app;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.widget.Toast;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Hands a video (streamed http(s) or a downloaded content:// file) to MX
 * Player, with the Persian subtitle riding along. Shared by MainActivity
 * (the «پخش با MX Player» action) and PlayerActivity (the one-tap fallback
 * when the internal player cannot decode a file: MKV/HEVC/AC3 support
 * depends on the phone, MX Player carries its own codecs).
 *
 * Path order, proven on Arash's phone in v1.18.2: MX Player's documented
 * explicit ActivityScreen component with video/* first (extension-derived
 * MIME types over http kept MX out of the chooser), then a package-targeted
 * generic intent, then the system player chooser so a tap never silently
 * does nothing.
 */
final class MxPlayerLauncher {

    static final String[] MX_PLAYER_PACKAGES = {
            "com.mxtech.videoplayer.ad",
            "com.mxtech.videoplayer.pro",
    };

    private MxPlayerLauncher() {
    }

    /** Result of a handoff attempt, for MainActivity's play diagnostics. */
    static final class Result {
        final String path;
        final String error;

        Result(String path, String error) {
            this.path = path;
            this.error = error;
        }
    }

    /** Generic "open this video link" intent; video/* on purpose (see above). */
    static Intent genericVideoIntent(Uri uri) {
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "video/*");
        intent.addCategory(Intent.CATEGORY_DEFAULT);
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        return intent;
    }

    /** Generic intent for a downloaded file (content://, no BROWSABLE). */
    static Intent localVideoIntent(Uri uri) {
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "video/*");
        intent.addCategory(Intent.CATEGORY_DEFAULT);
        return intent;
    }

    /**
     * Attaches a Persian subtitle. MX Player's documented API takes "subs"
     * (Uri[]), "subs.name" and "subs.filename"; "subtitles_location" is
     * VLC's equivalent, so the generic chooser path benefits too. Unknown
     * extras are ignored by other players.
     */
    static void attachSubtitle(Intent intent, Uri subtitleUri, String subtitleName) {
        if (subtitleUri == null) return;
        String name = MainActivity.sanitizeSubtitleName(subtitleName);
        intent.putExtra("subs", new Uri[] {subtitleUri});
        intent.putExtra("subs.name", new String[] {name});
        intent.putExtra("subs.filename",
                new String[] {MainActivity.subtitleFileName(name)});
        intent.putExtra("subtitles_location", subtitleUri.toString());
    }

    /** Distinct packages that can open an http(s) video link on this phone. */
    static Set<String> videoPlayerPackages(Context context) {
        Set<String> packages = new LinkedHashSet<>();
        // CCloud direct URLs are mostly plain http, so probe both schemes:
        // a player may register for one and not the other.
        for (String scheme : new String[] {"https", "http"}) {
            try {
                Intent probe = genericVideoIntent(
                        Uri.parse(scheme + "://example.invalid/video.mkv"));
                for (ResolveInfo info : context.getPackageManager()
                        .queryIntentActivities(probe, PackageManager.MATCH_DEFAULT_ONLY)) {
                    if (info.activityInfo != null && info.activityInfo.packageName != null) {
                        packages.add(info.activityInfo.packageName);
                    }
                }
            } catch (Exception ignored) {
                /* diagnostics must never break playback */
            }
        }
        return packages;
    }

    /**
     * MX Player editions actually present: installed per PackageManager
     * (visible thanks to the manifest &lt;queries&gt; entries) or able to
     * resolve a generic video link.
     */
    static List<String> detectedMxPackages(Context context, Set<String> players) {
        List<String> found = new ArrayList<>();
        for (String packageName : MX_PLAYER_PACKAGES) {
            if (isPackageInstalled(context, packageName) || players.contains(packageName)) {
                found.add(packageName);
            }
        }
        return found;
    }

    static boolean isPackageInstalled(Context context, String packageName) {
        try {
            context.getPackageManager().getPackageInfo(packageName, 0);
            return true;
        } catch (PackageManager.NameNotFoundException ignored) {
            return false;
        }
    }

    /**
     * Launches MX Player (or the chooser) for {@code uri}. Must be called on
     * the UI thread. {@code fallbackUrl} (streamed files only) opens in the
     * browser when no player accepts the intent at all.
     */
    static Result launch(Context context, Uri uri, String title, Uri subtitleUri,
                         String subtitleName, boolean localFile, String fallbackUrl) {
        String cleanTitle = title == null ? ""
                : title.replaceAll("[\\p{Cntrl}]", " ").trim();
        if (cleanTitle.length() > 200) cleanTitle = cleanTitle.substring(0, 200);

        List<String> mxPackages = detectedMxPackages(context, videoPlayerPackages(context));
        String lastError = "";
        for (String packageName : mxPackages) {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, "video/*");
                intent.setComponent(new ComponentName(
                        packageName, packageName + ".ActivityScreen"));
                if (!cleanTitle.isEmpty()) intent.putExtra("title", cleanTitle);
                attachSubtitle(intent, subtitleUri, subtitleName);
                grantLocalRead(context, packageName, uri, subtitleUri, localFile);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                context.startActivity(intent);
                return new Result("explicit:" + packageName, lastError);
            } catch (Exception e) {
                lastError = "explicit " + e.getClass().getSimpleName();
            }
            try {
                Intent intent = localFile ? localVideoIntent(uri) : genericVideoIntent(uri);
                intent.setPackage(packageName);
                if (!cleanTitle.isEmpty()) intent.putExtra("title", cleanTitle);
                attachSubtitle(intent, subtitleUri, subtitleName);
                grantLocalRead(context, packageName, uri, subtitleUri, localFile);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                        | Intent.FLAG_GRANT_READ_URI_PERMISSION);
                context.startActivity(intent);
                return new Result("package:" + packageName, lastError);
            } catch (Exception e) {
                lastError = "package " + e.getClass().getSimpleName();
            }
        }

        if (mxPackages.isEmpty()) {
            Toast.makeText(context,
                    "MX Player روی گوشی پیدا نشد؛ پخش‌کننده را انتخاب کنید",
                    Toast.LENGTH_LONG).show();
        }
        try {
            Intent intent = localFile ? localVideoIntent(uri) : genericVideoIntent(uri);
            if (!cleanTitle.isEmpty()) intent.putExtra("title", cleanTitle);
            attachSubtitle(intent, subtitleUri, subtitleName);
            if (localFile) {
                // ClipData carries the grant to whichever player is chosen,
                // for the subtitle URI as well as the video itself.
                android.content.ClipData clip =
                        android.content.ClipData.newRawUri("video", uri);
                if (subtitleUri != null) {
                    clip.addItem(new android.content.ClipData.Item(subtitleUri));
                }
                intent.setClipData(clip);
            }
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            Intent chooser = Intent.createChooser(intent, "پخش با…");
            chooser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(chooser);
            return new Result(mxPackages.isEmpty() ? "chooser-no-mx" : "chooser", lastError);
        } catch (Exception e) {
            String error = (lastError + " chooser " + e.getClass().getSimpleName()).trim();
            if (fallbackUrl != null) {
                try {
                    Intent browser = new Intent(Intent.ACTION_VIEW, Uri.parse(fallbackUrl));
                    browser.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    context.startActivity(browser);
                } catch (Exception ignored) {
                    /* nothing left to try */
                }
            }
            return new Result("browser", error);
        }
    }

    /** MX Player needs an explicit read grant for content:// extras. */
    private static void grantLocalRead(Context context, String packageName, Uri uri,
                                       Uri subtitleUri, boolean localFile) {
        if (!localFile) return;
        try {
            context.grantUriPermission(packageName, uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if (subtitleUri != null) {
                context.grantUriPermission(packageName, subtitleUri,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION);
            }
        } catch (Exception ignored) {
            /* the intent grant flag may still carry the video itself */
        }
    }
}
