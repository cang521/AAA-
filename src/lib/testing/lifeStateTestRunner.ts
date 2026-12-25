/**
 * lifeStateTestRunner.ts
 * Simulates device life-state transitions and runs the formal detectLifeSignals()
 * pure detector without altering system time or reading unauthorized real apps.
 */

import type { AiCharacter } from '../../types';
import {
  detectLifeSignals,
  type LifeSignalType,
  type LocalActivitySnapshot,
} from '../proactive/proactiveLifeSignals';
import { permissionManager } from '../agent/PermissionManager';
import { createTestContext } from './testContext';
import { buildReport, type SelfCheckTask } from './testRunner';
import type { TestReport, TestStep } from './testTypes';

export interface LifeStateCustomInput {
  id: string;
  label: string;
  lockHours: number;
  unlockMinutes: number;
  hourOfDay: number;
  minuteOfDay?: number;
  screenOn: boolean;
  unlocked: boolean;
  continuousActiveMinutes: number;
  appCategory: 'game' | 'video' | 'social' | 'work' | 'other' | 'none';
  appDurationMinutes: number;
  previousAppCategory: 'game' | 'video' | 'social' | 'work' | 'other' | 'none';
  previousSessionMinutes?: number;
  hasAiSleepPause?: boolean;
  lastUserChatMinutesAgo?: number;
  expectedSignal?: LifeSignalType | 'none';
}

export const LIFE_STATE_PRESETS: LifeStateCustomInput[] = [
  {
    id: 'just_said_sleep',
    label: '用户刚刚表示准备睡觉',
    lockHours: 0,
    unlockMinutes: 0,
    hourOfDay: 23,
    screenOn: false,
    unlocked: false,
    continuousActiveMinutes: 0,
    appCategory: 'none',
    appDurationMinutes: 0,
    previousAppCategory: 'social',
    hasAiSleepPause: true,
    expectedSignal: 'none',
  },
  {
    id: 'sleep_active_30m',
    label: '表示睡觉后仍活跃30分钟',
    lockHours: 0,
    unlockMinutes: 30,
    hourOfDay: 23,
    minuteOfDay: 30,
    screenOn: true,
    unlocked: true,
    continuousActiveMinutes: 30,
    appCategory: 'video',
    appDurationMinutes: 30,
    previousAppCategory: 'social',
    hasAiSleepPause: true,
    expectedSignal: 'leisure_session_long',
  },
  {
    id: 'sleep_active_45m',
    label: '表示睡觉后仍活跃45分钟',
    lockHours: 0,
    unlockMinutes: 45,
    hourOfDay: 23,
    minuteOfDay: 45,
    screenOn: true,
    unlocked: true,
    continuousActiveMinutes: 45,
    appCategory: 'video',
    appDurationMinutes: 45,
    previousAppCategory: 'social',
    hasAiSleepPause: true,
    expectedSignal: 'sleep_reeval',
  },
  {
    id: 'sleep_active_60m',
    label: '表示睡觉后仍活跃60分钟',
    lockHours: 0,
    unlockMinutes: 60,
    hourOfDay: 0,
    minuteOfDay: 15,
    screenOn: true,
    unlocked: true,
    continuousActiveMinutes: 60,
    appCategory: 'social',
    appDurationMinutes: 60,
    previousAppCategory: 'social',
    hasAiSleepPause: true,
    expectedSignal: 'sleep_reeval',
  },
  {
    id: 'wake_up_7h',
    label: '夜间锁屏7小时后早晨解锁',
    lockHours: 7,
    unlockMinutes: 8,
    hourOfDay: 8,
    minuteOfDay: 15,
    screenOn: true,
    unlocked: true,
    continuousActiveMinutes: 8,
    appCategory: 'social',
    appDurationMinutes: 5,
    previousAppCategory: 'none',
    expectedSignal: 'possible_wake_up',
  },
  {
    id: 'unlock_active_5m',
    label: '解锁后持续活跃5分钟',
    lockHours: 6,
    unlockMinutes: 5,
    hourOfDay: 7,
    minuteOfDay: 40,
    screenOn: true,
    unlocked: true,
    continuousActiveMinutes: 5,
    appCategory: 'other',
    appDurationMinutes: 5,
    previousAppCategory: 'none',
    expectedSignal: 'possible_wake_up',
  },
  {
    id: 'brief_screen_on_locked',
    label: '短暂亮屏后再次锁屏',
    lockHours: 7,
    unlockMinutes: 0,
    hourOfDay: 8,
    minuteOfDay: 0,
    screenOn: true,
    unlocked: false,
    continuousActiveMinutes: 0,
    appCategory: 'none',
    appDurationMinutes: 0,
    previousAppCategory: 'none',
    expectedSignal: 'none',
  },
  {
    id: 'game_1h_ended',
    label: '游戏持续1小时后结束',
    lockHours: 0,
    unlockMinutes: 65,
    hourOfDay: 21,
    screenOn: true,
    unlocked: true,
    continuousActiveMinutes: 65,
    appCategory: 'social',
    appDurationMinutes: 3,
    previousAppCategory: 'game',
    previousSessionMinutes: 60,
    expectedSignal: 'game_or_leisure_ended',
  },
  {
    id: 'short_video_45m',
    label: '刷短视频45分钟',
    lockHours: 0,
    unlockMinutes: 45,
    hourOfDay: 20,
    screenOn: true,
    unlocked: true,
    continuousActiveMinutes: 45,
    appCategory: 'video',
    appDurationMinutes: 45,
    previousAppCategory: 'none',
    expectedSignal: 'leisure_session_long',
  },
  {
    id: 'xiaohongshu_long',
    label: '长时间使用小红书（社交/图文）',
    lockHours: 0,
    unlockMinutes: 50,
    hourOfDay: 19,
    screenOn: true,
    unlocked: true,
    continuousActiveMinutes: 50,
    appCategory: 'social',
    appDurationMinutes: 50,
    previousAppCategory: 'none',
    expectedSignal: 'leisure_session_long',
  },
  {
    id: 'working_or_studying',
    label: '正在工作或学习',
    lockHours: 0,
    unlockMinutes: 60,
    hourOfDay: 14,
    screenOn: true,
    unlocked: true,
    continuousActiveMinutes: 60,
    appCategory: 'work',
    appDurationMinutes: 60,
    previousAppCategory: 'none',
    expectedSignal: 'none',
  },
  {
    id: 'active_no_chat_gap',
    label: '长时间活跃但没有聊天',
    lockHours: 0,
    unlockMinutes: 120,
    hourOfDay: 16,
    screenOn: true,
    unlocked: true,
    continuousActiveMinutes: 120,
    appCategory: 'other',
    appDurationMinutes: 20,
    previousAppCategory: 'work',
    lastUserChatMinutesAgo: 300,
    expectedSignal: 'active_no_chat_gap',
  },
];

export async function runLifeStateTestScenario(
  character: AiCharacter,
  input: LifeStateCustomInput
): Promise<TestReport> {
  const baseDate = new Date();
  baseDate.setHours(input.hourOfDay, input.minuteOfDay ?? 0, 0, 0);
  const simNow = baseDate.getTime();

  const ctx = createTestContext({
    moduleId: 'life_state',
    scenarioId: input.id,
    mode: 'simulate',
    character,
    initialNowMs: simNow,
  });

  const steps: TestStep[] = [];
  const contextCarePerm = permissionManager.checkAiPermission(character.id, 'context_care');
  const appUsagePerm = permissionManager.checkAiPermission(character.id, 'app_awareness');

  steps.push({
    id: 'perm_boundary',
    label: '权限边界检查（不读取未授权真实应用）',
    status: appUsagePerm === 'DENY' ? 'info' : 'pass',
    detail: `context_care=${contextCarePerm}，app_awareness=${appUsagePerm}（模拟状态仅使用输入参数）`,
  });

  const snapshot: LocalActivitySnapshot = {
    nowMs: simNow,
    screenOn: input.screenOn,
    unlocked: input.unlocked,
    lastLockAt: input.lockHours > 0 ? simNow - input.lockHours * 3600000 : undefined,
    lastUnlockAt: input.unlocked ? simNow - input.unlockMinutes * 60000 : undefined,
    lastScreenOnAt: input.screenOn ? simNow - 10000 : undefined,
    lastScreenOffAt: !input.screenOn ? simNow - 5000 : undefined,
    continuousActiveMinutes: input.continuousActiveMinutes,
    currentAppPackage: input.appCategory !== 'none' ? `sim.category.${input.appCategory}` : undefined,
    currentAppCategory: input.appCategory,
    currentAppDurationMinutes: input.appDurationMinutes,
    previousAppPackage:
      input.previousAppCategory !== 'none' ? `sim.category.${input.previousAppCategory}` : undefined,
    previousAppCategory: input.previousAppCategory,
    previousSessionMinutes: input.previousSessionMinutes ?? 0,
    lastUserChatAt:
      input.lastUserChatMinutesAgo !== undefined
        ? simNow - input.lastUserChatMinutesAgo * 60000
        : simNow - 30 * 60000,
    activeAiPause: input.hasAiSleepPause
      ? {
          pausedUntil: simNow + 6 * 3600000,
          reason: 'AI推测用户准备睡觉休息',
          category: 'ai_inferred',
          source: 'AI_INFERRED',
          sourceAiId: character.id,
          allowDynamicReeval: true,
          createdAt: simNow - Math.max(5, input.continuousActiveMinutes) * 60000,
        }
      : null,
  };

  // Pass empty cooldownMapOverride so local cooldown storage is NEVER mutated.
  const signals = detectLifeSignals(snapshot, {});
  const detectedTypes = signals.map((s) => s.type);

  steps.push({
    id: 'detect',
    label: '正式生活事件识别 detectLifeSignals()',
    status: 'pass',
    detail:
      signals.length > 0
        ? `识别到 ${signals.length} 个事件：${signals.map((s) => `${s.type}(${s.summary})`).join('；')}`
        : '未触发生活事件（保持静默）',
  });

  steps.push({
    id: 'api',
    label: 'API 调用与真实记录变更',
    status: 'not_executed',
    detail: '模拟诊断模式未修改系统时间、未读取真实应用使用记录、未调用模型',
  });

  let status: TestReport['status'] = 'PASS';
  let expectedDesc = '准确输出设备状态对应生活信号，且未锁屏时不误判睡醒';
  if (input.expectedSignal === 'none') {
    expectedDesc = '不应误触发睡醒/睡眠复核信号';
    if (
      detectedTypes.includes('possible_wake_up') ||
      detectedTypes.includes('sleep_reeval')
    ) {
      status = 'FAIL';
    }
  } else if (input.expectedSignal) {
    expectedDesc = `应识别出信号：${input.expectedSignal}`;
    if (!detectedTypes.includes(input.expectedSignal)) {
      status = 'FAIL';
    }
  }

  return buildReport({
    testId: ctx.testId,
    moduleId: 'life_state',
    scenarioId: input.id,
    testName: input.label,
    characterId: character.id,
    characterName: character.name,
    testMode: 'simulate',
    startedAt: ctx.startedAt,
    status,
    steps,
    expectedResult: expectedDesc,
    actualResult:
      detectedTypes.length > 0
        ? `实际触发：${detectedTypes.join(', ')}`
        : '实际未触发任何信号',
    decision: detectedTypes.join(', ') || 'NO_SIGNAL',
    apiCallCount: 0,
    metadata: { signals, snapshot },
  });
}

export function getLifeStateSelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  const picks = [
    'sleep_active_45m',
    'wake_up_7h',
    'brief_screen_on_locked',
    'game_1h_ended',
    'short_video_45m',
  ];
  return LIFE_STATE_PRESETS.filter((p) => picks.includes(p.id)).map((p) => ({
    moduleId: 'life_state',
    moduleTitle: '生活状态感知测试',
    taskName: p.label,
    run: () => runLifeStateTestScenario(character, p),
  }));
}
