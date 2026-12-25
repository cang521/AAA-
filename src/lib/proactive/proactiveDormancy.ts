/**
 * Module 08: Long-term inactive character auto-dormancy system.
 *
 * Rules (strictly driven by real user-sent message timestamp `lastUserMsgAt`):
 * - `manualDormant === true` -> manual_dormant (0 API calls, stays until manually cleared)
 * - `lastUserMsgAt <= 0`     -> never_chatted (dormant by default, 0 API calls)
 * - age >= 7 days            -> dormant_7d (dormant, 0 API calls)
 * - age >= 3d && age < 7d    -> minimal_daily (max 1 AI evaluation/day)
 * - age > 24h && age < 3d    -> reduced (reduced evaluation frequency)
 * - age <= 24h               -> active (normal evaluation)
 *
 * `lastUserMsgAt` must ONLY be updated by real user-sent messages, NEVER by:
 * AI messages, follow-ups, system cards, background updates, inner thoughts,
 * opening a chat, importing history, or sync operations.
 */

import { CharacterDormancyState, ProactiveDormancyTier } from '../../types';

export const DORMANCY_STORAGE_KEY = 'proactive_character_dormancy_v1';
export const DORMANCY_INIT_MIGRATION_KEY = 'proactive_dormancy_init_v1_done';

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;

export interface DormancyEvaluation {
  tier: ProactiveDormancyTier;
  isDormant: boolean;
  allowProactiveEval: boolean;
  allowLifeEventTrigger: boolean;
  allowFollowUp: boolean;
  allowMemoryLoad: boolean;
  reason: string;
  minEvalIntervalMs: number;
  maxEvalsPerDay?: number;
}

export function formatLocalDateStr(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function loadDormancyStates(): Record<string, CharacterDormancyState> {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(DORMANCY_STORAGE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return {};
}

export function saveDormancyStates(states: Record<string, CharacterDormancyState>): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(DORMANCY_STORAGE_KEY, JSON.stringify(states));
    }
  } catch {
    // ignore
  }
}

export function getCharacterDormancyState(characterId: string): CharacterDormancyState {
  const all = loadDormancyStates();
  return (
    all[characterId] || {
      characterId,
      lastUserMsgAt: 0,
      manualDormant: false,
      updatedAt: 0,
    }
  );
}

/**
 * Pure tier evaluation given dormancy state and timestamp.
 */
export function evaluateCharacterDormancy(
  state: Partial<CharacterDormancyState> | null | undefined,
  nowMs: number = Date.now()
): DormancyEvaluation {
  if (state?.manualDormant) {
    return {
      tier: 'manual_dormant',
      isDormant: true,
      allowProactiveEval: false,
      allowLifeEventTrigger: false,
      allowFollowUp: false,
      allowMemoryLoad: false,
      reason: '用户手动设为休眠，暂停主动消息评估',
      minEvalIntervalMs: Number.POSITIVE_INFINITY,
    };
  }

  const lastUserMsgAt = typeof state?.lastUserMsgAt === 'number' && Number.isFinite(state.lastUserMsgAt)
    ? state.lastUserMsgAt
    : 0;

  if (lastUserMsgAt <= 0) {
    return {
      tier: 'never_chatted',
      isDormant: true,
      allowProactiveEval: false,
      allowLifeEventTrigger: false,
      allowFollowUp: false,
      allowMemoryLoad: false,
      reason: '从未与该角色真实聊过天，默认休眠不消耗主动调用',
      minEvalIntervalMs: Number.POSITIVE_INFINITY,
    };
  }

  const ageMs = Math.max(0, nowMs - lastUserMsgAt);

  if (ageMs >= 7 * DAY_MS) {
    return {
      tier: 'dormant_7d',
      isDormant: true,
      allowProactiveEval: false,
      allowLifeEventTrigger: false,
      allowFollowUp: false,
      allowMemoryLoad: false,
      reason: '已超过 7 天未收到你的真实消息，自动进入休眠',
      minEvalIntervalMs: Number.POSITIVE_INFINITY,
    };
  }

  if (ageMs >= 3 * DAY_MS) {
    const todayStr = formatLocalDateStr(nowMs);
    const alreadyEvaluatedToday = state?.lastDailyEvalDate === todayStr;
    return {
      tier: 'minimal_daily',
      isDormant: false,
      allowProactiveEval: !alreadyEvaluatedToday,
      allowLifeEventTrigger: !alreadyEvaluatedToday,
      allowFollowUp: false,
      allowMemoryLoad: !alreadyEvaluatedToday,
      reason: alreadyEvaluatedToday
        ? '已 3~7 天未互动，今日 1 次低频评估已用完'
        : '已 3~7 天未互动，降频为每日最多 1 次 AI 评估',
      minEvalIntervalMs: DAY_MS,
      maxEvalsPerDay: 1,
    };
  }

  if (ageMs > DAY_MS) {
    return {
      tier: 'reduced',
      isDormant: false,
      allowProactiveEval: true,
      allowLifeEventTrigger: true,
      allowFollowUp: true,
      allowMemoryLoad: true,
      reason: '已 24 小时~3 天未互动，降低主动评估频率',
      minEvalIntervalMs: 3 * HOUR_MS,
    };
  }

  return {
    tier: 'active',
    isDormant: false,
    allowProactiveEval: true,
    allowLifeEventTrigger: true,
    allowFollowUp: true,
    allowMemoryLoad: true,
    reason: '近 24 小时内有真实互动，正常评估主动消息',
    minEvalIntervalMs: 45 * 60 * 1000,
  };
}

/**
 * Update ONLY when a real user-sent message is saved (never AI/system/imported).
 * Automatically wakes a non-manually-dormant character back to active.
 */
export function recordRealUserMessageForDormancy(
  characterId: string,
  timestampMs: number,
  nowMs: number = Date.now()
): CharacterDormancyState {
  const all = loadDormancyStates();
  const prev = all[characterId] || {
    characterId,
    lastUserMsgAt: 0,
    manualDormant: false,
    updatedAt: 0,
  };
  const nextLastUser = Math.max(prev.lastUserMsgAt || 0, timestampMs || 0);
  const nextState: CharacterDormancyState = {
    ...prev,
    characterId,
    lastUserMsgAt: nextLastUser,
    updatedAt: nowMs,
  };
  nextState.tier = evaluateCharacterDormancy(nextState, nowMs).tier;
  all[characterId] = nextState;
  saveDormancyStates(all);
  return nextState;
}

export function setCharacterManualDormant(
  characterId: string,
  dormant: boolean,
  nowMs: number = Date.now()
): CharacterDormancyState {
  const all = loadDormancyStates();
  const prev = all[characterId] || {
    characterId,
    lastUserMsgAt: 0,
    updatedAt: 0,
  };
  const nextState: CharacterDormancyState = {
    ...prev,
    characterId,
    manualDormant: dormant,
    manualDormantUpdatedAt: nowMs,
    updatedAt: nowMs,
  };
  nextState.tier = evaluateCharacterDormancy(nextState, nowMs).tier;
  all[characterId] = nextState;
  saveDormancyStates(all);
  return nextState;
}

export function recordMinimalDailyEval(characterId: string, nowMs: number = Date.now()): void {
  const all = loadDormancyStates();
  const prev = all[characterId] || {
    characterId,
    lastUserMsgAt: 0,
    updatedAt: 0,
  };
  all[characterId] = {
    ...prev,
    characterId,
    lastDailyEvalDate: formatLocalDateStr(nowMs),
    lastMinimalEvalAt: nowMs,
    updatedAt: nowMs,
  };
  saveDormancyStates(all);
}

/**
 * Initialize dormancy states from real chat timestamp map on first upgrade.
 */
export function initializeDormancyFromRealTimestamps(
  realLastUserMsgByChar: Record<string, number>,
  nowMs: number = Date.now()
): Record<string, CharacterDormancyState> {
  const all = loadDormancyStates();
  let changed = false;
  for (const [charId, ts] of Object.entries(realLastUserMsgByChar)) {
    if (!charId) continue;
    const prev = all[charId];
    const safeTs = typeof ts === 'number' && Number.isFinite(ts) && ts > 0 ? ts : 0;
    if (!prev || safeTs > (prev.lastUserMsgAt || 0)) {
      const next: CharacterDormancyState = {
        characterId: charId,
        lastUserMsgAt: Math.max(prev?.lastUserMsgAt || 0, safeTs),
        manualDormant: prev?.manualDormant || false,
        manualDormantUpdatedAt: prev?.manualDormantUpdatedAt,
        lastDailyEvalDate: prev?.lastDailyEvalDate,
        lastMinimalEvalAt: prev?.lastMinimalEvalAt,
        updatedAt: nowMs,
      };
      next.tier = evaluateCharacterDormancy(next, nowMs).tier;
      all[charId] = next;
      changed = true;
    }
  }
  if (changed) {
    saveDormancyStates(all);
  }
  return all;
}

export function getDormancyTierLabel(tier: ProactiveDormancyTier): string {
  switch (tier) {
    case 'manual_dormant':
      return '手动休眠';
    case 'never_chatted':
      return '未聊过（休眠）';
    case 'dormant_7d':
      return '7天未聊（休眠）';
    case 'minimal_daily':
      return '3~7天未聊（每日1次）';
    case 'reduced':
      return '24h~3天未聊（降频）';
    case 'active':
    default:
      return '活跃（正常）';
  }
}
