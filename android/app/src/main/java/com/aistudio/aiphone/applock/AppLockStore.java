package com.aistudio.aiphone.applock;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/**
 * AppLockStore
 * Thread-safe persistent store for unified AI timed app limit configs, active timed locks,
 * native monitor runtime state, and diagnostic ring-buffer logs.
 * Survives process kills and device reboots via SharedPreferences (`aiphone_app_locks_v1`).
 * Never logs emergency PINs, API keys, or private chat content.
 */
public final class AppLockStore {
    private static final String TAG = "AppLockStore";
    /**
     * Emergency safety kill switch.
     *
     * Full-screen app-lock enforcement is intentionally disabled because an
     * accessibility overlay can trap all device input on some OEM Android
     * builds. Usage monitoring and warning messages remain available, but no
     * active lock may be persisted or restored while this is false.
     */
    private static final boolean ENFORCEMENT_ENABLED = false;
    private static final String PREFS_NAME = "aiphone_app_locks_v1";
    private static final String KEY_CONFIG_JSON = "config_json";
    private static final String KEY_ACTIVE_LOCKS_JSON = "active_locks_json";
    private static final String KEY_MONITOR_STATE_JSON = "monitor_state_json";
    private static final String KEY_MONITOR_LOGS_JSON = "monitor_logs_json";
    private static final int MAX_MONITOR_LOGS = 120;
    private static final Object LOCK = new Object();

    private AppLockStore() {}

    public static boolean isEnforcementEnabled() {
        return ENFORCEMENT_ENABLED;
    }

    public static void clearAllActiveLocks(Context context) {
        if (context == null) return;
        synchronized (LOCK) {
            prefs(context).edit().putString(KEY_ACTIVE_LOCKS_JSON, "[]").commit();
        }
    }

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void saveConfigJson(Context context, String configJson) {
        if (context == null) return;
        String effectiveJson = configJson != null ? configJson : "{}";
        try {
            JSONObject obj = new JSONObject(effectiveJson);
            com.aistudio.aiphone.guard.AiCapabilityGuard.PauseStateSnapshot guardSnap =
                com.aistudio.aiphone.guard.AiCapabilityGuard.getStateSnapshot(context);
            if (guardSnap.paused) {
                obj.put("dndToday", true);
                obj.put("dndDate", guardSnap.pausedDateLocal);
            } else {
                String todayLocal = com.aistudio.aiphone.guard.AiCapabilityGuard.getLocalDateStr(System.currentTimeMillis());
                String dndDate = obj.optString("dndDate", "");
                long incomingTs = obj.optLong("masterPauseUpdatedAt", 0L);
                long nativeTs = Math.max(guardSnap.lastAutoResumedAtMs, guardSnap.lastManualChangedAtMs);
                if (obj.optBoolean("dndToday", false)
                    && ((!dndDate.isEmpty() && !todayLocal.equals(dndDate))
                    || (nativeTs > 0L && incomingTs <= nativeTs))) {
                    obj.put("dndToday", false);
                    obj.put("dndDate", "");
                }
            }
            effectiveJson = obj.toString();
        } catch (Exception ignored) {
        }
        synchronized (LOCK) {
            prefs(context).edit().putString(KEY_CONFIG_JSON, effectiveJson).commit();
        }
    }

    public static void setMasterDndState(Context context, boolean paused, String pausedDateLocal) {
        if (context == null) return;
        synchronized (LOCK) {
            try {
                JSONObject cfg = new JSONObject(prefs(context).getString(KEY_CONFIG_JSON, "{}"));
                cfg.put("dndToday", paused);
                cfg.put("dndDate", paused && pausedDateLocal != null ? pausedDateLocal : "");
                cfg.put("masterPauseUpdatedAt", System.currentTimeMillis());
                prefs(context).edit().putString(KEY_CONFIG_JSON, cfg.toString()).commit();
            } catch (Exception e) {
                Log.w(TAG, "setMasterDndState error: " + e.getMessage());
            }
        }
    }

    public static void clearActiveLocksOnMasterPause(Context context) {
        if (context == null) return;
        JSONArray existing;
        synchronized (LOCK) {
            existing = loadLocksArrayLocked(context);
            prefs(context).edit().putString(KEY_ACTIVE_LOCKS_JSON, "[]").commit();
        }
        for (int i = 0; i < existing.length(); i++) {
            JSONObject item = existing.optJSONObject(i);
            if (item == null) continue;
            String lockId = item.optString("lockId", "").trim();
            if (!lockId.isEmpty()) {
                try {
                    com.aistudio.aiphone.alarm.ScheduledAlarmManager.cancelAlarm(context, "unlock_" + lockId);
                } catch (Throwable ignored) {}
            }
        }
    }

    public static String getConfigJson(Context context) {
        if (context == null) return "{}";
        synchronized (LOCK) {
            return prefs(context).getString(KEY_CONFIG_JSON, "{}");
        }
    }

    public static JSONObject getConfigObject(Context context) {
        try {
            return new JSONObject(getConfigJson(context));
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    public static boolean isMonitoringEnabled(Context context) {
        JSONObject cfg = getConfigObject(context);
        return cfg.optBoolean("monitoringEnabled", true);
    }

    public static boolean isAppLimitEnabled(Context context) {
        JSONObject cfg = getConfigObject(context);
        return cfg.optBoolean("appLimitEnabled", cfg.optBoolean("enabled", true));
    }

    public static boolean isDndToday(Context context) {
        if (context != null && com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            return true;
        }
        JSONObject cfg = getConfigObject(context);
        return cfg.optBoolean("dndToday", false);
    }

    public static Set<String> getMonitoredPackagesSet(Context context) {
        Set<String> set = new HashSet<>();
        JSONObject cfg = getConfigObject(context);
        JSONArray arr = cfg.optJSONArray("monitoredPackages");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String p = arr.optString(i, "").trim();
                if (!p.isEmpty()) set.add(p);
            }
        }
        return set;
    }

    public static boolean isPackageMonitored(Context context, String pkg) {
        if (pkg == null || pkg.trim().isEmpty()) return false;
        return getMonitoredPackagesSet(context).contains(pkg.trim());
    }

    public static int getThresholdMinutes(Context context) {
        JSONObject cfg = getConfigObject(context);
        return Math.max(1, cfg.optInt("thresholdMinutes", 30));
    }

    public static int getGraceSeconds(Context context) {
        JSONObject cfg = getConfigObject(context);
        return Math.max(10, cfg.optInt("graceSeconds", 45));
    }

    public static int getLockDurationMinutes(Context context) {
        JSONObject cfg = getConfigObject(context);
        return Math.max(1, cfg.optInt("lockDurationMinutes", 15));
    }

    public static String getAiAvatar(Context context, String aiId) {
        if (context == null || aiId == null || aiId.trim().isEmpty()) return "";
        JSONObject cfg = getConfigObject(context);
        JSONArray managers = cfg.optJSONArray("aiManagers");
        if (managers != null) {
            for (int i = 0; i < managers.length(); i++) {
                JSONObject m = managers.optJSONObject(i);
                if (m != null && aiId.equals(m.optString("aiId", ""))) {
                    return m.optString("avatar", "");
                }
            }
        }
        return "";
    }

    public static void syncActiveLocksJson(Context context, String locksJson) {
        if (context == null) return;
        if (!ENFORCEMENT_ENABLED) {
            clearAllActiveLocks(context);
            return;
        }
        synchronized (LOCK) {
            try {
                JSONArray incoming = new JSONArray(locksJson != null ? locksJson : "[]");
                long now = System.currentTimeMillis();
                JSONArray filtered = new JSONArray();
                for (int i = 0; i < incoming.length(); i++) {
                    JSONObject item = incoming.optJSONObject(i);
                    if (item != null && item.optLong("lockEndTime", 0L) > now && !item.optBoolean("isVisualTest", false)) {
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
        if (!ENFORCEMENT_ENABLED) {
            clearAllActiveLocks(context);
            return;
        }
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
        if (!ENFORCEMENT_ENABLED) {
            clearAllActiveLocks(context);
            return null;
        }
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
        if (!ENFORCEMENT_ENABLED) {
            clearAllActiveLocks(context);
            return new JSONArray();
        }
        pruneExpiredLocks(context);
        synchronized (LOCK) {
            return loadLocksArrayLocked(context);
        }
    }

    public static void saveMonitorStateJson(Context context, JSONObject stateObj) {
        if (context == null || stateObj == null) return;
        synchronized (LOCK) {
            prefs(context).edit().putString(KEY_MONITOR_STATE_JSON, stateObj.toString()).commit();
        }
    }

    public static JSONObject getMonitorStateJson(Context context) {
        if (context == null) return new JSONObject();
        synchronized (LOCK) {
            try {
                return new JSONObject(prefs(context).getString(KEY_MONITOR_STATE_JSON, "{}"));
            } catch (Exception e) {
                return new JSONObject();
            }
        }
    }

    /**
     * On device reboot or package replace, elapsedRealtime resets to 0.
     * Clear any stale continuous session timing while keeping still-valid activeLocks intact.
     */
    public static void clearContinuousSessionOnBoot(Context context) {
        if (context == null) return;
        synchronized (LOCK) {
            JSONObject st = getMonitorStateJson(context);
            try {
                st.put("currentMonitoredPackage", "");
                st.put("continuousStartElapsedMs", 0L);
                st.put("continuousStartWallMs", 0L);
                st.put("state", "IDLE");
                st.put("pendingGraceId", "");
                prefs(context).edit().putString(KEY_MONITOR_STATE_JSON, st.toString()).commit();
            } catch (Exception ignored) {
            }
        }
    }

    public static void appendMonitorLog(
        Context context,
        String state,
        String packageName,
        String appName,
        String event,
        String detail,
        String errorCode
    ) {
        if (context == null) return;
        synchronized (LOCK) {
            try {
                JSONArray arr = new JSONArray(prefs(context).getString(KEY_MONITOR_LOGS_JSON, "[]"));
                long now = System.currentTimeMillis();
                JSONObject entry = new JSONObject();
                entry.put("id", "mlog_" + now + "_" + Math.abs((event + "_" + packageName).hashCode()));
                entry.put("timestamp", now);
                entry.put("state", state != null ? state : "IDLE");
                entry.put("packageName", packageName != null ? packageName : "");
                entry.put("appName", appName != null ? appName : "");
                entry.put("event", event != null ? event : "");
                entry.put("detail", detail != null ? detail : "");
                if (errorCode != null && !errorCode.isEmpty()) {
                    entry.put("errorCode", errorCode);
                }
                JSONArray next = new JSONArray();
                next.put(entry);
                for (int i = 0; i < arr.length() && next.length() < MAX_MONITOR_LOGS; i++) {
                    JSONObject item = arr.optJSONObject(i);
                    if (item != null) next.put(item);
                }
                prefs(context).edit().putString(KEY_MONITOR_LOGS_JSON, next.toString()).commit();
            } catch (Exception ignored) {
            }
        }
    }

    public static JSONArray getMonitorLogs(Context context) {
        if (context == null) return new JSONArray();
        synchronized (LOCK) {
            try {
                return new JSONArray(prefs(context).getString(KEY_MONITOR_LOGS_JSON, "[]"));
            } catch (Exception e) {
                return new JSONArray();
            }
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
