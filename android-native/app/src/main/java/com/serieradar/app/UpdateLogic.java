package com.serieradar.app;

import java.util.Locale;

/**
 * Pure logic for the verified in-app update: the update manifest on our
 * own HTTPS origin carries the published APK's sha256 and signer
 * fingerprint, and the shell only hands the downloaded file to the
 * installer when both match exactly. No Android imports, so every rule
 * is unit-testable on the JVM.
 */
final class UpdateLogic {

    private UpdateLogic() {
    }

    /** Only our own origin may serve an in-app update APK. */
    static boolean isTrustedUpdateUrl(String url) {
        if (url == null) return false;
        String clean = url.trim();
        return clean.startsWith("https://radar.hajsharifi.online:8443/apk/")
                && clean.endsWith(".apk")
                && !clean.contains("..")
                && !clean.contains("@");
    }

    /** Lowercase hex without separators; "" for anything malformed. */
    static String normalizeHexDigest(String value) {
        if (value == null) return "";
        String clean = value.trim().toLowerCase(Locale.ROOT)
                .replace(":", "").replace(" ", "");
        if (clean.length() != 64) return "";
        for (int i = 0; i < clean.length(); i++) {
            char c = clean.charAt(i);
            if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return "";
        }
        return clean;
    }

    /** Constant-shape comparison of two sha256 digests (either format). */
    static boolean digestMatches(String expected, String actual) {
        String want = normalizeHexDigest(expected);
        String got = normalizeHexDigest(actual);
        if (want.isEmpty() || got.isEmpty()) return false;
        int diff = 0;
        for (int i = 0; i < want.length(); i++) {
            diff |= want.charAt(i) ^ got.charAt(i);
        }
        return diff == 0;
    }

    /**
     * Full pre-install verdict: file checksum AND signer fingerprint must
     * both match the manifest. A correct checksum with a foreign signer
     * (or vice versa) is rejected, so a swapped file can never install.
     */
    static boolean verifyDownloadedApk(String expectedSha256, String actualSha256,
                                       String expectedSigner, String actualSigner) {
        return digestMatches(expectedSha256, actualSha256)
                && digestMatches(expectedSigner, actualSigner);
    }

    static boolean isValidVersionLabel(String version) {
        return version != null && version.trim().matches("\\d+\\.\\d+\\.\\d+");
    }
}
