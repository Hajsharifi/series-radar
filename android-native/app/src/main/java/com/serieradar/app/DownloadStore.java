package com.serieradar.app;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Environment;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;

/**
 * Persistent metadata for offline downloads (title, source URL, TMDB
 * identity, subtitle, status, byte counts) in SharedPreferences, so the
 * downloads list survives restarts and process death. The video files
 * themselves live in the app-specific external Downloads/videos folder:
 * no storage permission is needed on any supported Android version, and
 * MX Player opens them through our FileProvider content:// URIs.
 */
final class DownloadStore {

    private static final String PREFS = "video_downloads";
    private static final String KEY_ITEMS = "items";
    private static final Object LOCK = new Object();

    private DownloadStore() {
    }

    static File videosDir(Context context) {
        File base = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (base == null) base = new File(context.getFilesDir(), "downloads");
        File dir = new File(base, "videos");
        if (!dir.exists()) {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
        }
        return dir;
    }

    static File videoFile(Context context, JSONObject item) {
        return new File(videosDir(context), item.optString("filename", ""));
    }

    static File subtitleFile(Context context, JSONObject item) {
        String name = item.optString("subtitleFilename", "");
        return name.isEmpty() ? null : new File(videosDir(context), name);
    }

    static JSONArray load(Context context) {
        synchronized (LOCK) {
            String raw = prefs(context).getString(KEY_ITEMS, "[]");
            try {
                return new JSONArray(raw == null ? "[]" : raw);
            } catch (Exception ignored) {
                return new JSONArray();
            }
        }
    }

    static void save(Context context, JSONArray items) {
        synchronized (LOCK) {
            prefs(context).edit().putString(KEY_ITEMS, items.toString()).apply();
        }
    }

    static JSONObject find(Context context, String id) {
        if (id == null) return null;
        JSONArray items = load(context);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && id.equals(item.optString("id"))) return item;
        }
        return null;
    }

    static JSONObject findByUrl(Context context, String url) {
        if (url == null) return null;
        JSONArray items = load(context);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && url.equals(item.optString("url"))) return item;
        }
        return null;
    }

    /** Inserts or replaces one entry (matched by id), stamping updatedAt. */
    static void upsert(Context context, JSONObject entry) {
        synchronized (LOCK) {
            try {
                entry.put("updatedAt", System.currentTimeMillis());
            } catch (Exception ignored) {
                /* timestamps are best-effort */
            }
            JSONArray items = load(context);
            JSONArray out = new JSONArray();
            boolean replaced = false;
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                if (entry.optString("id").equals(item.optString("id"))) {
                    out.put(entry);
                    replaced = true;
                } else {
                    out.put(item);
                }
            }
            if (!replaced) out.put(entry);
            save(context, out);
        }
    }

    static void remove(Context context, String id) {
        synchronized (LOCK) {
            JSONArray items = load(context);
            JSONArray out = new JSONArray();
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item != null && !id.equals(item.optString("id"))) out.put(item);
            }
            save(context, out);
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }
}
