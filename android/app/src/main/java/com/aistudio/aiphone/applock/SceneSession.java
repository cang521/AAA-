package com.aistudio.aiphone.applock;

import android.app.KeyguardManager;
import android.content.*;
import android.content.pm.ApplicationInfo;
import android.os.*;
import android.view.accessibility.AccessibilityWindowInfo;
import com.aistudio.aiphone.guard.AiCapabilityGuard;
import com.aistudio.aiphone.screen.ScreenSensitivityDetector;
import com.aistudio.aiphone.services.AiAccessibilityService;
import com.aistudio.aiphone.plugins.AndroidPermissionBridge;
import org.json.*;
import java.util.UUID;

/** One process-local break. Loss of state always restores access. */
public final class SceneSession {
    static volatile SceneSession current;
    final String pkg, name, aiId, admin, reason, signature;
    volatile long end;
    boolean test;
    private long waitingUntil;
    private volatile boolean waiting;
    private final Handler main = new Handler(Looper.getMainLooper());
    volatile boolean shown;
    private volatile String ticket;
    private volatile boolean armed;
    private long requested;

    SceneSession(String pkg,String name,String aiId,String admin,String reason,String signature,int minutes) {
        this.pkg=pkg;
        this.name=name;
        this.aiId=aiId;
        this.admin=admin;
        this.reason=reason;
        this.signature=signature;
        end=SystemClock.elapsedRealtime()+minutes*60_000L;
    }

    public static JSONObject rule(Context c,String pkg) {
        JSONObject rules=AppLockStore.getConfigObject(c).optJSONObject("packageRules");
        JSONObject rule=rules==null?null:rules.optJSONObject(pkg);
        if (rule==null || pkg==null || pkg.isEmpty() || c.getPackageName().equals(pkg)
            || !AppLockStore.isPackageMonitored(c,pkg) || !AppLockStore.isMonitoringEnabled(c)
            || AiCapabilityGuard.isPaused(c) || AppLockStore.isDndToday(c)) return new JSONObject();
        String scene=rule.optString("sceneId");
        if (ScreenSensitivityDetector.isSensitivePackageName(pkg) || "finance_payment".equals(scene)||"password_auth".equals(scene)) return new JSONObject();
        return rule;
    }

    public static boolean allows(Context c,String pkg,String key) {
        if (AiCapabilityGuard.isPaused(c) || AppLockStore.isDndToday(c)) return false;
        boolean isOrdinaryProactiveKey = "allowProactiveMessage".equals(key) || "allowNotification".equals(key);
        if (c.getPackageName().equals(pkg)) return true;
        if (isOrdinaryProactiveKey) {
            // Locked screen, screen off, launcher, empty pkg, or unmonitored app must NOT block
            // normal proactive messages or notifications.
            if (pkg == null || pkg.isEmpty()) return true;
            if (ScreenSensitivityDetector.isSensitivePackageName(pkg)) return false;
            if (!AppLockStore.isMonitoringEnabled(c) || !AppLockStore.isPackageMonitored(c, pkg)) return true;
            JSONObject rules = AppLockStore.getConfigObject(c).optJSONObject("packageRules");
            JSONObject r = rules == null ? null : rules.optJSONObject(pkg);
            if (r == null) return true;
            String scene = r.optString("sceneId");
            if ("finance_payment".equals(scene) || "password_auth".equals(scene)) return false;
            return r.optBoolean(key, true);
        }
        return rule(c,pkg).optBoolean(key,false);
    }

    public static boolean currentAllows(Context c,String key) {
        String pkg = "";
        try {
            pkg = NativeAppLimitMonitor.getInstance(c).resolveCurrentForegroundPackage();
        } catch (Throwable ignored) {
            pkg = "";
        }
        return allows(c,pkg,key);
    }

    public static boolean roleAllows(Context c,String id,String action) {
        JSONArray list=AppLockStore.getConfigObject(c).optJSONArray("aiManagers");
        for (int i=0; list!=null && i<list.length();i++) {
            JSONObject m=list.optJSONObject(i);
            if (m==null || !id.equals(m.optString("aiId"))) continue;
            JSONObject perms=m.optJSONObject("permissions");
            return perms!=null && "ALLOW".equals(perms.optString(action));
        }
        return false;
    }

    public static void diagnostics(Context c,JSONObject output) throws JSONException {
        SceneSession s=current;
        if (s!=null && s.end>SystemClock.elapsedRealtime() && s.allowed(c) && s.shown) {
            output.put("activeCount",1);
            output.put("currentLockedPackage",s.pkg);
            output.put("monitorState","LOCKED");
        }
    }

    static boolean safeTarget(Context c,String pkg) {
        if (pkg==null || pkg.isEmpty() || pkg.equals(c.getPackageName()) ||
            pkg.equals("android") || pkg.startsWith("com.android.") ||
            pkg.matches(".*(launcher|dialer|incallui|permissioncontroller|settings|systemui|keyguard|emergency|bank|wallet|alipay|authenticator|password).*")) return false;
        try {
            ApplicationInfo info=c.getPackageManager().getApplicationInfo(pkg,0);
            if ((info.flags & ApplicationInfo.FLAG_SYSTEM)!=0 ||
                (Build.VERSION.SDK_INT>=26 && info.category==ApplicationInfo.CATEGORY_GAME)) return false;
            return c.getPackageManager().getLaunchIntentForPackage(pkg)!=null;
        } catch (Exception ignored) { return false; }
    }

    static boolean ready(Context c,String pkg) {
        try {
            if (!((PowerManager)c.getSystemService(Context.POWER_SERVICE)).isInteractive()
                || ((KeyguardManager)c.getSystemService(Context.KEYGUARD_SERVICE)).isKeyguardLocked()) return false;
            AiAccessibilityService svc=AiAccessibilityService.getInstance();
            if (svc==null) return false;
            int count=0;
            for (AccessibilityWindowInfo window:svc.getWindows()) {
                if (window.getType()==AccessibilityWindowInfo.TYPE_APPLICATION) count++;
            }
            if (count!=1) return false;
            android.view.accessibility.AccessibilityNodeInfo root=svc.getRootInActiveWindow();
            return root!=null && pkg.equals(String.valueOf(root.getPackageName()))
                && ScreenSensitivityDetector.checkBeforeCapture(svc,pkg).safe;
        } catch (RuntimeException ignored) { return false; }
    }

    static JSONObject manager(JSONObject config,String id) {
        JSONArray managers=config.optJSONArray("aiManagers");
        for (int i=0; managers!=null && i<managers.length();i++) {
            JSONObject m=managers.optJSONObject(i);
            if (m!=null && m.optBoolean("inAllowedList") && id.equals(m.optString("aiId"))) return m;
        }
        return new JSONObject();
    }

    static String signature(Context c,String pkg,String aiId) {
        JSONObject cfg=AppLockStore.getConfigObject(c);
        JSONObject m=manager(cfg,aiId);
        return rule(c,pkg).toString()+"|"+m.optString("permissions")+"|"+m.optString("appTimeLimitPermission")
            +"|"+cfg.optBoolean("earlyUnlockAllowed");
    }

    public static boolean testTarget(Context c,String pkg) {
        if (pkg==null || !AppLockStore.isPackageMonitored(c,pkg) || !safeTarget(c,pkg)) return false;
        try {
            Intent home=new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME);
            for (android.content.pm.ResolveInfo r:c.getPackageManager().queryIntentActivities(home,0))
                if (r.activityInfo!=null && pkg.equals(r.activityInfo.packageName)) return false;
            android.telecom.TelecomManager calls=c.getSystemService(android.telecom.TelecomManager.class);
            if (calls!=null && pkg.equals(calls.getDefaultDialerPackage())) return false;
            String scene=rule(c,pkg).optString("sceneId");
            return !scene.isEmpty() && !"gaming".equals(scene) && rule(c,pkg).optBoolean("allowSense",false);
        } catch (RuntimeException ex) { return false; }
    }

    // Manual, single-package exercise. No AI requests, production quotas or grace timers.
    public static synchronized void startTest(android.app.Activity host,String pkg,String ai,String admin) throws Exception {
        if (AiCapabilityGuard.isPaused(host) || AppLockStore.isDndToday(host))
            throw new IllegalStateException("今天别打扰我已开启");
        JSONObject adminConfig=manager(AppLockStore.getConfigObject(host),ai);
        if (!adminConfig.optBoolean("inAllowedList",false) || "DENY".equals(adminConfig.optString("appTimeLimitPermission"))) throw new IllegalStateException("请先选择允许执行锁定的 AI 管理员");
        if (!AiAccessibilityService.isRunning()) throw new IllegalStateException("请先开启小手机无障碍服务");
        if (!AppLockStore.isMonitoringEnabled(host) || !testTarget(host,pkg))
            throw new IllegalStateException("请确认应用仍在监测名单中，且不属于受保护场景");
        if (current!=null && current.end>SystemClock.elapsedRealtime() && current.allowed(host))
            throw new IllegalStateException("已有锁定生效，请先结束当前锁定");
        android.content.pm.PackageManager pm=host.getPackageManager();
        Intent launch=pm.getLaunchIntentForPackage(pkg);
        if (launch==null) throw new IllegalStateException("找不到该应用的启动入口");
        String name=pm.getApplicationLabel(pm.getApplicationInfo(pkg,0)).toString();
        SceneSession s=new SceneSession(pkg,name,ai,admin,"一分钟测试","",1);
        s.test=true;
        s.waiting=true;
        s.waitingUntil=SystemClock.elapsedRealtime()+8000;
        Context c=host.getApplicationContext();
        current=s;
        try {
            host.startActivity(launch);
            s.main.postDelayed(()->s.awaitTarget(c),150);
        } catch (RuntimeException ex) {
            clear(s);
            throw new IllegalStateException("无法打开测试应用，已取消");
        }
    }

    private void awaitTarget(Context c) {
        if (current!=this || !waiting) return;
        if (SystemClock.elapsedRealtime()>=waitingUntil || !allowed(c)) {
            clear(this);
            android.widget.Toast.makeText(c,"未确认目标应用在安全前台，已取消测试",android.widget.Toast.LENGTH_SHORT).show();
            return;
        }
        if (!ready(c,pkg)) {
            main.postDelayed(()->awaitTarget(c),200);
            return;
        }
        waiting=false;
        launch(c);
    }

    boolean allowed(Context c) {
        if (test) return AiAccessibilityService.isRunning() && testTarget(c,pkg);
        return AppLockStore.isAppLimitEnabled(c) && rule(c,pkg).optBoolean("lock")
            && signature.equals(signature(c,pkg,aiId));
    }

    static synchronized void clear(SceneSession s) { if (current==s) current=null; }
    public static void stop() { current=null; }
    static void chatOpened() {
        SceneSession s=current;
        if (s!=null && s.shown) s.armed=true;
    }
    static void releaseForPackage(String pkg) {
        SceneSession s=current;
        if (s!=null && s.pkg.equals(pkg)) clear(s);
    }

    static boolean onForeground(Context c,String fg) {
        SceneSession s=current;
        if (s==null) return false;
        if (SystemClock.elapsedRealtime()>=s.end || !s.allowed(c)) { clear(s); return false; }
        if (s.waiting) {
            if (s.shown && !s.pkg.equals(fg)) {
                s.waiting=false;
                s.armed=true;
            }
            return s.pkg.equals(fg);
        }
        if (!s.pkg.equals(fg)) {
            if (!fg.isEmpty() && !fg.equals(c.getPackageName()) && !"com.android.systemui".equals(fg) && s.ticket==null) s.armed=true;
            return false;
        }
        if (s.armed && s.test) {
            s.armed=false;
            s.waiting=true;
            s.waitingUntil=Math.min(s.end,SystemClock.elapsedRealtime()+2000);
            s.awaitTarget(c);
        } else if (s.armed) s.launch(c);
        return true;
    }

    void launch(Context c) {
        armed=false;
        if (!allowed(c) || !ready(c,pkg) || !safeTarget(c,pkg)) { clear(this); return; }
        requested=SystemClock.elapsedRealtime();
        ticket=UUID.randomUUID().toString();
        String id=ticket;
        try {
            c.startActivity(new Intent(c,SceneBreakActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                .putExtra("mode","real").putExtra("ticket",ticket).putExtra("pkg",pkg).putExtra("name",name)
                .putExtra("aiId",aiId).putExtra("admin",admin));
        } catch (RuntimeException ignored) { /* handled by deadline below */ }
        new Handler(Looper.getMainLooper()).postDelayed(()->{
            if (current==this && id.equals(ticket)) {
                clear(this);
                AppLockStore.appendMonitorLog(c,"IDLE",pkg,name,"LAUNCH_TIMEOUT","系统未展示休息页，仅保留提醒","");
                if (test) {
                    android.widget.Toast.makeText(c,"系统未显示锁定页，测试已取消",android.widget.Toast.LENGTH_SHORT).show();
                    return;
                }
                if (allowed(c) && pkg.equals(NativeAppLimitMonitor.getInstance(c).resolveCurrentForegroundPackage()))
                    AndroidPermissionBridge.postBackgroundAiNotification(c,aiId,admin+" 提醒你休息一下",
                        "已到休息时间，可以先放下手机一会儿。",System.currentTimeMillis(),"scene_fallback_"+requested);
            }
        },2000);
    }

    public static String chatRequest(Context c,String id,String text) {
        SceneSession s=current;
        if (s==null || s.test || !s.aiId.equals(id) || !s.allowed(c) || s.end<=SystemClock.elapsedRealtime()) return "";
        JSONObject cfg=AppLockStore.getConfigObject(c);
        if (!cfg.optBoolean("earlyUnlockAllowed") || !rule(c,s.pkg).optBoolean("chatUnlock"))
            return "当前规则未开启聊天解锁";
        try {
            JSONObject m=manager(cfg,id);
            m.put("request",text.substring(0,Math.min(200,text.length())));
            com.aistudio.aiphone.proactive.ProactiveNativeExecutor.AppLockCopyResult result=
                com.aistudio.aiphone.proactive.ProactiveNativeExecutor.generateAppLockCopyNative(
                    c,cfg,m,s.name,s.pkg,0,0,0,0,"release");
            if (current!=s || !s.allowed(c) || s.end<=SystemClock.elapsedRealtime()) return "";
            if (!result.success) return "暂未获准提前解锁，可随时紧急退出";
            clear(s);
            AppLockStore.appendMonitorLog(c,"IDLE",s.pkg,s.name,"CHAT_UNLOCK","管理员同意提前解锁","");
            return s.name+" 已解锁";
        } catch(Exception ignored) { return "暂时无法确认解锁"; }
    }

    boolean accept(Context c, Intent intent) {
        if (ticket==null || !ticket.equals(intent.getStringExtra("ticket")) || !allowed(c)
            || SystemClock.elapsedRealtime()-requested>=2000 || SystemClock.elapsedRealtime()>=end) return false;
        ticket=null;
        if (test) {
            if (!shown) {
                end=SystemClock.elapsedRealtime()+60_000L;
                main.postDelayed(()->clear(this),60_000L);
            }
            return true;
        }
        NativeAppLimitMonitor.getInstance(c).recordVisibleBreak();
        AppLockStore.appendMonitorLog(c,"LOCKED",pkg,name,"BREAK_VISIBLE","已展示独立休息页","");
        return true;
    }
}
