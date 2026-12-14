package com.aistudio.aiphone.alarm;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * ScheduledAlarmManager
 * Native AlarmManager scheduler + persistent SharedPreferences store for AI scheduled wakeups & alarms.
 * Survives app closure and device reboot (restored via BootCompletedReceiver).
 */
public final class ScheduledAlarmManager {
    private static final String TAG = "ScheduledAlarmManager";
    private static final String PREFS_NAME = "aiphone_scheduled_alarms_v1";
    private static final String KEY_ALARMS_JSON = "alarms_json";
    private static final String KEY_FIRED_EVENTS_JSON = "fired_events_json";
    public static final String ACTION_SCHEDULED_ALARM = "com.aistudio.aiphone.ACTION_SCHEDULED_ALARM";
    public static final String EXTRA_ALARM_ID = "alarm_id";
    private static final Object LOCK = new Object();

    private ScheduledAlarmManager() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static boolean canScheduleExactAlarms(Context context) {
        if (context == null) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            return true;
        }
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            return am != null && am.canScheduleExactAlarms();
        } catch (Throwable t) {
            return false;
        }
    }

    public static JSONObject scheduleAlarm(Context context, JSONObject alarmObj) {
        JSONObject result = new JSONObject();
        try {
            if (context == null || alarmObj == null) {
                result.put("success", false);
                result.put("message", "闹钟参数无效");
                return result;
            }
            String id = alarmObj.optString("id", "").trim();
            long triggerAtMs = alarmObj.optLong("triggerAtMs", 0L);
            if (id.isEmpty() || triggerAtMs <= 0L) {
                result.put("success", false);
                result.put("message", "闹钟缺少有效 id 或 triggerAtMs");
                return result;
            }

            boolean enabled = alarmObj.optBoolean("enabled", true);
            synchronized (LOCK) {
                JSONArray list = loadAlarmsArray(context);
                JSONArray next = new JSONArray();
                for (int i = 0; i < list.length(); i++) {
                    JSONObject item = list.optJSONObject(i);
                    if (item != null && !id.equals(item.optString("id", ""))) {
                        next.put(item);
                    }
                }
                next.put(alarmObj);
                prefs(context).edit().putString(KEY_ALARMS_JSON, next.toString()).commit();
            }

            if (!enabled) {
                cancelSystemAlarmOnly(context, id);
                result.put("success", true);
                result.put("exactAlarmGranted", canScheduleExactAlarms(context));
                result.put("degraded", false);
                result.put("message", "已保存停用状态的定时任务");
                return result;
            }

            if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
                cancelSystemAlarmOnly(context, id);
                result.put("success", true);
                result.put("paused", true);
                result.put("exactAlarmGranted", canScheduleExactAlarms(context));
                result.put("degraded", false);
                result.put("message", "已保存定时规则；「今天别打扰我」开启期间暂不激活系统唤醒");
                return result;
            }

            boolean exact = applySystemAlarm(context, id, triggerAtMs);
            result.put("success", true);
            result.put("exactAlarmGranted", exact);
            result.put("degraded", !exact);
            result.put("message", exact
                ? "已通过 Android AlarmManager 注册精确唤醒闹钟"
                : "系统未授予精确闹钟权限 (SCHEDULE_EXACT_ALARM)，已降级为非精确唤醒并标记降级状态");
            return result;
        } catch (Throwable t) {
            Log.e(TAG, "scheduleAlarm error", t);
            try {
                result.put("success", false);
                result.put("message", "注册系统闹钟失败: " + t.getMessage());
            } catch (Exception ignored) {}
            return result;
        }
    }

    public static boolean cancelAlarm(Context context, String alarmId) {
        if (context == null || alarmId == null || alarmId.trim().isEmpty()) {
            return false;
        }
        String id = alarmId.trim();
        synchronized (LOCK) {
            JSONArray list = loadAlarmsArray(context);
            JSONArray next = new JSONArray();
            for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.optJSONObject(i);
                if (item != null && !id.equals(item.optString("id", ""))) {
                    next.put(item);
                }
            }
            prefs(context).edit().putString(KEY_ALARMS_JSON, next.toString()).commit();
        }
        cancelSystemAlarmOnly(context, id);
        return true;
    }

    public static JSONObject getAlarmById(Context context, String alarmId) {
        if (context == null || alarmId == null) return null;
        synchronized (LOCK) {
            JSONArray list = loadAlarmsArray(context);
            for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.optJSONObject(i);
                if (item != null && alarmId.equals(item.optString("id", ""))) {
                    return item;
                }
            }
        }
        return null;
    }

    public static JSONArray listAlarms(Context context) {
        synchronized (LOCK) {
            return loadAlarmsArray(context);
        }
    }

    public static void markAlarmFiredAndRescheduleIfNeeded(Context context, String alarmId, long nowMs) {
        if (context == null || alarmId == null) return;
        boolean paused = com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context);
        synchronized (LOCK) {
            JSONArray list = loadAlarmsArray(context);
            JSONArray next = new JSONArray();
            for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.optJSONObject(i);
                if (item == null) continue;
                if (alarmId.equals(item.optString("id", ""))) {
                    try {
                        item.put("lastFiredAt", nowMs);
                        boolean repeatDaily = item.optBoolean("repeatDaily", false);
                        if (repeatDaily) {
                            long nextTrigger = item.optLong("triggerAtMs", nowMs);
                            long dayMs = 24L * 60L * 60L * 1000L;
                            while (nextTrigger <= nowMs + 1000L) {
                                nextTrigger += dayMs;
                            }
                            item.put("triggerAtMs", nextTrigger);
                            item.put("enabled", true);
                            if (!paused) {
                                applySystemAlarm(context, alarmId, nextTrigger);
                            } else {
                                cancelSystemAlarmOnly(context, alarmId);
                            }
                        } else {
                            item.put("enabled", false);
                        }
                    } catch (Exception ignored) {}
                }
                next.put(item);
            }
            prefs(context).edit().putString(KEY_ALARMS_JSON, next.toString()).commit();
        }
    }

    public static void pauseAllOnMasterDnd(Context context) {
        if (context == null) return;
        synchronized (LOCK) {
            JSONArray list = loadAlarmsArray(context);
            JSONArray updated = new JSONArray();
            for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.optJSONObject(i);
                if (item == null) continue;
                String id = item.optString("id", "").trim();
                if (!id.isEmpty()) {
                    cancelSystemAlarmOnly(context, id);
                }
                updated.put(item);
            }
            prefs(context).edit().putString(KEY_ALARMS_JSON, updated.toString()).commit();
        }
    }

    /**
     * Recomputes enabled alarm schedules strictly > nowMs when unpaused or at local 00:00.
     * Expired one-time alarms are disabled and NEVER backfilled.
     */
    public static int rescheduleAllAfterUnpause(Context context, long nowMs) {
        if (context == null || com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            return 0;
        }
        int restored = 0;
        synchronized (LOCK) {
            JSONArray list = loadAlarmsArray(context);
            JSONArray updated = new JSONArray();
            for (int i = 0; i < list.length(); i++) {
                JSONObject item = list.optJSONObject(i);
                if (item == null) continue;
                try {
                    boolean enabled = item.optBoolean("enabled", true);
                    String id = item.optString("id", "").trim();
                    long triggerAtMs = item.optLong("triggerAtMs", 0L);
                    boolean repeatDaily = item.optBoolean("repeatDaily", false);
                    if (enabled && !id.isEmpty() && triggerAtMs > 0L) {
                        if (triggerAtMs <= nowMs + 1000L) {
                            if (repeatDaily) {
                                long dayMs = 24L * 60L * 60L * 1000L;
                                while (triggerAtMs <= nowMs + 1000L) {
                                    triggerAtMs += dayMs;
                                }
                                item.put("triggerAtMs", triggerAtMs);
                                applySystemAlarm(context, id, triggerAtMs);
                                restored++;
                            } else {
                                // Expired during pause -> mark disabled, never backfill
                                item.put("enabled", false);
                                cancelSystemAlarmOnly(context, id);
                            }
                        } else {
                            applySystemAlarm(context, id, triggerAtMs);
                            restored++;
                        }
                    }
                } catch (Exception e) {
                    Log.w(TAG, "rescheduleAllAfterUnpause item error", e);
                }
                updated.put(item);
            }
            prefs(context).edit().putString(KEY_ALARMS_JSON, updated.toString()).commit();
        }
        return restored;
    }

    public static void enqueueFiredEvent(Context context, JSONObject firedEvent) {
        if (context == null || firedEvent == null) return;
        synchronized (LOCK) {
            try {
                String raw = prefs(context).getString(KEY_FIRED_EVENTS_JSON, "[]");
                JSONArray arr = new JSONArray(raw);
                arr.put(firedEvent);
                // Cap queue to latest 80 events
                if (arr.length() > 80) {
                    JSONArray trimmed = new JSONArray();
                    for (int i = arr.length() - 80; i < arr.length(); i++) {
                        trimmed.put(arr.get(i));
                    }
                    arr = trimmed;
                }
                prefs(context).edit().putString(KEY_FIRED_EVENTS_JSON, arr.toString()).commit();
            } catch (Exception e) {
                Log.w(TAG, "enqueueFiredEvent error", e);
            }
        }
    }

    public static JSONArray consumeFiredEvents(Context context) {
        if (context == null) return new JSONArray();
        synchronized (LOCK) {
            try {
                String raw = prefs(context).getString(KEY_FIRED_EVENTS_JSON, "[]");
                prefs(context).edit().putString(KEY_FIRED_EVENTS_JSON, "[]").commit();
                JSONArray items = new JSONArray(raw);
                for (int i = items.length() - 1; i >= 0; i--) {
                    JSONObject event = items.optJSONObject(i);
                    if (event != null && "unlock_app_lock".equals(event.optString("actionType"))) items.remove(i);
                }
                return items;
            } catch (Exception e) {
                return new JSONArray();
            }
        }
    }

    public static int rescheduleAllOnBoot(Context context) {
        if (context == null) return 0;
        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            pauseAllOnMasterDnd(context);
            return 0;
        }
        int restored = rescheduleAllAfterUnpause(context, System.currentTimeMillis());
        Log.i(TAG, "Restored " + restored + " native alarms after boot/update");
        return restored;
    }

    private static boolean applySystemAlarm(Context context, String alarmId, long triggerAtMs) {
        AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return false;
        PendingIntent pi = buildPendingIntent(context, alarmId);
        boolean exactGranted = canScheduleExactAlarms(context);
        long safeTrigger = Math.max(System.currentTimeMillis() + 1000L, triggerAtMs);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (exactGranted) {
                try {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, safeTrigger, pi);
                    return true;
                } catch (SecurityException se) {
                    Log.w(TAG, "Exact alarm SecurityException, falling back to inexact allowWhileIdle");
                }
            }
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, safeTrigger, pi);
            return false;
        } else {
            am.setExact(AlarmManager.RTC_WAKEUP, safeTrigger, pi);
            return true;
        }
    }

    private static void cancelSystemAlarmOnly(Context context, String alarmId) {
        try {
            AlarmManager am = (AlarmManager) context.getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                am.cancel(buildPendingIntent(context, alarmId));
            }
        } catch (Throwable ignored) {}
    }

    private static PendingIntent buildPendingIntent(Context context, String alarmId) {
        Intent intent = new Intent(context.getApplicationContext(), ScheduledAlarmReceiver.class);
        intent.setAction(ACTION_SCHEDULED_ALARM);
        intent.putExtra(EXTRA_ALARM_ID, alarmId);
        int requestCode = Math.abs(alarmId.hashCode());
        if (requestCode == 0) requestCode = 77101;
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getBroadcast(context.getApplicationContext(), requestCode, intent, flags);
    }

    private static JSONArray loadAlarmsArray(Context context) {
        try {
            String raw = prefs(context).getString(KEY_ALARMS_JSON, "[]");
            JSONArray items = new JSONArray(raw);
            // Discard only retired unlock alarms, including those restored after an upgrade.
            boolean changed = false;
            for (int i=items.length()-1; i>=0; i--) {
                JSONObject item = items.optJSONObject(i);
                if (item == null || !"unlock_app_lock".equals(item.optString("actionType"))) continue;
                String id = item.optString("id", "");
                if (!id.isEmpty()) cancelSystemAlarmOnly(context, id);
                items.remove(i);
                changed = true;
            }
            if (changed) prefs(context).edit().putString(KEY_ALARMS_JSON,items.toString()).apply();
            return items;
        } catch (Exception e) {
            return new JSONArray();
        }
    }
}
