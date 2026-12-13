package com.aistudio.aiphone.applock;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;
import android.util.Log;

/**
 * Non-exported BroadcastReceiver triggered by AlarmManager when an app-limit grace period expires.
 * Works alongside Handler countdown to guarantee reliable wakeups across background / Doze states.
 */
public class AppLimitGraceReceiver extends BroadcastReceiver {
    private static final String TAG = "AppLimitGraceRx";
    public static final String ACTION_GRACE_EXPIRED = "com.aistudio.aiphone.ACTION_APP_LIMIT_GRACE_EXPIRED";

    public static final String EXTRA_GRACE_ID = "graceId";
    public static final String EXTRA_TARGET_PACKAGE = "targetPackage";
    public static final String EXTRA_TARGET_APP_NAME = "targetAppName";
    public static final String EXTRA_AI_ID = "aiId";
    public static final String EXTRA_AI_NAME = "aiName";
    public static final String EXTRA_CONT_MINUTES = "continuousMinutes";
    public static final String EXTRA_THRESHOLD_MINUTES = "thresholdMinutes";
    public static final String EXTRA_LOCK_DURATION_MINUTES = "lockDurationMinutes";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        if (!ACTION_GRACE_EXPIRED.equals(intent.getAction())) return;
        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            return;
        }

        String graceId = intent.getStringExtra(EXTRA_GRACE_ID);
        String pkg = intent.getStringExtra(EXTRA_TARGET_PACKAGE);
        String appName = intent.getStringExtra(EXTRA_TARGET_APP_NAME);
        String aiId = intent.getStringExtra(EXTRA_AI_ID);
        String aiName = intent.getStringExtra(EXTRA_AI_NAME);
        int contMins = intent.getIntExtra(EXTRA_CONT_MINUTES, 30);
        int thresholdMins = intent.getIntExtra(EXTRA_THRESHOLD_MINUTES, 30);
        int lockDurationMins = intent.getIntExtra(EXTRA_LOCK_DURATION_MINUTES, 15);

        if (graceId == null || graceId.isEmpty() || pkg == null || pkg.isEmpty()) {
            return;
        }

        PowerManager.WakeLock wakeLock = null;
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aiphone:AppLimitGraceWake");
                wakeLock.acquire(15_000L);
            }
            NativeAppLimitMonitor.getInstance(context).onGracePeriodExpired(
                graceId,
                pkg,
                appName != null ? appName : pkg,
                aiId != null ? aiId : "default_ai",
                aiName != null ? aiName : "AI 管理员",
                contMins,
                thresholdMins,
                lockDurationMins
            );
        } catch (Throwable t) {
            Log.e(TAG, "onReceive grace expired failed", t);
        } finally {
            if (wakeLock != null && wakeLock.isHeld()) {
                try {
                    wakeLock.release();
                } catch (Throwable ignored) {}
            }
        }
    }
}
