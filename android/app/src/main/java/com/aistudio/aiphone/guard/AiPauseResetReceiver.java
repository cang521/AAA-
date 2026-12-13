package com.aistudio.aiphone.guard;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;
import android.util.Log;

/**
 * Non-exported BroadcastReceiver triggered at local 00:00:00.000 to automatically
 * expire "今天别打扰我" and resume future AI schedules without backfilling missed events.
 */
public class AiPauseResetReceiver extends BroadcastReceiver {
    private static final String TAG = "AiPauseResetReceiver";
    public static final String ACTION_MIDNIGHT_RESET = "com.aistudio.aiphone.ACTION_AI_PAUSE_MIDNIGHT_RESET";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        if (!ACTION_MIDNIGHT_RESET.equals(intent.getAction())) return;

        PowerManager.WakeLock wakeLock = null;
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aiphone:AiPauseMidnightReset");
                wakeLock.acquire(10_000L);
            }
            boolean stillPaused = AiCapabilityGuard.reconcileIfExpired(context);
            Log.i(TAG, "Midnight reset check completed, stillPaused=" + stillPaused);
        } catch (Throwable t) {
            Log.w(TAG, "onReceive error: " + t.getMessage());
        } finally {
            if (wakeLock != null && wakeLock.isHeld()) {
                try {
                    wakeLock.release();
                } catch (Throwable ignored) {}
            }
        }
    }
}
