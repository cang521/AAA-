package com.aistudio.aiphone.alarm;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import com.aistudio.aiphone.applock.AppLockOverlayController;
import com.aistudio.aiphone.applock.AppLockStore;
import com.aistudio.aiphone.services.AiAccessibilityService;

/**
 * BootCompletedReceiver
 * Restores scheduled AlarmManager wakeups and reconciles active app locks after reboot or package update.
 */
public class BootCompletedReceiver extends BroadcastReceiver {
    private static final String TAG = "BootCompletedReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            try {
                int count = ScheduledAlarmManager.rescheduleAllOnBoot(context);
                AppLockStore.clearContinuousSessionOnBoot(context);
                int remainingLocks = AppLockStore.pruneExpiredLocks(context);
                if (remainingLocks > 0 && AiAccessibilityService.isRunning()) {
                    AppLockOverlayController.getInstance(context).recheckNow();
                }
                Log.i(TAG, "BootCompletedReceiver processed action=" + action + ", alarmsRestored=" + count + ", activeLocks=" + remainingLocks);
            } catch (Throwable t) {
                Log.e(TAG, "BootCompletedReceiver failed", t);
            }
        }
    }
}
