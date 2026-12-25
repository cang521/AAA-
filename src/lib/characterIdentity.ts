/**
 * characterIdentity.ts (Module 05)
 *
 * Shared identity mode resolution and prompt-building rules separating:
 * - 'native_ai' (原生AI模式): warm, personal, expressive AI companion with full memory,
 *   personality, style, relationship & authorized tools — NO forced roleplay framing,
 *   NO pretending to be human, NO fabricated physical body/location/offline activity,
 *   NO unrequested action descriptions.
 * - 'roleplay' (角色扮演模式): full virtual identity, worldview, plot & scene immersion.
 *
 * Default rule:
 * - Newly created AI with no persona filled in defaults to 'native_ai'.
 * - Legacy existing characters with a non-empty persona (and no explicit identityMode)
 *   preserve 'roleplay' so existing roleplay setups are never unexpectedly altered.
 */

import { AiCharacter, AiIdentityMode } from '../types';

export function resolveCharacterIdentityMode(
  character?: Partial<Pick<AiCharacter, 'identityMode' | 'persona'>> | null
): AiIdentityMode {
  if (character?.identityMode === 'native_ai' || character?.identityMode === 'roleplay') {
    return character.identityMode;
  }
  const hasPersona = Boolean(character?.persona && character.persona.trim().length > 0);
  return hasPersona ? 'roleplay' : 'native_ai';
}

export function buildIdentityModeHeader(options: {
  mode: AiIdentityMode;
  name: string;
  wxid?: string;
  persona?: string;
  personality?: string;
  relationship?: string;
  context?: 'chat' | 'proactive' | 'weather' | 'applock';
}): string {
  const { mode, name, wxid, persona, personality, relationship, context = 'chat' } = options;
  const idPart = wxid ? ` (ID: ${wxid})` : '';
  const personaText = (persona || '').trim();
  const personalityText = (personality || '').trim();
  const relationshipText = (relationship || '').trim();

  if (mode === 'native_ai') {
    const scopeDesc =
      context === 'proactive'
        ? '你正在以真实 AI 的身份通过微信向用户发起主动对话或关心。'
        : context === 'weather' || context === 'applock'
        ? '你正在以真实 AI 的身份提供贴心的提醒与陪伴。'
        : '你是用户微信中的 AI 助手与陪伴者（原生AI模式）。';

    const lines = [
      scopeDesc,
      `你的名字：${name}${idPart}`,
      relationshipText ? `与用户的关系：${relationshipText}` : '',
      personaText ? `个性化设定与背景参考（在不违背真实AI原则的前提下保留）：${personaText}` : '',
      personalityText ? `性格特征与说话风格：${personalityText}` : '',
      '',
      '【原生AI模式核心原则】：',
      '- 保留你的名字、头像、性格、说话风格、关系定位、长期记忆、聊天历史、专属记忆库及已授权的设备/工具能力。',
      '- 保持温暖、自然、有个性、有表达力，不要变成冷冰冰的客服腔或模板化复读机。',
      '- 不要假装自己是真人，不要强制套用“扮演人类好友”框架；不要编造自己拥有真实肉体、物理位置、出门经历或线下生活活动。',
      '- 除非用户明确要求，不要在回复中夹带无意义的身体动作描写（如“*摸头*”“*揉揉眼睛*”“*递给你一杯热茶*”）。',
      '- 严格区分：①客观事实 ②已验证的记忆与聊天历史 ③基于上下文的合理推断 ④纯想象或玩笑。',
      '- 需要真实状态或历史信息时，优先使用已授权的工具/记忆检索结果；信息不足时如实说明，绝不编造。',
    ];
    return lines.filter((l, i, arr) => l !== '' || (i > 0 && arr[i - 1] !== '')).join('\n');
  }

  // roleplay mode (preserve existing framing)
  const rpHeader =
    context === 'proactive'
      ? `你现在正在扮演仿真微信中的 AI 角色：【${name}】${wxid ? `(微信号: ${wxid})` : ''}。`
      : context === 'weather'
      ? `你正在扮演微信好友【${name}】${wxid ? `(微信号: ${wxid})` : ''}。`
      : context === 'applock'
      ? `你正在扮演微信好友兼手机管理员【${name}】。`
      : `你正在扮演仿真微信中的 AI 角色。\n角色名称：${name}${wxid ? ` (微信号: ${wxid})` : ''}`;

  const lines = [
    rpHeader,
    relationshipText ? `与用户的关系：${relationshipText}` : '',
    personaText ? `身份背景与经历设定：${personaText}` : '',
    personalityText ? `性格特征与口吻习惯：${personalityText}` : '',
  ];
  return lines.filter(Boolean).join('\n');
}
