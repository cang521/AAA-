package com.aistudio.aiphone.applock;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * AppLockStore
 * Thread-safe persistent store for AI timed app limit configs and active timed locks.
 * Survives process kills and device reboots via SharedPreferences (`aiphone_app_locks_v1`).
 */
public final class AppLockStore {
    private static final String TAG = "AppLockStore";
    private static final String PREFS_NAME = "aiphone_app_locks_v1";
    private static final String KEY_CONFIG_JSON = "config_json";
    private static final String KEY_ACTIVE_LOCKS_JSON = "active_locks_json";
    private static final Object LOCK = new Object();

    private AppLockStore() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void saveConfigJson(Context context, String configJson) {
        if (context == null) return;
        synchronized (LOCK) {
            prefs(context).edit().putString(KEY_CONFIG_JSON, configJson != null ? configJson : "{}").commit();
        }
    }

    public static String getConfigJson(Context context) {
        if (context == null) return "{}";
        synchronized (LOCK) {
            return prefs(context).getString(KEY_CONFIG_JSON, "{}");
        }
    }

    public static void syncActiveLocksJson(Context context, String locksJson) {
        if (context == null) return;
        synchronized (LOCK) {
            try {
                JSONArray incoming = new JSONArray(locksJson != null ? locksJson : "[]");
                long now = System.currentTimeMillis();
                JSONArray filtered = new JSONArray();
                for (int i = 0; i < incoming.length(); i++) {
                    JSONObject item = incoming.optJSONObject(i);
                    if (item != null && item.optLong("lockEndTime", 0L) > now) {
                        filtered.put(item);
                    }
                }
                prefs(context).edit().putString(KEY_ACTIVE_LOCKS_JSON, filtered.toString()).commit();
            } catch (Exception e) {
                Log.w(TAG, "syncActiveLocksJson failed", e);
            }
        }
    }

    public static void upsertActiveLock(Context context, JSONObject lockObj) {
        if (context == null || lockObj == null) return;
        String pkg = lockObj.optString("targetPackage", "").trim();
        String lockId = lockObj.optString("lockId", "").trim();
        if (pkg.isEmpty() || lockId.isEmpty()) return;

        synchronized (LOCK) {
            JSONArray current = loadLocksArrayLocked(context);
            JSONArray next = new JSONArray();
            long now = System.currentTimeMillis();
            for (int i = 0; i < current.length(); i++) {
                JSONObject item = current.optJSONObject(i);
                if (item == null) continue;
                if (item.optLong("lockEndTime", 0L) <= now) continue;
                if (lockId.equals(item.optString("lockId", "")) || pkg.equals(item.optString("targetPackage", ""))) {
                    continue;
                }
                next.put(item);
            }
            next.put(lockObj);
            prefs(context).edit().putString(KEY_ACTIVE_LOCKS_JSON, next.toString()).commit();
        }
    }

    public static boolean removeActiveLockById(Context context, String lockId) {
        if (context == null || lockId == null || lockId.trim().isEmpty()) return false;
        String target = lockId.trim();
        boolean removed = false;
        synchronized (LOCK) {
            JSONArray current = loadLocksArrayLocked(context);
            JSONArray next = new JSONArray();
            for (int i = 0; i < current.length(); i++) {
                JSONObject item = current.optJSONObject(i);
                if (item == null) continue;
                if (target.equals(item.optString("lockId", ""))) {
                    removed = true;
                    continue;
                }
                next.put(item);
            }
            prefs(context).edit().putString(KEY_ACTIVE_LOCKS_JSON, next.toString()).commit();
        }
        return removed;
    }

    public static boolean removeActiveLockByPackage(Context context, String packageName) {
        if (context == null || packageName == null || packageName.trim().isEmpty()) return false;
        String target = packageName.trim();
        boolean removed = false;
        synchronized (LOCK) {
            JSONArray current = loadLocksArrayLocked(context);
            JSONArray next = new JSONArray();
            for (int i = 0; i < current.length(); i++) {
                JSONObject item = current.optJSONObject(i);
                if (item == null) continue;
                if (target.equals(item.optString("targetPackage", ""))) {
                    removed = true;
                    continue;
                }
                next.put(item);
            }
            prefs(context).edit().putString(KEY_ACTIVE_LOCKS_JSON, next.toString()).commit();
        }
        return removed;
    }

    public static JSONObject getActiveLockForPackage(Context context, String packageName, long nowMs) {
        if (context == null || packageName == null || packageName.trim().isEmpty()) return null;
        String target = packageName.trim();
        synchronized (LOCK) {
            JSONArray current = loadLocksArrayLocked(context);
            JSONArray valid = new JSONArray();
            JSONObject matched = null;
            boolean dirty = false;

            for (int i = 0; i < current.length(); i++) {
                JSONObject item = current.optJSONObject(i);
                if (item == null) {
                    dirty = true;
                    continue;
                }
                long end = item.optLong("lockEndTime", 0L);
                if (end <= nowMs) {
                    dirty = true;
                    continue;
                }
                valid.put(item);
                if (matched == null && target.equals(item.optString("targetPackage", ""))) {
                    matched = item;
                }
            }

            if (dirty) {
                prefs(context).edit().putString(KEY_ACTIVE_LOCKS_JSON, valid.toString()).commit();
            }
            return matched;
        }
    }

    public static void markIntroPlayed(Context context, String lockId) {
        if (context == null || lockId == null || lockId.trim().isEmpty()) return;
        String target = lockId.trim();
        synchronized (LOCK) {
            JSONArray current = loadLocksArrayLocked(context);
            JSONArray next = new JSONArray();
            for (int i = 0; i < current.length(); i++) {
                JSONObject item = current.optJSONObject(i);
                if (item == null) continue;
                if (target.equals(item.optString("lockId", ""))) {
                    try {
                        item.put("introPlayed", true);
                    } catch (Exception ignored) {}
                }
                next.put(item);
            }
            prefs(context).edit().putString(KEY_ACTIVE_LOCKS_JSON, next.toString()).commit();
        }
    }

    public static int pruneExpiredLocks(Context context) {
        if (context == null) return 0;
        long now = System.currentTimeMillis();
        synchronized (LOCK) {
            JSONArray current = loadLocksArrayLocked(context);
            JSONArray valid = new JSONArray();
            for (int i = 0; i < current.length(); i++) {
                JSONObject item = current.optJSONObject(i);
                if (item != null && item.optLong("lockEndTime", 0L) > now) {
                    valid.put(item);
                }
            }
            prefs(context).edit().putString(KEY_ACTIVE_LOCKS_JSON, valid.toString()).commit();
            return valid.length();
        }
    }

    public static JSONArray getActiveLocks(Context context) {
        if (context == null) return new JSONArray();
        pruneExpiredLocks(context);
        synchronized (LOCK) {
            return loadLocksArrayLocked(context);
        }
    }

    private static JSONArray loadLocksArrayLocked(Context context) {
        try {
            String raw = prefs(context).getString(KEY_ACTIVE_LOCKS_JSON, "[]");
            return new JSONArray(raw);
        } catch (Exception e) {
            return new JSONArray();
        }
    }
}
