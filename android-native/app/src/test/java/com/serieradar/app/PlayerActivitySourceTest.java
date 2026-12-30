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
}
