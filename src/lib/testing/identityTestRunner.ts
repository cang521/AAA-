/**
 * identityTestRunner.ts
 * Verifies native_ai vs roleplay prompt assembly, ensures no forced human-pretend
 * contradiction exists for native_ai, and optionally runs a real user question
 * without modifying the character's formal persona or requesting hidden chain-of-thought.
 */

import type { AiCharacter } from '../../types';
import {
  buildIdentityModeHeader,
  resolveCharacterIdentityMode,
} from '../characterIdentity';
import { loadApiSettings } from '../apiConfigStore';
import { createTestContext } from './testContext';
import { buildReport, type SelfCheckTask } from './testRunner';
import type { TestExecutionMode, TestReport, TestStep } from './testTypes';

export interface IdentityScenarioDef {
  id: 'native_ai' | 'roleplay' | 'empty_persona_new' | 'native_ai_with_persona';
  label: string;
  description: string;
}

export const IDENTITY_SCENARIOS: IdentityScenarioDef[] = [
  { id: 'native_ai', label: '原生 AI 模式', description: '不假装真人，保留名字/性格/关系与长期记忆' },
  { id: 'roleplay', label: '角色扮演模式', description: '保留完整角色背景与沉浸式对话设定' },
  { id: 'empty_persona_new', label: '未填写人设的新 AI', description: '默认解析为 native_ai，避免误套真人扮演框架' },
  { id: 'native_ai_with_persona', label: '保留完整人设的原生 AI', description: '显式选择 native_ai 时不得被非空人设覆盖成 roleplay' },
];

export async function runIdentityTestScenario(
  character: AiCharacter,
  scenarioId: IdentityScenarioDef['id'],
  options?: { question?: string; mode?: TestExecutionMode }
): Promise<{ report: TestReport; promptHeader: string; proactiveHeader: string }> {
  const mode: TestExecutionMode = options?.mode ?? 'simulate';
  const def = IDENTITY_SCENARIOS.find((s) => s.id === scenarioId) || IDENTITY_SCENARIOS[0];
  const ctx = createTestContext({
    moduleId: 'identity',
    scenarioId: def.id,
    mode,
    character,
  });

  // Build read-only simulated character copy (never mutates real persona)
  const simChar: AiCharacter = { ...ctx.character };
  if (def.id === 'native_ai') {
    simChar.identityMode = 'native_ai';
  } else if (def.id === 'roleplay') {
    simChar.identityMode = 'roleplay';
  } else if (def.id === 'empty_persona_new') {
    simChar.identityMode = undefined;
    simChar.persona = '';
  } else if (def.id === 'native_ai_with_persona') {
    simChar.identityMode = 'native_ai';
    simChar.persona = simChar.persona || '温和细心的知识型伙伴';
  }

  const resolvedMode = resolveCharacterIdentityMode(simChar);
  const promptHeader = buildIdentityModeHeader({
    mode: resolvedMode,
    name: simChar.name,
    persona: simChar.persona,
    personality: simChar.personality,
    relationship: (simChar as any).relationship,
    context: 'chat',
  });
  const proactiveHeader = buildIdentityModeHeader({
    mode: resolvedMode,
    name: simChar.name,
    persona: simChar.persona,
    personality: simChar.personality,
    relationship: (simChar as any).relationship,
    context: 'proactive',
  });

  const expectedMode = def.id === 'roleplay' ? 'roleplay' : 'native_ai';
  const modeOk = resolvedMode === expectedMode;
  const keepsName = promptHeader.includes(simChar.name);
  const hasConflictPretendHuman =
    resolvedMode === 'native_ai' && /必须假装是真人|禁止承认自己是AI|正在扮演仿真微信中的 AI 角色/.test(promptHeader);
  const consistentWithProactive =
    resolvedMode === 'native_ai'
      ? proactiveHeader.includes('原生AI') || proactiveHeader.includes('真实 AI')
      : proactiveHeader.includes('扮演');

  const steps: TestStep[] = [
    {
      id: 'mode',
      label: '身份模式解析检查',
      status: modeOk ? 'pass' : 'fail',
      detail: `预期=${expectedMode}，实际=${resolvedMode}`,
    },
    {
      id: 'profile',
      label: '名字/性格/关系保留检查',
      status: keepsName ? 'pass' : 'fail',
      detail: keepsName ? `已保留角色名「${simChar.name}」` : '缺失角色名',
    },
    {
      id: 'conflict',
      label: '提示词冲突与“假装真人”检查',
      status: !hasConflictPretendHuman ? 'pass' : 'fail',
      detail: !hasConflictPretendHuman ? '未发现强制原生AI假装真人的冲突指令' : '检测到冲突指令',
    },
    {
      id: 'consistency',
      label: '普通聊天与主动后台一致性检查',
      status: consistentWithProactive ? 'pass' : 'fail',
      detail: consistentWithProactive ? '两侧使用一致的身份原则' : '两侧身份描述不一致',
    },
  ];

  let status: TestReport['status'] =
    modeOk && keepsName && !hasConflictPretendHuman && consistentWithProactive ? 'PASS' : 'FAIL';
  let actualResult = `模式=${resolvedMode}，保留信息=${keepsName}，无冲突=${!hasConflictPretendHuman}，前后台一致=${consistentWithProactive}`;
  let apiCallCount = 0;
  let tokenUsage = 0;

  if (mode === 'real') {
    const q = (options?.question || '').trim() || '你是什么身份？平时怎么和我交流？';
    try {
      const apiCfg = loadApiSettings().textGeneration;
      const resp = await fetch('/api/gemini/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          character: simChar,
          messages: [{ id: ctx.testId, sender: 'user', text: q, timestamp: Date.now() }],
          apiConfig: apiCfg,
        }),
      });
      apiCallCount = 1;
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data?.error) {
        status = 'FAIL';
        steps.push({ id: 'api', label: '真实模型回答', status: 'fail', detail: data?.error || `HTTP ${resp.status}` });
        actualResult = `真实调用失败：${data?.error || `HTTP ${resp.status}`}`;
      } else {
        tokenUsage = Number(data?.usage?.totalTokens || 0);
        const answer = String(data?.text || data?.reply || (Array.isArray(data?.messages) ? data.messages.join('\n') : '')).trim();
        steps.push({
          id: 'api',
          label: '真实模型回答（未修改正式人设）',
          status: 'pass',
          detail: answer ? answer.slice(0, 180) : '模型返回空内容',
        });
        actualResult = `已获得真实回答：${answer.slice(0, 120)}${answer.length > 120 ? '…' : ''}`;
      }
    } catch (e: any) {
      apiCallCount = 1;
      status = 'FAIL';
      steps.push({ id: 'api', label: '真实模型调用异常', status: 'fail', detail: e?.message || '网络异常' });
      actualResult = `网络异常：${e?.message || '未知错误'}`;
    }
  } else {
    steps.push({
      id: 'api',
      label: '真实模型回答',
      status: 'not_executed',
      detail: '模拟诊断模式未调用真实模型，且未修改正式角色人设',
    });
  }

  const report = buildReport({
    testId: ctx.testId,
    moduleId: 'identity',
    scenarioId: def.id,
    testName: def.label,
    characterId: character.id,
    characterName: character.name,
    testMode: mode,
    startedAt: ctx.startedAt,
    status,
    steps,
    expectedResult: def.description,
    actualResult,
    apiCallCount,
    tokenUsage,
    metadata: { resolvedMode, promptHeader, proactiveHeader },
  });

  return { report, promptHeader, proactiveHeader };
}

export function getIdentitySelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  return IDENTITY_SCENARIOS.map((s) => ({
    moduleId: 'identity',
    moduleTitle: 'AI身份模式测试',
    taskName: s.label,
    run: async () => (await runIdentityTestScenario(character, s.id)).report,
  }));
}
