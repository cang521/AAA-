package com.aistudio.aiphone.screen;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.aistudio.aiphone.MainActivity;
import com.aistudio.aiphone.plugins.AndroidPermissionBridge;
import com.aistudio.aiphone.services.AiAccessibilityService;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Manages real Android OS system notifications ("{AI名} 正在偷看你 👀") and interactive
 * background ASK authorization notifications ("{AI名}想看一眼当前屏幕").
 *
 * Design guarantees:
 * - Dedicated OS notification channel "ai_screen_view_notice_v2" ("AI屏幕查看提示"), IMPORTANCE_HIGH, badge enabled.
 * - NEVER falls back to Accessibility overlays, in-app modals, Toasts, or Web banners.
 * - Returns NOTICE_PERMISSION_DENIED if POST_NOTIFICATIONS or channel v2 is disabled (silent capture is forbidden).
 * - Provides retractHeadsUpBeforeCapture() so transient heads-up notification is dismissed before AccessibilityService.takeScreenshot().
 */
public final class ScreenViewNoticeManager {
    private static final String TAG = "ScreenViewNoticeMgr";

    public static final String NOTICE_CHANNEL_ID = "ai_screen_view_notice_v2";
    public static final String NOTICE_CHANNEL_NAME = "AI屏幕查看提示";
    public static final String NOTICE_BODY_TEXT = "正在单次查看当前屏幕，不会保存原始截图";
    public static final String ASK_CHANNEL_ID = "ai_screen_view_ask_v1";
    public static final String ASK_CHANNEL_NAME = "AI屏幕查看授权询问";

    private static final int BASE_NOTICE_ID = 77100;
    private static final int BASE_ASK_ID = 78100;

    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static final Map<Integer, Runnable> pendingCancelTasks = new ConcurrentHashMap<>();
    private static final Map<String, AskWaiter> activeAskWaiters = new ConcurrentHashMap<>();
    private static final java.util.Set<Integer> activeNoticeIds = java.util.Collections.newSetFromMap(new ConcurrentHashMap<>());

    public static final class NoticeResult {
        public final boolean shown;
        public final String channelType; // "NOTIFICATION" | "NONE"
        public final String channelId;
        public final String noticeText;
        public final int notificationId;
        public final String errorCode;

        private NoticeResult(boolean shown, String channelType, String channelId, String noticeText, int notificationId, String errorCode) {
            this.shown = shown;
            this.channelType = channelType;
            this.channelId = channelId;
            this.noticeText = noticeText;
            this.notificationId = notificationId;
            this.errorCode = errorCode;
        }

        public static NoticeResult ok(String channelType, String channelId, String noticeText, int notificationId) {
            return new NoticeResult(true, channelType, channelId, noticeText, notificationId, null);
        }

        public static NoticeResult unavailable(String errorCode) {
            return new NoticeResult(false, "NONE", NOTICE_CHANNEL_ID, "", 0, errorCode);
        }
    }

    private static final class AskWaiter {
        final CountDownLatch latch = new CountDownLatch(1);
        final int notificationId;
        volatile String decision = "PENDING"; // "ALLOW" | "DENY" | "TIMEOUT" | "PENDING"

        AskWaiter(int notificationId) {
            this.notificationId = notificationId;
        }
    }

    private ScreenViewNoticeManager() {}

    public static boolean areOsNotificationsAvailable(Context context) {
        if (context == null) return false;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                    return false;
                }
            }
            if (!NotificationManagerCompat.from(context).areNotificationsEnabled()) {
                return false;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm == null) {
                    return false;
                }
                ensureChannels(nm);
                NotificationChannel ch = nm.getNotificationChannel(NOTICE_CHANNEL_ID);
                if (ch == null || ch.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                    return false;
                }
            }
            return true;
        } catch (Throwable t) {
            return false;
        }
    }

    public static boolean isNoticeChannelHighOrAbove(Context context) {
        if (!areOsNotificationsAvailable(context)) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return true;
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return false;
            ensureChannels(nm);
            NotificationChannel ch = nm.getNotificationChannel(NOTICE_CHANNEL_ID);
            return ch != null && ch.getImportance() >= NotificationManager.IMPORTANCE_DEFAULT;
        } catch (Throwable t) {
            return false;
        }
    }

    public static void ensureChannels(NotificationManager nm) {
        if (nm == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;

        NotificationChannel noticeChannel = nm.getNotificationChannel(NOTICE_CHANNEL_ID);
        if (noticeChannel == null) {
            noticeChannel = new NotificationChannel(
                NOTICE_CHANNEL_ID,
                NOTICE_CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            );
            noticeChannel.setDescription("当获得权限的 AI 单次查看当前屏幕内容时弹出系统横幅提醒");
            noticeChannel.setSound(null, null);
            noticeChannel.enableVibration(false);
            noticeChannel.setShowBadge(true);
            noticeChannel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            nm.createNotificationChannel(noticeChannel);
        }

        NotificationChannel askChannel = nm.getNotificationChannel(ASK_CHANNEL_ID);
        if (askChannel == null) {
            askChannel = new NotificationChannel(
                ASK_CHANNEL_ID,
                ASK_CHANNEL_NAME,
                NotificationManager.IMPORTANCE_HIGH
            );
            askChannel.setDescription("当后台 AI 需要请求临时查看屏幕权限时展示“允许本次/拒绝”通知");
            askChannel.setSound(null, null);
            askChannel.enableVibration(false);
            askChannel.setShowBadge(true);
            nm.createNotificationChannel(askChannel);
        }
    }

    public static int stableNoticeIdForAi(String aiId) {
        String key = (aiId != null && !aiId.trim().isEmpty()) ? aiId.trim() : "default";
        return BASE_NOTICE_ID + (Math.abs(key.hashCode()) % 900);
    }

    public static int stableAskIdForKey(String askId) {
        String key = (askId != null && !askId.trim().isEmpty()) ? askId.trim() : "ask";
        return BASE_ASK_ID + (Math.abs(key.hashCode()) % 900);
    }

    /**
     * Show the mandatory real Android OS notification "{AI名} 正在偷看你 👀" via channel ai_screen_view_notice_v2.
     * Strictly aborts with NOTICE_PERMISSION_DENIED if OS notifications or channel v2 are blocked.
     * NEVER substitutes Accessibility overlay, Toast, or Web banner.
     */
    public static NoticeResult showViewingNotice(
        Context context,
        String aiId,
        String aiName,
        String avatarDataUrl,
        long durationMs
    ) {
        if (context == null) {
            return NoticeResult.unavailable(ScreenViewErrorCodes.SERVICE_UNAVAILABLE);
        }
        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            return NoticeResult.unavailable(com.aistudio.aiphone.guard.AiCapabilityGuard.ERROR_CODE_PAUSED);
        }

        if (!areOsNotificationsAvailable(context)) {
            return NoticeResult.unavailable(ScreenViewErrorCodes.NOTICE_PERMISSION_DENIED);
        }

        String displayAi = (aiName != null && !aiName.trim().isEmpty()) ? aiName.trim() : "AI好友";
        String safeAiId = (aiId != null && !aiId.trim().isEmpty()) ? aiId.trim() : "default";
        String noticeTitle = displayAi + " 正在偷看你 👀";
        long safeDuration = Math.max(1_500L, Math.min(6_000L, durationMs > 0L ? durationMs : 3_200L));
        int notificationId = stableNoticeIdForAi(safeAiId);

        Bitmap avatarBmp = null;
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) {
                return NoticeResult.unavailable(ScreenViewErrorCodes.NOTICE_PERMISSION_DENIED);
            }
            ensureChannels(nm);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                NotificationChannel ch = nm.getNotificationChannel(NOTICE_CHANNEL_ID);
                if (ch == null || ch.getImportance() == NotificationManager.IMPORTANCE_NONE) {
                    return NoticeResult.unavailable(ScreenViewErrorCodes.NOTICE_PERMISSION_DENIED);
                }
            }

            Intent tapIntent = new Intent(context, MainActivity.class);
            tapIntent.setAction(AndroidPermissionBridge.ACTION_OPEN_AI_CHAT);
            tapIntent.putExtra("action", AndroidPermissionBridge.ACTION_OPEN_AI_CHAT);
            tapIntent.putExtra("aiId", safeAiId);
            tapIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);

            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent tapPendingIntent = PendingIntent.getActivity(
                context,
                notificationId,
                tapIntent,
                piFlags
            );

            NotificationCompat.Builder builder = new NotificationCompat.Builder(context, NOTICE_CHANNEL_ID)
                .setSmallIcon(context.getApplicationInfo().icon)
                .setContentTitle(noticeTitle)
                .setContentText(NOTICE_BODY_TEXT)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_STATUS)
                .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
                .setAutoCancel(true)
                .setOngoing(false)
                .setSilent(true)
                .setTimeoutAfter(safeDuration)
                .setContentIntent(tapPendingIntent);

            avatarBmp = decodeAvatarThumbnail(avatarDataUrl);
            if (avatarBmp != null) {
                builder.setLargeIcon(avatarBmp);
            }

            activeNoticeIds.add(notificationId);
            nm.notify(notificationId, builder.build());
            scheduleAutoCancel(context.getApplicationContext(), notificationId, safeDuration);
            return NoticeResult.ok("NOTIFICATION", NOTICE_CHANNEL_ID, noticeTitle, notificationId);
        } catch (Throwable t) {
            Log.w(TAG, "showViewingNotice OS notification failed: " + t.getClass().getSimpleName());
            return NoticeResult.unavailable(ScreenViewErrorCodes.SCREEN_VIEW_NOTICE_UNAVAILABLE);
        } finally {
            if (avatarBmp != null && !avatarBmp.isRecycled()) {
                try {
                    avatarBmp.recycle();
                } catch (Throwable ignored) {
                }
            }
        }
    }

    /**
     * Dismisses the transient viewing heads-up notification right before takeScreenshot()
     * so the notification banner itself is NOT captured into the single-frame screenshot.
     */
    public static void retractHeadsUpBeforeCapture(Context context, String aiId) {
        if (context == null) return;
        cancelViewingNotice(context, aiId);
    }

    public static void cancelViewingNotice(Context context, String aiId) {
        if (context == null) return;
        int notificationId = stableNoticeIdForAi(aiId);
        Runnable prev = pendingCancelTasks.remove(notificationId);
        if (prev != null) {
            mainHandler.removeCallbacks(prev);
        }
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                nm.cancel(notificationId);
            }
        } catch (Throwable ignored) {
        }
        AiAccessibilityService.cancelAccessibilityFallbackNotice();
    }

    private static void scheduleAutoCancel(Context appCtx, int notificationId, long delayMs) {
        Runnable prev = pendingCancelTasks.remove(notificationId);
        if (prev != null) {
            mainHandler.removeCallbacks(prev);
        }
        Runnable task = () -> {
            pendingCancelTasks.remove(notificationId);
            try {
                NotificationManager nm = (NotificationManager) appCtx.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(notificationId);
                }
            } catch (Throwable ignored) {
            }
        };
        pendingCancelTasks.put(notificationId, task);
        mainHandler.postDelayed(task, delayMs);
    }

    public static void cancelAllNoticesAndAsks(Context context) {
        for (Map.Entry<Integer, Runnable> entry : pendingCancelTasks.entrySet()) {
            Runnable task = entry.getValue();
            if (task != null) {
                mainHandler.removeCallbacks(task);
            }
        }
        pendingCancelTasks.clear();

        if (context != null) {
            try {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    for (Integer id : activeNoticeIds) {
                        if (id != null) {
                            nm.cancel(id);
                        }
                    }
                    for (AskWaiter waiter : activeAskWaiters.values()) {
                        if (waiter != null && waiter.notificationId > 0) {
                            nm.cancel(waiter.notificationId);
                        }
                    }
                }
            } catch (Throwable ignored) {}
        }
        activeNoticeIds.clear();

        for (AskWaiter waiter : activeAskWaiters.values()) {
            if (waiter != null) {
                waiter.decision = "DENY";
                waiter.latch.countDown();
            }
        }
        activeAskWaiters.clear();
        AiAccessibilityService.cancelAccessibilityFallbackNotice();
    }

    /**
     * Post non-intrusive background ASK notification ("{AI名}想看一眼当前屏幕" with 允许本次 / 拒绝 buttons).
     * Never forces MainActivity to foreground.
     */
    public static boolean postBackgroundAskNotification(
        Context context,
        String askId,
        String aiId,
        String aiName,
        String reason
    ) {
        if (context == null || askId == null || askId.trim().isEmpty()) return false;
        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            return false;
        }
        if (!areOsNotificationsAvailable(context)) {
            return false;
        }
        try {
            NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return false;
            ensureChannels(nm);

            String displayAi = (aiName != null && !aiName.trim().isEmpty()) ? aiName.trim() : "AI好友";
            int notifId = stableAskIdForKey(askId);
            AskWaiter waiter = new AskWaiter(notifId);
            activeAskWaiters.put(askId, waiter);

            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }

            Intent allowIntent = new Intent(context, ScreenViewAskReceiver.class);
            allowIntent.setAction(ScreenViewAskReceiver.ACTION_ALLOW);
            allowIntent.putExtra(ScreenViewAskReceiver.EXTRA_ASK_ID, askId);
            allowIntent.putExtra(ScreenViewAskReceiver.EXTRA_NOTIF_ID, notifId);
            PendingIntent allowPi = PendingIntent.getBroadcast(context, notifId * 10 + 1, allowIntent, piFlags);

            Intent denyIntent = new Intent(context, ScreenViewAskReceiver.class);
            denyIntent.setAction(ScreenViewAskReceiver.ACTION_DENY);
            denyIntent.putExtra(ScreenViewAskReceiver.EXTRA_ASK_ID, askId);
            denyIntent.putExtra(ScreenViewAskReceiver.EXTRA_NOTIF_ID, notifId);
            PendingIntent denyPi = PendingIntent.getBroadcast(context, notifId * 10 + 2, denyIntent, piFlags);

            String reasonText = (reason != null && !reason.trim().isEmpty())
                ? reason.trim()
                : "想看一眼你现在正在看的画面";

            NotificationCompat.Builder builder = new NotificationCompat.Builder(context, ASK_CHANNEL_ID)
                .setSmallIcon(context.getApplicationInfo().icon)
                .setContentTitle(displayAi + "想看一眼当前屏幕")
                .setContentText(reasonText)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setSilent(true)
                .setTimeoutAfter(45_000L)
                .setDeleteIntent(denyPi)
                .addAction(0, "允许本次", allowPi)
                .addAction(0, "拒绝", denyPi);

            nm.notify(notifId, builder.build());
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "postBackgroundAskNotification failed: " + t.getClass().getSimpleName());
            activeAskWaiters.remove(askId);
            return false;
        }
    }

    /**
     * Wait synchronously for user decision on a background ASK notification.
     * Returns "ALLOW", "DENY", or "TIMEOUT".
     */
    public static String awaitBackgroundAskDecision(Context context, String askId, long timeoutMs) {
        AskWaiter waiter = activeAskWaiters.get(askId);
        if (waiter == null) return "DENY";
        try {
            boolean done = waiter.latch.await(Math.max(5_000L, Math.min(60_000L, timeoutMs)), TimeUnit.MILLISECONDS);
            if (!done && "PENDING".equals(waiter.decision)) {
                waiter.decision = "TIMEOUT";
            }
            return waiter.decision;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return "DENY";
        } finally {
            activeAskWaiters.remove(askId);
            if (context != null) {
                try {
                    NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                    if (nm != null) nm.cancel(waiter.notificationId);
                } catch (Throwable ignored) {
                }
            }
        }
    }

    public static String pollAskDecision(String askId) {
        AskWaiter waiter = activeAskWaiters.get(askId);
        if (waiter == null) return "EXPIRED";
        String d = waiter.decision;
        if ("ALLOW".equals(d) || "DENY".equals(d)) {
            activeAskWaiters.remove(askId);
        }
        return d;
    }

    public static void completeBackgroundAsk(Context context, String askId, String decision) {
        if (askId == null || askId.isEmpty()) return;
        AskWaiter waiter = activeAskWaiters.get(askId);
        if (waiter != null) {
            waiter.decision = "ALLOW".equals(decision) ? "ALLOW" : "DENY";
            waiter.latch.countDown();
        }
        if (context != null) {
            try {
                NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
                if (nm != null) {
                    nm.cancel(stableAskIdForKey(askId));
                }
            } catch (Throwable ignored) {
            }
        }
    }

    private static Bitmap decodeAvatarThumbnail(String avatarDataUrl) {
        if (avatarDataUrl == null || avatarDataUrl.trim().isEmpty()) return null;
        try {
            String trimmed = avatarDataUrl.trim();
            if (!trimmed.startsWith("data:image/")) {
                return null;
            }
            int commaIdx = trimmed.indexOf(',');
            if (commaIdx < 0 || commaIdx >= trimmed.length() - 1) return null;
            String b64 = trimmed.substring(commaIdx + 1);
            byte[] raw = Base64.decode(b64, Base64.DEFAULT);
            if (raw == null || raw.length == 0) return null;

            BitmapFactory.Options bounds = new BitmapFactory.Options();
            bounds.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(raw, 0, raw.length, bounds);

            int sampleSize = 1;
            int maxDim = Math.max(bounds.outWidth, bounds.outHeight);
            while (maxDim / sampleSize > 192) {
                sampleSize *= 2;
            }
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inSampleSize = sampleSize;
            Bitmap bmp = BitmapFactory.decodeByteArray(raw, 0, raw.length, opts);
            if (bmp == null) return null;
            if (bmp.getWidth() > 128 || bmp.getHeight() > 128) {
                Bitmap scaled = Bitmap.createScaledBitmap(bmp, 96, 96, true);
                if (scaled != bmp) {
                    bmp.recycle();
                }
                return scaled;
            }
            return bmp;
        } catch (Throwable ignored) {
            return null;
        }
    }
}
