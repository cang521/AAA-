package com.aistudio.aiphone.proactive;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import com.aistudio.aiphone.MainActivity;

import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Android Foreground Service for continuous background AI care & proactive evaluation.
 *
 * Lifecycle guarantees:
 * - Uses FOREGROUND_SERVICE_TYPE_DATA_SYNC with a silent low-importance notification.
 * - Initial delay is 15 minutes so opening/starting the service NEVER triggers immediate API billing.
 * - Every evaluation tick invokes ProactiveNativeExecutor.runBackgroundInspection with strict
 *   12-step Gate + background_ai_decision + context_care permission enforcement.
 */
public class AiBackgroundEvaluationService extends Service {
    private static final String TAG = "AiBgEvalService";
    public static final String ACTION_START = "com.aistudio.aiphone.ACTION_START_BG_EVAL";
    public static final String ACTION_STOP = "com.aistudio.aiphone.ACTION_STOP_BG_EVAL";
    private static final String CHANNEL_ID = "aiphone_bg_eval_channel";
    private static final int NOTIFICATION_ID = 41002;
    private static final long EVALUATION_INTERVAL_MINUTES = 15L;

    private static final AtomicBoolean RUNNING = new AtomicBoolean(false);
    private static final AtomicLong LAST_HEARTBEAT_AT = new AtomicLong(0L);

    private ScheduledExecutorService scheduler;
    private ScheduledFuture<?> scheduledTask;

    public static boolean isRunning() {
        return RUNNING.get();
    }

    public static long getLastHeartbeatAt() {
        return LAST_HEARTBEAT_AT.get();
    }

    public static void startService(Context context) {
        if (context == null) return;
        Context appCtx = context.getApplicationContext();
        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(appCtx)) {
            stopService(appCtx);
            return;
        }
        Intent intent = new Intent(appCtx, AiBackgroundEvaluationService.class);
        intent.setAction(ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            appCtx.startForegroundService(intent);
        } else {
            appCtx.startService(intent);
        }
    }

    public static void stopService(Context context) {
        if (context == null) return;
        Context appCtx = context.getApplicationContext();
        Intent intent = new Intent(appCtx, AiBackgroundEvaluationService.class);
        intent.setAction(ACTION_STOP);
        appCtx.stopService(intent);
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannel();
        RUNNING.set(true);
        LAST_HEARTBEAT_AT.set(System.currentTimeMillis());
        scheduler = Executors.newSingleThreadScheduledExecutor();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if ((intent != null && ACTION_STOP.equals(intent.getAction()))
            || com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(this)) {
            stopForegroundCompat();
            stopSelf();
            return START_NOT_STICKY;
        }

        startForegroundCompat();
        schedulePeriodicEvaluation();
        return START_STICKY;
    }

    private void startForegroundCompat() {
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
            );
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void stopForegroundCompat() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
    }

    private void schedulePeriodicEvaluation() {
        if (scheduler == null || scheduler.isShutdown()) {
            scheduler = Executors.newSingleThreadScheduledExecutor();
        }
        if (scheduledTask != null && !scheduledTask.isCancelled()) {
            return;
        }
        scheduledTask = scheduler.scheduleAtFixedRate(
            () -> {
                try {
                    if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(getApplicationContext())) {
                        stopForegroundCompat();
                        stopSelf();
                        return;
                    }
                    LAST_HEARTBEAT_AT.set(System.currentTimeMillis());
                    ProactiveNativeExecutor.runBackgroundInspection(
                        getApplicationContext(),
                        "android_service",
                        null,
                        null
                    );
                } catch (Throwable t) {
                    Log.w(TAG, "Background evaluation tick error: " + t.getClass().getSimpleName());
                }
            },
            EVALUATION_INTERVAL_MINUTES,
            EVALUATION_INTERVAL_MINUTES,
            TimeUnit.MINUTES
        );
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "AI 后台评估与定时守护",
                    NotificationManager.IMPORTANCE_MIN
                );
                ch.setDescription("维持小手机后台主动关怀评估与定时唤醒守护运行");
                ch.setShowBadge(false);
                ch.enableVibration(false);
                ch.setSound(null, null);
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildNotification() {
        Intent launchIntent = new Intent(this, MainActivity.class);
        launchIntent.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent pi = PendingIntent.getActivity(this, 41002, launchIntent, piFlags);

        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle("小手机后台评估守护中")
            .setContentText("仅在本地条件与权限均允许时才会评估主动关怀")
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setOngoing(true)
            .setSilent(true)
            .setContentIntent(pi)
            .build();
    }

    @Override
    public void onDestroy() {
        RUNNING.set(false);
        if (scheduledTask != null) {
            scheduledTask.cancel(true);
            scheduledTask = null;
        }
        if (scheduler != null) {
            scheduler.shutdownNow();
            scheduler = null;
        }
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
