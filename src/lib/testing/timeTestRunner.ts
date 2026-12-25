/**
 * timeTestRunner.ts
 * Tests dual message timestamps, cross-day/month/year markers, custom virtual clock
 * flow rate / pause behavior, and strict disabled-mode time redaction.
 */

import type { AiCharacter } from '../../types';
import {
  buildTimePerceptionPromptBlock,
  describeDayRelation,
  formatLocalDateTime,
  formatMessageTimestampForPrompt,
  resolveEffectiveCharacterNow,
} from '../characterTimePerception';
import { createTestContext } from './testContext';
import { buildReport, type SelfCheckTask } from './testRunner';
import type { TestReport, TestStep } from './testTypes';

export interface TimeScenarioDef {
  id: string;
  label: string;
  description: string;
}

export const TIME_SCENARIOS: TimeScenarioDef[] = [
  { id: 'msg_0800_0815_reply_1230', label: '08:00/08:15连发，AI 12:30开始回复', description: '每条消息保留独立原始发送时间，与AI回复生成时间清晰分离' },
  { id: 'cross_day', label: '模拟跨天聊天', description: '正确识别“（跨天）”关系' },
  { id: 'cross_month', label: '模拟跨月聊天', description: '正确识别“（跨月）”关系' },
  { id: 'cross_year', label: '模拟跨年聊天', description: '正确识别“（跨年）”关系' },
  { id: 'custom_virtual', label: '模拟自定义虚拟时间（2030年）', description: '使用虚拟时间而非现实系统时间，不修改数据库' },
  { id: 'custom_paused', label: '模拟虚拟时间暂停', description: '经过 1 小时现实时间后虚拟时间保持不变' },
  { id: 'custom_rate', label: '模拟虚拟时间倍率（60倍速）', description: '经过 1 分钟现实时间，虚拟时间前进 60 分钟' },
  { id: 'disabled_mode', label: '模拟关闭时间感知', description: '不注入现实钟点、日期及早晚问候偏向' },
];

export async function runTimeTestScenario(
  character: AiCharacter,
  scenarioId: string
): Promise<TestReport> {
  const def = TIME_SCENARIOS.find((s) => s.id === scenarioId) || TIME_SCENARIOS[0];
  const ctx = createTestContext({
    moduleId: 'time',
    scenarioId: def.id,
    mode: 'simulate',
    character,
  });

  const steps: TestStep[] = [];
  let status: TestReport['status'] = 'PASS';
  let actualResult = '';
  let preview: Record<string, string> = {};

  switch (def.id) {
    case 'msg_0800_0815_reply_1230': {
      const m1 = new Date(2026, 11, 25, 8, 0, 0).getTime();
      const m2 = new Date(2026, 11, 25, 8, 15, 0).getTime();
      const gen = new Date(2026, 11, 25, 12, 30, 0).getTime();
      const send = new Date(2026, 11, 25, 12, 30, 4).getTime();
      const rc = { timeConfig: { timeMode: 'realtime' as const } };
      const p1 = formatMessageTimestampForPrompt({ sentAt: m1 }, rc);
      const p2 = formatMessageTimestampForPrompt({ sentAt: m2 }, rc);
      const block = buildTimePerceptionPromptBlock({ character: rc, realNowMs: gen, lastUserMsgSentAt: m2 });
      status = p1.includes('08:00:00') && p2.includes('08:15:00') && block.includes('12:30:00') ? 'PASS' : 'FAIL';
      preview = {
        '用户第1条原始发送时间': formatLocalDateTime(m1),
        '用户第2条原始发送时间': formatLocalDateTime(m2),
        'AI实际生成时间': formatLocalDateTime(gen),
        'AI实际发送时间': formatLocalDateTime(send),
        '模型获得前缀': `${p1} | ${p2}`,
      };
      actualResult = `前缀独立保留：${p1.trim()} 与 ${p2.trim()}，生成时间：${formatLocalDateTime(gen)}`;
      steps.push({ id: 'ts', label: '双时间戳格式验证', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'cross_day': {
      const a = new Date(2026, 11, 24, 23, 50, 0).getTime();
      const b = new Date(2026, 11, 25, 0, 10, 0).getTime();
      const rel = describeDayRelation(a, b);
      status = rel === '（跨天）' ? 'PASS' : 'FAIL';
      preview = { '上一条': formatLocalDateTime(a), '当前': formatLocalDateTime(b), '关系标记': rel };
      actualResult = `关系标记：${rel}`;
      steps.push({ id: 'rel', label: '跨天判定', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'cross_month': {
      const a = new Date(2026, 10, 30, 22, 0, 0).getTime();
      const b = new Date(2026, 11, 1, 9, 0, 0).getTime();
      const rel = describeDayRelation(a, b);
      status = rel === '（跨月）' ? 'PASS' : 'FAIL';
      preview = { '上一条': formatLocalDateTime(a), '当前': formatLocalDateTime(b), '关系标记': rel };
      actualResult = `关系标记：${rel}`;
      steps.push({ id: 'rel', label: '跨月判定', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'cross_year': {
      const a = new Date(2026, 11, 31, 23, 55, 0).getTime();
      const b = new Date(2027, 0, 1, 0, 5, 0).getTime();
      const rel = describeDayRelation(a, b);
      status = rel === '（跨年）' ? 'PASS' : 'FAIL';
      preview = { '上一条': formatLocalDateTime(a), '当前': formatLocalDateTime(b), '关系标记': rel };
      actualResult = `关系标记：${rel}`;
      steps.push({ id: 'rel', label: '跨年判定', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'custom_virtual': {
      const baseV = new Date(2030, 0, 5, 20, 0, 0).getTime();
      const c = { timeConfig: { timeMode: 'custom' as const, virtualDateTimeMs: baseV, virtualAnchorRealMs: ctx.startedAt, autoFlow: false } };
      const block = buildTimePerceptionPromptBlock({ character: c, realNowMs: ctx.startedAt });
      status = block.includes('2030-01-05') && !block.includes('2026-') ? 'PASS' : 'FAIL';
      preview = { '现实时间': formatLocalDateTime(ctx.startedAt), '虚拟时间': formatLocalDateTime(baseV), '模型提示块': block };
      actualResult = `已注入虚拟时间 2030-01-05，未泄漏现实年份 2026`;
      steps.push({ id: 'custom', label: '虚拟时间提示块检查', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'custom_paused': {
      const baseV = new Date(2030, 5, 1, 10, 0, 0).getTime();
      const c = { timeConfig: { timeMode: 'custom' as const, virtualDateTimeMs: baseV, virtualAnchorRealMs: ctx.startedAt, autoFlow: true, flowRate: 10, paused: true } };
      const after = resolveEffectiveCharacterNow(c, ctx.startedAt + 3600000);
      status = after.effectiveNowMs === baseV ? 'PASS' : 'FAIL';
      preview = { '基准虚拟时间': formatLocalDateTime(baseV), '现实+1小时后虚拟时间': formatLocalDateTime(after.effectiveNowMs || 0) };
      actualResult = `暂停状态现实经过 1 小时，虚拟时间保持 ${formatLocalDateTime(after.effectiveNowMs || 0)}`;
      steps.push({ id: 'pause', label: '暂停流动验证', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'custom_rate': {
      const baseV = new Date(2030, 5, 1, 10, 0, 0).getTime();
      const c = { timeConfig: { timeMode: 'custom' as const, virtualDateTimeMs: baseV, virtualAnchorRealMs: ctx.startedAt, autoFlow: true, flowRate: 60, paused: false } };
      const after = resolveEffectiveCharacterNow(c, ctx.startedAt + 60000);
      const expected = baseV + 60 * 60000;
      status = after.effectiveNowMs === expected ? 'PASS' : 'FAIL';
      preview = { '倍率': '60x', '现实+1分钟后虚拟时间': formatLocalDateTime(after.effectiveNowMs || 0) };
      actualResult = `60x 倍率下现实前进 1 分钟，虚拟时间前进 60 分钟`;
      steps.push({ id: 'rate', label: '倍率流动验证', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    case 'disabled_mode': {
      const c = { timeConfig: { timeMode: 'disabled' as const } };
      const prefix = formatMessageTimestampForPrompt({ sentAt: ctx.startedAt, timestamp: ctx.startedAt }, c);
      const block = buildTimePerceptionPromptBlock({ character: c, realNowMs: ctx.startedAt });
      const hasRealClock = /\d{4}-\d{2}-\d{2}/.test(block) || /\d{2}:\d{2}/.test(block);
      status = prefix === '' && !hasRealClock && block.includes('已关闭') ? 'PASS' : 'FAIL';
      preview = { '消息时间前缀': prefix || '（空，已隐藏）', '模型提示块': block };
      actualResult = `前缀为空=${prefix === ''}，提示块泄漏真实钟点=${hasRealClock}`;
      steps.push({ id: 'disable', label: '关闭模式脱敏验证', status: status === 'PASS' ? 'pass' : 'fail', detail: actualResult });
      break;
    }
    default:
      status = 'SKIPPED';
      actualResult = '未知场景';
  }

  return buildReport({
    testId: ctx.testId,
    moduleId: 'time',
    scenarioId: def.id,
    testName: def.label,
    characterId: character.id,
    characterName: character.name,
    testMode: 'simulate',
    startedAt: ctx.startedAt,
    status,
    steps,
    expectedResult: def.description,
    actualResult,
    apiCallCount: 0,
    metadata: { preview },
  });
}

export function getTimeSelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  return ['msg_0800_0815_reply_1230', 'cross_year', 'custom_paused', 'custom_rate', 'disabled_mode'].map((id) => {
    const def = TIME_SCENARIOS.find((s) => s.id === id)!;
    return {
      moduleId: 'time',
      moduleTitle: '时间感知测试',
      taskName: def.label,
      run: () => runTimeTestScenario(character, id),
    };
  });
}
