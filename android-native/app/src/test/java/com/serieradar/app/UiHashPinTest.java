package com.serieradar.app;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;

/** Accept/reject rules for the remote-UI index hash pin (v1.30). */
public class UiHashPinTest {

    private static final byte[] INDEX =
            "<!doctype html><html><body><div id=\"root\"></div></body></html>"
                    .getBytes(StandardCharsets.UTF_8);

    private KeyPair keyPair() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        return generator.generateKeyPair();
    }

    private String manifest(KeyPair pair, byte[] index, String version)
            throws Exception {
        String sha = UiHashPin.sha256Hex(index);
        Signature signer = Signature.getInstance("SHA256withECDSA");
        signer.initSign(pair.getPrivate());
        signer.update(UiHashPin.signedPayload(sha, version));
        String signature = Base64.getEncoder().encodeToString(signer.sign());
        return "{\"version\":\"" + version + "\",\"indexSha256\":\"" + sha
                + "\",\"signature\":\"" + signature + "\"}";
    }

    private String publicKey(KeyPair pair) {
        return Base64.getEncoder().encodeToString(pair.getPublic().getEncoded());
    }

    @Test
    public void signedMatchingIndexIsVerified() throws Exception {
        KeyPair pair = keyPair();
        UiHashPin.Result result = UiHashPin.verify(
                INDEX, manifest(pair, INDEX, "1.30.0"), publicKey(pair));
        assertEquals(UiHashPin.Status.VERIFIED, result.status);
        assertEquals("1.30.0", result.version);
        assertEquals(UiHashPin.sha256Hex(INDEX), result.indexSha256);
    }

    @Test
    public void tamperedIndexIsRejected() throws Exception {
        KeyPair pair = keyPair();
        String manifest = manifest(pair, INDEX, "1.30.0");
        byte[] tampered = (new String(INDEX, StandardCharsets.UTF_8) + "<!--x-->")
                .getBytes(StandardCharsets.UTF_8);
        assertEquals(UiHashPin.Status.REJECTED,
                UiHashPin.verify(tampered, manifest, publicKey(pair)).status);
    }

    @Test
    public void signatureFromAnotherKeyIsRejected() throws Exception {
        KeyPair signer = keyPair();
        KeyPair other = keyPair();
        assertEquals(UiHashPin.Status.REJECTED,
                UiHashPin.verify(INDEX, manifest(signer, INDEX, "1.30.0"),
                        publicKey(other)).status);
    }

    @Test
    public void hashWithoutSignatureIsRejected() {
        String manifest = "{\"version\":\"1.30.0\",\"indexSha256\":\""
                + UiHashPin.sha256Hex(INDEX) + "\"}";
        assertEquals(UiHashPin.Status.REJECTED,
                UiHashPin.verify(INDEX, manifest).status);
    }

    @Test
    public void missingOrHashlessManifestIsLegacy() {
        assertEquals(UiHashPin.Status.LEGACY,
                UiHashPin.verify(INDEX, null).status);
        assertEquals(UiHashPin.Status.LEGACY,
                UiHashPin.verify(INDEX, "").status);
        // SPA fallback HTML from an old deploy carries no hash field.
        assertEquals(UiHashPin.Status.LEGACY,
                UiHashPin.verify(INDEX,
                        "<!doctype html><html></html>").status);
    }

    @Test
    public void sha256HexIsLowercase64() {
        String sha = UiHashPin.sha256Hex(INDEX);
        assertEquals(64, sha.length());
        assertEquals(sha.toLowerCase(java.util.Locale.ROOT), sha);
    }
}
