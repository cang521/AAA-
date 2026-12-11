package com.aistudio.aiphone.services;

import android.accessibilityservice.AccessibilityService;
import android.content.Context;
import android.os.SystemClock;
import android.util.Log;
import android.view.accessibility.AccessibilityEvent;
import android.view.inputmethod.InputMethodInfo;
import android.view.inputmethod.InputMethodManager;

import com.aistudio.aiphone.applock.AppLockOverlayController;

import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArraySet;

/**
 * AiAccessibilityService
 * Real Android AccessibilityService implementation for AI Phone.
 *
 * Responsibilities:
 * - Track real foreground window package transitions (throttled to avoid transient flicker)
 * - Perform real system-level HOME navigation via GLOBAL_ACTION_HOME
 * - Notify registered in-process listeners (e.g. AppLockOverlayController) of foreground window switches
 */
public class AiAccessibilityService extends AccessibilityService {
    public interface ForegroundChangeListener {
        void onForegroundPackageChanged(String packageName, long timestampMs);
    }

    private static final String TAG = "AiAccessibilityService";
    private static final long MIN_EVENT_INTERVAL_MS = 400L;

    private static volatile boolean isServiceRunning = false;
    private static volatile AiAccessibilityService activeInstance = null;
    private static volatile String latestForegroundPackage = "";
    private static volatile long latestForegroundChangedAt = 0L;
    private static volatile long lastRawEventAt = 0L;

    private static final Set<ForegroundChangeListener> listeners = new CopyOnWriteArraySet<>();

    private final Set<String> cachedImePackages = new HashSet<>();
    private long lastImeRefreshAt = 0L;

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

    @Override
    public void onServiceConnected() {
        super.onServiceConnected();
        isServiceRunning = true;
        activeInstance = this;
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
        if ((nowElapsed - lastRawEventAt) < MIN_EVENT_INTERVAL_MS && !pkg.equals(latestForegroundPackage)) {
            // Still accept fast switches if package actually changed, just update timestamp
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
        AppLockOverlayController.getInstance(this).detach();
        Log.w(TAG, "AiAccessibilityService interrupted");
    }

    @Override
    public void onDestroy() {
        super.onDestroy();
        isServiceRunning = false;
        activeInstance = null;
        AppLockOverlayController.getInstance(this).detach();
        Log.i(TAG, "AiAccessibilityService destroyed");
    }
}
