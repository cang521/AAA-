package com.aistudio.aiphone.alarm;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.PowerManager;
import android.util.Log;

import com.aistudio.aiphone.applock.AppLockOverlayController;
import com.aistudio.aiphone.applock.AppLockStore;
import com.aistudio.aiphone.plugins.AndroidPermissionBridge;

import org.json.JSONObject;

/**
 * ScheduledAlarmReceiver
 * Receives AlarmManager broadcasts even when the app is killed, checks DND/pause state,
 * posts a deep-linked status bar notification, queues the fired event for WebView sync,
 * and reschedules repeating daily alarms.
 */
public class ScheduledAlarmReceiver extends BroadcastReceiver {
    private static final String TAG = "ScheduledAlarmReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String alarmId = intent.getStringExtra(ScheduledAlarmManager.EXTRA_ALARM_ID);
        if (alarmId == null || alarmId.trim().isEmpty()) {
            return;
        }

        PowerManager.WakeLock wakeLock = null;
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aiphone:ScheduledAlarmWake");
                wakeLock.acquire(15_000L);
            }

            long now = System.currentTimeMillis();
            JSONObject alarm = ScheduledAlarmManager.getAlarmById(context, alarmId);
            if (alarm == null) {
                Log.w(TAG, "Received alarm broadcast for missing id=" + alarmId);
                return;
            }

            String aiId = alarm.optString("aiId", "default_ai");
            String aiName = alarm.optString("aiName", "AI 提醒");
            String title = alarm.optString("title", aiName);
            String message = alarm.optString("message", "定时提醒时间到了");
            String actionType = alarm.optString("actionType", "send_notification");
            String payloadJson = alarm.optString("payloadJson", "{}");

            boolean masterPaused = com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context);
            boolean blockedByDnd = masterPaused;
            if (!masterPaused && !"unlock_app_lock".equals(actionType)) {
                blockedByDnd = isGloballyPausedOrDnd(context, now);
            }

            if (masterPaused) {
                ScheduledAlarmManager.markAlarmFiredAndRescheduleIfNeeded(context, alarmId, now);
                Log.i(TAG, "Blocked scheduled alarm id=" + alarmId + " due to master AiCapabilityGuard pause");
                return;
            }

            if ("unlock_app_lock".equals(actionType)) {
                String lockId = "";
                try {
                    JSONObject p = new JSONObject(payloadJson != null && !payloadJson.isEmpty() ? payloadJson : "{}");
                    lockId = p.optString("lockId", "");
                } catch (Throwable ignored) {}
                AppLockOverlayController ctrl = AppLockOverlayController.getInstance(context);
                if (ctrl.isShowingOverlay()) {
                    ctrl.triggerEarlyUnlockWithAnimation(lockId);
                } else if (!lockId.isEmpty()) {
                    AppLockStore.removeActiveLockById(context, lockId);
                } else {
                    AppLockStore.pruneExpiredLocks(context);
                }
            } else if (!blockedByDnd && ("send_notification".equals(actionType)
                || "send_chat_message".equals(actionType)
                || "run_background_care".equals(actionType)
                || "open_applet_page".equals(actionType))) {
                AndroidPermissionBridge.postBackgroundAiNotification(
                    context,
                    aiId,
                    title.isEmpty() ? aiName : title,
                    message,
                    now,
                    "alarm_" + alarmId + "_" + now
                );
            }

            JSONObject fired = new JSONObject();
            fired.put("alarmId", alarmId);
            fired.put("aiId", aiId);
            fired.put("aiName", aiName);
            fired.put("title", title);
            fired.put("message", message);
            fired.put("actionType", actionType);
            fired.put("payloadJson", payloadJson);
            fired.put("firedAt", now);
            fired.put("blockedByDnd", blockedByDnd);
            ScheduledAlarmManager.enqueueFiredEvent(context, fired);

            ScheduledAlarmManager.markAlarmFiredAndRescheduleIfNeeded(context, alarmId, now);
        } catch (Throwable t) {
            Log.e(TAG, "onReceive error for alarmId=" + alarmId, t);
        } finally {
            if (wakeLock != null && wakeLock.isHeld()) {
                try {
                    wakeLock.release();
                } catch (Throwable ignored) {}
            }
        }
    }

    private boolean isGloballyPausedOrDnd(Context context, long nowMs) {
        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            return true;
        }
        try {
            SharedPreferences sp = context.getApplicationContext().getSharedPreferences("aiphone_proactive_native_v1", Context.MODE_PRIVATE);
            long pausedUntil = sp.getLong("native_paused_until", 0L);
            if (pausedUntil > nowMs) {
                return true;
            }
            String snapshotRaw = sp.getString("state_snapshot_json", "");
            if (snapshotRaw != null && !snapshotRaw.isEmpty()) {
                JSONObject snapshot = new JSONObject(snapshotRaw);
                if (snapshot.optBoolean("dndToday", false)) {
                    String todayLocal = com.aistudio.aiphone.guard.AiCapabilityGuard.getLocalDateStr(nowMs);
                    String dndDate = snapshot.optString("dndDate", "");
                    if (dndDate.isEmpty() || todayLocal.equals(dndDate)) {
                        return true;
                    }
                }
            }
        } catch (Throwable ignored) {}
        return false;
    }
}
