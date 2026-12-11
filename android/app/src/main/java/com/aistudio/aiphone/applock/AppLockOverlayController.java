package com.aistudio.aiphone.applock;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ValueAnimator;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.util.DisplayMetrics;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import com.aistudio.aiphone.MainActivity;
import com.aistudio.aiphone.plugins.AndroidPermissionBridge;
import com.aistudio.aiphone.services.AiAccessibilityService;

import org.json.JSONObject;

import java.util.Locale;

/**
 * AppLockOverlayController
 * Manages the real Android timed app-lock overlay (strictly separate from desktop floating_bubble).
 *
 * Features:
 * - Attaches safely via AccessibilityOverlay (when AiAccessibilityService is active) or SYSTEM_ALERT_WINDOW fallback.
 * - Plays ~4000ms multi-phase intro animation on first lock entry (sets introPlayed = true immediately).
 * - Skips intro animation on subsequent re-entries to the locked app while still locked.
 * - Real 1-second countdown (`🔒 剩余时间 mm:ss`) surviving app kills, screen off, and reboots.
 * - Plays ~4000ms unlock animation on expiration or early unlock before releasing the overlay.
 * - Strict 2 main action buttons: 「前往聊天」 and 「返回主屏幕」, plus optional discreet emergency exit.
 */
public final class AppLockOverlayController implements AiAccessibilityService.ForegroundChangeListener {
    private static final String TAG = "AppLockOverlayCtrl";
    private static final long INTRO_ANIMATION_MS = 4000L;
    private static final long UNLOCK_ANIMATION_MS = 4000L;

    private static volatile AppLockOverlayController instance;

    private final Context appContext;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private WindowManager activeWindowManager;
    private View overlayRootView;
    private LinearLayout cardView;
    private TextView badgeView;
    private TextView headerView;
    private TextView countdownView;
    private TextView adminView;
    private TextView reasonView;
    private TextView animStatusView;
    private ProgressBar animProgressBar;
    private LinearLayout emergencyPanel;

    private String currentLockId = "";
    private String currentLockedPackage = "";
    private String currentAiId = "";
    private long currentLockEndTime = 0L;
    private boolean isUnlockAnimating = false;
    private ValueAnimator activeAnimator = null;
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
                countdownView.setText("🔒 剩余时间 " + formatMmSs(remainingMs));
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
        mainHandler.post(() -> dismissOverlayImmediate(false));
    }

    @Override
    public void onForegroundPackageChanged(String packageName, long timestampMs) {
        mainHandler.post(() -> evaluateForegroundPackage(packageName));
    }

    public void recheckNow() {
        mainHandler.post(() -> {
            String latestPkg = AiAccessibilityService.getLatestForegroundPackage();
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
        return overlayRootView != null;
    }

    public String getCurrentLockedPackage() {
        return currentLockedPackage;
    }

    public void triggerEarlyUnlockWithAnimation(String lockId) {
        mainHandler.post(() -> {
            if (overlayRootView != null && (lockId == null || lockId.isEmpty() || lockId.equals(currentLockId))) {
                startUnlockSequence(currentLockId, currentLockedPackage, "已收到提前解锁指令，正在恢复访问...");
            } else if (lockId != null && !lockId.isEmpty()) {
                AppLockStore.removeActiveLockById(appContext, lockId);
            }
        });
    }

    private void evaluateForegroundPackage(String pkg) {
        if (isUnlockAnimating) {
            return;
        }
        if (pkg == null || pkg.trim().isEmpty()) {
            dismissOverlayImmediate(false);
            return;
        }
        String trimmed = pkg.trim();
        // Never lock our own AI Phone app so the user can always chat with the AI or adjust permissions
        if (appContext.getPackageName().equals(trimmed)) {
            dismissOverlayImmediate(false);
            return;
        }

        long now = System.currentTimeMillis();
        JSONObject activeLock = AppLockStore.getActiveLockForPackage(appContext, trimmed, now);
        if (activeLock == null) {
            dismissOverlayImmediate(false);
            return;
        }

        String lockId = activeLock.optString("lockId", "");
        if (overlayRootView != null && lockId.equals(currentLockId)) {
            currentLockEndTime = activeLock.optLong("lockEndTime", now);
            return;
        }

        showOverlayForLock(activeLock);
    }

    private void showOverlayForLock(JSONObject lockObj) {
        dismissOverlayImmediate(false);

        WindowManager wm = resolveWindowManager();
        int windowType = resolveOverlayWindowType();
        if (wm == null || windowType == -1) {
            Log.w(TAG, "Cannot display app lock overlay: missing AccessibilityService or DrawOverApps permission");
            return;
        }

        String lockId = lockObj.optString("lockId", "");
        String targetPkg = lockObj.optString("targetPackage", "");
        String targetAppName = lockObj.optString("targetAppName", targetPkg);
        String aiId = lockObj.optString("aiId", "default_ai");
        String aiName = lockObj.optString("aiName", "AI 助手");
        String reason = lockObj.optString("reason", "连续使用时间已超过设定上限，先休息一下吧。");
        long endMs = lockObj.optLong("lockEndTime", System.currentTimeMillis() + 60_000L);
        boolean introPlayed = lockObj.optBoolean("introPlayed", false);
        boolean emergencyEnabled = lockObj.optBoolean("emergencyExitEnabled", false);
        String emergencyPin = lockObj.optString("emergencyPin", "");

        currentLockId = lockId;
        currentLockedPackage = targetPkg;
        currentAiId = aiId;
        currentLockEndTime = endMs;
        isUnlockAnimating = false;

        boolean isDark = (appContext.getResources().getConfiguration().uiMode
            & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;

        FrameLayout root = new FrameLayout(appContext);
        root.setBackgroundColor(Color.argb(215, 9, 13, 18));
        root.setClickable(true);
        root.setFocusable(true);
        root.setFocusableInTouchMode(true);

        LinearLayout card = new LinearLayout(appContext);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(22), dp(22), dp(22), dp(20));

        GradientDrawable cardBg = new GradientDrawable();
        cardBg.setCornerRadius(dp(26));
        cardBg.setColor(isDark ? Color.parseColor("#141923") : Color.parseColor("#FFFFFF"));
        cardBg.setStroke(dp(1), isDark ? Color.parseColor("#2A3548") : Color.parseColor("#D9EAF7"));
        card.setBackground(cardBg);
        card.setElevation(dp(18));

        // Lock Badge
        TextView badge = new TextView(appContext);
        badge.setText("🔒 应用限时锁定中");
        badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        badge.setTypeface(Typeface.DEFAULT_BOLD);
        badge.setTextColor(isDark ? Color.parseColor("#93C5FD") : Color.parseColor("#0369A1"));
        badge.setPadding(dp(12), dp(6), dp(12), dp(6));
        GradientDrawable badgeBg = new GradientDrawable();
        badgeBg.setCornerRadius(dp(99));
        badgeBg.setColor(isDark ? Color.parseColor("#1E293B") : Color.parseColor("#EAF7FF"));
        badge.setBackground(badgeBg);
        LinearLayout.LayoutParams badgeLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        badgeLp.gravity = Gravity.CENTER_HORIZONTAL;
        badge.setLayoutParams(badgeLp);
        card.addView(badge);

        // Header: [目标App名称] 被 [AI角色名] 锁定
        TextView header = new TextView(appContext);
        header.setText(targetAppName + " 被 " + aiName + " 锁定");
        header.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        header.setTypeface(Typeface.DEFAULT_BOLD);
        header.setTextColor(isDark ? Color.parseColor("#F8FAFC") : Color.parseColor("#1E293B"));
        header.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams headerLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        headerLp.topMargin = dp(14);
        header.setLayoutParams(headerLp);
        card.addView(header);

        // Countdown Pill
        TextView countdown = new TextView(appContext);
        countdown.setText("🔒 剩余时间 " + formatMmSs(Math.max(0L, endMs - System.currentTimeMillis())));
        countdown.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        countdown.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        countdown.setTextColor(isDark ? Color.parseColor("#FDE68A") : Color.parseColor("#B45309"));
        countdown.setGravity(Gravity.CENTER);
        countdown.setPadding(dp(14), dp(8), dp(14), dp(8));
        GradientDrawable cdBg = new GradientDrawable();
        cdBg.setCornerRadius(dp(14));
        cdBg.setColor(isDark ? Color.parseColor("#2A2112") : Color.parseColor("#FEF3C7"));
        cdBg.setStroke(dp(1), isDark ? Color.parseColor("#6B4E16") : Color.parseColor("#FDE68A"));
        countdown.setBackground(cdBg);
        LinearLayout.LayoutParams cdLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        cdLp.gravity = Gravity.CENTER_HORIZONTAL;
        cdLp.topMargin = dp(12);
        countdown.setLayoutParams(cdLp);
        card.addView(countdown);

        // Admin line
        TextView admin = new TextView(appContext);
        admin.setText("管理员：" + aiName);
        admin.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        admin.setTextColor(isDark ? Color.parseColor("#94A3B8") : Color.parseColor("#5B6B7C"));
        admin.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams adminLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        adminLp.topMargin = dp(8);
        admin.setLayoutParams(adminLp);
        card.addView(admin);

        // Dynamic AI Reason Box
        TextView reasonTv = new TextView(appContext);
        reasonTv.setText(reason);
        reasonTv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        reasonTv.setLineSpacing(dp(3), 1.0f);
        reasonTv.setTextColor(isDark ? Color.parseColor("#E2E8F0") : Color.parseColor("#334155"));
        reasonTv.setPadding(dp(14), dp(12), dp(14), dp(12));
        GradientDrawable reasonBg = new GradientDrawable();
        reasonBg.setCornerRadius(dp(16));
        reasonBg.setColor(isDark ? Color.parseColor("#0F172A") : Color.parseColor("#F7FBFF"));
        reasonBg.setStroke(dp(1), isDark ? Color.parseColor("#1E293B") : Color.parseColor("#D9EAF7"));
        reasonTv.setBackground(reasonBg);
        LinearLayout.LayoutParams reasonLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        reasonLp.topMargin = dp(14);
        reasonTv.setLayoutParams(reasonLp);
        card.addView(reasonTv);

        // 4s Intro / Unlock Animation Progress Row
        LinearLayout animBox = new LinearLayout(appContext);
        animBox.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams animBoxLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        animBoxLp.topMargin = dp(10);
        animBox.setLayoutParams(animBoxLp);

        TextView animStatus = new TextView(appContext);
        animStatus.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        animStatus.setGravity(Gravity.CENTER);
        animStatus.setTextColor(isDark ? Color.parseColor("#93C5FD") : Color.parseColor("#0284C7"));
        animBox.addView(animStatus);

        ProgressBar progressBar = new ProgressBar(appContext, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        LinearLayout.LayoutParams pbLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            dp(4)
        );
        pbLp.topMargin = dp(6);
        progressBar.setLayoutParams(pbLp);
        animBox.addView(progressBar);
        card.addView(animBox);

        // ONLY 2 Main Action Buttons: 「前往聊天」 & 「返回主屏幕」
        LinearLayout btnRow = new LinearLayout(appContext);
        btnRow.setOrientation(LinearLayout.HORIZONTAL);
        LinearLayout.LayoutParams btnRowLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        btnRowLp.topMargin = dp(18);
        btnRow.setLayoutParams(btnRowLp);

        Button chatBtn = buildActionButton(
            "前往聊天",
            Color.parseColor("#59B6E8"),
            Color.WHITE
        );
        LinearLayout.LayoutParams chatLp = new LinearLayout.LayoutParams(0, dp(44), 1f);
        chatLp.rightMargin = dp(6);
        chatBtn.setLayoutParams(chatLp);
        chatBtn.setOnClickListener(v -> openAiChatFromOverlay(aiId));
        btnRow.addView(chatBtn);

        Button homeBtn = buildActionButton(
            "返回主屏幕",
            isDark ? Color.parseColor("#1E293B") : Color.parseColor("#F1F5F9"),
            isDark ? Color.parseColor("#E2E8F0") : Color.parseColor("#334155")
        );
        LinearLayout.LayoutParams homeLp = new LinearLayout.LayoutParams(0, dp(44), 1f);
        homeLp.leftMargin = dp(6);
        homeBtn.setLayoutParams(homeLp);
        homeBtn.setOnClickListener(v -> goHomeFromOverlay());
        btnRow.addView(homeBtn);
        card.addView(btnRow);

        // Discreet optional emergency exit ONLY if configured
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
            emLink.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
            emLink.setTextColor(isDark ? Color.parseColor("#64748B") : Color.parseColor("#94A3B8"));
            emLink.setPadding(dp(8), dp(4), dp(8), dp(4));
            emLink.setOnClickListener(v -> showEmergencyConfirm(emergencyContainer, lockId, targetPkg, emergencyPin, isDark));
            emergencyContainer.addView(emLink);
            card.addView(emergencyContainer);
        }

        DisplayMetrics dm = appContext.getResources().getDisplayMetrics();
        int cardWidth = Math.min((int) (dm.widthPixels * 0.88f), dp(360));
        FrameLayout.LayoutParams cardLp = new FrameLayout.LayoutParams(
            cardWidth,
            FrameLayout.LayoutParams.WRAP_CONTENT
        );
        cardLp.gravity = Gravity.CENTER;
        root.addView(card, cardLp);

        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.MATCH_PARENT,
            windowType,
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
                | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT
        );
        lp.gravity = Gravity.CENTER;

        try {
            wm.addView(root, lp);
            activeWindowManager = wm;
            overlayRootView = root;
            cardView = card;
            badgeView = badge;
            headerView = header;
            countdownView = countdown;
            adminView = admin;
            reasonView = reasonTv;
            animStatusView = animStatus;
            animProgressBar = progressBar;
            emergencyPanel = emergencyContainer;

            mainHandler.removeCallbacks(countdownTicker);
            mainHandler.postDelayed(countdownTicker, 1000L);

            if (!introPlayed) {
                AppLockStore.markIntroPlayed(appContext, lockId);
                playIntroAnimation(root, card, animBox, animStatus, progressBar);
            } else {
                animBox.setVisibility(View.GONE);
                root.setAlpha(0f);
                card.setScaleX(0.95f);
                card.setScaleY(0.95f);
                root.animate().alpha(1f).setDuration(260L).start();
                card.animate().scaleX(1f).scaleY(1f).setDuration(280L)
                    .setInterpolator(new DecelerateInterpolator()).start();
            }
        } catch (Throwable t) {
            Log.e(TAG, "Failed to add app lock overlay", t);
            overlayRootView = null;
            activeWindowManager = null;
        }
    }

    private void playIntroAnimation(
        View root,
        LinearLayout card,
        LinearLayout animBox,
        TextView animStatus,
        ProgressBar progressBar
    ) {
        animBox.setVisibility(View.VISIBLE);
        animStatus.setText("正在启动限时专注锁屏 (约 4 秒)...");
        root.setAlpha(0f);
        card.setScaleX(0.84f);
        card.setScaleY(0.84f);
        card.setAlpha(0f);

        root.animate().alpha(1f).setDuration(600L).start();
        card.animate().alpha(1f).scaleX(1.03f).scaleY(1.03f).setDuration(750L)
            .setInterpolator(new DecelerateInterpolator())
            .withEndAction(() -> card.animate().scaleX(1f).scaleY(1f).setDuration(450L).start())
            .start();

        cancelActiveAnimator();
        ValueAnimator animator = ValueAnimator.ofFloat(0f, 1f);
        animator.setDuration(INTRO_ANIMATION_MS);
        animator.addUpdateListener(anim -> {
            float p = (float) anim.getAnimatedValue();
            progressBar.setProgress(Math.round(p * 100f));
            if (p < 0.35f) {
                animStatus.setText("正在接入限时锁定保护...");
            } else if (p < 0.72f) {
                float pulse = 1.0f + 0.025f * (float) Math.sin(p * Math.PI * 6f);
                if (badgeView != null) {
                    badgeView.setScaleX(pulse);
                    badgeView.setScaleY(pulse);
                }
                animStatus.setText("已接管当前应用访问权限，请先休息一下");
            } else {
                animStatus.setText("限时锁定已就绪");
            }
        });
        animator.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                if (badgeView != null) {
                    badgeView.setScaleX(1f);
                    badgeView.setScaleY(1f);
                }
                animBox.animate().alpha(0f).setDuration(300L).withEndAction(() -> animBox.setVisibility(View.GONE)).start();
            }
        });
        activeAnimator = animator;
        animator.start();
    }

    private void startUnlockSequence(String lockId, String pkg, String statusText) {
        if (isUnlockAnimating) return;
        isUnlockAnimating = true;
        mainHandler.removeCallbacks(countdownTicker);

        if (badgeView != null) {
            badgeView.setText("🔓 锁定已解除");
        }
        if (countdownView != null) {
            countdownView.setText("🔓 剩余时间 00:00");
        }
        if (animProgressBar != null && animStatusView != null) {
            View parent = (View) animStatusView.getParent();
            if (parent != null) {
                parent.setVisibility(View.VISIBLE);
                parent.setAlpha(1f);
            }
            animStatusView.setText(statusText);
            animProgressBar.setProgress(0);
        }

        cancelActiveAnimator();
        ValueAnimator animator = ValueAnimator.ofFloat(0f, 1f);
        animator.setDuration(UNLOCK_ANIMATION_MS);
        animator.addUpdateListener(anim -> {
            float p = (float) anim.getAnimatedValue();
            if (animProgressBar != null) {
                animProgressBar.setProgress(Math.round(p * 100f));
            }
            if (p > 0.7f && overlayRootView != null && cardView != null) {
                float fade = 1f - ((p - 0.7f) / 0.3f);
                overlayRootView.setAlpha(Math.max(0f, fade));
                float scale = 1f + 0.06f * ((p - 0.7f) / 0.3f);
                cardView.setScaleX(scale);
                cardView.setScaleY(scale);
            }
        });
        animator.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator animation) {
                if (lockId != null && !lockId.isEmpty()) {
                    AppLockStore.removeActiveLockById(appContext, lockId);
                } else if (pkg != null && !pkg.isEmpty()) {
                    AppLockStore.removeActiveLockByPackage(appContext, pkg);
                }
                isUnlockAnimating = false;
                dismissOverlayImmediate(false);
            }
        });
        activeAnimator = animator;
        animator.start();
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
            pinInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
            pinInput.setTextColor(isDark ? Color.WHITE : Color.BLACK);
            container.addView(pinInput);

            Button confirmBtn = buildActionButton("确认紧急退出", Color.parseColor("#EF4444"), Color.WHITE);
            confirmBtn.setOnClickListener(v -> {
                String entered = pinInput.getText() != null ? pinInput.getText().toString().trim() : "";
                if (expectedPin.trim().equals(entered)) {
                    startUnlockSequence(lockId, targetPkg, "已通过紧急退出验证，正在解除锁定...");
                } else {
                    pinInput.setError("PIN 不正确");
                }
            });
            container.addView(confirmBtn);
        } else {
            Button confirmBtn = buildActionButton("确认本次紧急解除锁定", Color.parseColor("#EF4444"), Color.WHITE);
            confirmBtn.setOnClickListener(v ->
                startUnlockSequence(lockId, targetPkg, "已触发紧急退出，正在解除锁定...")
            );
            container.addView(confirmBtn);
        }
    }

    private void openAiChatFromOverlay(String aiId) {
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

    private void dismissOverlayImmediate(boolean cancelAnim) {
        mainHandler.removeCallbacks(countdownTicker);
        if (cancelAnim) {
            cancelActiveAnimator();
            isUnlockAnimating = false;
        }
        if (overlayRootView != null && activeWindowManager != null) {
            try {
                activeWindowManager.removeViewImmediate(overlayRootView);
            } catch (Throwable ignored) {}
        }
        overlayRootView = null;
        activeWindowManager = null;
        cardView = null;
        badgeView = null;
        headerView = null;
        countdownView = null;
        adminView = null;
        reasonView = null;
        animStatusView = null;
        animProgressBar = null;
        emergencyPanel = null;
        currentLockId = "";
        currentLockedPackage = "";
    }

    private void cancelActiveAnimator() {
        if (activeAnimator != null) {
            try {
                activeAnimator.cancel();
            } catch (Throwable ignored) {}
            activeAnimator = null;
        }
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

    private Button buildActionButton(String text, int bgColor, int textColor) {
        Button btn = new Button(appContext);
        btn.setText(text);
        btn.setAllCaps(false);
        btn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        btn.setTypeface(Typeface.DEFAULT_BOLD);
        btn.setTextColor(textColor);
        GradientDrawable gd = new GradientDrawable();
        gd.setCornerRadius(dp(14));
        gd.setColor(bgColor);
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
