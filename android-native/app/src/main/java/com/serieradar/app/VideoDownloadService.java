package com.serieradar.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.StatFs;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayDeque;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * In-app downloader for CCloud direct files.
 *
 * Why not Android's DownloadManager? It survives app close and shows system
 * notifications, but its public API has no pause/resume at all (the hidden
 * pauseDownload is blocked on modern Android), and pause/resume is a core
 * requirement here. This foreground service downloads on the phone (the
 * CCloud hosts only answer Iranian networks), streams to disk in small
 * chunks (multi-GB files never load into memory), and resumes with HTTP
 * Range from the partial file after pause, failure or process death. When a
 * host ignores Range and sends the whole file, the partial is discarded and
 * the download restarts cleanly instead of corrupting the file.
 *
 * Downloads run one at a time: these are large video files and splitting
 * the phone's bandwidth only makes every file finish later.
 */
public class VideoDownloadService extends Service {

    static final String ACTION_ENQUEUE = "com.serieradar.app.DOWNLOAD_ENQUEUE";
    static final String ACTION_PAUSE = "com.serieradar.app.DOWNLOAD_PAUSE";
    static final String ACTION_RESUME = "com.serieradar.app.DOWNLOAD_RESUME";
    static final String ACTION_CANCEL = "com.serieradar.app.DOWNLOAD_CANCEL";
    static final String ACTION_SYNC_QUEUE = "com.serieradar.app.DOWNLOAD_SYNC_QUEUE";
    static final String EXTRA_ID = "download_id";

    private static final String CHANNEL_ID = "video_downloads";
    private static final int NOTIFICATION_ID = 4711;
    private static final int BUFFER_BYTES = 64 * 1024;
    private static final long MAX_SUBTITLE_BYTES = 5L * 1024 * 1024;
    private static final String USER_AGENT =
            "Mozilla/5.0 (Linux; Android) SeriesRadar";

    /** True while this process hosts the service (process-death detection). */
    static volatile boolean serviceActive = false;
    /** Last time a start was requested, to avoid racing service creation. */
    static volatile long lastStartRequestAt = 0L;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final ArrayDeque<String> queue = new ArrayDeque<>();
    private final Set<String> queuedOrActive = new HashSet<>();
    private final Set<String> pauseRequested = new HashSet<>();
    private final Set<String> cancelRequested = new HashSet<>();
    private volatile String activeId = null;
    private volatile HttpURLConnection activeConnection = null;
    private PowerManager.WakeLock wakeLock = null;

    static void enqueue(Context context, String id) {
        lastStartRequestAt = System.currentTimeMillis();
        Intent intent = new Intent(context, VideoDownloadService.class);
        intent.setAction(ACTION_ENQUEUE);
        intent.putExtra(EXTRA_ID, id);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    /** Rebuild the in-memory queue from persisted queueOrder (reorder). */
    static void syncQueue(Context context) {
        Intent intent = new Intent(context, VideoDownloadService.class);
        intent.setAction(ACTION_SYNC_QUEUE);
        try {
            context.startService(intent);
        } catch (Exception ignored) {
            /* not running: the persisted order applies on next enqueue */
        }
    }

    static void sendAction(Context context, String action, String id) {
        Intent intent = new Intent(context, VideoDownloadService.class);
        intent.setAction(action);
        intent.putExtra(EXTRA_ID, id);
        try {
            context.startService(intent);
        } catch (Exception ignored) {
            /* service not running: the store state already reflects the tap */
        }
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        serviceActive = true;
        createChannel();
        // A foreground service must post its notification promptly.
        startForegroundCompat(buildNotification(null));
        if (intent == null) return START_STICKY;
        String action = intent.getAction();
        String id = intent.getStringExtra(EXTRA_ID);
        if (ACTION_SYNC_QUEUE.equals(action)) {
            rebuildQueueFromStore();
            return START_STICKY;
        }
        if (id == null || id.isEmpty()) return START_STICKY;

        if (ACTION_PAUSE.equals(action)) {
            requestPause(id);
        } else if (ACTION_CANCEL.equals(action)) {
            requestCancel(id);
        } else if (ACTION_ENQUEUE.equals(action) || ACTION_RESUME.equals(action)) {
            synchronized (queue) {
                pauseRequested.remove(id);
                cancelRequested.remove(id);
                if (queuedOrActive.add(id)) {
                    queue.add(id);
                    executor.execute(this::drainQueue);
                }
            }
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        serviceActive = false;
        releaseWakeLock();
        executor.shutdownNow();
        super.onDestroy();
    }

    /** Queue order after a reorder tap: store order wins, active untouched. */
    private void rebuildQueueFromStore() {
        try {
            org.json.JSONArray stored = DownloadStore.load(this);
            java.util.List<org.json.JSONObject> queued = new java.util.ArrayList<>();
            for (int i = 0; i < stored.length(); i++) {
                org.json.JSONObject item = stored.optJSONObject(i);
                if (item != null && DownloadLogic.STATUS_QUEUED.equals(
                        item.optString("status"))) {
                    queued.add(item);
                }
            }
            java.util.Collections.sort(queued, (a, b) -> {
                int byOrder = Long.compare(
                        a.optLong("queueOrder", 0), b.optLong("queueOrder", 0));
                return byOrder != 0 ? byOrder : Long.compare(
                        a.optLong("createdAt", 0), b.optLong("createdAt", 0));
            });
            synchronized (queue) {
                queue.clear();
                queuedOrActive.clear();
                if (activeId != null) queuedOrActive.add(activeId);
                for (org.json.JSONObject item : queued) {
                    String queuedId = item.optString("id");
                    if (!queuedId.equals(activeId)
                            && !pauseRequested.contains(queuedId)
                            && !cancelRequested.contains(queuedId)
                            && queuedOrActive.add(queuedId)) {
                        queue.add(queuedId);
                    }
                }
                if (!queue.isEmpty() && activeId == null) {
                    executor.execute(this::drainQueue);
                }
            }
        } catch (Exception ignored) {
            /* keep the existing in-memory queue */
        }
        stopIfIdle();
    }

    private void requestPause(String id) {
        synchronized (queue) {
            pauseRequested.add(id);
            queue.remove(id);
            if (!id.equals(activeId)) queuedOrActive.remove(id);
        }
        JSONObject item = DownloadStore.find(this, id);
        if (item != null && DownloadLogic.isActiveStatus(item.optString("status"))) {
            setStatus(item, DownloadLogic.STATUS_PAUSED, "");
        }
        if (id.equals(activeId)) disconnectActive();
        stopIfIdle();
    }

    private void requestCancel(String id) {
        synchronized (queue) {
            cancelRequested.add(id);
            queue.remove(id);
            if (!id.equals(activeId)) queuedOrActive.remove(id);
        }
        if (id.equals(activeId)) {
            JSONObject item = DownloadStore.find(this, id);
            if (item != null) setStatus(item, DownloadLogic.STATUS_CANCELLED, "");
            disconnectActive();
        } else {
            deleteEntryAndFiles(id);
        }
        stopIfIdle();
    }

    private void drainQueue() {
        while (true) {
            String id;
            synchronized (queue) {
                id = queue.poll();
                if (id == null) break;
                activeId = id;
            }
            try {
                downloadOne(id);
            } catch (Exception error) {
                JSONObject item = DownloadStore.find(this, id);
                if (item != null
                        && !DownloadLogic.STATUS_PAUSED.equals(item.optString("status"))
                        && !DownloadLogic.STATUS_CANCELLED.equals(item.optString("status"))) {
                    setStatus(item, DownloadLogic.STATUS_FAILED,
                            "دانلود ناموفق بود؛ با «تلاش دوباره» از همان‌جا ادامه پیدا می‌کند.");
                }
            } finally {
                synchronized (queue) {
                    queuedOrActive.remove(id);
                    pauseRequested.remove(id);
                    cancelRequested.remove(id);
                    activeId = null;
                    // A resume tap that landed while this attempt was
                    // finishing set the entry back to queued but could not
                    // enqueue (the id was still active): pick it up here.
                    JSONObject current = DownloadStore.find(this, id);
                    if (current != null
                            && DownloadLogic.STATUS_QUEUED.equals(
                                    current.optString("status"))
                            && queuedOrActive.add(id)) {
                        queue.add(id);
                    }
                }
            }
        }
        stopIfIdle();
    }

    private void stopIfIdle() {
        synchronized (queue) {
            if (!queue.isEmpty() || activeId != null) return;
        }
        releaseWakeLock();
        try {
            stopForeground(true);
        } catch (Exception ignored) {
            /* already stopped */
        }
        stopSelf();
    }

    private boolean isPauseRequested(String id) {
        synchronized (queue) {
            return pauseRequested.contains(id);
        }
    }

    private boolean isCancelRequested(String id) {
        synchronized (queue) {
            return cancelRequested.contains(id);
        }
    }

    private void disconnectActive() {
        HttpURLConnection connection = activeConnection;
        if (connection != null) {
            try {
                connection.disconnect();
            } catch (Exception ignored) {
                /* the read loop observes the pause/cancel flag anyway */
            }
        }
    }

    private void downloadOne(String id) throws Exception {
        JSONObject item = DownloadStore.find(this, id);
        if (item == null) return;
        if (isCancelRequested(id)) {
            deleteEntryAndFiles(id);
            return;
        }
        acquireWakeLock();
        setStatus(item, DownloadLogic.STATUS_DOWNLOADING, "");
        updateNotification(item);

        // The Persian subtitle is tiny: fetch it first so an offline play
        // always has it, even if the video itself is paused for days.
        downloadSubtitleIfNeeded(item);
        if (isCancelRequested(id)) {
            deleteEntryAndFiles(id);
            return;
        }
        if (isPauseRequested(id)) {
            setStatus(item, DownloadLogic.STATUS_PAUSED, "");
            return;
        }
        downloadVideo(item);
    }

    private void downloadSubtitleIfNeeded(JSONObject item) {
        String subtitleUrl = item.optString("subtitleUrl", "");
        if (subtitleUrl.isEmpty() || !MainActivity.isHttpVideoUrl(subtitleUrl)) return;
        File target = DownloadStore.subtitleFile(this, item);
        if (target == null || (target.exists() && target.length() > 0)) return;
        File temp = new File(target.getParentFile(), target.getName() + ".part");
        try {
            HttpURLConnection connection = openFollowingRedirects(subtitleUrl, 0);
            try {
                int code = connection.getResponseCode();
                if (code != 200) throw new java.io.IOException("HTTP " + code);
                long total = connection.getContentLengthLong();
                if (total > MAX_SUBTITLE_BYTES) throw new java.io.IOException("subtitle too large");
                try (InputStream in = connection.getInputStream();
                     FileOutputStream out = new FileOutputStream(temp)) {
                    byte[] buffer = new byte[16 * 1024];
                    long written = 0;
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        written += read;
                        if (written > MAX_SUBTITLE_BYTES) {
                            throw new java.io.IOException("subtitle too large");
                        }
                        out.write(buffer, 0, read);
                    }
                }
            } finally {
                connection.disconnect();
            }
            if (!temp.renameTo(target)) throw new java.io.IOException("rename failed");
            item.put("subtitleError", "");
            DownloadStore.upsert(this, item);
        } catch (Exception error) {
            // A missing subtitle must never block the video download.
            //noinspection ResultOfMethodCallIgnored
            temp.delete();
            try {
                item.put("subtitleError", "زیرنویس فارسی دانلود نشد.");
                DownloadStore.upsert(this, item);
            } catch (Exception ignored) {
                /* metadata is best-effort */
            }
        }
    }

    private void downloadVideo(JSONObject item) throws Exception {
        String id = item.optString("id");
        String url = item.optString("url");
        if (!MainActivity.isHttpVideoUrl(url)) {
            setStatus(item, DownloadLogic.STATUS_FAILED, "لینک دانلود معتبر نیست.");
            return;
        }
        File target = DownloadStore.videoFile(this, item);
        long existing = target.exists() ? target.length() : 0;
        long knownTotal = item.optLong("totalBytes", 0);

        // One restart is allowed when the host refuses/ignores Range.
        for (int attempt = 0; attempt < 2; attempt++) {
            HttpURLConnection connection = openFollowingRedirects(url, existing);
            activeConnection = connection;
            try {
                int code = connection.getResponseCode();
                String contentRange = connection.getHeaderField("Content-Range");
                DownloadLogic.ResumeAction action = DownloadLogic.resumeAction(
                        existing, code, contentRange, knownTotal);

                if (action == DownloadLogic.ResumeAction.COMPLETE) {
                    finishCompleted(item, target, existing);
                    return;
                }
                if (action == DownloadLogic.ResumeAction.FAIL) {
                    setStatus(item, DownloadLogic.STATUS_FAILED,
                            "سرور فایل پاسخ نداد (HTTP " + code + ")؛ بعداً دوباره تلاش کنید.");
                    return;
                }
                if (action == DownloadLogic.ResumeAction.RESTART && existing > 0) {
                    if (code == 200) {
                        // Body already is the full file: fall through and
                        // overwrite from byte zero with this response.
                        existing = 0;
                    } else {
                        // 416/odd 206: discard the partial and re-request.
                        //noinspection ResultOfMethodCallIgnored
                        target.delete();
                        existing = 0;
                        continue;
                    }
                }

                long total = DownloadLogic.parseContentRangeTotal(contentRange);
                if (total <= 0) {
                    long length = connection.getContentLengthLong();
                    if (length > 0) total = existing + length;
                }
                if (total > 0) knownTotal = total;
                item.put("totalBytes", knownTotal);
                item.put("bytesDownloaded", existing);
                DownloadStore.upsert(this, item);

                if (knownTotal > existing && !hasFreeSpace(knownTotal - existing)) {
                    setStatus(item, DownloadLogic.STATUS_FAILED,
                            "فضای خالی گوشی برای این فایل کافی نیست.");
                    return;
                }

                long downloaded = streamToFile(item, connection, target, existing, knownTotal);
                if (downloaded < 0) return; // paused/cancelled: state already set

                if (knownTotal > 0 && downloaded < knownTotal) {
                    item.put("bytesDownloaded", downloaded);
                    setStatus(item, DownloadLogic.STATUS_FAILED,
                            "اتصال قطع شد؛ با «تلاش دوباره» از همان‌جا ادامه پیدا می‌کند.");
                    return;
                }
                finishCompleted(item, target, downloaded);
                return;
            } finally {
                activeConnection = null;
                connection.disconnect();
            }
        }
        setStatus(item, DownloadLogic.STATUS_FAILED,
                "ادامهٔ دانلود از سرور ممکن نشد؛ دوباره تلاش کنید.");
    }

    /**
     * Streams the response body to disk. Returns total bytes on disk, or -1
     * when paused/cancelled mid-stream (partial file kept for resume,
     * except cancel which removes everything).
     */
    private long streamToFile(JSONObject item, HttpURLConnection connection,
                              File target, long existing, long knownTotal) throws Exception {
        String id = item.optString("id");
        long downloaded = existing;
        long lastPersistAt = 0;
        long lastNotifyPercent = -2;
        try (InputStream in = connection.getInputStream();
             FileOutputStream out = new FileOutputStream(target, existing > 0)) {
            byte[] buffer = new byte[BUFFER_BYTES];
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (isCancelRequested(id)) {
                    out.close();
                    deleteEntryAndFiles(id);
                    return -1;
                }
                if (isPauseRequested(id)) {
                    out.flush();
                    item.put("bytesDownloaded", downloaded);
                    setStatus(item, DownloadLogic.STATUS_PAUSED, "");
                    return -1;
                }
                out.write(buffer, 0, read);
                downloaded += read;
                long now = System.currentTimeMillis();
                if (now - lastPersistAt >= 1000) {
                    lastPersistAt = now;
                    item.put("bytesDownloaded", downloaded);
                    DownloadStore.upsert(this, item);
                    int percent = DownloadLogic.progressPercent(downloaded, knownTotal);
                    if (percent != lastNotifyPercent) {
                        lastNotifyPercent = percent;
                        updateNotification(item);
                    }
                }
            }
            out.flush();
        } catch (java.io.IOException error) {
            if (isCancelRequested(id)) {
                deleteEntryAndFiles(id);
                return -1;
            }
            if (isPauseRequested(id)) {
                item.put("bytesDownloaded", target.exists() ? target.length() : downloaded);
                setStatus(item, DownloadLogic.STATUS_PAUSED, "");
                return -1;
            }
            throw error;
        }
        return downloaded;
    }

    private void finishCompleted(JSONObject item, File target, long bytes) throws Exception {
        item.put("bytesDownloaded", bytes);
        if (item.optLong("totalBytes", 0) <= 0) item.put("totalBytes", bytes);
        setStatus(item, DownloadLogic.STATUS_COMPLETED, "");
        notifyCompleted(item);
    }

    /** Opens a connection, following redirects (including http -> https). */
    private HttpURLConnection openFollowingRedirects(String url, long existingBytes)
            throws Exception {
        String current = url;
        for (int hop = 0; hop <= 6; hop++) {
            if (!MainActivity.isHttpVideoUrl(current)) {
                throw new java.io.IOException("redirect to invalid URL");
            }
            HttpURLConnection connection =
                    (HttpURLConnection) new URL(current).openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(20000);
            connection.setReadTimeout(60000);
            connection.setRequestProperty("User-Agent", USER_AGENT);
            connection.setRequestProperty("Accept", "*/*");
            String range = DownloadLogic.rangeHeader(existingBytes);
            if (range != null) connection.setRequestProperty("Range", range);
            int code = connection.getResponseCode();
            if (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) {
                String location = connection.getHeaderField("Location");
                connection.disconnect();
                if (location == null || location.isEmpty()) {
                    throw new java.io.IOException("redirect without Location");
                }
                current = new URL(new URL(current), location).toString();
                continue;
            }
            return connection;
        }
        throw new java.io.IOException("too many redirects");
    }

    private boolean hasFreeSpace(long neededBytes) {
        try {
            StatFs stat = new StatFs(DownloadStore.videosDir(this).getAbsolutePath());
            return stat.getAvailableBytes() > neededBytes;
        } catch (Exception ignored) {
            return true; // never block a download on a failed stat
        }
    }

    private void deleteEntryAndFiles(String id) {
        JSONObject item = DownloadStore.find(this, id);
        if (item != null) {
            File video = DownloadStore.videoFile(this, item);
            //noinspection ResultOfMethodCallIgnored
            video.delete();
            File subtitle = DownloadStore.subtitleFile(this, item);
            if (subtitle != null) {
                //noinspection ResultOfMethodCallIgnored
                subtitle.delete();
            }
        }
        DownloadStore.remove(this, id);
    }

    private void setStatus(JSONObject item, String status, String error) {
        try {
            item.put("status", status);
            item.put("error", error == null ? "" : error);
            DownloadStore.upsert(this, item);
        } catch (Exception ignored) {
            /* metadata is best-effort */
        }
    }

    // --- Notifications -----------------------------------------------------

    private void createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null || manager.getNotificationChannel(CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, "دانلود فیلم و سریال", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("پیشرفت دانلود فایل‌های مستقیم برای پخش آفلاین");
        manager.createNotificationChannel(channel);
    }

    private void startForegroundCompat(Notification notification) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (Exception ignored) {
            try {
                startForeground(NOTIFICATION_ID, notification);
            } catch (Exception ignoredAgain) {
                /* some ROMs refuse; the download itself still proceeds */
            }
        }
    }

    private void updateNotification(JSONObject item) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) manager.notify(NOTIFICATION_ID, buildNotification(item));
    }

    private Notification buildNotification(JSONObject item) {
        String title = item == null ? "دانلودها" : item.optString("title", "دانلودها");
        int percent = item == null ? -1 : DownloadLogic.progressPercent(
                item.optLong("bytesDownloaded", 0), item.optLong("totalBytes", 0));
        String text = percent >= 0
                ? "در حال دانلود… " + percent + "٪"
                : "در حال دانلود…";

        Intent open = new Intent(this, MainActivity.class);
        open.putExtra("route", "/downloads");
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                this, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(contentIntent)
                .setOngoing(true)
                .setOnlyAlertOnce(true);
        if (percent >= 0) builder.setProgress(100, percent, false);
        else builder.setProgress(0, 0, true);
        if (item != null) {
            String id = item.optString("id");
            builder.addAction(android.R.drawable.ic_media_pause, "توقف",
                    serviceActionIntent(ACTION_PAUSE, id));
            builder.addAction(android.R.drawable.ic_menu_close_clear_cancel, "لغو",
                    serviceActionIntent(ACTION_CANCEL, id));
        }
        return builder.build();
    }

    private void notifyCompleted(JSONObject item) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) return;
        Intent open = new Intent(this, MainActivity.class);
        open.putExtra("route", "/downloads");
        open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                this, 1, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(item.optString("title", "دانلودها"))
                .setContentText("دانلود تمام شد؛ برای پخش آفلاین آماده است.")
                .setContentIntent(contentIntent)
                .setAutoCancel(true);
        // Separate id so the foreground progress notification can go away.
        manager.notify(NOTIFICATION_ID + 1, builder.build());
    }

    private PendingIntent serviceActionIntent(String action, String id) {
        Intent intent = new Intent(this, VideoDownloadService.class);
        intent.setAction(action);
        intent.putExtra(EXTRA_ID, id);
        return PendingIntent.getService(
                this, (action + id).hashCode(), intent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager power = getSystemService(PowerManager.class);
                if (power == null) return;
                wakeLock = power.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK, "serieradar:video-download");
                wakeLock.setReferenceCounted(false);
            }
            if (!wakeLock.isHeld()) wakeLock.acquire(6L * 60 * 60 * 1000);
        } catch (Exception ignored) {
            /* downloads still work with the screen on */
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) {
            /* already released */
        }
    }
}
