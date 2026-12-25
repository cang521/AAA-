package com.aistudio.aiphone.alarm;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import com.aistudio.aiphone.guard.AiCapabilityGuard;
import com.aistudio.aiphone.proactive.AiBackgroundEvaluationService;
import com.aistudio.aiphone.proactive.ProactiveBackgroundStore;
import com.aistudio.aiphone.proactive.ProactiveNativeExecutor;

/**
 * BootCompletedReceiver
 * Reconciles AI capability master pause, restores scheduled AlarmManager wakeups when active,
 * restores proactive background scheduling, cleans stale locks/pauses, and reconciles active app locks.
 */
public class BootCompletedReceiver extends BroadcastReceiver {
    private static final String TAG = "BootCompletedReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            try {
                Context appCtx = context.getApplicationContext();
                AiCapabilityGuard.reconcileOnBoot(appCtx);
                ProactiveBackgroundStore.cleanupExpiredAndStaleState(appCtx, System.currentTimeMillis());
                if (!AiCapabilityGuard.isPaused(appCtx)) {
                    ProactiveNativeExecutor.ensurePeriodicWorkerOnRecovery(appCtx);
                    if (ProactiveBackgroundStore.isForegroundServiceEnabled(appCtx)) {
                        try {
                            AiBackgroundEvaluationService.startService(appCtx);
                        } catch (Throwable svcErr) {
                            Log.w(TAG, "Foreground service restore skipped: " + svcErr.getClass().getSimpleName());
                        }
                    }
                }
                Log.i(TAG, "BootCompletedReceiver processed action=" + action);
            } catch (Throwable t) {
                Log.e(TAG, "BootCompletedReceiver failed", t);
            }
        }
    }
}
