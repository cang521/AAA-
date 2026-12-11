package com.aistudio.aiphone.screen;

import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * Non-exported BroadcastReceiver handling background ASK screen-view actions
 * ("允许本次" / "拒绝") directly from notification action buttons without bringing MainActivity to foreground.
 */
public class ScreenViewAskReceiver extends BroadcastReceiver {
    public static final String ACTION_ALLOW = "com.aistudio.aiphone.ACTION_SCREEN_VIEW_ASK_ALLOW";
    public static final String ACTION_DENY = "com.aistudio.aiphone.ACTION_SCREEN_VIEW_ASK_DENY";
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
        if (ACTION_ALLOW.equals(action)) {
            ScreenViewNoticeManager.completeBackgroundAsk(context, askId.trim(), "ALLOW");
        } else if (ACTION_DENY.equals(action)) {
            ScreenViewNoticeManager.completeBackgroundAsk(context, askId.trim(), "DENY");
        }
    }
}
