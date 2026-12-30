package com.serieradar.app;

import android.content.Context;
import android.net.Uri;
import android.os.StatFs;

import androidx.core.content.FileProvider;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;

/**
 * Bridge-facing facade for offline downloads: validates web payloads the
 * same way the play bridge does, guards duplicates, reconciles stored
 * metadata with the files actually on disk, and hands work to
 * {@link VideoDownloadService}.
 */
final class OfflineDownloads {

    private OfflineDownloads() {
    }

    /** Starts (or de-duplicates) a download. Returns a JSON result string. */
    static String start(Context context, String payloadJson) {
        try {
            JSONObject payload = new JSONObject(payloadJson == null ? "{}" : payloadJson);
            String url = payload.optString("url", "").trim();
            if (!MainActivity.isHttpVideoUrl(url)) {
                return result(false, "", "", false, "لینک دانلود معتبر نیست.");
            }
            String subtitleUrl = payload.optString("subtitleUrl", "").trim();
            if (!subtitleUrl.isEmpty() && !MainActivity.isHttpVideoUrl(subtitleUrl)) {
                subtitleUrl = ""; // a bad subtitle never blocks the video
            }
            String title = DownloadLogic.sanitizeTitle(payload.optString("title", ""));
            String filename = DownloadLogic.sanitizeFilename(
                    payload.optString("filename", ""), title);

            JSONObject existing = DownloadStore.findByUrl(context, url);
            if (existing != null
                    && DownloadLogic.blocksDuplicate(existing.optString("status"))) {
                return result(true, existing.optString("id"),
                        existing.optString("status"), true, "");
            }

            JSONObject item = existing != null ? existing : new JSONObject();
            if (existing == null) {
                item.put("id", UUID.randomUUID().toString());
                item.put("createdAt", System.currentTimeMillis());
                item.put("filename", uniqueFilename(context, filename, item.optString("id")));
                item.put("bytesDownloaded", 0);
                item.put("totalBytes", 0);
            }
            item.put("url", url);
            item.put("title", title);
            item.put("type", "tv".equals(payload.optString("type")) ? "tv" : "movie");
            item.put("tmdbId", boundedInt(payload.optInt("tmdbId", 0), 0, Integer.MAX_VALUE));
            item.put("season", boundedInt(payload.optInt("season", 0), 0, 999));
            item.put("episode", boundedInt(payload.optInt("episode", 0), 0, 9999));
            item.put("quality", boundedText(payload.optString("quality", ""), 40));
            item.put("kind", boundedText(payload.optString("kind", ""), 20));
            String posterUrl = payload.optString("posterUrl", "").trim();
            item.put("posterUrl", MainActivity.isHttpVideoUrl(posterUrl) ? posterUrl : "");
            item.put("subtitleUrl", subtitleUrl);
            item.put("subtitleName", MainActivity.sanitizeSubtitleName(
                    payload.optString("subtitleName", "فارسی")));
            item.put("subtitleFilename", subtitleUrl.isEmpty() ? ""
                    : DownloadLogic.subtitleFilenameFor(item.optString("filename")));
            item.put("subtitleError", "");
            item.put("status", DownloadLogic.STATUS_QUEUED);
            item.put("error", "");
            item.put("queueOrder", nextQueueOrder(context));
            DownloadStore.upsert(context, item);
            VideoDownloadService.enqueue(context, item.optString("id"));
            return result(true, item.optString("id"),
                    DownloadLogic.STATUS_QUEUED, false, "");
        } catch (Exception error) {
            return result(false, "", "", false, "شروع دانلود ممکن نشد.");
        }
    }

    /** Full list for the web UI, reconciled with on-disk reality. */
    static String listJson(Context context) {
        try {
            JSONArray stored = DownloadStore.load(context);
            List<JSONObject> items = new ArrayList<>();
            long totalStored = 0;
            long now = System.currentTimeMillis();
            for (int i = 0; i < stored.length(); i++) {
                JSONObject item = stored.optJSONObject(i);
                if (item == null) continue;
                String status = item.optString("status");
                if (DownloadLogic.STATUS_CANCELLED.equals(status)) continue;

                File video = DownloadStore.videoFile(context, item);
                boolean exists = video.exists();
                long onDisk = exists ? video.length() : 0;
                File subtitle = DownloadStore.subtitleFile(context, item);
                boolean hasSubtitle = subtitle != null && subtitle.exists()
                        && subtitle.length() > 0;
                if (hasSubtitle) totalStored += subtitle.length();
                totalStored += onDisk;

                boolean changed = false;
                if (DownloadLogic.STATUS_COMPLETED.equals(status) && !exists) {
                    status = DownloadLogic.STATUS_MISSING;
                    item.put("status", status);
                    item.put("error", "فایل روی گوشی پیدا نشد.");
                    changed = true;
                }
                // Process death mid-download: nobody is downloading anymore,
                // so an "active" entry is really a paused partial file.
                if (DownloadLogic.isActiveStatus(status)
                        && !VideoDownloadService.serviceActive
                        && now - VideoDownloadService.lastStartRequestAt > 15000
                        && now - item.optLong("updatedAt", 0) > 15000) {
                    status = DownloadLogic.STATUS_PAUSED;
                    item.put("status", status);
                    changed = true;
                }
                if (exists && onDisk != item.optLong("bytesDownloaded", 0)
                        && !DownloadLogic.STATUS_DOWNLOADING.equals(status)) {
                    item.put("bytesDownloaded", onDisk);
                    changed = true;
                }
                if (changed) DownloadStore.upsert(context, item);

                JSONObject out = new JSONObject(item.toString());
                out.put("bytesDownloaded", exists ? onDisk
                        : item.optLong("bytesDownloaded", 0));
                out.put("progress", DownloadLogic.progressPercent(
                        out.optLong("bytesDownloaded"), item.optLong("totalBytes", 0)));
                out.put("hasSubtitle", hasSubtitle);
                out.put("localUri", exists ? localUri(context, video) : "");
                items.add(out);
            }
            Collections.sort(items, (a, b) -> DownloadLogic.compareQueue(
                    a.optString("status"), a.optLong("queueOrder", 0),
                    a.optLong("createdAt", 0),
                    b.optString("status"), b.optLong("queueOrder", 0),
                    b.optLong("createdAt", 0)));
            // 1-based position inside the active queue for the UI badge.
            int position = 0;
            for (JSONObject item : items) {
                if (DownloadLogic.isActiveStatus(item.optString("status"))) {
                    position += 1;
                    item.put("queuePosition", position);
                } else {
                    item.put("queuePosition", 0);
                }
            }
            JSONObject root = new JSONObject();
            root.put("items", new JSONArray(items));
            root.put("totalStoredBytes", totalStored);
            root.put("freeBytes", freeBytes(context));
            return root.toString();
        } catch (Exception error) {
            return "{\"items\":[],\"totalStoredBytes\":0,\"freeBytes\":0}";
        }
    }

    static boolean pause(Context context, String id) {
        JSONObject item = DownloadStore.find(context, id);
        if (item == null || !DownloadLogic.isActiveStatus(item.optString("status"))) {
            return false;
        }
        try {
            item.put("status", DownloadLogic.STATUS_PAUSED);
            DownloadStore.upsert(context, item);
        } catch (Exception ignored) {
            /* service sets it too */
        }
        VideoDownloadService.sendAction(
                context, VideoDownloadService.ACTION_PAUSE, id);
        return true;
    }

    static boolean resume(Context context, String id) {
        JSONObject item = DownloadStore.find(context, id);
        if (item == null) return false;
        String status = item.optString("status");
        if (DownloadLogic.isActiveStatus(status)
                || DownloadLogic.STATUS_COMPLETED.equals(status)) {
            return false;
        }
        try {
            item.put("status", DownloadLogic.STATUS_QUEUED);
            item.put("error", "");
            item.put("queueOrder", nextQueueOrder(context));
            DownloadStore.upsert(context, item);
        } catch (Exception ignored) {
            /* enqueue below still runs */
        }
        VideoDownloadService.enqueue(context, id);
        return true;
    }

    /**
     * Move a queued download one step up (-1) or down (+1) in the queue.
     * The persisted queueOrder is swapped with the neighbour and the
     * service rebuilds its in-memory queue from the store, so the new
     * order is what actually downloads next. The active download is not
     * movable (pause it first).
     */
    static boolean move(Context context, String id, int direction) {
        if (id == null || direction == 0) return false;
        try {
            JSONArray stored = DownloadStore.load(context);
            List<JSONObject> queued = new ArrayList<>();
            for (int i = 0; i < stored.length(); i++) {
                JSONObject item = stored.optJSONObject(i);
                if (item != null && DownloadLogic.STATUS_QUEUED.equals(
                        item.optString("status"))) {
                    queued.add(item);
                }
            }
            Collections.sort(queued, (a, b) -> {
                int byOrder = Long.compare(
                        a.optLong("queueOrder", 0), b.optLong("queueOrder", 0));
                return byOrder != 0 ? byOrder : Long.compare(
                        a.optLong("createdAt", 0), b.optLong("createdAt", 0));
            });
            int index = -1;
            for (int i = 0; i < queued.size(); i++) {
                if (id.equals(queued.get(i).optString("id"))) index = i;
            }
            int target = index + (direction < 0 ? -1 : 1);
            if (index < 0 || target < 0 || target >= queued.size()) return false;
            // Renumber first so equal/legacy orders cannot block the swap.
            for (int i = 0; i < queued.size(); i++) {
                queued.get(i).put("queueOrder", (long) (i + 1));
            }
            JSONObject moving = queued.get(index);
            JSONObject neighbour = queued.get(target);
            long order = moving.optLong("queueOrder", 0);
            moving.put("queueOrder", neighbour.optLong("queueOrder", 0));
            neighbour.put("queueOrder", order);
            for (JSONObject item : queued) DownloadStore.upsert(context, item);
            VideoDownloadService.syncQueue(context);
            return true;
        } catch (Exception ignored) {
            return false;
        }
    }

    private static long nextQueueOrder(Context context) {
        JSONArray stored = DownloadStore.load(context);
        long[] orders = new long[stored.length()];
        for (int i = 0; i < stored.length(); i++) {
            JSONObject item = stored.optJSONObject(i);
            orders[i] = item == null ? 0 : item.optLong("queueOrder", 0);
        }
        return DownloadLogic.nextQueueOrder(orders);
    }

    /** Cancel (in-flight) and delete (finished) share one cleanup path. */
    static boolean delete(Context context, String id) {
        JSONObject item = DownloadStore.find(context, id);
        if (item == null) return false;
        if (DownloadLogic.isActiveStatus(item.optString("status"))
                && VideoDownloadService.serviceActive) {
            // The service owns the open file; it removes entry + files.
            VideoDownloadService.sendAction(
                    context, VideoDownloadService.ACTION_CANCEL, id);
            return true;
        }
        File video = DownloadStore.videoFile(context, item);
        //noinspection ResultOfMethodCallIgnored
        video.delete();
        File subtitle = DownloadStore.subtitleFile(context, item);
        if (subtitle != null) {
            //noinspection ResultOfMethodCallIgnored
            subtitle.delete();
        }
        DownloadStore.remove(context, id);
        return true;
    }

    static String localUri(Context context, File file) {
        try {
            Uri uri = FileProvider.getUriForFile(
                    context, "com.serieradar.app.fileprovider", file);
            return uri.toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    private static String uniqueFilename(Context context, String filename, String id) {
        JSONArray items = DownloadStore.load(context);
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && filename.equals(item.optString("filename"))) {
                String shortId = id.replace("-", "").substring(0, 8);
                int dot = filename.lastIndexOf('.');
                return dot > 0
                        ? filename.substring(0, dot) + "-" + shortId + filename.substring(dot)
                        : filename + "-" + shortId;
            }
        }
        return filename;
    }

    private static long freeBytes(Context context) {
        try {
            StatFs stat = new StatFs(
                    DownloadStore.videosDir(context).getAbsolutePath());
            return stat.getAvailableBytes();
        } catch (Exception ignored) {
            return 0;
        }
    }

    private static int boundedInt(int value, int min, int max) {
        return Math.max(min, Math.min(max, value));
    }

    private static String boundedText(String value, int maxLength) {
        String clean = value == null ? ""
                : value.replaceAll("[\\p{Cntrl}]", " ").trim();
        return clean.length() > maxLength ? clean.substring(0, maxLength) : clean;
    }

    private static String result(boolean ok, String id, String status,
                                 boolean duplicate, String error) {
        try {
            JSONObject out = new JSONObject();
            out.put("ok", ok);
            out.put("id", id);
            out.put("status", status);
            out.put("duplicate", duplicate);
            out.put("error", error);
            return out.toString();
        } catch (Exception ignored) {
            return "{\"ok\":false}";
        }
    }
}
