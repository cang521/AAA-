import type {
  AiCharacter,
  TheaterDrawResult,
  TheaterDrawRole,
  TheaterPreset,
  TheaterRole,
  TheaterSession,
} from '../../types';
import { normalizeConquestState } from './theaterConquest';

function deriveRoleName(explicitName: string | undefined, identity: string, fallback: string): string {
  const cleanExplicit = typeof explicitName === 'string' ? explicitName.trim() : '';
  if (cleanExplicit) return cleanExplicit;
  const cleanIdentity = typeof identity === 'string' ? identity.trim() : '';
  if (cleanIdentity) {
    const firstSegment = cleanIdentity.split(/[，,。；;：:\n]/)[0]?.trim();
    if (firstSegment && firstSegment.length <= 16) {
      return firstSegment;
    }
  }
  return fallback;
}

/**
 * 将现有预设（含旧版 userRole / aiRole 字段）无损转换为中立的“角色A / 角色B”抽签结构。
 * 旧字段仅作为角色A与角色B的数据来源，不代表固定用户/AI分配关系，也不做任何性别推断或过滤。
 */
export function createDrawResultFromPreset(preset: TheaterPreset): TheaterDrawResult {
  const roleAIdentity = preset.userRole?.identity || '';
  const roleBIdentity = preset.aiRole?.identity || '';

  const roleA: TheaterDrawRole = {
    name: deriveRoleName(preset.userRole?.name, roleAIdentity, '角色A'),
    description: roleAIdentity,
    secretTemplate: preset.userRole?.secretTemplate || '',
  };

  const roleB: TheaterDrawRole = {
    name: deriveRoleName(preset.aiRole?.name, roleBIdentity, '角色B'),
    description: roleBIdentity,
    secretTemplate: preset.aiRole?.secretTemplate || '',
  };

  return {
    presetId: preset.id,
    index: preset.index,
    title: preset.title,
    summary: preset.summary,
    background: preset.worldBackground || preset.summary || '',
    worldSetting: preset.worldBackground || '',
    initialScene: preset.initialScene || '',
    initialTime: preset.initialTime || '',
    initialLocation: preset.initialLocation || '',
    tags: Array.isArray(preset.tags) ? [...preset.tags] : [],
    category: preset.category,
    categoryName: preset.categoryName,
    roleA,
    roleB,
    userRoleKey: undefined,
  };
}

/**
 * 切换用户扮演选择（严格互斥：每次只保留 A 或 B 之一）。
 */
export function selectDrawUserRole(
  drawResult: TheaterDrawResult,
  userRoleKey: 'A' | 'B'
): TheaterDrawResult {
  return {
    ...drawResult,
    userRoleKey,
  };
}

/**
 * 根据用户最终选择的 userRoleKey 完成最终角色映射：
 * - userRoleKey === 'A' -> 用户=roleA，AI=roleB
 * - userRoleKey === 'B' -> 用户=roleB，AI=roleA
 * 不做任何性别判断或交换。
 */
export function resolveDrawnRoleAssignment(
  aiCharacter: AiCharacter,
  userNickname: string,
  drawResult: TheaterDrawResult
): {
  userRoleKey: 'A' | 'B';
  selectedUserConfig: TheaterDrawRole;
  selectedAiConfig: TheaterDrawRole;
  userRole: TheaterRole;
  aiRole: TheaterRole;
} {
  const userRoleKey = drawResult.userRoleKey;
  if (userRoleKey !== 'A' && userRoleKey !== 'B') {
    throw new Error('请先选择你扮演的角色（角色A 或 角色B）后再开局。');
  }

  const selectedUserConfig = userRoleKey === 'A' ? drawResult.roleA : drawResult.roleB;
  const selectedAiConfig = userRoleKey === 'A' ? drawResult.roleB : drawResult.roleA;

  const userDisplayRoleName =
    selectedUserConfig.name && selectedUserConfig.name !== '角色A' && selectedUserConfig.name !== '角色B'
      ? selectedUserConfig.name
      : userNickname || '你';

  const aiTheaterIdentity =
    selectedAiConfig.name &&
    selectedAiConfig.name !== '角色A' &&
    selectedAiConfig.name !== '角色B' &&
    !selectedAiConfig.description.startsWith(selectedAiConfig.name)
      ? `${selectedAiConfig.name}：${selectedAiConfig.description}`
      : selectedAiConfig.description;

  const userRole: TheaterRole = {
    id: 'user_main',
    name: userDisplayRoleName,
    avatar: '',
    gender: 'other',
    identity: selectedUserConfig.description,
    secret: selectedUserConfig.secretTemplate || '',
    description: selectedUserConfig.description,
  };

  const aiRole: TheaterRole = {
    id: aiCharacter.id,
    name: aiCharacter.name,
    avatar: aiCharacter.avatar,
    gender: 'other',
    identity: aiTheaterIdentity,
    secret: selectedAiConfig.secretTemplate || '',
    description: aiCharacter.persona,
  };

  return {
    userRoleKey,
    selectedUserConfig,
    selectedAiConfig,
    userRole,
    aiRole,
  };
}

/**
 * 构建抽签剧场的开局提示词，严格依据 userRoleKey 完成映射，
 * 明确写出用户扮演、AI扮演、剧场主题、背景设定、初始地点及严禁越权规则。
 */
export function buildDrawnScenarioPrompt(params: {
  aiCharacter: AiCharacter;
  drawResult: TheaterDrawResult;
  resolvedUserRole: TheaterRole;
  resolvedAiRole: TheaterRole;
  selectedUserConfig: TheaterDrawRole;
  selectedAiConfig: TheaterDrawRole;
  worldBookPrompt?: string;
}): string {
  const {
    aiCharacter,
    drawResult,
    resolvedUserRole,
    resolvedAiRole,
    selectedUserConfig,
    selectedAiConfig,
    worldBookPrompt = '',
  } = params;

  const backgroundText = drawResult.worldSetting || drawResult.background || drawResult.summary || '沉浸式双人剧场舞台';
  const initialLocationText = drawResult.initialLocation || '故事初始发生地';
  const initialTimeText = drawResult.initialTime || '暮色时分';
  const initialSceneText = drawResult.initialScene || '两人于此相遇，故事悄然拉开帷幕。';

  return `你正在主持名为「小剧场」的沉浸式双人互动角色扮演游戏。
请严格遵循以下最终确认的双方角色分配生成开局剧本设定与双盲秘密：

剧场主题：${drawResult.title}
背景设定：${backgroundText}
初始地点：${initialLocationText}
初始时间：${initialTimeText}
初始场景：${initialSceneText}

用户扮演：${resolvedUserRole.name}${selectedUserConfig.description && !resolvedUserRole.name.includes(selectedUserConfig.description) ? `（${selectedUserConfig.description}）` : ''}
- 用户角色秘密模板：${resolvedUserRole.secret || '由你结合角色与当前局面补全一条隐秘动机'}

AI扮演：${aiCharacter.name} 在本剧中饰演「${selectedAiConfig.name}」（${resolvedAiRole.identity}）
- AI原生性格口吻：${aiCharacter.persona || '生动沉浸、有独立主见'}
- AI角色秘密模板：${resolvedAiRole.secret || '由你结合角色与当前局面补全一条隐秘动机'}
${worldBookPrompt}
【严格角色扮演边界】：
1. 你（${aiCharacter.name}）本轮必须严格且仅扮演上述“AI扮演”的角色（${selectedAiConfig.name}），绝不能抢占或冒充“用户扮演”的角色（${resolvedUserRole.name}）。
2. 开场白（openingMessage）中不得替用户扮演的角色写出决定性台词、心理决定或自主行动，需给用户留出充分的交互空间。
3. 不得依据任何性别假设修改、互换或违背上述双方已确认的角色分配。

【生成任务】
请生成具有文学质感、戏剧张力与互动的开场。要求返回严格的纯 JSON 格式：
{
  "title": "${drawResult.title.replace(/"/g, '\\"')}",
  "worldBackground": "生动具体的世界观设定，展现时代氛围与双方所处的紧张局面（约100-200字）",
  "initialScene": "开场场景细腻描写（声效、光影、微表情、天气）",
  "currentTime": "${initialTimeText.replace(/"/g, '\\"')}",
  "currentLocation": "${initialLocationText.replace(/"/g, '\\"')}",
  "chapter": "第一章：命运的交汇",
  "userSecret": "用户扮演角色（${resolvedUserRole.name}）在此次剧情中的核心隐藏秘密或动机（50-100字）",
  "aiSecret": "AI扮演角色（${selectedAiConfig.name}）在此次剧情中的核心隐藏秘密或动机（50-100字）",
  "openingMessage": {
    "content": "AI所扮演角色（${selectedAiConfig.name}）的统一格式开场白：将（神态、动作、环境、氛围描写）放在全角括号（）内，与开场台词自然分段混排在同一个字符串中，不要替用户角色行动",
    "thoughts": "AI所扮演角色此时内心的隐秘思绪（对自己秘密的盘算或对用户的暗中观察）"
  }
}`;
}

/**
 * 统一解析剧场存档中的双方角色：
 * - 新版存档（含 userRoleKey / resolvedUserRole / resolvedAiRole）：原样恢复当时用户选择的角色分配，不重新随机或交换。
 * - 旧版存档（无 userRoleKey）：按旧版本原本的 session.userRole / session.aiRole 显示与继续，确保完全兼容。
 */
export function getResolvedSessionRoles(session: TheaterSession): {
  userRole: TheaterRole;
  aiRole: TheaterRole;
} {
  if (session.userRoleKey && session.resolvedUserRole && session.resolvedAiRole) {
    return {
      userRole: session.resolvedUserRole,
      aiRole: session.resolvedAiRole,
    };
  }

  if (session.userRoleKey && session.roleA && session.roleB) {
    const pickedUser = session.userRoleKey === 'A' ? session.roleA : session.roleB;
    const pickedAi = session.userRoleKey === 'A' ? session.roleB : session.roleA;
    return {
      userRole: {
        ...(session.userRole || { id: 'user_main', avatar: '', gender: 'other', secret: '' }),
        name: session.userRole?.name || pickedUser.name,
        identity: session.userRole?.identity || pickedUser.description,
        description: session.userRole?.description || pickedUser.description,
      },
      aiRole: {
        ...(session.aiRole || {
          id: session.selectedAiId || session.characterId,
          avatar: '',
          gender: 'other' as const,
          secret: '',
          description: '',
        }),
        name: session.aiRole?.name || pickedAi.name,
        identity: session.aiRole?.identity || pickedAi.description,
        description: session.aiRole?.description || pickedAi.description,
      },
    };
  }

  return {
    userRole: session.userRole,
    aiRole: session.aiRole,
  };
}

export function normalizeTheaterSession(session: TheaterSession): TheaterSession {
  const { userRole, aiRole } = getResolvedSessionRoles(session);
  return {
    ...session,
    characterId: session.selectedAiId || session.characterId,
    userRole,
    aiRole,
    conquestState: normalizeConquestState(session.conquestState),
  };
}
