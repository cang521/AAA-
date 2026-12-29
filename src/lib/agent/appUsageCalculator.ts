/**
 * appUsageCalculator.ts
 *
 * Single authoritative TypeScript rule engine for Android app usage statistics,
 * local-midnight (00:00) cross-day splitting, screen-on duration calculation,
 * and independent per-package 5-minute (300s) pause-and-resume continuous timing.
 *
 * Strictly distinct from the App-Lock 5-minute reminder grace period!
 */

export const APP_CONTINUOUS_PAUSE_GRACE_MS = 5 * 60 * 1000; // 300 seconds (5 minutes)

export type AppUsageSessionState = 'active' | 'paused' | 'idle' | 'unknown';
export type AppUsageDataStatus = 'ok' | 'incomplete' | 'unavailable' | 'permission_denied';

export interface UsageEventRecord {
  packageName: string;
  eventType:
    | 'activity_resumed'
    | 'activity_paused'
    | 'activity_stopped'
    | 'screen_interactive'
    | 'screen_non_interactive'
    | 'keyguard_shown'
    | 'keyguard_hidden'
    | 'device_shutdown'
    | 'device_startup';
  timestampMs: number;
  className?: string;
}

export interface PerAppContinuousState {
  packageName: string;
  state: AppUsageSessionState;
  continuousMs: number;
  activeSegmentStartMs: number;
  pausedAtMs: number;
  todayTotalMs: number;
  yesterdayTotalMs: number;
  lastTimeUsedMs: number;
}

export interface ComputedAppUsageSummary {
  packageName: string;
  state: AppUsageSessionState;
  continuousMs: number;
  continuousSeconds: number;
  continuousMinutes: number;
  todayTotalMs: number;
  todayTotalMinutes: number;
  yesterdayTotalMs: number;
  yesterdayTotalMinutes: number;
  lastTimeUsedMs: number;
  pauseRemainingSeconds: number;
}

export interface ComputedUsageReport {
  computedAtMs: number;
  todayMidnightMs: number;
  yesterdayMidnightMs: number;
  totalScreenOnTodayMs: number;
  totalScreenOnTodayMinutes: number;
  activePackageName: string;
  activeContinuousMs: number;
  dataStatus: AppUsageDataStatus;
  apps: ComputedAppUsageSummary[];
}

export function getLocalMidnightMs(tsMs: number): number {
  const d = new Date(tsMs);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

export function isIgnoredSystemUiPackage(pkg: string): boolean {
  if (!pkg) return true;
  const lower = pkg.toLowerCase();
  return (
    pkg === 'com.android.systemui' ||
    pkg === 'android' ||
    lower.includes('notification_shade') ||
    lower.includes('notificationshade') ||
    pkg.startsWith('com.android.inputmethod') ||
    pkg.includes('.inputmethod.') ||
    pkg.includes('.honeyboard') ||
    pkg === 'com.google.android.inputmethod.latin'
  );
}

export function isLauncherPackage(pkg: string): boolean {
  if (!pkg) return false;
  const lower = pkg.toLowerCase();
  return (
    lower.includes('.launcher') ||
    lower.includes('nexuslauncher') ||
    lower.includes('miui.home') ||
    lower.includes('oppo.launcher') ||
    lower.includes('oneplus.launcher') ||
    lower.includes('bbk.launcher') ||
    lower.includes('sec.android.app.launcher') ||
    lower.includes('huawei.android.launcher') ||
    lower.includes('hihonor.android.launcher') ||
    lower.includes('launcher3') ||
    lower.includes('trebuchet')
  );
}

/** Add interval [startMs, endMs] split strictly across local midnight boundaries. */
function addSplitDailyDuration(
  target: PerAppContinuousState,
  startMs: number,
  endMs: number,
  todayMidnightMs: number,
  yesterdayMidnightMs: number
): void {
  if (endMs <= startMs) return;
  const clampedStart = Math.max(yesterdayMidnightMs, startMs);
  if (endMs <= clampedStart) return;

  // Portion before today's midnight belongs to yesterday
  if (clampedStart < todayMidnightMs) {
    const yEnd = Math.min(endMs, todayMidnightMs);
    if (yEnd > clampedStart) {
      target.yesterdayTotalMs += yEnd - clampedStart;
    }
  }
  // Portion at/after today's midnight belongs to today
  if (endMs > todayMidnightMs) {
    const tStart = Math.max(clampedStart, todayMidnightMs);
    if (endMs > tStart) {
      target.todayTotalMs += endMs - tStart;
    }
  }
}

/**
 * Compute authoritative per-app usage & separate screen-on time from ordered UsageEvents.
 *
 * Rules guaranteed:
 *  - Local 00:00 daily boundary with exact cross-day split (23:30→00:40 => yesterday 30m, today 40m, cont 70m).
 *  - 5-minute (300s) pause/resume grace per package (<= 300s resumes; > 300s resets to 0).
 *  - Same-package Activity transitions / keyboard / SystemUI NEVER reset continuousMs.
 *  - Screen-off / keyguard pauses active app and NEVER accumulates lock-screen duration.
 *  - Total screen-on time is computed strictly from screen interactive intervals, NEVER summed from apps.
 */
export function computeUsageFromEvents(
  events: UsageEventRecord[],
  nowMs: number,
  options?: {
    selfPackageName?: string;
    ignoreSystemUi?: boolean;
  }
): ComputedUsageReport {
  const todayMidnightMs = getLocalMidnightMs(nowMs);
  const yesterdayMidnightMs = todayMidnightMs - 24 * 60 * 60 * 1000;
  const ignoreSys = options?.ignoreSystemUi !== false;

  const sorted = [...(events || [])]
    .filter((e) => e && Number.isFinite(e.timestampMs) && e.timestampMs <= nowMs + 5000)
    .sort((a, b) => a.timestampMs - b.timestampMs);

  const states = new Map<string, PerAppContinuousState>();
  const getOrCreate = (pkg: string): PerAppContinuousState => {
    let st = states.get(pkg);
    if (!st) {
      st = {
        packageName: pkg,
        state: 'idle',
        continuousMs: 0,
        activeSegmentStartMs: 0,
        pausedAtMs: 0,
        todayTotalMs: 0,
        yesterdayTotalMs: 0,
        lastTimeUsedMs: 0,
      };
      states.set(pkg, st);
    }
    return st;
  };

  let activePkg = '';
  let screenInteractive = true;
  let hasScreenEvent = false;
  let screenOnStartMs = 0;
  let totalScreenOnTodayMs = 0;

  const pausePackage = (pkg: string, ts: number) => {
    const st = states.get(pkg);
    if (!st || st.state !== 'active') return;
    if (st.activeSegmentStartMs > 0 && ts > st.activeSegmentStartMs) {
      const segDur = ts - st.activeSegmentStartMs;
      st.continuousMs += segDur;
      addSplitDailyDuration(st, st.activeSegmentStartMs, ts, todayMidnightMs, yesterdayMidnightMs);
      st.lastTimeUsedMs = Math.max(st.lastTimeUsedMs, ts);
    }
    st.activeSegmentStartMs = 0;
    st.pausedAtMs = ts;
    st.state = 'paused';
  };

  const pauseAllActive = (ts: number) => {
    for (const [pkg, st] of states.entries()) {
      if (st.state === 'active') {
        pausePackage(pkg, ts);
      }
    }
    activePkg = '';
  };

  for (const ev of sorted) {
    const ts = Math.min(ev.timestampMs, nowMs);
    if (ev.eventType === 'screen_interactive') {
      hasScreenEvent = true;
      if (!screenInteractive || screenOnStartMs <= 0) {
        screenOnStartMs = ts;
      }
      screenInteractive = true;
      continue;
    }

    if (
      ev.eventType === 'screen_non_interactive' ||
      ev.eventType === 'keyguard_shown' ||
      ev.eventType === 'device_shutdown'
    ) {
      if (ev.eventType === 'screen_non_interactive' || ev.eventType === 'device_shutdown') {
        hasScreenEvent = true;
        if (screenInteractive && screenOnStartMs > 0 && ts > screenOnStartMs) {
          const s = Math.max(screenOnStartMs, todayMidnightMs);
          if (ts > s) totalScreenOnTodayMs += ts - s;
        }
        screenOnStartMs = 0;
        screenInteractive = false;
      }
      pauseAllActive(ts);
      continue;
    }

    if (ev.eventType === 'keyguard_hidden') {
      continue;
    }

    if (ev.eventType === 'device_startup') {
      pauseAllActive(ts);
      continue;
    }

    const pkg = ev.packageName || '';
    if (!pkg || (ignoreSys && isIgnoredSystemUiPackage(pkg))) {
      continue;
    }

    if (isLauncherPackage(pkg)) {
      if (ev.eventType === 'activity_resumed' && activePkg) {
        pausePackage(activePkg, ts);
        activePkg = '';
      }
      continue;
    }

    if (ev.eventType === 'activity_resumed') {
      if (!hasScreenEvent) {
        screenInteractive = true;
      }
      // Same-package Activity switch: keep active segment running untouched!
      if (activePkg === pkg) {
        const cur = getOrCreate(pkg);
        if (cur.state === 'active') {
          cur.lastTimeUsedMs = Math.max(cur.lastTimeUsedMs, ts);
          continue;
        }
      }
      // Switching from another app pauses the previous app immediately.
      if (activePkg && activePkg !== pkg) {
        pausePackage(activePkg, ts);
      }

      const st = getOrCreate(pkg);
      if (st.state === 'paused' && st.pausedAtMs > 0) {
        const pausedDuration = Math.max(0, ts - st.pausedAtMs);
        if (pausedDuration <= APP_CONTINUOUS_PAUSE_GRACE_MS) {
          // Resume continuous timer within 5-minute grace window!
          st.state = 'active';
          st.activeSegmentStartMs = ts;
          st.pausedAtMs = 0;
        } else {
          // Exceeded 5 minutes: reset continuous counter, keep daily total intact.
          st.continuousMs = 0;
          st.state = 'active';
          st.activeSegmentStartMs = ts;
          st.pausedAtMs = 0;
        }
      } else {
        st.continuousMs = 0;
        st.state = 'active';
        st.activeSegmentStartMs = ts;
        st.pausedAtMs = 0;
      }
      st.lastTimeUsedMs = Math.max(st.lastTimeUsedMs, ts);
      activePkg = pkg;
    } else if (ev.eventType === 'activity_paused' || ev.eventType === 'activity_stopped') {
      if (activePkg === pkg && ev.eventType === 'activity_paused') {
        // Defer immediate pause on transient same-app activity transitions until next app resume,
        // screen-off, or explicit stop of the active app — or mark paused cleanly at ts if needed.
        // We record the latest activity pause via lastTimeUsedMs without losing continuousMs.
        const st = states.get(pkg);
        if (st && st.state === 'active') {
          st.lastTimeUsedMs = Math.max(st.lastTimeUsedMs, ts);
        }
      }
    }
  }

  // Finalize open screen-on interval up to nowMs (clamped to todayMidnightMs..nowMs)
  if (hasScreenEvent && screenInteractive && screenOnStartMs > 0 && nowMs > screenOnStartMs) {
    const s = Math.max(screenOnStartMs, todayMidnightMs);
    if (nowMs > s) totalScreenOnTodayMs += nowMs - s;
  }

  // Never allow totalScreenOnTodayMs to exceed elapsed time since local midnight.
  const maxPossibleTodayMs = Math.max(0, nowMs - todayMidnightMs);
  if (totalScreenOnTodayMs > maxPossibleTodayMs) {
    totalScreenOnTodayMs = maxPossibleTodayMs;
  }

  // Build final summaries as of nowMs without mutating original event array.
  const apps: ComputedAppUsageSummary[] = [];
  for (const st of states.values()) {
    let effState: AppUsageSessionState = st.state;
    let effContinuousMs = st.continuousMs;
    let effTodayMs = st.todayTotalMs;
    let effYesterdayMs = st.yesterdayTotalMs;
    let effLastUsed = st.lastTimeUsedMs;
    let pauseRemainingSeconds = 0;

    if (st.state === 'active' && st.activeSegmentStartMs > 0 && nowMs >= st.activeSegmentStartMs) {
      effContinuousMs += nowMs - st.activeSegmentStartMs;
      const tmp = { ...st, todayTotalMs: effTodayMs, yesterdayTotalMs: effYesterdayMs };
      addSplitDailyDuration(tmp, st.activeSegmentStartMs, nowMs, todayMidnightMs, yesterdayMidnightMs);
      effTodayMs = tmp.todayTotalMs;
      effYesterdayMs = tmp.yesterdayTotalMs;
      effLastUsed = nowMs;
    } else if (st.state === 'paused' && st.pausedAtMs > 0) {
      const pausedForMs = Math.max(0, nowMs - st.pausedAtMs);
      if (pausedForMs <= APP_CONTINUOUS_PAUSE_GRACE_MS) {
        pauseRemainingSeconds = Math.ceil((APP_CONTINUOUS_PAUSE_GRACE_MS - pausedForMs) / 1000);
      } else {
        effState = 'idle';
        effContinuousMs = 0;
        pauseRemainingSeconds = 0;
      }
    }

    apps.push({
      packageName: st.packageName,
      state: effState,
      continuousMs: effContinuousMs,
      continuousSeconds: Math.floor(effContinuousMs / 1000),
      continuousMinutes: Math.floor(effContinuousMs / 60000),
      todayTotalMs: effTodayMs,
      todayTotalMinutes: Math.floor(effTodayMs / 60000),
      yesterdayTotalMs: effYesterdayMs,
      yesterdayTotalMinutes: Math.floor(effYesterdayMs / 60000),
      lastTimeUsedMs: effLastUsed,
      pauseRemainingSeconds,
    });
  }

  apps.sort((a, b) => {
    if (a.state === 'active' && b.state !== 'active') return -1;
    if (b.state === 'active' && a.state !== 'active') return 1;
    if (b.todayTotalMs !== a.todayTotalMs) return b.todayTotalMs - a.todayTotalMs;
    return b.lastTimeUsedMs - a.lastTimeUsedMs;
  });

  const activeSummary = apps.find((a) => a.packageName === activePkg && a.state === 'active');

  return {
    computedAtMs: nowMs,
    todayMidnightMs,
    yesterdayMidnightMs,
    totalScreenOnTodayMs: hasScreenEvent ? totalScreenOnTodayMs : 0,
    totalScreenOnTodayMinutes: hasScreenEvent ? Math.floor(totalScreenOnTodayMs / 60000) : 0,
    activePackageName: activeSummary ? activeSummary.packageName : '',
    activeContinuousMs: activeSummary ? activeSummary.continuousMs : 0,
    dataStatus: hasScreenEvent ? 'ok' : 'incomplete',
    apps,
  };
}

/**
 * Format duration clearly in Chinese. Shows seconds when showSeconds is true or < 60s.
 */
export function formatUsageDuration(msOrMinutes: number, unit: 'ms' | 'minutes' = 'ms', showSeconds = false): string {
  const totalSec =
    unit === 'ms' ? Math.max(0, Math.floor((msOrMinutes || 0) / 1000)) : Math.max(0, Math.floor((msOrMinutes || 0) * 60));
  if (totalSec <= 0) return '0分钟';
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    if (showSeconds && s > 0) return `${h}小时${m}分钟${s}秒`;
    return m > 0 ? `${h}小时${m}分钟` : `${h}小时`;
  }
  if (m > 0) {
    return showSeconds && s > 0 ? `${m}分钟${s}秒` : `${m}分钟`;
  }
  return `${s}秒`;
}

/**
 * Format "最近使用" strictly following local calendar dates:
 * - active: 正在使用
 * - < 1 min: 刚刚
 * - < 1 hour: XX分钟前
 * - today >= 1h: 今天 HH:mm
 * - yesterday: 昨天 HH:mm
 * - earlier: MM月DD日 HH:mm
 * - no record: 暂无记录
 */
export function formatRecentUsedLabel(
  tsMs: number | undefined | null,
  state?: AppUsageSessionState,
  nowMs: number = Date.now()
): string {
  if (state === 'active') return '正在使用';
  if (!tsMs || !Number.isFinite(tsMs) || tsMs <= 0) return '暂无记录';

  const diffMs = Math.max(0, nowMs - tsMs);
  if (diffMs < 60 * 1000) return '刚刚';
  if (diffMs < 60 * 60 * 1000) {
    return `${Math.floor(diffMs / 60000)}分钟前`;
  }

  const todayMidnight = getLocalMidnightMs(nowMs);
  const yesterdayMidnight = todayMidnight - 24 * 60 * 60 * 1000;
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');

  if (tsMs >= todayMidnight) {
    return `今天 ${hh}:${mm}`;
  }
  if (tsMs >= yesterdayMidnight) {
    return `昨天 ${hh}:${mm}`;
  }
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${month}月${day}日 ${hh}:${mm}`;
}

export function getUsageSessionStateLabel(state?: AppUsageSessionState): string {
  switch (state) {
    case 'active':
      return '正在使用';
    case 'paused':
      return '暂停计时';
    case 'idle':
      return '未使用';
    default:
      return '无法获取';
  }
}
