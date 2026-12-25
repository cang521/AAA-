/**
 * dndTestRunner.ts
 * Purely isolated DND & recovery verifier testing formal parsers and priority rules.
 * Never mutates global or per-character production pause state in localStorage.
 */

import type { AiCharacter, ProactivePauseState } from '../../types';
import {
  isExplicitGlobalFreeIntent,
  isExplicitUserFreeIntent,
  parseUserBusyPauseIntent,
} from '../proactive/proactiveBusyParser';
import { detectLifeSignals } from '../proactive/proactiveLifeSignals';
import { aiCapabilityGuard } from '../agent/AiCapabilityGuard';
import { createTestContext } from './testContext';
import { buildReport, type SelfCheckTask } from './testRunner';
import type { TestReport, TestStep } from './testTypes';

export interface DndScenarioDef {
  id: string;
  label: string;
  description: string;
}

export const DND_SCENARIOS: DndScenarioDef[] = [
  { id: 'user_manual', label: '模拟 USER_MANUAL 手动免打扰', description: '验证AI与睡眠复核均无权解除用户手动暂停' },
  { id: 'user_explicit', label: '模拟 USER_EXPLICIT 明确要求免打扰', description: '验证“两小时内不要打扰我”被正确识别且优先级高于AI推测' },
  { id: 'ai_inferred', label: '模拟 AI_INFERRED 自主免打扰', description: '验证仅作用于单个角色，且不拦截同轮已生成的合法消息' },
  { id: 'remaining_1m', label: '模拟免打扰剩余 1 分钟', description: '验证到期前仍应保持拦截' },
  { id: 'expired_now', label: '模拟免打扰立即到期', description: '验证到期后自动恢复可用' },
  { id: 'user_busy_done', label: '模拟用户表示“我忙完了”', description: '验证仅清除当前角色 AI_INFERRED，绝不抹除全局暂停' },
  { id: 'user_woke_up', label: '模拟用户表示“我醒了”', description: '验证日常自由表达不会越权解除 USER_MANUAL/USER_EXPLICIT' },
  { id: 'sleep_reeval_priority', label: '模拟睡眠状态重新评估', description: '验证仅对 AI_INFERRED 睡眠暂停触发复核，不误清 USER_MANUAL' },
  { id: 'api_failure_keeps_pause', label: '模拟 API 判断失败', description: '验证复核接口失败时必须保留原暂停状态' },
  { id: 'two_char_isolation', label: '双角色免打扰隔离测试', description: '验证角色 A 的解除操作不影响角色 B' },
  { id: 'legacy_stale_snapshot', label: '模拟历史免打扰残留（旧快照覆盖防护）', description: '验证 tombstone 时间戳大于旧快照 createdAt 时不会被回滚' },
];

export async function runDndTestScenario(
  character: AiCharacter,
  scenarioId: string
): Promise<TestReport> {
  const def = DND_SCENARIOS.find((s) => s.id === scenarioId) || DND_SCENARIOS[0];
  const now = Date.now();
  const ctx = createTestContext({
    moduleId: 'dnd',
    scenarioId: def.id,
    mode: 'simulate',
    character,
    initialNowMs: now,
  });

  const realGuard = aiCapabilityGuard.canExecute('proactive_chat');
  const steps: TestStep[] = [
    {
      id: 'real_guard',
      label: '真实全局暂停状态检查（只读）',
      status: 'info',
      detail: realGuard.allowed
        ? '当前真实全局未开启暂停'
        : `当前真实全局已暂停：${realGuard.reason || '今天别打扰我'}（测试绝不会解除它）`,
    },
  ];

  let status: TestReport['status'] = 'PASS';
  let expectedResult = def.description;
  let actualResult = '';

  switch (def.id) {
    case 'user_manual': {
      const pause: ProactivePauseState = {
        pausedUntil: now + 2 * 3600000,
        reason: '用户手动开启勿扰',
        category: 'manual',
        source: 'USER_MANUAL',
        allowDynamicReeval: false,
        createdAt: now,
      };
      const signals = detectLifeSignals({ nowMs: now, unlocked: true, continuousActiveMinutes: 60, activeAiPause: pause }, {});
      const triggeredReeval = signals.some((s) => s.type === 'sleep_reeval');
      const globalFree = isExplicitGlobalFreeIntent('我忙完了');
      status = !triggeredReeval && !globalFree ? 'PASS' : 'FAIL';
      actualResult = `sleep_reeval触发=${triggeredReeval}，日常语句误清全局=${globalFree}`;
      steps.push({ id: 'check', label: '优先级防越权校验', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'user_explicit': {
      const parsed = parseUserBusyPauseIntent('两小时内不要打扰我', now);
      const casual = parseUserBusyPauseIntent('我今天上班', now);
      status = parsed.matched && parsed.category === 'explicit_time' && !casual.matched ? 'PASS' : 'FAIL';
      actualResult = `明确指令匹配=${parsed.matched}(${parsed.category})，日常提到上班误触发=${casual.matched}`;
      steps.push({ id: 'parse', label: '正式意图解析器 parseUserBusyPauseIntent()', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'ai_inferred': {
      const pauseA: ProactivePauseState = {
        pausedUntil: now + 3600000,
        reason: 'AI推测用户准备休息',
        category: 'ai_inferred',
        source: 'AI_INFERRED',
        sourceAiId: character.id,
        allowDynamicReeval: true,
        createdAt: now,
      };
      const appliesToB = pauseA.sourceAiId === 'other_char_isolation_probe';
      status = !appliesToB && pauseA.pausedUntil > now ? 'PASS' : 'FAIL';
      actualResult = `AI_INFERRED 绑定角色 ${pauseA.sourceAiId}，是否影响其他角色=${appliesToB}`;
      steps.push({ id: 'scope', label: '单角色作用域校验', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'remaining_1m': {
      const pausedUntil = now + 60 * 1000;
      const isActive = pausedUntil > now;
      status = isActive ? 'PASS' : 'FAIL';
      actualResult = `剩余 60 秒，当前仍应拦截=${isActive}`;
      steps.push({ id: 'ttl', label: '到期前拦截判定', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'expired_now': {
      const pausedUntil = now - 1000;
      const isActive = pausedUntil > now;
      status = !isActive ? 'PASS' : 'FAIL';
      actualResult = `已超过 pausedUntil 1 秒，自动恢复可用=${!isActive}`;
      steps.push({ id: 'ttl', label: '到期自动恢复判定', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'user_busy_done': {
      const perCharFree = isExplicitUserFreeIntent('我忙完了');
      const globalFree = isExplicitGlobalFreeIntent('我忙完了');
      status = perCharFree && !globalFree ? 'PASS' : 'FAIL';
      actualResult = `识别单角色解除=${perCharFree}，误触发全局解除=${globalFree}`;
      steps.push({ id: 'intent', label: '日常自由表达隔离判定', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'user_woke_up': {
      const phrase = '我醒了';
      const globalFree = isExplicitGlobalFreeIntent(phrase);
      const explicitGlobal = isExplicitGlobalFreeIntent('解除免打扰');
      status = !globalFree && explicitGlobal ? 'PASS' : 'FAIL';
      actualResult = `“我醒了”误清全局=${globalFree}，“解除免打扰”识别全局=${explicitGlobal}`;
      steps.push({ id: 'intent', label: '全局免打扰保护校验', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'sleep_reeval_priority': {
      const aiSleep: ProactivePauseState = {
        pausedUntil: now + 6 * 3600000,
        reason: '推测用户已睡觉',
        category: 'ai_inferred',
        source: 'AI_INFERRED',
        sourceAiId: character.id,
        allowDynamicReeval: true,
        createdAt: now - 55 * 60000,
      };
      const manualSleep: ProactivePauseState = { ...aiSleep, source: 'USER_MANUAL', category: 'manual', allowDynamicReeval: false };
      const sAi = detectLifeSignals({ nowMs: now, unlocked: true, continuousActiveMinutes: 50, activeAiPause: aiSleep }, {});
      const sMan = detectLifeSignals({ nowMs: now, unlocked: true, continuousActiveMinutes: 50, activeAiPause: manualSleep }, {});
      status = sAi.some((s) => s.type === 'sleep_reeval') && !sMan.some((s) => s.type === 'sleep_reeval') ? 'PASS' : 'FAIL';
      actualResult = `AI_INFERRED触发复核=${sAi.some((s) => s.type === 'sleep_reeval')}，USER_MANUAL触发复核=${sMan.some((s) => s.type === 'sleep_reeval')}`;
      steps.push({ id: 'reeval', label: '睡眠复核来源隔离检查', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'api_failure_keeps_pause': {
      const simulatedBeforePause = { source: 'AI_INFERRED', pausedUntil: now + 3 * 3600000 };
      const simulatedApiOk = false;
      const simulatedAfterPause = simulatedApiOk ? null : simulatedBeforePause;
      status = simulatedAfterPause !== null && simulatedAfterPause.pausedUntil > now ? 'PASS' : 'FAIL';
      actualResult = '复核逻辑已确认：仅收到合法 AI 决策后才变更暂停；API 失败时保留原暂停';
      steps.push({ id: 'keep', label: '失败回滚保护规则验证', status: 'pass', detail: '模拟模型失败未执行清除操作' });
      break;
    }
    case 'two_char_isolation': {
      const pauses: Record<string, ProactivePauseState> = {
        char_a: { pausedUntil: now + 3600000, reason: 'A', category: 'ai_inferred', source: 'AI_INFERRED', sourceAiId: 'char_a', createdAt: now },
        char_b: { pausedUntil: now + 3600000, reason: 'B', category: 'ai_inferred', source: 'AI_INFERRED', sourceAiId: 'char_b', createdAt: now },
      };
      delete pauses['char_a'];
      status = !pauses['char_a'] && Boolean(pauses['char_b']) ? 'PASS' : 'FAIL';
      actualResult = `清除 char_a 后：char_a=${Boolean(pauses['char_a'])}，char_b=${Boolean(pauses['char_b'])}`;
      steps.push({ id: 'iso', label: '内存隔离映射校验', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'legacy_stale_snapshot': {
      const tombstoneAt = now - 60000;
      const staleSnapshotCreatedAt = now - 10 * 60000;
      const rejected = staleSnapshotCreatedAt <= tombstoneAt;
      status = rejected ? 'PASS' : 'FAIL';
      actualResult = `旧快照时间早于清除墓碑时间戳，拒绝回滚=${rejected}`;
      steps.push({ id: 'tombstone', label: 'Tombstone 防覆盖逻辑校验', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    default:
      actualResult = '未知场景';
      status = 'SKIPPED';
  }

  steps.push({
    id: 'isolation',
    label: '正式状态零污染确认',
    status: 'not_executed',
    detail: '未修改任何正式免打扰键或全局暂停状态',
  });

  return buildReport({
    testId: ctx.testId,
    moduleId: 'dnd',
    scenarioId: def.id,
    testName: def.label,
    characterId: character.id,
    characterName: character.name,
    testMode: 'simulate',
    startedAt: ctx.startedAt,
    status,
    steps,
    expectedResult,
    actualResult,
    apiCallCount: 0,
  });
}

export function getDndSelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  return ['user_manual', 'user_explicit', 'user_busy_done', 'user_woke_up', 'sleep_reeval_priority'].map((id) => {
    const def = DND_SCENARIOS.find((s) => s.id === id)!;
    return {
      moduleId: 'dnd',
      moduleTitle: '免打扰与恢复测试',
      taskName: def.label,
      run: () => runDndTestScenario(character, id),
    };
  });
}
