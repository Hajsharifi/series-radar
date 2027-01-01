package com.serieradar.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.os.Build;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.content.pm.ActivityInfo;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.core.content.FileProvider;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.datasource.HttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;
import androidx.media3.ui.CaptionStyleCompat;
import androidx.media3.ui.PlayerView;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

import org.json.JSONArray;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * «پخش داخلی»: Media3 ExoPlayer inside the app, so a CCloud direct file or
 * a downloaded offline file plays without leaving Series Radar, with the
 * auto-picked Persian subtitle attached as an SRT sidecar.
 *
 * Honest codec limits: ExoPlayer uses the phone's own decoders, so some
 * MKV/HEVC/AC3/DTS files will not play here even though MX Player (own
 * codecs) handles them. Playback errors surface a Persian explanation and
 * a one-tap «پخش با MX Player» fallback carrying the same URL + subtitle;
 * the MX action also stays available in the top bar at all times.
 *
 * Resume: position is saved per media key (PlayerProgressStore) every few
 * seconds and on exit; reopening the same title continues where it left
 * off, and the web layer reads the positions back into «ادامه تماشا».
 * Subtitle offset shifts the SRT timings (PlayerLogic.shiftSrt) and is
 * remembered per title.
 */
public class PlayerActivity extends Activity {

    static final String EXTRA_URL = "url";
    static final String EXTRA_LOCAL_PATH = "localPath";
    static final String EXTRA_TITLE = "title";
    static final String EXTRA_SUBTITLE_URL = "subtitleUrl";
    static final String EXTRA_SUBTITLE_LOCAL_PATH = "subtitleLocalPath";
    static final String EXTRA_SUBTITLE_NAME = "subtitleName";
    static final String EXTRA_MEDIA_KEY = "mediaKey";
    static final String EXTRA_SUBTITLE_OPTIONS = "subtitleOptions";
    static final String EXTRA_NEXT_EPISODE = "nextEpisode";
    static final String EXTRA_NEXT_LABEL = "nextEpisodeLabel";

    private static final int MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;
    private static final long SUBTITLE_WAIT_MS = 6_000L;

    private ExoPlayer player;
    private PlayerView playerView;
    private TextView statusText;
    private TextView offsetLabel;
    private Button subtitleToggleButton;
    private Button fontSizeButton;
    private Button unlockButton;
    private View nextOverlay;
    private TextView nextOverlayText;
    private TextView titleView;
    private View topBar;
    private View controlRow;
    private View errorOverlay;
    private TextView errorText;
    private Button restartButton;

    private String videoUrl = "";
    private String localPath = "";
    private String title = "";
    private String subtitleUrl = "";
    private String subtitleLocalPath = "";
    private String subtitleName = "فارسی";
    private String mediaKey = "";

    private String originalSrt = null;
    private boolean subtitleEnabled = true;
    private long subtitleOffsetMs = 0L;
    private boolean started = false;
    private boolean wasPlaying = false;
    private long resumeMs = 0L;
    private boolean locked = false;
    private float subtitleFontSize = PlayerLogic.SUBTITLE_FONT_SIZES[1];
    private String nextEpisodeJson = "";
    private String nextEpisodeLabel = "";
    private boolean nextCancelled = false;
    private int countdownLeft = 0;
    // DarkNama patterns (issue #32): bounded classified auto-retry and a
    // resume seek that only fires once the player is STATE_READY.
    private int autoRetryCount = 0;
    private long pendingSeekMs = 0L;
    private Uri currentSubtitleUri = null;

    /** One switchable Persian subtitle (url + display name). */
    private static final class SubtitleChoice {
        final String url;
        final String name;

        SubtitleChoice(String url, String name) {
            this.url = url;
            this.name = name;
        }
    }

    private final List<SubtitleChoice> subtitleOptions = new ArrayList<>();

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final ExecutorService subtitleExecutor = Executors.newSingleThreadExecutor();
    private final Runnable progressSaver = new Runnable() {
        @Override
        public void run() {
            saveProgress();
            handler.postDelayed(this, 2_000L);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // targetSdk 35 edge-to-edge: the player is fullscreen by design,
        // so draw behind the (hidden) system bars explicitly.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            getWindow().setDecorFitsSystemWindows(false);
        }
        // hideSystemBars() must NOT run here: before setContentView the
        // decorView may still be null (Xiaomi) and getInsetsController()
        // NPEs inside PhoneWindow. It runs after setContentView in
        // buildUi() and again from onWindowFocusChanged().

        videoUrl = extra(EXTRA_URL);
        localPath = extra(EXTRA_LOCAL_PATH);
        title = extra(EXTRA_TITLE);
        subtitleUrl = extra(EXTRA_SUBTITLE_URL);
        subtitleLocalPath = extra(EXTRA_SUBTITLE_LOCAL_PATH);
        subtitleName = MainActivity.sanitizeSubtitleName(extra(EXTRA_SUBTITLE_NAME));
        mediaKey = PlayerLogic.sanitizeMediaKey(extra(EXTRA_MEDIA_KEY));

        if (!isPlayableSource()) {
            Toast.makeText(this, "لینک پخش معتبر نیست", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        // A bad subtitle must never block playback.
        if (!subtitleUrl.isEmpty() && !MainActivity.isHttpVideoUrl(subtitleUrl)) {
            subtitleUrl = "";
        }
        if (!subtitleLocalPath.isEmpty() && !isAppStorageFile(subtitleLocalPath)) {
            subtitleLocalPath = "";
        }
        parseSubtitleOptions(extra(EXTRA_SUBTITLE_OPTIONS));
        nextEpisodeJson = extra(EXTRA_NEXT_EPISODE);
        nextEpisodeLabel = extra(EXTRA_NEXT_LABEL);
        // No subtitle attached yet but the web layer sent options from the
        // subtitle API: auto-pick the best (first) one so playback still
        // starts subtitled; the viewer can switch mid-playback.
        if (subtitleUrl.isEmpty() && subtitleLocalPath.isEmpty()
                && !subtitleOptions.isEmpty()) {
            subtitleUrl = subtitleOptions.get(0).url;
            subtitleName = subtitleOptions.get(0).name;
        }
        subtitleFontSize = PlayerProgressStore.subtitleFontSize(this);
        subtitleOffsetMs = PlayerProgressStore.subtitleOffsetMs(this, mediaKey);
        resumeMs = PlayerLogic.resumePositionMs(
                PlayerProgressStore.positionMs(this, mediaKey),
                PlayerProgressStore.durationMs(this, mediaKey));

        buildUi();
        buildPlayer();
        prepareWithSubtitle();
    }

    private String extra(String key) {
        String value = getIntent() == null ? null : getIntent().getStringExtra(key);
        return value == null ? "" : value.trim();
    }

    private void parseSubtitleOptions(String json) {
        subtitleOptions.clear();
        if (json == null || json.isEmpty()) return;
        try {
            JSONArray array = new JSONArray(json);
            for (int i = 0; i < array.length() && subtitleOptions.size() < 20; i++) {
                JSONObject item = array.optJSONObject(i);
                if (item == null) continue;
                String url = item.optString("url", "").trim();
                if (!MainActivity.isHttpVideoUrl(url)) continue;
                String name = MainActivity.sanitizeSubtitleName(
                        item.optString("name", "فارسی"));
                subtitleOptions.add(new SubtitleChoice(url,
                        name.isEmpty() ? "فارسی" : name + " " + (subtitleOptions.size() + 1)));
            }
        } catch (Exception ignored) {
            subtitleOptions.clear();
        }
    }

    private boolean isPlayableSource() {
        if (!localPath.isEmpty()) return isAppStorageFile(localPath);
        return MainActivity.isHttpVideoUrl(videoUrl);
    }

    /** Local files may only come from the app's own storage (downloads). */
    private boolean isAppStorageFile(String path) {
        try {
            File file = new File(path);
            if (!file.isFile() || file.length() == 0) return false;
            String canonical = file.getCanonicalPath();
            File[] roots = {
                    getExternalFilesDir(null), getFilesDir(), getCacheDir(),
            };
            for (File root : roots) {
                if (root != null && canonical.startsWith(
                        root.getCanonicalPath() + File.separator)) {
                    return true;
                }
            }
            return false;
        } catch (Exception ignored) {
            return false;
        }
    }

    private Uri videoUri() {
        return localPath.isEmpty() ? Uri.parse(videoUrl) : Uri.fromFile(new File(localPath));
    }

    // ------------------------------------------------------------------ UI

    private void buildUi() {
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);

        playerView = new PlayerView(this);
        playerView.setShowBuffering(PlayerView.SHOW_BUFFERING_ALWAYS);
        playerView.setControllerShowTimeoutMs(4_000);
        playerView.setKeepScreenOn(true);
        if (playerView.getSubtitleView() != null) {
            // DarkNama pattern (issue #32): embedded subtitle styles and
            // font sizes must be off BEFORE the user's size/color are
            // applied, otherwise an embedded style silently overrides
            // the subtitle size setting.
            playerView.getSubtitleView().setApplyEmbeddedStyles(false);
            playerView.getSubtitleView().setApplyEmbeddedFontSizes(false);
            playerView.getSubtitleView().setStyle(new CaptionStyleCompat(
                    Color.WHITE, Color.TRANSPARENT, Color.TRANSPARENT,
                    CaptionStyleCompat.EDGE_TYPE_OUTLINE, Color.BLACK, null));
            playerView.getSubtitleView().setFractionalTextSize(subtitleFontSize);
        }
        root.addView(playerView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        statusText = new TextView(this);
        statusText.setTextColor(Color.WHITE);
        statusText.setTextSize(15);
        statusText.setGravity(Gravity.CENTER);
        statusText.setText("در حال آماده‌سازی پخش…");
        FrameLayout.LayoutParams statusParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
        root.addView(statusText, statusParams);

        topBar = buildTopBar();
        FrameLayout.LayoutParams topParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.TOP);
        root.addView(topBar, topParams);

        controlRow = buildControlRow();
        FrameLayout.LayoutParams rowParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        rowParams.bottomMargin = dp(76);
        root.addView(controlRow, rowParams);

        unlockButton = chipButton("🔓 باز کردن قفل");
        unlockButton.setVisibility(View.GONE);
        unlockButton.setOnClickListener(v -> setLocked(false));
        FrameLayout.LayoutParams unlockParams = new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.WRAP_CONTENT,
                FrameLayout.LayoutParams.WRAP_CONTENT,
                Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL);
        unlockParams.bottomMargin = dp(24);
        root.addView(unlockButton, unlockParams);

        nextOverlay = buildNextOverlay();
        nextOverlay.setVisibility(View.GONE);
        root.addView(nextOverlay, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        errorOverlay = buildErrorOverlay();
        errorOverlay.setVisibility(View.GONE);
        root.addView(errorOverlay, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT));

        playerView.setControllerVisibilityListener(
                (PlayerView.ControllerVisibilityListener) visibility -> {
            if (locked) return;
            topBar.setVisibility(visibility);
            controlRow.setVisibility(visibility);
            if (visibility == View.VISIBLE) hideSystemBars();
        });

        setContentView(root);
        hideSystemBars();
    }

    private View buildTopBar() {
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setPadding(dp(10), dp(8), dp(10), dp(8));
        bar.setBackgroundColor(0x66000000);

        Button back = chipButton("بازگشت");
        back.setOnClickListener(v -> finish());
        bar.addView(back);

        titleView = new TextView(this);
        titleView.setText(title.isEmpty() ? "پخش داخلی" : title);
        titleView.setTextColor(Color.WHITE);
        titleView.setTextSize(15);
        titleView.setTypeface(Typeface.DEFAULT_BOLD);
        titleView.setSingleLine(true);
        titleView.setEllipsize(android.text.TextUtils.TruncateAt.END);
        LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(
                0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        titleParams.setMargins(dp(10), 0, dp(10), 0);
        bar.addView(titleView, titleParams);

        restartButton = chipButton("از اول");
        restartButton.setVisibility(resumeMs > 0 ? View.VISIBLE : View.GONE);
        restartButton.setOnClickListener(v -> {
            if (player != null) player.seekTo(0);
            restartButton.setVisibility(View.GONE);
        });
        bar.addView(restartButton);

        if (!nextEpisodeJson.isEmpty()) {
            Button next = chipButton("قسمت بعد ⏭");
            next.setOnClickListener(v -> playNextEpisode());
            bar.addView(next);
        }

        Button lock = chipButton("🔒 قفل");
        lock.setOnClickListener(v -> setLocked(true));
        bar.addView(lock);

        Button mx = chipButton("پخش با MX Player");
        mx.setOnClickListener(v -> openInMxPlayer());
        bar.addView(mx);
        return bar;
    }

    private View buildControlRow() {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(8), dp(6), dp(8), dp(6));
        row.setBackgroundColor(0x66000000);

        Button back10 = chipButton("۱۰ ثانیه عقب");
        back10.setOnClickListener(v -> seekBy(-10_000L));
        row.addView(back10);

        Button forward10 = chipButton("۱۰ ثانیه جلو");
        forward10.setOnClickListener(v -> seekBy(10_000L));
        row.addView(forward10);

        Button speed = chipButton(PlayerLogic.toPersianDigits(
                "سرعت " + PlayerLogic.speedLabel(1.0f)));
        speed.setOnClickListener(v -> {
            if (player == null) return;
            float next = PlayerLogic.nextSpeed(player.getPlaybackParameters().speed);
            player.setPlaybackSpeed(next);
            speed.setText(PlayerLogic.toPersianDigits(
                    "سرعت " + PlayerLogic.speedLabel(next)));
        });
        row.addView(speed);

        subtitleToggleButton = chipButton("زیرنویس: روشن");
        subtitleToggleButton.setOnClickListener(v -> {
            subtitleEnabled = !subtitleEnabled;
            applySubtitleEnabled();
        });
        row.addView(subtitleToggleButton);

        Button offsetMinus = chipButton("زیرنویس −۰٫۵ث");
        offsetMinus.setOnClickListener(v -> changeSubtitleOffset(-500L));
        row.addView(offsetMinus);

        offsetLabel = new TextView(this);
        offsetLabel.setTextColor(Color.WHITE);
        offsetLabel.setTextSize(13);
        offsetLabel.setPadding(dp(4), 0, dp(4), 0);
        updateOffsetLabel();
        row.addView(offsetLabel);

        Button offsetPlus = chipButton("زیرنویس +۰٫۵ث");
        offsetPlus.setOnClickListener(v -> changeSubtitleOffset(500L));
        row.addView(offsetPlus);

        Button switchSubtitle = chipButton("تعویض زیرنویس");
        switchSubtitle.setOnClickListener(v -> showSubtitlePicker());
        row.addView(switchSubtitle);

        fontSizeButton = chipButton(fontSizeButtonText());
        fontSizeButton.setOnClickListener(v -> cycleSubtitleFontSize());
        row.addView(fontSizeButton);
        return row;
    }


    private String fontSizeButtonText() {
        return "فونت زیرنویس: "
                + PlayerLogic.subtitleFontSizeLabelFa(subtitleFontSize);
    }

    private void cycleSubtitleFontSize() {
        subtitleFontSize = PlayerLogic.nextSubtitleFontSize(subtitleFontSize);
        PlayerProgressStore.saveSubtitleFontSize(this, subtitleFontSize);
        if (playerView.getSubtitleView() != null) {
            // Keep embedded styles off so this size always wins (#32).
            playerView.getSubtitleView().setApplyEmbeddedStyles(false);
            playerView.getSubtitleView().setApplyEmbeddedFontSizes(false);
            playerView.getSubtitleView().setFractionalTextSize(subtitleFontSize);
        }
        fontSizeButton.setText(fontSizeButtonText());
    }

    /** Screen lock: controls disappear, only the unlock chip remains. */
    private void setLocked(boolean value) {
        locked = value;
        unlockButton.setVisibility(value ? View.VISIBLE : View.GONE);
        topBar.setVisibility(value ? View.GONE : View.VISIBLE);
        controlRow.setVisibility(value ? View.GONE : View.VISIBLE);
        playerView.setUseController(!value);
        if (value) {
            Toast.makeText(this, "کنترل‌ها قفل شد", Toast.LENGTH_SHORT).show();
        }
        hideSystemBars();
    }

    /** Switch the Persian subtitle mid-playback, without leaving. */
    private void showSubtitlePicker() {
        if (subtitleOptions.isEmpty()) {
            Toast.makeText(this,
                    "زیرنویس دیگری برای این عنوان پیدا نشد",
                    Toast.LENGTH_LONG).show();
            return;
        }
        String[] names = new String[subtitleOptions.size() + 1];
        for (int i = 0; i < subtitleOptions.size(); i++) {
            names[i] = subtitleOptions.get(i).name
                    + (subtitleOptions.get(i).url.equals(subtitleUrl) ? " ✓" : "");
        }
        names[subtitleOptions.size()] = "بدون زیرنویس";
        new AlertDialog.Builder(this)
                .setTitle("زیرنویس فارسی")
                .setItems(names, (dialog, which) -> {
                    if (which >= subtitleOptions.size()) {
                        applySubtitleChoice(null);
                    } else {
                        applySubtitleChoice(subtitleOptions.get(which));
                    }
                })
                .show();
    }

    private void applySubtitleChoice(SubtitleChoice choice) {
        if (player == null || !started) return;
        long position = player.getCurrentPosition();
        boolean playing = player.getPlayWhenReady();
        if (choice == null) {
            originalSrt = null;
            subtitleUrl = "";
            subtitleEnabled = false;
            currentSubtitleUri = null;
            player.setMediaItem(buildMediaItem(null), position);
            player.prepare();
            player.setPlayWhenReady(playing);
            applySubtitleEnabled();
            return;
        }
        subtitleUrl = choice.url;
        subtitleName = choice.name;
        subtitleLocalPath = "";
        subtitleEnabled = true;
        Toast.makeText(this, "در حال آوردن زیرنویس…", Toast.LENGTH_SHORT).show();
        subtitleExecutor.execute(() -> {
            String srt = fetchSubtitle();
            handler.post(() -> {
                if (player == null) return;
                if (srt == null || srt.trim().isEmpty()) {
                    Toast.makeText(this, "این زیرنویس نیامد؛ قبلی ماند",
                            Toast.LENGTH_LONG).show();
                    return;
                }
                originalSrt = srt;
                long now = player.getCurrentPosition();
                boolean wasPlayingNow = player.getPlayWhenReady();
                currentSubtitleUri = writeShiftedSubtitle();
                player.setMediaItem(buildMediaItem(currentSubtitleUri), now);
                player.prepare();
                player.setPlayWhenReady(wasPlayingNow);
                applySubtitleEnabled();
            });
        });
    }

    private View buildNextOverlay() {
        LinearLayout overlay = new LinearLayout(this);
        overlay.setOrientation(LinearLayout.VERTICAL);
        overlay.setGravity(Gravity.CENTER);
        overlay.setPadding(dp(24), dp(24), dp(24), dp(24));
        overlay.setBackgroundColor(0xCC000000);

        nextOverlayText = new TextView(this);
        nextOverlayText.setTextColor(Color.WHITE);
        nextOverlayText.setTextSize(17);
        nextOverlayText.setGravity(Gravity.CENTER);
        overlay.addView(nextOverlayText);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        buttons.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams buttonsParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        buttonsParams.topMargin = dp(18);
        overlay.addView(buttons, buttonsParams);

        Button playNow = chipButton("پخش قسمت بعد");
        playNow.setOnClickListener(v -> playNextEpisode());
        buttons.addView(playNow);

        Button cancel = chipButton("لغو");
        cancel.setOnClickListener(v -> {
            nextCancelled = true;
            handler.removeCallbacks(countdownTick);
            nextOverlay.setVisibility(View.GONE);
            statusText.setText("پخش تمام شد");
            statusText.setVisibility(View.VISIBLE);
        });
        buttons.addView(cancel);

        Button back = chipButton("بازگشت");
        back.setOnClickListener(v -> finish());
        buttons.addView(back);
        return overlay;
    }

    private final Runnable countdownTick = new Runnable() {
        @Override
        public void run() {
            if (!PlayerLogic.shouldAutoplayNext(
                    !nextEpisodeJson.isEmpty(), nextCancelled)) {
                return;
            }
            if (countdownLeft <= 0) {
                playNextEpisode();
                return;
            }
            nextOverlayText.setText("قسمت بعد تا "
                    + PlayerLogic.toPersianDigits(String.valueOf(countdownLeft))
                    + " ثانیهٔ دیگر پخش می‌شود…");
            countdownLeft--;
            handler.postDelayed(this, 1_000L);
        }
    };

    /** Episode ended: autoplay-next with countdown, or an honest button. */
    private void onEpisodeEnded() {
        PlayerProgressStore.clear(this, mediaKey);
        if (locked) setLocked(false);
        if (!nextEpisodeJson.isEmpty()) {
            nextCancelled = false;
            countdownLeft = PlayerLogic.NEXT_EPISODE_COUNTDOWN_SECONDS;
            nextOverlay.setVisibility(View.VISIBLE);
            handler.removeCallbacks(countdownTick);
            handler.post(countdownTick);
        } else if (!nextEpisodeLabel.isEmpty()) {
            // Next episode exists but no playable file was resolved:
            // say so honestly instead of pretending autoplay.
            nextOverlayText.setText("قسمت بعد (" + nextEpisodeLabel
                    + ") هنوز فایل پخش آماده ندارد؛ از پنل «منابع پخش» انتخابش کنید.");
            nextOverlay.setVisibility(View.VISIBLE);
        } else {
            statusText.setText("پخش تمام شد");
            statusText.setVisibility(View.VISIBLE);
        }
    }

    /** Switches playback to the resolved next episode in place. */
    private void playNextEpisode() {
        if (nextEpisodeJson.isEmpty()) {
            finish();
            return;
        }
        try {
            JSONObject next = new JSONObject(nextEpisodeJson);
            String url = next.optString("url", "").trim();
            if (!MainActivity.isHttpVideoUrl(url)) {
                Toast.makeText(this, "لینک قسمت بعد معتبر نیست",
                        Toast.LENGTH_LONG).show();
                return;
            }
            handler.removeCallbacks(countdownTick);
            nextOverlay.setVisibility(View.GONE);
            saveProgress();
            videoUrl = url;
            localPath = "";
            title = next.optString("title", title);
            subtitleUrl = next.optString("subtitleUrl", "").trim();
            if (!subtitleUrl.isEmpty()
                    && !MainActivity.isHttpVideoUrl(subtitleUrl)) {
                subtitleUrl = "";
            }
            subtitleLocalPath = "";
            subtitleName = MainActivity.sanitizeSubtitleName(
                    next.optString("subtitleName", "فارسی"));
            mediaKey = PlayerLogic.sanitizeMediaKey(
                    next.optString("mediaKey", ""));
            parseSubtitleOptions(next.optString("subtitleOptions", ""));
            if (subtitleUrl.isEmpty() && !subtitleOptions.isEmpty()) {
                subtitleUrl = subtitleOptions.get(0).url;
                subtitleName = subtitleOptions.get(0).name;
            }
            // Only one hop is resolved; a further next is not promised.
            nextEpisodeJson = "";
            nextEpisodeLabel = "";
            originalSrt = null;
            subtitleEnabled = true;
            started = false;
            autoRetryCount = 0;
            pendingSeekMs = 0L;
            currentSubtitleUri = null;
            subtitleOffsetMs = PlayerProgressStore.subtitleOffsetMs(this, mediaKey);
            resumeMs = PlayerLogic.resumePositionMs(
                    PlayerProgressStore.positionMs(this, mediaKey),
                    PlayerProgressStore.durationMs(this, mediaKey));
            if (titleView != null) titleView.setText(title);
            updateOffsetLabel();
            if (restartButton != null) {
                restartButton.setVisibility(resumeMs > 0 ? View.VISIBLE : View.GONE);
            }
            statusText.setText("در حال آماده‌سازی قسمت بعد…");
            statusText.setVisibility(View.VISIBLE);
            prepareWithSubtitle();
        } catch (Exception ignored) {
            Toast.makeText(this, "پخش قسمت بعد ممکن نشد", Toast.LENGTH_LONG).show();
        }
    }

    private View buildErrorOverlay() {
        LinearLayout overlay = new LinearLayout(this);
        overlay.setOrientation(LinearLayout.VERTICAL);
        overlay.setGravity(Gravity.CENTER);
        overlay.setPadding(dp(24), dp(24), dp(24), dp(24));
        overlay.setBackgroundColor(0xE6000000);

        errorText = new TextView(this);
        errorText.setTextColor(Color.WHITE);
        errorText.setTextSize(16);
        errorText.setGravity(Gravity.CENTER);
        overlay.addView(errorText);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        buttons.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams buttonsParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        buttonsParams.topMargin = dp(18);
        overlay.addView(buttons, buttonsParams);

        Button retry = chipButton("تلاش دوباره");
        retry.setOnClickListener(v -> {
            errorOverlay.setVisibility(View.GONE);
            // A manual retry is a fresh decision: reset the auto-retry
            // budget and resume from the saved position (#32).
            autoRetryCount = 0;
            if (player != null) {
                long position = Math.max(0L, player.getCurrentPosition());
                if (pendingSeekMs > position) position = pendingSeekMs;
                pendingSeekMs = position;
                player.setMediaItem(buildMediaItem(currentSubtitleUri));
                player.prepare();
                player.play();
                applySubtitleEnabled();
            }
        });
        buttons.addView(retry);

        Button mx = chipButton("پخش با MX Player");
        mx.setOnClickListener(v -> openInMxPlayer());
        buttons.addView(mx);

        Button back = chipButton("بازگشت");
        back.setOnClickListener(v -> finish());
        buttons.addView(back);
        return overlay;
    }

    private Button chipButton(String text) {
        Button button = new Button(this);
        button.setText(text);
        button.setTextColor(Color.WHITE);
        button.setTextSize(13);
        button.setAllCaps(false);
        button.setBackgroundColor(0x33FFFFFF);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT);
        params.setMargins(dp(3), 0, dp(3), 0);
        button.setLayoutParams(params);
        button.setPadding(dp(10), dp(4), dp(10), dp(4));
        return button;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    private void hideSystemBars() {
        // DecorView is created lazily; before setContentView (or on some
        // OEM builds, Xiaomi included) getWindow().getInsetsController()
        // dereferences a null decorView and crashes the activity start.
        // System bars are cosmetic: never let them kill playback.
        if (getWindow() == null) return;
        View decor = getWindow().peekDecorView();
        if (decor == null) return;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                WindowInsetsController controller =
                        getWindow().getInsetsController();
                if (controller != null) {
                    controller.hide(WindowInsets.Type.systemBars());
                    controller.setSystemBarsBehavior(
                            WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    return;
                }
            }
        } catch (RuntimeException ignored) {
            // fall through to the legacy flags below
        }
        decor.setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    // -------------------------------------------------------------- player

    private void buildPlayer() {
        // One shared HTTP factory for the playlist, HLS segments and
        // cross-protocol redirects, so User-Agent/Referer and the 30s
        // timeouts apply to every stream request (issue #32 secondary).
        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
                .setUserAgent("SeriesRadar-Android")
                .setAllowCrossProtocolRedirects(true)
                .setConnectTimeoutMs(30_000)
                .setReadTimeoutMs(30_000);
        String referer = PlayerLogic.streamReferer(videoUrl);
        if (referer != null) {
            java.util.Map<String, String> headers = new java.util.HashMap<>();
            headers.put("Referer", referer);
            httpFactory.setDefaultRequestProperties(headers);
        }
        DefaultDataSource.Factory dataSourceFactory =
                new DefaultDataSource.Factory(this, httpFactory);

        DefaultTrackSelector trackSelector = new DefaultTrackSelector(this);
        trackSelector.setParameters(trackSelector.buildUponParameters()
                .setPreferredTextLanguage("fa")
                .setPreferredAudioLanguage("fa"));

        player = new ExoPlayer.Builder(this)
                .setRenderersFactory(new DefaultRenderersFactory(this)
                        .setEnableDecoderFallback(true))
                .setMediaSourceFactory(new DefaultMediaSourceFactory(dataSourceFactory))
                .setTrackSelector(trackSelector)
                .setLoadControl(new DefaultLoadControl.Builder()
                        .setBufferDurationsMs(15_000, 60_000, 2_500, 5_000)
                        .build())
                .setSeekBackIncrementMs(10_000)
                .setSeekForwardIncrementMs(10_000)
                .build();
        playerView.setPlayer(player);
        player.addListener(new Player.Listener() {
            @Override
            public void onPlaybackStateChanged(int state) {
                if (state == Player.STATE_BUFFERING) {
                    statusText.setText("در حال بارگذاری…");
                    statusText.setVisibility(View.VISIBLE);
                } else if (state == Player.STATE_READY) {
                    statusText.setVisibility(View.GONE);
                    // Playback is healthy again: the auto-retry budget
                    // resets, and a pending resume/retry seek fires only
                    // now that the item is ready and seekable (#32).
                    autoRetryCount = 0;
                    applyPendingSeek();
                } else if (state == Player.STATE_ENDED) {
                    onEpisodeEnded();
                }
            }

            @Override
            public void onPlayerError(PlaybackException error) {
                handlePlaybackError(error);
            }
        });
    }

    /**
     * Fetches the Persian SRT first (our own API, small file; local for
     * downloads) so playback starts once, already subtitled and resumed.
     * If the subtitle cannot be fetched quickly, the video starts without
     * it and says so — a subtitle problem never blocks playback.
     */
    private void prepareWithSubtitle() {
        boolean hasSubtitle = !subtitleUrl.isEmpty() || !subtitleLocalPath.isEmpty();
        if (!hasSubtitle) {
            startPlayback(null);
            return;
        }
        handler.postDelayed(() -> {
            if (!started) {
                Toast.makeText(this,
                        "زیرنویس فارسی نیامد؛ پخش بدون زیرنویس شروع شد",
                        Toast.LENGTH_LONG).show();
                startPlayback(null);
            }
        }, SUBTITLE_WAIT_MS);
        subtitleExecutor.execute(() -> {
            String srt = fetchSubtitle();
            handler.post(() -> {
                if (started) return;
                if (srt == null || srt.trim().isEmpty()) {
                    Toast.makeText(this,
                            "زیرنویس فارسی نیامد؛ پخش بدون زیرنویس شروع شد",
                            Toast.LENGTH_LONG).show();
                    startPlayback(null);
                } else {
                    originalSrt = srt;
                    startPlayback(writeShiftedSubtitle());
                }
            });
        });
    }

    private String fetchSubtitle() {
        try {
            byte[] bytes;
            if (!subtitleLocalPath.isEmpty()) {
                try (InputStream in = new FileInputStream(subtitleLocalPath)) {
                    bytes = readCapped(in);
                }
            } else {
                HttpURLConnection connection =
                        (HttpURLConnection) new URL(subtitleUrl).openConnection();
                connection.setConnectTimeout(10_000);
                connection.setReadTimeout(10_000);
                connection.setRequestProperty("User-Agent", "SeriesRadar-Android");
                connection.setInstanceFollowRedirects(true);
                try {
                    if (connection.getResponseCode() / 100 != 2) return null;
                    try (InputStream in = connection.getInputStream()) {
                        bytes = readCapped(in);
                    }
                } finally {
                    connection.disconnect();
                }
            }
            if (bytes == null || bytes.length == 0) return null;
            String text = new String(bytes, StandardCharsets.UTF_8);
            return text.startsWith("\uFEFF") ? text.substring(1) : text;
        } catch (Exception ignored) {
            return null;
        }
    }

    private byte[] readCapped(InputStream in) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[16 * 1024];
        int read;
        while ((read = in.read(buffer)) != -1) {
            out.write(buffer, 0, read);
            if (out.size() > MAX_SUBTITLE_BYTES) return null;
        }
        return out.toByteArray();
    }

    /** Writes the offset-shifted SRT to cache; returns its file URI. */
    private Uri writeShiftedSubtitle() {
        if (originalSrt == null) return null;
        try {
            File dir = new File(getCacheDir(), "player-subtitles");
            if (!dir.exists() && !dir.mkdirs()) return null;
            File file = new File(dir,
                    PlayerLogic.sanitizeMediaKey(mediaKey).replace(':', '_') + ".srt");
            try (FileOutputStream out = new FileOutputStream(file)) {
                out.write(PlayerLogic.shiftSrt(originalSrt, subtitleOffsetMs)
                        .getBytes(StandardCharsets.UTF_8));
            }
            return Uri.fromFile(file);
        } catch (Exception ignored) {
            return null;
        }
    }

    private MediaItem buildMediaItem(Uri subtitleFileUri) {
        MediaItem.Builder builder = new MediaItem.Builder()
                .setUri(videoUri())
                .setMediaId(mediaKey.isEmpty() ? videoUri().toString() : mediaKey);
        if (subtitleFileUri != null) {
            builder.setSubtitleConfigurations(java.util.Collections.singletonList(
                    new MediaItem.SubtitleConfiguration.Builder(subtitleFileUri)
                            .setMimeType(MimeTypes.APPLICATION_SUBRIP)
                            .setLanguage("fa")
                            .setLabel(subtitleName)
                            .setSelectionFlags(C.SELECTION_FLAG_DEFAULT)
                            .build()));
        }
        return builder.build();
    }

    private void startPlayback(Uri subtitleFileUri) {
        if (started || player == null) return;
        started = true;
        currentSubtitleUri = subtitleFileUri;
        // Resume seek is deferred until STATE_READY + seekable (#32);
        // passing it as a start position seeks before the item is ready
        // and can land past the end on a changed/shortened file.
        pendingSeekMs = resumeMs;
        player.setMediaItem(buildMediaItem(subtitleFileUri));
        player.prepare();
        player.play();
        applySubtitleEnabled();
        handler.removeCallbacks(progressSaver);
        handler.postDelayed(progressSaver, 2_000L);
    }

    /**
     * Fires a deferred resume/retry seek once playback is STATE_READY.
     * Skips silently when the item is not seekable (live/unknown), and
     * caps the target one second before the end.
     */
    private void applyPendingSeek() {
        if (player == null || pendingSeekMs <= 0) return;
        long target = pendingSeekMs;
        pendingSeekMs = 0L;
        if (!player.isCurrentMediaItemSeekable()) return;
        long capped = PlayerLogic.clampSeekTargetMs(target, player.getDuration());
        if (capped <= 0) return;
        player.seekTo(capped);
        Toast.makeText(this,
                "از " + PlayerLogic.formatClockFa(capped) + " ادامه پیدا کرد",
                Toast.LENGTH_LONG).show();
    }

    private void seekBy(long deltaMs) {
        if (player == null) return;
        long target = PlayerLogic.clampSeekTargetMs(
                player.getCurrentPosition() + deltaMs, player.getDuration());
        player.seekTo(target);
    }

    private void applySubtitleEnabled() {
        subtitleToggleButton.setText(subtitleEnabled ? "زیرنویس: روشن" : "زیرنویس: خاموش");
        if (player == null) return;
        player.setTrackSelectionParameters(player.getTrackSelectionParameters()
                .buildUpon()
                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, !subtitleEnabled)
                .build());
    }

    private void updateOffsetLabel() {
        String sign = subtitleOffsetMs > 0 ? "+" : subtitleOffsetMs < 0 ? "−" : "";
        String seconds = PlayerLogic.toPersianDigits(
                String.format(java.util.Locale.ROOT, "%.1f",
                        Math.abs(subtitleOffsetMs) / 1000.0));
        offsetLabel.setText(sign + seconds + "ث");
    }

    private void changeSubtitleOffset(long deltaMs) {
        if (originalSrt == null) {
            Toast.makeText(this, "زیرنویس جداگانه‌ای برای جابه‌جایی نیست",
                    Toast.LENGTH_SHORT).show();
            return;
        }
        subtitleOffsetMs = Math.max(-PlayerLogic.MAX_SUBTITLE_OFFSET_MS,
                Math.min(PlayerLogic.MAX_SUBTITLE_OFFSET_MS, subtitleOffsetMs + deltaMs));
        PlayerProgressStore.saveSubtitleOffsetMs(this, mediaKey, subtitleOffsetMs);
        updateOffsetLabel();
        if (player == null || !started) return;
        // Rebuild the item with re-shifted timings at the same position.
        long position = player.getCurrentPosition();
        boolean playing = player.getPlayWhenReady();
        currentSubtitleUri = writeShiftedSubtitle();
        player.setMediaItem(buildMediaItem(currentSubtitleUri), position);
        player.prepare();
        player.setPlayWhenReady(playing);
        applySubtitleEnabled();
    }

    /**
     * Classified bounded auto-retry (DarkNama pattern, issue #32): only
     * transient network/timeout and HTTP 408/429/5xx failures retry, at
     * most twice with increasing delay, resuming from the same position.
     * 404/decode/format errors surface immediately; nothing retries
     * forever behind the viewer's back.
     */
    private void handlePlaybackError(PlaybackException error) {
        saveProgress();
        int errorClass = PlayerLogic.classifyPlaybackError(
                error.errorCode, httpStatusOf(error));
        if (player != null && PlayerLogic.isRetryableErrorClass(errorClass)
                && autoRetryCount < PlayerLogic.MAX_AUTO_RETRIES) {
            autoRetryCount++;
            long position = Math.max(0L, player.getCurrentPosition());
            // A pending resume that never fired outranks the (still 0)
            // current position, so a retry never restarts the title.
            if (pendingSeekMs > position) position = pendingSeekMs;
            final long resumeFromMs = position;
            statusText.setText("اتصال قطع شد؛ تلاش دوباره ("
                    + PlayerLogic.toPersianDigits(String.valueOf(autoRetryCount))
                    + " از "
                    + PlayerLogic.toPersianDigits(
                            String.valueOf(PlayerLogic.MAX_AUTO_RETRIES))
                    + ")…");
            statusText.setVisibility(View.VISIBLE);
            handler.postDelayed(() -> {
                if (player == null) return;
                pendingSeekMs = resumeFromMs;
                player.setMediaItem(buildMediaItem(currentSubtitleUri));
                player.prepare();
                player.play();
                applySubtitleEnabled();
            }, PlayerLogic.retryDelayMs(autoRetryCount));
            return;
        }
        showError(errorClass);
    }

    /** HTTP status behind a bad-status error, or 0 when unknown. */
    private static int httpStatusOf(PlaybackException error) {
        Throwable cause = error.getCause();
        while (cause != null) {
            if (cause instanceof HttpDataSource.InvalidResponseCodeException) {
                return ((HttpDataSource.InvalidResponseCodeException) cause)
                        .responseCode;
            }
            cause = cause.getCause();
        }
        return 0;
    }

    private void showError(int errorClass) {
        errorText.setText(PlayerLogic.playbackErrorMessageFa(errorClass));
        errorOverlay.setVisibility(View.VISIBLE);
        statusText.setVisibility(View.GONE);
    }

    /** One-tap fallback: same file + same Persian subtitle in MX Player. */
    private void openInMxPlayer() {
        saveProgress();
        if (player != null) player.pause();
        Uri subtitleUri = null;
        boolean local = !localPath.isEmpty();
        Uri uri;
        try {
            if (local) {
                uri = FileProvider.getUriForFile(this,
                        "com.serieradar.app.fileprovider", new File(localPath));
                if (!subtitleLocalPath.isEmpty()) {
                    subtitleUri = FileProvider.getUriForFile(this,
                            "com.serieradar.app.fileprovider",
                            new File(subtitleLocalPath));
                }
            } else {
                uri = Uri.parse(videoUrl);
                if (!subtitleUrl.isEmpty()) subtitleUri = Uri.parse(subtitleUrl);
            }
        } catch (Exception ignored) {
            Toast.makeText(this, "باز کردن در MX Player ممکن نشد",
                    Toast.LENGTH_LONG).show();
            return;
        }
        MxPlayerLauncher.launch(this, uri, title, subtitleUri, subtitleName,
                local, local ? null : videoUrl);
    }

    private void saveProgress() {
        if (player == null || !started || mediaKey.isEmpty()) return;
        try {
            PlayerProgressStore.save(this, mediaKey,
                    player.getCurrentPosition(), player.getDuration());
        } catch (Exception ignored) {
            /* best-effort */
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        hideSystemBars();
        if (player != null && wasPlaying) player.play();
    }

    @Override
    protected void onPause() {
        saveProgress();
        if (player != null) {
            wasPlaying = player.getPlayWhenReady();
            player.pause();
        }
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        saveProgress();
        subtitleExecutor.shutdownNow();
        if (player != null) {
            player.release();
            player = null;
        }
        super.onDestroy();
    }
}
