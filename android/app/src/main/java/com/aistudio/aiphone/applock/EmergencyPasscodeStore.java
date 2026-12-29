package com.aistudio.aiphone.applock;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/**
 * EmergencyPasscodeStore
 *
 * Dedicated local-only hashed storage for the emergency unlock passcode.
 * - Strictly isolated from AppLockStore config JSON so syncs never overwrite or expose it.
 * - Stores ONLY random salt, iteration tag, length, enabled flag, and derived hash.
 * - NEVER stores plaintext digits, NEVER logs digits/hashes/salts, NEVER sends to AI.
 */
public final class EmergencyPasscodeStore {
    private static final String PREFS_NAME = "aiphone_emergency_passcode_v1";
    private static final String KEY_ENABLED = "enabled";
    private static final String KEY_LENGTH = "pin_length";
    private static final String KEY_SALT = "salt_b64";
    private static final String KEY_HASH = "hash_b64";
    private static final String KEY_ALGO = "algo";
    private static final String KEY_UPDATED_AT = "updated_at";

    private static final String ALGO_PBKDF2_SHA256 = "pbkdf2-sha256-20k";
    private static final String ALGO_PBKDF2_SHA1 = "pbkdf2-sha1-20k";
    private static final String ALGO_SHA256_ITER = "sha256-iter-10k";
    private static final int PBKDF2_ITERATIONS = 20_000;
    private static final int SHA256_ITERATIONS = 10_000;
    private static final int SALT_BYTES = 16;
    private static final int HASH_BITS = 256;

    private static final Object LOCK = new Object();

    private EmergencyPasscodeStore() {}

    public static final class Status {
        public final boolean enabled;
        public final int length;
        public final long updatedAt;
        public final boolean deviceCredentialAvailable;

        public Status(boolean enabled, int length, long updatedAt, boolean deviceCredentialAvailable) {
            this.enabled = enabled;
            this.length = length;
            this.updatedAt = updatedAt;
            this.deviceCredentialAvailable = deviceCredentialAvailable;
        }
    }

    public static final class ActionResult {
        public final boolean success;
        public final boolean matched;
        public final String message;

        public ActionResult(boolean success, boolean matched, String message) {
            this.success = success;
            this.matched = matched;
            this.message = message;
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static boolean isValidPinFormat(String pin) {
        if (pin == null) return false;
        int len = pin.length();
        if (len < 4 || len > 6) return false;
        for (int i = 0; i < len; i++) {
            char c = pin.charAt(i);
            if (c < '0' || c > '9') return false;
        }
        return true;
    }

    public static boolean isDeviceCredentialAvailable(Context context) {
        if (context == null) return false;
        try {
            KeyguardManager km = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
            if (km == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                return km.isDeviceSecure();
            }
            return km.isKeyguardSecure();
        } catch (Throwable ignored) {
            return false;
        }
    }

    public static Status getStatus(Context context) {
        boolean secure = isDeviceCredentialAvailable(context);
        if (context == null) {
            return new Status(false, 4, 0L, secure);
        }
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context);
            boolean enabled = sp.getBoolean(KEY_ENABLED, false);
            int length = sp.getInt(KEY_LENGTH, 4);
            long updatedAt = sp.getLong(KEY_UPDATED_AT, 0L);
            String hash = sp.getString(KEY_HASH, "");
            String salt = sp.getString(KEY_SALT, "");
            if (enabled && (hash.isEmpty() || salt.isEmpty() || length < 4 || length > 6)) {
                enabled = false;
            }
            return new Status(enabled, Math.max(4, Math.min(6, length)), updatedAt, secure);
        }
    }

    public static boolean isEnabled(Context context) {
        return getStatus(context).enabled;
    }

    public static int getPinLength(Context context) {
        return getStatus(context).length;
    }

    private static byte[] deriveWithAlgo(char[] chars, byte[] salt, String algo) throws Exception {
        if (ALGO_PBKDF2_SHA256.equals(algo)) {
            SecretKeyFactory skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
            PBEKeySpec spec = new PBEKeySpec(chars, salt, PBKDF2_ITERATIONS, HASH_BITS);
            try {
                return skf.generateSecret(spec).getEncoded();
            } finally {
                spec.clearPassword();
            }
        }
        if (ALGO_PBKDF2_SHA1.equals(algo)) {
            SecretKeyFactory skf = SecretKeyFactory.getInstance("PBKDF2WithHmacSHA1");
            PBEKeySpec spec = new PBEKeySpec(chars, salt, PBKDF2_ITERATIONS, HASH_BITS);
            try {
                return skf.generateSecret(spec).getEncoded();
            } finally {
                spec.clearPassword();
            }
        }
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        byte[] input = new String(chars).getBytes(StandardCharsets.UTF_8);
        try {
            md.update(salt);
            md.update(input);
            byte[] digest = md.digest();
            for (int i = 1; i < SHA256_ITERATIONS; i++) {
                md.reset();
                md.update(salt);
                md.update(digest);
                digest = md.digest();
            }
            return digest;
        } finally {
            Arrays.fill(input, (byte) 0);
        }
    }

    private static String chooseBestAlgo() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            try {
                SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256");
                return ALGO_PBKDF2_SHA256;
            } catch (Throwable ignored) {
            }
        }
        try {
            SecretKeyFactory.getInstance("PBKDF2WithHmacSHA1");
            return ALGO_PBKDF2_SHA1;
        } catch (Throwable ignored) {
        }
        return ALGO_SHA256_ITER;
    }

    private static boolean verifyLocked(SharedPreferences sp, String candidatePin) {
        if (!sp.getBoolean(KEY_ENABLED, false)) return false;
        if (!isValidPinFormat(candidatePin)) return false;
        String saltB64 = sp.getString(KEY_SALT, "");
        String hashB64 = sp.getString(KEY_HASH, "");
        String algo = sp.getString(KEY_ALGO, ALGO_PBKDF2_SHA256);
        int savedLen = sp.getInt(KEY_LENGTH, 0);
        if (saltB64.isEmpty() || hashB64.isEmpty() || savedLen != candidatePin.length()) {
            return false;
        }
        char[] chars = candidatePin.toCharArray();
        try {
            byte[] salt = Base64.decode(saltB64, Base64.NO_WRAP);
            byte[] expected = Base64.decode(hashB64, Base64.NO_WRAP);
            byte[] actual = deriveWithAlgo(chars, salt, algo);
            return MessageDigest.isEqual(expected, actual);
        } catch (Throwable ignored) {
            return false;
        } finally {
            Arrays.fill(chars, '\0');
        }
    }

    private static void saveNewPinLocked(SharedPreferences sp, String pin) throws Exception {
        byte[] salt = new byte[SALT_BYTES];
        new SecureRandom().nextBytes(salt);
        String algo = chooseBestAlgo();
        char[] chars = pin.toCharArray();
        byte[] hash;
        try {
            hash = deriveWithAlgo(chars, salt, algo);
        } finally {
            Arrays.fill(chars, '\0');
        }
        sp.edit()
            .putBoolean(KEY_ENABLED, true)
            .putInt(KEY_LENGTH, pin.length())
            .putString(KEY_SALT, Base64.encodeToString(salt, Base64.NO_WRAP))
            .putString(KEY_HASH, Base64.encodeToString(hash, Base64.NO_WRAP))
            .putString(KEY_ALGO, algo)
            .putLong(KEY_UPDATED_AT, System.currentTimeMillis())
            .commit();
        Arrays.fill(hash, (byte) 0);
    }

    public static ActionResult setPasscode(Context context, String newPin) {
        if (context == null) return new ActionResult(false, false, "系统上下文不可用");
        if (!isValidPinFormat(newPin)) {
            return new ActionResult(false, false, "请输入4～6位数字密码");
        }
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context);
            if (sp.getBoolean(KEY_ENABLED, false)) {
                return new ActionResult(false, false, "已开启密码保护，请先验证原密码");
            }
            try {
                saveNewPinLocked(sp, newPin);
                return new ActionResult(true, true, "已开启紧急解锁密码保护");
            } catch (Throwable ignored) {
                return new ActionResult(false, false, "保存密码失败，请重试");
            }
        }
    }

    public static ActionResult verifyPasscode(Context context, String candidatePin) {
        if (context == null) return new ActionResult(false, false, "系统上下文不可用");
        if (!isValidPinFormat(candidatePin)) {
            return new ActionResult(true, false, "密码错误，请重新输入");
        }
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context);
            if (!sp.getBoolean(KEY_ENABLED, false)) {
                return new ActionResult(true, true, "未开启密码保护");
            }
            boolean ok = verifyLocked(sp, candidatePin);
            return new ActionResult(true, ok, ok ? "验证成功" : "密码错误，请重新输入");
        }
    }

    public static ActionResult changePasscode(Context context, String oldPin, String newPin) {
        if (context == null) return new ActionResult(false, false, "系统上下文不可用");
        if (!isValidPinFormat(newPin)) {
            return new ActionResult(false, false, "新密码须为4～6位数字");
        }
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context);
            if (!verifyLocked(sp, oldPin)) {
                return new ActionResult(false, false, "原密码错误，无法修改");
            }
            try {
                saveNewPinLocked(sp, newPin);
                return new ActionResult(true, true, "紧急解锁密码已更新");
            } catch (Throwable ignored) {
                return new ActionResult(false, false, "更新密码失败，请重试");
            }
        }
    }

    public static ActionResult disablePasscode(Context context, String oldPin) {
        if (context == null) return new ActionResult(false, false, "系统上下文不可用");
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context);
            if (!sp.getBoolean(KEY_ENABLED, false)) {
                return new ActionResult(true, true, "密码保护已关闭");
            }
            if (!verifyLocked(sp, oldPin)) {
                return new ActionResult(false, false, "原密码错误，无法关闭");
            }
            sp.edit()
                .putBoolean(KEY_ENABLED, false)
                .remove(KEY_LENGTH)
                .remove(KEY_SALT)
                .remove(KEY_HASH)
                .remove(KEY_ALGO)
                .putLong(KEY_UPDATED_AT, System.currentTimeMillis())
                .commit();
            return new ActionResult(true, true, "已关闭紧急解锁密码保护");
        }
    }

    /**
     * Called ONLY after successful system device-credential verification
     * (KeyguardManager.createConfirmDeviceCredentialIntent RESULT_OK).
     */
    public static void clearAfterDeviceVerification(Context context) {
        if (context == null) return;
        synchronized (LOCK) {
            prefs(context).edit()
                .putBoolean(KEY_ENABLED, false)
                .remove(KEY_LENGTH)
                .remove(KEY_SALT)
                .remove(KEY_HASH)
                .remove(KEY_ALGO)
                .putLong(KEY_UPDATED_AT, System.currentTimeMillis())
                .commit();
        }
    }
}
