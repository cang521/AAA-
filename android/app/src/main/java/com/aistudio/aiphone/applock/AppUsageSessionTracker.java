package com.aistudio.aiphone.applock;

import android.app.usage.UsageEvents;
import android.app.usage.UsageStatsManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Build;
import android.os.SystemClock;
import android.util.Log;

import org.json.JSONObject;

import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

import java.util.Calendar;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

/**
 * AppUsageSessionTracker
 *
 * Authoritative Android-native usage & continuous timer engine shared by:
 *  - AppUsageStatsView (AndroidPermissionBridge)
 *  - NativeAppLimitMonitor (App Time Limits)
 *  - ProactiveBackgroundStore / ProactiveNativeExecutor
 *
 * Rules:
 *  - Local 00:00 daily boundary with exact cross-day split (23:30->00:40 => yest 30m, today 40m, cont 70m).
 *  - Per-package 5-minute (300_000 ms) pause/resume continuous grace window.
 *    (Completely separate from the App-Lock 5-minute reminder grace timer!)
 *  - Same-package Activity transitions / SystemUI / IME never reset continuousMs.
 *  - Screen-off / keyguard pauses active app and never accumulates lock-screen time.
 *  - Total screen-on time computed strictly from screen interactive intervals,
 *    never summed from foreground app durations and never exceeding elapsed time today.
 *  - Persists only minimal continuous state (no long-term entry/exit history archive).
 */
public final class AppUsageSessionTracker {
    private static final String TAG = "AppUsageSessionTracker";
    public static final long PAUSE_GRACE_MS = 5L * 60L * 1000L; // 300 seconds

    private static final String PREFS_NAME = "app_usage_continuous_v1";
    private static final String KEY_STATE_JSON = "pkg_states_json";
    private static final String KEY_BOOT_ELAPSED = "last_elapsed_ms";
    private static final String KEY_BOOT_WALL = "last_wall_ms";

    public static final class AppSummary {
        public final String packageName;
        public String state = "idle"; // "active" | "paused" | "idle"
        public long continuousMs = 0L;
        public long activeStartMs = 0L;
        public long pausedAtMs = 0L;
        public long todayTotalMs = 0L;
        public long yesterdayTotalMs = 0L;
        public long lastTimeUsedMs = 0L;
        public int pauseRemainingSeconds = 0;

        public AppSummary(String packageName) {
            this.packageName = packageName;
        }
    }

    public static final class Snapshot {
        public long computedAtMs = 0L;
        public long todayMidnightMs = 0L;
        public long yesterdayMidnightMs = 0L;
        public long totalScreenOnTodayMs = 0L;
        public boolean screenTimeAvailable = false;
        public String dataStatus = "ok"; // "ok" | "incomplete" | "unavailable"
        public String activePackageName = "";
        public long activeContinuousMs = 0L;
        public final Map<String, AppSummary> apps = new HashMap<>();
    }

    private AppUsageSessionTracker() {}

    public static long getLocalMidnightMs(long tsMs) {
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(tsMs);
        cal.set(Calendar.HOUR_OF_DAY, 0);
        cal.set(Calendar.MINUTE, 0);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        return cal.getTimeInMillis();
    }

    public static boolean isIgnoredSystemUiPackage(String pkg) {
        if (pkg == null || pkg.isEmpty()) return true;
        String lower = pkg.toLowerCase(Locale.US);
        return "com.android.systemui".equals(pkg)
            || "android".equals(pkg)
            || lower.contains("notification_shade")
            || lower.contains("notificationshade")
            || pkg.startsWith("com.android.inputmethod")
            || pkg.contains(".inputmethod.")
            || pkg.contains(".honeyboard")
            || "com.google.android.inputmethod.latin".equals(pkg);
    }

    public static Set<String> getLauncherPackages(Context context) {
        Set<String> launchers = new HashSet<>();
        if (context == null) return launchers;
        try {
            PackageManager pm = context.getPackageManager();
            if (pm != null) {
                Intent homeIntent = new Intent(Intent.ACTION_MAIN);
                homeIntent.addCategory(Intent.CATEGORY_HOME);
                java.util.List<ResolveInfo> resolved = pm.queryIntentActivities(homeIntent, PackageManager.MATCH_DEFAULT_ONLY);
                if (resolved != null) {
                    for (ResolveInfo ri : resolved) {
                        if (ri != null && ri.activityInfo != null && ri.activityInfo.packageName != null) {
                            launchers.add(ri.activityInfo.packageName);
                        }
                    }
                }
            }
        } catch (Throwable ignored) {
            // fallback to common launcher package matching below
        }
        return launchers;
    }

    public static boolean isLauncherPackage(String pkg, Set<String> detectedLaunchers) {
        if (pkg == null || pkg.isEmpty()) return false;
        if (detectedLaunchers != null && detectedLaunchers.contains(pkg)) return true;
        String lower = pkg.toLowerCase(Locale.US);
        return lower.contains(".launcher")
            || lower.contains("nexuslauncher")
            || lower.contains("miui.home")
            || lower.contains("oppo.launcher")
            || lower.contains("oneplus.launcher")
            || lower.contains("bbk.launcher")
            || lower.contains("sec.android.app.launcher")
            || lower.contains("huawei.android.launcher")
            || lower.contains("hihonor.android.launcher")
            || lower.contains("launcher3")
            || lower.contains("trebuchet");
    }

    /**
     * Compute authoritative today usage, yesterday split, total screen-on time,
     * and per-package 5-minute pause/resume continuous durations from UsageEvents.
     */
    public static Snapshot computeSnapshot(Context context, long nowMs) {
        Snapshot snap = new Snapshot();
        snap.computedAtMs = nowMs;
        snap.todayMidnightMs = getLocalMidnightMs(nowMs);
        snap.yesterdayMidnightMs = snap.todayMidnightMs - 24L * 60L * 60L * 1000L;

        if (context == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) {
            snap.dataStatus = "unavailable";
            return snap;
        }

        UsageStatsManager usm = (UsageStatsManager) context.getSystemService(Context.USAGE_STATS_SERVICE);
        if (usm == null) {
            snap.dataStatus = "unavailable";
            return snap;
        }

        try {
            // Query from yesterday's local midnight so cross-day sessions (e.g. 23:30->00:40) split accurately.
            UsageEvents events = usm.queryEvents(snap.yesterdayMidnightMs, nowMs);
            if (events == null) {
                snap.dataStatus = "incomplete";
                restoreMinimalPersistedContinuous(context, snap, nowMs);
                return snap;
            }

            String activePkg = "";
            boolean screenInteractive = true;
            boolean hasScreenEvent = false;
            long screenOnStartMs = 0L;
            long totalScreenOnTodayMs = 0L;
            Set<String> launcherPackages = getLauncherPackages(context);

            UsageEvents.Event ev = new UsageEvents.Event();
            while (events.hasNextEvent()) {
                events.getNextEvent(ev);
                long ts = ev.getTimeStamp();
                if (ts > nowMs + 5000L) continue;
                if (ts > nowMs) ts = nowMs;

                int type = ev.getEventType();
                String pkg = ev.getPackageName();

                // Screen interactive events (API 23+ constants: 15=SCREEN_INTERACTIVE, 16=SCREEN_NON_INTERACTIVE, 17=KEYGUARD_SHOWN, 18=KEYGUARD_HIDDEN, 26=DEVICE_SHUTDOWN, 27=DEVICE_STARTUP)
                if (type == 15 /* SCREEN_INTERACTIVE */) {
                    hasScreenEvent = true;
                    if (!screenInteractive || screenOnStartMs <= 0L) {
                        screenOnStartMs = ts;
                    }
                    screenInteractive = true;
                    continue;
                }
                if (type == 16 /* SCREEN_NON_INTERACTIVE */ || type == 17 /* KEYGUARD_SHOWN */ || type == 26 /* DEVICE_SHUTDOWN */) {
                    if (type == 16 || type == 26) {
                        hasScreenEvent = true;
                        if (screenInteractive && screenOnStartMs > 0L && ts > screenOnStartMs) {
                            long s = Math.max(screenOnStartMs, snap.todayMidnightMs);
                            if (ts > s) totalScreenOnTodayMs += (ts - s);
                        }
                        screenOnStartMs = 0L;
                        screenInteractive = false;
                    }
                    pauseAllActive(snap, ts);
                    activePkg = "";
                    continue;
                }
                if (type == 27 /* DEVICE_STARTUP */) {
                    pauseAllActive(snap, ts);
                    activePkg = "";
                    continue;
                }
                if (type == 18 /* KEYGUARD_HIDDEN */) {
                    continue;
                }

                if (pkg == null || isIgnoredSystemUiPackage(pkg)) {
                    continue;
                }

                // Leaving foreground app to launcher/home MUST pause the active app immediately (without counting launcher time).
                if (isLauncherPackage(pkg, launcherPackages)) {
                    if (type == UsageEvents.Event.ACTIVITY_RESUMED || type == UsageEvents.Event.MOVE_TO_FOREGROUND) {
                        if (!activePkg.isEmpty()) {
                            pausePackage(snap, activePkg, ts);
                            activePkg = "";
                        }
                    }
                    continue;
                }

                if (type == UsageEvents.Event.ACTIVITY_RESUMED || type == UsageEvents.Event.MOVE_TO_FOREGROUND) {
                    if (!hasScreenEvent) {
                        screenInteractive = true;
                    }
                    // Same-package Activity switch keeps continuous timer running untouched.
                    if (pkg.equals(activePkg)) {
                        AppSummary cur = getOrCreate(snap, pkg);
                        if ("active".equals(cur.state)) {
                            cur.lastTimeUsedMs = Math.max(cur.lastTimeUsedMs, ts);
                            continue;
                        }
                    }
                    // Leaving previous app pauses it immediately.
                    if (!activePkg.isEmpty() && !activePkg.equals(pkg)) {
                        pausePackage(snap, activePkg, ts);
                    }
                    AppSummary st = getOrCreate(snap, pkg);
                    if ("paused".equals(st.state) && st.pausedAtMs > 0L) {
                        long pausedDur = Math.max(0L, ts - st.pausedAtMs);
                        if (pausedDur > PAUSE_GRACE_MS) {
                            st.continuousMs = 0L;
                        }
                    } else {
                        st.continuousMs = 0L;
                    }
                    st.state = "active";
                    st.activeStartMs = ts;
                    st.pausedAtMs = 0L;
                    st.lastTimeUsedMs = Math.max(st.lastTimeUsedMs, ts);
                    activePkg = pkg;
                } else if (type == UsageEvents.Event.ACTIVITY_PAUSED || type == UsageEvents.Event.MOVE_TO_BACKGROUND) {
                    if (pkg.equals(activePkg)) {
                        AppSummary st = snap.apps.get(pkg);
                        if (st != null && "active".equals(st.state)) {
                            st.lastTimeUsedMs = Math.max(st.lastTimeUsedMs, ts);
                        }
                    }
                }
            }

            if (hasScreenEvent && screenInteractive && screenOnStartMs > 0L && nowMs > screenOnStartMs) {
                long s = Math.max(screenOnStartMs, snap.todayMidnightMs);
                if (nowMs > s) totalScreenOnTodayMs += (nowMs - s);
            }

            long maxPossibleTodayMs = Math.max(0L, nowMs - snap.todayMidnightMs);
            if (totalScreenOnTodayMs > maxPossibleTodayMs) {
                totalScreenOnTodayMs = maxPossibleTodayMs;
            }
            snap.totalScreenOnTodayMs = hasScreenEvent ? totalScreenOnTodayMs : 0L;
            snap.screenTimeAvailable = hasScreenEvent;
            snap.dataStatus = hasScreenEvent ? "ok" : "incomplete";

            // Finalize open states as of nowMs
            for (AppSummary st : snap.apps.values()) {
                if ("active".equals(st.state) && st.activeStartMs > 0L && nowMs >= st.activeStartMs) {
                    st.continuousMs += (nowMs - st.activeStartMs);
                    addSplitDaily(st, st.activeStartMs, nowMs, snap.todayMidnightMs, snap.yesterdayMidnightMs);
                    st.lastTimeUsedMs = nowMs;
                    snap.activePackageName = st.packageName;
                    snap.activeContinuousMs = st.continuousMs;
                } else if ("paused".equals(st.state) && st.pausedAtMs > 0L) {
                    long pausedForMs = Math.max(0L, nowMs - st.pausedAtMs);
                    if (pausedForMs <= PAUSE_GRACE_MS) {
                        st.pauseRemainingSeconds = (int) Math.ceil((PAUSE_GRACE_MS - pausedForMs) / 1000.0);
                    } else {
                        st.state = "idle";
                        st.continuousMs = 0L;
                        st.pauseRemainingSeconds = 0;
                    }
                }
            }

            persistMinimalContinuousState(context, snap, nowMs);
        } catch (Throwable t) {
            Log.w(TAG, "computeSnapshot error: " + t.getClass().getSimpleName());
            snap.dataStatus = "incomplete";
            restoreMinimalPersistedContinuous(context, snap, nowMs);
        }

        return snap;
    }

    private static AppSummary getOrCreate(Snapshot snap, String pkg) {
        AppSummary st = snap.apps.get(pkg);
        if (st == null) {
            st = new AppSummary(pkg);
            snap.apps.put(pkg, st);
        }
        return st;
    }

    private static void pausePackage(Snapshot snap, String pkg, long ts) {
        AppSummary st = snap.apps.get(pkg);
        if (st == null || !"active".equals(st.state)) return;
        if (st.activeStartMs > 0L && ts > st.activeStartMs) {
            st.continuousMs += (ts - st.activeStartMs);
            addSplitDaily(st, st.activeStartMs, ts, snap.todayMidnightMs, snap.yesterdayMidnightMs);
            st.lastTimeUsedMs = Math.max(st.lastTimeUsedMs, ts);
        }
        st.activeStartMs = 0L;
        st.pausedAtMs = ts;
        st.state = "paused";
    }

    private static void pauseAllActive(Snapshot snap, long ts) {
        for (AppSummary st : snap.apps.values()) {
            if ("active".equals(st.state)) {
                pausePackage(snap, st.packageName, ts);
            }
        }
    }

    private static void addSplitDaily(
        AppSummary st,
        long startMs,
        long endMs,
        long todayMidnightMs,
        long yesterdayMidnightMs
    ) {
        if (endMs <= startMs) return;
        long clampedStart = Math.max(yesterdayMidnightMs, startMs);
        if (endMs <= clampedStart) return;

        if (clampedStart < todayMidnightMs) {
            long yEnd = Math.min(endMs, todayMidnightMs);
            if (yEnd > clampedStart) st.yesterdayTotalMs += (yEnd - clampedStart);
        }
        if (endMs > todayMidnightMs) {
            long tStart = Math.max(clampedStart, todayMidnightMs);
            if (endMs > tStart) st.todayTotalMs += (endMs - tStart);
        }
    }

    private static void persistMinimalContinuousState(Context context, Snapshot snap, long nowMs) {
        try {
            SharedPreferences sp = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            JSONObject obj = new JSONObject();
            for (AppSummary st : snap.apps.values()) {
                if ("active".equals(st.state) || ("paused".equals(st.state) && st.continuousMs > 0L)) {
                    JSONObject item = new JSONObject();
                    item.put("state", st.state);
                    item.put("continuousMs", st.continuousMs);
                    item.put("pausedAtMs", st.pausedAtMs);
                    item.put("lastTimeUsedMs", st.lastTimeUsedMs);
                    obj.put(st.packageName, item);
                }
            }
            sp.edit()
                .putString(KEY_STATE_JSON, obj.toString())
                .putLong(KEY_BOOT_ELAPSED, SystemClock.elapsedRealtime())
                .putLong(KEY_BOOT_WALL, nowMs)
                .apply();
        } catch (Throwable ignored) {
            // non-blocking
        }
    }

    private static void restoreMinimalPersistedContinuous(Context context, Snapshot snap, long nowMs) {
        try {
            SharedPreferences sp = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String raw = sp.getString(KEY_STATE_JSON, "");
            if (raw == null || raw.isEmpty()) return;
            long savedElapsed = sp.getLong(KEY_BOOT_ELAPSED, 0L);
            long curElapsed = SystemClock.elapsedRealtime();
            // Device rebooted if elapsed clock went backwards; do not carry stale active timers across reboots.
            if (savedElapsed > 0L && curElapsed < savedElapsed) return;

            JSONObject obj = new JSONObject(raw);
            Iterator<String> keys = obj.keys();
            while (keys.hasNext()) {
                String pkg = keys.next();
                JSONObject item = obj.optJSONObject(pkg);
                if (item == null) continue;
                long pausedAt = item.optLong("pausedAtMs", 0L);
                long contMs = item.optLong("continuousMs", 0L);
                if (pausedAt > 0L && nowMs - pausedAt <= PAUSE_GRACE_MS && contMs > 0L) {
                    AppSummary st = getOrCreate(snap, pkg);
                    st.state = "paused";
                    st.continuousMs = contMs;
                    st.pausedAtMs = pausedAt;
                    st.lastTimeUsedMs = item.optLong("lastTimeUsedMs", pausedAt);
                    st.pauseRemainingSeconds = (int) Math.ceil((PAUSE_GRACE_MS - (nowMs - pausedAt)) / 1000.0);
                }
            }
        } catch (Throwable ignored) {
            // non-blocking
        }
    }
}
