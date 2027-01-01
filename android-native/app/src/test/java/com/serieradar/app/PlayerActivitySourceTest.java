package com.serieradar.app;

import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.junit.Test;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/**
 * Regression guard for the v1.30.0 crash on Xiaomi: hideSystemBars() ran
 * in onCreate before setContentView, when decorView is still null, and
 * PhoneWindow.getInsetsController() NPEd, killing PlayerActivity start.
 * The call must stay after setContentView and stay null-guarded.
 */
public class PlayerActivitySourceTest {

    private static String source() throws Exception {
        String[] candidates = {
                "src/main/java/com/serieradar/app/PlayerActivity.java",
                "app/src/main/java/com/serieradar/app/PlayerActivity.java",
                "android-native/app/src/main/java/com/serieradar/app/PlayerActivity.java",
        };
        for (String path : candidates) {
            File file = new File(path);
            if (file.isFile()) {
                return new String(Files.readAllBytes(file.toPath()),
                        StandardCharsets.UTF_8);
            }
        }
        fail("PlayerActivity.java not found from " + new File(".").getAbsolutePath());
        return "";
    }

    @Test
    public void hideSystemBarsRunsOnlyAfterContentView() throws Exception {
        String src = source();
        int onCreate = src.indexOf("protected void onCreate");
        int buildUiCall = src.indexOf("buildUi();", onCreate);
        String beforeBuildUi = src.substring(onCreate, buildUiCall);
        assertTrue("hideSystemBars must not run before setContentView",
                !beforeBuildUi.contains("hideSystemBars();"));
        int setContent = src.indexOf("setContentView(root);");
        int hideAfter = src.indexOf("hideSystemBars();", setContent);
        assertTrue("hideSystemBars must run after setContentView",
                setContent >= 0 && hideAfter > setContent);
    }

    @Test
    public void hideSystemBarsIsNullGuarded() throws Exception {
        String src = source();
        assertTrue(src.contains("peekDecorView()"));
        assertTrue(src.contains("if (decor == null) return;"));
        assertTrue(src.contains("onWindowFocusChanged"));
    }

    /**
     * Issue #32 (DarkNama): embedded subtitle styles/font sizes must be
     * disabled before the user's style/size are applied, or the size
     * setting is silently overridden by the embedded style.
     */
    @Test
    public void embeddedSubtitleStylesDisabledBeforeUserStyle()
            throws Exception {
        String src = source();
        int stylesOff = src.indexOf("setApplyEmbeddedStyles(false)");
        int sizesOff = src.indexOf("setApplyEmbeddedFontSizes(false)");
        int userStyle = src.indexOf("setStyle(new CaptionStyleCompat(");
        int userSize = src.indexOf("setFractionalTextSize(subtitleFontSize)");
        assertTrue("embedded styles must be disabled", stylesOff >= 0);
        assertTrue("embedded font sizes must be disabled", sizesOff >= 0);
        assertTrue("embedded styles off before user style",
                stylesOff < userStyle);
        assertTrue("embedded sizes off before user size",
                sizesOff < userSize);
    }

    /**
     * Issue #32: resume/retry seeks fire only from STATE_READY behind a
     * seekable check, and playback errors go through the classified
     * bounded retry instead of straight to the error overlay.
     */
    @Test
    public void resumeSeekWaitsForReadyAndErrorsRetryClassified()
            throws Exception {
        String src = source();
        assertTrue(src.contains("isCurrentMediaItemSeekable()"));
        assertTrue(src.contains("applyPendingSeek();"));
        assertTrue(src.contains("handlePlaybackError(error);"));
        assertTrue(src.contains("MAX_AUTO_RETRIES"));
        // No start-position seek: setMediaItem(item, resumeMs) is gone.
        assertTrue(!src.contains("buildMediaItem(subtitleFileUri), resumeMs"));
    }
}
