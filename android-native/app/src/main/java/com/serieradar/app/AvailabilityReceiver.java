package com.serieradar.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.Calendar;
import java.util.TimeZone;

/**
 * Hourly background check: has a followed series aired a new episode whose
 * Persian dub / soft-subtitled file is now available?
 *
 * One batched /api/availability request covers every followed series (the
 * server caches per title), and AvailabilityLogic decides per series whether
 * this is a new event. Errors never notify and never move the state, quiet
 * hours defer to the next run, and each episode+kind notifies at most once.
 */
public final class AvailabilityReceiver {

    private static final String API = "https://radar.hajsharifi.online:8443";
    private static final String CHANNEL_ID = "dub_sub_alerts";
    private static final int MAX_NOTIFICATIONS = 5;
    private static final int CHUNK = 40;

    private AvailabilityReceiver() {}

    /** Entry point for WorkManager (already on a worker thread). */
    public static void checkNow(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(
                AvailabilityScheduler.PREFS, Context.MODE_PRIVATE);
        prefs.edit()
                .putLong(AvailabilityScheduler.KEY_LAST_CHECK, System.currentTimeMillis())
                .putBoolean(AvailabilityScheduler.KEY_LAST_OK, false)
                .apply();

        JSONArray items;
        JSONObject quietSettings;
        try {
            items = new JSONArray(prefs.getString(AvailabilityScheduler.KEY_ITEMS, "[]"));
            quietSettings = new JSONObject(prefs.getString(AvailabilityScheduler.KEY_QUIET, "{}"));
        } catch (Exception ignored) {
            return;
        }
        if (items.length() == 0) return;

        JSONObject notified;
        try {
            notified = new JSONObject(
                    prefs.getString(AvailabilityScheduler.KEY_NOTIFIED, "{}"));
        } catch (Exception ignored) {
            notified = new JSONObject();
        }
        boolean quiet = isQuiet(quietSettings);
        long today = todayEpochDayTehran();
        int notifications = 0;
        int notifiedTotal = prefs.getInt(AvailabilityScheduler.KEY_NOTIFIED_COUNT, 0);
        boolean successfulCheck = true;

        for (int start = 0; start < items.length(); start += CHUNK) {
            StringBuilder query = new StringBuilder();
            for (int i = start; i < Math.min(start + CHUNK, items.length()); i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null || item.optInt("id", 0) <= 0) continue;
                if (query.length() > 0) query.append(',');
                query.append("tv:").append(item.optInt("id"));
            }
            if (query.length() == 0) continue;
            String url;
            try {
                url = API + "/api/availability?items="
                        + URLEncoder.encode(query.toString(), "UTF-8");
            } catch (Exception ignored) {
                return;
            }
            String response = fetch(url);
            if (response == null) {
                successfulCheck = false;
                continue;
            }
            JSONArray results;
            try {
                results = new JSONObject(response).optJSONArray("items");
            } catch (Exception ignored) {
                successfulCheck = false;
                continue;
            }
            if (results == null) {
                successfulCheck = false;
                continue;
            }
            for (int i = 0; i < results.length(); i++) {
                JSONObject result = results.optJSONObject(i);
                if (result == null) continue;
                if (!"ok".equals(result.optString("status"))) {
                    successfulCheck = false;
                    continue;
                }
                int id = result.optInt("tmdbId", 0);
                JSONObject latest = result.optJSONObject("latestEpisode");
                if (id <= 0 || latest == null) continue;
                int season = latest.optInt("season", 0);
                int episode = latest.optInt("episode", 0);
                boolean dub = latest.optBoolean("dub", false);
                boolean sub = latest.optBoolean("sub", false);
                String airDate = latest.isNull("airDate") ? null : latest.optString("airDate", null);

                String previous = notified.optString(String.valueOf(id), "");
                String previousKey = "";
                String previousKinds = "";
                int split = previous.indexOf('|');
                if (split >= 0) {
                    previousKey = previous.substring(0, split);
                    previousKinds = previous.substring(split + 1);
                }
                AvailabilityLogic.Decision decision = AvailabilityLogic.decide(
                        previousKey, previousKinds, season, episode, dub, sub, airDate, today);
                if (decision == AvailabilityLogic.Decision.NONE) continue;
                if (decision == AvailabilityLogic.Decision.NOTIFY) {
                    // Quiet hours / per-run cap: leave state untouched so the
                    // next hourly run still reports it.
                    if (quiet || notifications >= MAX_NOTIFICATIONS) continue;
                    notify(context, id, titleFor(items, id), season, episode, dub, sub);
                    notifications++;
                    notifiedTotal++;
                }
                String kinds = AvailabilityLogic.episodeKey(season, episode)
                        .equals(previousKey)
                        ? AvailabilityLogic.unionKinds(previousKinds, dub, sub)
                        : AvailabilityLogic.kinds(dub, sub);
                try {
                    notified.put(String.valueOf(id),
                            AvailabilityLogic.episodeKey(season, episode) + "|" + kinds);
                } catch (Exception ignored) {
                    /* keep the previous state for this series */
                }
            }
        }
        prefs.edit()
                .putString(AvailabilityScheduler.KEY_NOTIFIED, notified.toString())
                .putInt(AvailabilityScheduler.KEY_NOTIFIED_COUNT, notifiedTotal)
                .putBoolean(AvailabilityScheduler.KEY_LAST_OK, successfulCheck)
                .apply();
    }

    private static String titleFor(JSONArray items, int id) {
        for (int i = 0; i < items.length(); i++) {
            JSONObject item = items.optJSONObject(i);
            if (item != null && item.optInt("id", 0) == id) {
                return item.optString("title", "سریال");
            }
        }
        return "سریال";
    }

    private static long todayEpochDayTehran() {
        Calendar calendar = Calendar.getInstance(TimeZone.getTimeZone("Asia/Tehran"));
        return AvailabilityLogic.epochDay(
                calendar.get(Calendar.YEAR),
                calendar.get(Calendar.MONTH) + 1,
                calendar.get(Calendar.DAY_OF_MONTH));
    }

    private static boolean isQuiet(JSONObject quiet) {
        if (quiet == null || !quiet.optBoolean("enabled", false)) return false;
        int start = minutes(quiet.optString("start", "23:00"));
        int end = minutes(quiet.optString("end", "07:00"));
        if (start < 0 || end < 0 || start == end) return false;
        Calendar calendar = Calendar.getInstance(TimeZone.getTimeZone("Asia/Tehran"));
        int now = calendar.get(Calendar.HOUR_OF_DAY) * 60 + calendar.get(Calendar.MINUTE);
        return start > end ? (now >= start || now < end) : (now >= start && now < end);
    }

    private static int minutes(String clock) {
        String[] parts = clock.split(":");
        if (parts.length != 2) return -1;
        try {
            int hours = Integer.parseInt(parts[0]);
            int mins = Integer.parseInt(parts[1]);
            if (hours < 0 || hours > 23 || mins < 0 || mins > 59) return -1;
            return hours * 60 + mins;
        } catch (Exception ignored) {
            return -1;
        }
    }

    private static String faDigits(int value) {
        char[] source = String.valueOf(value).toCharArray();
        char[] persian = new char[source.length];
        for (int i = 0; i < source.length; i++) {
            persian[i] = (char) ('\u06F0' + (source[i] - '0'));
        }
        return new String(persian);
    }

    private static String fetch(String urlText) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(urlText).openConnection();
            connection.setConnectTimeout(12000);
            connection.setReadTimeout(30000);
            connection.setRequestMethod("GET");
            connection.setRequestProperty("Accept", "application/json");
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) return null;
            BufferedReader reader = new BufferedReader(
                    new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8));
            StringBuilder body = new StringBuilder();
            String line;
            while ((line = reader.readLine()) != null) body.append(line);
            reader.close();
            return body.toString();
        } catch (Exception ignored) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static void notify(Context context, int id, String title,
                               int season, int episode, boolean dub, boolean sub) {
        NotificationManager manager =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID, "دوبله و زیرنویس قسمت جدید",
                    NotificationManager.IMPORTANCE_HIGH);
            channel.setDescription(
                    "اعلان آماده‌شدن دوبله یا زیرنویس‌چسبیدهٔ قسمت جدید سریال‌های ستاره‌شده");
            manager.createNotificationChannel(channel);
        }
        String kind = dub && sub
                ? "دوبله و زیرنویس‌چسبیده"
                : dub ? "دوبلهٔ فارسی" : "زیرنویس‌چسبیده";
        String body = "فصل " + faDigits(season) + " · قسمت " + faDigits(episode)
                + " با " + kind + " آماده است — برای پخش بزنید.";
        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP
                | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        open.putExtra("route", "/tv/" + id);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        int notificationId = 800000 + (id & 0x7fffffff) % 100000;
        PendingIntent contentIntent =
                PendingIntent.getActivity(context, notificationId, open, flags);

        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(context, CHANNEL_ID)
                : new Notification.Builder(context);
        builder.setSmallIcon(R.drawable.ic_notification)
                .setContentTitle("قسمت جدید «" + title + "»")
                .setContentText(body)
                .setStyle(new Notification.BigTextStyle().bigText(body))
                .setColor(0xFFF5B301)
                .setAutoCancel(true)
                .setCategory(Notification.CATEGORY_REMINDER)
                .setPriority(Notification.PRIORITY_HIGH)
                .setContentIntent(contentIntent);
        manager.notify(notificationId, builder.build());
    }
}
