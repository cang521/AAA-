/**
 * Module 03: Dynamic Life State Signals Detector (local-only, zero extra permissions).
 *
 * Detects meaningful life-state transitions from authorized local activity signals:
 * - sleep_reeval: User has an AI_INFERRED sleep pause, yet stayed active in apps 45–60m+
 * - possible_wake_up: Overnight long lock/inactivity followed by morning unlock + sustained use
 * - leisure_session_long: Sustained leisure/social/video/game session
 * - game_or_leisure_ended: Leaving a long leisure/game session back to active/home
 * - active_no_chat_gap: User has been actively using phone for a while with long chat gap
 *
 * Guarantees:
 * - NEVER overrides USER_MANUAL or USER_EXPLICIT pauses.
 * - NEVER fabricates specific app contents.
 * - Deduplicates repeated signals via cooldown window.
 */

import { ProactivePauseState } from '../../types';

export type LifeSignalType =
  | 'sleep_reeval'
  | 'possible_wake_up'
  | 'leisure_session_long'
  | 'game_or_leisure_ended'
  | 'active_no_chat_gap';

export interface LifeSignalEvent {
  eventId: string;
  type: LifeSignalType;
  summary: string;
  detectedAt: number;
  shouldReevalAiSleepPause?: boolean;
  appCategory?: string;
  durationMinutes?: number;
}

export interface LocalActivitySnapshot {
  nowMs: number;
  screenOn?: boolean;
  unlocked?: boolean;
  lastLockAt?: number;
  lastUnlockAt?: number;
  lastScreenOnAt?: number;
  lastScreenOffAt?: number;
  continuousActiveMinutes?: number;
  currentAppPackage?: string;
  currentAppCategory?: 'game' | 'video' | 'social' | 'work' | 'other' | 'none';
  currentAppDurationMinutes?: number;
  previousAppPackage?: string;
  previousAppCategory?: 'game' | 'video' | 'social' | 'work' | 'other' | 'none';
  previousSessionMinutes?: number;
  lastUserChatAt?: number;
  activeAiPause?: ProactivePauseState | null;
}

const SIGNAL_STATE_KEY = 'proactive_life_signals_state_v1';
const SIGNAL_COOLDOWN_MS = 90 * 60 * 1000;

interface SignalMemory {
  lastEmittedByType: Partial<Record<LifeSignalType, number>>;
}

function loadSignalMemory(): SignalMemory {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(SIGNAL_STATE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore
  }
  return { lastEmittedByType: {} };
}

function saveSignalMemory(mem: SignalMemory): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SIGNAL_STATE_KEY, JSON.stringify(mem));
    }
  } catch {
    // ignore
  }
}

export function detectLifeSignals(
  snapshot: LocalActivitySnapshot,
  cooldownMapOverride?: Partial<Record<LifeSignalType, number>>
): LifeSignalEvent[] {
  const now = snapshot.nowMs;
  const events: LifeSignalEvent[] = [];
  const lastMap = cooldownMapOverride || loadSignalMemory().lastEmittedByType || {};

  const canEmit = (type: LifeSignalType, customCooldownMs = SIGNAL_COOLDOWN_MS) => {
    const last = lastMap[type] || 0;
    return now - last >= customCooldownMs;
  };

  const activeMins = Math.max(0, snapshot.continuousActiveMinutes || 0);
  const pause = snapshot.activeAiPause;
  const isAiInferredSleepPause =
    Boolean(pause) &&
    pause!.pausedUntil > now &&
    (pause!.source === 'AI_INFERRED' || (!pause!.source && pause!.category === 'ai_inferred')) &&
    pause!.allowDynamicReeval !== false &&
    /(睡|晚安|休息|sleep)/i.test(pause!.reason || '');

  // 1. Sleep re-evaluation: AI inferred sleep, yet user stayed active 45m+ in apps (unlocked === true)
  if (
    isAiInferredSleepPause &&
    snapshot.unlocked === true &&
    activeMins >= 45 &&
    canEmit('sleep_reeval', 60 * 60 * 1000)
  ) {
    events.push({
      eventId: `life_sleep_reeval_${Math.floor(now / (60 * 60 * 1000))}`,
      type: 'sleep_reeval',
      summary: `此前推测用户已休息，但用户仍持续活跃使用手机约 ${Math.round(activeMins)} 分钟，可重新评估是否自然关心`,
      detectedAt: now,
      shouldReevalAiSleepPause: true,
      appCategory: snapshot.currentAppCategory,
      durationMinutes: Math.round(activeMins),
    });
  }

  // 2. Possible wake-up: overnight long lock (>= 5h) + morning window (05:30 - 11:30) + explicitly unlocked + active >= 5m
  // Brief screen-on or time-check (< 5m or still locked) MUST NOT trigger wake-up.
  const cal = new Date(now);
  const minsOfDay = cal.getHours() * 60 + cal.getMinutes();
  const isMorningWindow = minsOfDay >= 5 * 60 + 30 && minsOfDay <= 11 * 60 + 30;
  const lockDurationMs =
    snapshot.lastLockAt && snapshot.lastUnlockAt && snapshot.lastUnlockAt > snapshot.lastLockAt
      ? snapshot.lastUnlockAt - snapshot.lastLockAt
      : 0;
  if (
    isMorningWindow &&
    snapshot.unlocked === true &&
    lockDurationMs >= 5 * 3600 * 1000 &&
    activeMins >= 5 &&
    canEmit('possible_wake_up', 6 * 3600 * 1000)
  ) {
    events.push({
      eventId: `life_wakeup_${cal.getFullYear()}_${cal.getMonth() + 1}_${cal.getDate()}`,
      type: 'possible_wake_up',
      summary: `用户夜间长时间锁屏约 ${Math.round(lockDurationMs / 3600000)} 小时后在早晨解锁并持续活跃 ${Math.round(activeMins)} 分钟，可能已起床`,
      detectedAt: now,
      shouldReevalAiSleepPause: true,
      durationMinutes: Math.round(activeMins),
    });
  }

  // 3. Long leisure / social / video / game browsing session (>= 30m in same category)
  const curCat = snapshot.currentAppCategory;
  const curAppMins =
    typeof snapshot.currentAppDurationMinutes === 'number' && snapshot.currentAppDurationMinutes > 0
      ? snapshot.currentAppDurationMinutes
      : activeMins;
  if (
    snapshot.unlocked === true &&
    (curCat === 'social' || curCat === 'video' || curCat === 'game') &&
    curAppMins >= 30 &&
    canEmit('leisure_session_long', 90 * 60 * 1000)
  ) {
    const label = curCat === 'game' ? '游戏' : curCat === 'video' ? '视频/短视频' : '社交/图文应用';
    events.push({
      eventId: `life_leisure_long_${curCat}_${Math.floor(now / (90 * 60 * 1000))}`,
      type: 'leisure_session_long',
      summary: `用户已持续浏览${label}约 ${Math.round(curAppMins)} 分钟`,
      detectedAt: now,
      appCategory: curCat,
      durationMinutes: Math.round(curAppMins),
    });
  }

  // 4. Game / leisure ended
  if (
    (snapshot.previousAppCategory === 'game' || snapshot.previousAppCategory === 'video') &&
    (snapshot.previousSessionMinutes || 0) >= 20 &&
    snapshot.currentAppCategory !== snapshot.previousAppCategory &&
    canEmit('game_or_leisure_ended', 45 * 60 * 1000)
  ) {
    events.push({
      eventId: `life_leisure_end_${Math.floor(now / (30 * 60 * 1000))}`,
      type: 'game_or_leisure_ended',
      summary: `用户刚结束约 ${Math.round(snapshot.previousSessionMinutes || 0)} 分钟的${
        snapshot.previousAppCategory === 'game' ? '游戏' : '影音娱乐'
      }使用`,
      detectedAt: now,
      appCategory: snapshot.previousAppCategory,
      durationMinutes: Math.round(snapshot.previousSessionMinutes || 0),
    });
  }

  // 5. Sustained active phone usage without chatting for >= 2h (requires explicit unlocked === true)
  const chatGapHours =
    snapshot.lastUserChatAt && snapshot.lastUserChatAt > 0 ? (now - snapshot.lastUserChatAt) / 3600000 : 0;
  if (
    snapshot.unlocked === true &&
    activeMins >= 25 &&
    chatGapHours >= 2 &&
    canEmit('active_no_chat_gap', 2 * 3600 * 1000)
  ) {
    events.push({
      eventId: `life_active_gap_${Math.floor(now / (2 * 3600 * 1000))}`,
      type: 'active_no_chat_gap',
      summary: `用户当前正活跃使用手机约 ${Math.round(activeMins)} 分钟，且已超过 ${chatGapHours.toFixed(1)} 小时未互动`,
      detectedAt: now,
      durationMinutes: Math.round(activeMins),
    });
  }

  return events;
}

export function markLifeSignalEmitted(type: LifeSignalType, nowMs: number = Date.now()): void {
  const mem = loadSignalMemory();
  mem.lastEmittedByType[type] = nowMs;
  saveSignalMemory(mem);
}
