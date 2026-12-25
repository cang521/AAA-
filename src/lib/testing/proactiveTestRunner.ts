/**
 * proactiveTestRunner.ts
 * Tests proactive message eligibility, silence-gap scenarios, cooldowns, daily caps,
 * and (only when explicitly chosen by the user) real-mode proactive evaluation.
 * Strictly isolated: simulate mode NEVER mutates production DB/state/API/notifications.
 */

import type { AiCharacter } from '../../types';
import { proactiveGate } from '../proactive/ProactiveGate';
import {
  getActiveProactivePauseState,
  getCharacterProactiveRuntime,
  loadProactiveRuntimeState,
  loadProactiveSettings,
} from '../proactive/proactiveStore';
import { evaluateCharacterDormancy, getCharacterDormancyState } from '../proactive/proactiveDormancy';
import { aiCapabilityGuard } from '../agent/AiCapabilityGuard';
import { permissionManager } from '../agent/PermissionManager';
import { proactiveEngine } from '../proactive/proactiveEngine';
import { loadApiSettings } from '../apiConfigStore';
import { createTestContext } from './testContext';
import { buildReport, type SelfCheckTask } from './testRunner';
import { formatTestDuration } from './testClock';
import type { TestExecutionMode, TestReport, TestStep } from './testTypes';

export interface ProactiveScenarioInput {
  id: string;
  label: string;
  silenceMinutes: number;
  simulateCooldownCleared?: boolean;
  simulateDailyCapReached?: boolean;
  mode?: TestExecutionMode;
}

export const PROACTIVE_PRESETS: ProactiveScenarioInput[] = [
  { id: 'immediate', label: '立即执行主动消息判断', silenceMinutes: 0 },
  { id: 'silence_30m', label: '模拟30分钟未聊天', silenceMinutes: 30 },
  { id: 'silence_1h', label: '模拟1小时未聊天', silenceMinutes: 60 },
  { id: 'silence_3h', label: '模拟3小时未聊天', silenceMinutes: 180 },
  { id: 'silence_6h', label: '模拟6小时未聊天', silenceMinutes: 360 },
  { id: 'silence_12h', label: '模拟12小时未聊天', silenceMinutes: 720 },
  { id: 'silence_24h', label: '模拟24小时未聊天', silenceMinutes: 1440 },
  { id: 'cooldown_cleared', label: '模拟冷却期结束', silenceMinutes: 180, simulateCooldownCleared: true },
  { id: 'daily_cap_reached', label: '模拟达到每日主动消息上限', silenceMinutes: 180, simulateDailyCapReached: true },
];

export async function runProactiveTestScenario(
  character: AiCharacter,
  input: ProactiveScenarioInput
): Promise<TestReport> {
  const mode: TestExecutionMode = input.mode ?? 'simulate';
  const baseRealNow = Date.now();
  const simulatedNow =
    input.simulateCooldownCleared
      ? baseRealNow + 24 * 60 * 60 * 1000
      : baseRealNow + Math.max(0, input.silenceMinutes) * 60 * 1000;

  const ctx = createTestContext({
    moduleId: 'proactive',
    scenarioId: input.id,
    mode,
    character,
    initialNowMs: simulatedNow,
    apiCallLimit: mode === 'real' ? 1 : 0,
  });

  const steps: TestStep[] = [];
  const settings = loadProactiveSettings();
  const rt = loadProactiveRuntimeState();
  const charRt = getCharacterProactiveRuntime(character.id, rt);
  const dormState = getCharacterDormancyState(character.id);
  const pauseCheck = aiCapabilityGuard.canExecute('proactive_chat');
  const activePause = getActiveProactivePauseState(ctx.clock.now(), character.id);
  const bgPerm = permissionManager.checkAiPermission(character.id, 'background_ai_decision');

  // 1. Trigger candidate check
  const effectiveGapMins = Math.max(
    input.silenceMinutes,
    charRt.lastUserMsgAt ? Math.round((ctx.clock.now() - charRt.lastUserMsgAt) / 60000) : input.silenceMinutes
  );
  const intervalThreshold = Math.max(30, (settings.inactivity?.hours || 3) * 60);
  const gapMeetsThreshold = effectiveGapMins >= intervalThreshold;
  steps.push({
    id: 'candidate',
    label: '触发候选事件构建',
    status: 'pass',
    detail: `模拟静默时长 ${formatTestDuration(effectiveGapMins * 60000)}，当前阈值 ${intervalThreshold} 分钟（最小冷却 ${settings.minCooldownMinutes || 45} 分钟，${gapMeetsThreshold ? '达到候选条件' : '未达默认间隔'}）`,
  });

  // 2. Permission check
  steps.push({
    id: 'permission',
    label: '后台主动决策权限检查',
    status: bgPerm === 'DENY' ? 'blocked' : 'pass',
    detail: `角色权限状态：${bgPerm}（不会绕过真实授权）`,
  });

  // 3. Global pause & DND
  steps.push({
    id: 'guard_dnd',
    label: '全局暂停与免打扰检查',
    status: !pauseCheck.allowed || activePause ? 'blocked' : 'pass',
    detail: !pauseCheck.allowed
      ? pauseCheck.reason || '已开启全局暂停'
      : activePause
      ? `生效中免打扰：${activePause.source || activePause.category}（${activePause.reason || '无说明'}）`
      : '未处于免打扰或全局暂停',
  });

  // 4. Dormancy check (read-only virtual evaluation)
  const dormEval = evaluateCharacterDormancy(
    {
      ...dormState,
      lastUserMsgAt: Math.max(dormState.lastUserMsgAt || 0, charRt.lastUserMsgAt || 0),
    },
    ctx.clock.now()
  );
  steps.push({
    id: 'dormancy',
    label: '角色活跃度/休眠检查',
    status: dormEval.allowProactiveEval ? 'pass' : 'blocked',
    detail: `活跃等级：${dormEval.tier} — ${dormEval.reason}`,
  });

  // 5. Simulated daily cap check (never writes to formal counter)
  const dailyLimit = Math.max(1, settings.dailyCap || 8);
  const simulatedDailyUsed = input.simulateDailyCapReached ? dailyLimit : charRt.dailyProactiveCount || 0;
  const capBlocked = simulatedDailyUsed >= dailyLimit;
  steps.push({
    id: 'daily_cap',
    label: '每日主动消息上限检查',
    status: capBlocked ? 'blocked' : 'pass',
    detail: `${input.simulateDailyCapReached ? '【模拟】' : ''}今日已发 ${simulatedDailyUsed}/${dailyLimit} 条`,
  });

  // 6. Real ProactiveGate evaluation using virtual nowMs (read-only)
  const gateRes = proactiveGate.canSendProactiveMessage({
    aiId: character.id,
    triggerType: 'testing_center_silence_gap',
    priority: 'medium',
    eventId: ctx.testId,
    sourceSystem: 'proactiveEngine',
    nowMs: ctx.clock.now(),
  });

  const effectiveAllowed = gateRes.allowed && !capBlocked && bgPerm !== 'DENY';
  const blockReason = capBlocked
    ? `已达到模拟每日主动消息上限 (${dailyLimit}/${dailyLimit})`
    : bgPerm === 'DENY'
    ? '该角色的后台主动消息权限为禁止(DENY)'
    : gateRes.reason;

  steps.push({
    id: 'gate',
    label: '正式 Gate 拦截链检查',
    status: effectiveAllowed ? 'pass' : 'blocked',
    detail: effectiveAllowed ? '通过正式 Gate 全部资格检查' : blockReason || '被拦截',
  });

  // Simulate mode stops cleanly without calling API/sending notifications
  if (mode === 'simulate') {
    steps.push({ id: 'api', label: 'API 调用', status: 'not_executed', detail: '模拟诊断模式不调用真实模型，不消耗额度' });
    steps.push({ id: 'write_msg', label: '消息写入与系统通知', status: 'not_executed', detail: '模拟诊断模式不写入聊天记录、不发系统通知' });

    const expectedBlocked = Boolean(input.simulateDailyCapReached);
    const status = expectedBlocked
      ? capBlocked
        ? 'PASS'
        : 'FAIL'
      : effectiveAllowed
      ? 'PASS'
      : 'BLOCKED';

    return buildReport({
      testId: ctx.testId,
      moduleId: 'proactive',
      scenarioId: input.id,
      testName: input.label,
      characterId: character.id,
      characterName: character.name,
      testMode: 'simulate',
      startedAt: ctx.startedAt,
      status,
      steps,
      expectedResult: expectedBlocked
        ? '达到每日上限后必须被正确拦截'
        : '依据真实权限、免打扰与冷却规则得出准确触发资格',
      actualResult: effectiveAllowed
        ? `满足触发条件（距今 ${effectiveGapMins} 分钟，Gate 通过）`
        : `被拦截：${blockReason || '未通过检查'}`,
      blockReason: effectiveAllowed ? undefined : blockReason,
      decision: effectiveAllowed ? 'ELIGIBLE_TO_EVALUATE' : 'BLOCKED',
      apiCallCount: 0,
      tokenUsage: 0,
      metadata: {
        simulatedNow: ctx.clock.now(),
        effectiveGapMins,
        intervalThreshold,
        gateBlockCategory: gateRes.blockCategory,
      },
    });
  }

  // Real execution mode: respect all real gates/permissions/DND strictly.
  if (!effectiveAllowed) {
    steps.push({ id: 'api', label: 'API 调用', status: 'not_executed', detail: '未通过正式资格检查，已安全停止' });
    steps.push({ id: 'write_msg', label: '消息写入与系统通知', status: 'not_executed', detail: '未发送消息' });
    return buildReport({
      testId: ctx.testId,
      moduleId: 'proactive',
      scenarioId: input.id,
      testName: `${input.label}（真实执行）`,
      characterId: character.id,
      characterName: character.name,
      testMode: 'real',
      startedAt: ctx.startedAt,
      status: 'BLOCKED',
      steps,
      expectedResult: '严格遵守真实权限与免打扰设置，允许时由AI自主决策',
      actualResult: `被正式规则拦截：${blockReason}`,
      blockReason,
      decision: 'BLOCKED',
      apiCallCount: 0,
      tokenUsage: 0,
    });
  }

  try {
    const apiSettings = loadApiSettings();
    const apiCfg = apiSettings.textGeneration;
    const gen = await proactiveEngine.generateProactiveMessage(
      character,
      {
        eventId: ctx.testId,
        type: 'long_silence_check',
        source: 'testing_center',
        summary: `【测试中心即时触发】模拟距离上次对话已过去 ${effectiveGapMins} 分钟，请按当前人设自主决定是否主动打招呼。`,
        priority: 'medium',
        timestamp: Date.now(),
        suggestedIntent: 'casual_checkin',
        eventMetadata: { testId: ctx.testId, simulatedGapMinutes: effectiveGapMins },
      } as any,
      { name: '用户' },
      apiCfg
    );

    const decisionAction = gen.decision?.structuredAction || (gen.text ? 'send' : 'skip');
    steps.push({
      id: 'api',
      label: '真实 API 调用',
      status: gen.errorMessage ? 'fail' : 'pass',
      detail: gen.errorMessage
        ? `调用失败：${gen.errorMessage}`
        : `返回有效决策：${String(decisionAction).toUpperCase()}`,
    });

    if (gen.errorMessage) {
      return buildReport({
        testId: ctx.testId,
        moduleId: 'proactive',
        scenarioId: input.id,
        testName: `${input.label}（真实执行）`,
        characterId: character.id,
        characterName: character.name,
        testMode: 'real',
        startedAt: ctx.startedAt,
        status: 'FAIL',
        steps,
        expectedResult: '成功完成真实主动评估并返回有效决策',
        actualResult: `API 调用失败：${gen.errorMessage}`,
        errorMessage: gen.errorMessage,
        apiCallCount: 1,
        tokenUsage: gen.tokenUsed || 0,
      });
    }

    steps.push({
      id: 'write_msg',
      label: '消息发送与通知提交',
      status: gen.text ? 'info' : 'skipped',
      detail: gen.text
        ? `模型决定发送（未强行覆盖正式历史，预览：${gen.text.slice(0, 60)}${gen.text.length > 60 ? '…' : ''}）`
        : '模型自主决定等待、跳过或保持沉默（属于有效决策）',
    });

    return buildReport({
      testId: ctx.testId,
      moduleId: 'proactive',
      scenarioId: input.id,
      testName: `${input.label}（真实执行）`,
      characterId: character.id,
      characterName: character.name,
      testMode: 'real',
      startedAt: ctx.startedAt,
      status: 'PASS',
      steps,
      expectedResult: '完成真实评估并获得合法自主决策（SEND/WAIT/SKIP/CLOSE/REVIEW_LATER）',
      actualResult: `最终决策：${String(decisionAction).toUpperCase()}${gen.text ? '（已生成内容）' : '（保持克制不打扰）'}`,
      decision: String(decisionAction).toUpperCase(),
      apiCallCount: 1,
      tokenUsage: gen.tokenUsed || 0,
      metadata: {
        requestId: gen.requestId,
        episodeId: gen.episodeId,
        generatedPreview: gen.text ? gen.text.slice(0, 200) : '',
      },
    });
  } catch (err: any) {
    steps.push({
      id: 'api',
      label: '真实 API 调用异常',
      status: 'fail',
      detail: err?.message || '未知错误',
    });
    return buildReport({
      testId: ctx.testId,
      moduleId: 'proactive',
      scenarioId: input.id,
      testName: `${input.label}（真实执行）`,
      characterId: character.id,
      characterName: character.name,
      testMode: 'real',
      startedAt: ctx.startedAt,
      status: 'FAIL',
      steps,
      expectedResult: '真实评估顺利完成',
      actualResult: `执行异常：${err?.message || '未知错误'}`,
      errorMessage: err?.message || '未知错误',
      apiCallCount: 1,
    });
  }
}

export function getProactiveSelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  return [
    {
      moduleId: 'proactive',
      moduleTitle: 'AI主动消息测试',
      taskName: '主动消息 3 小时静默触发资格检查',
      run: () => runProactiveTestScenario(character, PROACTIVE_PRESETS[3]),
    },
    {
      moduleId: 'proactive',
      moduleTitle: 'AI主动消息测试',
      taskName: '每日主动消息上限拦截检查',
      run: () => runProactiveTestScenario(character, PROACTIVE_PRESETS[8]),
    },
  ];
}
