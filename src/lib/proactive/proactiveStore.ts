import {
  ProactiveSettings,
  ProactiveEpisode,
  ProactiveEpisodeStatus,
  ProactiveFollowUpStep,
  ProactiveRejectedAttempt,
  ProactiveAction,
  ProactivePauseState,
} from '../../types';
import { clampAiPauseMinutes } from './proactiveSchema';
import {
  parseUserBusyPauseIntent,
  isExplicitUserFreeIntent,
  isExplicitGlobalFreeIntent,
} from './proactiveBusyParser';
import { recordRealUserMessageForDormancy } from './proactiveDormancy';
import { updateOngoingTopicsFromUserMessage } from './ongoingTopicsStore';
export type { ProactiveSettings, ProactivePauseState };

export const PROACTIVE_SETTINGS_KEY = 'phone_proactive_settings_v2';
export const PROACTIVE_RUNTIME_STATE_KEY = 'phone_proactive_runtime_state_v2';
export const PROACTIVE_EPISODES_KEY = 'phone_proactive_episodes_v1';
export const PROACTIVE_PAUSE_STATE_KEY = 'phone_proactive_pause_state_v1';
export const PROACTIVE_CHAR_PAUSES_KEY = 'phone_proactive_char_pauses_v1';
export const PROACTIVE_PAUSE_TOMBSTONE_KEY = 'phone_proactive_pause_cleared_at_v1';

const PROACTIVE_SCHEMA_VERSION = 4;
const MAX_EXECUTED_IDS = 300;

export interface CharacterProactiveRuntime {
  lastUserMsgAt: number;
  lastConversationAt: number;
  lastProactiveMsgAt: number;
  lastUnrepliedProactiveAt?: number;
  dailyProactiveCount: number; // Counts daily proactive EPISODES (not individual bubbles)
  lastCountResetDateStr: string; // YYYY-MM-DD
  handledEventIds: string[];
}

export interface ProactiveRuntimeState {
  lastGlobalCheckAt: number;
  lastAppOpenedAt: number;
  quotaExhaustedUntil?: number;
  backoffUntil?: number;
  consecutiveFailures?: number;
  executedMessageIds?: string[];
  executedStepIds?: string[];
  characterStates: Record<string, CharacterProactiveRuntime>;
}

export const DEFAULT_PROACTIVE_SETTINGS: ProactiveSettings = {
  enabled: true,
  allowAllCharacters: true,
  allowedCharacterIds: [],
  perAiConfigs: {},

  inactivity: {
    enabled: true,
    hours: 3,
  },
  weather: {
    enabled: true,
    rainSoon: true,
    snowSoon: true,
    tempDrop: true,
    heatWave: true,
    severeWeather: true,
  },
  menstrual: {
    enabled: true,
    daysBefore: 2,
    allowedCharacterIds: [], // Default empty array; women's health data must be explicitly granted
  },
  greetings: {
    enabled: true,
    morning: true,
    noon: true,
    night: true,
  },
  importantEvents: {
    enabled: true,
    notifyBeforeDays: 1,
    notifyOnDay: true,
    allowFollowup: true,
    customEvents: [], // Clean default; no fake demo events
  },
  followupTopics: {
    enabled: true,
    items: [], // Clean default
  },
  deviceEvents: {
    enabled: true,
    lowBattery: true,
    lateNightUsage: true,
    appUnopenedDays: true,
  },
  appUsage: {
    enabled: true,
  },
  lifeState: {
    enabled: true,
    autoExtractFromChat: true,
    allowProactiveFollowup: true,
    sensitivity: 'medium',
  },

  quietHours: {
    enabled: false,
    startStr: '23:30',
    endStr: '08:00',
    userCustomized: false,
  },
  dailyCap: 8,
  minCooldownMinutes: 45,
  allowHighPriorityBypassQuiet: true,

  systemNotificationsEnabled: true,
  androidBackgroundEnabled: true,
  followUpEnabled: true,
  pausedUntil: undefined,
  pauseReason: undefined,
  autonomousChat: {
    enabled: true,
  },
  schemaVersion: PROACTIVE_SCHEMA_VERSION,
};

// Optional hook registered by proactiveNativeBridge to cancel WorkManager tasks without circular imports
let onEpisodeCancelledHook: ((episodeId: string) => void) | null = null;
let onStateMutatedHook: ((opts?: { pauseExplicitlyCleared?: boolean }) => void) | null = null;

export function registerProactiveStoreNativeHooks(hooks: {
  onEpisodeCancelled?: (episodeId: string) => void;
  onStateMutated?: (opts?: { pauseExplicitlyCleared?: boolean }) => void;
}): void {
  if (hooks.onEpisodeCancelled) onEpisodeCancelledHook = hooks.onEpisodeCancelled;
  if (hooks.onStateMutated) onStateMutatedHook = hooks.onStateMutated;
}

function notifyProactiveStateMutated(opts?: { pauseExplicitlyCleared?: boolean }): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('proactive_settings_updated'));
  }
  if (onStateMutatedHook) {
    try {
      onStateMutatedHook(opts);
    } catch {
      // ignore native bridge sync errors
    }
  }
}

export function isEpisodeActiveStatus(status: ProactiveEpisodeStatus): boolean {
  return status === 'active' || status === 'waiting_for_user' || status === 'scheduled';
}

export function loadProactiveSettings(): ProactiveSettings {
  if (typeof localStorage === 'undefined') return DEFAULT_PROACTIVE_SETTINGS;
  try {
    const raw = localStorage.getItem(PROACTIVE_SETTINGS_KEY);
    if (!raw) return DEFAULT_PROACTIVE_SETTINGS;
    const parsed = JSON.parse(raw);
    const prevVersion = typeof parsed.schemaVersion === 'number' ? parsed.schemaVersion : 1;
    const merged: ProactiveSettings = {
      ...DEFAULT_PROACTIVE_SETTINGS,
      ...parsed,
      androidBackgroundEnabled:
        parsed.androidBackgroundEnabled !== undefined ? Boolean(parsed.androidBackgroundEnabled) : true,
      followUpEnabled:
        parsed.followUpEnabled !== undefined ? Boolean(parsed.followUpEnabled) : true,
      inactivity: { ...DEFAULT_PROACTIVE_SETTINGS.inactivity, ...parsed.inactivity },
      weather: { ...DEFAULT_PROACTIVE_SETTINGS.weather, ...parsed.weather },
      menstrual: { ...DEFAULT_PROACTIVE_SETTINGS.menstrual, ...parsed.menstrual },
      greetings: { ...DEFAULT_PROACTIVE_SETTINGS.greetings, ...parsed.greetings },
      importantEvents: { ...DEFAULT_PROACTIVE_SETTINGS.importantEvents, ...parsed.importantEvents },
      followupTopics: { ...DEFAULT_PROACTIVE_SETTINGS.followupTopics, ...parsed.followupTopics },
      deviceEvents: { ...DEFAULT_PROACTIVE_SETTINGS.deviceEvents, ...parsed.deviceEvents },
      quietHours: { ...DEFAULT_PROACTIVE_SETTINGS.quietHours, ...parsed.quietHours },
      autonomousChat: {
        enabled: parsed.autonomousChat?.enabled !== undefined ? Boolean(parsed.autonomousChat.enabled) : true,
      },
      schemaVersion: PROACTIVE_SCHEMA_VERSION,
    };
    // One-time upgrade of legacy overly-strict factory defaults ONLY (preserve user customizations!)
    if (prevVersion < PROACTIVE_SCHEMA_VERSION) {
      if (prevVersion < 3) {
        if (parsed.inactivity?.hours === 12) merged.inactivity.hours = 3;
        if (parsed.dailyCap === 3) merged.dailyCap = 8;
        if (parsed.minCooldownMinutes === 120) merged.minCooldownMinutes = 45;
      }
      // v4: Remove forced default 23:30–08:00 night quiet hours unless user customized them
      const rawQuiet = parsed.quietHours;
      const isUntouchedLegacyQuiet =
        !rawQuiet?.userCustomized &&
        rawQuiet?.enabled === true &&
        (rawQuiet?.startStr || '23:30') === '23:30' &&
        (rawQuiet?.endStr || '08:00') === '08:00';
      if (isUntouchedLegacyQuiet) {
        merged.quietHours = {
          ...merged.quietHours,
          enabled: false,
          userCustomized: false,
        };
      }
      try {
        localStorage.setItem(PROACTIVE_SETTINGS_KEY, JSON.stringify(merged));
      } catch {
        // ignore write failure
      }
    }
    return merged;
  } catch (e) {
    console.error('Failed to load proactive settings', e);
    return DEFAULT_PROACTIVE_SETTINGS;
  }
}

export function saveProactiveSettings(
  settings: ProactiveSettings,
  options?: { pauseExplicitlyCleared?: boolean }
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PROACTIVE_SETTINGS_KEY, JSON.stringify(settings));
    notifyProactiveStateMutated(options);
  } catch (e) {
    console.error('Failed to save proactive settings', e);
  }
}

export function loadProactivePauseState(): ProactivePauseState | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(PROACTIVE_PAUSE_STATE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.pausedUntil === 'number' && parsed.pausedUntil > 0) {
        return parsed as ProactivePauseState;
      }
    }
  } catch {
    // ignore
  }
  const settings = loadProactiveSettings();
  if (settings.pausedUntil && settings.pausedUntil > Date.now()) {
    return {
      pausedUntil: settings.pausedUntil,
      reason: settings.pauseReason || '临时免打扰生效中',
      createdAt: Date.now(),
    };
  }
  return null;
}

function inferPauseSource(
  category?: ProactivePauseState['category'],
  explicit?: ProactivePauseState['source']
): ProactivePauseState['source'] {
  if (explicit === 'USER_MANUAL' || explicit === 'USER_EXPLICIT' || explicit === 'AI_INFERRED') {
    return explicit;
  }
  if (category === 'manual') return 'USER_MANUAL';
  if (category === 'explicit_time') return 'USER_EXPLICIT';
  return 'AI_INFERRED';
}

function pausePriority(source?: ProactivePauseState['source']): number {
  if (source === 'USER_MANUAL') return 3;
  if (source === 'USER_EXPLICIT') return 2;
  return 1;
}

export function getPauseClearedAtTombstone(): number {
  if (typeof localStorage === 'undefined') return 0;
  try {
    const val = Number(localStorage.getItem(PROACTIVE_PAUSE_TOMBSTONE_KEY) || '0');
    return Number.isFinite(val) ? val : 0;
  } catch {
    return 0;
  }
}

export function setPauseClearedAtTombstone(ts: number): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PROACTIVE_PAUSE_TOMBSTONE_KEY, String(ts));
  } catch {
    // ignore
  }
}

export function loadAllCharacterAiPauses(): Record<string, ProactivePauseState> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(PROACTIVE_CHAR_PAUSES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch {
    // ignore
  }
  return {};
}

export function saveAllCharacterAiPauses(map: Record<string, ProactivePauseState>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PROACTIVE_CHAR_PAUSES_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function getCharacterAiInferredPause(
  characterId: string,
  nowMs: number = Date.now()
): ProactivePauseState | null {
  if (!characterId) return null;
  const map = loadAllCharacterAiPauses();
  const entry = map[characterId];
  if (!entry || !entry.pausedUntil || entry.pausedUntil <= nowMs) {
    return null;
  }
  return entry;
}

export function clearCharacterAiInferredPause(characterId: string): void {
  if (!characterId) return;
  const map = loadAllCharacterAiPauses();
  if (map[characterId]) {
    delete map[characterId];
    saveAllCharacterAiPauses(map);
    notifyProactiveStateMutated();
  }
}

export function getActiveProactivePauseState(
  nowMs: number = Date.now(),
  characterId?: string
): ProactivePauseState | null {
  const settings = loadProactiveSettings();
  const state = loadProactivePauseState();
  const globalUntil = Math.max(settings.pausedUntil || 0, state?.pausedUntil || 0);
  if (globalUntil > nowMs) {
    const src = inferPauseSource(state?.category, state?.source || settings.pauseSource);
    return {
      pausedUntil: globalUntil,
      expiresAt: globalUntil,
      reason: state?.reason || settings.pauseReason || '临时免打扰生效中',
      source: src,
      allowDynamicReeval: src === 'AI_INFERRED',
      sourceMessageId: state?.sourceMessageId,
      sourceAiId: state?.sourceAiId,
      createdAt: state?.createdAt || nowMs,
      effectiveAt: state?.effectiveAt || state?.createdAt || nowMs,
      updatedAt: state?.updatedAt || nowMs,
      version: state?.version || state?.updatedAt || nowMs,
      category: state?.category,
    };
  }
  if (characterId) {
    const charPause = getCharacterAiInferredPause(characterId, nowMs);
    if (charPause && charPause.pausedUntil > nowMs) {
      return charPause;
    }
  }
  return null;
}

export function saveProactivePauseState(state: ProactivePauseState | null): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (!state || !state.pausedUntil || state.pausedUntil <= 0) {
      localStorage.removeItem(PROACTIVE_PAUSE_STATE_KEY);
    } else {
      localStorage.setItem(PROACTIVE_PAUSE_STATE_KEY, JSON.stringify(state));
    }
  } catch (e) {
    console.error('Failed to save proactive pause state', e);
  }
}

/**
 * Apply AI-inferred temporary pause (finite 15m .. 24h, allowDynamicReeval=true).
 * Scoped to `sourceAiId` when provided so one character NEVER blocks other characters.
 * NEVER overrides or shortens USER_MANUAL or USER_EXPLICIT pauses.
 */
export function applyAiTemporaryPause(
  rawMinutes: number,
  reason: string = 'AI推测暂时不宜打扰',
  nowMs: number = Date.now(),
  meta?: { sourceMessageId?: string; sourceAiId?: string; category?: ProactivePauseState['category'] }
): { applied: boolean; pausedUntil?: number; clampedMinutes: number } {
  const clampedMinutes = clampAiPauseMinutes(rawMinutes);
  if (clampedMinutes <= 0) {
    return { applied: false, clampedMinutes: 0 };
  }
  const targetUntil = nowMs + clampedMinutes * 60000;

  // Global manual/explicit pause takes precedence
  const activeGlobal = getActiveProactivePauseState(nowMs);
  if (activeGlobal && pausePriority(activeGlobal.source) > pausePriority('AI_INFERRED')) {
    return { applied: false, pausedUntil: activeGlobal.pausedUntil, clampedMinutes };
  }

  // Per-character scoping when character ID is known
  if (meta?.sourceAiId) {
    const map = loadAllCharacterAiPauses();
    const existingChar = map[meta.sourceAiId];
    if (existingChar && existingChar.pausedUntil > nowMs && existingChar.pausedUntil >= targetUntil) {
      return { applied: false, pausedUntil: existingChar.pausedUntil, clampedMinutes };
    }
    map[meta.sourceAiId] = {
      characterId: meta.sourceAiId,
      pausedUntil: targetUntil,
      expiresAt: targetUntil,
      reason,
      source: 'AI_INFERRED',
      allowDynamicReeval: true,
      sourceMessageId: meta.sourceMessageId,
      sourceAiId: meta.sourceAiId,
      createdAt: existingChar && existingChar.pausedUntil > nowMs ? existingChar.createdAt : nowMs,
      effectiveAt: nowMs,
      updatedAt: nowMs,
      version: nowMs,
      category: meta.category || 'ai_inferred',
    };
    saveAllCharacterAiPauses(map);
    notifyProactiveStateMutated();
    return { applied: true, pausedUntil: targetUntil, clampedMinutes };
  }

  // Fallback global AI-inferred pause
  const settings = loadProactiveSettings();
  const prevState = loadProactivePauseState();
  const existing = Math.max(
    settings.pausedUntil && settings.pausedUntil > nowMs ? settings.pausedUntil : 0,
    prevState?.pausedUntil && prevState.pausedUntil > nowMs ? prevState.pausedUntil : 0
  );
  if (targetUntil <= existing) {
    return { applied: false, pausedUntil: existing, clampedMinutes };
  }

  saveProactivePauseState({
    pausedUntil: targetUntil,
    expiresAt: targetUntil,
    reason,
    source: 'AI_INFERRED',
    allowDynamicReeval: true,
    sourceMessageId: meta?.sourceMessageId,
    sourceAiId: meta?.sourceAiId,
    createdAt: prevState && existing > nowMs ? prevState.createdAt : nowMs,
    effectiveAt: nowMs,
    updatedAt: nowMs,
    version: nowMs,
    category: meta?.category || 'ai_inferred',
  });

  saveProactiveSettings({
    ...settings,
    pausedUntil: targetUntil,
    pauseReason: reason,
    pauseSource: 'AI_INFERRED',
    pauseVersion: nowMs,
  });
  return { applied: true, pausedUntil: targetUntil, clampedMinutes };
}

/**
 * Apply USER_MANUAL or USER_EXPLICIT temporary DND.
 * Allowed to exceed 24h when explicitly requested by user (e.g. "30小时后再联系").
 */
export function applyUserTemporaryPause(
  targetUntilMs: number,
  reason: string = '用户开启临时免打扰',
  nowMs: number = Date.now(),
  meta?: {
    sourceMessageId?: string;
    sourceAiId?: string;
    category?: ProactivePauseState['category'];
    source?: 'USER_MANUAL' | 'USER_EXPLICIT';
  }
): { applied: boolean; pausedUntil?: number } {
  if (!Number.isFinite(targetUntilMs) || targetUntilMs <= nowMs) {
    return { applied: false };
  }
  const settings = loadProactiveSettings();
  const prevState = loadProactivePauseState();
  const nextSource: 'USER_MANUAL' | 'USER_EXPLICIT' =
    meta?.source || (meta?.category === 'manual' ? 'USER_MANUAL' : 'USER_EXPLICIT');
  const prevActive = prevState && prevState.pausedUntil > nowMs ? prevState : null;
  const prevSource = inferPauseSource(prevActive?.category, prevActive?.source || settings.pauseSource);
  const existing = Math.max(
    settings.pausedUntil && settings.pausedUntil > nowMs ? settings.pausedUntil : 0,
    prevActive?.pausedUntil || 0
  );

  // USER_MANUAL beats USER_EXPLICIT beats AI_INFERRED
  if (existing > nowMs && pausePriority(prevSource) > pausePriority(nextSource)) {
    return { applied: false, pausedUntil: existing };
  }

  const nextUntil =
    pausePriority(nextSource) > pausePriority(prevSource) || existing <= nowMs
      ? targetUntilMs
      : Math.max(existing, targetUntilMs);
  const finalReason =
    nextUntil === targetUntilMs ? reason : settings.pauseReason || prevActive?.reason || reason;

  saveProactivePauseState({
    pausedUntil: nextUntil,
    expiresAt: nextUntil,
    reason: finalReason,
    source: nextSource,
    allowDynamicReeval: false,
    sourceMessageId: meta?.sourceMessageId || prevActive?.sourceMessageId,
    sourceAiId: meta?.sourceAiId || prevActive?.sourceAiId,
    createdAt: prevActive ? prevActive.createdAt : nowMs,
    effectiveAt: nowMs,
    updatedAt: nowMs,
    version: nowMs,
    category: meta?.category || (nextSource === 'USER_MANUAL' ? 'manual' : 'explicit_time'),
  });

  saveProactiveSettings({
    ...settings,
    pausedUntil: nextUntil,
    pauseReason: finalReason,
    pauseSource: nextSource,
    pauseVersion: nowMs,
  });
  return { applied: nextUntil === targetUntilMs, pausedUntil: nextUntil };
}

/**
 * Manually clear temporary DND early (writes clearedAt tombstone so stale syncs never resurrect it).
 */
export function clearTemporaryPause(nowMs: number = Date.now()): void {
  setPauseClearedAtTombstone(nowMs);
  saveProactivePauseState(null);
  saveAllCharacterAiPauses({});
  const settings = loadProactiveSettings();
  saveProactiveSettings(
    {
      ...settings,
      pausedUntil: undefined,
      pauseReason: undefined,
      pauseSource: undefined,
      pauseVersion: nowMs,
    },
    { pauseExplicitlyCleared: true }
  );
}

export function loadProactiveRuntimeState(): ProactiveRuntimeState {
  const defaultState: ProactiveRuntimeState = {
    lastGlobalCheckAt: 0,
    lastAppOpenedAt: Date.now(),
    quotaExhaustedUntil: 0,
    backoffUntil: 0,
    consecutiveFailures: 0,
    executedMessageIds: [],
    executedStepIds: [],
    characterStates: {},
  };
  if (typeof localStorage === 'undefined') return defaultState;
  try {
    const raw = localStorage.getItem(PROACTIVE_RUNTIME_STATE_KEY);
    if (!raw) return defaultState;
    const parsed = JSON.parse(raw);
    return {
      ...defaultState,
      ...parsed,
      executedMessageIds: Array.isArray(parsed.executedMessageIds) ? parsed.executedMessageIds : [],
      executedStepIds: Array.isArray(parsed.executedStepIds) ? parsed.executedStepIds : [],
      characterStates: parsed.characterStates && typeof parsed.characterStates === 'object' ? parsed.characterStates : {},
    };
  } catch {
    return defaultState;
  }
}

export function saveProactiveRuntimeState(state: ProactiveRuntimeState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(PROACTIVE_RUNTIME_STATE_KEY, JSON.stringify(state));
  } catch (e) {
    console.error('Failed to save proactive runtime state', e);
  }
}

export function isMessageIdExecuted(messageId: string): boolean {
  if (!messageId) return false;
  const runtime = loadProactiveRuntimeState();
  return (runtime.executedMessageIds || []).includes(messageId);
}

export function markMessageIdExecuted(messageId: string): void {
  if (!messageId) return;
  const runtime = loadProactiveRuntimeState();
  const list = runtime.executedMessageIds || [];
  if (!list.includes(messageId)) {
    runtime.executedMessageIds = [...list, messageId].slice(-MAX_EXECUTED_IDS);
    saveProactiveRuntimeState(runtime);
  }
}

export function isStepIdExecuted(episodeId: string, stepId: string): boolean {
  if (!episodeId || !stepId) return false;
  const key = `${episodeId}:${stepId}`;
  const runtime = loadProactiveRuntimeState();
  return (runtime.executedStepIds || []).includes(key);
}

export function markStepIdExecuted(episodeId: string, stepId: string): void {
  if (!episodeId || !stepId) return;
  const key = `${episodeId}:${stepId}`;
  const runtime = loadProactiveRuntimeState();
  const list = runtime.executedStepIds || [];
  if (!list.includes(key)) {
    runtime.executedStepIds = [...list, key].slice(-MAX_EXECUTED_IDS);
    saveProactiveRuntimeState(runtime);
  }
}

/**
 * Get or initialize runtime state for a character without fake default timestamps.
 * If never interacted before, lastUserMsgAt and lastConversationAt remain 0.
 */
export function getCharacterProactiveRuntime(
  characterId: string,
  state?: ProactiveRuntimeState
): CharacterProactiveRuntime {
  const runtime = state || loadProactiveRuntimeState();
  const now = new Date();
  const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

  const charRuntime = runtime.characterStates[characterId] || {
    lastUserMsgAt: 0,
    lastConversationAt: 0,
    lastProactiveMsgAt: 0,
    dailyProactiveCount: 0,
    lastCountResetDateStr: todayStr,
    handledEventIds: [],
  };

  // Reset daily count if date changed
  if (charRuntime.lastCountResetDateStr !== todayStr) {
    charRuntime.dailyProactiveCount = 0;
    charRuntime.lastCountResetDateStr = todayStr;
  }

  return charRuntime;
}

/**
 * Synchronize proactive runtime timestamps whenever a message is confirmed saved in ChatDB.
 * Updates lastUserMsgAt (if sender === 'user') and lastConversationAt (user or AI).
 */
export function syncProactiveRuntimeOnMessageSaved(
  characterId: string,
  sender: 'user' | 'ai',
  timestamp: number,
  options?: { isImported?: boolean; isSystemEvent?: boolean }
): void {
  if (!characterId || !timestamp) return;
  try {
    const runtimeState = loadProactiveRuntimeState();
    const charRuntime = getCharacterProactiveRuntime(characterId, runtimeState);

    if (sender === 'user' && !options?.isImported && !options?.isSystemEvent) {
      if (timestamp > (charRuntime.lastUserMsgAt || 0)) {
        charRuntime.lastUserMsgAt = timestamp;
      }
      // Strictly track real user-sent messages for Module 08 auto-dormancy & auto-wake
      recordRealUserMessageForDormancy(characterId, timestamp);
    }

    if (!options?.isSystemEvent && timestamp > (charRuntime.lastConversationAt || 0)) {
      charRuntime.lastConversationAt = timestamp;
    }

    runtimeState.characterStates[characterId] = charRuntime;
    saveProactiveRuntimeState(runtimeState);
  } catch (e) {
    console.error('[ProactiveStore] Failed to sync runtime on message saved:', e);
  }
}

/**
 * Idempotent startup/upgrade migration (Module 06.7 & Module 02.7):
 * - Removes expired global & per-character pauses
 * - Closes expired WAIT episodes (`waitExpiresAt <= now` or `nextCheckAt <= now`)
 * - Closes stale active/waiting episodes (> 24h)
 * - Cancels orphaned pending follow-up steps on terminal episodes
 * - Clears expired backoff timestamps
 * Never deletes chat messages or user settings!
 */
export function runProactiveUpgradeMigration(nowMs: number = Date.now()): {
  expiredPausesCleared: number;
  staleEpisodesClosed: number;
  orphanedStepsCancelled: number;
} {
  let expiredPausesCleared = 0;
  let staleEpisodesClosed = 0;
  let orphanedStepsCancelled = 0;

  try {
    // 1. Clean expired global pause
    const settings = loadProactiveSettings();
    const globalState = loadProactivePauseState();
    const globalUntil = Math.max(settings.pausedUntil || 0, globalState?.pausedUntil || 0);
    if (globalUntil > 0 && globalUntil <= nowMs) {
      saveProactivePauseState(null);
      saveProactiveSettings({
        ...settings,
        pausedUntil: undefined,
        pauseReason: undefined,
        pauseSource: undefined,
      });
      expiredPausesCleared++;
    }

    // 2. Clean expired per-character AI pauses
    const charPauses = loadAllCharacterAiPauses();
    let charPauseDirty = false;
    for (const [cid, cp] of Object.entries(charPauses)) {
      if (!cp || !cp.pausedUntil || cp.pausedUntil <= nowMs) {
        delete charPauses[cid];
        expiredPausesCleared++;
        charPauseDirty = true;
      }
    }
    if (charPauseDirty) {
      saveAllCharacterAiPauses(charPauses);
    }

    // 3. Clean expired WAITs, stale active episodes, and orphaned pending follow-ups
    const episodes = loadProactiveEpisodes();
    let epDirty = false;
    const nextEpisodes = episodes.map((ep) => {
      const isTerminal = !isEpisodeActiveStatus(ep.status);
      const plan = ep.followUpPlan || [];

      if (isTerminal) {
        let stepChanged = false;
        const nextPlan = plan.map((s) => {
          if (s.status === 'pending') {
            orphanedStepsCancelled++;
            stepChanged = true;
            return { ...s, status: 'cancelled' as const, cancelReason: 'migrated_orphan_terminal_episode' };
          }
          return s;
        });
        if (stepChanged) {
          epDirty = true;
          return { ...ep, followUpPlan: nextPlan, updatedAt: nowMs };
        }
        return ep;
      }

      const waitExpiry = ep.waitExpiresAt || ep.nextCheckAt || 0;
      const isExpiredWait = ep.status === 'scheduled' && waitExpiry > 0 && waitExpiry <= nowMs;
      const isStaleActive =
        (ep.status === 'active' || ep.status === 'waiting_for_user') &&
        nowMs - (ep.startedAt || ep.updatedAt || nowMs) > 24 * 3600 * 1000;

      if (isExpiredWait || isStaleActive) {
        epDirty = true;
        staleEpisodesClosed++;
        const nextPlan = plan.map((s) => {
          if (s.status === 'pending') {
            orphanedStepsCancelled++;
            return {
              ...s,
              status: 'cancelled' as const,
              cancelReason: isExpiredWait ? 'wait_expired' : 'stale_episode_cleaned',
            };
          }
          return s;
        });
        if (onEpisodeCancelledHook) {
          try {
            onEpisodeCancelledHook(ep.episodeId);
          } catch {
            // ignore
          }
        }
        return {
          ...ep,
          status: 'closed' as const,
          closedAt: nowMs,
          updatedAt: nowMs,
          endReason: isExpiredWait ? 'wait_expired' : 'stale_episode_cleaned',
          followUpPlan: nextPlan,
        };
      }

      return ep;
    });

    if (epDirty) {
      saveProactiveEpisodes(nextEpisodes);
    }

    // 4. Clean expired backoff
    const rt = loadProactiveRuntimeState();
    if (rt.backoffUntil && rt.backoffUntil <= nowMs) {
      rt.backoffUntil = 0;
      saveProactiveRuntimeState(rt);
    }
  } catch {
    // ignore migration error
  }

  return { expiredPausesCleared, staleEpisodesClosed, orphanedStepsCancelled };
}

// ============================================================================
// Continuous Proactive Episode Store (At most 1 active episode per character)
// ============================================================================

const VALID_EPISODE_STATUSES = new Set<ProactiveEpisodeStatus>([
  'active',
  'waiting_for_user',
  'scheduled',
  'answered',
  'completed',
  'cancelled',
  'closed',
]);

export function normalizeProactiveEpisode(raw: any): ProactiveEpisode | null {
  if (!raw || typeof raw !== 'object' || !raw.episodeId || !raw.characterId) {
    return null;
  }
  const now = Date.now();
  const status: ProactiveEpisodeStatus = VALID_EPISODE_STATUSES.has(raw.status)
    ? raw.status
    : 'closed';

  const followUpPlan: ProactiveFollowUpStep[] = Array.isArray(raw.followUpPlan)
    ? raw.followUpPlan
        .filter((s: any) => s && typeof s === 'object' && typeof s.stepId === 'string')
        .map((s: any) => ({
          stepId: String(s.stepId),
          delayMinutes: typeof s.delayMinutes === 'number' ? s.delayMinutes : undefined,
          delayAfterPreviousMinutes:
            typeof s.delayAfterPreviousMinutes === 'number' ? s.delayAfterPreviousMinutes : undefined,
          scheduledAt: typeof s.scheduledAt === 'number' ? s.scheduledAt : undefined,
          messages: Array.isArray(s.messages)
            ? s.messages.filter((m: any) => typeof m === 'string' && m.trim().length > 0)
            : [],
          status:
            s.status === 'pending' || s.status === 'sent' || s.status === 'cancelled' || s.status === 'failed'
              ? s.status
              : 'pending',
          executedAt: typeof s.executedAt === 'number' ? s.executedAt : undefined,
          messageIds: Array.isArray(s.messageIds)
            ? s.messageIds.filter((id: any) => typeof id === 'string')
            : undefined,
          workTag: typeof s.workTag === 'string' ? s.workTag : undefined,
          cancelReason: typeof s.cancelReason === 'string' ? s.cancelReason : undefined,
          failureReason: typeof s.failureReason === 'string' ? s.failureReason : undefined,
        }))
    : [];

  return {
    episodeId: String(raw.episodeId),
    characterId: String(raw.characterId),
    status,
    startedAt: typeof raw.startedAt === 'number' ? raw.startedAt : now,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now,
    closedAt: typeof raw.closedAt === 'number' ? raw.closedAt : undefined,
    triggerSource: typeof raw.triggerSource === 'string' ? raw.triggerSource : 'unknown',
    eventId: typeof raw.eventId === 'string' ? raw.eventId : undefined,
    currentIntent: typeof raw.currentIntent === 'string' ? raw.currentIntent : '',
    currentTopic: typeof raw.currentTopic === 'string' ? raw.currentTopic : '',
    inferredUserState: typeof raw.inferredUserState === 'string' ? raw.inferredUserState : undefined,
    baseMessageIds: Array.isArray(raw.baseMessageIds)
      ? raw.baseMessageIds.filter((id: any) => typeof id === 'string')
      : [],
    proactiveMessageIds: Array.isArray(raw.proactiveMessageIds)
      ? raw.proactiveMessageIds.filter((id: any) => typeof id === 'string')
      : [],
    rejectedAttempts: Array.isArray(raw.rejectedAttempts)
      ? raw.rejectedAttempts.filter((item: any) => item && typeof item === 'object')
      : [],
    attemptCount: typeof raw.attemptCount === 'number' ? raw.attemptCount : 0,
    sentCount: typeof raw.sentCount === 'number' ? raw.sentCount : 0,
    nextCheckAt: typeof raw.nextCheckAt === 'number' ? raw.nextCheckAt : undefined,
    followUpAt: typeof raw.followUpAt === 'number' ? raw.followUpAt : null,
    followUpPlan,
    executedStepIds: Array.isArray(raw.executedStepIds)
      ? raw.executedStepIds.filter((id: any) => typeof id === 'string')
      : [],
    executedMessageIds: Array.isArray(raw.executedMessageIds)
      ? raw.executedMessageIds.filter((id: any) => typeof id === 'string')
      : [],
    pauseProactiveMinutes:
      typeof raw.pauseProactiveMinutes === 'number' ? raw.pauseProactiveMinutes : undefined,
    lastAction: raw.lastAction,
    lastDecisionSummary: typeof raw.lastDecisionSummary === 'string' ? raw.lastDecisionSummary : undefined,
    suggestedNextAction: typeof raw.suggestedNextAction === 'string' ? raw.suggestedNextAction : undefined,
    answeredAt: typeof raw.answeredAt === 'number' ? raw.answeredAt : undefined,
    answeredByMessageId: typeof raw.answeredByMessageId === 'string' ? raw.answeredByMessageId : undefined,
    cancelReason: typeof raw.cancelReason === 'string' ? raw.cancelReason : undefined,
    waitReason: typeof raw.waitReason === 'string' ? raw.waitReason : undefined,
    waitCreatedAt: typeof raw.waitCreatedAt === 'number' ? raw.waitCreatedAt : undefined,
    waitExpiresAt: typeof raw.waitExpiresAt === 'number' ? raw.waitExpiresAt : undefined,
    waitEventId: typeof raw.waitEventId === 'string' ? raw.waitEventId : undefined,
    endReason: typeof raw.endReason === 'string' ? raw.endReason : undefined,
  };
}

export function loadProactiveEpisodes(): ProactiveEpisode[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(PROACTIVE_EPISODES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeProactiveEpisode)
      .filter((ep): ep is ProactiveEpisode => ep !== null);
  } catch (e) {
    console.warn('[ProactiveStore] Failed to load episodes:', e);
    return [];
  }
}

export function saveProactiveEpisodes(episodes: ProactiveEpisode[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const active = episodes.filter((e) => isEpisodeActiveStatus(e.status));
    const history = episodes
      .filter((e) => !isEpisodeActiveStatus(e.status))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 24);
    const trimmed = [...active, ...history];
    localStorage.setItem(PROACTIVE_EPISODES_KEY, JSON.stringify(trimmed));
  } catch (e) {
    console.warn('[ProactiveStore] Failed to save episodes:', e);
  }
}

export function getActiveProactiveEpisode(characterId: string): ProactiveEpisode | null {
  if (!characterId) return null;
  const episodes = loadProactiveEpisodes();
  const matches = episodes
    .filter((e) => e.characterId === characterId && isEpisodeActiveStatus(e.status))
    .sort((a, b) => b.updatedAt - a.updatedAt);
  return matches[0] || null;
}

export function getProactiveEpisodeById(episodeId: string): ProactiveEpisode | null {
  if (!episodeId) return null;
  const episodes = loadProactiveEpisodes();
  return episodes.find((e) => e.episodeId === episodeId) || null;
}

export function startOrGetActiveEpisode(params: {
  characterId: string;
  triggerSource: string;
  eventId?: string;
  initialIntent?: string;
  initialTopic?: string;
  inferredUserState?: string;
  baseMessageIds?: string[];
}): ProactiveEpisode {
  const episodes = loadProactiveEpisodes();

  // EventId deduplication: never create multiple episodes for the same eventId
  if (params.eventId) {
    const byEvent = episodes.find(
      (e) => e.characterId === params.characterId && e.eventId === params.eventId
    );
    if (byEvent) {
      return byEvent;
    }
  }

  const activeList = episodes
    .filter((e) => e.characterId === params.characterId && isEpisodeActiveStatus(e.status))
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const now = Date.now();

  if (activeList.length > 0) {
    const existing = activeList[0];
    const baseMessageIds =
      existing.baseMessageIds.length > 0
        ? existing.baseMessageIds
        : (params.baseMessageIds || []).slice(-30);

    const updated: ProactiveEpisode = {
      ...existing,
      eventId: existing.eventId || params.eventId,
      baseMessageIds,
      updatedAt: now,
    };

    const cleaned = episodes.map((e) => {
      if (e.episodeId === existing.episodeId) return updated;
      if (e.characterId === params.characterId && isEpisodeActiveStatus(e.status)) {
        return { ...e, status: 'closed' as ProactiveEpisodeStatus, closedAt: now, updatedAt: now };
      }
      return e;
    });
    saveProactiveEpisodes(cleaned);
    return updated;
  }

  const episodeId = `ep_${params.characterId}_${now}_${Math.random().toString(36).slice(2, 6)}`;
  const newEpisode: ProactiveEpisode = {
    episodeId,
    characterId: params.characterId,
    status: 'waiting_for_user',
    startedAt: now,
    updatedAt: now,
    triggerSource: params.triggerSource || 'proactiveEngine',
    eventId: params.eventId,
    currentIntent: params.initialIntent || params.triggerSource || '主动关怀',
    currentTopic: params.initialTopic || params.triggerSource || '日常近况',
    inferredUserState: params.inferredUserState,
    baseMessageIds: (params.baseMessageIds || []).slice(-30),
    proactiveMessageIds: [],
    rejectedAttempts: [],
    followUpPlan: [],
    executedStepIds: [],
    executedMessageIds: [],
    attemptCount: 0,
    sentCount: 0,
  };

  saveProactiveEpisodes([...episodes, newEpisode]);
  return newEpisode;
}

export function appendProactiveMessagesToEpisode(
  episodeId: string,
  messageIds: string[],
  meta: {
    intent?: string;
    topic?: string;
    inferredUserState?: string;
    action?: ProactiveAction;
    decisionSummary?: string;
    suggestedNextAction?: string;
    nextCheckAt?: number;
    status?: ProactiveEpisodeStatus;
    followUpPlan?: ProactiveFollowUpStep[];
    followUpAt?: number | null;
    pauseProactiveMinutes?: number;
    stepId?: string;
  }
): ProactiveEpisode | null {
  if (!episodeId) return null;
  const episodes = loadProactiveEpisodes();
  const idx = episodes.findIndex((e) => e.episodeId === episodeId);
  if (idx === -1) return null;

  const ep = episodes[idx];
  const mergedIds = [...ep.proactiveMessageIds];
  const executedMsgIds = [...(ep.executedMessageIds || [])];
  for (const id of messageIds) {
    if (id && !mergedIds.includes(id)) mergedIds.push(id);
    if (id && !executedMsgIds.includes(id)) executedMsgIds.push(id);
  }

  const executedStepIds = [...(ep.executedStepIds || [])];
  if (meta.stepId && !executedStepIds.includes(meta.stepId)) {
    executedStepIds.push(meta.stepId);
  }

  const now = Date.now();
  const updated: ProactiveEpisode = {
    ...ep,
    status: meta.status || ep.status,
    updatedAt: now,
    currentIntent: meta.intent || ep.currentIntent,
    currentTopic: meta.topic || ep.currentTopic,
    inferredUserState: meta.inferredUserState ?? ep.inferredUserState,
    proactiveMessageIds: mergedIds,
    executedMessageIds: executedMsgIds,
    executedStepIds,
    followUpPlan: meta.followUpPlan !== undefined ? meta.followUpPlan : ep.followUpPlan,
    followUpAt: meta.followUpAt !== undefined ? meta.followUpAt : ep.followUpAt,
    pauseProactiveMinutes:
      meta.pauseProactiveMinutes !== undefined
        ? meta.pauseProactiveMinutes
        : ep.pauseProactiveMinutes,
    attemptCount: ep.attemptCount + 1,
    sentCount: ep.sentCount + 1,
    lastAction: meta.action || ep.lastAction,
    lastDecisionSummary: meta.decisionSummary || ep.lastDecisionSummary,
    suggestedNextAction: meta.suggestedNextAction ?? ep.suggestedNextAction,
    nextCheckAt: meta.nextCheckAt,
  };

  episodes[idx] = updated;
  saveProactiveEpisodes(episodes);
  notifyProactiveStateMutated();
  return updated;
}

export function updateEpisodeFollowUpStep(
  episodeId: string,
  stepId: string,
  updates: Partial<ProactiveFollowUpStep>,
  episodeUpdates?: Partial<ProactiveEpisode>
): ProactiveEpisode | null {
  if (!episodeId || !stepId) return null;
  const episodes = loadProactiveEpisodes();
  const idx = episodes.findIndex((e) => e.episodeId === episodeId);
  if (idx === -1) return null;

  const ep = episodes[idx];
  const now = Date.now();
  const nextPlan = (ep.followUpPlan || []).map((step) =>
    step.stepId === stepId ? { ...step, ...updates } : step
  );

  const executedStepIds = [...(ep.executedStepIds || [])];
  if (updates.status === 'sent' && !executedStepIds.includes(stepId)) {
    executedStepIds.push(stepId);
  }

  const updated: ProactiveEpisode = {
    ...ep,
    ...(episodeUpdates || {}),
    followUpPlan: nextPlan,
    executedStepIds,
    updatedAt: now,
  };

  episodes[idx] = updated;
  saveProactiveEpisodes(episodes);
  notifyProactiveStateMutated();
  return updated;
}

export function appendRejectedAttemptToEpisode(
  episodeId: string,
  attempt: Omit<ProactiveRejectedAttempt, 'id' | 'timestamp'> & { timestamp?: number },
  episodeUpdates?: {
    action?: ProactiveAction;
    inferredUserState?: string;
    decisionSummary?: string;
    suggestedNextAction?: string;
    nextCheckAt?: number;
    waitReason?: string;
    waitCreatedAt?: number;
    waitExpiresAt?: number;
    waitEventId?: string;
    endReason?: string;
    closeEpisode?: boolean;
    cancelEpisode?: boolean;
    followUpAt?: number | null;
  }
): ProactiveEpisode | null {
  if (!episodeId) return null;
  const episodes = loadProactiveEpisodes();
  const idx = episodes.findIndex((e) => e.episodeId === episodeId);
  if (idx === -1) return null;

  const ep = episodes[idx];
  const now = attempt.timestamp || Date.now();
  const record: ProactiveRejectedAttempt = {
    id: `rej_${now}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: now,
    triggerType: attempt.triggerType,
    candidateText: attempt.candidateText || '',
    candidateIntent: attempt.candidateIntent,
    proposedAction: attempt.proposedAction,
    rejectReason: attempt.rejectReason,
    suggestedNextAction: attempt.suggestedNextAction,
    source: attempt.source,
  };

  const nextRejected = [...ep.rejectedAttempts, record].slice(-25);
  const shouldCancel = Boolean(episodeUpdates?.cancelEpisode);
  const shouldClose = Boolean(episodeUpdates?.closeEpisode || episodeUpdates?.action === 'END_EPISODE');

  let nextStatus = ep.status;
  if (shouldCancel) nextStatus = 'cancelled';
  else if (shouldClose) nextStatus = 'completed';
  else if (episodeUpdates?.followUpAt) nextStatus = 'scheduled';

  const updated: ProactiveEpisode = {
    ...ep,
    updatedAt: now,
    status: nextStatus,
    closedAt: shouldClose || shouldCancel ? now : ep.closedAt,
    endReason: episodeUpdates?.endReason ?? ep.endReason,
    followUpPlan:
      shouldClose || shouldCancel
        ? (ep.followUpPlan || []).map((s) =>
            s.status === 'pending'
              ? { ...s, status: 'cancelled', cancelReason: episodeUpdates?.endReason || 'episode_closed' }
              : s
          )
        : ep.followUpPlan,
    followUpAt: episodeUpdates?.followUpAt !== undefined ? episodeUpdates.followUpAt : ep.followUpAt,
    rejectedAttempts: nextRejected,
    attemptCount: ep.attemptCount + 1,
    inferredUserState: episodeUpdates?.inferredUserState ?? ep.inferredUserState,
    lastAction: episodeUpdates?.action || attempt.proposedAction || ep.lastAction,
    lastDecisionSummary: episodeUpdates?.decisionSummary || attempt.rejectReason,
    suggestedNextAction: episodeUpdates?.suggestedNextAction ?? attempt.suggestedNextAction ?? ep.suggestedNextAction,
    nextCheckAt: episodeUpdates?.nextCheckAt ?? ep.nextCheckAt,
    waitReason: episodeUpdates?.waitReason ?? ep.waitReason,
    waitCreatedAt: episodeUpdates?.waitCreatedAt ?? ep.waitCreatedAt,
    waitExpiresAt: episodeUpdates?.waitExpiresAt ?? ep.waitExpiresAt,
    waitEventId: episodeUpdates?.waitEventId ?? ep.waitEventId,
  };

  episodes[idx] = updated;
  saveProactiveEpisodes(episodes);
  if ((shouldClose || shouldCancel) && onEpisodeCancelledHook) {
    try {
      onEpisodeCancelledHook(ep.episodeId);
    } catch {
      // ignore
    }
  }
  notifyProactiveStateMutated();
  return updated;
}

export function closeActiveProactiveEpisode(characterId: string, reason?: string): ProactiveEpisode | null {
  if (!characterId) return null;
  const episodes = loadProactiveEpisodes();
  const now = Date.now();
  let closedTarget: ProactiveEpisode | null = null;

  const next = episodes.map((ep) => {
    if (ep.characterId === characterId && isEpisodeActiveStatus(ep.status)) {
      const updated: ProactiveEpisode = {
        ...ep,
        status: 'completed',
        closedAt: now,
        updatedAt: now,
        followUpPlan: (ep.followUpPlan || []).map((s) =>
          s.status === 'pending' ? { ...s, status: 'cancelled' } : s
        ),
        lastAction: 'END_EPISODE',
        lastDecisionSummary: reason || ep.lastDecisionSummary || '主动会话自然结束',
      };
      closedTarget = updated;
      if (onEpisodeCancelledHook) {
        try {
          onEpisodeCancelledHook(ep.episodeId);
        } catch {
          // ignore
        }
      }
      return updated;
    }
    return ep;
  });

  if (closedTarget) {
    saveProactiveEpisodes(next);
    notifyProactiveStateMutated();
  }
  return closedTarget;
}

/**
 * Settle active proactive episode when user sends a genuine reply to the character.
 * 1. Marks active episode status = 'answered', cancels ALL pending followUpPlan steps,
 *    and cancels any native Android WorkManager follow-up tasks for that episode.
 * 2. Parses userText for work/sleep/busy/explicit DND intents and activates temporary pausedUntil.
 * 3. Never blocks the user's own normal chat reply flow.
 */
export function settleActiveEpisodeByUserMessage(
  characterId: string,
  userMessageId: string,
  timestamp: number = Date.now(),
  userText?: string
): ProactiveEpisode | null {
  if (!characterId || !userMessageId) return null;
  const episodes = loadProactiveEpisodes();
  let settled: ProactiveEpisode | null = null;
  const cancelledEpisodeIds: string[] = [];

  const next = episodes.map((ep) => {
    if (ep.characterId === characterId && isEpisodeActiveStatus(ep.status)) {
      cancelledEpisodeIds.push(ep.episodeId);
      const updatedPlan = (ep.followUpPlan || []).map((step) =>
        step.status === 'pending' ? { ...step, status: 'cancelled' as const } : step
      );
      const updated: ProactiveEpisode = {
        ...ep,
        status: 'answered',
        answeredAt: timestamp,
        answeredByMessageId: userMessageId,
        closedAt: timestamp,
        updatedAt: timestamp,
        followUpPlan: updatedPlan,
        lastDecisionSummary: '用户已发送真实回复，已取消后续追问并完成本轮结算',
      };
      settled = updated;
      return updated;
    }
    return ep;
  });

  if (settled) {
    saveProactiveEpisodes(next);
  }

  for (const epId of cancelledEpisodeIds) {
    if (onEpisodeCancelledHook) {
      try {
        onEpisodeCancelledHook(epId);
      } catch {
        // ignore
      }
    }
  }

  // Update ongoing topics (completion/cancellation/reactivation & reset unrepliedCount)
  if (typeof userText === 'string' && userText.trim().length > 0) {
    try {
      updateOngoingTopicsFromUserMessage(characterId, userMessageId, userText, timestamp);
    } catch {
      // non-blocking
    }
  }

  // Parse ONLY unambiguous explicit user DND commands or explicit free intents (never bare keywords!).
  // Contextual busy/sleep inference is handled by the normal chat AI's structured response (AI_INFERRED per-char).
  if (typeof userText === 'string' && userText.trim().length > 0) {
    if (isExplicitGlobalFreeIntent(userText)) {
      clearCharacterAiInferredPause(characterId);
      const activeGlobal = getActiveProactivePauseState(timestamp);
      if (!activeGlobal || activeGlobal.source !== 'USER_MANUAL') {
        clearTemporaryPause(timestamp);
      }
    } else if (isExplicitUserFreeIntent(userText)) {
      // Casual "我忙完了" / "不忙了" / "睡醒了" in one chat MUST ONLY clear THAT character's AI_INFERRED pause!
      // Never wipe global or other characters' pauses!
      clearCharacterAiInferredPause(characterId);
      if (settled) {
        notifyProactiveStateMutated();
      }
    } else {
      const busyIntent = parseUserBusyPauseIntent(userText, timestamp);
      if (busyIntent.matched && busyIntent.pauseUntilMs) {
        applyUserTemporaryPause(
          busyIntent.pauseUntilMs,
          busyIntent.reason || '用户明确约定免打扰',
          timestamp,
          {
            sourceMessageId: userMessageId,
            sourceAiId: characterId,
            category: busyIntent.category || 'explicit_time',
            source: 'USER_EXPLICIT',
          }
        );
      } else if (settled) {
        notifyProactiveStateMutated();
      }
    }
  } else if (settled) {
    notifyProactiveStateMutated();
  }

  return settled;
}

/**
 * Retrieve active or recently answered episode so immediate normal AI replies
 * retain full visibility into the proactive message chain the user is responding to.
 */
export function getRecentEpisodeForNormalReply(
  characterId: string,
  maxAgeMs: number = 12 * 3600 * 1000
): ProactiveEpisode | null {
  if (!characterId) return null;
  const episodes = loadProactiveEpisodes();
  const cutoff = Date.now() - maxAgeMs;
  const relevant = episodes
    .filter(
      (ep) =>
        ep.characterId === characterId &&
        ep.proactiveMessageIds.length > 0 &&
        (isEpisodeActiveStatus(ep.status) ||
          (ep.status === 'answered' && (ep.answeredAt || ep.updatedAt) >= cutoff))
    )
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  return relevant[0] || null;
}
