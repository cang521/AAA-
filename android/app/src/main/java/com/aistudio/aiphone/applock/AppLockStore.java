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
 * Thread-safe persistent store for unified AI timed app limit configs,
 * native monitor runtime state, and diagnostic ring-buffer logs.
 * Survives process kills and device reboots via SharedPreferences (`aiphone_app_locks_v1`).
 * Never logs emergency PINs, API keys, or private chat content.
 */
public final class AppLockStore {
    private static final String TAG = "AppLockStore";
    private static final String PREFS_NAME = "aiphone_app_locks_v1";
    private static final String KEY_CONFIG_JSON = "config_json";
    private static final String KEY_ACTIVE_LOCKS_JSON = "active_locks_json";
    private static final String KEY_MONITOR_STATE_JSON = "monitor_state_json";
    private static final String KEY_MONITOR_LOGS_JSON = "monitor_logs_json";
    private static final int MAX_MONITOR_LOGS = 120;
    private static final Object LOCK = new Object();

    private AppLockStore() {}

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
            prefs(context).edit().remove(KEY_ACTIVE_LOCKS_JSON).putString(KEY_CONFIG_JSON, effectiveJson).commit();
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
        return Math.max(10, cfg.optInt("graceSeconds", 300));
    }

    public static int getLockDurationMinutes(Context context) {
        JSONObject cfg = getConfigObject(context);
        return Math.max(1, cfg.optInt("lockDurationMinutes", 15));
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
     * Clear any stale continuous session timing on reboot.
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
}
