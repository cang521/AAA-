package com.aistudio.aiphone.media;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.WindowManager;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;

import com.aistudio.aiphone.R;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * ScreenCaptureService
 * Ephemeral Foreground Service (FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
 * that captures EXACTLY ONE screen frame completely in-memory, downscales to <= 1080px,
 * encodes as JPEG Base64, immediately releases VirtualDisplay + MediaProjection,
 * and stops itself without writing anything to disk or gallery.
 */
public class ScreenCaptureService extends Service {
    public interface CaptureCallback {
        void onSuccess(String dataUrl, int width, int height);
        void onFailure(boolean cancelled, String message);
    }

    private static final String TAG = "ScreenCaptureService";
    private static final String CHANNEL_ID = "aiphone_screen_capture";
    private static final int NOTIFICATION_ID = 41088;
    private static final int MAX_DIM_PX = 1080;
    private static final int JPEG_QUALITY = 75;

    public static final String EXTRA_RESULT_CODE = "result_code";
    public static final String EXTRA_RESULT_DATA = "result_data";

    private static volatile CaptureCallback pendingCallback = null;
    private static volatile ScreenCaptureService activeInstance = null;

    public static void setPendingCallback(CaptureCallback callback) {
        pendingCallback = callback;
    }

    public static void forceStopAndRelease(Context context) {
        CaptureCallback cb = pendingCallback;
        pendingCallback = null;
        if (cb != null) {
            try {
                cb.onFailure(true, "已开启「今天别打扰我」，单次屏幕捕获已终止");
            } catch (Throwable ignored) {}
        }
        ScreenCaptureService inst = activeInstance;
        if (inst != null) {
            try {
                inst.frameHandled.set(true);
                inst.cleanupCaptureResources();
                inst.stopForegroundSafe();
            } catch (Throwable ignored) {}
        }
        if (context != null) {
            try {
                context.getApplicationContext().stopService(new Intent(context.getApplicationContext(), ScreenCaptureService.class));
            } catch (Throwable ignored) {}
        }
    }

    public static void deliverCancelled(String message) {
        CaptureCallback cb = pendingCallback;
        pendingCallback = null;
        if (cb != null) {
            cb.onFailure(true, message != null ? message : "已取消单次屏幕查看授权");
        }
    }

    public static void deliverError(String message) {
        CaptureCallback cb = pendingCallback;
        pendingCallback = null;
        if (cb != null) {
            cb.onFailure(false, message != null ? message : "单次屏幕捕获失败");
        }
    }

    private MediaProjection mediaProjection;
    private VirtualDisplay virtualDisplay;
    private ImageReader imageReader;
    private HandlerThread captureThread;
    private Handler captureHandler;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean frameHandled = new AtomicBoolean(false);

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        activeInstance = this;
        startMediaProjectionForeground();

        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(this)) {
            finishCancelled("已开启「今天别打扰我」，已中止屏幕捕获");
            return START_NOT_STICKY;
        }

        if (intent == null) {
            finishWithError("未收到 MediaProjection 授权数据");
            return START_NOT_STICKY;
        }

        final int resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED);
        final Intent resultData = intent.getParcelableExtra(EXTRA_RESULT_DATA);

        if (resultCode != Activity.RESULT_OK || resultData == null) {
            finishCancelled("用户未授予单次屏幕捕获权限");
            return START_NOT_STICKY;
        }

        beginSingleFrameCapture(resultCode, resultData);
        return START_NOT_STICKY;
    }

    private void startMediaProjectionForeground() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null && nm.getNotificationChannel(CHANNEL_ID) == null) {
                NotificationChannel channel = new NotificationChannel(
                    CHANNEL_ID,
                    "单次屏幕识别保护",
                    NotificationManager.IMPORTANCE_LOW
                );
                channel.setDescription("仅在单次查看屏幕瞬间运行，完成后立即自动关闭");
                channel.setSound(null, null);
                channel.enableVibration(false);
                nm.createNotificationChannel(channel);
            }
        }

        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_ai_message)
            .setContentTitle("正在进行单次屏幕画面识别")
            .setContentText("仅截取当前一帧用于识别，完成后立即释放")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .setSilent(true)
            .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void beginSingleFrameCapture(int resultCode, Intent resultData) {
        frameHandled.set(false);
        captureThread = new HandlerThread("AiPhoneSingleFrameCapture");
        captureThread.start();
        captureHandler = new Handler(captureThread.getLooper());

        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (mpm == null) {
                finishWithError("系统不支持 MediaProjectionManager");
                return;
            }

            mediaProjection = mpm.getMediaProjection(resultCode, resultData);
            if (mediaProjection == null) {
                finishWithError("无法创建 MediaProjection 会话");
                return;
            }

            // Required on Android 14+ BEFORE creating VirtualDisplay
            mediaProjection.registerCallback(new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    if (frameHandled.compareAndSet(false, true)) {
                        finishWithError("系统在截屏完成前停止了屏幕投射");
                    } else {
                        cleanupCaptureResources();
                    }
                }
            }, captureHandler);

            DisplayMetrics metrics = new DisplayMetrics();
            WindowManager wm = (WindowManager) getSystemService(Context.WINDOW_SERVICE);
            if (wm != null) {
                wm.getDefaultDisplay().getRealMetrics(metrics);
            } else {
                metrics = getResources().getDisplayMetrics();
            }

            int screenW = Math.max(360, metrics.widthPixels);
            int screenH = Math.max(640, metrics.heightPixels);
            int densityDpi = Math.max(120, metrics.densityDpi);

            // Downscale VirtualDisplay dimensions up front to reduce memory overhead
            float preScale = 1f;
            if (screenW > MAX_DIM_PX || screenH > MAX_DIM_PX) {
                preScale = Math.min((float) MAX_DIM_PX / screenW, (float) MAX_DIM_PX / screenH);
            }
            final int captureW = Math.max(1, Math.round(screenW * preScale));
            final int captureH = Math.max(1, Math.round(screenH * preScale));

            imageReader = ImageReader.newInstance(captureW, captureH, PixelFormat.RGBA_8888, 2);
            imageReader.setOnImageAvailableListener(reader -> {
                if (!frameHandled.compareAndSet(false, true)) {
                    Image extra = null;
                    try {
                        extra = reader.acquireLatestImage();
                    } catch (Throwable ignored) {
                    } finally {
                        if (extra != null) extra.close();
                    }
                    return;
                }

                Image image = null;
                Bitmap rawBitmap = null;
                Bitmap croppedBitmap = null;
                try {
                    image = reader.acquireLatestImage();
                    if (image == null) {
                        frameHandled.set(false);
                        return;
                    }

                    Image.Plane[] planes = image.getPlanes();
                    if (planes == null || planes.length == 0) {
                        finishWithError("未获取到有效屏幕像素数据");
                        return;
                    }

                    ByteBuffer buffer = planes[0].getBuffer();
                    int pixelStride = planes[0].getPixelStride();
                    int rowStride = planes[0].getRowStride();
                    int rowPadding = rowStride - pixelStride * captureW;

                    rawBitmap = Bitmap.createBitmap(
                        captureW + rowPadding / pixelStride,
                        captureH,
                        Bitmap.Config.ARGB_8888
                    );
                    rawBitmap.copyPixelsFromBuffer(buffer);

                    croppedBitmap = Bitmap.createBitmap(rawBitmap, 0, 0, captureW, captureH);
                    if (croppedBitmap != rawBitmap) {
                        rawBitmap.recycle();
                        rawBitmap = null;
                    }

                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    croppedBitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, baos);
                    byte[] jpegBytes = baos.toByteArray();
                    int outW = croppedBitmap.getWidth();
                    int outH = croppedBitmap.getHeight();
                    croppedBitmap.recycle();
                    croppedBitmap = null;

                    String dataUrl = "data:image/jpeg;base64," + Base64.encodeToString(jpegBytes, Base64.NO_WRAP);
                    Log.i(TAG, "Captured single frame strictly in-memory (" + outW + "x" + outH + ", bytes=" + jpegBytes.length + ")");
                    finishSuccess(dataUrl, outW, outH);
                } catch (Throwable t) {
                    Log.e(TAG, "Failed to read single frame", t);
                    finishWithError("读取屏幕画面失败: " + t.getClass().getSimpleName());
                } finally {
                    if (croppedBitmap != null && !croppedBitmap.isRecycled()) {
                        croppedBitmap.recycle();
                    }
                    if (rawBitmap != null && !rawBitmap.isRecycled()) {
                        rawBitmap.recycle();
                    }
                    if (image != null) {
                        try { image.close(); } catch (Throwable ignored) {}
                    }
                }
            }, captureHandler);

            virtualDisplay = mediaProjection.createVirtualDisplay(
                "AiPhoneSingleFrame",
                captureW,
                captureH,
                densityDpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
                imageReader.getSurface(),
                null,
                captureHandler
            );

            // Safety timeout in case system renders zero frames within 8 seconds
            mainHandler.postDelayed(() -> {
                if (frameHandled.compareAndSet(false, true)) {
                    finishWithError("等待屏幕帧超时，请重试");
                }
            }, 8000L);
        } catch (Throwable t) {
            Log.e(TAG, "beginSingleFrameCapture failed", t);
            finishWithError("启动单次屏幕捕获失败: " + t.getMessage());
        }
    }

    private void finishSuccess(String dataUrl, int width, int height) {
        CaptureCallback cb = pendingCallback;
        pendingCallback = null;
        cleanupCaptureResources();
        stopForegroundSafe();
        if (cb != null) {
            mainHandler.post(() -> cb.onSuccess(dataUrl, width, height));
        }
    }

    private void finishCancelled(String msg) {
        CaptureCallback cb = pendingCallback;
        pendingCallback = null;
        cleanupCaptureResources();
        stopForegroundSafe();
        if (cb != null) {
            mainHandler.post(() -> cb.onFailure(true, msg));
        }
    }

    private void finishWithError(String msg) {
        CaptureCallback cb = pendingCallback;
        pendingCallback = null;
        cleanupCaptureResources();
        stopForegroundSafe();
        if (cb != null) {
            mainHandler.post(() -> cb.onFailure(false, msg));
        }
    }

    private void cleanupCaptureResources() {
        try {
            if (imageReader != null) {
                imageReader.setOnImageAvailableListener(null, null);
                imageReader.close();
                imageReader = null;
            }
        } catch (Throwable ignored) {}

        try {
            if (virtualDisplay != null) {
                virtualDisplay.release();
                virtualDisplay = null;
            }
        } catch (Throwable ignored) {}

        try {
            if (mediaProjection != null) {
                mediaProjection.stop();
                mediaProjection = null;
            }
        } catch (Throwable ignored) {}

        try {
            if (captureThread != null) {
                captureThread.quitSafely();
                captureThread = null;
            }
        } catch (Throwable ignored) {}
    }

    private void stopForegroundSafe() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                stopForeground(true);
            }
        } catch (Throwable ignored) {}
        try {
            stopSelf();
        } catch (Throwable ignored) {}
    }

    @Override
    public void onDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        super.onDestroy();
        cleanupCaptureResources();
    }
}
