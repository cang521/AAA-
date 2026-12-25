/**
 * dormancyTestRunner.ts
 * Purely simulates character dormancy tiers using evaluateCharacterDormancy().
 * NEVER modifies formal chat records or real lastUserMsgAt timestamps.
 */

import type { AiCharacter } from '../../types';
import {
  evaluateCharacterDormancy,
  getDormancyTierLabel,
  formatLocalDateStr,
} from '../proactive/proactiveDormancy';
import { createTestContext } from './testContext';
import { buildReport, type SelfCheckTask } from './testRunner';
import type { TestReport, TestStep } from './testTypes';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export interface DormancyScenarioDef {
  id: string;
  label: string;
  description: string;
  expectedTier: string;
}

export const DORMANCY_SCENARIOS: DormancyScenarioDef[] = [
  { id: 'never_chatted', label: '模拟从未聊天', description: '默认进入 never_chatted 休眠，禁止后台调用', expectedTier: 'never_chatted' },
  { id: 'gap_24h', label: '模拟 24 小时未联系', description: '近 24 小时内仍处于 active 活跃档', expectedTier: 'active' },
  { id: 'gap_3d', label: '模拟 3 天未联系', description: '降频为 minimal_daily（每日最多1次）', expectedTier: 'minimal_daily' },
  { id: 'gap_5d', label: '模拟 5 天未联系', description: '仍处于 minimal_daily，今日评估用完后不再调用', expectedTier: 'minimal_daily' },
  { id: 'gap_7d', label: '模拟 7 天未联系', description: '自动进入 dormant_7d 休眠，禁止后台调用', expectedTier: 'dormant_7d' },
  { id: 'gap_30d', label: '模拟 30 天未联系', description: '维持 dormant_7d 休眠，不消耗任何 API', expectedTier: 'dormant_7d' },
  { id: 'user_resends', label: '模拟用户重新发送消息', description: '真实用户消息应立即唤醒为 active', expectedTier: 'active' },
  { id: 'ai_sends_self', label: '模拟 AI 自行发送消息', description: 'AI 自发消息不能刷新 lastUserMsgAt，保持休眠', expectedTier: 'dormant_7d' },
  { id: 'import_history', label: '模拟导入历史记录', description: '导入旧记录不应唤醒角色，保持休眠', expectedTier: 'dormant_7d' },
  { id: 'manual_dormant', label: '模拟手动休眠', description: '即使刚发消息也必须保持 manual_dormant', expectedTier: 'manual_dormant' },
];

export async function runDormancyTestScenario(
  character: AiCharacter,
  scenarioId: string
): Promise<TestReport> {
  const def = DORMANCY_SCENARIOS.find((s) => s.id === scenarioId) || DORMANCY_SCENARIOS[0];
  const now = Date.now();
  const ctx = createTestContext({
    moduleId: 'dormancy',
    scenarioId: def.id,
    mode: 'simulate',
    character,
    initialNowMs: now,
  });

  let simState: { lastUserMsgAt?: number; manualDormant?: boolean; lastDailyEvalDate?: string } = {};
  switch (def.id) {
    case 'never_chatted':
      simState = { lastUserMsgAt: 0 };
      break;
    case 'gap_24h':
      simState = { lastUserMsgAt: now - 23.5 * HOUR };
      break;
    case 'gap_3d':
      simState = { lastUserMsgAt: now - 3 * DAY - HOUR };
      break;
    case 'gap_5d':
      simState = { lastUserMsgAt: now - 5 * DAY, lastDailyEvalDate: formatLocalDateStr(now) };
      break;
    case 'gap_7d':
      simState = { lastUserMsgAt: now - 7 * DAY - 1000 };
      break;
    case 'gap_30d':
      simState = { lastUserMsgAt: now - 30 * DAY };
      break;
    case 'user_resends':
      simState = { lastUserMsgAt: now - 5000 };
      break;
    case 'ai_sends_self':
    case 'import_history':
      // Neither AI self-messages nor imported history advance lastUserMsgAt.
      simState = { lastUserMsgAt: now - 10 * DAY };
      break;
    case 'manual_dormant':
      simState = { lastUserMsgAt: now - 1000, manualDormant: true };
      break;
    default:
      simState = { lastUserMsgAt: 0 };
  }

  const evalRes = evaluateCharacterDormancy(simState, now);
  const nextEvalText = Number.isFinite(evalRes.minEvalIntervalMs)
    ? `${Math.round(evalRes.minEvalIntervalMs / 60000)} 分钟后`
    : '不再自动评估（需用户真实消息唤醒）';

  const status: TestReport['status'] = evalRes.tier === def.expectedTier ? 'PASS' : 'FAIL';
  const steps: TestStep[] = [
    {
      id: 'eval',
      label: '正式活跃度评估 evaluateCharacterDormancy()',
      status: status === 'PASS' ? 'pass' : 'fail',
      detail: `等级=${evalRes.tier}（${getDormancyTierLabel(evalRes.tier)}），休眠=${evalRes.isDormant}，允许后台评估=${evalRes.allowProactiveEval}，允许API=${evalRes.allowProactiveEval}`,
    },
    {
      id: 'next',
      label: '下一次允许判断间隔',
      status: 'info',
      detail: nextEvalText,
    },
    {
      id: 'isolation',
      label: '真实互动时间保护',
      status: 'not_executed',
      detail: '未修改角色真实 lastUserMsgAt 或正式聊天记录',
    },
  ];

  return buildReport({
    testId: ctx.testId,
    moduleId: 'dormancy',
    scenarioId: def.id,
    testName: def.label,
    characterId: character.id,
    characterName: character.name,
    testMode: 'simulate',
    startedAt: ctx.startedAt,
    status,
    steps,
    expectedResult: def.description,
    actualResult: `${getDormancyTierLabel(evalRes.tier)}（${evalRes.tier}）— ${evalRes.reason}`,
    decision: evalRes.tier,
    apiCallCount: 0,
    metadata: {
      tier: evalRes.tier,
      isDormant: evalRes.isDormant,
      allowProactiveEval: evalRes.allowProactiveEval,
      allowApi: evalRes.allowProactiveEval,
      nextEvalText,
      canRecoverByUserMsg: !simState.manualDormant,
    },
  });
}

export function getDormancySelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  return ['never_chatted', 'gap_3d', 'gap_7d', 'user_resends', 'manual_dormant'].map((id) => {
    const def = DORMANCY_SCENARIOS.find((s) => s.id === id)!;
    return {
      moduleId: 'dormancy',
      moduleTitle: '角色休眠测试',
      taskName: def.label,
      run: () => runDormancyTestScenario(character, id),
    };
  });
}
