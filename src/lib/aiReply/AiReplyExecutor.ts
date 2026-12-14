import { AiCharacter, ChatMessage, UserProfile, AiPermissions, WorldBook, Memo } from '../../types';
import { getRecentChatMessages, getMessagesByIds, saveChatMessage, replaceChatMessagesTurn } from '../chatDb';
import {
  getRecentEpisodeForNormalReply,
  loadProactiveSettings,
  applyAiTemporaryPause,
  applyUserTemporaryPause,
  clearTemporaryPause,
} from '../proactive/proactiveStore';
import { buildAiSelfProactiveContext } from '../proactive/proactiveActivityContext';
import { isExplicitUserFreeIntent, parseUserBusyPauseIntent } from '../proactive/proactiveBusyParser';
import { getAiArchiveConfig } from '../chatArchiveDb';
import { createRun } from '../agent/AgentExecutionStore';
import { validateReadCall, TOOL_REGISTRY, type ReadCall } from '../agent/ToolRegistry';
import { systemNativeService } from '../systemNativeService';
import { deviceContextManager, AiGatedDeviceContext } from '../agent/DeviceContextManager';
import { permissionManager } from '../agent/PermissionManager';
import { aiCapabilityGuard } from '../agent/AiCapabilityGuard';
import { screenViewPipeline } from '../agent/ScreenViewPipeline';
import { navigationExecutor, NavigationTarget } from '../agent/NavigationExecutor';
import { deviceService } from '../deviceService';
import { apiFetch } from '../localBackend';
import {
  getCompactActiveLifeEventsForPrompt,
  applyLifeStatePatchFromReply,
} from '../lifeState/lifeStateStore';
import { applyMemoryOperationsFromReply } from '../memoryExtractor';
import { NativeNotificationService } from '../NativeNotificationService';
import { sanitizeReplyText } from '../thinkCleaner';
import {
  splitMessageIntoSentenceBubbles,
  calculateTypingDelay,
  getMultiBubbleConfig,
} from '../wechatMultiBubble';
import { loadFromStorage, loadCharacters, loadApiConfig } from '../storage';
import {
  evaluateWeatherContext,
  evaluateMenstrualContext,
  evaluateWorldBookContext,
} from './contextEvaluator';
import { AiReplyTask, AiReplyTaskStatus } from './AiReplyTaskStore';
import {
  awaitPendingRecognitionsForMessages,
  buildCurrentTurnImageContext,
  generateImageForMessage,
} from '../image/imageCapabilitiesService';
import { applyOverlengthContextProtection, STANDARD_CONTEXT_LIMIT } from '../contextWindow';
import { needsHistory, retrieveUnifiedMemories } from '../UnifiedMemoryRetriever';
import { serializeForwardBundleForAi } from '../forward/forwardBundleService';
import {
  buildGroupToPrivateTransitionPromptBlock,
  markCrossChannelAiRepliedInPrivate,
  markCrossChannelUserReplied,
} from '../crossChannel/crossChannelStore';
import { buildRecentInnerThoughts, sanitizeUnifiedTextField } from './turnMetaHelpers';

const nativeNotificationService = NativeNotificationService.getInstance();

export function evaluateMemoryNeeds(
  userText: string,
  searchMode: 'off' | 'auto' | 'deep',
  recentMessages: ChatMessage[],
): { shouldRecallChatHistory: boolean; shouldRecallVault: boolean } {
  const trimmed = userText.trim();
  if (!trimmed) {
    return { shouldRecallChatHistory: false, shouldRecallVault: false };
  }

  // 1. Check for casual short phrases & continuous chit-chat
  const isShortGreeting =
    /^(在吗|早|早安|晚安|嗯|嗯嗯|好的|好|哈哈|哈哈哈|收到|对|是的|拜拜|再见|666|okk?|hi|hello|hey|yo|\?|？|！|!|我困了|好累|刚吃完|在干嘛|笑死|好吧|然后呢|去哪|好呀)$/i.test(
      trimmed,
    );
  if (trimmed.length <= 6 && isShortGreeting) {
    return { shouldRecallChatHistory: false, shouldRecallVault: false };
  }

  // 2. Extract key topic tokens and check if they are ALREADY present in context window
  const keywords = trimmed
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  const contextText = recentMessages
    .slice(-20)
    .map((m) => m.text || '')
    .join('\n');
  const isCoveredInContext =
    keywords.length > 0 && keywords.some((kw) => kw.length >= 2 && contextText.includes(kw));

  // 3. Chat History Retrieval
  let shouldRecallChatHistory = false;
  if (searchMode !== 'off') {
    const hasHistoryIntent = needsHistory(trimmed) || /当初|那时|那会儿|想念/.test(trimmed);

    if (searchMode === 'auto') {
      if (hasHistoryIntent && !isCoveredInContext) {
        shouldRecallChatHistory = true;
      } else if (trimmed.length > 30 && !isCoveredInContext) {
        shouldRecallChatHistory = true;
      }
    } else if (searchMode === 'deep') {
      if (!isCoveredInContext && (hasHistoryIntent || trimmed.length > 12)) {
        shouldRecallChatHistory = true;
      }
    }
  }

  // 4. AI Memory Vault Retrieval (Independent of searchMode === 'off')
  let shouldRecallVault = false;
  const hasVaultIntent =
    /(设定|背景|档案|记忆库|资料|文件|世界观|剧本|人设|故事|秘密|能力|职业|小说|大纲|自述|身世)/i.test(
      trimmed,
    );
  if (hasVaultIntent && !isCoveredInContext) {
    shouldRecallVault = true;
  }

  return { shouldRecallChatHistory, shouldRecallVault };
}

export async function executeAiReplyTask(
  task: AiReplyTask,
  onStatusChange?: (status: AiReplyTaskStatus) => Promise<void>,
): Promise<void> {
  if (onStatusChange) await onStatusChange('preparing');

  const characters = loadCharacters();
  const activeCharacter = characters.find((c) => c.id === task.characterId);
  if (!activeCharacter) {
    throw new Error(`Character ${task.characterId} not found`);
  }

  const userProfile = loadFromStorage<UserProfile | null>('phone_user_profile', null);
  const permissions = loadFromStorage<AiPermissions | null>('phone_ai_permissions', null);
  const apiConfig = loadApiConfig();
  const worldBooks = loadFromStorage<WorldBook[]>('phone_world_books', []);
  const memos = loadFromStorage<Memo[]>('phone_memos', []);

  // Archive & Search Config
  const archiveConfig = await getAiArchiveConfig(activeCharacter.id).catch(() => ({
    searchMode: 'auto' as const,
    contextMessageCount: 100,
  }));
  const searchMode = archiveConfig.searchMode || 'auto';
  const configuredMaxSearchable =
    typeof activeCharacter.maxSearchableMessages === 'number' && activeCharacter.maxSearchableMessages >= 30
      ? activeCharacter.maxSearchableMessages
      : typeof archiveConfig.contextMessageCount === 'number' && archiveConfig.contextMessageCount >= 30
        ? archiveConfig.contextMessageCount
        : 100;

  // Recent History excluding current turn
  const currentTurnMsgIdSet = new Set(task.currentTurnMessageIds || []);
  let conversationHistory: ChatMessage[];
  if (task.conversationHistoryOverride && Array.isArray(task.conversationHistoryOverride)) {
    conversationHistory = task.conversationHistoryOverride;
  } else {
    const rawHistory = await getRecentChatMessages(
      activeCharacter.id,
      Math.min(100, configuredMaxSearchable),
    ).catch(() => []);
    conversationHistory = rawHistory.filter((msg) => !currentTurnMsgIdSet.has(msg.id));
  }

  // If this is a reroll task, make sure the old AI messages being replaced are also excluded from prompt context
  const replaceIdSet = new Set(task.replaceMessageIds || []);
  if (replaceIdSet.size > 0) {
    conversationHistory = conversationHistory.filter((msg) => !replaceIdSet.has(msg.id));
  }

  // Ensure any proactive message chain from the active or recently-answered episode remains visible
  // to the normal AI reply so AI clearly knows what proactive message the user is replying to.
  if (!task.conversationHistoryOverride) {
    try {
      const recentEpisode = getRecentEpisodeForNormalReply(activeCharacter.id);
      if (recentEpisode && recentEpisode.proactiveMessageIds.length > 0) {
        const existingIds = new Set(conversationHistory.map((m) => m.id));
        const missingIds = recentEpisode.proactiveMessageIds.filter(
          (id) => !existingIds.has(id) && !currentTurnMsgIdSet.has(id) && !replaceIdSet.has(id),
        );
        if (missingIds.length > 0) {
          const extraMsgs = await getMessagesByIds(activeCharacter.id, missingIds);
          if (extraMsgs.length > 0) {
            conversationHistory = [...conversationHistory, ...extraMsgs].sort(
              (a, b) => (a.timestamp || 0) - (b.timestamp || 0),
            );
          }
        }
      }
    } catch (e) {
      console.warn('[AiReplyExecutor] Failed to merge episode proactive messages:', e);
    }
  }

  // Evaluate memory needs
  const { shouldRecallChatHistory, shouldRecallVault } = evaluateMemoryNeeds(
    task.combinedUserText,
    searchMode,
    conversationHistory,
  );

  const isAiPaused = aiCapabilityGuard.isPaused();

  const { run, track, request } = createRun(activeCharacter.id, task.id);
  const canUseTools = () => !isAiPaused && !aiCapabilityGuard.isPaused() && !task.isReroll;
  const recall = async (call?: ReadCall) => {
    const name =
      call?.name === 'history_search' || call?.name === 'memory_recall' ? call.name : 'auto_recall';
    const result = await track(
      name,
      name === 'auto_recall' ? '系统正在检索相关记忆…' : '正在' + TOOL_REGISTRY[name] + '…',
      () =>
        retrieveUnifiedMemories({
          character: activeCharacter,
          userText: call ? call.query : task.combinedUserText,
          maxSearchableMessages: configuredMaxSearchable,
          excludeIds: new Set([...currentTurnMsgIdSet, ...replaceIdSet]),
          only: name === 'auto_recall' ? undefined : name === 'history_search' ? 'history' : 'memory',
          from: call?.from,
          to: call?.to,
          sender: call?.sender,
        }),
      (r) => ({
        metrics: r.metrics,
        state: r.metrics.errors.length
          ? '部分来源查询失败'
          : r.metrics.matched
            ? '命中 ' + r.metrics.matched + ' 组，选取 ' + r.metrics.returned + ' 组'
            : '未找到相关记录',
      }),
    );
    return result.formattedPromptBlock;
  };
  const environmentAllowed = () =>
    permissionManager.checkAiPermission(activeCharacter.id, 'time_weather') === 'ALLOW';
  const [weatherInfo, menstrualInfo, deviceContextForAi] = await Promise.all([
    isAiPaused || !environmentAllowed()
      ? Promise.resolve(null)
      : evaluateWeatherContext(activeCharacter.id, task.combinedUserText, permissions),
    isAiPaused
      ? Promise.resolve(null)
      : evaluateMenstrualContext(activeCharacter.id, task.combinedUserText, permissions),
    isAiPaused
      ? Promise.resolve<AiGatedDeviceContext>({ aiId: activeCharacter.id })
      : deviceContextManager
          .getContextForAi(activeCharacter.id)
          .catch((): AiGatedDeviceContext => ({ aiId: activeCharacter.id })),
  ]);

  const autoRecall =
    canUseTools() &&
    searchMode !== 'off' &&
    (needsHistory(task.combinedUserText) || shouldRecallChatHistory || shouldRecallVault);
  const combinedRecalledMemories = autoRecall ? await recall() : '';

  const worldBookEval = isAiPaused
    ? null
    : evaluateWorldBookContext(activeCharacter.id, task.combinedUserText, worldBooks, permissions);

  const devicesSummary =
    !isAiPaused && permissions?.deviceAccess?.viewStatus !== false
      ? deviceService.getSanitizedDevicesSummary(permissions)
      : undefined;

  // Wait for any in-flight image recognition on the current turn's user messages
  // to eliminate race conditions between image upload and AI reply generation.
  if (task.currentTurnMessageIds && task.currentTurnMessageIds.length > 0) {
    await awaitPendingRecognitionsForMessages(task.currentTurnMessageIds);
  }
  const freshCurrentTurnUserMsgs =
    task.currentTurnMessageIds && task.currentTurnMessageIds.length > 0
      ? await getMessagesByIds(activeCharacter.id, task.currentTurnMessageIds).catch(
          () => task.userMessages || [],
        )
      : task.userMessages || [];

  const resolvedCurrentImageAnalysis =
    buildCurrentTurnImageContext(freshCurrentTurnUserMsgs) || task.currentImageAnalysis;

  const effectiveUserMessage =
    task.combinedUserText && task.combinedUserText.trim()
      ? task.combinedUserText
      : resolvedCurrentImageAnalysis
        ? '[用户发送了图片]'
        : '';

  // Strip heavy data:image/* Base64 payloads from historical conversation messages
  // while preserving semantic image metadata and serializing forward_bundle items
  const lightConversationHistory = conversationHistory.map(({ execution, ...m }) => {
    const base =
      m.imageUrl && m.imageUrl.startsWith('data:image/') ? { ...m, imageUrl: undefined } : { ...m };
    if (base.proactiveMeta?.trace) {
      const { trace, ...metadata } = base.proactiveMeta;
      base.proactiveMeta = metadata;
    }
    if (base.type === 'forward_bundle' || base.messageType === 'forward_bundle' || base.forwardBundle) {
      return {
        ...base,
        text: serializeForwardBundleForAi(base.forwardBundle),
      };
    }
    return base;
  });

  // Apply unified window + over-length protection
  const effectiveMaxWindow = Math.min(STANDARD_CONTEXT_LIMIT, Math.max(30, configuredMaxSearchable));
  const contextProtection = applyOverlengthContextProtection<ChatMessage>({
    messages: lightConversationHistory,
    maxRawLimit: effectiveMaxWindow,
    formatForEstimate: (m) => ({
      timestamp: m.timestamp,
      senderName: m.sender === 'user' ? userProfile?.name || '用户' : activeCharacter.name,
      text: m.text || (m.imageDescription ? `[图片:${m.imageDescription}]` : ''),
    }),
    cloneWithTruncatedText: (m, truncatedText) => ({
      ...m,
      text: truncatedText,
    }),
  });

  const recentInnerThoughts = buildRecentInnerThoughts(contextProtection.rawMessages, activeCharacter.id, 10);

  if (effectiveUserMessage && !task.isReroll) {
    markCrossChannelUserReplied(activeCharacter.id, effectiveUserMessage);
  }
  const crossChannelTransitionContext = isAiPaused
    ? undefined
    : buildGroupToPrivateTransitionPromptBlock(activeCharacter.id);

  const sentSnapshotMemories = Array.isArray(activeCharacter.memories) ? [...activeCharacter.memories] : [];
  const includeMemoryExtraction = !isAiPaused && activeCharacter.autoExtractMemoryEnabled !== false;
  const proactiveSettings = loadProactiveSettings();
  const includeLifeStateExtraction =
    !isAiPaused &&
    proactiveSettings.lifeState?.enabled !== false &&
    proactiveSettings.lifeState?.autoExtractFromChat !== false;
  const compactActiveLifeEvents = getCompactActiveLifeEventsForPrompt(activeCharacter.id, 5);
  const memosAllowed = !isAiPaused && Boolean(permissions?.appAccess?.memosData);
  const compactMemosSummary =
    memosAllowed && memos.length > 0
      ? memos
          .slice(0, 12)
          .map((m) => `- ${m.title}: ${String(m.content || '').slice(0, 120)}`)
          .join('\n')
      : undefined;

  const proactiveActivityContext = buildAiSelfProactiveContext(activeCharacter.id);
  const aiPermissionContext = permissionManager.buildAiPermissionPromptContext(activeCharacter.id);
  const screenViewCheck = isAiPaused
    ? {
        allowed: false,
        requiresAsk: false,
        blockedReason: '用户已开启「今天别打扰我」，所有 AI 系统能力已暂停',
        errorCode: 'PAUSED_BY_USER' as const,
        cooldownRemainingSeconds: 0,
      }
    : screenViewPipeline.getPermissionStatusForAi(activeCharacter.id, {
        isAutonomous: true,
      });
  const navCapability = isAiPaused
    ? {
        allowed: false,
        level: 'DENY' as const,
        blockedReason: '用户已开启「今天别打扰我」，页面与应用跳转已暂停',
      }
    : navigationExecutor.getPermissionSummaryForAi(activeCharacter.id);
  const currentSystemTime = systemNativeService.getRealSystemTime().summaryString;
  const effectivePermissionsForRequest =
    isAiPaused && permissions
      ? {
          ...permissions,
          appAccess: {
            ...permissions.appAccess,
            weatherData: false,
            menstrualData: false,
            memosData: false,
          },
          realDevice: {
            ...permissions.realDevice,
            batterySense: false,
            geolocation: false,
            vibration: false,
          },
          deviceAccess: {
            ...permissions.deviceAccess,
            viewStatus: false,
            discoverDevices: false,
            connectDevice: false,
            controlDevice: false,
          },
        }
      : permissions;

  const baseChatPayload = {
    character: activeCharacter,
    userMessage: effectiveUserMessage,
    currentTurnMessageIds: task.currentTurnMessageIds,
    currentImageAnalysis: resolvedCurrentImageAnalysis,
    conversationHistory: contextProtection.rawMessages,
    recentInnerThoughts: recentInnerThoughts.length > 0 ? recentInnerThoughts : undefined,
    earlierContextSummary: contextProtection.earlierSummaryText || undefined,
    contextMetrics: contextProtection.metrics,
    crossChannelTransitionContext,
    proactiveActivityContext: proactiveActivityContext || undefined,
    aiPermissionContext: aiPermissionContext || undefined,
    navigationCapability: navCapability,
    recalledMemoriesSummary: combinedRecalledMemories || undefined,
    userProfile,
    systemTime: currentSystemTime,
    locationCity: isAiPaused ? undefined : weatherInfo?.city,
    menstrualInfo: isAiPaused ? null : menstrualInfo,
    weatherInfo: isAiPaused ? null : weatherInfo,
    deviceContextForAi: isAiPaused ? undefined : deviceContextForAi,
    realDeviceContext:
      !isAiPaused && deviceContextForAi && 'battery' in deviceContextForAi && deviceContextForAi.battery
        ? {
            batteryLevel: deviceContextForAi.battery.level,
            isCharging: deviceContextForAi.battery.isCharging,
            isPowerSaveMode: deviceContextForAi.battery.isPowerSaveMode,
            locationCity: weatherInfo?.city,
          }
        : undefined,
    devicesSummary: isAiPaused ? undefined : devicesSummary,
    memosSummary: isAiPaused ? undefined : compactMemosSummary,
    activeLifeEvents: compactActiveLifeEvents,
    worldBookContext: worldBookEval ? worldBookEval.promptText : undefined,
    permissions: effectivePermissionsForRequest,
    aiPermissionsPaused: isAiPaused,
    apiConfig,
    structuredUnifiedReply: true,
    includeMemoryExtraction,
    includeLifeStateExtraction,
  };

  // One request by default. Follow-up requests only after an explicit tool selection.
  if (onStatusChange) await onStatusChange('generating');
  const seen = new Set<string>();
  const results: string[] = [];
  let data: any;
  let forceFinal = false;
  for (let round = 0; round < 4; round++) {
    const allowAgentRead = canUseTools() && round < 3 && !forceFinal;
    if (!isAiPaused && aiCapabilityGuard.isPaused()) throw new Error('能力已暂停，本轮未继续发送');
    if (round && !canUseTools()) throw new Error('能力暂停，已停止本次工具请求');
    const res = await apiFetch('/api/gemini/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...baseChatPayload,
        toolDepth: 0,
        allowAgentRead,
        recalledMemoriesSummary: [combinedRecalledMemories, ...results].filter(Boolean).join('\n'),
        screenViewCapability: {
          requiresAsk: screenViewCheck.requiresAsk,
          blockedReason: screenViewCheck.blockedReason,
          errorCode: screenViewCheck.errorCode,
          cooldownRemainingSeconds: screenViewCheck.cooldownRemainingSeconds,
          allowed: screenViewCheck.allowed && allowAgentRead,
          globalAutonomousEnabled:
            allowAgentRead && permissionManager.getScreenViewPolicy().globalAutonomousEnabled,
          allowAutonomousTool: allowAgentRead,
        },
      }),
    });
    data = await res.json().catch(() => null);
    request(data);
    if (!res.ok || !data?.success) {
      const rawMsg = data?.errorMessage || data?.error || data?.message || `模型生成请求失败 (${res.status})`;
      const chargedNotice = data?.mayHaveBeenCharged
        ? `${rawMsg}（请求已发送至上游，可能已产生扣费，已停止自动重试，如需重发请点击手动重试）`
        : rawMsg;
      const err: any = new Error(chargedNotice);
      err.statusCode = res.status;
      err.mayHaveBeenCharged = Boolean(data?.mayHaveBeenCharged);
      err.upstreamRequestSent = data?.upstreamRequestSent;
      err.protocol = data?.protocol;
      err.causeCode = data?.causeCode;
      err.requestId = data?.requestId;
      throw err;
    }

    if (!data.readCall) break;
    const call = validateReadCall(data.readCall);
    if (!allowAgentRead || !call) throw new Error('查询未通过校验');
    const key = JSON.stringify(call);
    if (seen.has(key)) {
      results.push('重复查询已停止，请根据已有信息回答。');
      forceFinal = true;
      continue;
    }
    seen.add(key);
    if (!canUseTools()) throw new Error('能力暂停');
    const label = TOOL_REGISTRY[call.name];
    let result: string;
    if ((call.name === 'get_current_time' || call.name === 'weather_query') && !environmentAllowed()) {
      result = '时间或天气未获授权';
      await track(
        call.name,
        '正在检查权限…',
        async () => null,
        () => ({ state: '权限不足' }),
      );
    } else if (call.name === 'get_current_time') {
      result = await track(
        call.name,
        '正在读取本地时间…',
        async () => new Date().toLocaleString(),
        () => ({ state: '时间已读取' }),
      );
    } else if (call.name === 'weather_query') {
      const weather = await track(
        call.name,
        '正在查询天气…',
        () =>
          evaluateWeatherContext(
            activeCharacter.id,
            '天气',
            loadFromStorage<AiPermissions | null>('phone_ai_permissions', null),
          ),
        (w) => ({
          state: w
            ? '天气已获取'
            : permissions?.appAccess?.weatherData === false
              ? '权限不足'
              : '天气查询失败',
        }),
      );
      result = weather
        ? JSON.stringify({
            city: weather.city,
            temp: weather.temp,
            description: weather.description,
            condition: weather.condition,
            dataStatus: weather.dataStatus,
            updatedAt: weather.updatedAt,
          })
        : '未取得天气数据，不可推测';
    } else if (searchMode === 'off') {
      result = '检索已关闭，不可声称查阅过';
      await track(
        call.name,
        '正在检查权限…',
        async () => null,
        () => ({ state: '权限不足' }),
      );
    } else result = await recall(call);
    results.push('【' + label + '结果】' + result);
  }
  baseChatPayload.recalledMemoriesSummary = [combinedRecalledMemories, ...results].filter(Boolean).join('\n');
  const isPausedAfterReply = isAiPaused || aiCapabilityGuard.isPaused();

  // Two-stage autonomous tool interception (max depth = 1, Stage 1 bubbles are NEVER saved)
  const stage1ToolCall =
    !isPausedAfterReply &&
    data?.requiresToolExecution &&
    data?.toolCall &&
    (data.toolCall.name === 'view_current_screen_once' || data.toolCall.name === 'screen_view')
      ? data.toolCall
      : !isPausedAfterReply && Array.isArray(data?.actions)
        ? data.actions.find(
            (act: any) => act && (act.type === 'view_current_screen_once' || act.type === 'screen_view'),
          )
        : null;

  if (stage1ToolCall && (forceFinal || run.requests.length >= 4 || results.length >= 3))
    throw new Error('已达工具上限，未执行看屏');
  if (stage1ToolCall && !task.isReroll && !isPausedAfterReply) {
    const screenRes = await track(
      'screen_view',
      '正在请求查看屏幕…',
      () =>
        screenViewPipeline.captureAndAnalyzeScreenOnce({
          aiId: activeCharacter.id,
          aiName: activeCharacter.name,
          trigger: stage1ToolCall.reason || effectiveUserMessage.slice(0, 60) || 'AI自主请求查看屏幕',
          triggerType: 'chat_autonomous_screen_view',
          callSite: 'AiReplyExecutor.stage1Tool',
          reason: stage1ToolCall.reason,
          intent: stage1ToolCall.intent,
          reactionStyle: stage1ToolCall.reactionStyle,
          focusHint: stage1ToolCall.prompt,
          source: '微信聊天-AI自主单次看屏',
          isAutonomous: true,
        }),
      (v) => ({
        state: v.success && (v.primaryContent || v.description) ? '画面分析完成' : '看屏失败或未获授权',
      }),
    );
    if (!canUseTools()) throw new Error('能力暂停，未提交画面');

    const stage2Res = await apiFetch('/api/gemini/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...baseChatPayload,
        toolDepth: 1,
        screenViewToolResult: {
          initiatedByAi: true,
          viewerAiId: activeCharacter.id,
          viewerAiName: activeCharacter.name,
          reason: stage1ToolCall.reason || '主动查看用户当前屏幕',
          intent: stage1ToolCall.intent || '了解用户当前动态',
          reactionStyle: stage1ToolCall.reactionStyle || '自然贴合人设',
          noticeShown: Boolean(screenRes.noticeShown),
          noticeText: screenRes.noticeText || `${activeCharacter.name} 正在偷看你 👀`,
          noticeChannel: screenRes.noticeChannel || 'NONE',
          noticeChannelId: screenRes.noticeChannelId || 'ai_screen_view_notice_v2',
          captureSuccess: Boolean(screenRes.success && (screenRes.primaryContent || screenRes.description)),
          appName: screenRes.appName || 'unknown',
          packageName: screenRes.packageName || '',
          primaryContent: screenRes.primaryContent || screenRes.description || '',
          visibleText: screenRes.visibleText || [],
          peopleOrObjects: screenRes.peopleOrObjects || screenRes.objects || [],
          obstruction: screenRes.obstruction || 'none',
          ownAppVisible: Boolean(screenRes.ownAppVisible),
          systemDialogVisible: Boolean(screenRes.systemDialogVisible),
          confidence: typeof screenRes.confidence === 'number' ? screenRes.confidence : 0.78,
          uncertainty: screenRes.uncertainty || [],
          screenDescription: screenRes.primaryContent || screenRes.description || '',
          detectedText: screenRes.detectedText || '',
          scene: screenRes.scene || '',
          objects: screenRes.objects || [],
          capturedAt: screenRes.capturedAt || Date.now(),
          errorCode: screenRes.errorCode || (screenRes.success ? undefined : 'CAPTURE_FAILED'),
          errorMessage: screenRes.error || undefined,
          failureReason: screenRes.failureReason || screenRes.error || undefined,
        },
        screenViewObservation:
          screenRes.success && (screenRes.primaryContent || screenRes.description)
            ? {
                appName: screenRes.appName,
                packageName: screenRes.packageName,
                primaryContent: screenRes.primaryContent || screenRes.description,
                visibleText: screenRes.visibleText,
                peopleOrObjects: screenRes.peopleOrObjects,
                obstruction: screenRes.obstruction,
                ownAppVisible: screenRes.ownAppVisible,
                systemDialogVisible: screenRes.systemDialogVisible,
                confidence: screenRes.confidence,
                uncertainty: screenRes.uncertainty,
                description: screenRes.description,
                detectedText: screenRes.detectedText,
                scene: screenRes.scene,
                objects: screenRes.objects,
              }
            : undefined,
      }),
    });

    const stage2Data = await stage2Res.json().catch(() => null);
    request(stage2Data);
    if (!stage2Res.ok || !stage2Data?.success) {
      const rawMsg =
        stage2Data?.errorMessage ||
        stage2Data?.error ||
        stage2Data?.message ||
        `模型二次回复生成失败 (${stage2Res.status})`;
      const err: any = new Error(rawMsg);
      err.statusCode = stage2Res.status;
      err.mayHaveBeenCharged = Boolean(stage2Data?.mayHaveBeenCharged);
      err.requestId = stage2Data?.requestId;
      throw err;
    }

    data = stage2Data;
  }

  const isPausedBeforeActions = isAiPaused || aiCapabilityGuard.isPaused();

  // Device actions
  if (
    !task.isReroll &&
    !isPausedBeforeActions &&
    data.deviceActions &&
    Array.isArray(data.deviceActions) &&
    data.deviceActions.length > 0
  ) {
    const devicesSeen = new Set<string>();
    for (const devAct of data.deviceActions) {
      if (devAct.deviceId && devAct.actionId) {
        const deviceKey = JSON.stringify([devAct.deviceId, devAct.actionId, devAct.params]);
        if (devicesSeen.has(deviceKey) || aiCapabilityGuard.isPaused()) continue;
        devicesSeen.add(deviceKey);
        await track(
          'device',
          '正在请求设备操作…',
          () =>
            deviceService.executeAction(devAct.deviceId, devAct.actionId, devAct.params || {}, {
              source: 'ai',
              aiCharacterName: activeCharacter.name,
              permissions,
            }),
          (r) => ({
            state: r.requiresConfirmation ? '等待用户确认' : r.success ? '设备操作完成' : '设备操作失败',
          }),
        ).catch((err) => console.warn('AI device action execution error:', err));
      }
    }
  }

  const rawThinking = typeof data.thinkingProcess === 'string' ? data.thinkingProcess.trim() : '';
  const innerThought = sanitizeUnifiedTextField(data.innerThought);
  const reasoningSummary = sanitizeUnifiedTextField(data.reasoningSummary);
  const hasAnyTurnMeta = Boolean(innerThought || reasoningSummary || rawThinking);
  const reasoningAvailable = Boolean(data.reasoningAvailable && hasAnyTurnMeta) || hasAnyTurnMeta;
  const reasoningSource = rawThinking
    ? data.reasoningSource && data.reasoningSource !== 'none'
      ? data.reasoningSource
      : 'think_tag'
    : reasoningSummary
      ? 'reasoning'
      : 'none';
  const reasoningStatus: ChatMessage['reasoningStatus'] = reasoningAvailable ? 'available' : 'empty';

  // Multi-bubble delivery & save to IndexedDB (including optional generate_image actions in same turn)
  const multiBubbleConfig = getMultiBubbleConfig();

  const generateImageActions: Array<{
    type: 'generate_image';
    prompt: string;
    imageDescription?: string;
    aspectRatio?: string;
    negativePrompt?: string;
  }> =
    !isPausedBeforeActions && Array.isArray(data.actions)
      ? data.actions.filter(
          (act: any) =>
            act &&
            act.type === 'generate_image' &&
            typeof act.prompt === 'string' &&
            act.prompt.trim().length > 0,
        )
      : [];

  const serverMessages: string[] = Array.isArray(data.messages)
    ? data.messages
        .map((m: unknown) => (typeof m === 'string' ? sanitizeReplyText(m) : ''))
        .filter((s: string) => s.trim().length > 0)
    : [];

  const cleanRawText = sanitizeReplyText(data.text || serverMessages.join('\n') || '');
  if (!cleanRawText.trim() && serverMessages.length === 0 && generateImageActions.length === 0) {
    throw new Error('模型返回空内容，无法生成有效回复');
  }

  const shouldSplit = multiBubbleConfig.enabled;
  const rawBubbles = shouldSplit
    ? serverMessages.length > 1
      ? serverMessages.slice(0, multiBubbleConfig.maxBubbles)
      : serverMessages.length === 1
        ? splitMessageIntoSentenceBubbles(serverMessages[0], { maxBubbles: multiBubbleConfig.maxBubbles })
        : cleanRawText.trim()
          ? splitMessageIntoSentenceBubbles(cleanRawText, { maxBubbles: multiBubbleConfig.maxBubbles })
          : []
    : cleanRawText.trim()
      ? [cleanRawText]
      : [];

  const bubbles = rawBubbles.map((b) => sanitizeReplyText(b)).filter((s) => s.trim().length > 0);
  if (bubbles.length === 0 && generateImageActions.length === 0) {
    throw new Error('模型未生成有效文本气泡');
  }

  try {
    if (!isPausedBeforeActions && includeMemoryExtraction && data.memoryOperations?.length && !task.isReroll)
      await track(
        'save_memory',
        '正在整理记忆…',
        () =>
          applyMemoryOperationsFromReply({
            characterId: activeCharacter.id,
            autoExtractMemoryEnabled: includeMemoryExtraction,
            isReroll: Boolean(task.isReroll),
            sentSnapshotMemories,
            operations: Array.isArray(data.memoryOperations) ? data.memoryOperations : [],
          }),
        (r) => ({ state: r.applied ? '记忆已保存' : '未更改记忆' }),
      );
  } catch (memErr) {
    console.warn('[AiReplyExecutor] Local memoryOperations persistence skipped:', memErr);
  }

  run.duration = Date.now() - run.startedAt;
  const assignedTurnId =
    task.turnId ||
    'turn_ai_' + activeCharacter.id + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const totalTurnBubbles = bubbles.length + generateImageActions.length;

  const buildGeneratedImageMessage = (
    act: { prompt: string; imageDescription?: string; aspectRatio?: string; negativePrompt?: string },
    idx: number,
    isRefreshed?: boolean,
  ): ChatMessage => {
    const bubbleIndex = bubbles.length + idx;
    const msgId = `msg_img_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    const attachThinkingHere = bubbles.length === 0 && idx === 0 && hasAnyTurnMeta;
    return {
      id: msgId,
      characterId: activeCharacter.id,
      sender: 'ai',
      text: '',
      messageType: 'generated_image',
      type: 'generated_image',
      generationPrompt: act.prompt.trim(),
      imageDescription: (act.imageDescription || act.prompt).trim(),
      aspectRatio: act.aspectRatio || '1:1',
      negativePrompt: act.negativePrompt || '',
      generationStatus: 'pending',
      generationRequestId: `imggen_${assignedTurnId}_${idx}`,
      timestamp: Date.now() + bubbleIndex * 20,
      turnId: assignedTurnId,
      execution: run,
      turnBubbleIndex: bubbleIndex,
      turnTotalBubbles: totalTurnBubbles,
      isRefreshed,
      thinkingProcess: attachThinkingHere && rawThinking ? rawThinking : undefined,
      innerThought: attachThinkingHere && innerThought ? innerThought : undefined,
      reasoningSummary: attachThinkingHere && reasoningSummary ? reasoningSummary : undefined,
      reasoningAvailable,
      reasoningSource,
      reasoningStatus,
    };
  };

  if (onStatusChange) await onStatusChange('delivering');

  if (task.isReroll && task.replaceMessageIds && task.replaceMessageIds.length > 0) {
    // Reroll turn replacement: All bubbles + generated image cards share the same assignedTurnId.
    const newTextMessages: ChatMessage[] = bubbles.map((bubbleText, i) => ({
      id: 'msg_' + Date.now() + '_' + i + '_' + Math.random().toString(36).slice(2, 6),
      characterId: activeCharacter.id,
      sender: 'ai',
      text: bubbleText,
      messageType: 'text',
      timestamp: Date.now() + i * 15,
      turnId: assignedTurnId,
      execution: run,
      turnBubbleIndex: i,
      turnTotalBubbles: totalTurnBubbles,
      isRefreshed: true,
      thinkingProcess: i === 0 && rawThinking ? rawThinking : undefined,
      innerThought: i === 0 && innerThought ? innerThought : undefined,
      reasoningSummary: i === 0 && reasoningSummary ? reasoningSummary : undefined,
      reasoningAvailable,
      reasoningSource,
      reasoningStatus,
    }));

    const newImageMessages: ChatMessage[] = generateImageActions.map((act, idx) =>
      buildGeneratedImageMessage(act, idx, true),
    );
    const allNewMessages = [...newTextMessages, ...newImageMessages];

    await replaceChatMessagesTurn(activeCharacter.id, task.replaceMessageIds, allNewMessages);

    for (const imgMsg of newImageMessages) {
      void generateImageForMessage(imgMsg);
    }

    for (let i = 0; i < newTextMessages.length; i++) {
      const msg = newTextMessages[i];
      void nativeNotificationService
        .notifyAiMessage(activeCharacter, msg.text, {
          messageId: msg.id,
          bubbleIndex: i,
          timestamp: msg.timestamp,
          triggerSource: 'ai_reply_reroll',
        })
        .then((notifRes) => {
          if (
            !notifRes.success &&
            notifRes.code !== 'SKIPPED_APP_FOREGROUND' &&
            notifRes.code !== 'NOT_NATIVE_ANDROID'
          ) {
            console.warn(
              `[AiReplyExecutor] Notification failed for reroll bubble ${msg.id} (aiId=${activeCharacter.id}, code=${notifRes.code})`,
            );
          }
        })
        .catch((err) => {
          console.warn(`[AiReplyExecutor] Notification unexpected error for ${msg.id}:`, err);
        });
    }
  } else {
    for (let i = 0; i < bubbles.length; i++) {
      const bubbleText = bubbles[i];
      if (i > 0) {
        const delay = calculateTypingDelay(bubbleText, multiBubbleConfig.speed);
        await new Promise((resolve) => setTimeout(resolve, delay));
      }

      const bubbleMsg: ChatMessage = {
        id: 'msg_' + Date.now() + '_' + i + '_' + Math.random().toString(36).slice(2, 6),
        characterId: activeCharacter.id,
        sender: 'ai',
        text: bubbleText,
        messageType: 'text',
        timestamp: Date.now() + i * 15,
        turnId: assignedTurnId,
        execution: run,
        turnBubbleIndex: i,
        turnTotalBubbles: totalTurnBubbles,
        thinkingProcess: i === 0 && rawThinking ? rawThinking : undefined,
        innerThought: i === 0 && innerThought ? innerThought : undefined,
        reasoningSummary: i === 0 && reasoningSummary ? reasoningSummary : undefined,
        reasoningAvailable,
        reasoningSource,
        reasoningStatus,
      };

      await saveChatMessage(bubbleMsg);

      // Trigger Native Notification per bubble when app is in background (non-blocking for DB flow)
      void nativeNotificationService
        .notifyAiMessage(activeCharacter, bubbleText, {
          messageId: bubbleMsg.id,
          bubbleIndex: i,
          timestamp: bubbleMsg.timestamp,
          triggerSource: 'ai_reply',
        })
        .then((notifRes) => {
          if (
            !notifRes.success &&
            notifRes.code !== 'SKIPPED_APP_FOREGROUND' &&
            notifRes.code !== 'NOT_NATIVE_ANDROID'
          ) {
            console.warn(
              `[AiReplyExecutor] Notification failed for bubble ${bubbleMsg.id} (aiId=${activeCharacter.id}, code=${notifRes.code})`,
            );
          }
        })
        .catch((err) => {
          console.warn(`[AiReplyExecutor] Notification unexpected error for ${bubbleMsg.id}:`, err);
        });
    }

    // Create & execute generated_image bubbles in the SAME turnId
    for (let idx = 0; idx < generateImageActions.length; idx++) {
      const imgMsg = buildGeneratedImageMessage(generateImageActions[idx], idx);
      await saveChatMessage(imgMsg);
      void generateImageForMessage(imgMsg);
    }
  }

  // Handle explicit navigation actions returned in this turn
  if (!isPausedBeforeActions && !task.isReroll && Array.isArray(data.actions)) {
    const navActions = data.actions.filter(
      (act: any) =>
        act &&
        (act.type === 'navigate_app' ||
          act.type === 'open_external_app' ||
          act.type === 'open_battery_settings' ||
          act.type === 'go_home_screen'),
    );
    for (const navAct of navActions) {
      let target: NavigationTarget | null = null;
      if (navAct.type === 'navigate_app' && navAct.appId) {
        target = { type: 'internal_app', appId: String(navAct.appId).trim() };
      } else if (navAct.type === 'open_external_app' && navAct.packageNameOrName) {
        target = { type: 'external_app', packageNameOrName: String(navAct.packageNameOrName).trim() };
      } else if (navAct.type === 'open_battery_settings') {
        target = { type: 'battery_settings' };
      } else if (navAct.type === 'go_home_screen') {
        target = { type: 'home_screen' };
      }
      if (!target) continue;
      const navRes = await navigationExecutor.executeNavigation({
        aiId: activeCharacter.id,
        aiName: activeCharacter.name,
        target,
        trigger: navAct.reason || effectiveUserMessage.slice(0, 60) || '微信对话触发页面跳转',
        userRequested: true,
      });
      if (!navRes.success) {
        await saveChatMessage({
          id: `msg_nav_err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          characterId: activeCharacter.id,
          sender: 'ai',
          text: `（跳转未完成：${navRes.message}）`,
          messageType: 'text',
          timestamp: Date.now() + 25,
          turnId: `turn_nav_err_${Date.now()}`,
        });
      }
    }
  }

  // Mark any pending group->private transition as cleanly answered now that AI responded
  markCrossChannelAiRepliedInPrivate(activeCharacter.id, cleanRawText);

  // Apply memoryOperations & lifeStatePatch returned inside the single main chat response locally (0 extra API calls)
  const sourceMessageIds = [...(task.currentTurnMessageIds || []), assignedTurnId];

  try {
    if (!isPausedBeforeActions)
      await applyLifeStatePatchFromReply(data.lifeStatePatch, {
        characterId: activeCharacter.id,
        sourceMessageIds,
        autoExtractEnabled: includeLifeStateExtraction,
        isReroll: Boolean(task.isReroll),
      });
  } catch (lifeErr) {
    console.warn('[AiReplyExecutor] Local lifeStatePatch persistence skipped:', lifeErr);
  }

  // Apply temporary DND returned inside the single main chat response or parsed deterministically (0 extra API calls)
  if (!isPausedBeforeActions && !task.isReroll && effectiveUserMessage) {
    try {
      const pauseNowMs = Date.now();
      const sourceMsgId = task.currentTurnMessageIds?.[0];
      const modelPauseMinutes =
        typeof data.pauseProactiveMinutes === 'number' && Number.isFinite(data.pauseProactiveMinutes)
          ? Math.round(data.pauseProactiveMinutes)
          : 0;
      const modelPauseReason =
        typeof data.pauseReason === 'string' && data.pauseReason.trim()
          ? data.pauseReason.trim().slice(0, 80)
          : undefined;
      const modelClearPause = data.clearProactivePause === true;

      const explicitFree = isExplicitUserFreeIntent(effectiveUserMessage);
      const parsedBusy = parseUserBusyPauseIntent(effectiveUserMessage, pauseNowMs);

      if (explicitFree || (modelClearPause && !parsedBusy.matched && modelPauseMinutes <= 0)) {
        clearTemporaryPause();
      } else {
        if (parsedBusy.matched && parsedBusy.pauseUntilMs) {
          applyUserTemporaryPause(
            parsedBusy.pauseUntilMs,
            parsedBusy.reason || modelPauseReason || '用户表示暂时没空',
            pauseNowMs,
            {
              sourceMessageId: sourceMsgId,
              sourceAiId: activeCharacter.id,
              category: parsedBusy.category || 'busy',
            },
          );
        }

        if (modelPauseMinutes > 0) {
          const modelTargetUntil = pauseNowMs + modelPauseMinutes * 60000;
          if (parsedBusy.matched && parsedBusy.isExplicitUserDuration) {
            // Never shorten explicit user-stated duration; only allow extending if model parsed even longer
            if (parsedBusy.pauseUntilMs && modelTargetUntil > parsedBusy.pauseUntilMs) {
              applyUserTemporaryPause(
                modelTargetUntil,
                modelPauseReason || parsedBusy.reason || '用户明确约定免打扰时长',
                pauseNowMs,
                {
                  sourceMessageId: sourceMsgId,
                  sourceAiId: activeCharacter.id,
                  category: parsedBusy.category || 'explicit_time',
                },
              );
            }
          } else if (modelPauseMinutes > 1440) {
            applyUserTemporaryPause(
              modelTargetUntil,
              modelPauseReason || '用户明确约定免打扰时长',
              pauseNowMs,
              {
                sourceMessageId: sourceMsgId,
                sourceAiId: activeCharacter.id,
                category: parsedBusy.category || 'explicit_time',
              },
            );
          } else {
            applyAiTemporaryPause(
              modelPauseMinutes,
              modelPauseReason || '对话中识别到用户需要免打扰',
              pauseNowMs,
              {
                sourceMessageId: sourceMsgId,
                sourceAiId: activeCharacter.id,
                category: parsedBusy.category || 'ai_inferred',
              },
            );
          }
        }
      }
    } catch (dndErr) {
      console.warn('[AiReplyExecutor] Local temporary DND persistence skipped:', dndErr);
    }
  }
}
