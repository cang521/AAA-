package com.aistudio.aiphone.services;

import android.accessibilityservice.AccessibilityService;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.ColorSpace;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.hardware.HardwareBuffer;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;
import android.view.Display;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import android.view.inputmethod.InputMethodInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.TextView;

import androidx.annotation.NonNull;

import com.aistudio.aiphone.applock.AppLockOverlayController;
import com.aistudio.aiphone.applock.NativeAppLimitMonitor;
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
    private static volatile long latestForegroundChangedElapsedAt = 0L;
    private static volatile long lastRawEventAt = 0L;

    private static final AtomicBoolean screenshotInFlight = new AtomicBoolean(false);
    private static final ExecutorService screenshotExecutor = Executors.newSingleThreadExecutor();
    private static final Handler mainHandler = new Handler(Looper.getMainLooper());
    private static final Set<ForegroundChangeListener> listeners = new CopyOnWriteArraySet<>();

    private final Set<String> cachedImePackages = new HashSet<>();
    private final Set<String> cachedLauncherPackages = new HashSet<>();
    private volatile String cachedDefaultLauncherPackage = "";
    private long lastImeRefreshAt = 0L;
    private long lastLauncherRefreshAt = 0L;
    private volatile long lastWindowsProbeAt = 0L;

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

    public static long getLatestForegroundChangedElapsedAt() {
        return latestForegroundChangedElapsedAt;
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

    public static String getDefaultLauncherPackage(Context context) {
        AiAccessibilityService svc = activeInstance;
        if (svc != null) {
            svc.refreshLauncherPackagesIfNeeded(false);
            if (svc.cachedDefaultLauncherPackage != null && !svc.cachedDefaultLauncherPackage.isEmpty()) {
                return svc.cachedDefaultLauncherPackage;
            }
        }
        if (context == null) return "";
        try {
            PackageManager pm = context.getPackageManager();
            Intent homeIntent = new Intent(Intent.ACTION_MAIN);
            homeIntent.addCategory(Intent.CATEGORY_HOME);
            ResolveInfo ri = pm.resolveActivity(homeIntent, PackageManager.MATCH_DEFAULT_ONLY);
            if (ri != null && ri.activityInfo != null && ri.activityInfo.packageName != null) {
                return ri.activityInfo.packageName;
            }
        } catch (Throwable ignored) {
        }
        return "";
    }

    public static boolean isLauncherPackage(Context context, String pkg) {
        if (pkg == null || pkg.trim().isEmpty()) return false;
        String target = pkg.trim();
        AiAccessibilityService svc = activeInstance;
        if (svc != null) {
            svc.refreshLauncherPackagesIfNeeded(false);
            if (svc.cachedLauncherPackages.contains(target)) {
                return true;
            }
        }
        if (context == null) return false;
        try {
            PackageManager pm = context.getPackageManager();
            Intent homeIntent = new Intent(Intent.ACTION_MAIN);
            homeIntent.addCategory(Intent.CATEGORY_HOME);
            List<ResolveInfo> list = pm.queryIntentActivities(homeIntent, PackageManager.MATCH_DEFAULT_ONLY);
            if (list != null) {
                for (ResolveInfo ri : list) {
                    if (ri != null && ri.activityInfo != null && target.equals(ri.activityInfo.packageName)) {
                        return true;
                    }
                }
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    public static void markNavigatedToHome(Context context) {
        String launcher = getDefaultLauncherPackage(context);
        markNavigatedToPackage(launcher);
    }

    public static void markNavigatedToPackage(String pkg) {
        String normalized = pkg != null ? pkg.trim() : "";
        long nowWall = System.currentTimeMillis();
        long nowElapsed = SystemClock.elapsedRealtime();
        latestForegroundPackage = normalized;
        latestForegroundChangedAt = nowWall;
        latestForegroundChangedElapsedAt = nowElapsed;
        lastRawEventAt = nowElapsed;
    }

    /**
     * Resolves the real currently visible foreground package using live interactive Accessibility windows
     * (skipping TYPE_ACCESSIBILITY_OVERLAY and TYPE_INPUT_METHOD), detecting opened SystemUI Shade/Recents,
     * Launcher, Settings, or top application window. Returns "" when screen is off, keyguard locked, or service inactive.
     */
    public static String resolveCurrentVisibleAppPackage(Context context) {
        AiAccessibilityService svc = activeInstance;
        if (svc == null || !isServiceRunning) {
            return "";
        }
        return svc.resolveCurrentVisibleAppPackageInternal();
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
     * Deprecated/disabled: AI screen view MUST use real Android OS Notification (ai_screen_view_notice_v2).
     * Never substitute an Accessibility overlay banner. Always returns false.
     */
    public static boolean showAccessibilityFallbackNotice(final String noticeText, final long durationMs) {
        return false;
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
        refreshLauncherPackagesIfNeeded(true);
        AppLockOverlayController.getInstance(this).attach(this);
        NativeAppLimitMonitor.getInstance(this).attach();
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
        String pkg = pkgSeq != null ? pkgSeq.toString().trim() : "";
        CharSequence clsSeq = event.getClassName();
        String clsName = clsSeq != null ? clsSeq.toString().trim() : "";

        // TYPE_WINDOWS_CHANGED often arrives with null packageName when switching to Home/Recents/SystemUI
        if (pkg.isEmpty() && eventType == AccessibilityEvent.TYPE_WINDOWS_CHANGED) {
            long nowProbe = SystemClock.elapsedRealtime();
            if ((nowProbe - lastWindowsProbeAt) < 180L) {
                return;
            }
            lastWindowsProbeAt = nowProbe;
            pkg = resolveCurrentVisibleAppPackageInternal();
        }
        if (pkg.isEmpty()) return;

        // Ignore IME keyboards and strictly non-leaving transient popups (e.g., volume slider/toast),
        // but NEVER ignore SystemUI Notification Shade / Recents / Launcher / PermissionController / Settings.
        if (isIgnoredTransientPackage(pkg, clsName)) {
            return;
        }

        // Prevent flicker loop for our own non-Activity overlay views while NEVER ignoring MainActivity switches
        if (getPackageName().equals(pkg)
            && !isActivityClassName(clsName)
            && AppLockOverlayController.getInstance(this).shouldIgnoreOwnPackageWindowEvent()) {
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
            latestForegroundChangedElapsedAt = nowElapsed;
        }

        for (ForegroundChangeListener listener : listeners) {
            try {
                listener.onForegroundPackageChanged(pkg, nowWall);
            } catch (Throwable t) {
                Log.w(TAG, "Foreground listener error: " + t.getClass().getSimpleName());
            }
        }
    }

    private String resolveCurrentVisibleAppPackageInternal() {
        if (!isScreenInteractiveAndUnlockedInternal()) {
            return "";
        }
        refreshImePackagesIfNeeded(false);
        refreshLauncherPackagesIfNeeded(false);

        int screenHeight = getResources().getDisplayMetrics().heightPixels;
        if (screenHeight <= 0) screenHeight = 1920;

        String topAppPkg = "";
        int topAppLayer = Integer.MIN_VALUE;
        String topSystemPkg = "";
        int topSystemLayer = Integer.MIN_VALUE;

        try {
            List<AccessibilityWindowInfo> windows = getWindows();
            if (windows != null) {
                for (AccessibilityWindowInfo w : windows) {
                    if (w == null) continue;
                    int type = w.getType();
                    if (type == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY
                        || type == AccessibilityWindowInfo.TYPE_INPUT_METHOD
                        || type == AccessibilityWindowInfo.TYPE_SPLIT_SCREEN_DIVIDER) {
                        continue;
                    }

                    String wPkg = "";
                    AccessibilityNodeInfo root = null;
                    try {
                        root = w.getRoot();
                        if (root != null && root.getPackageName() != null) {
                            wPkg = root.getPackageName().toString().trim();
                        }
                    } catch (Throwable ignored) {
                    } finally {
                        if (root != null) {
                            try {
                                root.recycle();
                            } catch (Throwable ignored) {
                            }
                        }
                    }

                    if (wPkg.isEmpty() || cachedImePackages.contains(wPkg)) {
                        continue;
                    }

                    int layer = w.getLayer();
                    if (type == AccessibilityWindowInfo.TYPE_SYSTEM) {
                        Rect bounds = new Rect();
                        w.getBoundsInScreen(bounds);
                        String title = w.getTitle() != null ? w.getTitle().toString() : "";
                        boolean largeCover = bounds.height() > Math.round(screenHeight * 0.35f);
                        boolean interactiveSys = w.isFocused() || w.isActive() || largeCover;
                        if (!interactiveSys) {
                            continue;
                        }
                        if (!largeCover && isIgnoredSystemUiTitle(title)) {
                            continue;
                        }
                        if (layer >= topSystemLayer) {
                            topSystemLayer = layer;
                            topSystemPkg = wPkg;
                        }
                    } else if (type == AccessibilityWindowInfo.TYPE_APPLICATION) {
                        if (layer >= topAppLayer) {
                            topAppLayer = layer;
                            topAppPkg = wPkg;
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
        }

        if (!topSystemPkg.isEmpty() && topSystemLayer >= topAppLayer) {
            return topSystemPkg;
        }
        if (!topAppPkg.isEmpty()) {
            return topAppPkg;
        }

        AccessibilityNodeInfo activeRoot = null;
        try {
            activeRoot = getRootInActiveWindow();
            if (activeRoot != null && activeRoot.getPackageName() != null) {
                String rootPkg = activeRoot.getPackageName().toString().trim();
                if (!rootPkg.isEmpty()
                    && !cachedImePackages.contains(rootPkg)
                    && !(getPackageName().equals(rootPkg)
                        && AppLockOverlayController.getInstance(this).shouldIgnoreOwnPackageWindowEvent())) {
                    return rootPkg;
                }
            }
        } catch (Throwable ignored) {
        } finally {
            if (activeRoot != null) {
                try {
                    activeRoot.recycle();
                } catch (Throwable ignored) {
                }
            }
        }

        return latestForegroundPackage != null ? latestForegroundPackage : "";
    }

    private boolean isScreenInteractiveAndUnlockedInternal() {
        try {
            PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) {
                return false;
            }
            KeyguardManager km = (KeyguardManager) getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) {
                return false;
            }
            return true;
        } catch (Throwable ignored) {
            return true;
        }
    }

    private boolean isActivityClassName(String clsName) {
        if (clsName == null || clsName.isEmpty()) return false;
        String lower = clsName.toLowerCase();
        return lower.contains("activity") || clsName.equals(getPackageName() + ".MainActivity");
    }

    private boolean isIgnoredSystemUiTitle(String title) {
        if (title == null || title.isEmpty()) return false;
        String lower = title.toLowerCase();
        return lower.contains("volume")
            || lower.contains("音量")
            || lower.contains("brightness")
            || lower.contains("亮度")
            || lower.contains("toast");
    }

    private boolean isIgnoredTransientPackage(String pkg, String className) {
        refreshImePackagesIfNeeded(false);
        if (cachedImePackages.contains(pkg)) {
            return true;
        }
        String lowerCls = className != null ? className.toLowerCase() : "";
        if ("com.android.systemui".equals(pkg)) {
            return lowerCls.contains("volumedialog")
                || lowerCls.contains("volumepanel")
                || lowerCls.contains("brightnessdialog")
                || lowerCls.contains("toast")
                || lowerCls.contains("clipboard");
        }
        if ("android".equals(pkg)) {
            return lowerCls.contains("toast");
        }
        return false;
    }

    private void refreshLauncherPackagesIfNeeded(boolean force) {
        long now = SystemClock.elapsedRealtime();
        if (!force && (now - lastLauncherRefreshAt) < 60_000L) {
            return;
        }
        lastLauncherRefreshAt = now;
        try {
            PackageManager pm = getPackageManager();
            Intent homeIntent = new Intent(Intent.ACTION_MAIN);
            homeIntent.addCategory(Intent.CATEGORY_HOME);
            ResolveInfo def = pm.resolveActivity(homeIntent, PackageManager.MATCH_DEFAULT_ONLY);
            if (def != null && def.activityInfo != null && def.activityInfo.packageName != null) {
                cachedDefaultLauncherPackage = def.activityInfo.packageName;
            }
            List<ResolveInfo> list = pm.queryIntentActivities(homeIntent, PackageManager.MATCH_DEFAULT_ONLY);
            synchronized (cachedLauncherPackages) {
                cachedLauncherPackages.clear();
                if (!cachedDefaultLauncherPackage.isEmpty()) {
                    cachedLauncherPackages.add(cachedDefaultLauncherPackage);
                }
                if (list != null) {
                    for (ResolveInfo ri : list) {
                        if (ri != null && ri.activityInfo != null && ri.activityInfo.packageName != null) {
                            cachedLauncherPackages.add(ri.activityInfo.packageName);
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
        }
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
        NativeAppLimitMonitor.getInstance(this).detach();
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
        NativeAppLimitMonitor.getInstance(this).detach();
        AppLockOverlayController.getInstance(this).detach();
        Log.i(TAG, "AiAccessibilityService destroyed");
    }
}
