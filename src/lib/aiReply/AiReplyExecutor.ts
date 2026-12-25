import { AiCharacter, ChatMessage, UserProfile, AiPermissions, WorldBook, Memo } from '../../types';
import { getRecentChatMessages, getMessagesByIds, saveChatMessage, recallCharacterMemories, replaceChatMessagesTurn } from '../chatDb';
import { getRecentEpisodeForNormalReply, loadProactiveSettings, applyAiTemporaryPause, applyUserTemporaryPause, clearTemporaryPause } from '../proactive/proactiveStore';
import { buildAiSelfProactiveContext } from '../proactive/proactiveActivityContext';
import { isExplicitUserFreeIntent, parseUserBusyPauseIntent } from '../proactive/proactiveBusyParser';
import { getAiArchiveConfig, recallArchivedHistory } from '../chatArchiveDb';
import { searchAiMemoryChunks } from '../aiMemoryVaultDb';
import { systemNativeService } from '../systemNativeService';
import { deviceContextManager, AiGatedDeviceContext } from '../agent/DeviceContextManager';
import { permissionManager } from '../agent/PermissionManager';
import { aiCapabilityGuard } from '../agent/AiCapabilityGuard';
import { screenViewPipeline } from '../agent/ScreenViewPipeline';
import { navigationExecutor, NavigationTarget } from '../agent/NavigationExecutor';
import { deviceService } from '../deviceService';
import { apiFetch } from '../localBackend';
import { getCompactActiveLifeEventsForPrompt, applyLifeStatePatchFromReply } from '../lifeState/lifeStateStore';
import { applyMemoryOperationsFromReply } from '../memoryExtractor';
import { NativeNotificationService } from '../NativeNotificationService';
import { sanitizeReplyText } from '../thinkCleaner';
import {
  applyCharacterReplyMode,
  calculateTypingDelay,
  getMultiBubbleConfig,
} from '../wechatMultiBubble';
import { resolveEffectiveCharacterNow } from '../characterTimePerception';
import { loadFromStorage, loadCharacters, loadApiConfig } from '../storage';
import { evaluateWeatherContext, evaluateMenstrualContext, evaluateWorldBookContext } from './contextEvaluator';
import { AiReplyTask, AiReplyTaskStatus } from './AiReplyTaskStore';
import {
  awaitPendingRecognitionsForMessages,
  buildCurrentTurnImageContext,
  generateImageForMessage,
} from '../image/imageCapabilitiesService';
import { applyOverlengthContextProtection, STANDARD_CONTEXT_LIMIT } from '../contextWindow';
import { retrieveUnifiedMemories } from '../UnifiedMemoryRetriever';
import { serializeForwardBundleForAi } from '../forward/forwardBundleService';
import {
  buildGroupToPrivateTransitionPromptBlock,
  markCrossChannelAiRepliedInPrivate,
  markCrossChannelUserReplied,
} from '../crossChannel/crossChannelStore';
import { loadTheaterCoPlayPromptBlock } from '../theater/theaterMemory';
import {
  buildRecentInnerThoughts,
  sanitizeUnifiedTextField,
} from './turnMetaHelpers';

const nativeNotificationService = NativeNotificationService.getInstance();

export function evaluateMemoryNeeds(
  userText: string,
  searchMode: 'off' | 'auto' | 'deep',
  recentMessages: ChatMessage[]
): { shouldRecallChatHistory: boolean; shouldRecallVault: boolean } {
  const trimmed = userText.trim();
  if (!trimmed) {
    return { shouldRecallChatHistory: false, shouldRecallVault: false };
  }

  // 1. Check for casual short phrases & continuous chit-chat
  const isShortGreeting = /^(在吗|早|早安|晚安|嗯|嗯嗯|好的|好|哈哈|哈哈哈|收到|对|是的|拜拜|再见|666|okk?|hi|hello|hey|yo|\?|？|！|!|我困了|好累|刚吃完|在干嘛|笑死|好吧|然后呢|去哪|好呀)$/i.test(trimmed);
  if (trimmed.length <= 6 && isShortGreeting) {
    return { shouldRecallChatHistory: false, shouldRecallVault: false };
  }

  // 2. Extract key topic tokens and check if they are ALREADY present in context window
  const keywords = trimmed
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  const contextText = recentMessages.slice(-20).map((m) => m.text || '').join('\n');
  const isCoveredInContext = keywords.length > 0 && keywords.some((kw) => kw.length >= 2 && contextText.includes(kw));

  // 3. Chat History Retrieval
  let shouldRecallChatHistory = false;
  if (searchMode !== 'off') {
    const hasHistoryIntent = /[？\?怎么什么哪谁为何几干嘛回忆记得以前上次曾经那个之前当初过去那时那天那次想念那会儿记不记聊过说过提过]/i.test(trimmed);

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
  const hasVaultIntent = /(设定|背景|档案|记忆库|资料|文件|世界观|剧本|人设|故事|秘密|能力|职业|小说|大纲|自述|身世)/i.test(trimmed);
  if (hasVaultIntent && !isCoveredInContext) {
    shouldRecallVault = true;
  }

  return { shouldRecallChatHistory, shouldRecallVault };
}

export async function executeAiReplyTask(
  task: AiReplyTask,
  onStatusChange?: (status: AiReplyTaskStatus) => Promise<void>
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
  const configuredMaxSearchable = typeof activeCharacter.maxSearchableMessages === 'number' && activeCharacter.maxSearchableMessages >= 30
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
    const rawHistory = await getRecentChatMessages(activeCharacter.id, configuredMaxSearchable).catch(() => []);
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
          (id) => !existingIds.has(id) && !currentTurnMsgIdSet.has(id) && !replaceIdSet.has(id)
        );
        if (missingIds.length > 0) {
          const extraMsgs = await getMessagesByIds(activeCharacter.id, missingIds);
          if (extraMsgs.length > 0) {
            conversationHistory = [...conversationHistory, ...extraMsgs].sort(
              (a, b) => (a.timestamp || 0) - (b.timestamp || 0)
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
    conversationHistory
  );

  const isAiPaused = aiCapabilityGuard.isPaused();

  // Parallel pre-tasks including weather, menstrual, and permission-gated device context evaluation
  const [historyResult, archiveResult, vaultRecall, weatherInfo, menstrualInfo, deviceContextForAi] = await Promise.all([
    shouldRecallChatHistory
      ? recallCharacterMemories(activeCharacter.id, task.combinedUserText, 4).catch(() => ({
          recalledText: '',
          matchedCount: 0,
          durationMs: 0,
        }))
      : Promise.resolve({ recalledText: '', matchedCount: 0, durationMs: 0 }),
    shouldRecallChatHistory
      ? recallArchivedHistory(activeCharacter.id, task.combinedUserText, searchMode).catch(() => ({
          recalledText: '',
          matchedCount: 0,
          durationMs: 0,
        }))
      : Promise.resolve({ recalledText: '', matchedCount: 0, durationMs: 0 }),
    shouldRecallVault
      ? searchAiMemoryChunks(activeCharacter.id, task.combinedUserText, 4).catch(() => ({
          recalledText: '',
          matchedChunks: [],
          matchedFileNames: [],
          durationMs: 0,
        }))
      : Promise.resolve({ recalledText: '', matchedChunks: [], matchedFileNames: [], durationMs: 0 }),
    isAiPaused ? Promise.resolve(null) : evaluateWeatherContext(activeCharacter.id, task.combinedUserText, permissions),
    isAiPaused ? Promise.resolve(null) : evaluateMenstrualContext(activeCharacter.id, task.combinedUserText, permissions),
    isAiPaused
      ? Promise.resolve<AiGatedDeviceContext>({ aiId: activeCharacter.id })
      : deviceContextManager.getContextForAi(activeCharacter.id).catch((): AiGatedDeviceContext => ({ aiId: activeCharacter.id })),
  ]);

  const unifiedMemoryResult = await retrieveUnifiedMemories({
    character: activeCharacter,
    userText: task.combinedUserText || '',
    maxSearchableMessages: configuredMaxSearchable,
    searchMode,
  });

  let combinedRecalledMemories = [
    unifiedMemoryResult.formattedPromptBlock,
    historyResult.recalledText || '',
    archiveResult.recalledText || '',
    vaultRecall.recalledText || '',
  ].filter(Boolean).join('\n\n');

  const worldBookEval = evaluateWorldBookContext(
    activeCharacter.id,
    task.combinedUserText,
    worldBooks,
    permissions
  );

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
      ? await getMessagesByIds(activeCharacter.id, task.currentTurnMessageIds).catch(() => task.userMessages || [])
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
  const lightConversationHistory = conversationHistory.map((m) => {
    const base =
      m.imageUrl && m.imageUrl.startsWith('data:image/')
        ? { ...m, imageUrl: undefined }
        : { ...m };
    if (base.type === 'forward_bundle' || base.messageType === 'forward_bundle' || base.forwardBundle) {
      return {
        ...base,
        text: serializeForwardBundleForAi(base.forwardBundle),
      };
    }
    return base;
  });

  // Apply unified window + over-length protection
  const effectiveMaxWindow = Math.min(10000, Math.max(30, configuredMaxSearchable));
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

  const recentInnerThoughts = buildRecentInnerThoughts(
    contextProtection.rawMessages,
    activeCharacter.id,
    10
  );

  if (effectiveUserMessage && !task.isReroll) {
    markCrossChannelUserReplied(activeCharacter.id, effectiveUserMessage);
  }
  const theaterCoPlayContext = isAiPaused
    ? ''
    : await loadTheaterCoPlayPromptBlock(activeCharacter.id).catch(() => '');
  const groupTransitionContext = isAiPaused
    ? ''
    : buildGroupToPrivateTransitionPromptBlock(activeCharacter.id) || '';
  const crossChannelTransitionContext = isAiPaused
    ? undefined
    : [groupTransitionContext, theaterCoPlayContext].filter(Boolean).join('\n\n') || undefined;

  const sentSnapshotMemories = Array.isArray(activeCharacter.memories)
    ? [...activeCharacter.memories]
    : [];
  const includeMemoryExtraction = activeCharacter.autoExtractMemoryEnabled !== false;
  const proactiveSettings = loadProactiveSettings();
  const includeLifeStateExtraction =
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
  const effectivePermissionsForRequest = isAiPaused && permissions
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

  const sortedTurnUserMsgs = [...freshCurrentTurnUserMsgs].sort(
    (a, b) => (a.sentAt || a.timestamp || 0) - (b.sentAt || b.timestamp || 0)
  );
  const currentTurnItems = sortedTurnUserMsgs
    .map((m) => ({
      id: m.id,
      text: m.text || (m.imageDescription ? `[图片:${m.imageDescription}]` : ''),
      sentAt: m.sentAt || m.timestamp || undefined,
      timestamp: m.timestamp || m.sentAt || undefined,
      virtualSentAt: m.virtualSentAt || undefined,
    }))
    .filter((m) => m.text || m.id);
  const latestTurnUserTs =
    currentTurnItems.length > 0
      ? currentTurnItems[currentTurnItems.length - 1].sentAt ||
        currentTurnItems[currentTurnItems.length - 1].timestamp
      : undefined;
  const firstTurnUserTs =
    currentTurnItems.length > 0
      ? currentTurnItems[0].sentAt || currentTurnItems[0].timestamp
      : undefined;

  const baseChatPayload = {
    character: activeCharacter,
    userMessage: effectiveUserMessage,
    userMessageTimestamp: latestTurnUserTs || Date.now(),
    firstUserMessageTimestamp: firstTurnUserTs || latestTurnUserTs || Date.now(),
    userMessageItems: currentTurnItems.length > 0 ? currentTurnItems : undefined,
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

  // Stage 1: Send unified request (model may either reply directly OR request view_current_screen_once tool)
  if (onStatusChange) await onStatusChange('generating');
  const res = await apiFetch('/api/gemini/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...baseChatPayload,
      toolDepth: 0,
      screenViewCapability: {
        allowed: screenViewCheck.allowed,
        requiresAsk: screenViewCheck.requiresAsk,
        blockedReason: screenViewCheck.blockedReason,
        errorCode: screenViewCheck.errorCode,
        cooldownRemainingSeconds: screenViewCheck.cooldownRemainingSeconds,
        globalAutonomousEnabled: isAiPaused ? false : permissionManager.getScreenViewPolicy().globalAutonomousEnabled,
        allowAutonomousTool: !isAiPaused,
      },
    }),
  });

  let data = await res.json().catch(() => null);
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
          (act: any) => act && (act.type === 'view_current_screen_once' || act.type === 'screen_view')
        )
      : null;

  if (stage1ToolCall && !task.isReroll && !isPausedAfterReply) {
    const screenRes = await screenViewPipeline.captureAndAnalyzeScreenOnce({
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
    });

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
    if (!stage2Res.ok || !stage2Data?.success) {
      const rawMsg =
        stage2Data?.errorMessage || stage2Data?.error || stage2Data?.message || `模型二次回复生成失败 (${stage2Res.status})`;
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
  if (!isPausedBeforeActions && data.deviceActions && Array.isArray(data.deviceActions) && data.deviceActions.length > 0) {
    for (const devAct of data.deviceActions) {
      if (devAct.deviceId && devAct.actionId) {
        deviceService
          .executeAction(devAct.deviceId, devAct.actionId, devAct.params || {}, {
            source: 'ai',
            aiCharacterName: activeCharacter.name,
            permissions,
          })
          .catch((err) => console.warn('AI device action execution error:', err));
      }
    }
  }

  const rawThinking =
    typeof data.thinkingProcess === 'string' ? data.thinkingProcess.trim() : '';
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
  }> = !isPausedBeforeActions && Array.isArray(data.actions)
    ? data.actions.filter(
        (act: any) => act && act.type === 'generate_image' && typeof act.prompt === 'string' && act.prompt.trim().length > 0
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

  const rawBubbles = applyCharacterReplyMode(
    serverMessages,
    cleanRawText,
    activeCharacter,
    {
      maxBubbles: multiBubbleConfig.maxBubbles,
      globalFallbackEnabled: multiBubbleConfig.enabled,
    }
  );

  const bubbles = rawBubbles.map((b) => sanitizeReplyText(b)).filter((s) => s.trim().length > 0);
  if (bubbles.length === 0 && generateImageActions.length === 0) {
    throw new Error('模型未生成有效文本气泡');
  }

  const aiReplyGeneratedAt = Date.now();
  const effectiveTimeInfo = resolveEffectiveCharacterNow(activeCharacter, aiReplyGeneratedAt);
  const aiVirtualSentAt = effectiveTimeInfo.isVirtual ? effectiveTimeInfo.effectiveNowMs || undefined : undefined;
  const assignedTurnId =
    task.turnId ||
    'turn_ai_' + activeCharacter.id + '_' + aiReplyGeneratedAt + '_' + Math.random().toString(36).slice(2, 6);
  const totalTurnBubbles = bubbles.length + generateImageActions.length;

  const buildGeneratedImageMessage = (
    act: { prompt: string; imageDescription?: string; aspectRatio?: string; negativePrompt?: string },
    idx: number,
    isRefreshed?: boolean
  ): ChatMessage => {
    const bubbleIndex = bubbles.length + idx;
    const msgId = `msg_img_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
    const attachThinkingHere = bubbles.length === 0 && idx === 0 && hasAnyTurnMeta;
    const bubbleTimestamp = Date.now() + bubbleIndex * 20;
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
      timestamp: bubbleTimestamp,
      sentAt: bubbleTimestamp,
      generatedAt: aiReplyGeneratedAt,
      virtualSentAt: aiVirtualSentAt,
      turnId: assignedTurnId,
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
    const newTextMessages: ChatMessage[] = bubbles.map((bubbleText, i) => {
      const bubbleTs = Date.now() + i * 15;
      return {
        id: 'msg_' + Date.now() + '_' + i + '_' + Math.random().toString(36).slice(2, 6),
        characterId: activeCharacter.id,
        sender: 'ai',
        text: bubbleText,
        messageType: 'text',
        timestamp: bubbleTs,
        sentAt: bubbleTs,
        generatedAt: aiReplyGeneratedAt,
        virtualSentAt: aiVirtualSentAt,
        turnId: assignedTurnId,
        turnBubbleIndex: i,
        turnTotalBubbles: totalTurnBubbles,
        isRefreshed: true,
        thinkingProcess: i === 0 && rawThinking ? rawThinking : undefined,
        innerThought: i === 0 && innerThought ? innerThought : undefined,
        reasoningSummary: i === 0 && reasoningSummary ? reasoningSummary : undefined,
        reasoningAvailable,
        reasoningSource,
        reasoningStatus,
      };
    });

    const newImageMessages: ChatMessage[] = generateImageActions.map((act, idx) =>
      buildGeneratedImageMessage(act, idx, true)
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
          if (!notifRes.success && notifRes.code !== 'SKIPPED_APP_FOREGROUND' && notifRes.code !== 'NOT_NATIVE_ANDROID') {
            console.warn(
              `[AiReplyExecutor] Notification failed for reroll bubble ${msg.id} (aiId=${activeCharacter.id}, code=${notifRes.code})`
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

      const bubbleTs = Date.now() + i * 15;
      const bubbleMsg: ChatMessage = {
        id: 'msg_' + Date.now() + '_' + i + '_' + Math.random().toString(36).slice(2, 6),
        characterId: activeCharacter.id,
        sender: 'ai',
        text: bubbleText,
        messageType: 'text',
        timestamp: bubbleTs,
        sentAt: bubbleTs,
        generatedAt: aiReplyGeneratedAt,
        virtualSentAt: aiVirtualSentAt,
        turnId: assignedTurnId,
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
          if (!notifRes.success && notifRes.code !== 'SKIPPED_APP_FOREGROUND' && notifRes.code !== 'NOT_NATIVE_ANDROID') {
            console.warn(
              `[AiReplyExecutor] Notification failed for bubble ${bubbleMsg.id} (aiId=${activeCharacter.id}, code=${notifRes.code})`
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
          act.type === 'go_home_screen')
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
    await applyMemoryOperationsFromReply({
      characterId: activeCharacter.id,
      autoExtractMemoryEnabled: includeMemoryExtraction,
      isReroll: Boolean(task.isReroll),
      sentSnapshotMemories,
      operations: Array.isArray(data.memoryOperations) ? data.memoryOperations : [],
    });
  } catch (memErr) {
    console.warn('[AiReplyExecutor] Local memoryOperations persistence skipped:', memErr);
  }

  try {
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
      const structuredPause =
        data.pauseDecision && typeof data.pauseDecision === 'object' ? data.pauseDecision : null;
      const structuredAction = String(structuredPause?.pauseDecision || structuredPause?.action || '').toUpperCase();
      const rawModelPauseMinutes =
        structuredPause?.durationMinutes !== undefined
          ? structuredPause.durationMinutes
          : data.pauseProactiveMinutes;
      const modelPauseMinutes =
        typeof rawModelPauseMinutes === 'number' && Number.isFinite(rawModelPauseMinutes)
          ? Math.round(rawModelPauseMinutes)
          : 0;
      const modelPauseReason =
        typeof structuredPause?.reason === 'string' && structuredPause.reason.trim()
          ? structuredPause.reason.trim().slice(0, 80)
          : typeof data.pauseReason === 'string' && data.pauseReason.trim()
          ? data.pauseReason.trim().slice(0, 80)
          : undefined;
      const modelClearPause =
        structuredAction === 'CLEAR' || data.clearProactivePause === true;
      const modelRequestsPause =
        structuredAction === 'PAUSE'
          ? modelPauseMinutes > 0
          : structuredAction === 'NONE'
          ? false
          : modelPauseMinutes > 0;

      const explicitFree = isExplicitUserFreeIntent(effectiveUserMessage);
      const isGlobalManualClear =
        /(解除免打扰|取消免打扰|关闭免打扰|不用免打扰|恢复主动消息|全部解除)/.test(
          effectiveUserMessage
        );
      const parsedBusy = parseUserBusyPauseIntent(effectiveUserMessage, pauseNowMs);

      if (isGlobalManualClear) {
        // Explicit global DND cancel clears global & character pauses
        clearTemporaryPause();
      } else if (explicitFree || (modelClearPause && !parsedBusy.matched && !modelRequestsPause)) {
        // Casual "我忙完了" / "不忙了" spoken in one character's chat clears ONLY that character's AI_INFERRED pause!
        const { clearCharacterAiInferredPause } = await import('../proactive/proactiveStore');
        clearCharacterAiInferredPause(activeCharacter.id);
      } else {
        if (parsedBusy.matched && parsedBusy.pauseUntilMs) {
          applyUserTemporaryPause(
            parsedBusy.pauseUntilMs,
            parsedBusy.reason || modelPauseReason || '用户明确要求暂时免打扰',
            pauseNowMs,
            {
              sourceMessageId: sourceMsgId,
              sourceAiId: activeCharacter.id,
              category: parsedBusy.category || 'explicit_time',
              source: 'USER_EXPLICIT',
            }
          );
        }

        // AI_INFERRED pauses NEVER promote to USER_EXPLICIT regardless of durationMinutes,
        // and NEVER extend or override an explicit user-stated duration!
        if (modelRequestsPause && !(parsedBusy.matched && parsedBusy.isExplicitUserDuration)) {
          const cappedMinutes = Math.min(1440, Math.max(15, modelPauseMinutes));
          applyAiTemporaryPause(
            cappedMinutes,
            modelPauseReason || '对话中识别到用户需要暂时休息/免打扰',
            pauseNowMs,
            {
              sourceMessageId: sourceMsgId,
              sourceAiId: activeCharacter.id,
              category: 'ai_inferred',
            }
          );
        }
      }
    } catch (dndErr) {
      console.warn('[AiReplyExecutor] Local temporary DND persistence skipped:', dndErr);
    }
  }
}
