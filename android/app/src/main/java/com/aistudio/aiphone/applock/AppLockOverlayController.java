package com.aistudio.aiphone.applock;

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
import android.os.SystemClock;
import android.provider.Settings;
import android.text.InputType;
import android.util.Base64;
import android.util.DisplayMetrics;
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
 * Anti-flicker & Rendering Guarantees:
 * - TYPE_ACCESSIBILITY_OVERLAY primary (TYPE_APPLICATION_OVERLAY fallback), MATCH_PARENT x MATCH_PARENT.
 * - No FLAG_NOT_TOUCH_MODAL; absorbs all touches, swipes, and BACK keys across full screen.
 * - Full-screen solid day/night vertical gradient (100% opaque when settled; zero translucent preview of target app).
 * - Custom pure-vector LockAnimationView with ~4000ms 5-phase lock & unlock animations (zero GIF, zero Emoji lock, zero ProgressBar).
 * - introPlayed is persisted ONLY inside the non-cancelled animation end callback.
 * - Explicit self-package Accessibility window-event guard prevents addView -> self-event -> dismiss flicker loops.
 */
public final class AppLockOverlayController implements AiAccessibilityService.ForegroundChangeListener {
    private static final String TAG = "AppLockOverlayCtrl";

    private static volatile AppLockOverlayController instance;

    private final Context appContext;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private WindowManager activeWindowManager;
    private FrameLayout overlayRootView;
    private LinearLayout mainColumn;
    private LinearLayout headerSection;
    private LinearLayout contentSection;
    private LinearLayout bottomSection;
    private LockAnimationView lockAnimView;
    private TextView badgeView;
    private TextView phaseStatusView;
    private TextView headerView;
    private TextView countdownView;
    private TextView adminView;
    private TextView reasonView;
    private LinearLayout emergencyPanel;

    private String currentLockId = "";
    private String currentLockedPackage = "";
    private String currentAiId = "";
    private long currentLockEndTime = 0L;
    private boolean currentIsVisualTest = false;

    // Explicit anti-flicker & state-machine flags
    private volatile boolean isLockOverlayShowing = false;
    private volatile String lockedTargetPackage = "";
    private volatile String lastRealForegroundPackage = "";
    private volatile boolean mainActivityActuallyForeground = false;
    private volatile long navigationAuthorizedUntilElapsedMs = 0L;
    private volatile long overlayInternalWindowEventUntilElapsedMs = 0L;
    private volatile String overlayLifecycleState = "IDLE"; // IDLE | LOCKING | LOCKED | UNLOCKING
    private volatile String activeWindowTypeLabel = "NONE";
    private volatile boolean isLockIntroAnimating = false;
    private volatile boolean isUnlockAnimating = false;
    private boolean isAttached = false;

    private final BroadcastReceiver screenOnReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent != null && Intent.ACTION_SCREEN_ON.equals(intent.getAction())) {
                recheckNow();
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
                startUnlockSequence(currentLockId, currentLockedPackage, "定时锁定时间已到，正在恢复访问...");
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
        if (!isAttached) {
            AiAccessibilityService.addForegroundChangeListener(this);
            try {
                IntentFilter filter = new IntentFilter(Intent.ACTION_SCREEN_ON);
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    appContext.registerReceiver(screenOnReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
                } else {
                    appContext.registerReceiver(screenOnReceiver, filter);
                }
            } catch (Throwable t) {
                Log.w(TAG, "registerReceiver SCREEN_ON failed: " + t.getMessage());
            }
            isAttached = true;
        }
        recheckNow();
    }

    public synchronized void detach() {
        AiAccessibilityService.removeForegroundChangeListener(this);
        if (isAttached) {
            try {
                appContext.unregisterReceiver(screenOnReceiver);
            } catch (Throwable ignored) {}
            isAttached = false;
        }
        mainHandler.post(() -> dismissOverlayImmediate(true));
    }

    public void onMainActivityResumed() {
        mainActivityActuallyForeground = true;
        mainHandler.post(() -> {
            if (isLockOverlayShowing && !currentIsVisualTest && !isUnlockAnimating) {
                dismissOverlayImmediate(true);
            }
        });
    }

    public void onMainActivityPaused() {
        mainActivityActuallyForeground = false;
    }

    public void onMainActivityDestroyed() {
        mainActivityActuallyForeground = false;
    }

    public boolean isMainActivityActuallyForeground() {
        return mainActivityActuallyForeground;
    }

    /**
     * Guard called by AiAccessibilityService & NativeAppLimitMonitor so overlay window creation
     * does NOT get treated as a switch to our own AI Phone app (preventing flicker loops).
     */
    public boolean shouldIgnoreOwnPackageWindowEvent() {
        if (mainActivityActuallyForeground) {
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
            String latestPkg = NativeAppLimitMonitor.getInstance(appContext).resolveCurrentForegroundPackage();
            evaluateForegroundPackage(latestPkg);
        });
    }

    public boolean canDisplayOverlayNow() {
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
     * Dedicated visual test entry for native full-screen lock & 4s vector shackle animation.
     */
    public void showVisualTestOverlay(JSONObject testLockObj) {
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
                startUnlockSequence(currentLockId, currentLockedPackage, "已收到解锁指令，正在恢复访问...");
            } else if (lockId != null && !lockId.isEmpty()) {
                AppLockStore.removeActiveLockById(appContext, lockId);
            }
        });
    }

    private void evaluateForegroundPackage(String pkg) {
        if (isUnlockAnimating) {
            return;
        }
        if (currentIsVisualTest && isLockOverlayShowing) {
            return;
        }
        if (pkg == null || pkg.trim().isEmpty()) {
            dismissOverlayImmediate(true);
            return;
        }
        String trimmed = pkg.trim();

        // Check self-package transitions carefully to avoid overlay-caused flicker loop
        if (appContext.getPackageName().equals(trimmed)) {
            if (shouldIgnoreOwnPackageWindowEvent()) {
                return;
            }
            if (mainActivityActuallyForeground || SystemClock.elapsedRealtime() < navigationAuthorizedUntilElapsedMs) {
                dismissOverlayImmediate(true);
            }
            return;
        }

        lastRealForegroundPackage = trimmed;

        long now = System.currentTimeMillis();
        JSONObject activeLock = AppLockStore.getActiveLockForPackage(appContext, trimmed, now);
        if (activeLock == null) {
            // Avoid premature flicker if window event occurred right during attach guard
            if (isLockOverlayShowing && SystemClock.elapsedRealtime() < overlayInternalWindowEventUntilElapsedMs) {
                return;
            }
            dismissOverlayImmediate(true);
            return;
        }

        String lockId = activeLock.optString("lockId", "");
        if (overlayRootView != null && lockId.equals(currentLockId) && isViewAttachedSafely(overlayRootView)) {
            currentLockEndTime = activeLock.optLong("lockEndTime", now);
            return;
        }

        showOverlayForLock(activeLock, false);
    }

    private void showOverlayForLock(JSONObject lockObj, boolean isVisualTest) {
        dismissOverlayImmediate(true);

        WindowManager wm = resolveWindowManager();
        int windowType = resolveOverlayWindowType();
        if (wm == null || windowType == -1) {
            Log.w(TAG, "Cannot display app lock overlay: missing AccessibilityService or DrawOverApps permission");
            AppLockStore.appendMonitorLog(appContext, "LOCKED", lockObj.optString("targetPackage", ""),
                lockObj.optString("targetAppName", ""), "OVERLAY_UNAVAILABLE",
                "无障碍服务未开启且未授予悬浮窗权限，无法覆盖目标应用", "OVERLAY_PERMISSION_MISSING");
            return;
        }

        String lockId = lockObj.optString("lockId", "");
        String targetPkg = lockObj.optString("targetPackage", "");
        String targetAppName = lockObj.optString("targetAppName", targetPkg);
        String aiId = lockObj.optString("aiId", "default_ai");
        String aiName = lockObj.optString("aiName", "AI 管理员");
        String aiAvatar = lockObj.optString("aiAvatar", "");
        if (aiAvatar.isEmpty()) {
            aiAvatar = AppLockStore.getAiAvatar(appContext, aiId);
        }
        String reason = lockObj.optString("reason", "连续使用时间已超过设定上限，先休息一下吧。");
        long endMs = lockObj.optLong("lockEndTime", System.currentTimeMillis() + 60_000L);
        boolean introPlayed = !isVisualTest && lockObj.optBoolean("introPlayed", false);
        boolean emergencyEnabled = lockObj.optBoolean("emergencyExitEnabled", false);
        String emergencyPin = lockObj.optString("emergencyPin", "");

        currentLockId = lockId;
        currentLockedPackage = targetPkg;
        lockedTargetPackage = targetPkg;
        currentAiId = aiId;
        currentLockEndTime = endMs;
        currentIsVisualTest = isVisualTest;
        isUnlockAnimating = false;
        isLockIntroAnimating = !introPlayed;
        overlayLifecycleState = introPlayed ? "LOCKED" : "LOCKING";
        activeWindowTypeLabel = (windowType == WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY)
            ? "TYPE_ACCESSIBILITY_OVERLAY"
            : "TYPE_APPLICATION_OVERLAY";

        overlayInternalWindowEventUntilElapsedMs = SystemClock.elapsedRealtime() + 1_400L;

        boolean isDark = (appContext.getResources().getConfiguration().uiMode
            & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;

        // 100% Opaque Full-Screen Gradient Root (absorbs all touch & back events)
        FrameLayout root = new FrameLayout(appContext) {
            @Override
            public boolean dispatchKeyEvent(KeyEvent event) {
                if (event != null && (event.getKeyCode() == KeyEvent.KEYCODE_BACK
                    || event.getKeyCode() == KeyEvent.KEYCODE_APP_SWITCH)) {
                    return true;
                }
                return super.dispatchKeyEvent(event);
            }
        };
        GradientDrawable fullBg = new GradientDrawable(
            GradientDrawable.Orientation.TOP_BOTTOM,
            isDark
                ? new int[] { Color.parseColor("#070B14"), Color.parseColor("#0D1424"), Color.parseColor("#111827") }
                : new int[] { Color.parseColor("#E6F4FF"), Color.parseColor("#F5FAFF"), Color.parseColor("#FFFFFF") }
        );
        root.setBackground(fullBg);
        root.setClickable(true);
        root.setFocusable(true);
        root.setFocusableInTouchMode(true);
        root.setOnTouchListener((v, e) -> true);
        root.setClipChildren(false);
        root.setClipToPadding(false);

        int safeTopPad = getStatusBarHeight() + dp(18);
        int safeBottomPad = getNavigationBarHeight() + dp(22);

        // Full-Screen Vertical Container (No centered card!)
        LinearLayout container = new LinearLayout(appContext);
        container.setOrientation(LinearLayout.VERTICAL);
        container.setGravity(Gravity.CENTER_HORIZONTAL);
        container.setPadding(dp(24), safeTopPad, dp(24), safeBottomPad);
        container.setClipChildren(false);
        container.setClipToPadding(false);

        // Top Badge Row (AI avatar + status pill)
        LinearLayout topHeader = new LinearLayout(appContext);
        topHeader.setOrientation(LinearLayout.VERTICAL);
        topHeader.setGravity(Gravity.CENTER_HORIZONTAL);

        LinearLayout pillRow = new LinearLayout(appContext);
        pillRow.setOrientation(LinearLayout.HORIZONTAL);
        pillRow.setGravity(Gravity.CENTER_VERTICAL);
        pillRow.setPadding(dp(12), dp(6), dp(14), dp(6));
        GradientDrawable pillBg = new GradientDrawable();
        pillBg.setCornerRadius(dp(99));
        pillBg.setColor(isDark ? Color.parseColor("#162238") : Color.parseColor("#FFFFFF"));
        pillBg.setStroke(dp(1), isDark ? Color.parseColor("#2A3D5E") : Color.parseColor("#C7E5F8"));
        pillRow.setBackground(pillBg);

        View avatarBadge = buildAiAvatarView(aiAvatar, aiName, isDark);
        if (avatarBadge != null) {
            LinearLayout.LayoutParams avLp = new LinearLayout.LayoutParams(dp(22), dp(22));
            avLp.rightMargin = dp(8);
            avatarBadge.setLayoutParams(avLp);
            pillRow.addView(avatarBadge);
        }

        TextView badge = new TextView(appContext);
        badge.setText(isVisualTest ? "全屏锁层与动画视觉测试" : "应用限时锁定中");
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        badge.setTextColor(isDark ? Color.parseColor("#93C5FD") : Color.parseColor("#0284C7"));
        pillRow.addView(badge);
        topHeader.addView(pillRow);

        container.addView(topHeader, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ));

        // Center-to-Header Pure Vector Lock Animation View (no clip!)
        DisplayMetrics dm = appContext.getResources().getDisplayMetrics();
        int animSizeH = Math.min(dp(240), (int) (dm.heightPixels * 0.30f));
        LockAnimationView vectorLock = new LockAnimationView(appContext);
        vectorLock.setDarkTheme(isDark);
        LinearLayout.LayoutParams lockLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            animSizeH
        );
        lockLp.topMargin = dp(6);
        vectorLock.setLayoutParams(lockLp);
        container.addView(vectorLock);

        TextView phaseStatus = new TextView(appContext);
        phaseStatus.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        phaseStatus.setTypeface(Typeface.DEFAULT_BOLD);
        phaseStatus.setGravity(Gravity.CENTER);
        phaseStatus.setTextColor(isDark ? Color.parseColor("#93C5FD") : Color.parseColor("#0369A1"));
        LinearLayout.LayoutParams phaseLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        phaseLp.topMargin = dp(2);
        phaseStatus.setLayoutParams(phaseLp);
        container.addView(phaseStatus);

        // Middle Scrollable Content Section (Header, Countdown, Admin, Full Multi-Line AI Reason)
        ScrollView scrollView = new ScrollView(appContext);
        scrollView.setVerticalScrollBarEnabled(false);
        LinearLayout.LayoutParams scrollLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            0,
            1f
        );
        scrollLp.topMargin = dp(8);
        scrollView.setLayoutParams(scrollLp);

        LinearLayout contentBox = new LinearLayout(appContext);
        contentBox.setOrientation(LinearLayout.VERTICAL);
        contentBox.setGravity(Gravity.CENTER_HORIZONTAL);
        contentBox.setPadding(dp(4), dp(4), dp(4), dp(12));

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
        cdLp.topMargin = dp(14);
        countdown.setLayoutParams(cdLp);
        contentBox.addView(countdown);

        TextView admin = new TextView(appContext);
        admin.setText("管理员：" + aiName);
        admin.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        admin.setTextColor(isDark ? Color.parseColor("#94A3B8") : Color.parseColor("#475569"));
        admin.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams adminLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        adminLp.topMargin = dp(10);
        admin.setLayoutParams(adminLp);
        contentBox.addView(admin);

        TextView reasonTv = new TextView(appContext);
        reasonTv.setText(reason);
        reasonTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        reasonTv.setLineSpacing(dp(5), 1.05f);
        reasonTv.setTextColor(isDark ? Color.parseColor("#E2E8F0") : Color.parseColor("#1E293B"));
        reasonTv.setPadding(dp(18), dp(16), dp(18), dp(16));
        GradientDrawable reasonBg = new GradientDrawable();
        reasonBg.setCornerRadius(dp(20));
        reasonBg.setColor(isDark ? Color.parseColor("#111A2E") : Color.parseColor("#FFFFFF"));
        reasonBg.setStroke(dp(1), isDark ? Color.parseColor("#1E293B") : Color.parseColor("#CFE8FA"));
        reasonTv.setBackground(reasonBg);
        LinearLayout.LayoutParams reasonLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        reasonLp.topMargin = dp(16);
        reasonTv.setLayoutParams(reasonLp);
        contentBox.addView(reasonTv);

        scrollView.addView(contentBox);
        container.addView(scrollView);

        // Bottom Fixed Actions: ONLY 「前往聊天」 & 「返回主屏幕」 + optional discreet Emergency Exit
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
            isDark ? Color.parseColor("#2563EB") : Color.parseColor("#0EA5E9"),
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
            emLink.setTextColor(isDark ? Color.parseColor("#64748B") : Color.parseColor("#64748B"));
            emLink.setPadding(dp(12), dp(6), dp(12), dp(6));
            emLink.setOnClickListener(v -> showEmergencyConfirm(emergencyContainer, lockId, targetPkg, emergencyPin, isDark));
            emergencyContainer.addView(emLink);
            bottomBox.addView(emergencyContainer);
        }

        container.addView(bottomBox);
        root.addView(container, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ));

        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            windowType,
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        );
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
        }
        lp.gravity = Gravity.CENTER;

        try {
            wm.addView(root, lp);
            activeWindowManager = wm;
            overlayRootView = root;
            mainColumn = container;
            headerSection = topHeader;
            contentSection = contentBox;
            bottomSection = bottomBox;
            lockAnimView = vectorLock;
            badgeView = badge;
            phaseStatusView = phaseStatus;
            headerView = header;
            countdownView = countdown;
            adminView = admin;
            reasonView = reasonTv;
            emergencyPanel = emergencyContainer;
            isLockOverlayShowing = true;

            NativeAppLimitMonitor.getInstance(appContext).notifyOverlayStateChanged(true, false);

            mainHandler.removeCallbacks(countdownTicker);
            mainHandler.postDelayed(countdownTicker, 1000L);

            if (!introPlayed) {
                playFullIntroTimeline(root, vectorLock, phaseStatus, scrollView, bottomBox, lockId, isVisualTest);
            } else {
                // Fast ~250ms re-entry restore (no 4s intro replay)
                isLockIntroAnimating = false;
                overlayLifecycleState = "LOCKED";
                vectorLock.setSettledLockedImmediate();
                applySettledHeaderLockGeometry(vectorLock, animSizeH, 1f);
                phaseStatus.setVisibility(View.GONE);
                scrollView.setAlpha(1f);
                bottomBox.setAlpha(1f);
                root.setAlpha(0f);
                root.animate().alpha(1f).setDuration(250L).start();
            }
        } catch (Throwable t) {
            Log.e(TAG, "Failed to add full-screen app lock overlay", t);
            resetReferences();
            AppLockStore.appendMonitorLog(appContext, "LOCKED", targetPkg, targetAppName, "OVERLAY_ADD_FAILED",
                t.getClass().getSimpleName() + ": " + t.getMessage(), "WM_ADD_VIEW_ERROR");
        }
    }

    private void playFullIntroTimeline(
        FrameLayout root,
        LockAnimationView vectorLock,
        TextView phaseStatus,
        View scrollView,
        View bottomBox,
        String lockId,
        boolean isVisualTest
    ) {
        isLockIntroAnimating = true;
        overlayLifecycleState = "LOCKING";

        // Start centered vertically by offsetting vectorLock downward initially during phases 1..4
        DisplayMetrics dm = appContext.getResources().getDisplayMetrics();
        float initialCenterOffset = Math.max(0f, dm.heightPixels * 0.16f);

        root.setAlpha(0f);
        scrollView.setAlpha(0f);
        bottomBox.setAlpha(0f);
        phaseStatus.setVisibility(View.VISIBLE);
        phaseStatus.setAlpha(1f);
        vectorLock.setTranslationY(initialCenterOffset);
        vectorLock.setScaleX(1f);
        vectorLock.setScaleY(1f);
        phaseStatus.setTranslationY(initialCenterOffset);

        vectorLock.playLockIntro(new LockAnimationView.LockTimelineListener() {
            @Override
            public void onBackgroundAlphaChanged(float alpha) {
                root.setAlpha(alpha);
            }

            @Override
            public void onContentRevealChanged(float contentAlpha, float lockSettleFraction) {
                float scale = 1f - 0.36f * lockSettleFraction;
                float ty = initialCenterOffset * (1f - lockSettleFraction);
                vectorLock.setScaleX(scale);
                vectorLock.setScaleY(scale);
                vectorLock.setTranslationY(ty);
                phaseStatus.setTranslationY(ty);
                phaseStatus.setAlpha(1f - lockSettleFraction);
                scrollView.setAlpha(contentAlpha);
                bottomBox.setAlpha(contentAlpha);
            }

            @Override
            public void onPhaseLabelChanged(String label) {
                phaseStatus.setText(label);
            }

            @Override
            public void onTimelineCompleted(boolean cancelled) {
                isLockIntroAnimating = false;
                if (!cancelled) {
                    overlayLifecycleState = "LOCKED";
                    phaseStatus.setVisibility(View.GONE);
                    scrollView.setAlpha(1f);
                    bottomBox.setAlpha(1f);
                    if (!isVisualTest && lockId != null && !lockId.isEmpty()) {
                        // Persist introPlayed ONLY when intro animation genuinely finishes!
                        AppLockStore.markIntroPlayed(appContext, lockId);
                    }
                }
            }
        });
    }

    private void applySettledHeaderLockGeometry(LockAnimationView vectorLock, int containerH, float settleFraction) {
        float scale = 1f - 0.36f * settleFraction;
        vectorLock.setScaleX(scale);
        vectorLock.setScaleY(scale);
        vectorLock.setTranslationY(0f);
    }

    private void startUnlockSequence(String lockId, String pkg, String statusText) {
        if (isUnlockAnimating || overlayRootView == null || lockAnimView == null) return;
        isUnlockAnimating = true;
        isLockIntroAnimating = false;
        overlayLifecycleState = "UNLOCKING";
        mainHandler.removeCallbacks(countdownTicker);
        NativeAppLimitMonitor.getInstance(appContext).notifyOverlayStateChanged(true, true);

        if (badgeView != null) {
            badgeView.setText("锁定已解除");
        }
        if (countdownView != null) {
            countdownView.setText("剩余时间 00:00");
        }
        if (phaseStatusView != null) {
            phaseStatusView.setVisibility(View.VISIBLE);
            phaseStatusView.setAlpha(1f);
            phaseStatusView.setText(statusText);
        }

        DisplayMetrics dm = appContext.getResources().getDisplayMetrics();
        float centerOffset = Math.max(0f, dm.heightPixels * 0.16f);
        View scrollView = contentSection != null ? (View) contentSection.getParent() : null;
        FrameLayout root = overlayRootView;
        LockAnimationView vectorLock = lockAnimView;

        vectorLock.playUnlockSequence(new LockAnimationView.LockTimelineListener() {
            @Override
            public void onBackgroundAlphaChanged(float alpha) {
                if (root != null) {
                    root.setAlpha(alpha);
                }
            }

            @Override
            public void onContentRevealChanged(float contentAlpha, float lockSettleFraction) {
                // During unlock phase 1, lockSettleFraction drops 1 -> 0 so lock moves down to center and enlarges
                float scale = 1f - 0.36f * lockSettleFraction;
                float ty = centerOffset * (1f - lockSettleFraction);
                vectorLock.setScaleX(scale);
                vectorLock.setScaleY(scale);
                vectorLock.setTranslationY(ty);
                if (phaseStatusView != null) {
                    phaseStatusView.setTranslationY(ty);
                }
                if (scrollView != null) {
                    scrollView.setAlpha(contentAlpha);
                }
                if (bottomSection != null) {
                    bottomSection.setAlpha(contentAlpha);
                }
            }

            @Override
            public void onPhaseLabelChanged(String label) {
                if (phaseStatusView != null) {
                    phaseStatusView.setText(label);
                }
            }

            @Override
            public void onTimelineCompleted(boolean cancelled) {
                // Remove overlay and ActiveAppLock record ONLY when unlock animation completes cleanly
                isUnlockAnimating = false;
                if (!currentIsVisualTest) {
                    if (lockId != null && !lockId.isEmpty()) {
                        AppLockStore.removeActiveLockById(appContext, lockId);
                    } else if (pkg != null && !pkg.isEmpty()) {
                        AppLockStore.removeActiveLockByPackage(appContext, pkg);
                    }
                }
                dismissOverlayImmediate(false);
                NativeAppLimitMonitor.getInstance(appContext).notifyOverlayStateChanged(false, false);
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

            Button confirmBtn = buildActionButton("确认紧急退出", Color.parseColor("#EF4444"), Color.WHITE);
            LinearLayout.LayoutParams cLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(44)
            );
            cLp.topMargin = dp(8);
            confirmBtn.setLayoutParams(cLp);
            confirmBtn.setOnClickListener(v -> {
                String entered = pinInput.getText() != null ? pinInput.getText().toString().trim() : "";
                if (expectedPin.trim().equals(entered)) {
                    // Never log entered or expected PIN!
                    startUnlockSequence(lockId, targetPkg, "已通过紧急退出验证，正在解除锁定...");
                } else {
                    pinInput.setError("PIN 不正确");
                }
            });
            container.addView(confirmBtn);
        } else {
            Button confirmBtn = buildActionButton("确认本次紧急解除锁定", Color.parseColor("#EF4444"), Color.WHITE);
            LinearLayout.LayoutParams cLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(44)
            );
            confirmBtn.setLayoutParams(cLp);
            confirmBtn.setOnClickListener(v ->
                startUnlockSequence(lockId, targetPkg, "已触发紧急退出，正在解除锁定...")
            );
            container.addView(confirmBtn);
        }
    }

    private void openAiChatFromOverlay(String aiId) {
        navigationAuthorizedUntilElapsedMs = SystemClock.elapsedRealtime() + 5_000L;
        dismissOverlayImmediate(true);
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
        navigationAuthorizedUntilElapsedMs = SystemClock.elapsedRealtime() + 3_000L;
        dismissOverlayImmediate(true);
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
        if (cancelAnim && lockAnimView != null) {
            lockAnimView.cancelAnimation();
        }
        if (overlayRootView != null && activeWindowManager != null) {
            try {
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
        overlayLifecycleState = "IDLE";
        activeWindowTypeLabel = "NONE";
        overlayRootView = null;
        activeWindowManager = null;
        mainColumn = null;
        headerSection = null;
        contentSection = null;
        bottomSection = null;
        lockAnimView = null;
        badgeView = null;
        phaseStatusView = null;
        headerView = null;
        countdownView = null;
        adminView = null;
        reasonView = null;
        emergencyPanel = null;
        currentLockId = "";
        currentLockedPackage = "";
        lockedTargetPackage = "";
        currentIsVisualTest = false;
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
        gd.setColor(isDark ? Color.parseColor("#2563EB") : Color.parseColor("#0EA5E9"));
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

    private int getStatusBarHeight() {
        int resId = appContext.getResources().getIdentifier("status_bar_height", "dimen", "android");
        return resId > 0 ? appContext.getResources().getDimensionPixelSize(resId) : dp(28);
    }

    private int getNavigationBarHeight() {
        int resId = appContext.getResources().getIdentifier("navigation_bar_height", "dimen", "android");
        return resId > 0 ? appContext.getResources().getDimensionPixelSize(resId) : dp(24);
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
