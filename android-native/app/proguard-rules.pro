# Keep the JS bridge and its methods (called by name from WebView).
-keepclassmembers class com.serieradar.app.MainActivity$ReminderBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.serieradar.app.MainActivity { *; }
-keep class com.serieradar.app.ReminderScheduler { *; }
-keep class com.serieradar.app.WatchlistScheduler { *; }
-keep class com.serieradar.app.DownloadsScheduler { *; }
-keep class com.serieradar.app.WidgetProvider { *; }
# Keep AndroidX WebKit classes used via reflection/asset loader.
-keep class androidx.webkit.** { *; }
# Keep data classes serialized to JSON.
-keep class org.json.** { *; }
# v1.29.0 minify/shrink: entry points reached by name from the manifest,
# the WebView bridge, workers/receivers and the internal player.
-keep class com.serieradar.app.PlayerActivity { *; }
-keep class com.serieradar.app.WidgetConfigureActivity { *; }
-keep class com.serieradar.app.AvailabilityScheduler { *; }
-keep class com.serieradar.app.DownloadsScheduler { *; }
-keep class com.serieradar.app.VideoDownloadService { *; }
-keep class com.serieradar.app.BootReceiver { *; }
-keep class com.serieradar.app.ReminderReceiver { *; }
-keep class com.serieradar.app.WatchlistReceiver { *; }
-keep class com.serieradar.app.AvailabilityReceiver { *; }
-keep class com.serieradar.app.DownloadsReceiver { *; }
-keep class androidx.work.** { *; }
-dontwarn androidx.media3.**
