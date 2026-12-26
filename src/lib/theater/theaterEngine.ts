import { parseTheaterReply, type TheaterReceipt } from './theaterReply';
import { captureSessionSnapshot } from './theaterHistory';
import {
  AiCharacter,
  TheaterPreset,
  TheaterRole,
  TheaterSession,
  TheaterMessage,
  TheaterDrawResult,
  TheaterConquestState,
} from '../../types';
import { BUILTIN_THEATER_PRESETS } from './theaterPresets';
import { getRecentDrawIdsFromDb, addRecentDrawIdToDb } from './theaterDb';
import { getApiConfigForEngine } from '../apiConfigStore';
import { apiFetch, ensureBackendReady } from '../localBackend';
import { loadWorldBooks } from '../storage';
import { evaluateWorldBookContext } from '../aiReply/contextEvaluator';
import {
  buildDrawnScenarioPrompt,
  createDrawResultFromPreset,
  getResolvedSessionRoles,
  resolveDrawnRoleAssignment,
} from './theaterDrawHelpers';
import { applyAiConquestOutcome, buildConquestPromptSection } from './theaterConquest';
import {
  buildLayeredTheaterContext,
  buildFullTheaterSummaryDigest,
} from './theaterMemory';

/**
 * 合并剧场动作与台词为统一气泡文本，确保括号内为动作神态描写、括号外为台词。
 */
export function buildUnifiedTheaterReplyText(
  content?: string,
  legacyText?: string,
  legacyAction?: string
): string {
  const direct = typeof content === 'string' ? content.trim() : '';
  if (direct) {
    return direct;
  }

  const textPart = typeof legacyText === 'string' ? legacyText.trim() : '';
  const actionRaw = typeof legacyAction === 'string' ? legacyAction.trim() : '';

  if (actionRaw && textPart) {
    if (textPart.includes(actionRaw)) return textPart;
    const stripped = actionRaw.replace(/^[（\(]+|[）\)]+$/g, '').trim();
    return stripped ? `（${stripped}）\n${textPart}` : textPart;
  }
  if (actionRaw) {
    const stripped = actionRaw.replace(/^[（\(]+|[）\)]+$/g, '').trim();
    return stripped ? `（${stripped}）` : '';
  }
  return textPart || '……';
}

/**
 * 官方抽签池只读取内置 70 条。
 * 用户自定义预设由“自定义剧场”独立管理，绝不静默混入随机抽签。
 */
export async function getAllAvailablePresets(): Promise<TheaterPreset[]> {
  return [...BUILTIN_THEATER_PRESETS];
}

/**
 * 严格检查 AI 角色与预设角色分配的性别兼容性
 */
export function validateGenderCompatibility(aiCharacter: AiCharacter, preset: TheaterPreset): boolean {
  const aiGender = (aiCharacter?.gender || '').toLowerCase();
  const aiIsFemale = aiGender === 'female' || aiGender === 'f' || aiGender === '女';
  const aiIsMale = aiGender === 'male' || aiGender === 'm' || aiGender === '男';

  const userRoleGender = preset.userRole?.gender?.toLowerCase() || 'any';
  const aiRoleGender = preset.aiRole?.gender?.toLowerCase() || 'any';
  const userRoleType = preset.userRole?.roleType || 'both';
  const aiRoleType = preset.aiRole?.roleType || 'both';

  if (userRoleType === 'both' && aiRoleType === 'both') {
    if (!aiIsFemale && !aiIsMale) return true;
    if (aiIsFemale) {
      return aiRoleGender === 'female' || userRoleGender === 'female' || aiRoleGender === 'any' || userRoleGender === 'any';
    }
    if (aiIsMale) {
      return aiRoleGender === 'male' || userRoleGender === 'male' || aiRoleGender === 'any' || userRoleGender === 'any';
    }
  }

  if (aiRoleType === 'ai') {
    if (aiRoleGender === 'female') return aiIsFemale;
    if (aiRoleGender === 'male') return aiIsMale;
    return true;
  }

  return true;
}

/**
 * 依据用户与AI角色属性自动双向匹配双方在小剧场中的具体身份与秘密
 */
export function resolveRoleAssignment(
  aiCharacter: AiCharacter,
  userNickname: string,
  preset: TheaterPreset,
  userGenderPreference?: string
): {
  userRole: TheaterRole;
  aiRole: TheaterRole;
} {
  const aiGender = (aiCharacter?.gender || '').toLowerCase();
  const aiIsFemale = aiGender === 'female' || aiGender === 'f' || aiGender === '女';
  const aiIsMale = aiGender === 'male' || aiGender === 'm' || aiGender === '男';

  const uRoleConfig = preset.userRole;
  const aRoleConfig = preset.aiRole;

  let assignedToAi = aRoleConfig;
  let assignedToUser = uRoleConfig;

  if (uRoleConfig.roleType === 'both' && aRoleConfig.roleType === 'both') {
    if (aiIsFemale && uRoleConfig.gender === 'female' && aRoleConfig.gender === 'male') {
      assignedToAi = uRoleConfig;
      assignedToUser = aRoleConfig;
    } else if (aiIsMale && uRoleConfig.gender === 'male' && aRoleConfig.gender === 'female') {
      assignedToAi = uRoleConfig;
      assignedToUser = aRoleConfig;
    }
  } else if (aRoleConfig.roleType === 'user' || uRoleConfig.roleType === 'ai') {
    assignedToAi = uRoleConfig;
    assignedToUser = aRoleConfig;
  }

  const userGender: 'male' | 'female' | 'other' =
    assignedToUser.gender === 'female' ? 'female' : assignedToUser.gender === 'male' ? 'male' : (userGenderPreference as any) || 'other';

  const aiGenderFinal: 'male' | 'female' | 'other' =
    assignedToAi.gender === 'female' ? 'female' : assignedToAi.gender === 'male' ? 'male' : aiIsFemale ? 'female' : aiIsMale ? 'male' : 'other';

  const userRole: TheaterRole = {
    id: 'user_main',
    name: assignedToUser.name || userNickname || '你',
    avatar: '',
    gender: userGender,
    identity: assignedToUser.identity,
    secret: '',
    description: assignedToUser.identity,
  };

  const aiRole: TheaterRole = {
    id: aiCharacter.id,
    name: aiCharacter.name,
    avatar: aiCharacter.avatar,
    gender: aiGenderFinal,
    identity: assignedToAi.identity,
    secret: '',
    description: aiCharacter.persona,
  };

  return { userRole, aiRole };
}

/**
 * 随机抽取剧场预设（不进行任何性别筛选或性别限制，仅避免近期重复）
 */
export async function getRandomTheaterPreset(
  _aiCharacter?: AiCharacter,
  _userGender?: string
): Promise<TheaterPreset> {
  const all = await getAllAvailablePresets();
  const recentIds = await getRecentDrawIdsFromDb();

  let pool = all.filter(p => !recentIds.includes(p.id));
  if (pool.length === 0) {
    pool = all;
  }

  const selected = pool[Math.floor(Math.random() * pool.length)];
  await addRecentDrawIdToDb(selected.id);
  return selected;
}

/**
 * 随机抽取抽签剧场结果
 */
export async function drawRandomTheaterResult(): Promise<{
  preset: TheaterPreset;
  drawResult: TheaterDrawResult;
}> {
  const preset = await getRandomTheaterPreset();
  return {
    preset,
    drawResult: createDrawResultFromPreset(preset),
  };
}

/**
 * 辅助：健壮的 JSON 提取与解析
 */
function cleanAndParseJson<T = any>(rawText: string, contextDescription: string): T {
  if (!rawText || !rawText.trim()) {
    throw new Error(`${contextDescription}：模型返回内容为空`);
  }

  let cleaned = rawText
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      cleaned = cleaned.substring(firstBrace, lastBrace + 1);
      cleaned = cleaned.replace(/,\s*([}\]])/g, '$1');
      try {
        return JSON.parse(cleaned);
      } catch (err2: any) {
        throw new Error(`${contextDescription}：返回格式解析失败（${err2.message || 'JSON格式有误'}）`);
      }
    }
    throw new Error(`${contextDescription}：未在模型返回中找到合法的JSON结构`);
  }
}

/**
 * 生成开局剧本（统一单气泡开场白）
 */
export async function generateInitialTheaterScenario(
  character: AiCharacter,
  preset: TheaterPreset,
  userNickname: string,
  userGender?: string,
  drawResult?: TheaterDrawResult
): Promise<{
  title: string;
  worldBackground: string;
  initialScene: string;
  currentTime: string;
  currentLocation: string;
  chapter: string;
  userRole: TheaterRole;
  aiRole: TheaterRole;
  openingMessage: TheaterMessage;
}> {
  const apiConfig = getApiConfigForEngine();
  const { textApiConfig } = apiConfig;

  await ensureBackendReady('theater-initial-scenario');

  let worldBookPrompt = '';
  try {
    const worldBooks = loadWorldBooks();
    const evalResult = evaluateWorldBookContext(character.id, preset.worldBackground + ' ' + preset.title, worldBooks);
    if (evalResult && evalResult.promptText) {
      worldBookPrompt = `\n【关联世界书背景】\n${evalResult.promptText}\n`;
    }
  } catch {}

  let userRole: TheaterRole;
  let aiRole: TheaterRole;
  let prompt: string;

  if (drawResult) {
    const resolved = resolveDrawnRoleAssignment(character, userNickname, drawResult);
    userRole = resolved.userRole;
    aiRole = resolved.aiRole;
    prompt = buildDrawnScenarioPrompt({
      aiCharacter: character,
      drawResult,
      resolvedUserRole: userRole,
      resolvedAiRole: aiRole,
      selectedUserConfig: resolved.selectedUserConfig,
      selectedAiConfig: resolved.selectedAiConfig,
      worldBookPrompt,
    });
  } else {
    const legacyResolved = resolveRoleAssignment(character, userNickname, preset, userGender);
    userRole = legacyResolved.userRole;
    aiRole = legacyResolved.aiRole;
    prompt = `你正在主持名为「小剧场」的沉浸式双人互动角色扮演游戏。
请根据以下预设、双方角色分配与人设，生成专属开局剧本设定。

【预设标题】${preset.title}
【预设分类】${preset.categoryName || preset.tags?.join('、') || '角色扮演'}
【预设世界背景】${preset.worldBackground}
【初始场景】${preset.initialScene}
【初始时间与地点】${preset.initialTime} · ${preset.initialLocation}

【用户角色分配】
- 名字：${userRole.name}
- 身份：${userRole.identity}
- 性别：${userRole.gender === 'female' ? '女' : userRole.gender === 'male' ? '男' : '自定义'}

【AI角色分配与性格】
- 名字：${character.name}
- 剧场身份：${aiRole.identity}
- 性别：${aiRole.gender === 'female' ? '女' : aiRole.gender === 'male' ? '男' : '自定义'}
- 原生性格口吻：${character.persona || '生动沉浸、有独立主见'}
${worldBookPrompt}
【生成任务】
请生成具有文学质感、戏剧张力与互动的开场。要求返回严格的纯 JSON 格式：
{
  "title": "完善后的剧场标题",
  "worldBackground": "生动具体的世界观设定，展现时代氛围与双方所处的紧张局面（约100-200字）",
  "initialScene": "开场场景细腻描写（声效、光影、微表情、天气）",
  "currentTime": "${preset.initialTime || '暮色时分'}",
  "currentLocation": "${preset.initialLocation || '隐秘之地'}",
  "chapter": "第一章：命运的交汇",
  "openingMessage": {
    "content": "AI角色的统一格式开场白：将（神态、动作、环境描写）包裹在全角括号（）内，与第一句开场台词自然分段混排在同一个字符串中",
    "thoughts": "AI角色此时符合当前关系与人设的内心思绪"
  }
}`;
  }

  let res: Response;
  try {
    res = await apiFetch('/api/gemini/theater-scenario', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        apiConfig,
        textApiConfig,
        theaterType: 'scenario',
      }),
    });
  } catch (netErr: any) {
    throw new Error(`网络连接失败或小剧场服务未响应：${netErr.message || '请检查网络连接'}`);
  }

  let data: any;
  try {
    data = await res.json();
  } catch {
    throw new Error(`服务响应格式异常 (HTTP ${res.status})，请重试`);
  }

  if (!res.ok || !data.ok) {
    const rawMsg = data?.errorMessage || data?.error || `生成剧本失败 (HTTP ${res.status})`;
    const buildTheaterErr = (msg: string) => {
      const finalMsg = data?.mayHaveBeenCharged
        ? `${msg}（请求已发送至上游，可能已产生扣费，如需重发请点击手动重试）`
        : msg;
      const err: any = new Error(finalMsg);
      err.statusCode = res.status;
      err.mayHaveBeenCharged = Boolean(data?.mayHaveBeenCharged);
      err.upstreamRequestSent = data?.upstreamRequestSent;
      err.protocol = data?.protocol;
      err.causeCode = data?.causeCode;
      err.requestId = data?.requestId;
      return err;
    };
    if (res.status === 401 || res.status === 403) {
      throw buildTheaterErr(`API 鉴权失败：${rawMsg}。请检查API密钥。`);
    }
    if (res.status === 429) {
      throw buildTheaterErr(`API 额度超限或触发频率限制(429)：${rawMsg}。请稍后重试。`);
    }
    throw buildTheaterErr(rawMsg);
  }

  const parsed = cleanAndParseJson(data.text, '开局剧本解析');

  const finalUserRole: TheaterRole = { ...userRole, secret: '' };
  const finalAiRole: TheaterRole = { ...aiRole, secret: '' };

  const unifiedOpeningText = buildUnifiedTheaterReplyText(
    parsed.openingMessage?.content,
    parsed.openingMessage?.text,
    parsed.openingMessage?.action || preset.initialScene || ''
  );

  const openingMsg: TheaterMessage = {
    id: 'msg_' + Date.now(),
    sender: 'ai',
    text: unifiedOpeningText || '（凝视着你，语气低沉）\n既然来了，便不必多言。',
    timestamp: Date.now(),
    thoughts: parsed.openingMessage?.thoughts || '',
  };

  return {
    title: parsed.title || preset.title,
    worldBackground: parsed.worldBackground || preset.worldBackground,
    initialScene: parsed.initialScene || preset.initialScene,
    currentTime: parsed.currentTime || preset.initialTime,
    currentLocation: parsed.currentLocation || preset.initialLocation,
    chapter: parsed.chapter || '第一章：命运的交汇',
    userRole: finalUserRole,
    aiRole: finalAiRole,
    openingMessage: openingMsg,
  };
}

/**
 * 互动对话生成（严格单次语言API请求：统一人格/场景/对话格式 + 可选攻略模式实时推理与数值变化）
 */
export async function sendTheaterChatMessage(
  session: TheaterSession,
  userMessageText: string,
  actionText?: string,
  character?: AiCharacter
): Promise<TheaterReceipt> {
  const apiConfig = getApiConfigForEngine();
  const { textApiConfig } = apiConfig;

  await ensureBackendReady('theater-chat');

  const { userRole: resolvedUserRole, aiRole: resolvedAiRole } = getResolvedSessionRoles(session);

  // 分层长线记忆上下文（突破固定最近60条限制：状态/伏笔 + 分段摘要 + 关键转折 + 早期关键词召回 + 近期双时间戳原文）
  const layeredContext = buildLayeredTheaterContext(session, userMessageText, {
    recentWindowSize: 28,
    maxBudgetChars: 16000,
  });
  const formattedHistory = layeredContext.formattedPrompt;

  const formattedUserInput = actionText && !userMessageText.includes(actionText)
    ? `（${actionText.replace(/^[（\(]+|[）\)]+$/g, '')}）\n${userMessageText}`
    : userMessageText;

  // 检索世界书与记忆
  let worldBookPrompt = '';
  try {
    const worldBooks = loadWorldBooks();
    const evalResult = evaluateWorldBookContext(session.characterId, formattedUserInput, worldBooks);
    if (evalResult && evalResult.promptText) {
      worldBookPrompt = `\n【当前场景关联世界书设定】\n${evalResult.promptText}\n`;
    }
  } catch {}

  const characterPersona = character?.persona || resolvedAiRole.description || '沉浸式角色扮演';
  const conquestEnabled = Boolean(session.conquestState?.enabled);
  const conquestPromptSection = conquestEnabled ? buildConquestPromptSection(session.conquestState) : '';

  const responseSchemaSection = conquestEnabled
    ? `4. 必须返回严格的纯 JSON 格式（content 中不要输出攻略数值或内部策略分析，所有剧情与台词自然融在 content 中）：
{
  "content": "（动作/神态/环境/配角反应）与台词自然混排在同一条消息里，支持换行分段",
  "thoughts": "AI角色此时内心没有说出口的思绪（可选）",
  "strategy": "AI本轮的内部攻略策略简述（不会直接显示在聊天气泡中）",
  "statDelta": {
    "strategyProgress": 0,
    "favor": 0,
    "trust": 0,
    "disgust": 0,
    "guard": 0
  },
  "statChangeReason": "本次数值变化的简短剧情原因",
  "isMajorPlotNode": false,
  "missionCompleted": false,
  "updatedLocation": "新地点（若无变更请留空字符串）",
  "updatedTime": "新时间（若无变更请留空字符串）",
  "updatedChapter": "新章节名（若无变更请留空字符串）"
}`
    : `3. "intimacyDelta"：整数，范围 -3 到 +3（好感增加 +1~+3，冒犯/冷淡 -1~-3，普通平缓 0）。
4. 若剧情发生地点移动、时间推移或进入新剧情高潮，更新相应字段，否则留空。
5. 必须返回严格的纯 JSON 格式：
{
  "content": "（动作/神态/环境/配角反应）与台词自然混排在同一条消息里，支持换行分段",
  "thoughts": "AI角色内心的真实独白与盘算",
  "updatedLocation": "新地点（若无变更请留空字符串）",
  "updatedTime": "新时间（若无变更请留空字符串）",
  "updatedChapter": "新章节名（若无变更请留空字符串）",
  "intimacyDelta": 1
}`;

  const prompt = `你正在参与名为「小剧场」的沉浸式双人互动角色扮演游戏。请完全融入角色，做出深度、生动且符合人设的回应。

【当前剧场标题】《${session.title}》
【世界观设定】${session.worldBackground}
【当前章节】${session.chapter}
【当前时间与地点】${session.currentTime} · ${session.currentLocation}
【当前亲密度】${session.intimacy}/100

【AI扮演的角色】
- 名字：${resolvedAiRole.name}
- 剧场身份：${resolvedAiRole.identity}
- 角色原本人设与说话风格：${characterPersona}

【用户扮演的角色】
- 名字：${resolvedUserRole.name}
- 身份：${resolvedUserRole.identity}
${worldBookPrompt}${conquestPromptSection ? `\n${conquestPromptSection}\n` : ''}
【分层长线剧情记忆（总消息${layeredContext.stats.totalMessages}条｜近期原文${layeredContext.stats.recentWindowCount}条｜早期召回${layeredContext.stats.olderKeywordHitCount}条）】
${formattedHistory}

【用户最新行动与发言】
用户(${resolvedUserRole.name}): ${formattedUserInput}

【回复格式与演绎要求】
1. 必须严格且仅扮演「${resolvedAiRole.name}」（${resolvedAiRole.identity}），绝对不能抢占用户扮演的角色（${resolvedUserRole.name}），也不能替用户描写决定性台词与行动。
2. 严格遵守优先级：角色原本人设 ＞ 当前剧本和世界观 ＞ 已发生剧情${conquestEnabled ? ' ＞ 攻略目标' : ''}。
3. 统一单条气泡格式要求（重要）：
   - 将动作、神态、情绪外显、环境氛围、必要配角反应包裹在中文全角括号（）中，角色台词写在括号外，按自然段混排在同一个 "content" 字段内。
   - 不要拆分成独立“动作框”和“台词框”。
   - 括号外只保留角色真实说出口的台词，括号内可自然穿插多段动作或环境描写，例如：
     （指尖无意识敲了两下桌面，抬眼看向你）
     你倒是比我想象中来得更早。
     （窗外雨声渐急，他起身将半开的木窗合拢一寸）
     坐吧，外面风冷。
${responseSchemaSection}`;

  let res: Response;
  try {
    res = await apiFetch('/api/gemini/theater-chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt,
        apiConfig,
        textApiConfig,
        theaterType: 'chat',
        conquestEnabled,
      }),
    });
  } catch (netErr: any) {
    throw new Error(`网络连接失败：${netErr.message || '请检查网络连接'}`);
  }

  let data: any;
  try {
    data = await res.json();
  } catch {
    throw new Error(`服务响应异常 (HTTP ${res.status})，无法读取回应`);
  }

  if (!res.ok || !data.ok) {
    const rawMsg = data?.errorMessage || data?.error || `对话生成失败 (HTTP ${res.status})`;
    const buildTheaterErr = (msg: string) => {
      const finalMsg = data?.mayHaveBeenCharged
        ? `${msg}（请求已发送至上游，可能已产生扣费，如需重发请点击手动重试）`
        : msg;
      const err: any = new Error(finalMsg);
      err.statusCode = res.status;
      err.mayHaveBeenCharged = Boolean(data?.mayHaveBeenCharged);
      err.upstreamRequestSent = data?.upstreamRequestSent;
      err.protocol = data?.protocol;
      err.causeCode = data?.causeCode;
      err.requestId = data?.requestId;
      return err;
    };
    if (res.status === 401 || res.status === 403) {
      throw buildTheaterErr(`API 鉴权失败：${rawMsg}。请检查API密钥配置。`);
    }
    if (res.status === 429) {
      throw buildTheaterErr(`请求超限或触发速率限制(429)：${rawMsg}。请稍后重试。`);
    }
    throw buildTheaterErr(rawMsg);
  }

  return {
    raw: typeof data.text === 'string' ? data.text : '',
    finishReason: typeof data.finishReason === 'string' ? data.finishReason : undefined,
    receivedAt: Date.now(),
  };
}

// Local-only: both fresh responses and persisted recovery attempts use this path.
export function resolveTheaterTurn(session: TheaterSession, receipt: TheaterReceipt, formattedUserInput: string) {
  const parsed = parseTheaterReply(receipt);
  const id = 'msg_' + receipt.receivedAt + '_' + Math.random().toString(36).slice(2,8);
  const before = captureSessionSnapshot(session);
  let conquestDelta: Partial<import('../../types').TheaterConquestStats> | undefined;

  const unifiedContent = buildUnifiedTheaterReplyText(
    parsed.content,
    parsed.text,
    parsed.action
  );

  let intimacyDelta = 0;
  if (typeof parsed.intimacyDelta === 'number') {
    intimacyDelta = Math.max(-3, Math.min(3, Math.round(parsed.intimacyDelta)));
  }

  let updatedConquestState: TheaterConquestState | undefined = session.conquestState;
  let newlyCompletedMission = false;
  let newlyFailedMission = false;

  if (session.conquestState?.enabled && !parsed.notice && parsed.statDelta) {
    const outcome = applyAiConquestOutcome(session.conquestState, {
      messageId: id,
      rawStatDelta: parsed.statDelta,
      strategy: parsed.strategy,
      reason: parsed.statChangeReason,
      isMajorPlotNode: Boolean(parsed.isMajorPlotNode),
      modelMissionCompleted: Boolean(parsed.missionCompleted),
      userMessageText: formattedUserInput,
    });
    conquestDelta = outcome.actualDelta;
    updatedConquestState = outcome.nextState;
    newlyCompletedMission = outcome.newlyCompletedMission;
    newlyFailedMission = outcome.newlyFailedMission;
  }

  const next: TheaterSession = {
    ...session,
    currentTime: parsed.updatedTime || session.currentTime,
    currentLocation: parsed.updatedLocation || session.currentLocation,
    chapter: parsed.updatedChapter || session.chapter,
    intimacy: Math.min(100, Math.max(0, session.intimacy + intimacyDelta)),
    conquestState: updatedConquestState,
    lastError: undefined,
    updatedAt: Date.now(),
  };
  const change = (before: string, after: string) => before === after ? undefined : {before, after};
  const replyMsg: TheaterMessage = {
    id, sender: 'ai', text: unifiedContent, timestamp: receipt.receivedAt,
    storyTime: next.currentTime, storyLocation: next.currentLocation, chapter: next.chapter,
    thoughts: parsed.thoughts, recoveryNotice: parsed.notice,
    stateBefore: before, stateAfter: captureSessionSnapshot(next),
    stateDelta: {
      intimacyDelta: next.intimacy - session.intimacy, conquestDelta,
      strategyBefore: session.conquestState?.currentStrategy,
      strategyAfter: updatedConquestState?.currentStrategy,
      locationDelta: change(session.currentLocation, next.currentLocation),
      timeDelta: change(session.currentTime, next.currentTime),
      chapterDelta: change(session.chapter, next.chapter),
      missionCompletedTriggered: newlyCompletedMission, missionFailedTriggered: newlyFailedMission,
    },
  };
  next.messages = [...session.messages, replyMsg];
  return { next, newlyCompletedMission, newlyFailedMission };
}

/**
 * 生成完结回忆录（返回显式成败状态，基于全历史分段摘要，不再仅取最后25条）
 */
export async function generateTheaterMemoirSummaryResult(
  session: TheaterSession
): Promise<{ ok: boolean; summary: string; errorMessage?: string }> {
  const { userRole, aiRole } = getResolvedSessionRoles(session);
  const apiConfig = getApiConfigForEngine();
  const { textApiConfig } = apiConfig;

  const fullDigest = buildFullTheaterSummaryDigest(session);

  const summaryPrompt = `请为以下「小剧场」角色扮演游戏会话生成一段完整、细腻真挚且覆盖开头/中段转折/结局的“结局回忆录”（200-400字），回顾用户(${userRole.name})与AI角色(${aiRole.name})在这场虚构共游冒险中的完整脉络、关键选择与最终羁绊：
【剧场标题】${session.title}
【世界观】${session.worldBackground}
【最终亲密度】${session.intimacy}/100
【全流程剧情脉络回顾】
${fullDigest}

请直接返回纯文本摘要，不需要JSON，也不要截断重要早期转折。`;

  try {
    await ensureBackendReady('theater-memoir');
    const res = await apiFetch('/api/gemini/theater-chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        prompt: summaryPrompt,
        apiConfig,
        textApiConfig,
        theaterType: 'memoir',
      }),
    });
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok && data?.text) {
      return { ok: true, summary: data.text.trim() };
    }
    return {
      ok: false,
      summary: '',
      errorMessage: data?.errorMessage || data?.error || `生成总结失败 (HTTP ${res.status})`,
    };
  } catch (err: any) {
    return {
      ok: false,
      summary: '',
      errorMessage: err?.message || '网络连接失败，未能生成剧场总结',
    };
  }
}

export async function generateTheaterMemoirSummary(session: TheaterSession): Promise<string> {
  const result = await generateTheaterMemoirSummaryResult(session);
  if (result.ok && result.summary) return result.summary;
  return `在这场名为《${session.title}》的虚构共游旅程（共${session.messages?.length || 0}条记录）中，${
    getResolvedSessionRoles(session).userRole.name
  }与${getResolvedSessionRoles(session).aiRole.name}经历了从初遇到结局的波折与考验。`;
}

