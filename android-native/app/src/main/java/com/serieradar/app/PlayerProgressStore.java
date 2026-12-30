package com.serieradar.app;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Internal-player resume points, keyed by the web UI's media key
 * ("tv:&lt;tmdbId&gt;:s&lt;season&gt;e&lt;episode&gt;", "movie:&lt;tmdbId&gt;",
 * "download:&lt;id&gt;"). Stored in SharedPreferences as one JSON object so
 * the web layer can read every position back through the bridge and fold it
 * into «ادامه تماشا» (localStorage) when the player closes. Nothing leaves
 * the phone.
 */
final class PlayerProgressStore {

    private static final String PREFS = "player_progress";
    private static final String KEY_ITEMS = "items";
    private static final String KEY_OFFSETS = "subtitle_offsets";
    private static final String KEY_FONT_SIZE = "subtitle_font_size";
    /** Keep the store bounded; oldest resume points are pruned first. */
    private static final int MAX_ITEMS = 100;

    private PlayerProgressStore() {
    }

    private static SharedPreferences prefs(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static JSONObject loadItems(Context context) {
        try {
            String raw = prefs(context).getString(KEY_ITEMS, "{}");
            return new JSONObject(raw == null ? "{}" : raw);
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    /** Saved position for a media key, or 0 when there is none. */
    static long positionMs(Context context, String mediaKey) {
        String key = PlayerLogic.sanitizeMediaKey(mediaKey);
        if (key.isEmpty()) return 0L;
        JSONObject item = loadItems(context).optJSONObject(key);
        return item == null ? 0L : Math.max(0L, item.optLong("positionMs", 0L));
    }

    static long durationMs(Context context, String mediaKey) {
        String key = PlayerLogic.sanitizeMediaKey(mediaKey);
        if (key.isEmpty()) return 0L;
        JSONObject item = loadItems(context).optJSONObject(key);
        return item == null ? 0L : Math.max(0L, item.optLong("durationMs", 0L));
    }

    /**
     * Records (or clears) a resume point. A finished title and a position in
     * the opening seconds clear the entry instead of storing noise.
     */
    static void save(Context context, String mediaKey, long positionMs, long durationMs) {
        String key = PlayerLogic.sanitizeMediaKey(mediaKey);
        if (key.isEmpty()) return;
        try {
            JSONObject items = loadItems(context);
            if (positionMs <= 10_000L || PlayerLogic.isFinished(positionMs, durationMs)) {
                items.remove(key);
            } else {
                JSONObject item = new JSONObject();
                item.put("positionMs", positionMs);
                item.put("durationMs", Math.max(0L, durationMs));
                item.put("updatedAt", System.currentTimeMillis());
                items.put(key, item);
                prune(items);
            }
            prefs(context).edit().putString(KEY_ITEMS, items.toString()).apply();
        } catch (Exception ignored) {
            /* resume is best-effort; playback must never break on it */
        }
    }

    static void clear(Context context, String mediaKey) {
        save(context, mediaKey, 0L, 0L);
    }

    private static void prune(JSONObject items) {
        if (items.length() <= MAX_ITEMS) return;
        List<String> keys = new ArrayList<>();
        JSONArray names = items.names();
        if (names == null) return;
        for (int i = 0; i < names.length(); i++) {
            String key = names.optString(i);
            if (!key.isEmpty()) keys.add(key);
        }
        Collections.sort(keys, (a, b) -> Long.compare(
                updatedAt(items, a), updatedAt(items, b)));
        while (items.length() > MAX_ITEMS && !keys.isEmpty()) {
            items.remove(keys.remove(0));
        }
    }

    private static long updatedAt(JSONObject items, String key) {
        JSONObject item = items.optJSONObject(key);
        return item == null ? 0L : item.optLong("updatedAt", 0L);
    }

    /**
     * Every resume point as a JSON array for the web bridge:
     * [{mediaKey, positionMs, durationMs, updatedAt}, ...], newest first.
     */
    static String listJson(Context context) {
        try {
            JSONObject items = loadItems(context);
            JSONArray out = new JSONArray();
            JSONArray names = items.names();
            if (names != null) {
                List<JSONObject> entries = new ArrayList<>();
                for (int i = 0; i < names.length(); i++) {
                    String key = names.optString(i);
                    JSONObject item = items.optJSONObject(key);
                    if (key.isEmpty() || item == null) continue;
                    JSONObject entry = new JSONObject();
                    entry.put("mediaKey", key);
                    entry.put("positionMs", Math.max(0L, item.optLong("positionMs", 0L)));
                    entry.put("durationMs", Math.max(0L, item.optLong("durationMs", 0L)));
                    entry.put("updatedAt", item.optLong("updatedAt", 0L));
                    entries.add(entry);
                }
                Collections.sort(entries, (a, b) -> Long.compare(
                        b.optLong("updatedAt", 0L), a.optLong("updatedAt", 0L)));
                for (JSONObject entry : entries) out.put(entry);
            }
            return out.toString();
        } catch (Exception ignored) {
            return "[]";
        }
    }

    /** Per-title subtitle offset (ms), remembered across sessions. */
    static long subtitleOffsetMs(Context context, String mediaKey) {
        String key = PlayerLogic.sanitizeMediaKey(mediaKey);
        if (key.isEmpty()) return 0L;
        long value = prefs(context).getLong(KEY_OFFSETS + ":" + key, 0L);
        return Math.max(-PlayerLogic.MAX_SUBTITLE_OFFSET_MS,
                Math.min(PlayerLogic.MAX_SUBTITLE_OFFSET_MS, value));
    }

    static void saveSubtitleOffsetMs(Context context, String mediaKey, long offsetMs) {
        String key = PlayerLogic.sanitizeMediaKey(mediaKey);
        if (key.isEmpty()) return;
        long clamped = Math.max(-PlayerLogic.MAX_SUBTITLE_OFFSET_MS,
                Math.min(PlayerLogic.MAX_SUBTITLE_OFFSET_MS, offsetMs));
        prefs(context).edit().putLong(KEY_OFFSETS + ":" + key, clamped).apply();
    }

    /** Preferred subtitle text size, remembered across titles/sessions. */
    static float subtitleFontSize(Context context) {
        float value = prefs(context).getFloat(
                KEY_FONT_SIZE, PlayerLogic.SUBTITLE_FONT_SIZES[1]);
        return PlayerLogic.clampSubtitleFontSize(value);
    }

    static void saveSubtitleFontSize(Context context, float size) {
        prefs(context).edit()
                .putFloat(KEY_FONT_SIZE, PlayerLogic.clampSubtitleFontSize(size))
                .apply();
    }
}
