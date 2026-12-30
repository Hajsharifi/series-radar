package com.serieradar.app;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Verified in-app update rules: manifest digests gate the installer. */
public class UpdateLogicTest {

    private static final String SHA =
            "979db87dc8c7fa4517c35a8c4987467a86d2cb563cd5cfc9961df7955a089438";
    private static final String SIGNER =
            "835b0667cd4cfff13b40c94df41247b6ad5416d56e0226d3d99644b38618f352";

    @Test
    public void onlyOurOriginMayServeUpdates() {
        assertTrue(UpdateLogic.isTrustedUpdateUrl(
                "https://radar.hajsharifi.online:8443/apk/series-radar-1.27.0.apk"));
        assertFalse(UpdateLogic.isTrustedUpdateUrl(
                "https://evil.example/apk/series-radar.apk"));
        assertFalse(UpdateLogic.isTrustedUpdateUrl(
                "http://radar.hajsharifi.online:8443/apk/series-radar.apk"));
        assertFalse(UpdateLogic.isTrustedUpdateUrl(
                "https://radar.hajsharifi.online:8443/apk/../secret.apk"));
        assertFalse(UpdateLogic.isTrustedUpdateUrl(null));
    }

    @Test
    public void digestsNormalizeAndCompare() {
        assertEquals(SHA, UpdateLogic.normalizeHexDigest(SHA.toUpperCase()));
        assertEquals(SIGNER, UpdateLogic.normalizeHexDigest(
                "83:5B:06:67:CD:4C:FF:F1:3B:40:C9:4D:F4:12:47:B6:"
                        + "AD:54:16:D5:6E:02:26:D3:D9:96:44:B3:86:18:F3:52"));
        assertEquals("", UpdateLogic.normalizeHexDigest("xyz"));
        assertEquals("", UpdateLogic.normalizeHexDigest(null));
        assertTrue(UpdateLogic.digestMatches(SHA, SHA.toUpperCase()));
        assertFalse(UpdateLogic.digestMatches(SHA, SIGNER));
        assertFalse(UpdateLogic.digestMatches("", ""));
    }

    @Test
    public void bothChecksumAndSignerMustMatch() {
        assertTrue(UpdateLogic.verifyDownloadedApk(SHA, SHA, SIGNER, SIGNER));
        // Right file, foreign signer: rejected.
        assertFalse(UpdateLogic.verifyDownloadedApk(SHA, SHA, SIGNER, SHA));
        // Right signer, swapped file: rejected.
        assertFalse(UpdateLogic.verifyDownloadedApk(SHA, SIGNER, SIGNER, SIGNER));
        // Unreadable file/signer: rejected, never installed blind.
        assertFalse(UpdateLogic.verifyDownloadedApk(SHA, "", SIGNER, SIGNER));
        assertFalse(UpdateLogic.verifyDownloadedApk(SHA, SHA, SIGNER, ""));
    }

    @Test
    public void versionLabelsAreStrict() {
        assertTrue(UpdateLogic.isValidVersionLabel("1.29.0"));
        assertFalse(UpdateLogic.isValidVersionLabel("latest"));
        assertFalse(UpdateLogic.isValidVersionLabel("1.29"));
        assertFalse(UpdateLogic.isValidVersionLabel(null));
    }
}
