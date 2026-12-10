import type {
  TheaterConquestLogEntry,
  TheaterConquestLogSource,
  TheaterConquestState,
  TheaterConquestStats,
} from '../../types';

export type ConquestStatKey = keyof TheaterConquestStats;

export interface ConquestStatMeta {
  key: ConquestStatKey;
  label: string;
  aliasKeys: string[];
  description: string;
}

export const CONQUEST_STAT_FIELDS: ConquestStatMeta[] = [
  {
    key: 'strategyProgress',
    label: '攻略值',
    aliasKeys: ['攻略值', 'strategyProgress', 'progress', 'conquest'],
    description: '最终攻略进度（达到100触发一次攻略完成）',
  },
  {
    key: 'favor',
    label: '好感',
    aliasKeys: ['好感', 'favor', 'affection', 'like'],
    description: '用户对AI角色的喜欢与亲近程度',
  },
  {
    key: 'trust',
    label: '信任',
    aliasKeys: ['信任', 'trust'],
    description: '用户对AI角色的信任程度',
  },
  {
    key: 'disgust',
    label: '厌恶',
    aliasKeys: ['厌恶', 'disgust', 'dislike'],
    description: '用户对AI角色的反感程度',
  },
  {
    key: 'guard',
    label: '戒备',
    aliasKeys: ['戒备', 'guard', 'wariness', 'caution'],
    description: '用户对AI角色的防备与抗拒程度',
  },
];

export const DEFAULT_CONQUEST_INITIAL_STATS: TheaterConquestStats = {
  strategyProgress: 0,
  favor: 20,
  trust: 20,
  disgust: 0,
  guard: 40,
};

export function clampConquestStat(val: unknown, fallback = 0): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num)) return Math.max(0, Math.min(100, Math.round(fallback)));
  return Math.max(0, Math.min(100, Math.round(num)));
}

export function normalizeConquestStats(
  raw?: Partial<TheaterConquestStats> | null,
  fallback: TheaterConquestStats = DEFAULT_CONQUEST_INITIAL_STATS
): TheaterConquestStats {
  return {
    strategyProgress: clampConquestStat(raw?.strategyProgress, fallback.strategyProgress),
    favor: clampConquestStat(raw?.favor, fallback.favor),
    trust: clampConquestStat(raw?.trust, fallback.trust),
    disgust: clampConquestStat(raw?.disgust, fallback.disgust),
    guard: clampConquestStat(raw?.guard, fallback.guard),
  };
}

function makeLogId(prefix = 'clog'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function createInitialConquestState(
  enabled: boolean,
  customInitialStats?: Partial<TheaterConquestStats>,
  nowMs: number = Date.now()
): TheaterConquestState | undefined {
  if (!enabled) return undefined;
  const initStats = normalizeConquestStats(customInitialStats, DEFAULT_CONQUEST_INITIAL_STATS);
  return {
    enabled: true,
    initialStats: { ...initStats },
    stats: { ...initStats },
    preTurnStatsSnapshot: null,
    currentStrategy: '',
    missionCompleted: initStats.strategyProgress >= 100,
    missionCompletedAt: initStats.strategyProgress >= 100 ? nowMs : undefined,
    logs: [
      {
        id: makeLogId('init'),
        timestamp: nowMs,
        source: 'system_init',
        summary: `系统初始化：攻略值 ${initStats.strategyProgress}，好感 ${initStats.favor}，信任 ${initStats.trust}，厌恶 ${initStats.disgust}，戒备 ${initStats.guard}`,
        reason: '开启小剧场攻略模式',
        afterStats: { ...initStats },
      },
    ],
  };
}

export function normalizeConquestState(raw?: TheaterConquestState | null): TheaterConquestState | undefined {
  if (!raw || !raw.enabled) return undefined;
  const initialStats = normalizeConquestStats(raw.initialStats, DEFAULT_CONQUEST_INITIAL_STATS);
  const stats = normalizeConquestStats(raw.stats, initialStats);
  return {
    enabled: true,
    initialStats,
    stats,
    preTurnStatsSnapshot: raw.preTurnStatsSnapshot
      ? normalizeConquestStats(raw.preTurnStatsSnapshot, stats)
      : null,
    preTurnMissionCompleted:
      typeof raw.preTurnMissionCompleted === 'boolean' ? raw.preTurnMissionCompleted : undefined,
    preTurnMissionCompletedAt: raw.preTurnMissionCompletedAt,
    currentStrategy: typeof raw.currentStrategy === 'string' ? raw.currentStrategy : '',
    missionCompleted: Boolean(raw.missionCompleted || stats.strategyProgress >= 100),
    missionCompletedAt: raw.missionCompletedAt,
    logs: Array.isArray(raw.logs) ? raw.logs.slice(0, 120) : [],
  };
}

function buildManualDiffSummary(before: TheaterConquestStats, after: TheaterConquestStats): string {
  const parts: string[] = [];
  for (const field of CONQUEST_STAT_FIELDS) {
    if (before[field.key] !== after[field.key]) {
      parts.push(`${field.label} ${before[field.key]} → ${after[field.key]}`);
    }
  }
  return parts.join('，');
}

function buildDeltaDiffSummary(
  deltas: Partial<Record<ConquestStatKey, number>>,
  before: TheaterConquestStats,
  after: TheaterConquestStats
): string {
  const parts: string[] = [];
  for (const field of CONQUEST_STAT_FIELDS) {
    const actualDelta = after[field.key] - before[field.key];
    if (actualDelta !== 0) {
      parts.push(`${field.label} ${actualDelta > 0 ? `+${actualDelta}` : `${actualDelta}`}`);
    } else if (typeof deltas[field.key] === 'number' && deltas[field.key] !== 0) {
      // Requested delta was clamped at boundary (0 or 100)
      parts.push(`${field.label} ${after[field.key]}`);
    }
  }
  return parts.join('，');
}

/**
 * Apply manual user stat adjustment (0..100, NOT constrained by ±5).
 * Immediately updates authoritative stats and captures preTurnStatsSnapshot for "恢复本轮修改".
 * Merges consecutive manual adjustments in the same un-sent turn into a clean log entry.
 * NEVER triggers any API call.
 */
export function applyManualStatAdjustments(
  state: TheaterConquestState,
  patch: Partial<TheaterConquestStats>,
  nowMs: number = Date.now()
): {
  nextState: TheaterConquestState;
  newlyCompletedMission: boolean;
} {
  const prevStats = normalizeConquestStats(state.stats, state.initialStats);
  const nextStats = normalizeConquestStats({ ...prevStats, ...patch }, prevStats);

  // Check if nothing actually changed
  const changed = CONQUEST_STAT_FIELDS.some((f) => prevStats[f.key] !== nextStats[f.key]);
  if (!changed) {
    return { nextState: state, newlyCompletedMission: false };
  }

  const isStartingNewEditBatch = !state.preTurnStatsSnapshot;
  const turnBase = state.preTurnStatsSnapshot
    ? normalizeConquestStats(state.preTurnStatsSnapshot, prevStats)
    : { ...prevStats };
  const turnBaseMissionCompleted = isStartingNewEditBatch
    ? state.missionCompleted
    : state.preTurnMissionCompleted ?? state.missionCompleted;
  const turnBaseMissionCompletedAt = isStartingNewEditBatch
    ? state.missionCompletedAt
    : state.preTurnMissionCompletedAt;

  const diffFromBase = buildManualDiffSummary(turnBase, nextStats);
  let nextLogs = [...(state.logs || [])];

  // If reverting back to turnBase manually, strip uncommitted completion/manual entries from this batch
  const revertedBackToBase = !CONQUEST_STAT_FIELDS.some((f) => turnBase[f.key] !== nextStats[f.key]);

  if (revertedBackToBase) {
    if (!turnBaseMissionCompleted && nextLogs[0]?.source === 'mission_completed') {
      nextLogs.shift();
    }
    if (nextLogs[0]?.source === 'user_manual') {
      nextLogs.shift();
    }
    return {
      nextState: {
        ...state,
        stats: nextStats,
        preTurnStatsSnapshot: null,
        preTurnMissionCompleted: undefined,
        preTurnMissionCompletedAt: undefined,
        missionCompleted: turnBaseMissionCompleted,
        missionCompletedAt: turnBaseMissionCompletedAt,
        logs: nextLogs.slice(0, 120),
      },
      newlyCompletedMission: false,
    };
  }

  // Update the latest uncommitted manual log in place if we're in the same manual-edit batch
  const manualIdx = nextLogs.findIndex(
    (entry, i) => i <= 1 && entry.source === 'user_manual'
  );
  if (manualIdx >= 0 && !isStartingNewEditBatch) {
    nextLogs[manualIdx] = {
      ...nextLogs[manualIdx],
      timestamp: nowMs,
      summary: `用户手动调整：${diffFromBase}`,
      beforeStats: { ...turnBase },
      afterStats: { ...nextStats },
    };
  } else if (diffFromBase) {
    nextLogs = [
      {
        id: makeLogId('manual'),
        timestamp: nowMs,
        source: 'user_manual',
        summary: `用户手动调整：${diffFromBase}`,
        reason: '用户手动调节权威数值',
        beforeStats: { ...turnBase },
        afterStats: { ...nextStats },
      },
      ...nextLogs,
    ];
  }

  let missionCompleted = state.missionCompleted;
  let missionCompletedAt = state.missionCompletedAt;
  let newlyCompletedMission = false;

  if (nextStats.strategyProgress >= 100 && !missionCompleted) {
    missionCompleted = true;
    missionCompletedAt = nowMs;
    newlyCompletedMission = true;
    nextLogs = [
      {
        id: makeLogId('complete'),
        timestamp: nowMs,
        source: 'mission_completed',
        summary: '攻略任务完成：攻略值已达到 100',
        reason: '达成最终攻略目标',
        beforeStats: { ...prevStats },
        afterStats: { ...nextStats },
      },
      ...nextLogs,
    ];
  }

  return {
    nextState: {
      ...state,
      stats: nextStats,
      preTurnStatsSnapshot: turnBase,
      preTurnMissionCompleted: turnBaseMissionCompleted,
      preTurnMissionCompletedAt: turnBaseMissionCompletedAt,
      missionCompleted,
      missionCompletedAt,
      logs: nextLogs.slice(0, 120),
    },
    newlyCompletedMission,
  };
}

/**
 * Revert un-sent manual adjustments made in the current round ("恢复本轮修改").
 */
export function revertCurrentTurnManualEdits(state: TheaterConquestState): TheaterConquestState {
  if (!state.preTurnStatsSnapshot) return state;
  const restored = normalizeConquestStats(state.preTurnStatsSnapshot, state.initialStats);
  const restoredMissionCompleted =
    typeof state.preTurnMissionCompleted === 'boolean'
      ? state.preTurnMissionCompleted
      : state.missionCompleted;
  const restoredMissionCompletedAt =
    typeof state.preTurnMissionCompleted === 'boolean'
      ? state.preTurnMissionCompletedAt
      : state.missionCompletedAt;

  let nextLogs = [...(state.logs || [])];
  if (!restoredMissionCompleted && nextLogs[0]?.source === 'mission_completed') {
    nextLogs = nextLogs.slice(1);
  }
  if (nextLogs[0]?.source === 'user_manual') {
    nextLogs = nextLogs.slice(1);
  }
  return {
    ...state,
    stats: restored,
    preTurnStatsSnapshot: null,
    preTurnMissionCompleted: undefined,
    preTurnMissionCompletedAt: undefined,
    missionCompleted: restoredMissionCompleted,
    missionCompletedAt: restoredMissionCompletedAt,
    logs: nextLogs,
  };
}

/**
 * Reset conquest stats to initial values of this theater session ("重置攻略数据").
 */
export function resetConquestState(
  state: TheaterConquestState,
  nowMs: number = Date.now()
): TheaterConquestState {
  const initialStats = normalizeConquestStats(state.initialStats, DEFAULT_CONQUEST_INITIAL_STATS);
  const resetLog: TheaterConquestLogEntry = {
    id: makeLogId('reset'),
    timestamp: nowMs,
    source: 'system_init',
    summary: `重置攻略数据：攻略值 ${initialStats.strategyProgress}，好感 ${initialStats.favor}，信任 ${initialStats.trust}，厌恶 ${initialStats.disgust}，戒备 ${initialStats.guard}`,
    reason: '用户手动重置本局攻略数值',
    afterStats: { ...initialStats },
  };
  return {
    ...state,
    stats: { ...initialStats },
    preTurnStatsSnapshot: null,
    preTurnMissionCompleted: undefined,
    preTurnMissionCompletedAt: undefined,
    currentStrategy: '',
    missionCompleted: initialStats.strategyProgress >= 100,
    missionCompletedAt: initialStats.strategyProgress >= 100 ? nowMs : undefined,
    logs: [resetLog, ...(state.logs || [])].slice(0, 120),
  };
}

function readRawDeltaValue(rawDelta: Record<string, any>, aliases: string[]): number {
  for (const key of aliases) {
    if (rawDelta && rawDelta[key] !== undefined && rawDelta[key] !== null && rawDelta[key] !== '') {
      const n = Number(rawDelta[key]);
      if (Number.isFinite(n)) return Math.round(n);
    }
  }
  return 0;
}

/**
 * Safely clamp and apply AI-returned statDelta on top of the latest authoritative user stats.
 * Enforces:
 * - Normal turn delta strictly in [-5, +5]; explicit major plot node in [-10, +10]
 * - High disgust/guard restricts positive攻略值 growth
 * - All stats strictly clamped in [0, 100]
 * - Clears preTurnStatsSnapshot because the turn has been sent
 * - Triggers missionCompleted at most ONCE when 攻略值 reaches 100
 */
export function applyAiConquestOutcome(
  state: TheaterConquestState,
  input: {
    rawStatDelta?: Record<string, any> | null;
    strategy?: string;
    reason?: string;
    isMajorPlotNode?: boolean;
    modelMissionCompleted?: boolean;
    userMessageText?: string;
  },
  nowMs: number = Date.now()
): {
  nextState: TheaterConquestState;
  newlyCompletedMission: boolean;
} {
  const baseStats = normalizeConquestStats(state.stats, state.initialStats);
  const rawDelta = input.rawStatDelta && typeof input.rawStatDelta === 'object' ? input.rawStatDelta : {};
  const maxStep = input.isMajorPlotNode === true ? 10 : 5;

  const clampedDeltas: Record<ConquestStatKey, number> = {
    strategyProgress: 0,
    favor: 0,
    trust: 0,
    disgust: 0,
    guard: 0,
  };

  for (const field of CONQUEST_STAT_FIELDS) {
    const raw = readRawDeltaValue(rawDelta, field.aliasKeys);
    clampedDeltas[field.key] = Math.max(-maxStep, Math.min(maxStep, raw));
  }

  // Brief casual greeting guard: non-major short casual inputs cannot inflate stats dramatically
  const cleanUserText = (input.userMessageText || '').trim();
  const isBriefCasualGreeting =
    !input.isMajorPlotNode &&
    cleanUserText.length > 0 &&
    cleanUserText.length <= 8 &&
    /^(你好|在吗|早|早安|晚安|嗯|哦|哈哈|你好呀|嗨|hi|hello)[!！?？。.～~]*$/i.test(cleanUserText);
  if (isBriefCasualGreeting) {
    clampedDeltas.strategyProgress = Math.min(2, clampedDeltas.strategyProgress);
    clampedDeltas.favor = Math.min(2, clampedDeltas.favor);
    clampedDeltas.trust = Math.min(2, clampedDeltas.trust);
  }

  // Enforce hard restriction on 攻略值 growth when disgust or guard is high
  if (clampedDeltas.strategyProgress > 0) {
    if (baseStats.disgust >= 85) {
      clampedDeltas.strategyProgress = 0;
    } else if (baseStats.disgust >= 70 || baseStats.guard >= 75) {
      clampedDeltas.strategyProgress = Math.min(1, clampedDeltas.strategyProgress);
    } else if (baseStats.disgust >= 50 || baseStats.guard >= 60) {
      clampedDeltas.strategyProgress = Math.min(2, clampedDeltas.strategyProgress);
    }
  }

  const nextStats: TheaterConquestStats = {
    strategyProgress: clampConquestStat(baseStats.strategyProgress + clampedDeltas.strategyProgress),
    favor: clampConquestStat(baseStats.favor + clampedDeltas.favor),
    trust: clampConquestStat(baseStats.trust + clampedDeltas.trust),
    disgust: clampConquestStat(baseStats.disgust + clampedDeltas.disgust),
    guard: clampConquestStat(baseStats.guard + clampedDeltas.guard),
  };

  let nextLogs = [...(state.logs || [])];
  const deltaSummary = buildDeltaDiffSummary(clampedDeltas, baseStats, nextStats);
  const reasonText =
    typeof input.reason === 'string' && input.reason.trim()
      ? input.reason.trim().slice(0, 120)
      : typeof input.strategy === 'string' && input.strategy.trim()
      ? input.strategy.trim().slice(0, 120)
      : '剧情互动推进';

  if (deltaSummary) {
    nextLogs = [
      {
        id: makeLogId('plot'),
        timestamp: nowMs,
        source: 'plot_change',
        summary: `剧情变化：${deltaSummary}`,
        reason: reasonText,
        beforeStats: { ...baseStats },
        afterStats: { ...nextStats },
      },
      ...nextLogs,
    ];
  }

  let missionCompleted = state.missionCompleted;
  let missionCompletedAt = state.missionCompletedAt;
  let newlyCompletedMission = false;

  // Mission completion triggers ONLY once when 攻略值 reaches 100
  if (nextStats.strategyProgress >= 100 && !missionCompleted) {
    missionCompleted = true;
    missionCompletedAt = nowMs;
    newlyCompletedMission = true;
    nextLogs = [
      {
        id: makeLogId('complete'),
        timestamp: nowMs,
        source: 'mission_completed',
        summary: '攻略任务完成：攻略值已达到 100',
        reason: reasonText || '角色攻略目标已达成，可继续推进或完结剧场',
        beforeStats: { ...baseStats },
        afterStats: { ...nextStats },
      },
      ...nextLogs,
    ];
  }

  return {
    nextState: {
      ...state,
      stats: nextStats,
      preTurnStatsSnapshot: null,
      preTurnMissionCompleted: undefined,
      preTurnMissionCompletedAt: undefined,
      currentStrategy:
        typeof input.strategy === 'string' && input.strategy.trim()
          ? input.strategy.trim().slice(0, 240)
          : state.currentStrategy,
      missionCompleted,
      missionCompletedAt,
      logs: nextLogs.slice(0, 120),
    },
    newlyCompletedMission,
  };
}

/**
 * Build the exact prompt block required for conquest mode in /api/gemini/theater-chat.
 */
export function buildConquestPromptSection(state?: TheaterConquestState | null): string {
  if (!state || !state.enabled) return '';
  const s = normalizeConquestStats(state.stats, state.initialStats);

  return `
当前为小剧场角色扮演，并已开启攻略模式。
你的目标是在严格遵守角色原本人设、剧本世界观、人物关系和已发生剧情的前提下，尝试攻略用户。

当前实时攻略状态：
攻略值：${s.strategyProgress}
好感：${s.favor}
信任：${s.trust}
厌恶：${s.disgust}
戒备：${s.guard}
${state.missionCompleted ? '（注：攻略值已曾达成100，当前处于自由后续剧情阶段，请保持自然演绎。）' : ''}

以上数值为用户当前确认后的权威状态。
请直接依据这些数值决定本轮态度、动作和攻略策略，不得使用调整前的旧数值。
用户的拒绝、厌恶和戒备必须真实影响你的行为。
不得为了提高攻略值而违背人物设定或强行推进关系。

【优先级与行为约束】：
1. 严格遵守优先级：角色原本人设 ＞ 当前剧本和世界观 ＞ 已发生剧情 ＞ 攻略目标。严禁为了快速攻略而OOC。
2. 数值行为规则：
   - 好感和信任较低时，不得突然亲密或直接表白。
   - 戒备较高时，应放缓接近速度，保持分寸与耐心。
   - 厌恶较高时，应结合人设反思、解释、保持距离或谨慎尝试修复关系，不得无视厌恶硬贴。
   - 好感和信任较高时，可自然逐步增加亲近感与默契互动。
   - 攻略值接近100时，可根据人设推进关键关系剧情。
3. 数值变化幅度限制：
   - 普通一轮剧情，单项数值变化必须在 -5 ~ +5 之间（普通问候不得大涨）。
   - 仅当发生明确重大剧情转折节点时，isMajorPlotNode 设为 true，单项可放宽至 -10 ~ +10。
   - 当厌恶或戒备较高时，攻略值不得大幅增长（甚至应为 0 或负数）。
   - 必须给出简短真实的数值变化原因 statChangeReason。`;
}

export function formatConquestLogSourceLabel(source: TheaterConquestLogSource): string {
  switch (source) {
    case 'user_manual':
      return '用户手动调整';
    case 'plot_change':
      return '剧情自然变化';
    case 'mission_completed':
      return '攻略任务完成';
    case 'system_init':
    default:
      return '系统初始化';
  }
}
