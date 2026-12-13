package com.aistudio.aiphone.applock;

import android.Manifest;
import android.app.AlarmManager;
import android.app.KeyguardManager;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;

import com.aistudio.aiphone.alarm.ScheduledAlarmManager;
import com.aistudio.aiphone.plugins.AndroidPermissionBridge;
import com.aistudio.aiphone.proactive.ProactiveNativeExecutor;
import com.aistudio.aiphone.services.AiAccessibilityService;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

/**
 * NativeAppLimitMonitor
 *
 * True Android-native background monitor and executor for AI timed app limits.
 * Completely independent of WebView / React / JavaScript timers and 15-minute evaluation cycles.
 *
 * State Machine:
 *   IDLE -> MONITORING -> THRESHOLD_REACHED -> WAITING_PERMISSION -> WARNING_SENT
 *     -> GRACE_PERIOD -> LOCKING -> LOCKED -> UNLOCKING -> IDLE
 */
public final class NativeAppLimitMonitor implements AiAccessibilityService.ForegroundChangeListener {
    private static final String TAG = "NativeAppLimitMonitor";
    private static final long TICK_INTERVAL_MS = 3_000L;
    private static final long COOLDOWN_AFTER_ATTEMPT_MS = 120_000L;
    private static final long ASK_TIMEOUT_MS = 45_000L;
    private static final String ASK_CHANNEL_ID = "ai_app_limit_ask_v1";
    private static final String ASK_CHANNEL_NAME = "AI应用限时询问";
    private static final int BASE_ASK_NOTIF_ID = 79100;

    public enum MonitorState {
        IDLE,
        MONITORING,
        THRESHOLD_REACHED,
        WAITING_PERMISSION,
        WARNING_SENT,
        GRACE_PERIOD,
        LOCKING,
        LOCKED,
        UNLOCKING
    }

    public interface InAppAskDispatcher {
        boolean dispatchInAppAsk(JSONObject askPayload);
    }

    private static final class AskWaiter {
        final CountDownLatch latch = new CountDownLatch(1);
        final int notificationId;
        volatile String decision = "PENDING"; // "ALLOW" | "DENY" | "TIMEOUT" | "PENDING"

        AskWaiter(int notificationId) {
            this.notificationId = notificationId;
        }
    }

    private static volatile NativeAppLimitMonitor instance;
    private static volatile InAppAskDispatcher inAppAskDispatcher = null;

    private final Context appContext;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final ExecutorService workerExecutor = Executors.newFixedThreadPool(2);
    private final Object stateLock = new Object();

    private final Map<String, Long> packageCooldownUntil = new ConcurrentHashMap<>();
    private final Map<String, AskWaiter> activeAskWaiters = new ConcurrentHashMap<>();

    private boolean isAttached = false;
    private MonitorState state = MonitorState.IDLE;
    private String currentMonitoredPackage = "";
    private String currentMonitoredAppName = "";
    private long continuousStartElapsedMs = 0L;
    private long continuousStartWallMs = 0L;

    private String pendingGraceId = "";
    private String pendingGracePackage = "";
    private long pendingGraceEndsAt = 0L;
    private int pendingGraceRequestCode = 0;
    private Runnable pendingGraceRunnable = null;

    private long lastWarningAt = 0L;
    private long lastLockAt = 0L;
    private String lastFailureReason = "";
    private String lastEventDetail = "等待前台应用监测";

    private final Runnable tickerRunnable = new Runnable() {
        @Override
        public void run() {
            synchronized (stateLock) {
                if (currentMonitoredPackage.isEmpty()) {
                    return;
                }
            }
            evaluateTick();
            synchronized (stateLock) {
                if (!currentMonitoredPackage.isEmpty() && isAttached) {
                    mainHandler.postDelayed(this, TICK_INTERVAL_MS);
                }
            }
        }
    };

    private final BroadcastReceiver screenStateReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null) return;
            String action = intent.getAction();
            if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                resetContinuousSession("屏幕关闭，停止并清零连续使用计时");
            } else if (Intent.ACTION_SCREEN_ON.equals(action) || Intent.ACTION_USER_PRESENT.equals(action)) {
                recheckNow();
            }
        }
    };

    private NativeAppLimitMonitor(Context context) {
        this.appContext = context.getApplicationContext();
        restorePersistedRuntime();
    }

    public static NativeAppLimitMonitor getInstance(Context context) {
        if (instance == null) {
            synchronized (NativeAppLimitMonitor.class) {
                if (instance == null) {
                    instance = new NativeAppLimitMonitor(context);
                }
            }
        }
        return instance;
    }

    public static void setInAppAskDispatcher(InAppAskDispatcher dispatcher) {
        inAppAskDispatcher = dispatcher;
    }

    public synchronized void attach() {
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
                Log.w(TAG, "register screenStateReceiver failed: " + t.getMessage());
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
        mainHandler.removeCallbacks(tickerRunnable);
    }

    @Override
    public void onForegroundPackageChanged(String packageName, long timestampMs) {
        mainHandler.post(() -> handleForegroundChanged(packageName));
    }

    public void recheckNow() {
        mainHandler.post(() -> {
            String fg = resolveCurrentForegroundPackage();
            handleForegroundChanged(fg);
        });
    }

    public void notifyConfigSynced() {
        recheckNow();
    }

    public void notifyOverlayStateChanged(boolean showing, boolean unlocking) {
        synchronized (stateLock) {
            if (unlocking) {
                setStateLocked(MonitorState.UNLOCKING, "正在播放约4秒解锁动画");
            } else if (showing) {
                setStateLocked(MonitorState.LOCKED, "已显示全屏锁定覆盖层");
            } else if (state == MonitorState.LOCKED || state == MonitorState.UNLOCKING) {
                setStateLocked(MonitorState.IDLE, "锁定覆盖层已关闭");
            }
        }
    }

    private void handleForegroundChanged(String rawPkg) {
        String pkg = rawPkg != null ? rawPkg.trim() : "";

        // Never reset continuous timing when screen is off -> reset instead so screen-off never counts
        if (!isScreenInteractiveAndUnlocked()) {
            resetContinuousSession("息屏或锁屏状态，重置连续计时");
            return;
        }

        // Ignore own package when overlay event guard is active so our overlay doesn't break target app timing
        if (appContext.getPackageName().equals(pkg)
            && AppLockOverlayController.getInstance(appContext).shouldIgnoreOwnPackageWindowEvent()) {
            return;
        }

        if (pkg.isEmpty()) {
            resetContinuousSession("前台应用为空，停止计时");
            return;
        }

        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(appContext)) {
            pauseAndClearActiveSession("已开启「今天别打扰我」，暂停应用限时监测");
            return;
        }

        // Check active lock first
        JSONObject activeLock = AppLockStore.getActiveLockForPackage(appContext, pkg, System.currentTimeMillis());
        if (activeLock != null) {
            synchronized (stateLock) {
                stopTickerLocked();
                currentMonitoredPackage = "";
                currentMonitoredAppName = "";
                continuousStartElapsedMs = 0L;
                continuousStartWallMs = 0L;
                setStateLocked(MonitorState.LOCKED, "目标应用【" + pkg + "】处于有效锁定中");
            }
            return;
        }

        boolean monitoringEnabled = AppLockStore.isMonitoringEnabled(appContext);
        boolean limitEnabled = AppLockStore.isAppLimitEnabled(appContext);
        boolean dnd = AppLockStore.isDndToday(appContext);

        if (!monitoringEnabled || !limitEnabled || dnd) {
            resetContinuousSession(dnd ? "今天别打扰我已开启，暂停限时监测" : "应用监测或限时锁定总开关已关闭");
            return;
        }

        Set<String> monitoredSet = AppLockStore.getMonitoredPackagesSet(appContext);
        if (!monitoredSet.contains(pkg)) {
            resetContinuousSession("前台应用【" + pkg + "】不在受管控名单中");
            return;
        }

        // Entering or switching monitored app: never merge durations across apps!
        String appName = resolveAppLabel(pkg);
        synchronized (stateLock) {
            if (!pkg.equals(currentMonitoredPackage)) {
                currentMonitoredPackage = pkg;
                currentMonitoredAppName = appName;
                continuousStartElapsedMs = SystemClock.elapsedRealtime();
                continuousStartWallMs = System.currentTimeMillis();
                if (state == MonitorState.IDLE || state == MonitorState.LOCKED || state == MonitorState.UNLOCKING) {
                    setStateLocked(MonitorState.MONITORING, "开始连续监测【" + appName + "】");
                }
                AppLockStore.appendMonitorLog(appContext, state.name(), pkg, appName, "START_MONITOR",
                    "切换至受管控应用，从 0 重新开始连续计时", "");
                persistRuntimeLocked();
                startTickerLocked();
            } else if (continuousStartElapsedMs <= 0L) {
                continuousStartElapsedMs = SystemClock.elapsedRealtime();
                continuousStartWallMs = System.currentTimeMillis();
                startTickerLocked();
            }
        }
        evaluateTick();
    }

    private void evaluateTick() {
        if (!isScreenInteractiveAndUnlocked()) {
            resetContinuousSession("检测到息屏或锁屏，清零连续计时");
            return;
        }

        // Reconcile actual current foreground package every tick
        String realFg = resolveCurrentForegroundPackage();
        if (!realFg.isEmpty() && !realFg.equals(currentMonitoredPackage)) {
            if (!(appContext.getPackageName().equals(realFg)
                && AppLockOverlayController.getInstance(appContext).shouldIgnoreOwnPackageWindowEvent())) {
                handleForegroundChanged(realFg);
                return;
            }
        }

        String pkg;
        String appName;
        long elapsedMs;
        synchronized (stateLock) {
            if (currentMonitoredPackage.isEmpty() || continuousStartElapsedMs <= 0L) {
                return;
            }
            if (state != MonitorState.MONITORING) {
                return;
            }
            pkg = currentMonitoredPackage;
            appName = currentMonitoredAppName;
            elapsedMs = Math.max(0L, SystemClock.elapsedRealtime() - continuousStartElapsedMs);
        }

        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(appContext)) {
            pauseAndClearActiveSession("已开启「今天别打扰我」，暂停应用限时监测");
            return;
        }

        if (!AppLockStore.isMonitoringEnabled(appContext)
            || !AppLockStore.isAppLimitEnabled(appContext)
            || AppLockStore.isDndToday(appContext)
            || !AppLockStore.isPackageMonitored(appContext, pkg)) {
            resetContinuousSession("配置变更或目标移出监测名单");
            return;
        }

        if (AppLockStore.getActiveLockForPackage(appContext, pkg, System.currentTimeMillis()) != null) {
            synchronized (stateLock) {
                setStateLocked(MonitorState.LOCKED, "目标应用已有生效中的锁定");
            }
            return;
        }

        long cooldown = packageCooldownUntil.getOrDefault(pkg, 0L);
        if (SystemClock.elapsedRealtime() < cooldown) {
            return;
        }

        int thresholdMinutes = AppLockStore.getThresholdMinutes(appContext);
        long thresholdMs = thresholdMinutes * 60_000L;
        if (elapsedMs < thresholdMs) {
            return;
        }

        int continuousMinutes = Math.max(thresholdMinutes, (int) (elapsedMs / 60_000L));
        triggerThresholdPipeline(pkg, appName, continuousMinutes, thresholdMinutes, false);
    }

    /**
     * Real full pipeline entry (both automatic threshold reach and manual "模拟达到使用阈值" test).
     * Never bypasses config checks, AI selection, permission/ASK, warning copy, grace countdown, or re-check.
     */
    public JSONObject simulateThresholdReached(String preferredPackage, String preferredAppName) {
        JSONObject out = new JSONObject();
        try {
            if (!AppLockStore.isMonitoringEnabled(appContext)) {
                return buildSimResult(false, "MONITORING_DISABLED", "「应用使用监测」总开关已关闭，请先开启后再模拟。");
            }
            if (!AppLockStore.isAppLimitEnabled(appContext)) {
                return buildSimResult(false, "APP_LIMIT_DISABLED", "「AI 限时锁定」开关已关闭，请先开启后再模拟。");
            }
            com.aistudio.aiphone.guard.AiCapabilityGuard.GuardResult guard =
                com.aistudio.aiphone.guard.AiCapabilityGuard.canExecute(appContext, "AI 限时提醒与锁定");
            if (!guard.allowed) {
                return buildSimResult(false, guard.errorCode, guard.reason);
            }
            if (AppLockStore.isDndToday(appContext)) {
                return buildSimResult(false, com.aistudio.aiphone.guard.AiCapabilityGuard.ERROR_CODE_PAUSED,
                    "「今天别打扰我」已开启，已拦截限时提醒与锁定。");
            }
            Set<String> monitored = AppLockStore.getMonitoredPackagesSet(appContext);
            if (monitored.isEmpty()) {
                return buildSimResult(false, "NO_MONITORED_APPS", "当前「应用使用监测」尚未勾选任何受管控 APP，请前往勾选后再测试。");
            }

            String targetPkg = (preferredPackage != null && monitored.contains(preferredPackage.trim()))
                ? preferredPackage.trim()
                : monitored.iterator().next();
            String targetName = (preferredAppName != null && !preferredAppName.trim().isEmpty())
                ? preferredAppName.trim()
                : resolveAppLabel(targetPkg);

            int thresholdMinutes = AppLockStore.getThresholdMinutes(appContext);
            AppLockStore.appendMonitorLog(appContext, state.name(), targetPkg, targetName, "SIMULATE_THRESHOLD",
                "用户触发完整阈值链路测试（目标：" + targetName + "）", "");

            triggerThresholdPipeline(targetPkg, targetName, thresholdMinutes, thresholdMinutes, true);

            out.put("success", true);
            out.put("targetPackage", targetPkg);
            out.put("targetAppName", targetName);
            out.put("graceSeconds", AppLockStore.getGraceSeconds(appContext));
            out.put("message", "已触发完整原生阈值流程：目标【" + targetName + "】，宽限倒计时 "
                + AppLockStore.getGraceSeconds(appContext) + " 秒后复查前台应用。");
            return out;
        } catch (Throwable t) {
            return buildSimResult(false, "SIMULATE_ERROR", t.getMessage() != null ? t.getMessage() : "模拟触发失败");
        }
    }

    private JSONObject buildSimResult(boolean ok, String code, String msg) {
        JSONObject obj = new JSONObject();
        try {
            obj.put("success", ok);
            obj.put("errorCode", code);
            obj.put("message", msg);
        } catch (Exception ignored) {}
        return obj;
    }

    private void triggerThresholdPipeline(
        String pkg,
        String appName,
        int continuousMinutes,
        int thresholdMinutes,
        boolean isSimulation
    ) {
        packageCooldownUntil.put(pkg, SystemClock.elapsedRealtime() + COOLDOWN_AFTER_ATTEMPT_MS);

        synchronized (stateLock) {
            if (!isSimulation && state != MonitorState.MONITORING) {
                return;
            }
            setStateLocked(MonitorState.THRESHOLD_REACHED,
                "【" + appName + "】连续使用达 " + continuousMinutes + " 分钟（阈值 " + thresholdMinutes + " 分钟）");
        }

        AppLockStore.appendMonitorLog(appContext, MonitorState.THRESHOLD_REACHED.name(), pkg, appName,
            "THRESHOLD_REACHED", "连续使用 " + continuousMinutes + "m >= " + thresholdMinutes + "m", "");

        workerExecutor.execute(() -> runThresholdFlowWorker(pkg, appName, continuousMinutes, thresholdMinutes, isSimulation));
    }

    private void runThresholdFlowWorker(
        String pkg,
        String appName,
        int continuousMinutes,
        int thresholdMinutes,
        boolean isSimulation
    ) {
        try {
            if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(appContext)) {
                pauseAndClearActiveSession("已开启「今天别打扰我」，终止限时流程");
                return;
            }
            JSONObject cfg = AppLockStore.getConfigObject(appContext);
            int graceSeconds = Math.max(10, cfg.optInt("graceSeconds", 45));
            int lockDurationMinutes = Math.max(1, cfg.optInt("lockDurationMinutes", 15));

            JSONObject selectedAi = selectManagingAi(cfg);
            if (selectedAi == null) {
                String reason = "没有可用且未被禁止(app_time_limit != DENY)的 AI 管理员";
                recordFailure(pkg, appName, "NO_PERMITTED_AI", reason);
                ProactiveNativeExecutor.enqueueAppLimitChatAndActivity(
                    appContext,
                    "system",
                    "系统主控",
                    null,
                    "限时检查【" + appName + "】",
                    "连续使用达 " + continuousMinutes + " 分钟",
                    "BLOCKED",
                    reason,
                    reason,
                    "applock_noai_" + System.currentTimeMillis(),
                    System.currentTimeMillis(),
                    false
                );
                restoreIdleOrMonitoringLocked(pkg);
                return;
            }

            String aiId = selectedAi.optString("aiId", "default_ai");
            String aiName = selectedAi.optString("aiName", "AI 管理员");
            String permLevel = selectedAi.optString("appTimeLimitPermission", "ASK");

            if ("DENY".equalsIgnoreCase(permLevel)) {
                String reason = "AI【" + aiName + "】的「限制指定App的使用时间」权限为禁止 (DENY)";
                recordFailure(pkg, appName, "PERMISSION_DENIED", reason);
                ProactiveNativeExecutor.enqueueAppLimitChatAndActivity(
                    appContext, aiId, aiName, null,
                    "限时锁定【" + appName + "】",
                    "连续使用达 " + continuousMinutes + " 分钟",
                    "BLOCKED", reason, reason,
                    "applock_deny_" + System.currentTimeMillis(),
                    System.currentTimeMillis(), false
                );
                restoreIdleOrMonitoringLocked(pkg);
                return;
            }

            if ("ASK".equalsIgnoreCase(permLevel)) {
                synchronized (stateLock) {
                    setStateLocked(MonitorState.WAITING_PERMISSION,
                        "权限为每次询问，等待用户确认是否允许【" + aiName + "】提醒并锁定【" + appName + "】");
                }
                String askDecision = requestAskAuthorizationBlocking(
                    aiId, aiName, pkg, appName, thresholdMinutes, lockDurationMinutes
                );
                if (!"ALLOW".equals(askDecision)) {
                    String failMsg = "TIMEOUT".equals(askDecision)
                        ? "每次询问等待超过 45 秒未响应，已默认拒绝"
                        : "用户在询问提示中拒绝了本次限时提醒与锁定";
                    recordFailure(pkg, appName, "PERMISSION_ASK_" + askDecision, failMsg);
                    ProactiveNativeExecutor.enqueueAppLimitChatAndActivity(
                        appContext, aiId, aiName, null,
                        "请求限时提醒并锁定【" + appName + "】",
                        "连续使用达 " + continuousMinutes + " 分钟",
                        "BLOCKED", failMsg, failMsg,
                        "applock_ask_deny_" + System.currentTimeMillis(),
                        System.currentTimeMillis(), false
                    );
                    restoreIdleOrMonitoringLocked(pkg);
                    return;
                }
            }

            // Re-check before sending warning
            if (AppLockStore.isDndToday(appContext)
                || !AppLockStore.isMonitoringEnabled(appContext)
                || !AppLockStore.isAppLimitEnabled(appContext)) {
                recordFailure(pkg, appName, "STOPPED_BEFORE_WARNING", "状态变更或免打扰开启，终止发送提醒");
                restoreIdleOrMonitoringLocked(pkg);
                return;
            }

            // Generate in-persona warning text natively via configured text LLM API
            ProactiveNativeExecutor.AppLockCopyResult copyRes = ProactiveNativeExecutor.generateAppLockCopyNative(
                appContext,
                cfg,
                selectedAi,
                appName,
                pkg,
                thresholdMinutes,
                continuousMinutes,
                graceSeconds,
                lockDurationMinutes,
                "warning"
            );

            long warnTs = System.currentTimeMillis();
            lastWarningAt = warnTs;
            if (!copyRes.success && !copyRes.fallbackReason.isEmpty()) {
                AppLockStore.appendMonitorLog(appContext, MonitorState.WARNING_SENT.name(), pkg, appName,
                    "WARNING_FALLBACK", copyRes.fallbackReason, "LLM_FALLBACK");
            }

            String warnEventId = "applock_warn_" + pkg + "_" + warnTs;
            ProactiveNativeExecutor.enqueueAppLimitChatAndActivity(
                appContext,
                aiId,
                aiName,
                copyRes.text,
                "发送限时前提醒【" + appName + "】",
                "连续使用 " + continuousMinutes + " 分钟 >= " + thresholdMinutes + " 分钟",
                "SENT",
                null,
                null,
                warnEventId,
                warnTs,
                true
            );

            AndroidPermissionBridge.postBackgroundAiNotification(
                appContext,
                aiId,
                aiName + " 提醒你休息一下",
                copyRes.text,
                warnTs,
                warnEventId
            );

            synchronized (stateLock) {
                setStateLocked(MonitorState.WARNING_SENT, "已由【" + aiName + "】发送限时前提醒，准备进入宽限倒计时");
                persistRuntimeLocked();
            }
            AppLockStore.appendMonitorLog(appContext, MonitorState.WARNING_SENT.name(), pkg, appName,
                "WARNING_SENT", "已发送预警通知与聊天消息，宽限期 " + graceSeconds + " 秒", "");

            startDualGraceCountdown(pkg, appName, aiId, aiName, continuousMinutes, thresholdMinutes, graceSeconds, lockDurationMinutes);
        } catch (Throwable t) {
            recordFailure(pkg, appName, "PIPELINE_EXCEPTION", t.getClass().getSimpleName() + ": " + t.getMessage());
            restoreIdleOrMonitoringLocked(pkg);
        }
    }

    private void startDualGraceCountdown(
        String pkg,
        String appName,
        String aiId,
        String aiName,
        int continuousMinutes,
        int thresholdMinutes,
        int graceSeconds,
        int lockDurationMinutes
    ) {
        String graceId = "grace_" + System.currentTimeMillis() + "_" + Math.abs(pkg.hashCode());
        long graceMs = Math.max(10, graceSeconds) * 1000L;
        long endsAtWall = System.currentTimeMillis() + graceMs;

        synchronized (stateLock) {
            cancelPendingGraceLocked();
            pendingGraceId = graceId;
            pendingGracePackage = pkg;
            pendingGraceEndsAt = endsAtWall;
            pendingGraceRequestCode = Math.abs(graceId.hashCode());
            if (pendingGraceRequestCode == 0) pendingGraceRequestCode = 66101;
            pendingGraceRunnable = () -> onGracePeriodExpired(
                graceId, pkg, appName, aiId, aiName, continuousMinutes, thresholdMinutes, lockDurationMinutes
            );
            setStateLocked(MonitorState.GRACE_PERIOD,
                "宽限期倒计时 " + graceSeconds + " 秒中（目标：" + appName + "）");
            persistRuntimeLocked();
            mainHandler.postDelayed(pendingGraceRunnable, graceMs);
        }

        // Register AlarmManager backup in case process sleeps during grace countdown
        try {
            AlarmManager am = (AlarmManager) appContext.getSystemService(Context.ALARM_SERVICE);
            if (am != null) {
                Intent intent = new Intent(appContext, AppLimitGraceReceiver.class);
                intent.setAction(AppLimitGraceReceiver.ACTION_GRACE_EXPIRED);
                intent.putExtra(AppLimitGraceReceiver.EXTRA_GRACE_ID, graceId);
                intent.putExtra(AppLimitGraceReceiver.EXTRA_TARGET_PACKAGE, pkg);
                intent.putExtra(AppLimitGraceReceiver.EXTRA_TARGET_APP_NAME, appName);
                intent.putExtra(AppLimitGraceReceiver.EXTRA_AI_ID, aiId);
                intent.putExtra(AppLimitGraceReceiver.EXTRA_AI_NAME, aiName);
                intent.putExtra(AppLimitGraceReceiver.EXTRA_CONT_MINUTES, continuousMinutes);
                intent.putExtra(AppLimitGraceReceiver.EXTRA_THRESHOLD_MINUTES, thresholdMinutes);
                intent.putExtra(AppLimitGraceReceiver.EXTRA_LOCK_DURATION_MINUTES, lockDurationMinutes);

                int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    piFlags |= PendingIntent.FLAG_IMMUTABLE;
                }
                PendingIntent pi = PendingIntent.getBroadcast(appContext, pendingGraceRequestCode, intent, piFlags);
                long triggerAtWall = System.currentTimeMillis() + graceMs;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !am.canScheduleExactAlarms()) {
                        am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtWall, pi);
                    } else {
                        am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtWall, pi);
                    }
                } else {
                    am.set(AlarmManager.RTC_WAKEUP, triggerAtWall, pi);
                }
            }
        } catch (Throwable t) {
            Log.w(TAG, "Backup AlarmManager grace setup failed: " + t.getMessage());
        }
    }

    public void onGracePeriodExpired(
        String graceId,
        String pkg,
        String appName,
        String aiId,
        String aiName,
        int continuousMinutes,
        int thresholdMinutes,
        int lockDurationMinutes
    ) {
        if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(appContext)) {
            pauseAndClearActiveSession("已开启「今天别打扰我」，取消宽限期锁定");
            return;
        }
        synchronized (stateLock) {
            if (!graceId.equals(pendingGraceId)) {
                return;
            }
            cancelPendingGraceLocked();
        }

        workerExecutor.execute(() -> {
            try {
                if (com.aistudio.aiphone.guard.AiCapabilityGuard.isPaused(appContext)
                    || AppLockStore.isDndToday(appContext)
                    || !AppLockStore.isMonitoringEnabled(appContext)
                    || !AppLockStore.isAppLimitEnabled(appContext)
                    || !AppLockStore.isPackageMonitored(appContext, pkg)) {
                    recordFailure(pkg, appName, "GRACE_CANCELLED_CONFIG", "宽限期结束，但免打扰开启或配置已关闭");
                    restoreIdleOrMonitoringLocked(pkg);
                    return;
                }

                if (!isScreenInteractiveAndUnlocked()) {
                    String msg = "宽限期结束，检测到屏幕已熄灭或锁定，取消锁定【" + appName + "】";
                    AppLockStore.appendMonitorLog(appContext, MonitorState.IDLE.name(), pkg, appName,
                        "GRACE_CANCELLED_SCREEN_OFF", msg, "");
                    lastEventDetail = msg;
                    restoreIdleOrMonitoringLocked("");
                    return;
                }

                String currentFg = resolveCurrentForegroundPackage();
                if (!pkg.equals(currentFg)) {
                    String msg = "宽限期结束，当前真实前台为【" + (currentFg.isEmpty() ? "桌面/未知" : currentFg)
                        + "】，用户已离开目标应用【" + appName + "】，取消锁定";
                    AppLockStore.appendMonitorLog(appContext, MonitorState.IDLE.name(), pkg, appName,
                        "GRACE_CANCELLED_LEFT_APP", msg, "");
                    ProactiveNativeExecutor.enqueueAppLimitChatAndActivity(
                        appContext,
                        aiId,
                        aiName,
                        null,
                        "宽限期结束复查【" + appName + "】",
                        "宽限期结束前台检查",
                        "SENT",
                        null,
                        null,
                        "applock_left_" + System.currentTimeMillis(),
                        System.currentTimeMillis(),
                        false
                    );
                    lastEventDetail = msg;
                    restoreIdleOrMonitoringLocked(currentFg);
                    return;
                }

                if (!AppLockStore.isEnforcementEnabled()) {
                    String msg = "已达到使用阈值；全屏应用锁定已停用，仅保留提醒，不执行触摸遮罩";
                    AppLockStore.clearAllActiveLocks(appContext);
                    AppLockStore.appendMonitorLog(appContext, MonitorState.IDLE.name(), pkg, appName,
                        "FULLSCREEN_LOCK_DISABLED", msg, "SAFETY_KILL_SWITCH");
                    lastEventDetail = msg;
                    restoreIdleOrMonitoringLocked(currentFg);
                    return;
                }

                // User is still on the target app! Transition -> LOCKING
                synchronized (stateLock) {
                    setStateLocked(MonitorState.LOCKING, "宽限期结束仍停留在【" + appName + "】，正在激活全屏锁定");
                }

                JSONObject cfg = AppLockStore.getConfigObject(appContext);
                JSONObject aiManager = findAiManagerById(cfg, aiId);
                if (aiManager == null) {
                    aiManager = new JSONObject();
                    aiManager.put("aiId", aiId);
                    aiManager.put("aiName", aiName);
                }

                ProactiveNativeExecutor.AppLockCopyResult lockCopy = ProactiveNativeExecutor.generateAppLockCopyNative(
                    appContext,
                    cfg,
                    aiManager,
                    appName,
                    pkg,
                    thresholdMinutes,
                    continuousMinutes,
                    AppLockStore.getGraceSeconds(appContext),
                    lockDurationMinutes,
                    "lock"
                );

                long now = System.currentTimeMillis();
                long endMs = now + Math.max(1, lockDurationMinutes) * 60_000L;
                String lockId = "lock_" + now + "_" + Math.abs(pkg.hashCode());

                JSONObject lockObj = new JSONObject();
                lockObj.put("lockId", lockId);
                lockObj.put("targetPackage", pkg);
                lockObj.put("targetAppName", appName);
                lockObj.put("aiId", aiId);
                lockObj.put("aiName", aiName);
                lockObj.put("aiAvatar", AppLockStore.getAiAvatar(appContext, aiId));
                lockObj.put("reason", lockCopy.text);
                lockObj.put("lockStartTime", now);
                lockObj.put("lockEndTime", endMs);
                lockObj.put("introPlayed", false);
                lockObj.put("earlyUnlockAllowed", cfg.optBoolean("earlyUnlockAllowed", true));
                lockObj.put("emergencyExitEnabled", cfg.optBoolean("emergencyExitEnabled", true));
                lockObj.put("emergencyPin", cfg.optString("emergencyPin", ""));

                AppLockStore.upsertActiveLock(appContext, lockObj);
                lastLockAt = now;

                // Register OS backup unlock alarm so expiration unlocks even after process kill
                try {
                    JSONObject alarmObj = new JSONObject();
                    alarmObj.put("id", "unlock_" + lockId);
                    alarmObj.put("aiId", aiId);
                    alarmObj.put("aiName", aiName);
                    alarmObj.put("title", "到期解锁 " + appName);
                    alarmObj.put("message", appName + " 的限时锁定已到期");
                    alarmObj.put("triggerAtMs", endMs);
                    alarmObj.put("repeatDaily", false);
                    alarmObj.put("actionType", "unlock_app_lock");
                    JSONObject pJson = new JSONObject();
                    pJson.put("lockId", lockId);
                    pJson.put("targetPackage", pkg);
                    alarmObj.put("payloadJson", pJson.toString());
                    alarmObj.put("enabled", true);
                    ScheduledAlarmManager.scheduleAlarm(appContext, alarmObj);
                } catch (Throwable t) {
                    Log.w(TAG, "schedule backup unlock alarm failed: " + t.getMessage());
                }

                String lockEventId = "applock_exec_" + lockId;
                ProactiveNativeExecutor.enqueueAppLimitChatAndActivity(
                    appContext,
                    aiId,
                    aiName,
                    null,
                    "限时锁定【" + appName + "】" + lockDurationMinutes + " 分钟",
                    "宽限期结束仍停留在目标应用（已连续 " + continuousMinutes + " 分钟）",
                    "SENT",
                    null,
                    null,
                    lockEventId,
                    now,
                    false
                );

                AndroidPermissionBridge.postBackgroundAiNotification(
                    appContext,
                    aiId,
                    appName + " 已被 " + aiName + " 锁定",
                    lockCopy.text,
                    now,
                    lockEventId
                );

                synchronized (stateLock) {
                    setStateLocked(MonitorState.LOCKED, "已触发【" + appName + "】全屏锁定（" + lockDurationMinutes + " 分钟）");
                    persistRuntimeLocked();
                }

                AppLockStore.appendMonitorLog(appContext, MonitorState.LOCKED.name(), pkg, appName,
                    "LOCK_ACTIVATED", "成功触发全屏锁定，到期时间戳 " + endMs, "");

                AppLockOverlayController.getInstance(appContext).attach(appContext);
                AppLockOverlayController.getInstance(appContext).recheckNow();
            } catch (Throwable t) {
                recordFailure(pkg, appName, "LOCK_ACTIVATION_ERROR", t.getClass().getSimpleName() + ": " + t.getMessage());
                restoreIdleOrMonitoringLocked(pkg);
            }
        });
    }

    private String requestAskAuthorizationBlocking(
        String aiId,
        String aiName,
        String pkg,
        String appName,
        int thresholdMinutes,
        int lockDurationMinutes
    ) {
        String askId = "applimit_ask_" + System.currentTimeMillis() + "_" + Math.abs((aiId + "_" + pkg).hashCode());
        int notifId = BASE_ASK_NOTIF_ID + (Math.abs(askId.hashCode()) % 900);
        AskWaiter waiter = new AskWaiter(notifId);
        activeAskWaiters.put(askId, waiter);

        boolean dispatchedInApp = false;
        InAppAskDispatcher dispatcher = inAppAskDispatcher;
        if (dispatcher != null && AppLockOverlayController.getInstance(appContext).isMainActivityActuallyForeground()) {
            try {
                JSONObject payload = new JSONObject();
                payload.put("askId", askId);
                payload.put("aiId", aiId);
                payload.put("aiName", aiName);
                payload.put("targetPackage", pkg);
                payload.put("targetAppName", appName);
                payload.put("thresholdMinutes", thresholdMinutes);
                payload.put("lockDurationMinutes", lockDurationMinutes);
                payload.put("timeoutMs", ASK_TIMEOUT_MS);
                dispatchedInApp = dispatcher.dispatchInAppAsk(payload);
            } catch (Throwable ignored) {}
        }

        if (!dispatchedInApp) {
            boolean posted = postBackgroundAskNotification(askId, notifId, aiName, appName, thresholdMinutes, lockDurationMinutes);
            if (!posted) {
                activeAskWaiters.remove(askId);
                return "DENY";
            }
        }

        try {
            boolean completed = waiter.latch.await(ASK_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            if (!completed && "PENDING".equals(waiter.decision)) {
                waiter.decision = "TIMEOUT";
            }
            return waiter.decision;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return "DENY";
        } finally {
            activeAskWaiters.remove(askId);
            cancelNotificationSafely(notifId);
        }
    }

    public void completeBackgroundAsk(String askId, String decision) {
        if (askId == null || askId.trim().isEmpty()) return;
        AskWaiter waiter = activeAskWaiters.get(askId.trim());
        if (waiter != null) {
            waiter.decision = "ALLOW".equalsIgnoreCase(decision) ? "ALLOW" : "DENY";
            waiter.latch.countDown();
            cancelNotificationSafely(waiter.notificationId);
        }
    }

    private boolean postBackgroundAskNotification(
        String askId,
        int notifId,
        String aiName,
        String appName,
        int thresholdMinutes,
        int lockDurationMinutes
    ) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                if (ContextCompat.checkSelfPermission(appContext, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                    return false;
                }
            }
            NotificationManagerCompat nmCompat = NotificationManagerCompat.from(appContext);
            if (!nmCompat.areNotificationsEnabled()) return false;

            NotificationManager nm = (NotificationManager) appContext.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(ASK_CHANNEL_ID) == null) {
                NotificationChannel ch = new NotificationChannel(
                    ASK_CHANNEL_ID,
                    ASK_CHANNEL_NAME,
                    NotificationManager.IMPORTANCE_HIGH
                );
                ch.setDescription("AI 请求暂时锁定超过时长限制的应用时展示允许/拒绝确认通知");
                ch.setShowBadge(true);
                nm.createNotificationChannel(ch);
            }

            int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                piFlags |= PendingIntent.FLAG_IMMUTABLE;
            }

            Intent allowIntent = new Intent(appContext, AppLimitAskReceiver.class);
            allowIntent.setAction(AppLimitAskReceiver.ACTION_ALLOW);
            allowIntent.putExtra(AppLimitAskReceiver.EXTRA_ASK_ID, askId);
            allowIntent.putExtra(AppLimitAskReceiver.EXTRA_NOTIF_ID, notifId);
            PendingIntent allowPi = PendingIntent.getBroadcast(appContext, notifId * 10 + 1, allowIntent, piFlags);

            Intent denyIntent = new Intent(appContext, AppLimitAskReceiver.class);
            denyIntent.setAction(AppLimitAskReceiver.ACTION_DENY);
            denyIntent.putExtra(AppLimitAskReceiver.EXTRA_ASK_ID, askId);
            denyIntent.putExtra(AppLimitAskReceiver.EXTRA_NOTIF_ID, notifId);
            PendingIntent denyPi = PendingIntent.getBroadcast(appContext, notifId * 10 + 2, denyIntent, piFlags);

            String title = aiName + "想在你继续使用后暂时锁定这个APP";
            String body = "你已连续使用【" + appName + "】达 " + thresholdMinutes + " 分钟。允许 " + aiName
                + " 提醒并在宽限期后锁定 " + lockDurationMinutes + " 分钟吗？(45秒无操作自动拒绝)";

            NotificationCompat.Builder builder = new NotificationCompat.Builder(appContext, ASK_CHANNEL_ID)
                .setSmallIcon(appContext.getApplicationInfo().icon)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(new NotificationCompat.BigTextStyle().bigText(body))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setAutoCancel(true)
                .setTimeoutAfter(ASK_TIMEOUT_MS)
                .setDeleteIntent(denyPi)
                .addAction(0, "允许本次", allowPi)
                .addAction(0, "拒绝", denyPi);

            nm.notify(notifId, builder.build());
            return true;
        } catch (Throwable t) {
            Log.w(TAG, "postBackgroundAskNotification failed: " + t.getClass().getSimpleName());
            return false;
        }
    }

    private void cancelNotificationSafely(int notifId) {
        if (notifId <= 0) return;
        try {
            NotificationManager nm = (NotificationManager) appContext.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(notifId);
        } catch (Throwable ignored) {}
    }

    private JSONObject selectManagingAi(JSONObject cfg) {
        JSONArray managers = cfg.optJSONArray("aiManagers");
        if (managers == null || managers.length() == 0) return null;

        JSONArray allowedIds = cfg.optJSONArray("allowedAiIds");
        boolean hasExplicitAllowList = allowedIds != null && allowedIds.length() > 0;

        for (int i = 0; i < managers.length(); i++) {
            JSONObject m = managers.optJSONObject(i);
            if (m == null || !m.optBoolean("exists", true)) continue;
            if (hasExplicitAllowList && !m.optBoolean("inAllowedList", false)) continue;
            String perm = m.optString("appTimeLimitPermission", "ASK");
            if (!"DENY".equalsIgnoreCase(perm)) {
                return m;
            }
        }
        return null;
    }

    private JSONObject findAiManagerById(JSONObject cfg, String aiId) {
        JSONArray managers = cfg.optJSONArray("aiManagers");
        if (managers == null) return null;
        for (int i = 0; i < managers.length(); i++) {
            JSONObject m = managers.optJSONObject(i);
            if (m != null && aiId.equals(m.optString("aiId", ""))) {
                return m;
            }
        }
        return null;
    }

    private void resetContinuousSession(String reason) {
        synchronized (stateLock) {
            stopTickerLocked();
            boolean hadSession = !currentMonitoredPackage.isEmpty();
            String prevPkg = currentMonitoredPackage;
            String prevApp = currentMonitoredAppName;
            currentMonitoredPackage = "";
            currentMonitoredAppName = "";
            continuousStartElapsedMs = 0L;
            continuousStartWallMs = 0L;
            if (state == MonitorState.MONITORING || state == MonitorState.THRESHOLD_REACHED) {
                setStateLocked(MonitorState.IDLE, reason);
            }
            if (hadSession) {
                AppLockStore.appendMonitorLog(appContext, state.name(), prevPkg, prevApp, "STOP_MONITOR", reason, "");
                persistRuntimeLocked();
            }
        }
    }

    public void pauseAndClearActiveSession(String reason) {
        for (Map.Entry<String, AskWaiter> entry : activeAskWaiters.entrySet()) {
            AskWaiter waiter = entry.getValue();
            if (waiter != null) {
                waiter.decision = "DENY";
                waiter.latch.countDown();
                cancelNotificationSafely(waiter.notificationId);
            }
        }
        activeAskWaiters.clear();
        packageCooldownUntil.clear();

        synchronized (stateLock) {
            stopTickerLocked();
            cancelPendingGraceLocked();
            currentMonitoredPackage = "";
            currentMonitoredAppName = "";
            continuousStartElapsedMs = 0L;
            continuousStartWallMs = 0L;
            setStateLocked(MonitorState.IDLE, reason != null && !reason.isEmpty() ? reason : "已开启「今天别打扰我」");
            persistRuntimeLocked();
        }
    }

    private void restoreIdleOrMonitoringLocked(String currentFgPkg) {
        synchronized (stateLock) {
            if (!currentFgPkg.isEmpty() && currentFgPkg.equals(currentMonitoredPackage)
                && AppLockStore.isPackageMonitored(appContext, currentFgPkg)) {
                setStateLocked(MonitorState.MONITORING, "恢复连续监测【" + currentMonitoredAppName + "】");
            } else {
                setStateLocked(MonitorState.IDLE, "当前无连续监测任务");
            }
            persistRuntimeLocked();
        }
    }

    private void recordFailure(String pkg, String appName, String errorCode, String detail) {
        synchronized (stateLock) {
            lastFailureReason = detail;
            lastEventDetail = detail;
            persistRuntimeLocked();
        }
        AppLockStore.appendMonitorLog(appContext, state.name(), pkg, appName, "FAILED", detail, errorCode);
    }

    private void setStateLocked(MonitorState next, String detail) {
        this.state = next;
        if (detail != null && !detail.isEmpty()) {
            this.lastEventDetail = detail;
        }
    }

    private void startTickerLocked() {
        mainHandler.removeCallbacks(tickerRunnable);
        if (isAttached && !currentMonitoredPackage.isEmpty()) {
            mainHandler.postDelayed(tickerRunnable, TICK_INTERVAL_MS);
        }
    }

    private void stopTickerLocked() {
        mainHandler.removeCallbacks(tickerRunnable);
    }

    private void cancelPendingGraceLocked() {
        if (pendingGraceRunnable != null) {
            mainHandler.removeCallbacks(pendingGraceRunnable);
            pendingGraceRunnable = null;
        }
        if (pendingGraceRequestCode != 0) {
            try {
                AlarmManager am = (AlarmManager) appContext.getSystemService(Context.ALARM_SERVICE);
                if (am != null) {
                    Intent intent = new Intent(appContext, AppLimitGraceReceiver.class);
                    intent.setAction(AppLimitGraceReceiver.ACTION_GRACE_EXPIRED);
                    int piFlags = PendingIntent.FLAG_NO_CREATE;
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        piFlags |= PendingIntent.FLAG_IMMUTABLE;
                    }
                    PendingIntent pi = PendingIntent.getBroadcast(appContext, pendingGraceRequestCode, intent, piFlags);
                    if (pi != null) {
                        am.cancel(pi);
                        pi.cancel();
                    }
                }
            } catch (Throwable ignored) {}
            pendingGraceRequestCode = 0;
        }
        pendingGraceId = "";
        pendingGracePackage = "";
        pendingGraceEndsAt = 0L;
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

    public String resolveCurrentForegroundPackage() {
        if (!isScreenInteractiveAndUnlocked()) {
            return "";
        }
        if (AiAccessibilityService.isRunning()) {
            String livePkg = AiAccessibilityService.resolveCurrentVisibleAppPackage(appContext);
            if (livePkg != null && !livePkg.isEmpty()) {
                return livePkg;
            }
            String accPkg = AiAccessibilityService.getLatestForegroundPackage();
            if (accPkg != null && !accPkg.isEmpty()) {
                return accPkg;
            }
            return "";
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            try {
                UsageStatsManager usm = (UsageStatsManager) appContext.getSystemService(Context.USAGE_STATS_SERVICE);
                if (usm != null) {
                    long now = System.currentTimeMillis();
                    UsageEvents events = usm.queryEvents(now - 2 * 3600_000L, now);
                    String active = "";
                    if (events != null) {
                        UsageEvents.Event ev = new UsageEvents.Event();
                        while (events.hasNextEvent()) {
                            events.getNextEvent(ev);
                            int t = ev.getEventType();
                            if (t == UsageEvents.Event.ACTIVITY_RESUMED && ev.getPackageName() != null) {
                                active = ev.getPackageName();
                            } else if (t == 16 || t == 18 || t == 26) {
                                active = "";
                            }
                        }
                    }
                    if (!active.isEmpty()) return active;
                }
            } catch (Throwable ignored) {
            }
        }
        return "";
    }

    private String resolveAppLabel(String pkg) {
        if (pkg == null || pkg.isEmpty()) return "";
        try {
            PackageManager pm = appContext.getPackageManager();
            ApplicationInfo info = pm.getApplicationInfo(pkg, 0);
            CharSequence label = pm.getApplicationLabel(info);
            if (label != null && label.length() > 0) return label.toString().trim();
        } catch (Throwable ignored) {}
        return pkg;
    }

    private void persistRuntimeLocked() {
        try {
            JSONObject obj = new JSONObject();
            obj.put("state", state.name());
            obj.put("currentMonitoredPackage", currentMonitoredPackage);
            obj.put("currentMonitoredAppName", currentMonitoredAppName);
            obj.put("continuousStartElapsedMs", continuousStartElapsedMs);
            obj.put("continuousStartWallMs", continuousStartWallMs);
            obj.put("pendingGraceId", pendingGraceId);
            obj.put("pendingGracePackage", pendingGracePackage);
            obj.put("pendingGraceEndsAt", pendingGraceEndsAt);
            obj.put("lastWarningAt", lastWarningAt);
            obj.put("lastLockAt", lastLockAt);
            obj.put("lastFailureReason", lastFailureReason);
            obj.put("lastEventDetail", lastEventDetail);
            AppLockStore.saveMonitorStateJson(appContext, obj);
        } catch (Exception ignored) {
        }
    }

    private void restorePersistedRuntime() {
        try {
            JSONObject obj = AppLockStore.getMonitorStateJson(appContext);
            lastWarningAt = obj.optLong("lastWarningAt", 0L);
            lastLockAt = obj.optLong("lastLockAt", 0L);
            lastFailureReason = obj.optString("lastFailureReason", "");
            lastEventDetail = obj.optString("lastEventDetail", "等待前台应用监测");
        } catch (Exception ignored) {
        }
    }

    public JSONObject getDiagnosticsSnapshot() {
        JSONObject snap = new JSONObject();
        try {
            String fgPkg = resolveCurrentForegroundPackage();
            String fgAppName = fgPkg.isEmpty() ? "" : resolveAppLabel(fgPkg);
            boolean fgInMonitored = !fgPkg.isEmpty() && AppLockStore.isPackageMonitored(appContext, fgPkg);

            synchronized (stateLock) {
                long elapsedSecs = 0L;
                if (!currentMonitoredPackage.isEmpty() && continuousStartElapsedMs > 0L) {
                    elapsedSecs = Math.max(0L, (SystemClock.elapsedRealtime() - continuousStartElapsedMs) / 1000L);
                }
                snap.put("monitorState", state.name());
                snap.put("foregroundPackage", fgPkg);
                snap.put("foregroundAppName", fgAppName);
                snap.put("foregroundInMonitoredPackages", fgInMonitored);
                snap.put("currentMonitoredPackage", currentMonitoredPackage);
                snap.put("currentMonitoredAppName", currentMonitoredAppName);
                snap.put("continuousStartAt", continuousStartWallMs);
                snap.put("continuousElapsedSeconds", elapsedSecs);
                snap.put("thresholdMinutes", AppLockStore.getThresholdMinutes(appContext));
                snap.put("graceSeconds", AppLockStore.getGraceSeconds(appContext));
                snap.put("lockDurationMinutes", AppLockStore.getLockDurationMinutes(appContext));
                snap.put("monitoredPackagesCount", AppLockStore.getMonitoredPackagesSet(appContext).size());
                snap.put("pendingGracePackage", pendingGracePackage);
                snap.put("pendingGraceEndsAt", pendingGraceEndsAt);
                snap.put("lastWarningAt", lastWarningAt);
                snap.put("lastLockAt", lastLockAt);
                snap.put("lastFailureReason", lastFailureReason);
                snap.put("lastEventDetail", lastEventDetail);
                snap.put("logs", AppLockStore.getMonitorLogs(appContext));
            }
        } catch (Exception ignored) {
        }
        return snap;
    }
}
