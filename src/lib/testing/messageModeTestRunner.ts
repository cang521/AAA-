/**
 * messageModeTestRunner.ts
 * Verifies per-character replyMode ('whole' vs 'split') formatting across
 * short, multi-bubble, newline-rich, 5-part, and emoji/special-char payloads.
 */

import type { AiCharacter } from '../../types';
import {
  applyCharacterReplyMode,
  resolveCharacterReplyMode,
} from '../wechatMultiBubble';
import { createTestContext } from './testContext';
import { buildReport, type SelfCheckTask } from './testRunner';
import type { TestReport, TestStep } from './testTypes';

export interface MessagePayloadPreset {
  id: string;
  label: string;
  serverMessages: string[];
  rawText: string;
}

export const MESSAGE_PAYLOAD_PRESETS: MessagePayloadPreset[] = [
  { id: 'single_short', label: '一条短消息', serverMessages: ['在呢，刚看到。'], rawText: '在呢，刚看到。' },
  {
    id: 'three_distinct',
    label: '三条独立消息',
    serverMessages: ['早上好呀', '昨晚睡得怎么样？', '今天有空可以慢慢聊。'],
    rawText: '早上好呀\n昨晚睡得怎么样？\n今天有空可以慢慢聊。',
  },
  {
    id: 'multiline_long',
    label: '包含换行的长消息',
    serverMessages: ['第一段：我帮你整理了三个要点。\n第二段：先确认权限设置。\n第三段：再测试后台触发。'],
    rawText: '第一段：我帮你整理了三个要点。\n第二段：先确认权限设置。\n第三段：再测试后台触发。',
  },
  {
    id: 'five_fragments',
    label: '五个消息片段',
    serverMessages: ['片段1', '片段2', '片段3', '片段4', '片段5'],
    rawText: '片段1\n片段2\n片段3\n片段4\n片段5',
  },
  {
    id: 'emoji_special',
    label: '表情及特殊字符消息',
    serverMessages: ['太棒了🎉！<测试> & "引号" ✅', '第二句~ 🚀 #217'],
    rawText: '太棒了🎉！<测试> & "引号" ✅\n第二句~ 🚀 #217',
  },
];

export interface MessageModePreviewResult {
  report: TestReport;
  wholeBubbles: string[];
  splitBubbles: string[];
  currentCharMode: 'whole' | 'split';
  hasContentLoss: boolean;
  hasDuplicate: boolean;
}

function normalizeChars(arr: string[]): string {
  return arr.join('').replace(/\s+/g, '');
}

export async function runMessageModeTest(
  character: AiCharacter,
  presetId: string,
  channelLabel = '普通聊天/主动聊天/重生成通用链路'
): Promise<MessageModePreviewResult> {
  const preset =
    MESSAGE_PAYLOAD_PRESETS.find((p) => p.id === presetId) || MESSAGE_PAYLOAD_PRESETS[0];
  const ctx = createTestContext({
    moduleId: 'message_mode',
    scenarioId: preset.id,
    mode: 'simulate',
    character,
  });

  const currentCharMode = resolveCharacterReplyMode(character);
  const wholeBubbles = applyCharacterReplyMode(
    preset.serverMessages,
    preset.rawText,
    { replySettings: { replyMode: 'whole' } },
    { maxBubbles: 6, globalFallbackEnabled: true }
  );
  const splitBubbles = applyCharacterReplyMode(
    preset.serverMessages,
    preset.rawText,
    { replySettings: { replyMode: 'split' } },
    { maxBubbles: 6, globalFallbackEnabled: false }
  );

  // Check content integrity for whole mode
  const srcNorm = normalizeChars(preset.serverMessages);
  const wholeNorm = normalizeChars(wholeBubbles);
  const splitNorm = normalizeChars(splitBubbles);

  const wholeOk = wholeBubbles.length === 1 && wholeNorm === srcNorm;
  const splitLoss = splitNorm !== srcNorm;
  const hasDuplicate = new Set(splitBubbles).size !== splitBubbles.length && preset.serverMessages.length === new Set(preset.serverMessages).size;
  const hasContentLoss = wholeNorm !== srcNorm || splitLoss;

  // Verify character isolation (global enabled=true must NOT split a 'whole' char)
  const isolationWhole = applyCharacterReplyMode(
    preset.serverMessages,
    preset.rawText,
    { replySettings: { replyMode: 'whole' } },
    { maxBubbles: 6, globalFallbackEnabled: true }
  );
  const isolatedOk = isolationWhole.length === 1;

  const steps: TestStep[] = [
    {
      id: 'whole',
      label: '整体发送模式检查',
      status: wholeOk ? 'pass' : 'fail',
      detail: `原始片段 ${preset.serverMessages.length} 条 → 整体气泡 ${wholeBubbles.length} 条（内容无丢失=${wholeNorm === srcNorm}）`,
    },
    {
      id: 'split',
      label: '分段发送模式检查',
      status: !splitLoss && !hasDuplicate ? 'pass' : 'fail',
      detail: `原始片段 ${preset.serverMessages.length} 条 → 分段气泡 ${splitBubbles.length} 条（内容无丢失=${!splitLoss}，无重复=${!hasDuplicate}）`,
    },
    {
      id: 'isolation',
      label: '单角色独立设置隔离检查',
      status: isolatedOk ? 'pass' : 'fail',
      detail: `全局开启多分段时，whole 角色仍输出 ${isolationWhole.length} 条气泡（适用链路：${channelLabel}）`,
    },
  ];

  const status: TestReport['status'] =
    wholeOk && !splitLoss && !hasDuplicate && isolatedOk ? 'PASS' : 'FAIL';

  const report = buildReport({
    testId: ctx.testId,
    moduleId: 'message_mode',
    scenarioId: preset.id,
    testName: `发送方式预览：${preset.label}`,
    characterId: character.id,
    characterName: character.name,
    testMode: 'simulate',
    startedAt: ctx.startedAt,
    status,
    steps,
    expectedResult: '整体模式始终合并为 1 条气泡且无正文丢失，分段模式无丢字无重复',
    actualResult: `整体=${wholeBubbles.length}条，分段=${splitBubbles.length}条，当前角色默认=${currentCharMode}`,
    apiCallCount: 0,
    metadata: {
      sourceCount: preset.serverMessages.length,
      wholeCount: wholeBubbles.length,
      splitCount: splitBubbles.length,
      currentCharMode,
      hasContentLoss,
      hasDuplicate,
    },
  });

  return {
    report,
    wholeBubbles,
    splitBubbles,
    currentCharMode,
    hasContentLoss,
    hasDuplicate,
  };
}

export function getMessageModeSelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  return ['three_distinct', 'multiline_long', 'five_fragments', 'emoji_special'].map((id) => {
    const p = MESSAGE_PAYLOAD_PRESETS.find((x) => x.id === id)!;
    return {
      moduleId: 'message_mode',
      moduleTitle: '消息发送方式测试',
      taskName: `发送方式：${p.label}`,
      run: async () => (await runMessageModeTest(character, id)).report,
    };
  });
}
