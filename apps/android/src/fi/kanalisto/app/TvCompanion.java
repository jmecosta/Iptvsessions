package fi.kanalisto.app;

import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.ByteArrayOutputStream;
import java.io.OutputStream;
import java.math.BigInteger;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.interfaces.RSAPublicKey;
import java.security.spec.MGF1ParameterSpec;
import java.security.spec.RSAPublicKeySpec;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.OAEPParameterSpec;
import javax.crypto.spec.PSource;

/**
 * Single responsibility: phone-companion onboarding client.
 * Sign in -> claim TV pairing code -> add playlist from the phone.
 * Catalogue metadata/templates go to the backend; provider credentials are
 * encrypted to the TV's RSA public key (hybrid RSA-OAEP-256 + AES-256-GCM,
 * same protocol as the PWA/TV apps) so the backend only relays ciphertext.
 * Backend URL is baked in; users never type it. See docs/ARCHITECTURE.md.
 */
final class TvCompanion {

    /** Baked-in production API. TODO(owner): one Render Blueprint deploy
     *  makes this live (docs/DEPLOY-RENDER.md). No URL typing for users. */
    static final String DEFAULT_API_BASE = "https://kanalisto.onrender.com";

    interface Status { void onStatus(String text); }

    private final String apiBase;
    private String sessionToken;
    private String deviceId;
    private JSONObject tvPublicKeyJwk;

    TvCompanion(String apiBaseOverride, String sessionToken, String deviceId) {
        this.apiBase = (apiBaseOverride == null || apiBaseOverride.trim().isEmpty())
                ? DEFAULT_API_BASE : apiBaseOverride.trim().replaceAll("/+$", "");
        this.sessionToken = sessionToken;
        this.deviceId = deviceId;
    }

    String sessionToken() { return sessionToken; }
    String deviceId() { return deviceId; }
    boolean signedIn() { return sessionToken != null && !sessionToken.isEmpty(); }
    boolean paired() { return deviceId != null && !deviceId.isEmpty(); }

    // ---------- HTTP (free-tier wake retry; never asks for a URL) ----------
    private JSONObject request(String method, String path, JSONObject body, boolean auth,
                               Status status) throws Exception {
        Exception last = null;
        for (int attempt = 0; attempt < 7; attempt++) {
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(apiBase + path).openConnection();
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(60000);
                conn.setRequestMethod(method);
                conn.setRequestProperty("Content-Type", "application/json");
                if (auth && signedIn()) conn.setRequestProperty("Authorization", "Bearer " + sessionToken);
                if (body != null) {
                    conn.setDoOutput(true);
                    try (OutputStream os = conn.getOutputStream()) {
                        os.write(body.toString().getBytes(StandardCharsets.UTF_8));
                    }
                }
                int code = conn.getResponseCode();
                String text = readAll(code >= 400 ? conn.getErrorStream() : conn.getInputStream());
                JSONObject json = text.isEmpty() ? new JSONObject() : new JSONObject(text);
                if (code >= 400) throw new IllegalStateException(json.optString("error", "HTTP " + code));
                return json;
            } catch (java.io.IOException e) {
                last = e;
                if (status != null) status.onStatus(attempt < 2
                        ? "Connecting…" : "Waking server… (free tier can take a minute)");
                Thread.sleep(Math.min(3000L + attempt * 2500L, 12000L));
            }
        }
        throw new IllegalStateException("Server is waking up — try again in a minute. (" + last + ")");
    }

    private static String readAll(InputStream in) throws Exception {
        if (in == null) return "";
        StringBuilder sb = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) sb.append(line);
        }
        return sb.toString();
    }

    // ---------- account + pairing ----------
    String login(String email, String password, boolean register, Status status) throws Exception {
        JSONObject body = new JSONObject().put("email", email).put("password", password);
        JSONObject res = request("POST", register ? "/auth/register" : "/auth/login", body, false, status);
        sessionToken = res.getString("token");
        return res.getJSONObject("user").optString("email", email);
    }

    String claimPairing(String code, Status status) throws Exception {
        JSONObject body = new JSONObject().put("code", code.trim().toUpperCase())
                .put("controllerName", "Android phone");
        JSONObject res = request("POST", "/pairing/claim", body, true, status);
        deviceId = res.getString("deviceId");
        tvPublicKeyJwk = res.optJSONObject("publicKeyJwk");
        return res.optString("deviceName", "TV");
    }

    // ---------- add playlist ----------
    static final class ParsedPlaylist {
        final JSONArray channels = new JSONArray();
        String providerBase = "", username = "", password = "";
    }

    static ParsedPlaylist parsePlaylist(String m3uUrl, String text) throws Exception {
        ParsedPlaylist out = new ParsedPlaylist();
        extract(m3uUrl, out);
        String name = null, group = "Other", tvgId = "", logo = "";
        for (String raw : text.split("\\r?\\n")) {
            String line = raw.trim();
            if (line.startsWith("#EXTINF")) {
                int comma = line.lastIndexOf(',');
                name = comma >= 0 ? line.substring(comma + 1).trim() : "Channel";
                group = attr(line, "group-title", "Other");
                tvgId = attr(line, "tvg-id", "");
                logo = attr(line, "tvg-logo", "");
            } else if (!line.isEmpty() && !line.startsWith("#") && name != null) {
                extract(line, out);
                String tpl = CredentialTemplates.templatize(line);
                URL u = new URL(tpl);
                String path = u.getPath() + (u.getQuery() == null ? "" : "?" + u.getQuery());
                path = path.replace("%7Busername%7D", "{username}")
                           .replace("%7Bpassword%7D", "{password}");
                out.channels.put(new JSONObject()
                        .put("name", name).put("group", group).put("tvgId", tvgId)
                        .put("streamUrlTemplate", path)
                        .put("logoPathTemplate", logoPath(logo)));
                name = null; logo = "";
                if (out.channels.length() >= 60000) break;
            }
        }
        return out;
    }

    private static void extract(String raw, ParsedPlaylist out) {
        if (raw == null || raw.isEmpty()) return;
        try {
            URL u = new URL(raw);
            if (out.providerBase.isEmpty()) {
                out.providerBase = u.getProtocol() + "://" + u.getHost()
                        + (u.getPort() > 0 ? ":" + u.getPort() : "");
            }
            String q = u.getQuery() == null ? "" : u.getQuery();
            out.username = firstNonEmpty(out.username, queryParam(q, "username"), queryParam(q, "user"));
            out.password = firstNonEmpty(out.password, queryParam(q, "password"), queryParam(q, "pass"));
            Matcher m = Pattern.compile("/(?:live|movie|series)/([^/]+)/([^/]+)/")
                    .matcher(u.getPath());
            if (m.find() && !"{username}".equals(m.group(1))) {
                out.username = firstNonEmpty(out.username, m.group(1));
                out.password = firstNonEmpty(out.password, m.group(2));
            }
        } catch (Exception ignored) { /* not a URL line */ }
    }

    private static String firstNonEmpty(String... values) {
        for (String v : values) if (v != null && !v.isEmpty()) return v;
        return "";
    }

    private static String queryParam(String query, String key) {
        for (String pair : query.split("&")) {
            String[] kv = pair.split("=", 2);
            if (kv.length == 2 && kv[0].equalsIgnoreCase(key)) {
                try { return java.net.URLDecoder.decode(kv[1], "UTF-8"); }
                catch (Exception e) { return kv[1]; }
            }
        }
        return "";
    }

    private static String attr(String line, String key, String fallback) {
        Matcher m = Pattern.compile(key + "=\"([^\"]*)\"").matcher(line);
        return m.find() ? m.group(1) : fallback;
    }

    /** Encrypt {providerBase, username, password} to the TV RSA public key. */
    static JSONObject encryptForTv(JSONObject publicJwk, JSONObject payload) throws Exception {
        if (publicJwk == null) {
            throw new IllegalStateException("TV has no encryption key. Update the TV app and pair again.");
        }
        if (!"RSA".equals(publicJwk.optString("kty"))) {
            throw new IllegalStateException(
                    "This TV uses an EC key; add the playlist from the web app instead.");
        }
        BigInteger modulus = new BigInteger(1, Base64.decode(
                publicJwk.getString("n"), Base64.URL_SAFE));
        BigInteger exponent = new BigInteger(1, Base64.decode(
                publicJwk.getString("e"), Base64.URL_SAFE));
        RSAPublicKey pub = (RSAPublicKey) KeyFactory.getInstance("RSA")
                .generatePublic(new RSAPublicKeySpec(modulus, exponent));

        KeyGenerator kg = KeyGenerator.getInstance("AES");
        kg.init(256);
        SecretKey aes = kg.generateKey();
        byte[] iv = new byte[12];
        new SecureRandom().nextBytes(iv);
        Cipher gcm = Cipher.getInstance("AES/GCM/NoPadding");
        gcm.init(Cipher.ENCRYPT_MODE, aes, new GCMParameterSpec(128, iv));
        byte[] ciphertext = gcm.doFinal(payload.toString().getBytes(StandardCharsets.UTF_8));

        Cipher rsa = Cipher.getInstance("RSA/ECB/OAEPWithSHA-256AndMGF1Padding");
        rsa.init(Cipher.ENCRYPT_MODE, pub, new OAEPParameterSpec(
                "SHA-256", "MGF1", MGF1ParameterSpec.SHA256, PSource.PSpecified.DEFAULT));
        byte[] wrappedKey = rsa.doFinal(aes.getEncoded());

        return new JSONObject()
                .put("algorithm", "RSA-OAEP-256+A256GCM")
                .put("wrappedKey", b64url(wrappedKey))
                .put("iv", b64url(iv))
                .put("ciphertext", b64url(ciphertext));
    }

    private static String b64url(byte[] bytes) {
        return Base64.encodeToString(bytes, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    static String providerHash(String providerBase) throws Exception {
        String host = new URL(providerBase).getHost().toLowerCase();
        if (new URL(providerBase).getPort() > 0) host += ":" + new URL(providerBase).getPort();
        byte[] digest = MessageDigest.getInstance("SHA-256")
                .digest((":" + host).getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte b : digest) sb.append(String.format("%02x", b));
        return sb.toString();
    }


    /** Logo host is dropped; only the path template leaves the phone. */
    private static String logoPath(String logo) {
        if (logo == null || logo.isEmpty()) return "";
        try {
            URL u = new URL(CredentialTemplates.templatize(logo));
            String path = u.getPath() + (u.getQuery() == null ? "" : "?" + u.getQuery());
            return path.startsWith("/") ? path : "";
        } catch (Exception e) { return ""; }
    }

    /**
     * Native playlist download — the CORS-proof path. Browsers (phone PWA
     * and TV web apps) are blocked by providers without CORS headers;
     * Android HttpURLConnection is not subject to CORS. Follows redirects
     * manually (incl. http<->https), handles gzip, caps size at 64 MB.
     */
    static String downloadPlaylist(String m3uUrl, Status status) throws Exception {
        String current = m3uUrl.trim();
        for (int hop = 0; hop < 6; hop++) {
            HttpURLConnection conn = (HttpURLConnection) new URL(current).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(120000);
            conn.setRequestProperty("User-Agent", "Kanalisto/0.2 (Android)");
            conn.setRequestProperty("Accept", "*/*");
            conn.setRequestProperty("Accept-Encoding", "gzip");
            int code = conn.getResponseCode();
            if (code >= 300 && code < 400) {
                String loc = conn.getHeaderField("Location");
                conn.disconnect();
                if (loc == null || loc.isEmpty())
                    throw new IllegalStateException("Provider redirect had no address (HTTP " + code + ").");
                current = new URL(new URL(current), loc).toString();
                continue;
            }
            if (code >= 400) {
                conn.disconnect();
                throw new IllegalStateException("Provider refused the playlist download (HTTP " + code
                        + "). Check the URL has not expired.");
            }
            InputStream in = conn.getInputStream();
            if ("gzip".equalsIgnoreCase(conn.getContentEncoding())) in = new GZIPInputStream(in);
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            byte[] chunk = new byte[65536];
            int n; long total = 0;
            while ((n = in.read(chunk)) > 0) {
                total += n;
                if (total > 64L * 1024 * 1024)
                    throw new IllegalStateException("Playlist is larger than 64 MB — too big to sync.");
                buf.write(chunk, 0, n);
                if (status != null && total % (4L * 1024 * 1024) < chunk.length)
                    status.onStatus("Downloading playlist on this phone… " + (total / 1048576) + " MB");
            }
            in.close(); conn.disconnect();
            return new String(buf.toByteArray(), StandardCharsets.UTF_8);
        }
        throw new IllegalStateException("Provider redirected too many times.");
    }

    int addPlaylistFromUrl(String m3uUrl, Status status) throws Exception {
        if (!paired()) throw new IllegalStateException("Pair your TV first.");
        if (status != null) status.onStatus("Downloading playlist on this phone (native, no browser CORS)…");
        String text = downloadPlaylist(m3uUrl, status);
        ParsedPlaylist parsed = parsePlaylist(m3uUrl, text);
        if (parsed.channels.length() == 0) {
            throw new IllegalStateException("No channels found — is that an M3U playlist?");
        }
        if (tvPublicKeyJwk == null) {
            JSONObject device = request("GET", "/devices/" + deviceId, null, true, status);
            tvPublicKeyJwk = device.optJSONObject("publicKeyJwk");
        }
        if (status != null) status.onStatus("Encrypting login to your TV…");
        JSONObject payload = new JSONObject()
                .put("providerBase", parsed.providerBase)
                .put("username", parsed.username)
                .put("password", parsed.password);
        JSONObject body = new JSONObject()
                .put("name", "My playlist")
                .put("providerHash", providerHash(parsed.providerBase))
                .put("channels", parsed.channels)
                .put("encryptedCredentials", encryptForTv(tvPublicKeyJwk, payload));
        if (status != null) status.onStatus("Sending " + parsed.channels.length() + " channels…");
        JSONObject res = request("POST", "/devices/" + deviceId + "/playlist", body, true, status);
        return res.getJSONObject("catalogue").optInt("channelCount", parsed.channels.length());
    }
}
