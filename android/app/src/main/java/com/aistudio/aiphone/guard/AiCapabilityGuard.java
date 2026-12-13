package com.aistudio.aiphone.guard;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.util.Log;

import androidx.work.Constraints;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.aistudio.aiphone.alarm.ScheduledAlarmManager;
import com.aistudio.aiphone.applock.AppLockOverlayController;
import com.aistudio.aiphone.applock.AppLockStore;
import com.aistudio.aiphone.applock.NativeAppLimitMonitor;
import com.aistudio.aiphone.media.ScreenCaptureActivity;
import com.aistudio.aiphone.media.ScreenCaptureService;
import com.aistudio.aiphone.proactive.AiBackgroundEvaluationService;
import com.aistudio.aiphone.proactive.ProactiveBackgroundStore;
import com.aistudio.aiphone.proactive.ProactivePeriodicWorker;
import com.aistudio.aiphone.screen.ScreenViewNoticeManager;
import com.aistudio.aiphone.services.AiAccessibilityService;

import org.json.JSONObject;

import java.util.Calendar;
import java.util.Locale;
import java.util.concurrent.TimeUnit;

/**
 * Unified Android-native AI Capability Master Pause Switch ("今天别打扰我").
 *
 * Guarantees:
 * - Never revokes or alters Android OS permissions in System Settings.
 * - Uses device local timezone YYYY-MM-DD and local 00:00:00.000 for "today" & auto-reset.
 * - On enable: persists synchronously, immediately stops/cancels active AI loops, overlays,
 *   alarms, WorkManager jobs, foreground service, and MediaProjection capture sessions.
 * - On disable or local 00:00 expiration: restores only originally saved per-AI permissions,
 *   never backfills missed events, and recalculates schedules strictly > now.
 */
public final class AiCapabilityGuard {
    private static final String TAG = "AiCapabilityGuard";
    public static final String ERROR_CODE_PAUSED = "PAUSED_BY_USER";

    private static final String PREFS_NAME = "aiphone_ai_capability_guard_v1";
    private static final String KEY_PAUSED = "ai_permissions_paused";
    private static final String KEY_PAUSED_DATE_LOCAL = "paused_date_local";
    private static final String KEY_PAUSED_AT_MS = "paused_at_ms";
    private static final String KEY_AUTO_RESUME_AT_MS = "auto_resume_local_midnight_ms";
    private static final String KEY_LAST_AUTO_RESUMED_AT_MS = "last_auto_resumed_at_ms";
    private static final String KEY_LAST_MANUAL_CHANGED_AT_MS = "last_manual_changed_at_ms";
    private static final String KEY_PAUSE_REASON = "pause_reason";
    private static final String KEY_PENDING_UNPAUSE_SYNC = "pending_unpause_sync_needed";

    private static final int RESET_ALARM_REQUEST_CODE = 88401;
    private static final Object LOCK = new Object();

    public static final class GuardResult {
        public final boolean allowed;
        public final String errorCode;
        public final String reason;
        public final String pausedDateLocal;
        public final long autoResumeAtMs;

        public GuardResult(
            boolean allowed,
            String errorCode,
            String reason,
            String pausedDateLocal,
            long autoResumeAtMs
        ) {
            this.allowed = allowed;
            this.errorCode = errorCode != null ? errorCode : "";
            this.reason = reason != null ? reason : "";
            this.pausedDateLocal = pausedDateLocal != null ? pausedDateLocal : "";
            this.autoResumeAtMs = autoResumeAtMs;
        }
    }

    public static final class PauseStateSnapshot {
        public final boolean paused;
        public final String pausedDateLocal;
        public final long pausedAtMs;
        public final long autoResumeAtMs;
        public final long lastAutoResumedAtMs;
        public final long lastManualChangedAtMs;
        public final String reason;
        public final boolean pendingUnpauseSyncNeeded;

        public PauseStateSnapshot(
            boolean paused,
            String pausedDateLocal,
            long pausedAtMs,
            long autoResumeAtMs,
            long lastAutoResumedAtMs,
            long lastManualChangedAtMs,
            String reason,
            boolean pendingUnpauseSyncNeeded
        ) {
            this.paused = paused;
            this.pausedDateLocal = pausedDateLocal;
            this.pausedAtMs = pausedAtMs;
            this.autoResumeAtMs = autoResumeAtMs;
            this.lastAutoResumedAtMs = lastAutoResumedAtMs;
            this.lastManualChangedAtMs = lastManualChangedAtMs;
            this.reason = reason;
            this.pendingUnpauseSyncNeeded = pendingUnpauseSyncNeeded;
        }

        public JSONObject toJson() {
            JSONObject obj = new JSONObject();
            try {
                obj.put("paused", paused);
                obj.put("pausedDateLocal", pausedDateLocal);
                obj.put("pausedAtMs", pausedAtMs);
                obj.put("autoResumeAtMs", autoResumeAtMs);
                obj.put("lastAutoResumedAtMs", lastAutoResumedAtMs);
                obj.put("lastManualChangedAtMs", lastManualChangedAtMs);
                obj.put("reason", reason);
                obj.put("pendingUnpauseSyncNeeded", pendingUnpauseSyncNeeded);
                obj.put("todayLocal", getLocalDateStr(System.currentTimeMillis()));
            } catch (Exception ignored) {
            }
            return obj;
        }
    }

    private AiCapabilityGuard() {}

    private static SharedPreferences prefs(Context context) {
        return context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static String getLocalDateStr(long tsMs) {
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(tsMs);
        return String.format(
            Locale.US,
            "%04d-%02d-%02d",
            cal.get(Calendar.YEAR),
            cal.get(Calendar.MONTH) + 1,
            cal.get(Calendar.DAY_OF_MONTH)
        );
    }

    public static long getNextLocalMidnightMs(long nowMs) {
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(nowMs);
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        cal.add(Calendar.DAY_OF_MONTH, 1);
        return cal.getTimeInMillis();
    }

    /**
     * Checks whether the master pause switch has crossed local midnight 00:00.
     * If expired, clears pause atomically and recalculates future schedules without backfilling.
     * Returns true if currently paused after reconciliation, false otherwise.
     */
    public static boolean reconcileIfExpired(Context context) {
        if (context == null) return false;
        Context appCtx = context.getApplicationContext();
        boolean shouldRunUnpauseRecalc = false;
        long now = System.currentTimeMillis();
        boolean pausedNow;

        synchronized (LOCK) {
            SharedPreferences sp = prefs(appCtx);
            boolean paused = sp.getBoolean(KEY_PAUSED, false);
            if (!paused) {
                return false;
            }
            String todayLocal = getLocalDateStr(now);
            String pausedDate = sp.getString(KEY_PAUSED_DATE_LOCAL, "");
            long autoResumeAt = sp.getLong(KEY_AUTO_RESUME_AT_MS, 0L);

            boolean expired = (autoResumeAt > 0L && now >= autoResumeAt)
                || (!pausedDate.isEmpty() && !todayLocal.equals(pausedDate));

            if (expired) {
                sp.edit()
                    .putBoolean(KEY_PAUSED, false)
                    .putString(KEY_PAUSED_DATE_LOCAL, "")
                    .putLong(KEY_AUTO_RESUME_AT_MS, 0L)
                    .putLong(KEY_LAST_AUTO_RESUMED_AT_MS, now)
                    .putBoolean(KEY_PENDING_UNPAUSE_SYNC, true)
                    .commit();
                pausedNow = false;
                shouldRunUnpauseRecalc = true;
            } else {
                pausedNow = true;
            }
        }

        if (shouldRunUnpauseRecalc) {
            Log.i(TAG, "Master AI pause expired at local 00:00; resuming schedules from now without backfill.");
            cancelMidnightResetAlarm(appCtx);
            mirrorDndStateToStores(appCtx, false, "");
            onUnpausedRecalculateSchedules(appCtx, now);
        }
        return pausedNow;
    }

    public static boolean isPaused(Context context) {
        return reconcileIfExpired(context);
    }

    public static GuardResult canExecute(Context context, String capabilityName) {
        if (context == null) {
            return new GuardResult(true, "", "", "", 0L);
        }
        if (!reconcileIfExpired(context)) {
            return new GuardResult(true, "", "", "", 0L);
        }
        Context appCtx = context.getApplicationContext();
        synchronized (LOCK) {
            SharedPreferences sp = prefs(appCtx);
            if (!sp.getBoolean(KEY_PAUSED, false)) {
                return new GuardResult(true, "", "", "", 0L);
            }
            String pausedDate = sp.getString(KEY_PAUSED_DATE_LOCAL, getLocalDateStr(System.currentTimeMillis()));
            long autoResumeAt = sp.getLong(KEY_AUTO_RESUME_AT_MS, getNextLocalMidnightMs(System.currentTimeMillis()));
            String cap = (capabilityName != null && !capabilityName.trim().isEmpty())
                ? capabilityName.trim()
                : "AI 系统能力";
            String msg = "已开启「今天别打扰我」，" + cap + " 已暂停至今日 24:00（" + pausedDate + "）";
            return new GuardResult(false, ERROR_CODE_PAUSED, msg, pausedDate, autoResumeAt);
        }
    }

    public static PauseStateSnapshot getStateSnapshot(Context context) {
        if (context == null) {
            return new PauseStateSnapshot(false, "", 0L, 0L, 0L, 0L, "", false);
        }
        reconcileIfExpired(context);
        synchronized (LOCK) {
            SharedPreferences sp = prefs(context.getApplicationContext());
            return new PauseStateSnapshot(
                sp.getBoolean(KEY_PAUSED, false),
                sp.getString(KEY_PAUSED_DATE_LOCAL, ""),
                sp.getLong(KEY_PAUSED_AT_MS, 0L),
                sp.getLong(KEY_AUTO_RESUME_AT_MS, 0L),
                sp.getLong(KEY_LAST_AUTO_RESUMED_AT_MS, 0L),
                sp.getLong(KEY_LAST_MANUAL_CHANGED_AT_MS, 0L),
                sp.getString(KEY_PAUSE_REASON, ""),
                sp.getBoolean(KEY_PENDING_UNPAUSE_SYNC, false)
            );
        }
    }

    public static void clearPendingUnpauseSyncFlag(Context context) {
        if (context == null) return;
        synchronized (LOCK) {
            prefs(context.getApplicationContext())
                .edit()
                .putBoolean(KEY_PENDING_UNPAUSE_SYNC, false)
                .commit();
        }
    }

    public static PauseStateSnapshot setPaused(Context context, boolean paused, String reason) {
        if (context == null) {
            return new PauseStateSnapshot(false, "", 0L, 0L, 0L, 0L, "", false);
        }
        Context appCtx = context.getApplicationContext();
        long now = System.currentTimeMillis();
        String todayLocal = getLocalDateStr(now);
        long midnightMs = getNextLocalMidnightMs(now);
        String cleanReason = (reason != null && !reason.trim().isEmpty())
            ? reason.trim()
            : "用户开启今天别打扰我";

        synchronized (LOCK) {
            SharedPreferences.Editor ed = prefs(appCtx).edit();
            if (paused) {
                ed.putBoolean(KEY_PAUSED, true)
                    .putString(KEY_PAUSED_DATE_LOCAL, todayLocal)
                    .putLong(KEY_PAUSED_AT_MS, now)
                    .putLong(KEY_AUTO_RESUME_AT_MS, midnightMs)
                    .putLong(KEY_LAST_MANUAL_CHANGED_AT_MS, now)
                    .putString(KEY_PAUSE_REASON, cleanReason)
                    .putBoolean(KEY_PENDING_UNPAUSE_SYNC, false);
            } else {
                ed.putBoolean(KEY_PAUSED, false)
                    .putString(KEY_PAUSED_DATE_LOCAL, "")
                    .putLong(KEY_AUTO_RESUME_AT_MS, 0L)
                    .putLong(KEY_LAST_MANUAL_CHANGED_AT_MS, now)
                    .putString(KEY_PAUSE_REASON, "")
                    .putBoolean(KEY_PENDING_UNPAUSE_SYNC, false);
            }
            ed.commit();
        }

        mirrorDndStateToStores(appCtx, paused, paused ? todayLocal : "");

        if (paused) {
            scheduleMidnightResetAlarm(appCtx, midnightMs);
            performImmediatePauseCleanup(appCtx, cleanReason);
        } else {
            cancelMidnightResetAlarm(appCtx);
            onUnpausedRecalculateSchedules(appCtx, now);
        }

        return getStateSnapshot(appCtx);
    }

    public static void reconcileOnBoot(Context context) {
        if (context == null) return;
        Context appCtx = context.getApplicationContext();
        boolean stillPaused = reconcileIfExpired(appCtx);
        if (stillPaused) {
            long autoResumeAt;
            synchronized (LOCK) {
                autoResumeAt = prefs(appCtx).getLong(KEY_AUTO_RESUME_AT_MS, getNextLocalMidnightMs(System.currentTimeMillis()));
            }
            scheduleMidnightResetAlarm(appCtx, autoResumeAt);
            performImmediatePauseCleanup(appCtx, "设备重启后保持今天别打扰我暂停状态");
            Log.i(TAG, "reconcileOnBoot: AI permissions still paused until local 00:00");
        } else {
            int restoredAlarms = ScheduledAlarmManager.rescheduleAllOnBoot(appCtx);
            AppLockStore.clearContinuousSessionOnBoot(appCtx);
            int remainingLocks = AppLockStore.pruneExpiredLocks(appCtx);
            if (remainingLocks > 0 && AiAccessibilityService.isRunning()) {
                AppLockOverlayController.getInstance(appCtx).recheckNow();
            }
            Log.i(TAG, "reconcileOnBoot: active, alarmsRestored=" + restoredAlarms + ", activeLocks=" + remainingLocks);
        }
    }

    /**
     * Immediately cleans up and terminates all running AI tasks, overlays, alarms,
     * WorkManager workers, foreground services, and media capture sessions.
     * Never revokes Android OS permissions and never interferes with user touch/apps.
     */
    public static void performImmediatePauseCleanup(Context context, String reason) {
        if (context == null) return;
        Context appCtx = context.getApplicationContext();

        try {
            AiBackgroundEvaluationService.stopService(appCtx);
        } catch (Throwable t) {
            Log.w(TAG, "stop AiBackgroundEvaluationService failed: " + t.getMessage());
        }

        try {
            WorkManager wm = WorkManager.getInstance(appCtx);
            wm.cancelUniqueWork(ProactivePeriodicWorker.UNIQUE_WORK_NAME);
            wm.cancelAllWorkByTag(ProactivePeriodicWorker.WORK_TAG);
            wm.cancelAllWorkByTag("xiaoshouji_proactive_followup");
            wm.cancelAllWorkByTag("xiaoshouji_proactive_followup_at");
        } catch (Throwable t) {
            Log.w(TAG, "cancel WorkManager jobs failed: " + t.getMessage());
        }

        try {
            ScheduledAlarmManager.pauseAllOnMasterDnd(appCtx);
        } catch (Throwable t) {
            Log.w(TAG, "pauseAllOnMasterDnd failed: " + t.getMessage());
        }

        try {
            NativeAppLimitMonitor.getInstance(appCtx).pauseAndClearActiveSession(
                reason != null && !reason.isEmpty() ? reason : "已开启「今天别打扰我」，暂停应用限时监测"
            );
        } catch (Throwable t) {
            Log.w(TAG, "NativeAppLimitMonitor pause failed: " + t.getMessage());
        }

        try {
            AppLockStore.clearActiveLocksOnMasterPause(appCtx);
        } catch (Throwable t) {
            Log.w(TAG, "clearActiveLocksOnMasterPause failed: " + t.getMessage());
        }

        try {
            AppLockOverlayController.getInstance(appCtx).forceDismissForMasterPause();
        } catch (Throwable t) {
            Log.w(TAG, "forceDismissForMasterPause failed: " + t.getMessage());
        }

        try {
            ScreenCaptureService.forceStopAndRelease(appCtx);
            ScreenCaptureActivity.finishActiveIfAny();
        } catch (Throwable t) {
            Log.w(TAG, "ScreenCapture cleanup failed: " + t.getMessage());
        }

        try {
            ScreenViewNoticeManager.cancelAllNoticesAndAsks(appCtx);
        } catch (Throwable t) {
            Log.w(TAG, "ScreenViewNoticeManager cleanup failed: " + t.getMessage());
        }

        try {
            AiAccessibilityService.cancelAccessibilityFallbackNotice();
        } catch (Throwable ignored) {
        }
    }

    /**
     * Recalculates schedules strictly from `nowMs` when resuming from pause.
     * Never backfills missed proactive messages, alarms, locks, or tasks.
     */
    private static void onUnpausedRecalculateSchedules(Context appCtx, long nowMs) {
        try {
            ScheduledAlarmManager.rescheduleAllAfterUnpause(appCtx, nowMs);
        } catch (Throwable t) {
            Log.w(TAG, "rescheduleAllAfterUnpause failed: " + t.getMessage());
        }

        try {
            JSONObject snap = ProactiveBackgroundStore.loadStateSnapshot(appCtx);
            if (snap != null) {
                JSONObject settings = snap.optJSONObject("settings");
                boolean enabled = settings != null && settings.optBoolean("enabled", false);
                boolean bgEnabled = settings != null && settings.optBoolean("androidBackgroundEnabled", true);
                if (enabled && bgEnabled) {
                    Constraints constraints = new Constraints.Builder()
                        .setRequiredNetworkType(NetworkType.CONNECTED)
                        .build();
                    PeriodicWorkRequest periodicRequest =
                        new PeriodicWorkRequest.Builder(ProactivePeriodicWorker.class, 1, TimeUnit.HOURS)
                            .setInitialDelay(1, TimeUnit.HOURS)
                            .setConstraints(constraints)
                            .addTag(ProactivePeriodicWorker.WORK_TAG)
                            .build();
                    WorkManager.getInstance(appCtx).enqueueUniquePeriodicWork(
                        ProactivePeriodicWorker.UNIQUE_WORK_NAME,
                        ExistingPeriodicWorkPolicy.KEEP,
                        periodicRequest
                    );
                }
                if (enabled && settings != null && settings.optBoolean("foregroundServiceEnabled", false)) {
                    AiBackgroundEvaluationService.startService(appCtx);
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "restore proactive worker after unpause failed: " + t.getMessage());
        }

        try {
            NativeAppLimitMonitor.getInstance(appCtx).recheckNow();
            AppLockOverlayController.getInstance(appCtx).recheckNow();
        } catch (Throwable t) {
            Log.w(TAG, "monitor recheck after unpause failed: " + t.getMessage());
        }
    }

    private static void mirrorDndStateToStores(Context appCtx, boolean paused, String pausedDateLocal) {
        try {
            ProactiveBackgroundStore.setMasterDndState(appCtx, paused, pausedDateLocal);
        } catch (Throwable ignored) {
        }
        try {
            AppLockStore.setMasterDndState(appCtx, paused, pausedDateLocal);
        } catch (Throwable ignored) {
        }
    }

    private static void scheduleMidnightResetAlarm(Context appCtx, long triggerAtMs) {
        try {
            AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
            if (am == null) return;
            PendingIntent pi = buildResetPendingIntent(appCtx);
            long safeTrigger = Math.max(System.currentTimeMillis() + 5_000L, triggerAtMs);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !am.canScheduleExactAlarms()) {
                    am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, safeTrigger, pi);
                } else {
                    am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, safeTrigger, pi);
                }
            } else {
                am.setExact(AlarmManager.RTC_WAKEUP, safeTrigger, pi);
            }
        } catch (Throwable t) {
            Log.w(TAG, "scheduleMidnightResetAlarm failed: " + t.getMessage());
        }
    }

    private static void cancelMidnightResetAlarm(Context appCtx) {
        try {
            AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                am.cancel(buildResetPendingIntent(appCtx));
            }
        } catch (Throwable ignored) {
        }
    }

    private static PendingIntent buildResetPendingIntent(Context appCtx) {
        Intent intent = new Intent(appCtx, AiPauseResetReceiver.class);
        intent.setAction(AiPauseResetReceiver.ACTION_MIDNIGHT_RESET);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            flags |= PendingIntent.FLAG_IMMUTABLE;
        }
        return PendingIntent.getBroadcast(appCtx, RESET_ALARM_REQUEST_CODE, intent, flags);
    }
}
