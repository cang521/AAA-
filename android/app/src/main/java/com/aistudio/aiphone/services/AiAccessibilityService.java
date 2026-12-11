package com.aistudio.aiphone.services;

import android.accessibilityservice.AccessibilityService;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.ColorSpace;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.Display;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.inputmethod.InputMethodInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.TextView;

import androidx.annotation.NonNull;

import com.aistudio.aiphone.applock.AppLockOverlayController;
import com.aistudio.aiphone.screen.ScreenSensitivityDetector;
import com.aistudio.aiphone.screen.ScreenViewErrorCodes;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * AiAccessibilityService
 * Real Android AccessibilityService implementation for AI Phone.
 *
 * Responsibilities:
 * - Track real foreground window package transitions (throttled to avoid transient flicker)
 * - Perform real system-level HOME navigation via GLOBAL_ACTION_HOME
 * - Capture a SINGLE non-continuous screen frame via Android 11+ AccessibilityService.takeScreenshot()
 *   with strict memory cleanup (HardwareBuffer closed immediately, Bitmaps recycled in finally, zero disk writes)
 * - Show compact TYPE_ACCESSIBILITY_OVERLAY fallback notice banner only when OS notification is blocked
 */
public class AiAccessibilityService extends AccessibilityService {
    public interface ForegroundChangeListener {
        void onForegroundPackageChanged(String packageName, long timestampMs);
    }

    public static final class SingleCaptureResult {
        public final boolean success;
        public final byte[] jpegBytes;
        public final int width;
        public final int height;
        public final String errorCode;
        public final String errorMessage;
        public final String foregroundPackage;

        private SingleCaptureResult(
            boolean success,
            byte[] jpegBytes,
            int width,
            int height,
            String errorCode,
            String errorMessage,
            String foregroundPackage
        ) {
            this.success = success;
            this.jpegBytes = jpegBytes;
            this.width = width;
            this.height = height;
            this.errorCode = errorCode;
            this.errorMessage = errorMessage;
            this.foregroundPackage = foregroundPackage != null ? foregroundPackage : "";
        }

        public static SingleCaptureResult ok(byte[] jpegBytes, int width, int height, String foregroundPackage) {
            return new SingleCaptureResult(true, jpegBytes, width, height, null, null, foregroundPackage);
        }

        public static SingleCaptureResult error(String errorCode, String errorMessage, String foregroundPackage) {
            return new SingleCaptureResult(false, null, 0, 0, errorCode, errorMessage, foregroundPackage);
        }
    }

    public interface SingleCaptureCallback {
        void onResult(SingleCaptureResult result);
    }

    private static final String TAG = "AiAccessibilityService";
    private static final long MIN_EVENT_INTERVAL_MS = 400L;
    private static final long SCREENSHOT_TIMEOUT_MS = 8_000L;
    private static final int MAX_SCREENSHOT_LONGEST_EDGE = 1080;
    private static final int SCREENSHOT_JPEG_QUALITY = 75;

    private static volatile boolean isServiceRunning = false;
    private static volatile AiAccessibilityService activeInstance = null;
    private static volatile String latestForegroundPackage = "";
    private static volatile long latestForegroundChangedAt = 0L;
    private static volatile long lastRawEventAt = 0L;

    private static final AtomicBoolean screenshotInFlight = new AtomicBoolean(false);
    private static final ExecutorService screenshotExecutor = Executors.newSingleThreadExecutor();
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static final Set<ForegroundChangeListener> listeners = new CopyOnWriteArraySet<>();

    private final Set<String> cachedImePackages = new HashSet<>();
    private long lastImeRefreshAt = 0L;

    private final Object overlayLock = new Object();
    private View activeNoticeOverlayView = null;
    private Runnable activeNoticeDismissTask = null;

    public static boolean isRunning() {
        return isServiceRunning && activeInstance != null;
    }

    public static AiAccessibilityService getInstance() {
        return activeInstance;
    }

    public static String getLatestForegroundPackage() {
        return latestForegroundPackage != null ? latestForegroundPackage : "";
    }

    public static long getLatestForegroundChangedAt() {
        return latestForegroundChangedAt;
    }

    public static void addForegroundChangeListener(ForegroundChangeListener listener) {
        if (listener != null) {
            listeners.add(listener);
        }
    }

    public static void removeForegroundChangeListener(ForegroundChangeListener listener) {
        if (listener != null) {
            listeners.remove(listener);
        }
    }

    /**
     * Clean up any accidental temporary screenshot cache artifacts on startup or shutdown.
     * Normal screen viewing NEVER writes screenshots to disk; this is defense-in-depth cleanup.
     */
    public static void cleanupEphemeralScreenCache(Context context) {
        if (context == null) return;
        try {
            File[] dirs = new File[] {
                new File(context.getCacheDir(), "screen_ephemeral"),
                new File(context.getFilesDir(), "screen_ephemeral")
            };
            for (File dir : dirs) {
                if (dir.exists() && dir.isDirectory()) {
                    File[] children = dir.listFiles();
                    if (children != null) {
                        for (File f : children) {
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                        }
                    }
                    //noinspection ResultOfMethodCallIgnored
                    dir.delete();
                }
            }
            File cacheDir = context.getCacheDir();
            if (cacheDir != null && cacheDir.isDirectory()) {
                File[] cacheFiles = cacheDir.listFiles();
                if (cacheFiles != null) {
                    for (File f : cacheFiles) {
                        String n = f.getName();
                        if (n.startsWith("screen_view_tmp_") || n.startsWith("screen_cap_")) {
                            //noinspection ResultOfMethodCallIgnored
                            f.delete();
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
        }
    }

    /**
     * Real OS-level Home navigation using AccessibilityService.GLOBAL_ACTION_HOME.
     */
    public static boolean performHomeGlobalAction() {
        AiAccessibilityService svc = activeInstance;
        if (svc == null || !isServiceRunning) {
            return false;
        }
        try {
            return svc.performGlobalAction(GLOBAL_ACTION_HOME);
        } catch (Throwable t) {
            Log.w(TAG, "performHomeGlobalAction failed: " + t.getClass().getSimpleName());
            return false;
        }
    }

    /**
     * Blocking convenience wrapper for native background coordinator / Capacitor plugin threads.
     */
    public static SingleCaptureResult captureSingleFrameBlocking(long timeoutMs) {
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicReference<SingleCaptureResult> ref = new AtomicReference<>();
        captureSingleFrameAsync(result -> {
            ref.set(result);
            latch.countDown();
        });
        try {
            if (!latch.await(Math.max(2_000L, timeoutMs), TimeUnit.MILLISECONDS)) {
                screenshotInFlight.set(false);
                return SingleCaptureResult.error(
                    ScreenViewErrorCodes.SCREENSHOT_TIMEOUT,
                    ScreenViewErrorCodes.describe(ScreenViewErrorCodes.SCREENSHOT_TIMEOUT),
                    getLatestForegroundPackage()
                );
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            screenshotInFlight.set(false);
            return SingleCaptureResult.error(
                ScreenViewErrorCodes.CAPTURE_FAILED,
                "截图等待被中断",
                getLatestForegroundPackage()
            );
        }
        SingleCaptureResult res = ref.get();
        return res != null
            ? res
            : SingleCaptureResult.error(
                ScreenViewErrorCodes.CAPTURE_FAILED,
                ScreenViewErrorCodes.describe(ScreenViewErrorCodes.CAPTURE_FAILED),
                getLatestForegroundPackage()
            );
    }

    /**
     * Captures ONE single screen frame in memory via Android 11+ AccessibilityService.takeScreenshot().
     * No continuous capture, no disk persistence, immediate HardwareBuffer + Bitmap cleanup.
     */
    public static void captureSingleFrameAsync(@NonNull SingleCaptureCallback callback) {
        final AiAccessibilityService svc = activeInstance;
        final String currentPkg = getLatestForegroundPackage();

        if (svc == null || !isServiceRunning) {
            callback.onResult(SingleCaptureResult.error(
                ScreenViewErrorCodes.ACCESSIBILITY_DISABLED,
                ScreenViewErrorCodes.describe(ScreenViewErrorCodes.ACCESSIBILITY_DISABLED),
                currentPkg
            ));
            return;
        }

        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            callback.onResult(SingleCaptureResult.error(
                ScreenViewErrorCodes.UNSUPPORTED_ANDROID_VERSION,
                ScreenViewErrorCodes.describe(ScreenViewErrorCodes.UNSUPPORTED_ANDROID_VERSION),
                currentPkg
            ));
            return;
        }

        if (!screenshotInFlight.compareAndSet(false, true)) {
            callback.onResult(SingleCaptureResult.error(
                ScreenViewErrorCodes.SCREENSHOT_BUSY,
                ScreenViewErrorCodes.describe(ScreenViewErrorCodes.SCREENSHOT_BUSY),
                currentPkg
            ));
            return;
        }

        final AtomicBoolean completed = new AtomicBoolean(false);
        final Runnable timeoutTask = () -> {
            if (completed.compareAndSet(false, true)) {
                screenshotInFlight.set(false);
                callback.onResult(SingleCaptureResult.error(
                    ScreenViewErrorCodes.SCREENSHOT_TIMEOUT,
                    ScreenViewErrorCodes.describe(ScreenViewErrorCodes.SCREENSHOT_TIMEOUT),
                    currentPkg
                ));
            }
        };

        try {
            // Check screen off / lock screen / password / banking / secure node BEFORE requesting screenshot
            ScreenSensitivityDetector.CheckResult sensCheck =
                ScreenSensitivityDetector.checkBeforeCapture(svc, currentPkg);
            if (!sensCheck.safe) {
                if (completed.compareAndSet(false, true)) {
                    screenshotInFlight.set(false);
                    String code = sensCheck.errorCode != null
                        ? sensCheck.errorCode
                        : ScreenViewErrorCodes.SECURE_WINDOW;
                    String msg = (sensCheck.detail != null && !sensCheck.detail.isEmpty())
                        ? sensCheck.detail
                        : ScreenViewErrorCodes.describe(code);
                    callback.onResult(SingleCaptureResult.error(code, msg, sensCheck.foregroundPackage));
                }
                return;
            }

            final String resolvedPkg = !sensCheck.foregroundPackage.isEmpty()
                ? sensCheck.foregroundPackage
                : currentPkg;

            mainHandler.postDelayed(timeoutTask, SCREENSHOT_TIMEOUT_MS);

            svc.takeScreenshot(
                Display.DEFAULT_DISPLAY,
                screenshotExecutor,
                new TakeScreenshotCallback() {
                    @Override
                    public void onSuccess(@NonNull ScreenshotResult screenshot) {
                        mainHandler.removeCallbacks(timeoutTask);
                        HardwareBuffer hwBuffer = null;
                        Bitmap wrapped = null;
                        Bitmap software = null;
                        Bitmap scaled = null;
                        try {
                            hwBuffer = screenshot.getHardwareBuffer();
                            ColorSpace colorSpace = screenshot.getColorSpace();
                            if (!completed.compareAndSet(false, true)) {
                                // Already timed out; close buffer cleanly in finally and exit
                                return;
                            }
                            if (hwBuffer == null) {
                                callback.onResult(SingleCaptureResult.error(
                                    ScreenViewErrorCodes.CAPTURE_FAILED,
                                    "系统未返回有效的屏幕图像缓冲区",
                                    resolvedPkg
                                ));
                                return;
                            }

                            wrapped = Bitmap.wrapHardwareBuffer(hwBuffer, colorSpace);
                            if (wrapped == null) {
                                callback.onResult(SingleCaptureResult.error(
                                    ScreenViewErrorCodes.CAPTURE_FAILED,
                                    "HardwareBuffer 转换 Bitmap 失败",
                                    resolvedPkg
                                ));
                                return;
                            }

                            software = wrapped.copy(Bitmap.Config.ARGB_8888, false);
                            // Close HardwareBuffer & wrapped bitmap immediately
                            wrapped.recycle();
                            wrapped = null;
                            hwBuffer.close();
                            hwBuffer = null;

                            if (software == null) {
                                callback.onResult(SingleCaptureResult.error(
                                    ScreenViewErrorCodes.CAPTURE_FAILED,
                                    "软件位图拷贝失败",
                                    resolvedPkg
                                ));
                                return;
                            }

                            int origW = software.getWidth();
                            int origH = software.getHeight();
                            Bitmap target = software;
                            int maxDim = Math.max(origW, origH);
                            if (maxDim > MAX_SCREENSHOT_LONGEST_EDGE && maxDim > 0) {
                                float ratio = (float) MAX_SCREENSHOT_LONGEST_EDGE / (float) maxDim;
                                int dstW = Math.max(1, Math.round(origW * ratio));
                                int dstH = Math.max(1, Math.round(origH * ratio));
                                scaled = Bitmap.createScaledBitmap(software, dstW, dstH, true);
                                if (scaled != null) {
                                    target = scaled;
                                }
                            }

                            int outW = target.getWidth();
                            int outH = target.getHeight();
                            ByteArrayOutputStream baos = new ByteArrayOutputStream(64 * 1024);
                            boolean ok = target.compress(Bitmap.CompressFormat.JPEG, SCREENSHOT_JPEG_QUALITY, baos);
                            byte[] bytes = baos.toByteArray();

                            if (!ok || bytes.length == 0) {
                                callback.onResult(SingleCaptureResult.error(
                                    ScreenViewErrorCodes.CAPTURE_FAILED,
                                    "内存 JPEG 压缩失败",
                                    resolvedPkg
                                ));
                                return;
                            }

                            callback.onResult(SingleCaptureResult.ok(bytes, outW, outH, resolvedPkg));
                        } catch (Throwable t) {
                            Log.w(TAG, "takeScreenshot onSuccess error: " + t.getClass().getSimpleName());
                            if (completed.compareAndSet(false, true)) {
                                callback.onResult(SingleCaptureResult.error(
                                    ScreenViewErrorCodes.CAPTURE_FAILED,
                                    ScreenViewErrorCodes.describe(ScreenViewErrorCodes.CAPTURE_FAILED),
                                    resolvedPkg
                                ));
                            }
                        } finally {
                            if (scaled != null && scaled != software && !scaled.isRecycled()) {
                                try {
                                    scaled.recycle();
                                } catch (Throwable ignored) {
                                }
                            }
                            if (software != null && !software.isRecycled()) {
                                try {
                                    software.recycle();
                                } catch (Throwable ignored) {
                                }
                            }
                            if (wrapped != null && !wrapped.isRecycled()) {
                                try {
                                    wrapped.recycle();
                                } catch (Throwable ignored) {
                                }
                            }
                            if (hwBuffer != null) {
                                try {
                                    hwBuffer.close();
                                } catch (Throwable ignored) {
                                }
                            }
                            screenshotInFlight.set(false);
                        }
                    }

                    @Override
                    public void onFailure(int errorCode) {
                        mainHandler.removeCallbacks(timeoutTask);
                        screenshotInFlight.set(false);
                        if (!completed.compareAndSet(false, true)) {
                            return;
                        }
                        String mappedCode = mapScreenshotFailureCode(errorCode);
                        callback.onResult(SingleCaptureResult.error(
                            mappedCode,
                            ScreenViewErrorCodes.describe(mappedCode) + " (code=" + errorCode + ")",
                            resolvedPkg
                        ));
                    }
                }
            );
        } catch (Throwable t) {
            mainHandler.removeCallbacks(timeoutTask);
            screenshotInFlight.set(false);
            if (completed.compareAndSet(false, true)) {
                callback.onResult(SingleCaptureResult.error(
                    ScreenViewErrorCodes.CAPTURE_FAILED,
                    ScreenViewErrorCodes.describe(ScreenViewErrorCodes.CAPTURE_FAILED),
                    currentPkg
                ));
            }
        }
    }

    private static String mapScreenshotFailureCode(int errorCode) {
        if (errorCode == AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW) {
            return ScreenViewErrorCodes.SECURE_WINDOW;
        }
        if (errorCode == AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) {
            return ScreenViewErrorCodes.SCREENSHOT_BUSY;
        }
        if (errorCode == AccessibilityService.ERROR_TAKE_SCREENSHOT_NO_ACCESSIBILITY_ACCESS) {
            return ScreenViewErrorCodes.ACCESSIBILITY_DISABLED;
        }
        if (errorCode == AccessibilityService.ERROR_TAKE_SCREENSHOT_INVALID_DISPLAY
            || errorCode == AccessibilityService.ERROR_TAKE_SCREENSHOT_INVALID_WINDOW) {
            return ScreenViewErrorCodes.CAPTURE_FAILED;
        }
        return ScreenViewErrorCodes.CAPTURE_FAILED;
    }

    /**
     * Compact non-blocking fallback banner rendered via TYPE_ACCESSIBILITY_OVERLAY
     * strictly when OS notification channels / POST_NOTIFICATIONS are unavailable.
     */
    public static boolean showAccessibilityFallbackNotice(final String noticeText, final long durationMs) {
        final AiAccessibilityService svc = activeInstance;
        if (svc == null || !isServiceRunning) {
            return false;
        }
        final CountDownLatch latch = new CountDownLatch(1);
        final AtomicBoolean shown = new AtomicBoolean(false);
        mainHandler.post(() -> {
            try {
                shown.set(svc.showNoticeOverlayInternal(noticeText, durationMs));
            } catch (Throwable t) {
                Log.w(TAG, "showAccessibilityFallbackNotice failed: " + t.getClass().getSimpleName());
                shown.set(false);
            } finally {
                latch.countDown();
            }
        });
        try {
            latch.await(1_500L, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return shown.get();
    }

    public static void cancelAccessibilityFallbackNotice() {
        final AiAccessibilityService svc = activeInstance;
        if (svc == null) return;
        mainHandler.post(svc::removeNoticeOverlayInternal);
    }

    private boolean showNoticeOverlayInternal(String noticeText, long durationMs) {
        WindowManager wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        if (wm == null) return false;

        synchronized (overlayLock) {
            removeNoticeOverlayInternal();

            float density = getResources().getDisplayMetrics().density;
            if (density <= 0f) density = 1f;

            TextView tv = new TextView(this);
            tv.setText(noticeText != null && !noticeText.isEmpty() ? noticeText : "AI 正在偷看你 👀");
            tv.setTextColor(Color.WHITE);
            tv.setTextSize(13f);
            tv.setSingleLine(true);
            int padH = Math.round(16 * density);
            int padV = Math.round(9 * density);
            tv.setPadding(padH, padV, padH, padV);

            GradientDrawable bg = new GradientDrawable();
            bg.setColor(Color.parseColor("#E618181B"));
            bg.setCornerRadius(20 * density);
            bg.setStroke(Math.round(1 * density), Color.parseColor("#66818CF8"));
            tv.setBackground(bg);
            tv.setElevation(8 * density);

            WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                    | WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
                    | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT
            );
            lp.gravity = Gravity.TOP | Gravity.CENTER_HORIZONTAL;
            lp.y = Math.round(40 * density);

            wm.addView(tv, lp);
            activeNoticeOverlayView = tv;

            long safeDuration = Math.max(2_000L, Math.min(8_000L, durationMs));
            activeNoticeDismissTask = this::removeNoticeOverlayInternal;
            mainHandler.postDelayed(activeNoticeDismissTask, safeDuration);
            return true;
        }
    }

    private void removeNoticeOverlayInternal() {
        synchronized (overlayLock) {
            if (activeNoticeDismissTask != null) {
                mainHandler.removeCallbacks(activeNoticeDismissTask);
                activeNoticeDismissTask = null;
            }
            if (activeNoticeOverlayView != null) {
                try {
                    WindowManager wm = (WindowManager) getSystemService(WINDOW_SERVICE);
                    if (wm != null) {
                        wm.removeViewImmediate(activeNoticeOverlayView);
                    }
                } catch (Throwable ignored) {
                }
                activeNoticeOverlayView = null;
            }
        }
    }

    @Override
    public void onServiceConnected() {
        super.onServiceConnected();
        isServiceRunning = true;
        activeInstance = this;
        cleanupEphemeralScreenCache(this);
        refreshImePackagesIfNeeded(true);
        AppLockOverlayController.getInstance(this).attach(this);
        Log.i(TAG, "AiAccessibilityService successfully connected");
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null) return;
        int eventType = event.getEventType();
        if (eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
            && eventType != AccessibilityEvent.TYPE_WINDOWS_CHANGED) {
            return;
        }

        CharSequence pkgSeq = event.getPackageName();
        if (pkgSeq == null) return;
        String pkg = pkgSeq.toString().trim();
        if (pkg.isEmpty()) return;

        // Ignore IME keyboards and non-app transient system UI overlays
        if (isIgnoredTransientPackage(pkg)) {
            return;
        }

        long nowElapsed = SystemClock.elapsedRealtime();
        if (pkg.equals(latestForegroundPackage) && (nowElapsed - lastRawEventAt) < 1500L) {
            return;
        }
        lastRawEventAt = nowElapsed;

        long nowWall = System.currentTimeMillis();
        boolean changed = !pkg.equals(latestForegroundPackage);
        latestForegroundPackage = pkg;
        if (changed || latestForegroundChangedAt <= 0L) {
            latestForegroundChangedAt = nowWall;
        }

        for (ForegroundChangeListener listener : listeners) {
            try {
                listener.onForegroundPackageChanged(pkg, nowWall);
            } catch (Throwable t) {
                Log.w(TAG, "Foreground listener error: " + t.getClass().getSimpleName());
            }
        }
    }

    private boolean isIgnoredTransientPackage(String pkg) {
        if ("com.android.systemui".equals(pkg)
            || "android".equals(pkg)
            || "com.android.permissioncontroller".equals(pkg)
            || "com.google.android.permissioncontroller".equals(pkg)) {
            return true;
        }
        refreshImePackagesIfNeeded(false);
        return cachedImePackages.contains(pkg);
    }

    private void refreshImePackagesIfNeeded(boolean force) {
        long now = SystemClock.elapsedRealtime();
        if (!force && (now - lastImeRefreshAt) < 60_000L) {
            return;
        }
        lastImeRefreshAt = now;
        try {
            InputMethodManager imm = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
            if (imm != null) {
                List<InputMethodInfo> list = imm.getEnabledInputMethodList();
                cachedImePackages.clear();
                if (list != null) {
                    for (InputMethodInfo info : list) {
                        if (info != null && info.getPackageName() != null) {
                            cachedImePackages.add(info.getPackageName());
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    public void onInterrupt() {
        isServiceRunning = false;
        activeInstance = null;
        screenshotInFlight.set(false);
        removeNoticeOverlayInternal();
        AppLockOverlayController.getInstance(this).detach();
        Log.w(TAG, "AiAccessibilityService interrupted");
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        isServiceRunning = false;
        activeInstance = null;
        screenshotInFlight.set(false);
        removeNoticeOverlayInternal();
        cleanupEphemeralScreenCache(this);
        AppLockOverlayController.getInstance(this).detach();
        Log.i(TAG, "AiAccessibilityService destroyed");
    }
}
