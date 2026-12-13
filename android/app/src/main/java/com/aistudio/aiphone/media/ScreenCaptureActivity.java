package com.aistudio.aiphone.media;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Bundle;
import android.util.Log;
import androidx.core.content.ContextCompat;

/**
 * ScreenCaptureActivity
 * Translucent Activity that requests a one-time MediaProjection user consent dialog,
 * immediately hands the token to ScreenCaptureService (FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION),
 * and finishes cleanly with zero UI residue.
 */
public class ScreenCaptureActivity extends Activity {
    private static final String TAG = "ScreenCaptureActivity";
    private static final int REQUEST_MEDIA_PROJECTION = 59102;
    private static volatile java.lang.ref.WeakReference<ScreenCaptureActivity> activeRef = null;
    private boolean handledResult = false;

    public static void finishActiveIfAny() {
        java.lang.ref.WeakReference<ScreenCaptureActivity> ref = activeRef;
        if (ref != null) {
            ScreenCaptureActivity act = ref.get();
            if (act != null && !act.isFinishing()) {
                act.runOnUiThread(() -> {
                    if (!act.isFinishing()) {
                        act.handledResult = true;
                        act.finishQuietly();
                    }
                });
            }
        }
    }

    public static void startCapture(Context context, ScreenCaptureService.CaptureCallback callback) {
        if (context == null) {
            if (callback != null) {
                callback.onFailure(false, "Context 不可用");
            }
            return;
        }
        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(context)) {
            if (callback != null) {
                callback.onFailure(true, "已开启「今天别打扰我」，已暂停屏幕捕获");
            }
            return;
        }
        ScreenCaptureService.setPendingCallback(callback);
        Intent intent = new Intent(context, ScreenCaptureActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_NO_ANIMATION);
        context.startActivity(intent);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        activeRef = new java.lang.ref.WeakReference<>(this);
        overridePendingTransition(0, 0);

        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(this)) {
            handledResult = true;
            ScreenCaptureService.deliverCancelled("已开启「今天别打扰我」，已取消屏幕捕获");
            finishQuietly();
            return;
        }

        try {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
            if (mpm == null) {
                handledResult = true;
                ScreenCaptureService.deliverError("当前设备不支持屏幕捕获 (MediaProjectionManager 不可用)");
                finishQuietly();
                return;
            }
            Intent captureIntent = mpm.createScreenCaptureIntent();
            startActivityForResult(captureIntent, REQUEST_MEDIA_PROJECTION);
        } catch (Throwable t) {
            Log.e(TAG, "Failed to request MediaProjection consent", t);
            handledResult = true;
            ScreenCaptureService.deliverError("无法调起系统录屏授权弹窗: " + t.getMessage());
            finishQuietly();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode != REQUEST_MEDIA_PROJECTION) {
            return;
        }

        handledResult = true;
        if (resultCode != Activity.RESULT_OK || data == null) {
            ScreenCaptureService.deliverCancelled("用户取消或拒绝了单次屏幕查看授权");
            finishQuietly();
            return;
        }

        try {
            Intent serviceIntent = new Intent(this, ScreenCaptureService.class);
            serviceIntent.putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, resultCode);
            serviceIntent.putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, data);
            ContextCompat.startForegroundService(this, serviceIntent);
        } catch (Throwable t) {
            Log.e(TAG, "Failed to start ScreenCaptureService", t);
            ScreenCaptureService.deliverError("无法启动单帧屏幕捕获前台服务: " + t.getMessage());
        } finally {
            finishQuietly();
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        java.lang.ref.WeakReference<ScreenCaptureActivity> ref = activeRef;
        if (ref != null && ref.get() == this) {
            activeRef = null;
        }
        if (!handledResult && isFinishing()) {
            ScreenCaptureService.deliverCancelled("屏幕捕获授权窗口已关闭");
        }
    }

    private void finishQuietly() {
        finish();
        overridePendingTransition(0, 0);
    }
}
