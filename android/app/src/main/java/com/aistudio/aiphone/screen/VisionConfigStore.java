package com.aistudio.aiphone.screen;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.os.Build;
import androidx.core.content.pm.PackageInfoCompat;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Iterator;
import java.util.Locale;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * MODE_PRIVATE native Android store for unified `recognition.image` configuration,
 * per-AI screen_view permissions, cooldown timestamps, and privacy-safe screen access audit logs.
 *
 * Security & Privacy:
 * - Encrypts API keys & customHeaders at rest using AndroidKeyStore AES/GCM/NoPadding (API 23+).
 * - Never logs API keys, customHeaders, image bytes, Base64 data, or sensitive input text.
 * - Immediately removes stored vision credentials when user clears/deletes API settings.
 */
public final class VisionConfigStore {
    private static final String TAG = "VisionConfigStore";
    private static final String PREFS_NAME = "aiphone_vision_config_v1";
    private static final String KEYSTORE_ALIAS = "aiphone_vision_aes_key_v1";
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String AES_MODE = "AES/GCM/NoPadding";
    private static final int GCM_TAG_BITS = 128;

    private static final String KEY_PROVIDER = "vision_provider";
    private static final String KEY_PROTOCOL = "vision_protocol";
    private static final String KEY_BASE_URL = "vision_base_url";
    private static final String KEY_MODEL = "vision_model";
    private static final String KEY_TIMEOUT_MS = "vision_timeout_ms";
    private static final String KEY_ENC_API_KEY = "vision_api_key_enc";
    private static final String KEY_ENC_HEADERS = "vision_headers_enc";
    private static final String KEY_CONFIGURED = "vision_configured";

    private static final String KEY_GLOBAL_AUTONOMOUS = "global_autonomous_enabled";
    private static final String KEY_COOLDOWN_SECONDS = "cooldown_seconds";
    private static final String KEY_AI_PERMISSIONS = "ai_screen_view_permissions_json";
    private static final String KEY_PER_AI_LAST_CAPTURE = "per_ai_last_capture_json";
    private static final String KEY_LAST_CAPTURE_META = "last_capture_meta_json";
    private static final String KEY_PENDING_SCREEN_LOGS = "pending_screen_view_logs_json";
    private static final String KEY_AI_AVATARS = "ai_avatars_json";
    private static final String KEY_BUILD_VERSION = "synced_build_version";
    private static final String KEY_COMMIT_SHA = "synced_commit_sha";

    private static final Object LOCK = new Object();

    public static final class VisionApiConfig {
        public final String provider;
        public final String apiProtocol;
        public final String baseUrl;
        public final String apiKey;
        public final String model;
        public final JSONObject customHeaders;
        public final int timeoutMs;

        public VisionApiConfig(
            String provider,
            String apiProtocol,
            String baseUrl,
            String apiKey,
            String model,
            JSONObject customHeaders,
            int timeoutMs
        ) {
            this.provider = provider != null ? provider : "gemini";
            this.apiProtocol = apiProtocol != null ? apiProtocol : "";
            this.baseUrl = baseUrl != null ? baseUrl : "";
            this.apiKey = apiKey != null ? apiKey : "";
            this.model = model != null ? model : "gemini-2.5-flash";
            this.customHeaders = customHeaders != null ? customHeaders : new JSONObject();
            this.timeoutMs = timeoutMs > 0 ? timeoutMs : 60_000;
        }

        public boolean isUsable() {
            return !apiKey.trim().isEmpty() && !model.trim().isEmpty();
        }
    }

    private VisionConfigStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void saveVisionApiConfig(
        Context context,
        String provider,
        String apiProtocol,
        String baseUrl,
        String apiKey,
        String model,
        JSONObject customHeaders,
        int timeoutMs
    ) {
        if (context == null) return;
        synchronized (LOCK) {
            String safeKey = apiKey != null ? apiKey.trim() : "";
            if (safeKey.isEmpty()) {
                clearVisionApiConfig(context);
                return;
            }
            String safeProvider = provider != null && !provider.trim().isEmpty()
                ? provider.trim().toLowerCase(Locale.US)
                : "gemini";
            String safeProtocol = apiProtocol != null ? apiProtocol.trim().toLowerCase(Locale.US) : "";
            String safeBaseUrl = baseUrl != null ? baseUrl.trim() : "";
            String safeModel = model != null && !model.trim().isEmpty() ? model.trim() : "gemini-2.5-flash";
            int safeTimeout = Math.max(15_000, Math.min(180_000, timeoutMs > 0 ? timeoutMs : 60_000));

            String encKey = encryptSecret(safeKey);
            String headersStr = customHeaders != null ? customHeaders.toString() : "{}";
            String encHeaders = encryptSecret(headersStr);

            prefs(context).edit()
                .putString(KEY_PROVIDER, safeProvider)
                .putString(KEY_PROTOCOL, safeProtocol)
                .putString(KEY_BASE_URL, safeBaseUrl)
                .putString(KEY_MODEL, safeModel)
                .putInt(KEY_TIMEOUT_MS, safeTimeout)
                .putString(KEY_ENC_API_KEY, encKey)
                .putString(KEY_ENC_HEADERS, encHeaders)
                .putBoolean(KEY_CONFIGURED, !encKey.isEmpty())
                .commit();
        }
    }

    public static void clearVisionApiConfig(Context context) {
        if (context == null) return;
        synchronized (LOCK) {
            prefs(context).edit()
                .remove(KEY_PROVIDER)
                .remove(KEY_PROTOCOL)
                .remove(KEY_BASE_URL)
                .remove(KEY_MODEL)
                .remove(KEY_TIMEOUT_MS)
                .remove(KEY_ENC_API_KEY)
                .remove(KEY_ENC_HEADERS)
                .putBoolean(KEY_CONFIGURED, false)
                .commit();
        }
    }

    public static boolean isVisionApiConfigured(Context context) {
        if (context == null) return false;
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context);
            if (!sp.getBoolean(KEY_CONFIGURED, false)) return false;
            String raw = sp.getString(KEY_ENC_API_KEY, "");
            return raw != null && !raw.trim().isEmpty();
        }
    }

    public static VisionApiConfig loadVisionApiConfig(Context context) {
        if (context == null) return null;
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context);
            if (!sp.getBoolean(KEY_CONFIGURED, false)) return null;
            String encKey = sp.getString(KEY_ENC_API_KEY, "");
            String apiKey = decryptSecret(encKey);
            if (apiKey == null || apiKey.trim().isEmpty()) {
                return null;
            }
            String encHeaders = sp.getString(KEY_ENC_HEADERS, "");
            JSONObject headers = new JSONObject();
            String decHeaders = decryptSecret(encHeaders);
            if (decHeaders != null && !decHeaders.trim().isEmpty()) {
                try {
                    headers = new JSONObject(decHeaders);
                } catch (Exception ignored) {
                }
            }
            return new VisionApiConfig(
                sp.getString(KEY_PROVIDER, "gemini"),
                sp.getString(KEY_PROTOCOL, ""),
                sp.getString(KEY_BASE_URL, ""),
                apiKey,
                sp.getString(KEY_MODEL, "gemini-2.5-flash"),
                headers,
                sp.getInt(KEY_TIMEOUT_MS, 60_000)
            );
        }
    }

    public static void savePolicyAndPermissions(
        Context context,
        boolean globalAutonomousEnabled,
        int cooldownSeconds,
        JSONObject aiScreenViewPermissions,
        JSONObject aiAvatars
    ) {
        savePolicyAndPermissions(context, globalAutonomousEnabled, cooldownSeconds, aiScreenViewPermissions, aiAvatars, "", "");
    }

    public static void savePolicyAndPermissions(
        Context context,
        boolean globalAutonomousEnabled,
        int cooldownSeconds,
        JSONObject aiScreenViewPermissions,
        JSONObject aiAvatars,
        String buildVersion,
        String commitSha
    ) {
        if (context == null) return;
        synchronized (LOCK) {
            SharedPreferences.Editor ed = prefs(context).edit();
            ed.putBoolean(KEY_GLOBAL_AUTONOMOUS, globalAutonomousEnabled);
            ed.putInt(KEY_COOLDOWN_SECONDS, Math.max(5, Math.min(3600, cooldownSeconds > 0 ? cooldownSeconds : 30)));
            if (aiScreenViewPermissions != null) {
                ed.putString(KEY_AI_PERMISSIONS, aiScreenViewPermissions.toString());
            }
            if (aiAvatars != null) {
                ed.putString(KEY_AI_AVATARS, aiAvatars.toString());
            }
            if (buildVersion != null && !buildVersion.trim().isEmpty()) {
                ed.putString(KEY_BUILD_VERSION, buildVersion.trim());
            }
            if (commitSha != null && !commitSha.trim().isEmpty()) {
                ed.putString(KEY_COMMIT_SHA, commitSha.trim());
            }
            ed.commit();
        }
    }

    public static String resolveBuildVersion(Context context) {
        if (context == null) return "unknown";
        String nativeVer = "";
        try {
            PackageInfo pi = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            if (pi != null) {
                long code = PackageInfoCompat.getLongVersionCode(pi);
                String name = pi.versionName != null ? pi.versionName : "1.0.0";
                nativeVer = name + " (" + code + ")";
            }
        } catch (Throwable ignored) {
        }
        if (!nativeVer.isEmpty()) return nativeVer;
        synchronized (LOCK) {
            String synced = prefs(context).getString(KEY_BUILD_VERSION, "");
            return synced != null && !synced.isEmpty() ? synced : "unknown";
        }
    }

    public static long resolveVersionCode(Context context) {
        if (context == null) return 0L;
        try {
            PackageInfo pi = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
            if (pi != null) {
                return PackageInfoCompat.getLongVersionCode(pi);
            }
        } catch (Throwable ignored) {
        }
        return 0L;
    }

    public static String getCommitSha(Context context) {
        if (context == null) return "unknown";
        synchronized (LOCK) {
            String sha = prefs(context).getString(KEY_COMMIT_SHA, "");
            return sha != null && !sha.trim().isEmpty() ? sha.trim() : "unknown";
        }
    }

    public static boolean isGlobalAutonomousEnabled(Context context) {
        if (context == null) return true;
        synchronized (LOCK) {
            return prefs(context).getBoolean(KEY_GLOBAL_AUTONOMOUS, true);
        }
    }

    public static int getCooldownSeconds(Context context) {
        if (context == null) return 30;
        synchronized (LOCK) {
            return Math.max(5, prefs(context).getInt(KEY_COOLDOWN_SECONDS, 30));
        }
    }

    public static String getAiScreenViewPermission(Context context, String aiId) {
        if (context == null || aiId == null || aiId.isEmpty()) return "ASK";
        synchronized (LOCK) {
            try {
                String raw = prefs(context).getString(KEY_AI_PERMISSIONS, "{}");
                JSONObject obj = new JSONObject(raw != null ? raw : "{}");
                return obj.optString(aiId, "ASK").toUpperCase(Locale.US);
            } catch (Exception e) {
                return "ASK";
            }
        }
    }

    public static String getAiAvatar(Context context, String aiId) {
        if (context == null || aiId == null || aiId.isEmpty()) return "";
        synchronized (LOCK) {
            try {
                String raw = prefs(context).getString(KEY_AI_AVATARS, "{}");
                JSONObject obj = new JSONObject(raw != null ? raw : "{}");
                return obj.optString(aiId, "");
            } catch (Exception e) {
                return "";
            }
        }
    }

    public static long getCooldownRemainingSeconds(Context context, String aiId, long nowMs) {
        if (context == null || aiId == null || aiId.isEmpty()) return 0L;
        synchronized (LOCK) {
            try {
                int cooldownSec = getCooldownSeconds(context);
                String raw = prefs(context).getString(KEY_PER_AI_LAST_CAPTURE, "{}");
                JSONObject map = new JSONObject(raw != null ? raw : "{}");
                long lastAt = map.optLong(aiId, 0L);
                if (lastAt <= 0L) return 0L;
                long elapsedMs = Math.max(0L, nowMs - lastAt);
                long requiredMs = cooldownSec * 1000L;
                if (elapsedMs >= requiredMs) return 0L;
                return (long) Math.ceil((requiredMs - elapsedMs) / 1000.0);
            } catch (Exception e) {
                return 0L;
            }
        }
    }

    public static void recordCaptureTimestampAndMeta(
        Context context,
        String aiId,
        String aiName,
        boolean success,
        String errorCode,
        String errorMessage,
        String scene,
        boolean noticeShown,
        String noticeChannel,
        long latencyMs
    ) {
        if (context == null) return;
        long now = System.currentTimeMillis();
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                JSONObject map = new JSONObject(sp.getString(KEY_PER_AI_LAST_CAPTURE, "{}"));
                if (success && aiId != null && !aiId.isEmpty()) {
                    map.put(aiId, now);
                }

                JSONObject meta = new JSONObject();
                meta.put("aiId", aiId != null ? aiId : "");
                meta.put("aiName", aiName != null ? aiName : "");
                meta.put("capturedAt", now);
                meta.put("success", success);
                if (errorCode != null && !errorCode.isEmpty()) meta.put("errorCode", errorCode);
                if (errorMessage != null && !errorMessage.isEmpty()) meta.put("errorMessage", errorMessage);
                if (scene != null && !scene.isEmpty()) meta.put("scene", scene);
                meta.put("noticeShown", noticeShown);
                meta.put("noticeChannel", noticeChannel != null ? noticeChannel : "NONE");
                meta.put("latencyMs", Math.max(0L, latencyMs));

                sp.edit()
                    .putString(KEY_PER_AI_LAST_CAPTURE, map.toString())
                    .putString(KEY_LAST_CAPTURE_META, meta.toString())
                    .commit();
            } catch (Exception ignored) {
            }
        }
    }

    public static JSONObject getLastCaptureMeta(Context context) {
        if (context == null) return new JSONObject();
        synchronized (LOCK) {
            try {
                String raw = prefs(context).getString(KEY_LAST_CAPTURE_META, "{}");
                return new JSONObject(raw != null ? raw : "{}");
            } catch (Exception e) {
                return new JSONObject();
            }
        }
    }

    public static void appendPendingScreenViewLog(Context context, JSONObject entry) {
        if (context == null || entry == null) return;
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                JSONArray queue = new JSONArray(sp.getString(KEY_PENDING_SCREEN_LOGS, "[]"));
                queue.put(entry);
                JSONArray trimmed = queue;
                if (queue.length() > 100) {
                    trimmed = new JSONArray();
                    for (int i = queue.length() - 100; i < queue.length(); i++) {
                        trimmed.put(queue.optJSONObject(i));
                    }
                }
                sp.edit().putString(KEY_PENDING_SCREEN_LOGS, trimmed.toString()).commit();
            } catch (Exception ignored) {
            }
        }
    }

    public static JSONArray drainPendingScreenViewLogs(Context context) {
        if (context == null) return new JSONArray();
        synchronized (LOCK) {
            try {
                SharedPreferences sp = prefs(context);
                JSONArray arr = new JSONArray(sp.getString(KEY_PENDING_SCREEN_LOGS, "[]"));
                sp.edit().putString(KEY_PENDING_SCREEN_LOGS, "[]").commit();
                return arr;
            } catch (Exception e) {
                return new JSONArray();
            }
        }
    }

    private static SecretKey getOrCreateSecretKey() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return null;
        try {
            KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
            ks.load(null);
            if (ks.containsAlias(KEYSTORE_ALIAS)) {
                KeyStore.Entry entry = ks.getEntry(KEYSTORE_ALIAS, null);
                if (entry instanceof KeyStore.SecretKeyEntry) {
                    return ((KeyStore.SecretKeyEntry) entry).getSecretKey();
                }
            }
            KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
            KeyGenParameterSpec spec = new KeyGenParameterSpec.Builder(
                KEYSTORE_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build();
            kg.init(spec);
            return kg.generateKey();
        } catch (Throwable t) {
            Log.w(TAG, "Keystore unavailable: " + t.getClass().getSimpleName());
            return null;
        }
    }

    private static String encryptSecret(String plain) {
        if (plain == null || plain.isEmpty()) return "";
        try {
            SecretKey key = getOrCreateSecretKey();
            if (key == null) {
                // Fallback strictly within MODE_PRIVATE SharedPreferences only if Keystore fails
                return "RAW:" + Base64.encodeToString(plain.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
            }
            Cipher cipher = Cipher.getInstance(AES_MODE);
            cipher.init(Cipher.ENCRYPT_MODE, key);
            byte[] iv = cipher.getIV();
            byte[] encrypted = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
            return "GCM:"
                + Base64.encodeToString(iv, Base64.NO_WRAP)
                + ":"
                + Base64.encodeToString(encrypted, Base64.NO_WRAP);
        } catch (Throwable t) {
            Log.w(TAG, "encryptSecret error: " + t.getClass().getSimpleName());
            return "";
        }
    }

    private static String decryptSecret(String stored) {
        if (stored == null || stored.trim().isEmpty()) return "";
        try {
            if (stored.startsWith("RAW:")) {
                byte[] bytes = Base64.decode(stored.substring(4), Base64.NO_WRAP);
                return new String(bytes, StandardCharsets.UTF_8);
            }
            if (stored.startsWith("GCM:")) {
                String[] parts = stored.split(":", 3);
                if (parts.length != 3) return "";
                byte[] iv = Base64.decode(parts[1], Base64.NO_WRAP);
                byte[] cipherBytes = Base64.decode(parts[2], Base64.NO_WRAP);
                SecretKey key = getOrCreateSecretKey();
                if (key == null) return "";
                Cipher cipher = Cipher.getInstance(AES_MODE);
                cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(GCM_TAG_BITS, iv));
                byte[] plain = cipher.doFinal(cipherBytes);
                return new String(plain, StandardCharsets.UTF_8);
            }
            return "";
        } catch (Throwable t) {
            Log.w(TAG, "decryptSecret error: " + t.getClass().getSimpleName());
            return "";
        }
    }

    public static JSONObject sanitizeHeadersObject(JSONObject raw) {
        JSONObject clean = new JSONObject();
        if (raw == null) return clean;
        try {
            Iterator<String> it = raw.keys();
            while (it.hasNext()) {
                String k = it.next();
                if (k == null || k.trim().isEmpty()) continue;
                String v = raw.optString(k, "").trim();
                if (!v.isEmpty()) {
                    clean.put(k.trim(), v);
                }
            }
        } catch (Exception ignored) {
        }
        return clean;
    }
}
