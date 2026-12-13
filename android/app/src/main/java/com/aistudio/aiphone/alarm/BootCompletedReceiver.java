package com.aistudio.aiphone.alarm;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;

import com.aistudio.aiphone.guard.AiCapabilityGuard;

/**
 * BootCompletedReceiver
 * Reconciles AI capability master pause, restores scheduled AlarmManager wakeups when active,
 * and reconciles active app locks after reboot or package update.
 */
public class BootCompletedReceiver extends BroadcastReceiver {
    private static final String TAG = "BootCompletedReceiver";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action) || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            try {
                AiCapabilityGuard.reconcileOnBoot(context);
                Log.i(TAG, "BootCompletedReceiver processed action=" + action);
            } catch (Throwable t) {
                Log.e(TAG, "BootCompletedReceiver failed", t);
            }
        }
    }
}
