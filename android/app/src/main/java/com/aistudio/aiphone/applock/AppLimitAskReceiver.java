package com.aistudio.aiphone.applock;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Non-exported BroadcastReceiver handling background ASK actions for timed app limits
 * ("允许本次" / "拒绝") directly from notification action buttons without pulling MainActivity to front.
 */
public class AppLimitAskReceiver extends BroadcastReceiver {
    public static final String ACTION_ALLOW = "com.aistudio.aiphone.ACTION_APP_LIMIT_ASK_ALLOW";
    public static final String ACTION_DENY = "com.aistudio.aiphone.ACTION_APP_LIMIT_ASK_DENY";
    public static final String EXTRA_ASK_ID = "askId";
    public static final String EXTRA_NOTIF_ID = "notifId";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (context == null || intent == null) return;
        String action = intent.getAction();
        String askId = intent.getStringExtra(EXTRA_ASK_ID);
        int notifId = intent.getIntExtra(EXTRA_NOTIF_ID, 0);

        if (notifId > 0) {
            try {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) nm.cancel(notifId);
            } catch (Throwable ignored) {
            }
        }

        if (askId == null || askId.trim().isEmpty()) return;
        String decision = (ACTION_ALLOW.equals(action) && !com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context))
            ? "ALLOW"
            : "DENY";
        NativeAppLimitMonitor.getInstance(context).completeBackgroundAsk(askId.trim(), decision);
    }
}
