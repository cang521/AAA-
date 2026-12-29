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

import com.aistudio.aiphone.guard.AiCapabilityGuard;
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
 *     -> GRACE_PERIOD -> hand off to SceneSession, then resume monitoring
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
        GRACE_PERIOD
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
    void recordVisibleBreak() {
        synchronized(stateLock) { lastLockAt=System.currentTimeMillis(); persistRuntimeLocked(); }
    }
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
            long nowMs = System.currentTimeMillis();
            if (Intent.ACTION_SCREEN_OFF.equals(action)
                || Intent.ACTION_SCREEN_ON.equals(action)
                || Intent.ACTION_USER_PRESENT.equals(action)) {
                com.aistudio.aiphone.proactive.ProactiveBackgroundStore.recordDeviceScreenEvent(
                    appContext, action, nowMs
                );
            }
            if (Intent.ACTION_SCREEN_OFF.equals(action)) {
                // Persist/pause continuous app-usage snapshot (5-min resume grace handled independently by AppUsageSessionTracker).
                // App-Lock reminder/grace timer is strictly separate and stops immediately on screen off.
                AppUsageSessionTracker.computeSnapshot(appContext, nowMs);
                pauseContinuousSessionForScreenOff("屏幕关闭，暂停连续使用计时（5分钟内返回可接续）");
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

    private void handleForegroundChanged(String rawPkg) {
        String pkg = rawPkg != null ? rawPkg.trim() : "";

        boolean interactiveUnlocked = isScreenInteractiveAndUnlocked();
        // Never reset continuous timing when screen is off -> reset instead so screen-off never counts
        if (!interactiveUnlocked) {
            com.aistudio.aiphone.proactive.ProactiveBackgroundStore.recordForegroundTransition(
                appContext, "", false, System.currentTimeMillis()
            );
            resetContinuousSession("息屏或锁屏状态，重置连续计时");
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

        boolean allowAppDetailForLifeState = false;
        try {
            if (AppLockStore.isMonitoringEnabled(appContext) && !AppLockStore.isDndToday(appContext)) {
                Set<String> allowSet = AppLockStore.getMonitoredPackagesSet(appContext);
                if (allowSet != null && !allowSet.isEmpty() && allowSet.contains(pkg)) {
                    allowAppDetailForLifeState = SceneSession.rule(appContext, pkg).optBoolean("allowSense", false);
                }
            }
        } catch (Throwable ignored) {
            allowAppDetailForLifeState = false;
        }
        // Record real foreground transition for life-state perception (zero polling; empty pkg hides unmonitored app details)
        com.aistudio.aiphone.proactive.ProactiveBackgroundStore.recordForegroundTransition(
            appContext, allowAppDetailForLifeState ? pkg : "", true, System.currentTimeMillis()
        );

        // Check active lock first
        if (!pkg.equals(currentMonitoredPackage) && !currentMonitoredPackage.isEmpty()) {
            resetContinuousSession("离开原应用，取消本轮计时和宽限");
        }
        if (SceneSession.onForeground(appContext,pkg)) return;

        boolean monitoringEnabled = AppLockStore.isMonitoringEnabled(appContext);
        boolean limitEnabled = AppLockStore.isAppLimitEnabled(appContext);
        boolean dnd = AppLockStore.isDndToday(appContext);

        if (!monitoringEnabled || !limitEnabled || dnd) {
            resetContinuousSession(dnd ? "今天别打扰我已开启，暂停限时监测" : "应用监测或限时锁定总开关已关闭");
            return;
        }

        Set<String> monitoredSet = AppLockStore.getMonitoredPackagesSet(appContext);
        if (!monitoredSet.contains(pkg) || !SceneSession.rule(appContext,pkg).optBoolean("allowSense")) {
            resetContinuousSession("前台应用【" + pkg + "】不在名单或场景禁止感知");
            return;
        }

        // Entering or switching monitored app: never merge durations across apps!
        // Restore unexpired per-package continuous duration from AppUsageSessionTracker (5-min pause/resume grace).
        String appName = resolveAppLabel(pkg);
        long nowWall = System.currentTimeMillis();
        long priorContinuousMs = 0L;
        try {
            AppUsageSessionTracker.Snapshot snap = AppUsageSessionTracker.computeSnapshot(appContext, nowWall);
            AppUsageSessionTracker.AppSummary sum = snap.apps.get(pkg);
            if (sum != null && sum.continuousMs > 0L) {
                priorContinuousMs = sum.continuousMs;
            }
        } catch (Throwable ignored) {}

        synchronized (stateLock) {
            if (!pkg.equals(currentMonitoredPackage)) {
                currentMonitoredPackage = pkg;
                currentMonitoredAppName = appName;
                continuousStartElapsedMs = SystemClock.elapsedRealtime() - priorContinuousMs;
                continuousStartWallMs = nowWall - priorContinuousMs;
                if (state == MonitorState.IDLE) {
                    String detail = priorContinuousMs > 0L
                        ? "接续连续监测【" + appName + "】（已累计 " + (priorContinuousMs / 60_000L) + " 分钟）"
                        : "开始连续监测【" + appName + "】";
                    setStateLocked(MonitorState.MONITORING, detail);
                }
                AppLockStore.appendMonitorLog(appContext, state.name(), pkg, appName, "START_MONITOR",
                    priorContinuousMs > 0L ? "5分钟内返回应用，接续连续计时" : "切换至受管控应用，从 0 重新开始连续计时", "");
                persistRuntimeLocked();
                startTickerLocked();
            } else if (continuousStartElapsedMs <= 0L) {
                continuousStartElapsedMs = SystemClock.elapsedRealtime() - priorContinuousMs;
                continuousStartWallMs = nowWall - priorContinuousMs;
                startTickerLocked();
            }
        }
        evaluateTick();
    }

    private void evaluateTick() {
        if (!isScreenInteractiveAndUnlocked()) {
            pauseContinuousSessionForScreenOff("检测到息屏或锁屏，暂停连续使用计时（5分钟内返回可接续）");
            return;
        }

        // Reconcile actual current foreground package every tick
        String realFg = resolveCurrentForegroundPackage();
        if (realFg.isEmpty()) { resetContinuousSession("前台不明确"); return; }
        if (!realFg.equals(currentMonitoredPackage)) {
            handleForegroundChanged(realFg);
            return;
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

        long cooldown = packageCooldownUntil.getOrDefault(pkg, 0L);
        if (SystemClock.elapsedRealtime() < cooldown) {
            return;
        }

        JSONObject rule=SceneSession.rule(appContext,pkg);
        if (!rule.optBoolean("remind") || !rule.optBoolean("allowSense")
            || !rule.optBoolean("allowProactiveMessage") || !withinQuota(pkg,rule)) return;
        int thresholdMinutes = Math.max(1,rule.optInt("thresholdMinutes",30));
        long thresholdMs = thresholdMinutes * 60_000L;
        if (elapsedMs < thresholdMs) {
            return;
        }

        int continuousMinutes = Math.max(thresholdMinutes, (int) (elapsedMs / 60_000L));
        final long epoch;
        synchronized (stateLock) {
            if (state!=MonitorState.MONITORING || !pkg.equals(currentMonitoredPackage)) return;
            epoch=generation;
            setStateLocked(MonitorState.THRESHOLD_REACHED,"已达到场景阈值");
            packageCooldownUntil.put(pkg,SystemClock.elapsedRealtime()+COOLDOWN_AFTER_ATTEMPT_MS);
        }
        workerExecutor.execute(()->warn(pkg,appName,continuousMinutes,thresholdMinutes,epoch));
    }

    private volatile long generation;
    private String graceSignature="";
    private long graceEpoch;

    private android.content.SharedPreferences quota() {
        return appContext.getSharedPreferences("scene_quota",Context.MODE_PRIVATE);
    }
    private boolean withinQuota(String pkg,JSONObject rule) {
        long now=System.currentTimeMillis();
        android.content.SharedPreferences q=quota();
        return now>=q.getLong(pkg+".next",0)
            && (!AiCapabilityGuard.getLocalDateStr(now).equals(q.getString(pkg+".date",""))
                || q.getInt(pkg+".count",0)<rule.optInt("dailyCap",3));
    }
    private void countWarning(String pkg,JSONObject rule,long now) {
        String date=AiCapabilityGuard.getLocalDateStr(now);
        android.content.SharedPreferences q=quota();
        int count=date.equals(q.getString(pkg+".date",""))?q.getInt(pkg+".count",0):0;
        q.edit().putString(pkg+".date",date).putInt(pkg+".count",count+1)
            .putLong(pkg+".next",now+rule.optInt("cooldownMinutes",30)*60_000L).apply();
        packageCooldownUntil.remove(pkg);
    }
    private boolean valid(String pkg,String id,String signature,long epoch) {
        return epoch==generation && AppLockStore.isAppLimitEnabled(appContext)
            && pkg.equals(resolveCurrentForegroundPackage()) && isScreenInteractiveAndUnlocked()
            && signature.equals(SceneSession.signature(appContext,pkg,id));
    }

    private void warn(String pkg,String appName,int used,int threshold,long epoch) {
        boolean waiting=false;
        try {
            JSONObject cfg=AppLockStore.getConfigObject(appContext);
            JSONObject rule=SceneSession.rule(appContext,pkg);
            JSONObject ai=selectManagingAi(cfg);
            if (AiAccessibilityService.isRunning() && !SceneSession.ready(appContext,pkg)) {
                recordFailure(pkg,appName,"UNSAFE_SCENE","敏感或不明确的窗口，取消本轮");
                return;
            }
            if (ai==null || !rule.optBoolean("remind") || !rule.optBoolean("allowProactiveMessage")
                || !rule.optBoolean("allowSense") || !withinQuota(pkg,rule)) {
                recordFailure(pkg,appName,"SCENE_DENY","场景或角色权限不足，取消本轮");
                return;
            }
            String id=ai.optString("aiId"), name=ai.optString("aiName");
            String sig=SceneSession.signature(appContext,pkg,id);
            JSONObject perms=ai.optJSONObject("permissions");
            if (perms==null || !valid(pkg,id,sig,epoch)) return;
            boolean notify=rule.optBoolean("allowNotification") && "ALLOW".equals(perms.optString("system_notification"));
            boolean lock=rule.optBoolean("lock") && notify && !"gaming".equals(rule.optString("sceneId"))
                && SceneSession.safeTarget(appContext,pkg);
            int grace=Math.max(10,rule.optInt("graceSeconds",300));
            int duration=lock?Math.max(1,rule.optInt("lockDurationMinutes",15)):0;
            boolean ask=!"ALLOW".equals(ai.optString("appTimeLimitPermission"));
            for(String key:new String[]{"app_awareness","proactive_chat","background_ai_decision"}) {
                if ("DENY".equals(perms.optString(key,"DENY"))) return;
                ask |= !"ALLOW".equals(perms.optString(key));
            }
            if (ask) {
                synchronized(stateLock) { if(epoch!=generation)return; setStateLocked(MonitorState.WAITING_PERMISSION,"等待本次授权"); }
                if (!notify || !"ALLOW".equals(requestAskAuthorizationBlocking(id,name,pkg,appName,threshold,duration))) {
                    recordFailure(pkg,appName,"ASK_DENIED","未取得本次授权，跳过提醒与锁定");
                    return;
                }
            }
            if (!valid(pkg,id,sig,epoch)) return;
            ProactiveNativeExecutor.AppLockCopyResult copy=ProactiveNativeExecutor.generateAppLockCopyNative(
                appContext,cfg,ai,appName,pkg,threshold,used,grace,duration,"warning");
            if (!valid(pkg,id,sig,epoch)) return;
            long now=System.currentTimeMillis();
            String event="applock_warn_"+pkg+"_"+now;
            boolean queued=ProactiveNativeExecutor.enqueueAppLimitChatAndActivity(appContext,id,name,copy.text,
                "发送限时前提醒【"+appName+"】","连续使用 "+used+" 分钟","SENT",null,null,event,now,true);
            if (!queued) { recordFailure(pkg,appName,"NO_WARNING","聊天提醒未写入，不上锁"); return; }
            boolean posted=notify && AndroidPermissionBridge.postBackgroundAiNotification(
                appContext,id,name+" 提醒你休息一下",copy.text,now,event);
            countWarning(pkg,rule,now);
            lastWarningAt=now;
            AppLockStore.appendMonitorLog(appContext,"WARNING_SENT",pkg,appName,"WARNING_SENT",
                lock && posted?"提醒已发，宽限 "+grace+" 秒":"仅聊天提醒或通知未送出，不上锁","");
            synchronized(stateLock) {
                if (!lock || !posted || !valid(pkg,id,sig,epoch)) return;
                graceSignature=sig;
                graceEpoch=epoch;
                startDualGraceCountdown(pkg,appName,id,name,used,threshold,grace,duration);
                waiting=true;
            }
        } catch(Exception e) {
            recordFailure(pkg,appName,"WARNING_ERROR",e.getClass().getSimpleName());
        } finally {
            synchronized(stateLock) { if(!waiting && generation==epoch) restoreIdleOrMonitoringLocked(pkg); }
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
        final long epoch;
        final String sig;
        synchronized (stateLock) {
            if (graceId.isEmpty() || !graceId.equals(pendingGraceId)) return;
            epoch=graceEpoch;
            sig=graceSignature;
            cancelPendingGraceLocked();
        }
        workerExecutor.execute(()->{
            try {
                if (!valid(pkg,aiId,sig,epoch) || !SceneSession.ready(appContext,pkg)) {
                    recordFailure(pkg,appName,"GRACE_CANCELLED","目标、权限或前台窗口变化，取消锁定");
                    return;
                }
                JSONObject rule=SceneSession.rule(appContext,pkg);
                JSONObject cfg=AppLockStore.getConfigObject(appContext);
                boolean decide=rule.optBoolean("aiDecision");
                ProactiveNativeExecutor.AppLockCopyResult copy=ProactiveNativeExecutor.generateAppLockCopyNative(
                    appContext,cfg,SceneSession.manager(cfg,aiId),appName,pkg,thresholdMinutes,
                    continuousMinutes,rule.optInt("graceSeconds",300),lockDurationMinutes,decide?"decision":"lock");
                if (decide && !copy.success) {
                    recordFailure(pkg,appName,"NO_LOCK","管理员未同意或未返回有效决定，保持可用");
                    return;
                }
                mainHandler.post(()->{
                    if (!valid(pkg,aiId,sig,epoch) || !SceneSession.ready(appContext,pkg)) return;
                    SceneSession session=new SceneSession(pkg,appName,aiId,aiName,copy.text,sig,lockDurationMinutes);
                    SceneSession activeTest=SceneSession.current;
                    if (activeTest!=null && activeTest.test && activeTest.end>SystemClock.elapsedRealtime()) return;
                    SceneSession.current=session;
                    session.launch(appContext);
                });
            } catch(Exception e) {
                recordFailure(pkg,appName,"LOCK_CANCELLED",e.getClass().getSimpleName());
            } finally {
                synchronized(stateLock) { if(generation==epoch) restoreIdleOrMonitoringLocked(pkg); }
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
        if (dispatcher != null && com.aistudio.aiphone.MainActivity.isResumedForAsk()) {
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

            String title=aiName+" 申请本次限时管理";
            String body="允许读取【"+appName+"】使用时长、后台判断、发送聊天提醒"
                +(lockDurationMinutes>0?"并在宽限后锁定 "+lockDurationMinutes+" 分钟":"")+"吗？45 秒不回应自动拒绝。";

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
            JSONObject permissions=m.optJSONObject("permissions");
            if (permissions==null || "DENY".equals(permissions.optString("app_awareness","DENY"))
                || "DENY".equals(permissions.optString("proactive_chat","DENY"))
                || "DENY".equals(permissions.optString("background_ai_decision","DENY"))) continue;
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

    private void pauseContinuousSessionForScreenOff(String reason) {
        synchronized (stateLock) {
            stopTickerLocked();
            generation++;
            cancelPendingGraceLocked(); // App-Lock reminder grace is strictly separate and stops on screen off
            boolean hadSession = !currentMonitoredPackage.isEmpty();
            String prevPkg = currentMonitoredPackage;
            String prevApp = currentMonitoredAppName;
            currentMonitoredPackage = "";
            currentMonitoredAppName = "";
            continuousStartElapsedMs = 0L;
            continuousStartWallMs = 0L;
            if (state != MonitorState.IDLE) {
                setStateLocked(MonitorState.IDLE, reason);
            }
            if (hadSession) {
                AppLockStore.appendMonitorLog(appContext, state.name(), prevPkg, prevApp, "PAUSE_MONITOR", reason, "");
                persistRuntimeLocked();
            }
        }
    }

    private void resetContinuousSession(String reason) {
        synchronized (stateLock) {
            stopTickerLocked();
            generation++;
            cancelPendingGraceLocked();
            boolean hadSession = !currentMonitoredPackage.isEmpty();
            String prevPkg = currentMonitoredPackage;
            String prevApp = currentMonitoredAppName;
            currentMonitoredPackage = "";
            currentMonitoredAppName = "";
            continuousStartElapsedMs = 0L;
            continuousStartWallMs = 0L;
            if (state != MonitorState.IDLE) {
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
        SceneSession.stop();
        generation++;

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
                JSONObject rule=SceneSession.rule(appContext,fgPkg);
                snap.put("thresholdMinutes",rule.optInt("thresholdMinutes",AppLockStore.getThresholdMinutes(appContext)));
                snap.put("graceSeconds",rule.optInt("graceSeconds",300));
                snap.put("lockDurationMinutes", rule.optInt("lockDurationMinutes",AppLockStore.getLockDurationMinutes(appContext)));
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
