package com.serieradar.app;

import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Hash pinning for the remote web UI index (v1.30).
 *
 * The deploy script publishes {@code /ui-manifest.json} next to the web
 * bundle: the SHA-256 of {@code index.html}, the UI version and an ECDSA
 * (P-256) signature over {@code "series-radar-ui-index\n<sha256>\n<version>"}.
 * The private key lives only on the server (outside git); the public key is
 * embedded here. Before a freshly fetched remote index is used, its hash
 * must match the manifest and the signature must verify — otherwise the
 * loader falls back to the cached/bundled UI and records the rejection.
 *
 * Backward compatibility: a missing/unparseable manifest (an older deploy)
 * is {@link Status#LEGACY} and keeps the pre-v1.30 behaviour, and older
 * shells simply never fetch the manifest at all. A manifest that carries a
 * hash but a bad/missing signature is {@link Status#REJECTED} (fail closed):
 * publishing a hash without signing it must not silently downgrade the pin.
 *
 * Pure Java (no Android APIs) so accept/reject is unit-testable on the JVM.
 */
final class UiHashPin {

    enum Status {
        /** Hash matched and signature verified. */
        VERIFIED,
        /** No usable manifest: legacy deploy, index accepted as before. */
        LEGACY,
        /** Manifest present but hash/signature did not verify: reject. */
        REJECTED
    }

    static final class Result {
        final Status status;
        /** Manifest UI version, or "" when unknown/legacy. */
        final String version;
        /** SHA-256 hex of the index bytes that were checked, or "". */
        final String indexSha256;

        Result(Status status, String version, String indexSha256) {
            this.status = status;
            this.version = version == null ? "" : version;
            this.indexSha256 = indexSha256 == null ? "" : indexSha256;
        }
    }

    /** Embedded P-256 public key (X.509 DER, base64). Private key: server only. */
    static final String PUBLIC_KEY_BASE64 =
            "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAETRfsXRjgcaXyyW9dSGavydL6DiO3pw67fRawP4hnxgnADBYvryfur3K4JC9++X8kfGs7fg825xO8l5Vx48IG0Q==";

    private static final Pattern SHA_FIELD =
            Pattern.compile("\"indexSha256\"\\s*:\\s*\"([0-9a-fA-F]{64})\"");
    private static final Pattern VERSION_FIELD =
            Pattern.compile("\"version\"\\s*:\\s*\"([0-9A-Za-z._-]{1,32})\"");
    private static final Pattern SIGNATURE_FIELD =
            Pattern.compile("\"signature\"\\s*:\\s*\"([A-Za-z0-9+/=]{40,200})\"");

    private UiHashPin() {
    }

    static String sha256Hex(byte[] bytes) {
        if (bytes == null) return "";
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(bytes);
            StringBuilder out = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                out.append(Character.forDigit((b >> 4) & 0xF, 16));
                out.append(Character.forDigit(b & 0xF, 16));
            }
            return out.toString();
        } catch (Exception ignored) {
            return "";
        }
    }

    /** The exact bytes the deploy script signs. */
    static byte[] signedPayload(String indexSha256, String version) {
        return ("series-radar-ui-index\n" + indexSha256 + "\n" + version)
                .getBytes(StandardCharsets.UTF_8);
    }

    /**
     * Verify {@code indexBytes} against a manifest JSON text.
     * {@code manifestJson == null} (fetch failed / 404) is LEGACY.
     */
    static Result verify(byte[] indexBytes, String manifestJson) {
        return verify(indexBytes, manifestJson, PUBLIC_KEY_BASE64);
    }

    static Result verify(byte[] indexBytes, String manifestJson,
                         String publicKeyBase64) {
        String actual = sha256Hex(indexBytes);
        if (manifestJson == null || manifestJson.trim().isEmpty()) {
            return new Result(Status.LEGACY, "", actual);
        }
        Matcher shaMatch = SHA_FIELD.matcher(manifestJson);
        if (!shaMatch.find()) {
            // A manifest without a hash is not a pin at all (e.g. the SPA
            // fallback HTML on an old deploy): keep legacy behaviour.
            return new Result(Status.LEGACY, "", actual);
        }
        String expected = shaMatch.group(1).toLowerCase(Locale.ROOT);
        Matcher versionMatch = VERSION_FIELD.matcher(manifestJson);
        String version = versionMatch.find() ? versionMatch.group(1) : "";
        if (!expected.equals(actual)) {
            return new Result(Status.REJECTED, version, actual);
        }
        Matcher signatureMatch = SIGNATURE_FIELD.matcher(manifestJson);
        if (!signatureMatch.find()
                || !verifySignature(expected, version,
                        signatureMatch.group(1), publicKeyBase64)) {
            return new Result(Status.REJECTED, version, actual);
        }
        return new Result(Status.VERIFIED, version, actual);
    }

    /** Minimal base64 decoder (java.util.Base64 needs API 26; minSdk is 24). */
    static byte[] decodeBase64(String text) {
        if (text == null) return new byte[0];
        String clean = text.replaceAll("[^A-Za-z0-9+/=]", "");
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        int buffer = 0;
        int bits = 0;
        for (int i = 0; i < clean.length(); i++) {
            char c = clean.charAt(i);
            if (c == '=') break;
            int value;
            if (c >= 'A' && c <= 'Z') value = c - 'A';
            else if (c >= 'a' && c <= 'z') value = c - 'a' + 26;
            else if (c >= '0' && c <= '9') value = c - '0' + 52;
            else if (c == '+') value = 62;
            else if (c == '/') value = 63;
            else continue;
            buffer = (buffer << 6) | value;
            bits += 6;
            if (bits >= 8) {
                bits -= 8;
                out.write((buffer >> bits) & 0xFF);
            }
        }
        return out.toByteArray();
    }

    private static boolean verifySignature(String indexSha256, String version,
                                           String signatureBase64,
                                           String publicKeyBase64) {
        try {
            byte[] keyBytes = decodeBase64(publicKeyBase64);
            PublicKey key = KeyFactory.getInstance("EC")
                    .generatePublic(new X509EncodedKeySpec(keyBytes));
            Signature verifier = Signature.getInstance("SHA256withECDSA");
            verifier.initVerify(key);
            verifier.update(signedPayload(indexSha256, version));
            return verifier.verify(decodeBase64(signatureBase64));
        } catch (Exception ignored) {
            return false;
        }
    }
}
