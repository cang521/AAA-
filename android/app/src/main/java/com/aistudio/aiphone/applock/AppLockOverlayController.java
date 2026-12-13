package com.aistudio.aiphone.applock;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.app.KeyguardManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapShader;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.InputType;
import android.util.Base64;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import com.aistudio.aiphone.MainActivity;
import com.aistudio.aiphone.plugins.AndroidPermissionBridge;
import com.aistudio.aiphone.services.AiAccessibilityService;

import org.json.JSONObject;

import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * AppLockOverlayController
 * Manages the 100% opaque full-screen Android timed app-lock overlay (strictly separate from desktop floating_bubble).
 *
 * Design & Anti-Flicker Guarantees:
 * - Single production full-screen overlay shared by real enforcement and manual lock/unlock animation checks.
 * - Real lock content layer (status badge, app title, countdown, admin, persona reason, chat/home actions) +
 *   centered vector animation layer (LockAnimationView + final "已上锁"/"已解锁" text).
 * - TYPE_ACCESSIBILITY_OVERLAY primary (TYPE_APPLICATION_OVERLAY fallback), MATCH_PARENT x MATCH_PARENT.
 * - Absorbs all touches and BACK/RECENTS keys across the full screen.
 * - introPlayed persisted on completion so re-entering a locked app restores cleanly in ~250ms without replay.
 */
public final class AppLockOverlayController implements AiAccessibilityService.ForegroundChangeListener {
    private static final String TAG = "AppLockOverlayCtrl";

    private static final int RED_TEXT_LIGHT = Color.parseColor("#D94F4F");
    private static final int RED_TEXT_DARK = Color.parseColor("#EF6464");
    private static final int RED_PRIMARY = Color.parseColor("#E85D5D");
    private static final int RED_PILL_BG_LIGHT = Color.parseColor("#FFF5F5");
    private static final int RED_PILL_BG_DARK = Color.parseColor("#241216");
    private static final int RED_PILL_STROKE_LIGHT = Color.parseColor("#F5C2C2");
    private static final int RED_PILL_STROKE_DARK = Color.parseColor("#5C262A");

    private static final int BLUE_TEXT_LIGHT = Color.parseColor("#399BD6");
    private static final int BLUE_TEXT_DARK = Color.parseColor("#4DAFE8");

    private static volatile AppLockOverlayController instance;

    private final Context appContext;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private WindowManager activeWindowManager;
    private FrameLayout overlayRootView;
    private LinearLayout realContentLayer;
    private FrameLayout animOverlayLayer;
    private LinearLayout animOverlayBox;
    private LockAnimationView centerLockAnimView;
    private TextView centerStatusView;
    private TextView badgeTextView;
    private TextView countdownView;

    private String currentLockId = "";
    private String currentLockedPackage = "";
    private String currentAiId = "";
    private long currentLockEndTime = 0L;
    private boolean currentIsVisualTest = false;
    private boolean currentIsDark = false;

    private static final long FOREGROUND_WATCHDOG_INTERVAL_MS = 350L;
    private static final long NON_TARGET_BACKSTOP_MS = 900L;
    private static final long VISUAL_TEST_MAX_LIFETIME_MS = 12_000L;

    // Explicit anti-flicker & state-machine flags
    private volatile boolean isLockOverlayShowing = false;
    private volatile String lockedTargetPackage = "";
    private volatile String lastRealForegroundPackage = "";
    private volatile boolean mainActivityActuallyForeground = false;
    private volatile long navigationAuthorizedUntilElapsedMs = 0L;
    private volatile long overlayInternalWindowEventUntilElapsedMs = 0L;
    private volatile long lastConfirmedOnTargetElapsedMs = 0L;
    private volatile long overlayShownElapsedMs = 0L;
    private volatile String overlayLifecycleState = "IDLE"; // IDLE | LOCKING | LOCKED | UNLOCKING
    private volatile String activeWindowTypeLabel = "NONE";
    private volatile boolean isLockIntroAnimating = false;
    private volatile boolean isUnlockAnimating = false;
    private volatile boolean pendingUnlockRemovalAuthorized = false;
    private String pendingUnlockRemovalLockId = "";
    private String pendingUnlockRemovalPkg = "";
    private boolean isAttached = false;

    private final Runnable testAutoDismissRunnable = new Runnable() {
        @Override
        public void run() {
            if (!currentIsVisualTest || overlayRootView == null || isUnlockAnimating) {
                return;
            }
            final FrameLayout rootRef = overlayRootView;
            rootRef.animate()
                .alpha(0f)
                .setDuration(300L)
                .setListener(new AnimatorListenerAdapter() {
                    @Override
                    public void onAnimationEnd(Animator animation) {
                        if (overlayRootView == rootRef) {
                            dismissOverlayImmediate(false);
                        }
                    }
                })
                .start();
        }
    };

    private final BroadcastReceiver screenStateReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null || intent.getAction() == null) return;
            String action = intent.getAction();
            if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                mainHandler.post(() -> dismissOverlayImmediate(true));
            } else if (Intent.ACTION_SCREEN_ON.equals(action) || Intent.ACTION_USER_PRESENT.equals(action)) {
                recheckNow();
            }
        }
    };

    private final Runnable foregroundWatchdogRunnable = new Runnable() {
        @Override
        public void run() {
            try {
                if (!isLockOverlayShowing || overlayRootView == null) {
                    return;
                }
                if (!isScreenInteractiveAndUnlocked()) {
                    dismissOverlayImmediate(true);
                    return;
                }
                long nowElapsed = SystemClock.elapsedRealtime();
                if (currentIsVisualTest) {
                    if ((nowElapsed - overlayShownElapsedMs) > VISUAL_TEST_MAX_LIFETIME_MS
                        || !mainActivityActuallyForeground) {
                        dismissOverlayImmediate(true);
                        return;
                    }
                    String liveFg = resolveVerifiedForegroundPackage();
                    if (!liveFg.isEmpty() && !appContext.getPackageName().equals(liveFg)) {
                        dismissOverlayImmediate(true);
                        return;
                    }
                    mainHandler.postDelayed(this, FOREGROUND_WATCHDOG_INTERVAL_MS);
                    return;
                }

                if (!AiAccessibilityService.isRunning()
                    || mainActivityActuallyForeground
                    || nowElapsed < navigationAuthorizedUntilElapsedMs
                    || (!currentIsVisualTest && com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(appContext))) {
                    dismissOverlayImmediate(true);
                    return;
                }

                if (!isUnlockAnimating) {
                    JSONObject activeLock = AppLockStore.getActiveLockForPackage(
                        appContext, currentLockedPackage, System.currentTimeMillis());
                    if (activeLock == null) {
                        dismissOverlayImmediate(true);
                        return;
                    }
                }

                String liveFg = resolveVerifiedForegroundPackage();
                if (!currentLockedPackage.isEmpty() && currentLockedPackage.equals(liveFg)) {
                    lastConfirmedOnTargetElapsedMs = nowElapsed;
                } else if (!liveFg.isEmpty()) {
                    dismissOverlayImmediate(true);
                    return;
                } else if ((nowElapsed - lastConfirmedOnTargetElapsedMs) >= NON_TARGET_BACKSTOP_MS) {
                    dismissOverlayImmediate(true);
                    return;
                }

                mainHandler.postDelayed(this, FOREGROUND_WATCHDOG_INTERVAL_MS);
            } catch (Throwable t) {
                Log.w(TAG, "foregroundWatchdog fail-open dismiss", t);
                dismissOverlayImmediate(true);
            }
        }
    };

    private final Runnable countdownTicker = new Runnable() {
        @Override
        public void run() {
            if (overlayRootView == null || isUnlockAnimating) {
                return;
            }
            long remainingMs = currentLockEndTime - System.currentTimeMillis();
            if (remainingMs <= 0L) {
                startUnlockSequence(currentLockId, currentLockedPackage);
                return;
            }
            if (countdownView != null) {
                countdownView.setText("剩余时间 " + formatMmSs(remainingMs));
            }
            mainHandler.postDelayed(this, 1000L);
        }
    };

    private AppLockOverlayController(Context context) {
        this.appContext = context.getApplicationContext();
    }

    public static AppLockOverlayController getInstance(Context context) {
        if (instance == null) {
            synchronized (AppLockOverlayController.class) {
                if (instance == null) {
                    instance = new AppLockOverlayController(context);
                }
            }
        }
        return instance;
    }

    public synchronized void attach(Context serviceOrAppContext) {
        if (!AppLockStore.isEnforcementEnabled()) {
            AppLockStore.clearAllActiveLocks(appContext);
            mainHandler.post(() -> dismissOverlayImmediate(true));
            return;
        }
        if (!isAttached) {
            AiAccessibilityService.addForegroundChangeListener(this);
            try {
                IntentFilter filter = new IntentFilter();
                filter.addAction(Intent.ACTION_SCREEN_OFF);
                filter.addAction(Intent.ACTION_SCREEN_ON);
                filter.addAction(Intent.ACTION_USER_PRESENT);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    appContext.registerReceiver(screenStateReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
                } else {
                    appContext.registerReceiver(screenStateReceiver, filter);
                }
            } catch (Throwable t) {
                Log.w(TAG, "registerReceiver screenState failed: " + t.getMessage());
            }
            isAttached = true;
        }
        recheckNow();
    }

    public synchronized void detach() {
        AiAccessibilityService.removeForegroundChangeListener(this);
        if (isAttached) {
            try {
                appContext.unregisterReceiver(screenStateReceiver);
            } catch (Throwable ignored) {}
            isAttached = false;
        }
        mainHandler.post(() -> dismissOverlayImmediate(true));
    }

    public void onMainActivityResumed() {
        mainActivityActuallyForeground = true;
        mainHandler.post(() -> {
            if (isLockOverlayShowing && !currentIsVisualTest) {
                dismissOverlayImmediate(true);
            }
        });
    }

    public void onMainActivityPaused() {
        mainActivityActuallyForeground = false;
        if (currentIsVisualTest && isLockOverlayShowing) {
            mainHandler.post(() -> {
                if (currentIsVisualTest && !mainActivityActuallyForeground) {
                    dismissOverlayImmediate(true);
                }
            });
        }
    }

    public void onMainActivityDestroyed() {
        mainActivityActuallyForeground = false;
        if (isLockOverlayShowing) {
            mainHandler.post(() -> dismissOverlayImmediate(true));
        }
    }

    public boolean isMainActivityActuallyForeground() {
        return mainActivityActuallyForeground;
    }

    /**
     * Guard called by AiAccessibilityService & NativeAppLimitMonitor so overlay window creation
     * does NOT get treated as a switch to our own AI Phone app (preventing flicker loops).
     */
    public boolean shouldIgnoreOwnPackageWindowEvent() {
        if (mainActivityActuallyForeground || currentIsVisualTest || !AiAccessibilityService.isRunning()) {
            return false;
        }
        long nowElapsed = SystemClock.elapsedRealtime();
        if (nowElapsed < navigationAuthorizedUntilElapsedMs) {
            return false;
        }
        return isLockOverlayShowing || nowElapsed < overlayInternalWindowEventUntilElapsedMs;
    }

    @Override
    public void onForegroundPackageChanged(String packageName, long timestampMs) {
        mainHandler.post(() -> evaluateForegroundPackage(packageName));
    }

    public void recheckNow() {
        mainHandler.post(() -> {
            String livePkg = resolveVerifiedForegroundPackage();
            if (livePkg.isEmpty()) {
                livePkg = NativeAppLimitMonitor.getInstance(appContext).resolveCurrentForegroundPackage();
            }
            evaluateForegroundPackage(livePkg);
        });
    }

    public boolean canDisplayOverlayNow() {
        if (!AppLockStore.isEnforcementEnabled()) {
            return false;
        }
        if (AiAccessibilityService.isRunning() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP_MR1) {
            return true;
        }
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(appContext);
    }

    public boolean isShowingOverlay() {
        return isLockOverlayShowing && overlayRootView != null;
    }

    public String getCurrentLockedPackage() {
        return currentLockedPackage;
    }

    public String getOverlayLifecycleState() {
        return overlayLifecycleState;
    }

    public String getActiveWindowTypeLabel() {
        return activeWindowTypeLabel;
    }

    public boolean isLockAnimationRunning() {
        return isLockIntroAnimating;
    }

    public boolean isUnlockAnimationRunning() {
        return isUnlockAnimating;
    }

    public String getLastRealForegroundPackage() {
        return lastRealForegroundPackage;
    }

    /**
     * Runs a lock or unlock animation directly on the production full-screen overlay
     * and auto-dismisses cleanly on completion without leaving any test UI.
     */
    public void showVisualTestOverlay(JSONObject testLockObj) {
        if (!AppLockStore.isEnforcementEnabled()) {
            AppLockStore.clearAllActiveLocks(appContext);
            mainHandler.post(() -> dismissOverlayImmediate(true));
            return;
        }
        if (testLockObj == null) return;
        mainHandler.post(() -> {
            try {
                testLockObj.put("isVisualTest", true);
            } catch (Exception ignored) {}
            showOverlayForLock(testLockObj, true);
        });
    }

    public void triggerEarlyUnlockWithAnimation(String lockId) {
        mainHandler.post(() -> {
            if (overlayRootView != null && (lockId == null || lockId.isEmpty() || lockId.equals(currentLockId))) {
                startUnlockSequence(currentLockId, currentLockedPackage);
            } else if (lockId != null && !lockId.isEmpty()) {
                AppLockStore.removeActiveLockById(appContext, lockId);
            }
        });
    }

    public void forceDismissForMasterPause() {
        Runnable task = () -> dismissOverlayImmediate(true);
        if (Looper.myLooper() == Looper.getMainLooper()) {
            task.run();
        } else {
            mainHandler.post(task);
        }
    }

    private boolean isScreenInteractiveAndUnlocked() {
        try {
            PowerManager pm = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
            if (pm != null && !pm.isInteractive()) {
                return false;
            }
            KeyguardManager km = (KeyguardManager) appContext.getSystemService(Context.KEYGUARD_SERVICE);
            if (km != null && km.isKeyguardLocked()) {
                return false;
            }
            return true;
        } catch (Throwable ignored) {
            return true;
        }
    }

    private boolean isForbiddenOverlayContextPackage(String pkg) {
        if (pkg == null || pkg.trim().isEmpty()) {
            return true;
        }
        String p = pkg.trim();
        if (appContext.getPackageName().equals(p)
            || "com.android.systemui".equals(p)
            || "android".equals(p)
            || "com.android.settings".equals(p)
            || "com.android.permissioncontroller".equals(p)
            || "com.google.android.permissioncontroller".equals(p)) {
            return true;
        }
        return AiAccessibilityService.isLauncherPackage(appContext, p);
    }

    private String resolveVerifiedForegroundPackage() {
        if (!isScreenInteractiveAndUnlocked() || !AiAccessibilityService.isRunning()) {
            return "";
        }
        String live = AiAccessibilityService.resolveCurrentVisibleAppPackage(appContext);
        return live != null ? live.trim() : "";
    }

    private void evaluateForegroundPackage(String pkg) {
        if (!AppLockStore.isEnforcementEnabled()) {
            AppLockStore.clearAllActiveLocks(appContext);
            dismissOverlayImmediate(true);
            return;
        }
        try {
            if (!isScreenInteractiveAndUnlocked()) {
                dismissOverlayImmediate(true);
                return;
            }
            if (currentIsVisualTest && isLockOverlayShowing) {
                String trimmedTest = pkg != null ? pkg.trim() : "";
                if (!mainActivityActuallyForeground
                    || (!trimmedTest.isEmpty() && !appContext.getPackageName().equals(trimmedTest))) {
                    dismissOverlayImmediate(true);
                }
                return;
            }
            if (!AiAccessibilityService.isRunning()
                || mainActivityActuallyForeground
                || SystemClock.elapsedRealtime() < navigationAuthorizedUntilElapsedMs
                || com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(appContext)) {
                dismissOverlayImmediate(true);
                return;
            }
            if (pkg == null || pkg.trim().isEmpty()) {
                dismissOverlayImmediate(true);
                return;
            }
            String trimmed = pkg.trim();

            if (appContext.getPackageName().equals(trimmed)) {
                if (shouldIgnoreOwnPackageWindowEvent() && !lockedTargetPackage.isEmpty()) {
                    String liveFg = resolveVerifiedForegroundPackage();
                    if (lockedTargetPackage.equals(liveFg)) {
                        lastConfirmedOnTargetElapsedMs = SystemClock.elapsedRealtime();
                        return;
                    }
                }
                dismissOverlayImmediate(true);
                return;
            }

            if (isForbiddenOverlayContextPackage(trimmed)) {
                dismissOverlayImmediate(true);
                return;
            }

            lastRealForegroundPackage = trimmed;

            long now = System.currentTimeMillis();
            JSONObject activeLock = AppLockStore.getActiveLockForPackage(appContext, trimmed, now);
            if (activeLock == null) {
                dismissOverlayImmediate(true);
                return;
            }

            String lockId = activeLock.optString("lockId", "");
            if (overlayRootView != null && lockId.equals(currentLockId) && isViewAttachedSafely(overlayRootView)) {
                currentLockEndTime = activeLock.optLong("lockEndTime", now);
                lastConfirmedOnTargetElapsedMs = SystemClock.elapsedRealtime();
                return;
            }

            if (isUnlockAnimating) {
                return;
            }

            showOverlayForLock(activeLock, false);
        } catch (Throwable t) {
            Log.w(TAG, "evaluateForegroundPackage fail-open dismiss", t);
            dismissOverlayImmediate(true);
        }
    }

    private void showOverlayForLock(JSONObject lockObj, boolean isVisualTest) {
        dismissOverlayImmediate(true);

        if (!AppLockStore.isEnforcementEnabled()) {
            AppLockStore.clearAllActiveLocks(appContext);
            return;
        }

        try {
            if (!isScreenInteractiveAndUnlocked()) {
                return;
            }
            String targetPkg = lockObj.optString("targetPackage", "").trim();
            if (!isVisualTest) {
                if (!AiAccessibilityService.isRunning()
                    || mainActivityActuallyForeground
                    || SystemClock.elapsedRealtime() < navigationAuthorizedUntilElapsedMs
                    || isForbiddenOverlayContextPackage(targetPkg)
                    || com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(appContext)) {
                    return;
                }
                String liveFg = resolveVerifiedForegroundPackage();
                if (!liveFg.isEmpty() && !targetPkg.equals(liveFg)) {
                    return;
                }
            }

            WindowManager wm = resolveWindowManager();
            int windowType = resolveOverlayWindowType();
            if (wm == null || windowType == -1) {
                Log.w(TAG, "Cannot display app lock overlay: missing AccessibilityService or DrawOverApps permission");
                AppLockStore.appendMonitorLog(appContext, "LOCKED", targetPkg,
                    lockObj.optString("targetAppName", ""), "OVERLAY_UNAVAILABLE",
                    "无障碍服务未开启且未授予悬浮窗权限，无法覆盖目标应用", "OVERLAY_PERMISSION_MISSING");
                return;
            }

            String lockId = lockObj.optString("lockId", "");
            String targetAppName = lockObj.optString("targetAppName", targetPkg);
            String aiId = lockObj.optString("aiId", "default_ai");
            String aiName = lockObj.optString("aiName", "AI 管理员");
            String aiAvatar = lockObj.optString("aiAvatar", "");
            if (aiAvatar.isEmpty()) {
                aiAvatar = AppLockStore.getAiAvatar(appContext, aiId);
            }
            String reason = lockObj.optString("reason", "连续使用时间已超过设定上限，先休息一下吧。");
            long endMs = lockObj.optLong("lockEndTime", System.currentTimeMillis() + 60_000L);
            String visualTestMode = lockObj.optString("visualTestMode", "lock");
            boolean startWithUnlock = isVisualTest && "unlock".equalsIgnoreCase(visualTestMode);
            boolean introPlayed = startWithUnlock || (!isVisualTest && lockObj.optBoolean("introPlayed", false));
            boolean emergencyEnabled = !isVisualTest && lockObj.optBoolean("emergencyExitEnabled", false);
            String emergencyPin = lockObj.optString("emergencyPin", "");

            currentLockId = lockId;
            currentLockedPackage = targetPkg;
            lockedTargetPackage = targetPkg;
            currentAiId = aiId;
            currentLockEndTime = endMs;
            currentIsVisualTest = isVisualTest;
            isUnlockAnimating = false;
            isLockIntroAnimating = !introPlayed;
            pendingUnlockRemovalAuthorized = false;
            pendingUnlockRemovalLockId = "";
            pendingUnlockRemovalPkg = "";
            overlayLifecycleState = startWithUnlock ? "UNLOCKING" : (introPlayed ? "LOCKED" : "LOCKING");
            activeWindowTypeLabel = (windowType == WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY)
                ? "TYPE_ACCESSIBILITY_OVERLAY"
                : "TYPE_APPLICATION_OVERLAY";

            overlayInternalWindowEventUntilElapsedMs = SystemClock.elapsedRealtime() + 800L;

            boolean isDark = (appContext.getResources().getConfiguration().uiMode
                & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
            currentIsDark = isDark;

            // 100% Opaque Full-Screen Neutral Gradient Root (never swallows child button touches or Recents keys)
            FrameLayout root = new FrameLayout(appContext) {
                @Override
                public boolean dispatchKeyEvent(KeyEvent event) {
                    if (event != null && event.getKeyCode() == KeyEvent.KEYCODE_BACK) {
                        if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) {
                            goHomeFromOverlay();
                        }
                        return true;
                    }
                    return super.dispatchKeyEvent(event);
                }
            };
            GradientDrawable fullBg = new GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                isDark
                    ? new int[] { Color.parseColor("#0B1120"), Color.parseColor("#0F172A"), Color.parseColor("#111827") }
                    : new int[] { Color.parseColor("#F4F7FB"), Color.parseColor("#F9FBFD"), Color.parseColor("#FFFFFF") }
            );
            root.setBackground(fullBg);
            root.setClickable(true);
            root.setFocusable(true);
            root.setFocusableInTouchMode(true);
            root.setClipChildren(false);
            root.setClipToPadding(false);

            int safeTopPad = dp(20);
            int safeBottomPad = dp(22);

        // =========================================================================
        // Layer 1: Real Full-Screen Lock Screen Content (settled UI, compact layout)
        // =========================================================================
        LinearLayout contentLayer = new LinearLayout(appContext);
        contentLayer.setOrientation(LinearLayout.VERTICAL);
        contentLayer.setGravity(Gravity.CENTER_HORIZONTAL);
        contentLayer.setPadding(dp(24), safeTopPad, dp(24), safeBottomPad);

        // Top Status Pill: Small Red Vector Padlock + "已上锁"
        LinearLayout pillRow = new LinearLayout(appContext);
        pillRow.setOrientation(LinearLayout.HORIZONTAL);
        pillRow.setGravity(Gravity.CENTER_VERTICAL);
        pillRow.setPadding(dp(12), dp(6), dp(14), dp(6));
        GradientDrawable pillBg = new GradientDrawable();
        pillBg.setCornerRadius(dp(99));
        pillBg.setColor(isDark ? RED_PILL_BG_DARK : RED_PILL_BG_LIGHT);
        pillBg.setStroke(dp(1), isDark ? RED_PILL_STROKE_DARK : RED_PILL_STROKE_LIGHT);
        pillRow.setBackground(pillBg);

        LockAnimationView smallBadgeLock = new LockAnimationView(appContext);
        smallBadgeLock.setDarkTheme(isDark);
        smallBadgeLock.setSettledLockedImmediate();
        LinearLayout.LayoutParams smallLockLp = new LinearLayout.LayoutParams(dp(18), dp(18));
        smallLockLp.rightMargin = dp(6);
        smallBadgeLock.setLayoutParams(smallLockLp);
        pillRow.addView(smallBadgeLock);

        TextView badge = new TextView(appContext);
        badge.setText("已上锁");
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        badge.setTextColor(isDark ? RED_TEXT_DARK : RED_TEXT_LIGHT);
        pillRow.addView(badge);

        LinearLayout topWrap = new LinearLayout(appContext);
        topWrap.setOrientation(LinearLayout.VERTICAL);
        topWrap.setGravity(Gravity.CENTER_HORIZONTAL);
        topWrap.addView(pillRow);
        contentLayer.addView(topWrap, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ));

        // Middle Scrollable Content (centered naturally without huge blank voids)
        ScrollView scrollView = new ScrollView(appContext);
        scrollView.setVerticalScrollBarEnabled(false);
        scrollView.setFillViewport(true);
        LinearLayout.LayoutParams scrollLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            0,
            1f
        );
        scrollLp.topMargin = dp(10);
        scrollView.setLayoutParams(scrollLp);

        LinearLayout contentBox = new LinearLayout(appContext);
        contentBox.setOrientation(LinearLayout.VERTICAL);
        contentBox.setGravity(Gravity.CENTER);
        contentBox.setPadding(dp(4), dp(12), dp(4), dp(12));

        TextView header = new TextView(appContext);
        header.setText(targetAppName + " 被 " + aiName + " 锁定");
        header.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        header.setTypeface(Typeface.DEFAULT_BOLD);
        header.setTextColor(isDark ? Color.parseColor("#F8FAFC") : Color.parseColor("#0F172A"));
        header.setGravity(Gravity.CENTER);
        contentBox.addView(header);

        TextView countdown = new TextView(appContext);
        countdown.setText("剩余时间 " + formatMmSs(Math.max(0L, endMs - System.currentTimeMillis())));
        countdown.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        countdown.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        countdown.setTextColor(isDark ? Color.parseColor("#FDE68A") : Color.parseColor("#B45309"));
        countdown.setGravity(Gravity.CENTER);
        countdown.setPadding(dp(18), dp(9), dp(18), dp(9));
        GradientDrawable cdBg = new GradientDrawable();
        cdBg.setCornerRadius(dp(16));
        cdBg.setColor(isDark ? Color.parseColor("#2A2112") : Color.parseColor("#FEF3C7"));
        cdBg.setStroke(dp(1), isDark ? Color.parseColor("#6B4E16") : Color.parseColor("#FDE68A"));
        countdown.setBackground(cdBg);
        LinearLayout.LayoutParams cdLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        cdLp.topMargin = dp(16);
        countdown.setLayoutParams(cdLp);
        contentBox.addView(countdown);

        // Admin row with AI avatar
        LinearLayout adminRow = new LinearLayout(appContext);
        adminRow.setOrientation(LinearLayout.HORIZONTAL);
        adminRow.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams adminRowLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        adminRowLp.topMargin = dp(14);
        adminRow.setLayoutParams(adminRowLp);

        View avatarBadge = buildAiAvatarView(aiAvatar, aiName, isDark);
        if (avatarBadge != null) {
            LinearLayout.LayoutParams avLp = new LinearLayout.LayoutParams(dp(22), dp(22));
            avLp.rightMargin = dp(8);
            avatarBadge.setLayoutParams(avLp);
            adminRow.addView(avatarBadge);
        }

        TextView admin = new TextView(appContext);
        admin.setText("管理员：" + aiName);
        admin.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13.5f);
        admin.setTypeface(Typeface.DEFAULT_BOLD);
        admin.setTextColor(isDark ? Color.parseColor("#CBD5E1") : Color.parseColor("#475569"));
        adminRow.addView(admin);
        contentBox.addView(adminRow);

        TextView reasonTv = new TextView(appContext);
        reasonTv.setText(reason);
        reasonTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        reasonTv.setLineSpacing(dp(5), 1.08f);
        reasonTv.setTextColor(isDark ? Color.parseColor("#E2E8F0") : Color.parseColor("#1E293B"));
        reasonTv.setPadding(dp(18), dp(16), dp(18), dp(16));
        GradientDrawable reasonBg = new GradientDrawable();
        reasonBg.setCornerRadius(dp(20));
        reasonBg.setColor(isDark ? Color.parseColor("#141E33") : Color.parseColor("#FFFFFF"));
        reasonBg.setStroke(dp(1), isDark ? Color.parseColor("#233252") : Color.parseColor("#DCE6F2"));
        reasonTv.setBackground(reasonBg);
        LinearLayout.LayoutParams reasonLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        reasonLp.topMargin = dp(18);
        reasonTv.setLayoutParams(reasonLp);
        contentBox.addView(reasonTv);

        scrollView.addView(contentBox);
        contentLayer.addView(scrollView);

        // Bottom Fixed Actions: "前往聊天" & "返回主屏幕" + optional discreet Emergency Exit
        LinearLayout bottomBox = new LinearLayout(appContext);
        bottomBox.setOrientation(LinearLayout.VERTICAL);
        bottomBox.setGravity(Gravity.CENTER_HORIZONTAL);
        LinearLayout.LayoutParams bottomLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        bottomLp.topMargin = dp(12);
        bottomBox.setLayoutParams(bottomLp);

        LinearLayout btnRow = new LinearLayout(appContext);
        btnRow.setOrientation(LinearLayout.HORIZONTAL);
        btnRow.setLayoutParams(new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ));

        Button chatBtn = buildActionButton(
            "前往聊天",
            isDark ? Color.parseColor("#2563EB") : Color.parseColor("#399BD6"),
            Color.WHITE
        );
        LinearLayout.LayoutParams chatLp = new LinearLayout.LayoutParams(0, dp(48), 1f);
        chatLp.rightMargin = dp(8);
        chatBtn.setLayoutParams(chatLp);
        chatBtn.setOnClickListener(v -> openAiChatFromOverlay(aiId));
        btnRow.addView(chatBtn);

        Button homeBtn = buildActionButton(
            "返回主屏幕",
            isDark ? Color.parseColor("#1E293B") : Color.parseColor("#FFFFFF"),
            isDark ? Color.parseColor("#E2E8F0") : Color.parseColor("#334155"),
            isDark ? Color.parseColor("#334155") : Color.parseColor("#CBD5E1")
        );
        LinearLayout.LayoutParams homeLp = new LinearLayout.LayoutParams(0, dp(48), 1f);
        homeLp.leftMargin = dp(8);
        homeBtn.setLayoutParams(homeLp);
        homeBtn.setOnClickListener(v -> goHomeFromOverlay());
        btnRow.addView(homeBtn);
        bottomBox.addView(btnRow);

        LinearLayout emergencyContainer = new LinearLayout(appContext);
        emergencyContainer.setOrientation(LinearLayout.VERTICAL);
        emergencyContainer.setGravity(Gravity.CENTER_HORIZONTAL);
        LinearLayout.LayoutParams emLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        emLp.topMargin = dp(10);
        emergencyContainer.setLayoutParams(emLp);
        if (emergencyEnabled) {
            TextView emLink = new TextView(appContext);
            emLink.setText("紧急情况退出");
            emLink.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            emLink.setTextColor(Color.parseColor("#64748B"));
            emLink.setPadding(dp(12), dp(6), dp(12), dp(6));
            emLink.setOnClickListener(v -> showEmergencyConfirm(emergencyContainer, lockId, targetPkg, emergencyPin, isDark));
            emergencyContainer.addView(emLink);
            bottomBox.addView(emergencyContainer);
        }

        contentLayer.addView(bottomBox);
        root.addView(contentLayer, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ));

        // =========================================================================
        // Layer 2: Centered Vector Animation Overlay (shown briefly during 4s lock/unlock)
        // =========================================================================
        FrameLayout centerAnimOverlay = new FrameLayout(appContext);
        centerAnimOverlay.setClickable(false);
        centerAnimOverlay.setFocusable(false);
        centerAnimOverlay.setClipChildren(false);
        centerAnimOverlay.setClipToPadding(false);

        LinearLayout animBox = new LinearLayout(appContext);
        animBox.setOrientation(LinearLayout.VERTICAL);
        animBox.setGravity(Gravity.CENTER_HORIZONTAL);
        animBox.setClipChildren(false);
        animBox.setClipToPadding(false);

        LockAnimationView vectorLock = new LockAnimationView(appContext);
        vectorLock.setDarkTheme(isDark);
        vectorLock.setClickable(false);
        vectorLock.setFocusable(false);
        vectorLock.setLayoutParams(new LinearLayout.LayoutParams(dp(220), dp(220)));
        animBox.addView(vectorLock);

        TextView centerStatus = new TextView(appContext);
        centerStatus.setTextSize(TypedValue.COMPLEX_UNIT_SP, 19);
        centerStatus.setTypeface(Typeface.DEFAULT_BOLD);
        centerStatus.setGravity(Gravity.CENTER);
        centerStatus.setAlpha(0f);
        LinearLayout.LayoutParams csLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        csLp.topMargin = dp(10);
        centerStatus.setLayoutParams(csLp);
        animBox.addView(centerStatus);

        FrameLayout.LayoutParams animBoxLp = new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.CENTER
        );
        centerAnimOverlay.addView(animBox, animBoxLp);
        root.addView(centerAnimOverlay, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ));

        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            windowType,
            0,
            PixelFormat.TRANSLUCENT
        );
        lp.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE;
        lp.gravity = Gravity.CENTER;

            wm.addView(root, lp);
            activeWindowManager = wm;
            overlayRootView = root;
            realContentLayer = contentLayer;
            animOverlayLayer = centerAnimOverlay;
            animOverlayBox = animBox;
            centerLockAnimView = vectorLock;
            centerStatusView = centerStatus;
            badgeTextView = badge;
            countdownView = countdown;
            isLockOverlayShowing = true;
            overlayShownElapsedMs = SystemClock.elapsedRealtime();
            lastConfirmedOnTargetElapsedMs = overlayShownElapsedMs;

            NativeAppLimitMonitor.getInstance(appContext).notifyOverlayStateChanged(true, false);

            mainHandler.removeCallbacks(countdownTicker);
            mainHandler.postDelayed(countdownTicker, 1000L);
            mainHandler.removeCallbacks(foregroundWatchdogRunnable);
            mainHandler.postDelayed(foregroundWatchdogRunnable, FOREGROUND_WATCHDOG_INTERVAL_MS);

            if (startWithUnlock) {
                contentLayer.setAlpha(1f);
                centerAnimOverlay.setVisibility(View.VISIBLE);
                startUnlockSequence(lockId, targetPkg);
            } else if (!introPlayed) {
                playFullIntroTimeline(root, contentLayer, centerAnimOverlay, animBox, vectorLock, centerStatus, lockId, isVisualTest);
            } else {
                isLockIntroAnimating = false;
                overlayLifecycleState = "LOCKED";
                centerAnimOverlay.setVisibility(View.GONE);
                contentLayer.setAlpha(1f);
                root.setAlpha(0f);
                root.animate().alpha(1f).setDuration(250L).start();
            }
        } catch (Throwable t) {
            Log.e(TAG, "Failed to add full-screen app lock overlay, fail-open cleanup", t);
            dismissOverlayImmediate(true);
            AppLockStore.appendMonitorLog(appContext, "LOCKED",
                lockObj.optString("targetPackage", ""),
                lockObj.optString("targetAppName", ""),
                "OVERLAY_ADD_FAILED",
                t.getClass().getSimpleName() + ": " + t.getMessage(),
                "WM_ADD_VIEW_ERROR");
        }
    }

    private void playFullIntroTimeline(
        FrameLayout root,
        LinearLayout contentLayer,
        FrameLayout centerAnimOverlay,
        LinearLayout animBox,
        LockAnimationView vectorLock,
        TextView centerStatus,
        String lockId,
        boolean isVisualTest
    ) {
        isLockIntroAnimating = true;
        overlayLifecycleState = "LOCKING";

        root.setAlpha(0f);
        contentLayer.setAlpha(0f);
        centerAnimOverlay.setVisibility(View.VISIBLE);
        centerAnimOverlay.setAlpha(1f);
        animBox.setScaleX(1f);
        animBox.setScaleY(1f);
        centerStatus.setText("");
        centerStatus.setAlpha(0f);
        centerStatus.setTextColor(currentIsDark ? RED_TEXT_DARK : RED_TEXT_LIGHT);

        vectorLock.playLockIntro(new LockAnimationView.LockTimelineListener() {
            @Override
            public void onBackgroundAlphaChanged(float alpha) {
                root.setAlpha(alpha);
            }

            @Override
            public void onContentRevealChanged(float contentAlpha, float overlayLockAlpha, float overlayLockScale) {
                contentLayer.setAlpha(contentAlpha);
                centerAnimOverlay.setAlpha(overlayLockAlpha);
                animBox.setScaleX(overlayLockScale);
                animBox.setScaleY(overlayLockScale);
            }

            @Override
            public void onStatusDisplayChanged(String statusText, float statusAlpha, boolean isUnlockColor) {
                centerStatus.setText(statusText);
                centerStatus.setTextColor(currentIsDark ? RED_TEXT_DARK : RED_TEXT_LIGHT);
                centerStatus.setAlpha(statusAlpha);
            }

            @Override
            public void onTimelineCompleted(boolean cancelled) {
                isLockIntroAnimating = false;
                if (!cancelled) {
                    overlayLifecycleState = "LOCKED";
                    centerAnimOverlay.setVisibility(View.GONE);
                    contentLayer.setAlpha(1f);
                    root.setAlpha(1f);
                    if (!isVisualTest && lockId != null && !lockId.isEmpty()) {
                        AppLockStore.markIntroPlayed(appContext, lockId);
                    }
                    if (isVisualTest) {
                        mainHandler.removeCallbacks(testAutoDismissRunnable);
                        mainHandler.postDelayed(testAutoDismissRunnable, 2200L);
                    }
                }
            }
        });
    }

    private void startUnlockSequence(String lockId, String pkg) {
        if (isUnlockAnimating || overlayRootView == null || centerLockAnimView == null) return;
        isUnlockAnimating = true;
        isLockIntroAnimating = false;
        if (!currentIsVisualTest) {
            pendingUnlockRemovalAuthorized = true;
            pendingUnlockRemovalLockId = lockId != null ? lockId : "";
            pendingUnlockRemovalPkg = pkg != null ? pkg : "";
        }
        overlayLifecycleState = "UNLOCKING";
        mainHandler.removeCallbacks(countdownTicker);
        mainHandler.removeCallbacks(testAutoDismissRunnable);
        NativeAppLimitMonitor.getInstance(appContext).notifyOverlayStateChanged(true, true);

        if (countdownView != null) {
            countdownView.setText("剩余时间 00:00");
        }
        if (animOverlayLayer != null) {
            animOverlayLayer.setVisibility(View.VISIBLE);
            animOverlayLayer.setAlpha(1f);
        }
        if (animOverlayBox != null) {
            animOverlayBox.setScaleX(1f);
            animOverlayBox.setScaleY(1f);
        }
        if (centerStatusView != null) {
            centerStatusView.setText("");
            centerStatusView.setAlpha(0f);
            centerStatusView.setTextColor(currentIsDark ? BLUE_TEXT_DARK : BLUE_TEXT_LIGHT);
        }

        final FrameLayout root = overlayRootView;
        final LinearLayout contentLayer = realContentLayer;
        final FrameLayout animOverlay = animOverlayLayer;
        final TextView centerStatus = centerStatusView;

        centerLockAnimView.playUnlockSequence(new LockAnimationView.LockTimelineListener() {
            @Override
            public void onBackgroundAlphaChanged(float alpha) {
                if (root != null) {
                    root.setAlpha(alpha);
                }
            }

            @Override
            public void onContentRevealChanged(float contentAlpha, float overlayLockAlpha, float overlayLockScale) {
                if (contentLayer != null) {
                    contentLayer.setAlpha(contentAlpha);
                }
                if (animOverlay != null) {
                    animOverlay.setAlpha(overlayLockAlpha);
                }
            }

            @Override
            public void onStatusDisplayChanged(String statusText, float statusAlpha, boolean isUnlockColor) {
                if (centerStatus != null) {
                    centerStatus.setText(statusText);
                    centerStatus.setTextColor(currentIsDark ? BLUE_TEXT_DARK : BLUE_TEXT_LIGHT);
                    centerStatus.setAlpha(statusAlpha);
                }
            }

            @Override
            public void onTimelineCompleted(boolean cancelled) {
                isUnlockAnimating = false;
                if (!cancelled && !currentIsVisualTest) {
                    if (lockId != null && !lockId.isEmpty()) {
                        AppLockStore.removeActiveLockById(appContext, lockId);
                    } else if (pkg != null && !pkg.isEmpty()) {
                        AppLockStore.removeActiveLockByPackage(appContext, pkg);
                    }
                    pendingUnlockRemovalAuthorized = false;
                    pendingUnlockRemovalLockId = "";
                    pendingUnlockRemovalPkg = "";
                }
                if (!cancelled) {
                    dismissOverlayImmediate(false);
                    NativeAppLimitMonitor.getInstance(appContext).notifyOverlayStateChanged(false, false);
                }
            }
        });
    }

    private void showEmergencyConfirm(
        LinearLayout container,
        String lockId,
        String targetPkg,
        String expectedPin,
        boolean isDark
    ) {
        container.removeAllViews();

        if (expectedPin != null && !expectedPin.trim().isEmpty()) {
            EditText pinInput = new EditText(appContext);
            pinInput.setHint("输入紧急退出 PIN");
            pinInput.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_VARIATION_PASSWORD);
            pinInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
            pinInput.setTextColor(isDark ? Color.WHITE : Color.BLACK);
            pinInput.setHintTextColor(isDark ? Color.parseColor("#64748B") : Color.parseColor("#94A3B8"));
            container.addView(pinInput);

            Button confirmBtn = buildActionButton("确认紧急退出", RED_PRIMARY, Color.WHITE);
            LinearLayout.LayoutParams cLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(44)
            );
            cLp.topMargin = dp(8);
            confirmBtn.setLayoutParams(cLp);
            confirmBtn.setOnClickListener(v -> {
                String entered = pinInput.getText() != null ? pinInput.getText().toString().trim() : "";
                if (expectedPin.trim().equals(entered)) {
                    startUnlockSequence(lockId, targetPkg);
                } else {
                    pinInput.setError("PIN 不正确");
                }
            });
            container.addView(confirmBtn);
        } else {
            Button confirmBtn = buildActionButton("确认本次紧急解除锁定", RED_PRIMARY, Color.WHITE);
            LinearLayout.LayoutParams cLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(44)
            );
            confirmBtn.setLayoutParams(cLp);
            confirmBtn.setOnClickListener(v -> startUnlockSequence(lockId, targetPkg));
            container.addView(confirmBtn);
        }
    }

    private void openAiChatFromOverlay(String aiId) {
        navigationAuthorizedUntilElapsedMs = SystemClock.elapsedRealtime() + 5_000L;
        dismissOverlayImmediate(true);
        AiAccessibilityService.markNavigatedToPackage(appContext.getPackageName());
        try {
            Intent intent = new Intent(appContext, MainActivity.class);
            intent.setAction(AndroidPermissionBridge.ACTION_OPEN_AI_CHAT);
            intent.putExtra("action", AndroidPermissionBridge.ACTION_OPEN_AI_CHAT);
            intent.putExtra("aiId", aiId != null ? aiId : "default_ai");
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            appContext.startActivity(intent);
        } catch (Throwable t) {
            Log.e(TAG, "openAiChatFromOverlay failed", t);
        }
    }

    private void goHomeFromOverlay() {
        boolean wasTest = currentIsVisualTest;
        navigationAuthorizedUntilElapsedMs = SystemClock.elapsedRealtime() + 3_500L;
        dismissOverlayImmediate(true);
        if (wasTest) {
            return;
        }
        AiAccessibilityService.markNavigatedToHome(appContext);
        try {
            if (!AiAccessibilityService.performHomeGlobalAction()) {
                Intent homeIntent = new Intent(Intent.ACTION_MAIN);
                homeIntent.addCategory(Intent.CATEGORY_HOME);
                homeIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                appContext.startActivity(homeIntent);
            }
        } catch (Throwable t) {
            Log.e(TAG, "goHomeFromOverlay failed", t);
        }
        mainHandler.postDelayed(this::recheckNow, 450L);
    }

    /**
     * Temporarily hides AI Phone's own lock overlay view during AccessibilityService.takeScreenshot()
     * so our own overlay does not obstruct the screenshot. Always pair with resumeAfterScreenCapture() in finally.
     * Returns true if an attached overlay was temporarily hidden.
     */
    public boolean temporarilySuspendForScreenCapture() {
        final CountDownLatch latch = new CountDownLatch(1);
        final java.util.concurrent.atomic.AtomicBoolean suspended = new java.util.concurrent.atomic.AtomicBoolean(false);
        Runnable task = () -> {
            try {
                if (overlayRootView != null && isViewAttachedSafely(overlayRootView)
                    && overlayRootView.getVisibility() == View.VISIBLE) {
                    overlayRootView.setVisibility(View.INVISIBLE);
                    suspended.set(true);
                }
            } catch (Throwable ignored) {
            } finally {
                latch.countDown();
            }
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            task.run();
        } else {
            mainHandler.post(task);
            try {
                latch.await(600L, TimeUnit.MILLISECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        return suspended.get();
    }

    public void resumeAfterScreenCapture(boolean wasSuspended) {
        if (!wasSuspended) return;
        Runnable task = () -> {
            try {
                if (overlayRootView != null && isViewAttachedSafely(overlayRootView)) {
                    overlayRootView.setVisibility(View.VISIBLE);
                }
            } catch (Throwable ignored) {
            }
        };
        if (Looper.myLooper() == Looper.getMainLooper()) {
            task.run();
        } else {
            mainHandler.post(task);
        }
    }

    private void dismissOverlayImmediate(boolean cancelAnim) {
        mainHandler.removeCallbacks(countdownTicker);
        mainHandler.removeCallbacks(testAutoDismissRunnable);
        mainHandler.removeCallbacks(foregroundWatchdogRunnable);
        if (pendingUnlockRemovalAuthorized) {
            pendingUnlockRemovalAuthorized = false;
            if (!pendingUnlockRemovalLockId.isEmpty()) {
                AppLockStore.removeActiveLockById(appContext, pendingUnlockRemovalLockId);
            } else if (!pendingUnlockRemovalPkg.isEmpty()) {
                AppLockStore.removeActiveLockByPackage(appContext, pendingUnlockRemovalPkg);
            }
            pendingUnlockRemovalLockId = "";
            pendingUnlockRemovalPkg = "";
        }
        if (cancelAnim && centerLockAnimView != null) {
            centerLockAnimView.cancelAnimation();
        }
        if (overlayRootView != null && activeWindowManager != null) {
            try {
                overlayRootView.animate().cancel();
                if (isViewAttachedSafely(overlayRootView)) {
                    activeWindowManager.removeViewImmediate(overlayRootView);
                }
            } catch (Throwable ignored) {}
        }
        resetReferences();
        NativeAppLimitMonitor.getInstance(appContext).notifyOverlayStateChanged(false, false);
    }

    private void resetReferences() {
        isLockOverlayShowing = false;
        isLockIntroAnimating = false;
        isUnlockAnimating = false;
        pendingUnlockRemovalAuthorized = false;
        pendingUnlockRemovalLockId = "";
        pendingUnlockRemovalPkg = "";
        overlayLifecycleState = "IDLE";
        activeWindowTypeLabel = "NONE";
        overlayRootView = null;
        activeWindowManager = null;
        realContentLayer = null;
        animOverlayLayer = null;
        animOverlayBox = null;
        centerLockAnimView = null;
        centerStatusView = null;
        badgeTextView = null;
        countdownView = null;
        currentLockId = "";
        currentLockedPackage = "";
        lockedTargetPackage = "";
        currentIsVisualTest = false;
        lastConfirmedOnTargetElapsedMs = 0L;
        overlayShownElapsedMs = 0L;
    }

    private boolean isViewAttachedSafely(View view) {
        if (view == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.KITKAT) {
            return view.isAttachedToWindow();
        }
        return view.getParent() != null;
    }

    private WindowManager resolveWindowManager() {
        AiAccessibilityService svc = AiAccessibilityService.getInstance();
        if (svc != null && AiAccessibilityService.isRunning()) {
            Object wm = svc.getSystemService(Context.WINDOW_SERVICE);
            if (wm instanceof WindowManager) {
                return (WindowManager) wm;
            }
        }
        Object wm = appContext.getSystemService(Context.WINDOW_SERVICE);
        return wm instanceof WindowManager ? (WindowManager) wm : null;
    }

    private int resolveOverlayWindowType() {
        if (AiAccessibilityService.isRunning() && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP_MR1) {
            return WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            if (Settings.canDrawOverlays(appContext)) {
                return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                    ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                    : WindowManager.LayoutParams.TYPE_PHONE;
            }
            return -1;
        }
        return WindowManager.LayoutParams.TYPE_PHONE;
    }

    private View buildAiAvatarView(String avatarStr, String aiName, boolean isDark) {
        Bitmap bmp = decodeCircularBitmap(avatarStr, dp(22));
        if (bmp != null) {
            ImageView iv = new ImageView(appContext);
            iv.setImageDrawable(new BitmapDrawable(appContext.getResources(), bmp));
            return iv;
        }
        TextView tv = new TextView(appContext);
        String initial = (aiName != null && !aiName.trim().isEmpty()) ? aiName.trim().substring(0, 1) : "A";
        tv.setText(initial);
        tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setGravity(Gravity.CENTER);
        tv.setTextColor(Color.WHITE);
        GradientDrawable gd = new GradientDrawable();
        gd.setShape(GradientDrawable.OVAL);
        gd.setColor(isDark ? Color.parseColor("#2563EB") : Color.parseColor("#399BD6"));
        tv.setBackground(gd);
        return tv;
    }

    private Bitmap decodeCircularBitmap(String avatarDataUrl, int sizePx) {
        if (avatarDataUrl == null || !avatarDataUrl.startsWith("data:image/")) return null;
        try {
            int comma = avatarDataUrl.indexOf(',');
            if (comma < 0) return null;
            byte[] raw = Base64.decode(avatarDataUrl.substring(comma + 1), Base64.DEFAULT);
            if (raw == null || raw.length == 0) return null;
            Bitmap src = BitmapFactory.decodeByteArray(raw, 0, raw.length);
            if (src == null) return null;
            Bitmap scaled = Bitmap.createScaledBitmap(src, sizePx, sizePx, true);
            if (scaled != src) src.recycle();
            Bitmap out = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888);
            Canvas c = new Canvas(out);
            Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
            p.setShader(new BitmapShader(scaled, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP));
            c.drawCircle(sizePx * 0.5f, sizePx * 0.5f, sizePx * 0.5f, p);
            scaled.recycle();
            return out;
        } catch (Throwable ignored) {
            return null;
        }
    }

    private Button buildActionButton(String text, int bgColor, int textColor) {
        return buildActionButton(text, bgColor, textColor, 0);
    }

    private Button buildActionButton(String text, int bgColor, int textColor, int strokeColor) {
        Button btn = new Button(appContext);
        btn.setText(text);
        btn.setAllCaps(false);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        btn.setTypeface(Typeface.DEFAULT_BOLD);
        btn.setTextColor(textColor);
        GradientDrawable gd = new GradientDrawable();
        gd.setCornerRadius(dp(16));
        gd.setColor(bgColor);
        if (strokeColor != 0) {
            gd.setStroke(dp(1), strokeColor);
        }
        btn.setBackground(gd);
        return btn;
    }

    private String formatMmSs(long ms) {
        long totalSec = Math.max(0L, ms / 1000L);
        long mins = totalSec / 60L;
        long secs = totalSec % 60L;
        return String.format(Locale.US, "%02d:%02d", mins, secs);
    }

    private int dp(int value) {
        float density = appContext.getResources().getDisplayMetrics().density;
        return Math.round(value * density);
    }
}
