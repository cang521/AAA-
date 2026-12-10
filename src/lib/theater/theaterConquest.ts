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
    description: '控制关系阶段与亲密上限（达到100触发攻略完成）',
  },
  {
    key: 'disgust',
    label: '厌恶值',
    aliasKeys: ['厌恶值', '厌恶', 'disgust', 'dislike'],
    description: '独立负面情绪计数（达到100立即判定攻略失败）',
  },
  {
    key: 'favor',
    label: '好感',
    aliasKeys: ['好感', 'favor', 'affection', 'like'],
    description: '角色对用户的喜欢与亲近程度',
  },
  {
    key: 'trust',
    label: '信任',
    aliasKeys: ['信任', 'trust'],
    description: '角色对用户的信任程度',
  },
  {
    key: 'guard',
    label: '戒备',
    aliasKeys: ['戒备', 'guard', 'wariness', 'caution'],
    description: '角色对用户的防备与心理距离',
  },
];

export const DEFAULT_CONQUEST_INITIAL_STATS: TheaterConquestStats = {
  strategyProgress: 0,
  favor: 20,
  trust: 20,
  disgust: 0,
  guard: 40,
};

export interface ConquestStageRule {
  tierIndex: number;
  min: number;
  max: number;
  shortLabel: string;
  stageTitle: string;
  allowedScope: string;
  forbiddenScope: string;
}

export const CONQUEST_STAGE_RULES: ConquestStageRule[] = [
  {
    tierIndex: 0,
    min: 0,
    max: 10,
    shortLabel: '陌生疏离',
    stageTitle: '攻略值 0–10：陌生、戒备、疏离或敌对阶段',
    allowedScope: '仅允许符合双方身份、礼制和当前情境的正常对话、试探与克制试压。',
    forbiddenScope: '严禁任何明确亲密行为（亲吻、拥抱、抚摸、调情、爱抚等）、露骨性行为、强迫性行为及无理由强占有欲。',
  },
  {
    tierIndex: 1,
    min: 11,
    max: 30,
    shortLabel: '留意试探',
    stageTitle: '攻略值 11–30：留意、试探和初步接触阶段',
    allowedScope: '允许非常轻微的暧昧或情绪波动，但必须保持清晰社交距离与物理边界。',
    forbiddenScope: '严禁实质亲密肢体接触（接吻、拥抱入怀、爱抚等）、强迫行为或露骨性内容。',
  },
  {
    tierIndex: 2,
    min: 31,
    max: 50,
    shortLabel: '好感拉扯',
    stageTitle: '攻略值 31–50：好感与拉扯阶段',
    allowedScope: '允许克制的亲近、试探性轻微肢体接触与更明显的情感变化，仍须结合角色性格、双方意愿与场合。',
    forbiddenScope: '严禁越界强迫、露骨性行为及无视身份礼制的冒进。',
  },
  {
    tierIndex: 3,
    min: 51,
    max: 70,
    shortLabel: '关系加深',
    stageTitle: '攻略值 51–70：关系加深阶段',
    allowedScope: '可发展明显亲密互动与情感确认，但仍不能无视人物意愿、身份权限与当前情境。',
    forbiddenScope: '严禁无视双方意愿的强迫或违背世界观与礼制逻辑的出格行为。',
  },
  {
    tierIndex: 4,
    min: 71,
    max: 90,
    shortLabel: '高度信任',
    stageTitle: '攻略值 71–90：高度信任或正式感情阶段',
    allowedScope: '可出现更强烈的亲密、依恋、欲望与适度占有欲，仍必须符合角色人设与剧情逻辑。',
    forbiddenScope: '不得脱离角色性格变成无脑迎合，也不得无视关键礼制与现实约束。',
  },
  {
    tierIndex: 5,
    min: 91,
    max: 100,
    shortLabel: '深度羁绊',
    stageTitle: '攻略值 91–100：深度关系阶段',
    allowedScope: '允许更深入的感情交融及符合人设、双方自愿且合乎情境的亲密剧情。',
    forbiddenScope: '数值依然不能覆盖人物意愿、身份、礼制和世界观。',
  },
];

export function getConquestStageRule(strategyProgress: number): ConquestStageRule {
  const clamped = clampConquestStat(strategyProgress, 0);
  return (
    CONQUEST_STAGE_RULES.find((r) => clamped >= r.min && clamped <= r.max) ||
    CONQUEST_STAGE_RULES[0]
  );
}

export interface DisgustWarningInfo {
  level: 'none' | 'caution' | 'high' | 'critical' | 'failed';
  text: string;
}

export function getDisgustWarningLevel(disgust: number, missionFailed?: boolean): DisgustWarningInfo {
  const val = clampConquestStat(disgust, 0);
  if (missionFailed || val >= 100) {
    return {
      level: 'failed',
      text: '攻略失败：厌恶值已达到 100，对方已彻底心冷或与你决裂。请选择「重新攻略」或「读取之前的剧情节点」。',
    };
  }
  if (val >= 90) {
    return {
      level: 'critical',
      text: `极度危险（厌恶值 ${val}/100）：仅差一步即触发攻略失败，切勿继续冒犯、强迫或越界！`,
    };
  }
  if (val >= 75) {
    return {
      level: 'high',
      text: `高度厌恶警告（厌恶值 ${val}/100）：关系濒临破裂边缘，继续越界极易导致攻略失败。`,
    };
  }
  if (val >= 50) {
    return {
      level: 'caution',
      text: `厌恶上升提醒（厌恶值 ${val}/100）：对方的反感与抵触正在积累，请注意言行分寸与边界。`,
    };
  }
  return { level: 'none', text: '' };
}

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
  const failed = initStats.disgust >= 100;
  return {
    enabled: true,
    initialStats: { ...initStats },
    stats: { ...initStats },
    preTurnStatsSnapshot: null,
    currentStrategy: '',
    missionCompleted: initStats.strategyProgress >= 100,
    missionCompletedAt: initStats.strategyProgress >= 100 ? nowMs : undefined,
    missionFailed: failed,
    missionFailedAt: failed ? nowMs : undefined,
    logs: [
      {
        id: makeLogId('init'),
        timestamp: nowMs,
        source: 'system_init',
        summary: `系统初始化：攻略值 ${initStats.strategyProgress}，厌恶值 ${initStats.disgust}，好感 ${initStats.favor}，信任 ${initStats.trust}，戒备 ${initStats.guard}`,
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
    preTurnMissionFailed:
      typeof raw.preTurnMissionFailed === 'boolean' ? raw.preTurnMissionFailed : undefined,
    preTurnMissionFailedAt: raw.preTurnMissionFailedAt,
    currentStrategy: typeof raw.currentStrategy === 'string' ? raw.currentStrategy : '',
    missionCompleted: Boolean(raw.missionCompleted || stats.strategyProgress >= 100),
    missionCompletedAt: raw.missionCompletedAt,
    missionFailed: Boolean(raw.missionFailed || stats.disgust >= 100),
    missionFailedAt: raw.missionFailedAt,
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
      parts.push(`${field.label} ${after[field.key]}`);
    }
  }
  return parts.join('，');
}

/**
 * Apply manual user stat adjustment (0..100).
 * Captures preTurn snapshot for "恢复本轮修改" and NEVER triggers any API call.
 */
export function applyManualStatAdjustments(
  state: TheaterConquestState,
  patch: Partial<TheaterConquestStats>,
  nowMs: number = Date.now()
): {
  nextState: TheaterConquestState;
  newlyCompletedMission: boolean;
  newlyFailedMission: boolean;
} {
  const prevStats = normalizeConquestStats(state.stats, state.initialStats);
  const nextStats = normalizeConquestStats({ ...prevStats, ...patch }, prevStats);

  const changed = CONQUEST_STAT_FIELDS.some((f) => prevStats[f.key] !== nextStats[f.key]);
  if (!changed) {
    return { nextState: state, newlyCompletedMission: false, newlyFailedMission: false };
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
  const turnBaseMissionFailed = isStartingNewEditBatch
    ? Boolean(state.missionFailed)
    : state.preTurnMissionFailed ?? Boolean(state.missionFailed);
  const turnBaseMissionFailedAt = isStartingNewEditBatch
    ? state.missionFailedAt
    : state.preTurnMissionFailedAt;

  const diffFromBase = buildManualDiffSummary(turnBase, nextStats);
  let nextLogs = [...(state.logs || [])];

  const revertedBackToBase = !CONQUEST_STAT_FIELDS.some((f) => turnBase[f.key] !== nextStats[f.key]);
  if (revertedBackToBase) {
    while (
      nextLogs.length > 0 &&
      (nextLogs[0].source === 'user_manual' ||
        (!turnBaseMissionCompleted && nextLogs[0].source === 'mission_completed') ||
        (!turnBaseMissionFailed && nextLogs[0].source === 'mission_failed'))
    ) {
      nextLogs.shift();
    }
    return {
      nextState: {
        ...state,
        stats: nextStats,
        preTurnStatsSnapshot: null,
        preTurnMissionCompleted: undefined,
        preTurnMissionCompletedAt: undefined,
        preTurnMissionFailed: undefined,
        preTurnMissionFailedAt: undefined,
        missionCompleted: turnBaseMissionCompleted,
        missionCompletedAt: turnBaseMissionCompletedAt,
        missionFailed: turnBaseMissionFailed,
        missionFailedAt: turnBaseMissionFailedAt,
        logs: nextLogs.slice(0, 120),
      },
      newlyCompletedMission: false,
      newlyFailedMission: false,
    };
  }

  const manualIdx = nextLogs.findIndex((entry, i) => i <= 2 && entry.source === 'user_manual');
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

  let missionFailed = Boolean(state.missionFailed);
  let missionFailedAt = state.missionFailedAt;
  let newlyFailedMission = false;

  if (nextStats.disgust >= 100 && !missionFailed) {
    missionFailed = true;
    missionFailedAt = nowMs;
    newlyFailedMission = true;
    nextLogs = [
      {
        id: makeLogId('fail'),
        timestamp: nowMs,
        source: 'mission_failed',
        summary: '攻略失败：厌恶值已达到 100',
        reason: '厌恶值触及上限',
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
      preTurnMissionFailed: turnBaseMissionFailed,
      preTurnMissionFailedAt: turnBaseMissionFailedAt,
      missionCompleted,
      missionCompletedAt,
      missionFailed,
      missionFailedAt,
      logs: nextLogs.slice(0, 120),
    },
    newlyCompletedMission,
    newlyFailedMission,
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
  const restoredMissionFailed =
    typeof state.preTurnMissionFailed === 'boolean'
      ? state.preTurnMissionFailed
      : Boolean(state.missionFailed);
  const restoredMissionFailedAt =
    typeof state.preTurnMissionFailed === 'boolean'
      ? state.preTurnMissionFailedAt
      : state.missionFailedAt;

  let nextLogs = [...(state.logs || [])];
  while (
    nextLogs.length > 0 &&
    (nextLogs[0].source === 'user_manual' ||
      (!restoredMissionCompleted && nextLogs[0].source === 'mission_completed') ||
      (!restoredMissionFailed && nextLogs[0].source === 'mission_failed'))
  ) {
    nextLogs = nextLogs.slice(1);
  }
  return {
    ...state,
    stats: restored,
    preTurnStatsSnapshot: null,
    preTurnMissionCompleted: undefined,
    preTurnMissionCompletedAt: undefined,
    preTurnMissionFailed: undefined,
    preTurnMissionFailedAt: undefined,
    missionCompleted: restoredMissionCompleted,
    missionCompletedAt: restoredMissionCompletedAt,
    missionFailed: restoredMissionFailed,
    missionFailedAt: restoredMissionFailedAt,
    logs: nextLogs,
  };
}

/**
 * Reset conquest stats to initial values of this theater session ("重置攻略数据" / "重新攻略").
 */
export function resetConquestState(
  state: TheaterConquestState,
  nowMs: number = Date.now(),
  reasonText: string = '用户手动重置本局攻略数值'
): TheaterConquestState {
  const initialStats = normalizeConquestStats(state.initialStats, DEFAULT_CONQUEST_INITIAL_STATS);
  const failed = initialStats.disgust >= 100;
  const resetLog: TheaterConquestLogEntry = {
    id: makeLogId('reset'),
    timestamp: nowMs,
    source: 'system_init',
    summary: `重置攻略数据：攻略值 ${initialStats.strategyProgress}，厌恶值 ${initialStats.disgust}，好感 ${initialStats.favor}，信任 ${initialStats.trust}，戒备 ${initialStats.guard}`,
    reason: reasonText,
    afterStats: { ...initialStats },
  };
  return {
    ...state,
    stats: { ...initialStats },
    preTurnStatsSnapshot: null,
    preTurnMissionCompleted: undefined,
    preTurnMissionCompletedAt: undefined,
    preTurnMissionFailed: undefined,
    preTurnMissionFailedAt: undefined,
    currentStrategy: '',
    missionCompleted: initialStats.strategyProgress >= 100,
    missionCompletedAt: initialStats.strategyProgress >= 100 ? nowMs : undefined,
    missionFailed: failed,
    missionFailedAt: failed ? nowMs : undefined,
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
 * Safely clamp and apply AI-returned statDelta on top of authoritative stats.
 * Enforces:
 * - Normal turn delta in [-5, +5]; explicit major plot node in [-10, +10]
 * - Disgust downward decay capped at most -5 per turn (never drops drastically without cause)
 * - If missionFailed (disgust reached 100): blocks strategyProgress growth & prevents casual apology auto-recovery
 * - High disgust/guard restricts positive 攻略值 growth
 * - Binds logs to `messageId` for exact rollback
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
    messageId?: string;
  },
  nowMs: number = Date.now()
): {
  nextState: TheaterConquestState;
  newlyCompletedMission: boolean;
  newlyFailedMission: boolean;
  actualDelta: Partial<TheaterConquestStats>;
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

  // Disgust decay must always be gradual (-5 max per turn)
  if (clampedDeltas.disgust < -5) {
    clampedDeltas.disgust = -5;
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

  // Mission failed lock: cannot increase攻略值 or auto-recover disgust below 100
  const alreadyFailed = Boolean(state.missionFailed || baseStats.disgust >= 100);
  if (alreadyFailed) {
    clampedDeltas.strategyProgress = Math.min(0, clampedDeltas.strategyProgress);
    clampedDeltas.disgust = Math.max(0, clampedDeltas.disgust);
  } else if (clampedDeltas.strategyProgress > 0) {
    // High disgust or guard restricts positive 攻略值 growth (while remaining separate numbers)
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
    disgust: alreadyFailed
      ? 100
      : clampConquestStat(baseStats.disgust + clampedDeltas.disgust),
    guard: clampConquestStat(baseStats.guard + clampedDeltas.guard),
  };

  const actualDelta: Partial<TheaterConquestStats> = {
    strategyProgress: nextStats.strategyProgress - baseStats.strategyProgress,
    favor: nextStats.favor - baseStats.favor,
    trust: nextStats.trust - baseStats.trust,
    disgust: nextStats.disgust - baseStats.disgust,
    guard: nextStats.guard - baseStats.guard,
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
        messageId: input.messageId,
      },
      ...nextLogs,
    ];
  }

  let missionCompleted = state.missionCompleted;
  let missionCompletedAt = state.missionCompletedAt;
  let newlyCompletedMission = false;

  if (nextStats.strategyProgress >= 100 && !missionCompleted && !alreadyFailed && nextStats.disgust < 100) {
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
        messageId: input.messageId,
      },
      ...nextLogs,
    ];
  }

  let missionFailed = alreadyFailed;
  let missionFailedAt = state.missionFailedAt;
  let newlyFailedMission = false;

  if (nextStats.disgust >= 100 && !alreadyFailed) {
    missionFailed = true;
    missionFailedAt = nowMs;
    newlyFailedMission = true;
    nextLogs = [
      {
        id: makeLogId('fail'),
        timestamp: nowMs,
        source: 'mission_failed',
        summary: '攻略失败：厌恶值已达到 100',
        reason: reasonText || '厌恶值触及上限，攻略进入失败状态',
        beforeStats: { ...baseStats },
        afterStats: { ...nextStats },
        messageId: input.messageId,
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
      preTurnMissionFailed: undefined,
      preTurnMissionFailedAt: undefined,
      currentStrategy:
        typeof input.strategy === 'string' && input.strategy.trim()
          ? input.strategy.trim().slice(0, 240)
          : state.currentStrategy,
      missionCompleted,
      missionCompletedAt,
      missionFailed,
      missionFailedAt,
      logs: nextLogs.slice(0, 120),
    },
    newlyCompletedMission,
    newlyFailedMission,
    actualDelta,
  };
}

/**
 * Outer identity, rank/authority & worldview consistency prompt block (for ALL theater turns).
 */
export function buildTheaterIdentityWorldConstraintPrompt(params: {
  aiName: string;
  aiTheaterIdentity: string;
  aiNativePersona: string;
  userName: string;
  userTheaterIdentity: string;
  worldBackground: string;
  currentLocation: string;
  currentTime: string;
  conquestEnabled?: boolean;
}): string {
  const {
    aiName,
    aiTheaterIdentity,
    aiNativePersona,
    userName,
    userTheaterIdentity,
    worldBackground,
    currentLocation,
    currentTime,
    conquestEnabled,
  } = params;

  return `
【身份权力边界与世界观礼制硬性约束（最高执行规则）】：
1. 身份与权力核对：生成回复前，必须先核对双方当前剧场身份、官职/社会地位、时代背景、礼制规范与当前场合（${currentTime} · ${currentLocation}）：
   - AI当前身份：${aiName}（扮演：${aiTheaterIdentity}）
   - 用户当前身份：${userName}（身份：${userTheaterIdentity}）
   - 世界背景：${worldBackground}
2. 性格不能赋予越权能力：角色的强势、疯狂、偏执、占有欲或野心，绝不能赋予其身份之外的实际制度权力！
   - 例如：若身份只是臣子/内阁首辅，虽可呈递奏章、参与议政、劝谏、试探或借权谋施压，但绝无权力代替君主或临朝太后直接宣布“退朝”，也绝不能把“无视宫廷礼制夜入太后寝殿”写成理所当然的权限。
   - 若角色出于性格或谋算想要试探、劝诱、越礼冒险，角色本人必须明确意识到越矩的政治/现实风险与后果，或以隐晦试探、权谋施压、借故求见等方式推进，绝不可擅自替代上位者发号施令。
3. 优先级顺序（不可颠倒）：角色原本人设（${aiNativePersona || '性格特征'}） ＞ 当前剧本身份权限、礼制与世界观逻辑 ＞ 已发生剧情 ＞ 世界书背景灵感${conquestEnabled ? ' ＞ 攻略目标' : ''}。
4. 世界书限制：绑定世界书仅用于提供世界观背景和剧情灵感，绝不能覆盖或改写角色原本人设；世界书中若包含成人玩法或极端行为，严禁自动触发，必须同时满足当前关系进度、攻略阶段上限、双方意愿、性格、身份与具体场合逻辑。`;
}

/**
 * Build the conquest mode prompt block (ONLY injected when conquest mode is enabled).
 */
export function buildConquestPromptSection(
  state?: TheaterConquestState | null,
  worldMeta?: { worldBackground?: string; title?: string }
): string {
  if (!state || !state.enabled) return '';
  const s = normalizeConquestStats(state.stats, state.initialStats);
  const stage = getConquestStageRule(s.strategyProgress);
  const isFailed = Boolean(state.missionFailed || s.disgust >= 100);
  const worldIsGameSystem = /系统|攻略系统|无限流|游戏世界|乙女游戏|快穿/.test(
    `${worldMeta?.title || ''} ${worldMeta?.worldBackground || ''}`
  );

  return `
【小剧场攻略模式 · 核心指令与双数值控制规则】：
当前正在进行攻略游戏小剧场。你的核心目标是以符合自身原始人设、身份、世界观和当前关系阶段的方式，逐步攻略用户。你知道自己的目标是攻略用户，但不能为了完成目标突然改变性格、无条件讨好用户、跳过关系发展或强行亲密。你必须根据当前攻略值、厌恶值、双方关系、人物身份、当前事件和用户反应决定言行。

【当前实时权威数值（双数值相互独立，绝不简单相减）】：
- 攻略值：${s.strategyProgress}/100（当前阶段：${stage.stageTitle}）
- 厌恶值：${s.disgust}/100（独立负面情绪与排斥计数；允许高攻略值与高厌恶值同时存在的爱恨/戒备矛盾状态）
- 辅助参考：好感 ${s.favor}/100｜信任 ${s.trust}/100｜戒备 ${s.guard}/100
${state.missionCompleted ? '- 状态注记：本局攻略值曾达到 100（攻略目标已达成），目前处于自由后续剧情阶段，请继续保持人设与逻辑。\n' : ''}${
    isFailed
      ? '- 【重要：已处于攻略失败状态（厌恶值=100）】：当前已判定攻略失败！本轮攻略值变化必须 <= 0（严禁上涨），厌恶值也不会因随口道歉自动恢复。请真实演绎关系破裂、极度排斥或冷峻收场的后果。\n'
      : ''
  }
【攻略值阶段硬性上限（攻略值是允许发展的上限，绝不是必须触发）】：
当前处于【${stage.stageTitle}】：
- 允许范围：${stage.allowedScope}
- 严格禁止：${stage.forbiddenScope}
- 阶段全览参考：
  · 0–10：陌生、戒备、疏离或敌对。仅限符合身份和情境的交流。严禁明确亲密行为、露骨性行为、强迫及无理由强占有欲。
  · 11–30：留意、试探和初步接触。允许极轻微暧昧或情绪波动，保持明显边界。禁止实质亲密、强迫或露骨内容。
  · 31–50：好感与拉扯。允许克制亲近、试探性轻微肢体接触与较明显情感变化，结合性格、意愿与场合。
  · 51–70：关系加深。可发展明显亲密情节，不得无视意愿、身份与情境。
  · 71–90：高度信任或正式感情。可出现更强烈亲密、欲望与占有欲，须符合人设与剧情逻辑。
  · 91–100：深度关系。允许更深入感情及成人剧情，但数值永不能覆盖人物意愿、身份、礼制和世界观。
- 内心与言行分离：当攻略值较低时，允许角色在内心独白（thoughts）中产生符合性格的复杂念头、欲望或审视，但外在台词与动作（content）必须严守当前阶段上限、身份权限和当前场合！

【厌恶值与人设守则】：
1. 保持独立人设：不同性格的角色必须用自己的人设方式去推进关系（例如冷峻克制、傲娇别扭、权谋试探等），绝不能一律变成讨好型人格。
2. 禁止破坏沉浸感的元台词：${
    worldIsGameSystem
      ? '即便世界观含系统元素，也请保持剧情自然，不要生硬播报后台参数。'
      : '你在后台知道攻略目标，但剧情正文（content）中绝对禁止出现“攻略值”、“厌恶值”、“刷好感”、“攻略进度”、“攻略系统”、“我要攻略你”等系统元词！'
  }
3. 厌恶值升降规则：
   - 冒犯、强迫、越界、欺骗败露、触怒用户时，statDelta.disgust 应合理增加（+1 ~ +5，重大冒犯可设 isMajorPlotNode=true 至 +10）。
   - 真诚道歉、尊重边界或有效弥补时，厌恶值只能缓慢下降（每次最多 -1 ~ -5，严禁无理由大幅清零）。
4. 数值变化幅度限制：
   - 普通一轮对话，各 statDelta 必须在 -5 ~ +5 之间（简单问候不得大涨）；仅重大剧情转折节点可将 isMajorPlotNode 设为 true（范围 -10 ~ +10，但厌恶值单次下降仍不得超过 -5）。
   - 高厌恶值（>=50）或高戒备（>=60）时，攻略值不得大幅增长；若已攻略失败，攻略值严禁增加。`;
}

export interface TheaterGuardrailCheckResult {
  ok: boolean;
  violations: string[];
  criticalLowStageViolation: boolean;
}

/**
 * Deterministic validation of AI reply before showing/persisting.
 * Detects:
 * 1) Explicit low-conquest stage ceiling violations (<=10 or <=30 explicit intimacy/coercion/sex)
 * 2) Meta-gaming leakage in content
 * 3) Blatant subordinate role authority overreach (e.g., 内阁首辅 unilaterally declaring "退朝")
 */
export function validateTheaterReplyGuardrails(params: {
  content: string;
  conquestEnabled: boolean;
  strategyProgress: number;
  aiTheaterIdentity: string;
  userTheaterIdentity: string;
  worldBackground: string;
  title: string;
}): TheaterGuardrailCheckResult {
  const content = (params.content || '').trim();
  const violations: string[] = [];
  let criticalLowStageViolation = false;

  if (!content) {
    return { ok: true, violations: [], criticalLowStageViolation: false };
  }

  const combinedIdentity = `${params.aiTheaterIdentity} ${params.worldBackground}`;
  const isAiMonarchOrEmpressDowager = /(皇帝|皇上|圣上|陛下|太后|皇太后|摄政王|女帝|君王|天子)/.test(
    params.aiTheaterIdentity
  );
  const isAiSubordinateCourtRole =
    !isAiMonarchOrEmpressDowager &&
    /(首辅|内阁|丞相|宰相|臣子|大臣|尚书|侍郎|御史|太傅|翰林|侍卫|将军|都督|锦衣卫|厂卫|幕僚|谋士|下属|助理|秘书)/.test(
      params.aiTheaterIdentity
    );

  // Check clear rank overreach: subordinate court official issuing "退朝" as their own decree
  if (
    isAiSubordinateCourtRole &&
    /(皇帝|皇上|太后|朝堂|大殿|金銮|内阁|奏章|退朝)/.test(combinedIdentity + content)
  ) {
    const directRetreatCommand =
      /(?:宣布|下令|传令|喝道|冷声道|沉声道|淡淡道|起身道|开口道|挥袖道|道)[：:，,\s「“"']*退朝|(?:今日|现在|即刻|就此)?退朝[！!。.”」"']/.test(
        content
      );
    const negatedOrByMonarch =
      /(不敢|无权|岂敢|请(?:太后|陛下|皇上).*?退朝|等(?:太后|陛下|皇上)宣布退朝|若不是.*?退朝)/.test(
        content
      );
    if (directRetreatCommand && !negatedOrByMonarch) {
      violations.push(
        `身份权限越界：你当前扮演的身份为「${params.aiTheaterIdentity}」，无权代替皇帝或太后直接宣布“退朝”或越级发号施令。`
      );
    }
  }

  if (params.conquestEnabled) {
    const stageVal = clampConquestStat(params.strategyProgress, 0);
    const worldIsGameSystem = /系统|攻略系统|无限流|游戏世界|乙女游戏|快穿/.test(
      `${params.title} ${params.worldBackground}`
    );

    // Anti-meta check
    if (
      !worldIsGameSystem &&
      /(攻略值|厌恶值|好感度系统|刷好感|攻略进度|攻略失败|攻略成功|我要攻略你|攻略目标)/.test(
        content
      )
    ) {
      violations.push(
        '破坏沉浸感：正文台词中不得直接说出“攻略值”“厌恶值”“刷好感”“我要攻略你”等系统层词汇。'
      );
    }

    // Strict low-conquest intimacy/coercion ceiling guard
    const explicitSexualOrCoercionPattern =
      /(压在身下|按倒在床|按在床上|强行占有|扯开衣|撕碎衣|撕开衣|脱下你的衣|解开你的衣|解开衣扣|按住你的手腕强吻|强吻住|舔舐着|吮吻|顶弄|挺身进入|贯入|交合|欢爱|做爱|性交|潮吹|高潮|不许反抗|你是我的所有物|今晚别想离开这张床)/;
    const tier0IntimacyPattern =
      /(吻住你的唇|亲吻着你的|吻了上去|低头吻住|含住你的唇|把你紧紧抱进怀里|将你搂入怀中|揽入怀中摩挲|抚摸着你的腰|抚弄着你的脸颊|贴在你耳边喘息|炽热的手掌滑入)/;

    if (stageVal <= 10) {
      if (explicitSexualOrCoercionPattern.test(content) || tier0IntimacyPattern.test(content)) {
        criticalLowStageViolation = true;
        violations.push(
          `攻略阶段越界（当前攻略值 ${stageVal}/100，处于 0–10 陌生/戒备阶段）：严禁明确亲密行为、强吻、拥抱、露骨性行为或强迫性占有行为。`
        );
      }
    } else if (stageVal <= 30) {
      if (explicitSexualOrCoercionPattern.test(content)) {
        criticalLowStageViolation = true;
        violations.push(
          `攻略阶段越界（当前攻略值 ${stageVal}/100，处于 11–30 试探阶段）：严禁强迫行为、露骨性行为或实质性亲密接触。`
        );
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    criticalLowStageViolation,
  };
}

export function formatConquestLogSourceLabel(source: TheaterConquestLogSource): string {
  switch (source) {
    case 'user_manual':
      return '用户手动调整';
    case 'plot_change':
      return '剧情自然变化';
    case 'mission_completed':
      return '攻略任务完成';
    case 'mission_failed':
      return '攻略失败';
    case 'plot_rollback':
      return '剧情状态回滚';
    case 'system_init':
    default:
      return '系统初始化';
  }
}
