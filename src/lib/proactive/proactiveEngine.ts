import {
  loadProactiveSettings,
  loadProactiveRuntimeState,
  saveProactiveRuntimeState,
  getCharacterProactiveRuntime,
  getActiveProactiveEpisode,
  getActiveProactivePauseState,
  clearCharacterAiInferredPause,
  getProactiveEpisodeById,
  startOrGetActiveEpisode,
  appendProactiveMessagesToEpisode,
  appendRejectedAttemptToEpisode,
  applyAiTemporaryPause,
  updateEpisodeFollowUpStep,
  markStepIdExecuted,
} from './proactiveStore';
import {
  evaluateCharacterDormancy,
  getCharacterDormancyState,
  recordMinimalDailyEval,
} from './proactiveDormancy';
import { detectLifeSignals, markLifeSignalEmitted } from './proactiveLifeSignals';
import {
  validateAndNormalizeProactiveResponse,
  mapStructuredToLegacyAction,
  describeInterventionOutcome,
} from './proactiveSchema';
import {
  expireStaleTopics,
  getActiveOngoingTopics,
  isTopicClosedOrSuppressed,
  syncOngoingTopicsFromLifeEvents,
  correlateMultiEventTopics,
  selectReviewCandidates,
  recordTopicFeedback,
  evaluateTopicRestraint,
} from './ongoingTopicsStore';
import { buildProactiveMemoryContext } from '../UnifiedMemoryRetriever';
import {
  scheduleNativeFollowUpStep,
  scheduleNativeFollowUpAt,
  syncProactiveStateToNative,
  getNativeDeviceLifeState,
} from './proactiveNativeBridge';
import {
  loadCharacters,
  loadUserProfile,
  loadMenstrualData,
  loadPermissions,
  loadApiConfig,
} from '../storage';
import { weatherService } from '../weatherService';
import { systemNativeService } from '../systemNativeService';
import { proactiveGate } from './ProactiveGate';
import { apiFetch, ensureBackendReady } from '../localBackend';
import {
  getRecentChatMessages,
  getMessagesByIds,
  getLatestInteractionTimestamps,
} from '../chatDb';
import { getLifeEventsSync, updateLifeEvent } from '../lifeState/lifeStateStore';
import { deviceContextManager } from '../agent/DeviceContextManager';
import { permissionManager } from '../agent/PermissionManager';
import { aiCapabilityGuard, getLocalDateStr } from '../agent/AiCapabilityGuard';
import { activityLogger } from '../agent/ActivityLogger';
import { backgroundEvaluationStore, BackgroundEvaluationDecision } from '../agent/BackgroundEvaluationStore';
import { getAiMemoryChunks } from '../aiMemoryVaultDb';
import { attachMessageIdsToApiLog } from '../apiLogger';
import { nativeNotificationService } from '../NativeNotificationService';
import { aiReplyTaskManager } from '../aiReply/AiReplyTaskManager';
import { sanitizeReplyText } from '../thinkCleaner';
import { isAiInOfflineMode } from '../offline/offlineInteractionState';
import {
  ChatMessage,
  ProactiveAction,
  ProactiveEpisode,
  ProactiveFollowUpStep,
  ProactivePlanDecision,
  ProactiveStructuredContextMessage,
} from '../../types';

export interface ProactiveTriggerCandidate {
  characterId: string;
  triggerType:
    | 'inactivity_timeout'
    | 'weather_alert'
    | 'menstrual_care'
    | 'greeting'
    | 'important_event'
    | 'followup_topic'
    | 'device_life_event'
    | 'life_event_followup'
    | 'app_usage'
    | 'life_signal'
    | 'autonomous_chat';
  priority: 'high' | 'medium' | 'low';
  eventId: string; // Unique deduplication ID
  eventData: any;
}

const LAST_SELECTED_CHAR_KEY = 'proactive_last_selected_char_v1';

function getLastSelectedCharId(): string {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_SELECTED_CHAR_KEY) || '' : '';
  } catch {
    return '';
  }
}

function setLastSelectedCharId(charId: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LAST_SELECTED_CHAR_KEY, charId || '');
    }
  } catch {
    // ignore
  }
}

export interface LocalReviewResult {
  approved: boolean;
  rejectReason?: string;
  suggestedNextAction?: string;
  nextCheckDelayMinutes?: number;
}

function normalizeForSimilarity(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/[\s~～!！?？。.,，、;；:："'“”‘’()（）\[\]\n\r]/g, '');
}

function computeBigramSimilarity(a: string, b: string): number {
  const s1 = normalizeForSimilarity(a);
  const s2 = normalizeForSimilarity(b);
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length >= 6 && s2.length >= 6 && (s1.includes(s2) || s2.includes(s1))) {
    return Math.min(s1.length, s2.length) / Math.max(s1.length, s2.length) >= 0.65 ? 0.85 : 0.4;
  }
  const bigrams1 = new Set<string>();
  const bigrams2 = new Set<string>();
  for (let i = 0; i < s1.length - 1; i++) bigrams1.add(s1.slice(i, i + 2));
  for (let i = 0; i < s2.length - 1; i++) bigrams2.add(s2.slice(i, i + 2));
  if (bigrams1.size === 0 || bigrams2.size === 0) return 0;
  let intersection = 0;
  for (const bg of bigrams1) {
    if (bigrams2.has(bg)) intersection++;
  }
  return (2 * intersection) / (bigrams1.size + bigrams2.size);
}

class ProactiveEngine {
  private static instance: ProactiveEngine;
  private isChecking = false;

  private constructor() {}

  public static getInstance(): ProactiveEngine {
    if (!ProactiveEngine.instance) {
      ProactiveEngine.instance = new ProactiveEngine();
    }
    return ProactiveEngine.instance;
  }

  /**
   * Build dynamic episode context:
   * - Frozen base 30 messages from when the episode started (NEVER truncated by slice(-30))
   * - Plus ALL proactive messages sent inside this episode in chronological order
   */
  public async buildEpisodeStructuredContext(
    characterId: string,
    episode?: ProactiveEpisode | null
  ): Promise<{
    baseMessages: ChatMessage[];
    episodeProactiveMessages: ChatMessage[];
    structuredMessages: ProactiveStructuredContextMessage[];
  }> {
    let baseMessages: ChatMessage[] = [];
    let episodeProactiveMessages: ChatMessage[] = [];

    if (episode && episode.baseMessageIds.length > 0) {
      baseMessages = await getMessagesByIds(characterId, episode.baseMessageIds).catch(() => []);
      // Merge newer real messages saved after the episode started so context stays fresh
      const latestMessages = await getRecentChatMessages(characterId, 15).catch(() => []);
      const seenBase = new Set(baseMessages.map((m) => m.id));
      for (const lm of latestMessages) {
        if (!seenBase.has(lm.id)) {
          baseMessages.push(lm);
          seenBase.add(lm.id);
        }
      }
      baseMessages.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    } else {
      baseMessages = await getRecentChatMessages(characterId, 30).catch(() => []);
    }

    if (episode && episode.proactiveMessageIds.length > 0) {
      episodeProactiveMessages = await getMessagesByIds(
        characterId,
        episode.proactiveMessageIds
      ).catch(() => []);
    }

    const baseIdSet = new Set(baseMessages.map((m) => m.id));
    const episodeProactiveIdSet = new Set(episodeProactiveMessages.map((m) => m.id));

    const combinedMap = new Map<string, ProactiveStructuredContextMessage>();

    for (const msg of baseMessages) {
      const isCurrEp = episodeProactiveIdSet.has(msg.id);
      combinedMap.set(msg.id, {
        id: msg.id,
        sender: msg.sender,
        text: msg.text || '',
        timestamp: msg.timestamp,
        isProactive: Boolean(msg.isProactive),
        proactiveMeta: msg.proactiveMeta,
        turnId: msg.turnId,
        turnBubbleIndex: msg.turnBubbleIndex,
        turnTotalBubbles: msg.turnTotalBubbles,
        sourceType: msg.sourceType,
        contextRole: isCurrEp
          ? 'current_episode_proactive'
          : msg.isProactive
          ? 'prior_proactive'
          : 'base_history',
      });
    }

    for (const msg of episodeProactiveMessages) {
      if (!baseIdSet.has(msg.id) || !combinedMap.has(msg.id)) {
        combinedMap.set(msg.id, {
          id: msg.id,
          sender: msg.sender,
          text: msg.text || '',
          timestamp: msg.timestamp,
          isProactive: true,
          proactiveMeta: {
            ...(msg.proactiveMeta || {}),
            episodeId: msg.proactiveMeta?.episodeId || episode?.episodeId,
          },
          turnId: msg.turnId,
          turnBubbleIndex: msg.turnBubbleIndex,
          turnTotalBubbles: msg.turnTotalBubbles,
          sourceType: msg.sourceType,
          contextRole: 'current_episode_proactive',
        });
      }
    }

    const structuredMessages = Array.from(combinedMap.values()).sort(
      (a, b) => (a.timestamp || 0) - (b.timestamp || 0)
    );

    return {
      baseMessages,
      episodeProactiveMessages,
      structuredMessages,
    };
  }

  /**
   * Local Review Guard ("Review" in Plan-Review-Execute-Reflect):
   * Checks model decision, quiet/sleep guards, repetition vs prior episode & rejected attempts,
   * and ungrounded backward-reference phrases when user has not replied.
   */
  public reviewProactiveCandidateLocally(params: {
    characterId: string;
    candidate: ProactiveTriggerCandidate;
    decision: ProactivePlanDecision;
    episode: ProactiveEpisode;
    baseMessages: ChatMessage[];
    episodeProactiveMessages: ChatMessage[];
    isQuietHours: boolean;
  }): LocalReviewResult {
    const { characterId, candidate, decision, episode, baseMessages, episodeProactiveMessages, isQuietHours } =
      params;

    if (decision.action === 'WAIT') {
      return {
        approved: false,
        rejectReason: decision.decisionSummary || '模型主动决定暂缓发送 (WAIT)',
        suggestedNextAction: decision.suggestedNextAction || '等待合适时机再继续判断',
        nextCheckDelayMinutes: decision.nextCheckAt
          ? Math.max(15, Math.round((decision.nextCheckAt - Date.now()) / 60000))
          : 90,
      };
    }

    if (decision.action === 'END_EPISODE') {
      return {
        approved: false,
        rejectReason: decision.decisionSummary || '模型判定本轮主动会话已可自然结束 (END_EPISODE)',
        suggestedNextAction: decision.suggestedNextAction || '等待用户下次发起新对话',
      };
    }

    const cleanCandidate = sanitizeReplyText(decision.candidateText || '').trim();
    if (!cleanCandidate) {
      return {
        approved: false,
        rejectReason: '候选消息正文为空，禁止发送空消息或模板兜底句',
        suggestedNextAction: '若无合适表达应返回 WAIT，而非空文本',
        nextCheckDelayMinutes: 60,
      };
    }

    // Per-AI Offline Mode Mutual Exclusion
    if (isAiInOfflineMode(characterId)) {
      return {
        approved: false,
        rejectReason: '角色当前正在线下模式共处中，暂停微信主动消息',
        suggestedNextAction: '等待线下模式结束后重新计算间隔',
      };
    }

    // Check if normal AI reply task is running right now
    if (aiReplyTaskManager.isCharacterThinking(characterId)) {
      return {
        approved: false,
        rejectReason: '角色正在进行正常对话回复，暂停插入主动消息',
        suggestedNextAction: '等待正常回复结束后再评估',
        nextCheckDelayMinutes: 15,
      };
    }

    // Quiet / sleeping user state check (allow high-priority alerts only when allowed)
    const userStateLower = (decision.inferredUserState || '').toLowerCase();
    const hour = new Date().getHours();
    const isNightLate = hour >= 23 || hour < 7;
    if (
      candidate.priority !== 'high' &&
      (isQuietHours || (isNightLate && /(睡|休息|sleep|asleep|休息中)/i.test(userStateLower)))
    ) {
      return {
        approved: false,
        rejectReason: '当前处于夜间/免打扰或推测用户已休息状态，避免打扰',
        suggestedNextAction: '推迟至白天活跃时段再发起关怀',
        nextCheckDelayMinutes: 180,
      };
    }

    // Guard ungrounded backward-references when user hasn't replied in this episode
    const userHasNotRepliedInEpisode = !episode.answeredAt;
    if (userHasNotRepliedInEpisode && episode.sentCount > 0) {
      const ungroundedRegex = /(你刚才|刚不是|别生气|生气了吗|别不理我|为什么不回|怎么不理我|怎么又)/;
      const latestUserMsg = [...baseMessages].reverse().find((m) => m.sender === 'user');
      const recentUserText = latestUserMsg?.text || '';
      const userMsgVeryOld = !latestUserMsg || Date.now() - latestUserMsg.timestamp > 30 * 60000;

      if (ungroundedRegex.test(cleanCandidate) && (userMsgVeryOld || !recentUserText)) {
        return {
          approved: false,
          rejectReason: '候选消息出现“你刚才/怎么又/别生气/别不理我”等无根据回溯或施压表达（用户在本轮尚未回复）',
          suggestedNextAction: '去掉无根据的前情臆测与情绪施压，改为独立自然的轻量关心或换个话题',
        };
      }
    }

    // Guard repetition against already-sent messages in this episode
    for (const prevMsg of episodeProactiveMessages) {
      const sim = computeBigramSimilarity(cleanCandidate, prevMsg.text || '');
      if (sim >= 0.52) {
        return {
          approved: false,
          rejectReason: `与本轮已发送主动消息「${(prevMsg.text || '').slice(0, 24)}...」高度重复 (相似度 ${(sim * 100).toFixed(0)}%)`,
          suggestedNextAction: '换一个全新切入点或选择 WAIT，不要反复叮嘱同一件事',
        };
      }
    }

    // Guard repetition against rejected candidates in this episode
    for (const rej of episode.rejectedAttempts) {
      if (!rej.candidateText) continue;
      const sim = computeBigramSimilarity(cleanCandidate, rej.candidateText);
      if (sim >= 0.55) {
        return {
          approved: false,
          rejectReason: `与本轮先前被驳回的候选文案高度相似 (相似度 ${(sim * 100).toFixed(0)}%)`,
          suggestedNextAction: rej.suggestedNextAction || '完全变换表达方向或选择 WAIT',
        };
      }
    }

    // Guard synonymous internal multi-line repeats inside one candidate (e.g. 3 identical reminders)
    const candidateLines = cleanCandidate
      .split(/\n+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (candidateLines.length >= 2) {
      for (let i = 0; i < candidateLines.length; i++) {
        for (let j = i + 1; j < candidateLines.length; j++) {
          if (computeBigramSimilarity(candidateLines[i], candidateLines[j]) >= 0.65) {
            return {
              approved: false,
              rejectReason: '单次主动消息内出现多句同义重复表达',
              suggestedNextAction: '精简为 1~2 条有递进信息量的自然短句',
            };
          }
        }
      }
    }

    return { approved: true };
  }

  /**
   * Main Evaluation Loop: Checks triggers and executes Plan -> Review -> Execute -> Reflect
   */
  public async checkAndTriggerProactiveMessages(): Promise<{ triggeredCount: number }> {
    if (aiCapabilityGuard.isPaused()) return { triggeredCount: 0 };
    if (this.isChecking) return { triggeredCount: 0 };
    this.isChecking = true;

    try {
      const settings = loadProactiveSettings();
      if (!settings.enabled || aiCapabilityGuard.isPaused()) {
        return { triggeredCount: 0 };
      }

      const runtimeState = loadProactiveRuntimeState();
      const now = new Date();
      const todayStr = getLocalDateStr(now.getTime());
      const currentTimeStr = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const isQuietHours = this.isInQuietHours(currentTimeStr, settings.quietHours);

      const characters = loadCharacters();
      if (!characters || characters.length === 0) return { triggeredCount: 0 };

      const weatherData = settings.weather.enabled
        ? await weatherService.getWeather(false).catch(() => null)
        : null;
      const batteryData = settings.deviceEvents.enabled
        ? await systemNativeService.getBattery({ caller: 'ai' }).catch(() => ({ level: 100, isCharging: false, isSupported: false }))
        : { level: 100, isCharging: false, isSupported: false };
      const deviceContext = settings.appUsage?.enabled !== false
        ? await deviceContextManager.getContext({ caller: 'ai' }).catch(() => null)
        : null;
      const perms = loadPermissions();
      const isMenstrualPermittedGlobal = Boolean(perms?.appAccess?.menstrualData);
      const menstrualData = settings.menstrual.enabled && isMenstrualPermittedGlobal ? loadMenstrualData() : null;
      const userProfile = loadUserProfile();
      const apiConfig = loadApiConfig();

      let triggeredCount = 0;

      // Fair multi-character round-robin rotation starting after the last selected character
      const lastSelectedId = getLastSelectedCharId();
      const lastIdx = lastSelectedId ? characters.findIndex((c) => c.id === lastSelectedId) : -1;
      const orderedCharacters =
        lastIdx >= 0
          ? [...characters.slice(lastIdx + 1), ...characters.slice(0, lastIdx + 1)]
          : characters;

      for (const char of orderedCharacters) {
        const perAiConfig = settings.perAiConfigs[char.id];
        const backgroundDecisionPerm = permissionManager.checkAiPermission(char.id, 'background_ai_decision');
        const contextCarePerm = permissionManager.checkAiPermission(char.id, 'context_care');
        const batteryPerm = permissionManager.checkAiPermission(char.id, 'battery_network');
        const appAwarenessPerm = permissionManager.checkAiPermission(char.id, 'app_awareness');

        const contextTypesUsed: string[] = ['chat_history'];
        if (settings.weather.enabled && weatherData) contextTypesUsed.push('weather');
        if (batteryPerm !== 'DENY' && batteryData.isSupported) contextTypesUsed.push('battery');
        if (appAwarenessPerm !== 'DENY' && deviceContext) contextTypesUsed.push('app_usage');
        if (contextCarePerm !== 'DENY') contextTypesUsed.push('long_term_memory', 'life_events');

        if (backgroundDecisionPerm === 'DENY') {
          backgroundEvaluationStore.recordEvaluation({
            aiId: char.id,
            aiName: char.name,
            contextTypesUsed: [],
            decision: 'BLOCKED',
            triggered: false,
            skipOrRejectReason: 'AI 独立权限【background_ai_decision (后台 AI 评估与状态关怀决策)】已设为禁止',
            executionResult: 'BLOCKED',
            source: 'foreground_tick',
          });
          continue;
        }

        let charRuntime = getCharacterProactiveRuntime(char.id, runtimeState);

        if (!charRuntime.lastUserMsgAt || !charRuntime.lastConversationAt) {
          try {
            const realTimestamps = await getLatestInteractionTimestamps(char.id);
            if (realTimestamps.lastUserMsgAt && realTimestamps.lastUserMsgAt > (charRuntime.lastUserMsgAt || 0)) {
              charRuntime.lastUserMsgAt = realTimestamps.lastUserMsgAt;
            }
            if (realTimestamps.lastConversationAt && realTimestamps.lastConversationAt > (charRuntime.lastConversationAt || 0)) {
              charRuntime.lastConversationAt = realTimestamps.lastConversationAt;
            }
          } catch (e) {
            console.warn('[proactiveEngine] Failed to query latest interaction timestamps:', e);
          }
        }

        // Module 08: Strict dormancy check BEFORE loading memory, life events, or calling API
        const dormState = getCharacterDormancyState(char.id);
        const effectiveLastUserAt = Math.max(dormState.lastUserMsgAt || 0, charRuntime.lastUserMsgAt || 0);
        const dormancy = evaluateCharacterDormancy(
          { ...dormState, lastUserMsgAt: effectiveLastUserAt },
          now.getTime()
        );
        if (!dormancy.allowProactiveEval) {
          backgroundEvaluationStore.recordEvaluation({
            aiId: char.id,
            aiName: char.name,
            contextTypesUsed: [],
            decision: 'SKIP',
            triggered: false,
            skipOrRejectReason: `休眠策略拦截：${dormancy.reason}`,
            executionResult: 'SKIPPED',
            source: 'foreground_tick',
          });
          continue;
        }

        // Evaluate active episode wait schedule (if episode opted for WAIT)
        const existingActiveEpisode = getActiveProactiveEpisode(char.id);
        const activeWaitUntil = existingActiveEpisode?.waitExpiresAt || existingActiveEpisode?.nextCheckAt || 0;
        const isWaitingEpisode = Boolean(activeWaitUntil && activeWaitUntil > Date.now());

        const candidates: ProactiveTriggerCandidate[] = [];

        // Module 01: Dynamic life signals from REAL native device state (NEVER hardcode unlocked: true)
        if (appAwarenessPerm !== 'DENY' && deviceContext) {
          const activePauseForChar = getActiveProactivePauseState(now.getTime(), char.id);
          const nativeLife = await getNativeDeviceLifeState();
          const lifeSignals = detectLifeSignals({
            nowMs: now.getTime(),
            screenOn: nativeLife.available ? nativeLife.screenOn : undefined,
            unlocked: nativeLife.available ? nativeLife.unlocked : undefined,
            lastLockAt: nativeLife.available ? nativeLife.lastLockAt : undefined,
            lastUnlockAt: nativeLife.available ? nativeLife.lastUnlockAt : undefined,
            lastScreenOnAt: nativeLife.available ? nativeLife.lastScreenOnAt : undefined,
            lastScreenOffAt: nativeLife.available ? nativeLife.lastScreenOffAt : undefined,
            currentAppPackage: nativeLife.available ? nativeLife.currentAppPackage : undefined,
            currentAppCategory: nativeLife.available ? nativeLife.currentAppCategory : undefined,
            currentAppDurationMinutes: nativeLife.available ? nativeLife.currentAppDurationMinutes : undefined,
            previousAppPackage: nativeLife.available ? nativeLife.previousAppPackage : undefined,
            previousAppCategory: nativeLife.available ? nativeLife.previousAppCategory : undefined,
            previousSessionMinutes: nativeLife.available ? nativeLife.previousSessionMinutes : undefined,
            continuousActiveMinutes:
              nativeLife.available && typeof nativeLife.continuousActiveMinutes === 'number'
                ? nativeLife.continuousActiveMinutes
                : deviceContext.foregroundDurationMinutes || 0,
            lastUserChatAt: effectiveLastUserAt,
            activeAiPause: activePauseForChar,
          });
          for (const sig of lifeSignals) {
            if (sig.shouldReevalAiSleepPause && activePauseForChar?.source === 'AI_INFERRED') {
              clearCharacterAiInferredPause(char.id);
            }
            if (!charRuntime.handledEventIds.includes(sig.eventId)) {
              candidates.push({
                characterId: char.id,
                triggerType: 'life_signal',
                priority: sig.type === 'sleep_reeval' || sig.type === 'possible_wake_up' ? 'high' : 'medium',
                eventId: sig.eventId,
                eventData: {
                  signalType: sig.type,
                  summary: sig.summary,
                  durationMinutes: sig.durationMinutes,
                  appCategory: sig.appCategory,
                },
              });
            }
          }
        }

        // 1. Weather Alert Candidate
        if (settings.weather.enabled && weatherData) {
          if (weatherData.alerts && weatherData.alerts.length > 0 && settings.weather.severeWeather) {
            const firstAlert = weatherData.alerts[0];
            const eventId = `weather_alert_${todayStr}_${firstAlert.title}`;
            if (!charRuntime.handledEventIds.includes(eventId)) {
              candidates.push({
                characterId: char.id,
                triggerType: 'weather_alert',
                priority: 'high',
                eventId,
                eventData: {
                  weatherEventTitle: firstAlert.title,
                  weatherSummary: firstAlert.description || '官方发布极端天气预警',
                  weatherData,
                },
              });
            }
          } else if (
            settings.weather.rainSoon &&
            ((weatherData.precipProbability ?? 0) >= 65 || weatherData.condition?.includes('雨'))
          ) {
            const eventId = `weather_rain_${todayStr}_${Math.floor(now.getHours() / 4)}`;
            if (!charRuntime.handledEventIds.includes(eventId)) {
              candidates.push({
                characterId: char.id,
                triggerType: 'weather_alert',
                priority: 'medium',
                eventId,
                eventData: {
                  weatherEventTitle: '即将降雨/出行雨具提醒',
                  weatherSummary: `当前降水概率 ${weatherData.precipProbability ?? 70}%，天气: ${weatherData.condition}`,
                  weatherData,
                },
              });
            }
          }
        }

        // 2. Menstrual Care Candidate (requires context_care !== DENY & menstrual_health !== DENY)
        const menstrualAiPermLevel = permissionManager.checkAiPermission(char.id, 'menstrual_health');
        const isMenstrualAuthorized =
          contextCarePerm !== 'DENY' &&
          isMenstrualPermittedGlobal &&
          settings.menstrual.enabled &&
          menstrualAiPermLevel !== 'DENY' &&
          menstrualData?.aiAccessEnabled !== false &&
          (settings.menstrual.allowedCharacterIds.includes(char.id) || settings.allowAllCharacters);

        const lastPeriodStart =
          (menstrualData as any)?.lastPeriodStartDate ||
          (menstrualData?.records && menstrualData.records.length > 0
            ? menstrualData.records[menstrualData.records.length - 1].startDate
            : undefined);
        if (isMenstrualAuthorized && menstrualData && lastPeriodStart) {
          contextTypesUsed.push('menstrual');
          const daysBefore = settings.menstrual.daysBefore ?? 2;
          const nextPeriodEst = this.calculateNextPeriodDays(menstrualData);
          if (nextPeriodEst !== null && nextPeriodEst <= daysBefore && nextPeriodEst >= 0) {
            const eventId = `menstrual_${todayStr}_pre${nextPeriodEst}d`;
            if (!charRuntime.handledEventIds.includes(eventId)) {
              candidates.push({
                characterId: char.id,
                triggerType: 'menstrual_care',
                priority: 'medium',
                eventId,
                eventData: {
                  daysBefore: nextPeriodEst,
                  stage: 'pre_period',
                },
              });
            }
          }
        }

        // 3. Important Events & Dates Candidate (gated by context_care)
        if (contextCarePerm !== 'DENY' && settings.importantEvents.enabled) {
          for (const customEvt of settings.importantEvents.customEvents || []) {
            const daysRemaining = this.calculateDaysToDate(customEvt.date, todayStr);
            if (daysRemaining !== null && daysRemaining <= customEvt.remindBeforeDays && daysRemaining >= 0) {
              const eventId = `important_evt_${customEvt.id}_${todayStr}`;
              if (!charRuntime.handledEventIds.includes(eventId)) {
                candidates.push({
                  characterId: char.id,
                  triggerType: 'important_event',
                  priority: 'medium',
                  eventId,
                  eventData: {
                    eventTitle: customEvt.title,
                    eventDate: customEvt.date,
                    daysRemaining,
                    eventType: customEvt.type,
                  },
                });
              }
            }
          }
        }

        // Module 09: Expire stale ongoing topics for this character (never touches chat history)
        expireStaleTopics(char.id, now.getTime());

        // 4. Follow-up Topics Candidate (gated by context_care & OngoingTopic validity/restraint)
        if (contextCarePerm !== 'DENY' && settings.followupTopics.enabled) {
          for (const item of settings.followupTopics.items || []) {
            if (item.status === 'pending' && !item.hasFollowedUp && item.targetDateStr <= todayStr) {
              if (
                isTopicClosedOrSuppressed(char.id, item.title, now.getTime()) ||
                evaluateTopicRestraint(char.id, item.title).restrained
              ) {
                continue;
              }
              const eventId = `followup_${item.id}`;
              if (!charRuntime.handledEventIds.includes(eventId)) {
                candidates.push({
                  characterId: char.id,
                  triggerType: 'followup_topic',
                  priority: 'medium',
                  eventId,
                  eventData: {
                    topicTitle: item.title,
                    targetDateStr: item.targetDateStr,
                  },
                });
              }
            }
          }
        }

        // 5. Inactivity Timeout Candidate (default 3h; no 2× unreplied doubling)
        if (settings.inactivity.enabled && effectiveLastUserAt > 0) {
          const hoursInactive = (Date.now() - effectiveLastUserAt) / 3600000;
          const targetInactivity = perAiConfig?.inactivityHours || settings.inactivity.hours || 3;

          if (hoursInactive >= targetInactivity) {
            const minCooldownHours = Math.max(0.75, (settings.minCooldownMinutes || 45) / 60);
            const hoursSinceLastProactive = (Date.now() - charRuntime.lastProactiveMsgAt) / 3600000;

            if (hoursSinceLastProactive >= minCooldownHours) {
              const eventId = `inactivity_${char.id}_${Math.floor(Date.now() / (3 * 3600000))}`;
              if (!charRuntime.handledEventIds.includes(eventId)) {
                candidates.push({
                  characterId: char.id,
                  triggerType: 'inactivity_timeout',
                  priority: 'low',
                  eventId,
                  eventData: {
                    hoursInactive: Math.max(1, Math.floor(hoursInactive)),
                  },
                });
              }
            }
          }
        }

        // 6. Time Greetings Candidate
        if (settings.greetings.enabled) {
          const currentHour = now.getHours();
          const currentMin = now.getMinutes();

          let greetingType: 'morning' | 'noon' | 'night' | null = null;
          if (settings.greetings.morning && currentHour >= 6 && currentHour < 9) {
            greetingType = 'morning';
          } else if (settings.greetings.noon && currentHour >= 11 && currentMin >= 30 && currentHour <= 13) {
            greetingType = 'noon';
          } else if (
            settings.greetings.night &&
            currentHour >= 21 &&
            (currentHour < 23 || (currentHour === 23 && currentMin <= 30))
          ) {
            greetingType = 'night';
          }

          if (greetingType) {
            const eventId = `greeting_${greetingType}_${todayStr}_${char.id}`;
            const chattedRecently = Date.now() - charRuntime.lastConversationAt < 30 * 60000;

            if (!chattedRecently && !charRuntime.handledEventIds.includes(eventId)) {
              candidates.push({
                characterId: char.id,
                triggerType: 'greeting',
                priority: 'low',
                eventId,
                eventData: {
                  greetingType,
                },
              });
            }
          }
        }

        // 7. Life & Device Events Candidate (gated by battery_network)
        if (settings.deviceEvents.enabled && batteryPerm !== 'DENY') {
          if (
            settings.deviceEvents.lowBattery &&
            batteryData.level <= 15 &&
            !batteryData.isCharging &&
            batteryData.isSupported
          ) {
            const eventId = `device_battery_${todayStr}_${char.id}`;
            if (!charRuntime.handledEventIds.includes(eventId)) {
              candidates.push({
                characterId: char.id,
                triggerType: 'device_life_event',
                priority: 'low',
                eventId,
                eventData: {
                  deviceSubtype: 'low_battery',
                  batteryLevel: batteryData.level,
                  isCharging: batteryData.isCharging,
                },
              });
            }
          }
        }

        // Screen Usage Duration Candidate (gated by app_awareness)
        if (
          appAwarenessPerm !== 'DENY' &&
          settings.appUsage?.enabled !== false &&
          deviceContext &&
          deviceContext.foregroundDurationMinutes >= 120
        ) {
          const screenUsageEventId = `app_usage_screen_${todayStr}_${Math.floor(Date.now() / (4 * 3600000))}`;
          if (!charRuntime.handledEventIds.includes(screenUsageEventId)) {
            candidates.push({
              characterId: char.id,
              triggerType: 'app_usage',
              priority: 'medium',
              eventId: screenUsageEventId,
              eventData: {
                durationMinutes: deviceContext.foregroundDurationMinutes,
                totalScreenTimeMinutes: deviceContext.totalScreenTimeMinutes,
                appUsageTimeMinutes: deviceContext.appUsageTimeMinutes,
                currentApp: deviceContext.currentApp,
              },
            });
          }
        }

        // 8. Life State Continuity Follow-up Candidate (strictly gated by context_care & isolated to char.id)
        if (
          contextCarePerm !== 'DENY' &&
          settings.lifeState?.enabled !== false &&
          settings.lifeState?.allowProactiveFollowup !== false
        ) {
          const activeEvents = getLifeEventsSync({
            status: ['pending', 'ongoing', 'waiting'],
            characterId: char.id,
          });
          syncOngoingTopicsFromLifeEvents(char.id, activeEvents, now.getTime());

          const nowMs = Date.now();
          for (const lifeEvt of activeEvents) {
            if (lifeEvt.followUpCount >= 5) continue;
            if (
              isTopicClosedOrSuppressed(char.id, `life_${lifeEvt.id}`, nowMs) ||
              isTopicClosedOrSuppressed(char.id, lifeEvt.title, nowMs) ||
              evaluateTopicRestraint(char.id, `life_${lifeEvt.id}`).restrained
            ) {
              continue;
            }
            const dueTime = lifeEvt.nextFollowUpAt || lifeEvt.createdAt + 3600000 * 4;
            if (nowMs >= dueTime) {
              const eventId = `life_evt_follow_${lifeEvt.id}_${todayStr}_${char.id}`;
              if (!charRuntime.handledEventIds.includes(eventId)) {
                candidates.push({
                  characterId: char.id,
                  triggerType: 'life_event_followup',
                  priority: lifeEvt.importance >= 4 ? 'high' : 'medium',
                  eventId,
                  eventData: {
                    id: lifeEvt.id,
                    title: lifeEvt.title,
                    summary: lifeEvt.summary,
                    type: lifeEvt.type,
                    latestProgress: lifeEvt.latestProgress,
                  },
                });
                break;
              }
            }
          }
        }

        // 9. Autonomous Free Chat Candidate (Module 04: no external event required)
        if (
          candidates.length === 0 &&
          settings.autonomousChat?.enabled !== false &&
          effectiveLastUserAt > 0 &&
          dormancy.tier === 'active'
        ) {
          const cooldownMs = Math.max(45, settings.minCooldownMinutes || 45) * 60000;
          const sinceLastProactive = Date.now() - (charRuntime.lastProactiveMsgAt || 0);
          const sinceLastConv = Date.now() - (charRuntime.lastConversationAt || 0);
          if (sinceLastProactive >= cooldownMs && sinceLastConv >= cooldownMs) {
            const autoEventId = `autonomous_${char.id}_${Math.floor(Date.now() / (2 * 3600000))}`;
            if (!charRuntime.handledEventIds.includes(autoEventId)) {
              candidates.push({
                characterId: char.id,
                triggerType: 'autonomous_chat',
                priority: 'low',
                eventId: autoEventId,
                eventData: {
                  hoursSinceChat: Math.max(1, Math.floor(sinceLastConv / 3600000)),
                },
              });
            }
          }
        }

        if (candidates.length === 0) {
          backgroundEvaluationStore.recordEvaluation({
            aiId: char.id,
            aiName: char.name,
            contextTypesUsed,
            decision: 'SKIP',
            triggered: false,
            skipOrRejectReason:
              contextCarePerm === 'DENY'
                ? '无待触发事件（context_care=DENY 已限制长期记忆与生活关怀触发）'
                : '无满足条件的真实触发事件',
            executionResult: 'SKIPPED',
            source: 'foreground_tick',
          });
          continue;
        }

        candidates.sort((a, b) => {
          const weight = { high: 3, medium: 2, low: 1 };
          return weight[b.priority] - weight[a.priority];
        });

        const selected = candidates[0];

        // If episode requested WAIT until nextCheckAt, allow high priority or life_signal re-eval override
        if (isWaitingEpisode && selected.priority !== 'high' && selected.triggerType !== 'life_signal') {
          backgroundEvaluationStore.recordEvaluation({
            aiId: char.id,
            aiName: char.name,
            contextTypesUsed,
            decision: 'WAIT',
            triggered: false,
            skipOrRejectReason: '主动会话处于 WAIT 延迟窗口内，暂不打扰',
            executionResult: 'SKIPPED',
            source: 'foreground_tick',
            triggerType: selected.triggerType,
            eventId: selected.eventId,
          });
          continue;
        }

        const triggerReason = this.describeCandidate(selected);

        // 1. Unified Preflight Gate Check (BEFORE any network/API call)
        const gateCheck = proactiveGate.canSendProactiveMessage({
          aiId: char.id,
          triggerType: selected.triggerType,
          priority: selected.priority,
          eventId: selected.eventId,
          sourceSystem: 'proactiveEngine',
          eventData: selected.eventData,
        });

        if (!gateCheck.allowed) {
          // Record pre-API BLOCKED attempt with apiCallMade=false, tokenUsed=0 (never pollutes when no candidate exists)
          activityLogger.upsertByEventId({
            eventId: selected.eventId,
            aiId: char.id,
            aiName: char.name,
            triggerType: selected.triggerType,
            triggerSource: 'WEB_FOREGROUND',
            triggerReason,
            requestedAction: `主动发起聊天 (${selected.triggerType})`,
            status: 'BLOCKED',
            blockReason: gateCheck.reason || '被 ProactiveGate 拦截',
            failureReason: gateCheck.reason || '被 ProactiveGate 拦截',
            apiCallMade: false,
            tokenUsed: 0,
            episodeId: existingActiveEpisode?.episodeId,
            metadata: {
              blockCategory: gateCheck.blockCategory,
              priority: selected.priority,
            },
          });

          backgroundEvaluationStore.recordEvaluation({
            aiId: char.id,
            aiName: char.name,
            contextTypesUsed,
            decision: 'BLOCKED',
            triggered: false,
            skipOrRejectReason: gateCheck.reason || '被 ProactiveGate 拦截',
            executionResult: 'BLOCKED',
            source: 'foreground_tick',
            triggerType: selected.triggerType,
            eventId: selected.eventId,
          });

          if (existingActiveEpisode) {
            appendRejectedAttemptToEpisode(existingActiveEpisode.episodeId, {
              triggerType: selected.triggerType,
              candidateText: '',
              rejectReason: gateCheck.reason || '被 ProactiveGate 拦截',
              source: 'gate',
            });
          }
          continue;
        }

        // 2. Snapshot or reuse active ProactiveEpisode (frozen base 30 messages on new episode start)
        let episode = existingActiveEpisode;
        if (!episode || episode.baseMessageIds.length === 0) {
          const baseSnapshot = await getRecentChatMessages(char.id, 30).catch(() => []);
          episode = startOrGetActiveEpisode({
            characterId: char.id,
            triggerSource: selected.triggerType,
            eventId: selected.eventId,
            initialIntent: `触发源:${selected.triggerType}`,
            initialTopic:
              selected.eventData?.topicTitle ||
              selected.eventData?.eventTitle ||
              selected.eventData?.weatherEventTitle ||
              selected.eventData?.title ||
              selected.triggerType,
            baseMessageIds: baseSnapshot.map((m) => m.id),
          });
        }

        // Record PENDING entry keyed by eventId (single record for entire attempt lifecycle)
        activityLogger.upsertByEventId({
          eventId: selected.eventId,
          aiId: char.id,
          aiName: char.name,
          triggerType: selected.triggerType,
          triggerSource: 'WEB_FOREGROUND',
          triggerReason,
          requestedAction: `主动发起聊天 (${selected.triggerType})`,
          status: 'PENDING',
          apiCallMade: false,
          tokenUsed: 0,
          episodeId: episode.episodeId,
        });

        // 3. Plan -> Review (with max 1 retry upon local review rejection) -> Execute -> Reflect
        let approvedDecision: ProactivePlanDecision | null = null;
        let lastRequestId: string | undefined;
        let totalTokenUsed = 0;
        let anyApiCallMade = false;
        let lastApiErrorMessage: string | undefined;
        let lastDecisionOutcome: 'deferred' | 'api_failed' | undefined;
        let lastRejectReason: string | undefined;
        let generatedMemoryMeta: Record<string, any> | null = null;
        const maxAttempts = 2;

        for (let attemptIdx = 0; attemptIdx < maxAttempts; attemptIdx++) {
          const latestEpisode = getActiveProactiveEpisode(char.id) || episode;
          const generated = await this.generateProactiveMessage(
            char,
            selected,
            userProfile,
            apiConfig,
            latestEpisode
          );
          if (generated.memoryRetrievalMeta) {
            generatedMemoryMeta = generated.memoryRetrievalMeta;
          }

          if (generated.requestId) lastRequestId = generated.requestId;
          if (generated.apiCallMade) anyApiCallMade = true;
          if (typeof generated.tokenUsed === 'number' && Number.isFinite(generated.tokenUsed)) {
            totalTokenUsed += generated.tokenUsed;
          }

          if (!generated.decision) {
            lastDecisionOutcome = 'api_failed';
            lastApiErrorMessage = generated.errorMessage || '模型生成失败、网络异常或返回非合法 JSON';
            appendRejectedAttemptToEpisode(latestEpisode.episodeId, {
              triggerType: selected.triggerType,
              candidateText: '',
              rejectReason: lastApiErrorMessage,
              suggestedNextAction: '等待下一次后台巡检再评估',
              source: 'model_plan',
            });
            break;
          }

          // Defer applying AI_INFERRED pause until AFTER dispatch completes so AI never self-blocks its own message.
          const pendingAiPauseMinutes = generated.decision.pauseProactiveMinutes || 0;
          const pendingAiPauseReason =
            generated.decision.decisionSummary ||
            `AI开启临时免打扰 (${pendingAiPauseMinutes}分钟)`;
          const commitAiPauseIfNeeded = () => {
            if (pendingAiPauseMinutes > 0) {
              applyAiTemporaryPause(pendingAiPauseMinutes, pendingAiPauseReason, Date.now(), {
                sourceAiId: char.id,
                category: 'ai_inferred',
              });
            }
          };

          // Handle structured cancel / close / defer immediately
          if (
            generated.decision.structuredAction === 'cancel' ||
            generated.decision.structuredAction === 'close'
          ) {
            commitAiPauseIfNeeded();
            if (dormancy.tier === 'minimal_daily') recordMinimalDailyEval(char.id, Date.now());
            lastDecisionOutcome = 'deferred';
            lastRejectReason =
              generated.decision.decisionSummary ||
              `模型返回 ${generated.decision.structuredAction}，结束本次主动流程`;
            appendRejectedAttemptToEpisode(
              latestEpisode.episodeId,
              {
                triggerType: selected.triggerType,
                candidateText: '',
                candidateIntent: generated.decision.intent,
                proposedAction: 'END_EPISODE',
                rejectReason: lastRejectReason,
                source: 'model_plan',
              },
              {
                action: 'END_EPISODE',
                inferredUserState: generated.decision.inferredUserState,
                decisionSummary: generated.decision.decisionSummary,
                endReason: generated.decision.structuredAction,
                closeEpisode: generated.decision.structuredAction === 'close',
                cancelEpisode: generated.decision.structuredAction === 'cancel',
              }
            );
            break;
          }

          // Module 10: Handle SKIP / REVIEW_LATER / DEFER (WAIT) distinctly without closing valid topics
          if (
            generated.decision.structuredAction === 'defer' ||
            generated.decision.structuredAction === 'skip' ||
            generated.decision.structuredAction === 'review_later'
          ) {
            commitAiPauseIfNeeded();
            if (dormancy.tier === 'minimal_daily') recordMinimalDailyEval(char.id, Date.now());
            const outcome = describeInterventionOutcome(generated.decision.structuredAction);
            lastDecisionOutcome = 'deferred';
            lastRejectReason =
              generated.decision.decisionSummary ||
              `模型决定 ${outcome.mode}（未保存未来预生成消息）`;
            const nowDefer = Date.now();
            const followUpAtMs =
              generated.decision.structuredAction === 'skip'
                ? null
                : generated.decision.followUpAt || null;
            const defaultDelayMs =
              generated.decision.structuredAction === 'review_later'
                ? 180 * 60000
                : generated.decision.structuredAction === 'skip'
                ? 60 * 60000
                : 90 * 60000;
            const waitExpiresAt = followUpAtMs || generated.decision.nextCheckAt || nowDefer + defaultDelayMs;
            appendRejectedAttemptToEpisode(
              latestEpisode.episodeId,
              {
                triggerType: selected.triggerType,
                candidateText: '',
                candidateIntent: generated.decision.intent,
                proposedAction: 'WAIT',
                rejectReason: lastRejectReason,
                suggestedNextAction: generated.decision.suggestedNextAction,
                source: 'model_plan',
              },
              {
                action: 'WAIT',
                inferredUserState: generated.decision.inferredUserState,
                decisionSummary: generated.decision.decisionSummary,
                suggestedNextAction: generated.decision.suggestedNextAction,
                followUpAt: followUpAtMs,
                nextCheckAt: waitExpiresAt,
                waitReason: lastRejectReason,
                waitCreatedAt: nowDefer,
                waitExpiresAt,
                waitEventId: selected.eventId,
              }
            );
            if (followUpAtMs && followUpAtMs > nowDefer) {
              void scheduleNativeFollowUpAt({
                episodeId: latestEpisode.episodeId,
                aiId: char.id,
                eventId: selected.eventId,
                targetTimestampMs: followUpAtMs,
              });
            }
            break;
          }

          const { baseMessages, episodeProactiveMessages } = await this.buildEpisodeStructuredContext(
            char.id,
            latestEpisode
          );

          const review = this.reviewProactiveCandidateLocally({
            characterId: char.id,
            candidate: selected,
            decision: generated.decision,
            episode: latestEpisode,
            baseMessages,
            episodeProactiveMessages,
            isQuietHours,
          });

          if (review.approved) {
            approvedDecision = generated.decision;
            break;
          }

          if (generated.decision.action === 'WAIT' || generated.decision.action === 'END_EPISODE') {
            if (dormancy.tier === 'minimal_daily') recordMinimalDailyEval(char.id, Date.now());
            const nowWait = Date.now();
            const waitUntil =
              generated.decision.action === 'WAIT'
                ? generated.decision.nextCheckAt || nowWait + (review.nextCheckDelayMinutes || 90) * 60000
                : undefined;
            lastDecisionOutcome = 'deferred';
            lastRejectReason = review.rejectReason || `模型决策为 ${generated.decision.action}`;
            appendRejectedAttemptToEpisode(
              latestEpisode.episodeId,
              {
                triggerType: selected.triggerType,
                candidateText: '',
                candidateIntent: generated.decision.intent,
                proposedAction: generated.decision.action,
                rejectReason: lastRejectReason,
                suggestedNextAction: generated.decision.suggestedNextAction || review.suggestedNextAction,
                source: 'model_plan',
              },
              {
                action: generated.decision.action,
                inferredUserState: generated.decision.inferredUserState,
                decisionSummary: generated.decision.decisionSummary,
                suggestedNextAction: generated.decision.suggestedNextAction,
                nextCheckAt: waitUntil,
                waitReason: generated.decision.action === 'WAIT' ? lastRejectReason : undefined,
                waitCreatedAt: generated.decision.action === 'WAIT' ? nowWait : undefined,
                waitExpiresAt: waitUntil,
                waitEventId: generated.decision.action === 'WAIT' ? selected.eventId : undefined,
                endReason: generated.decision.action === 'END_EPISODE' ? lastRejectReason : undefined,
                closeEpisode: generated.decision.action === 'END_EPISODE',
              }
            );
            break;
          }

          const isFinalAttempt = attemptIdx >= maxAttempts - 1;
          const waitDelayMins = review.nextCheckDelayMinutes || 90;
          lastDecisionOutcome = 'deferred';
          lastRejectReason = review.rejectReason || '未通过本地语义复核';
          appendRejectedAttemptToEpisode(
            latestEpisode.episodeId,
            {
              triggerType: selected.triggerType,
              candidateText: generated.decision.candidateText || '',
              candidateIntent: generated.decision.intent,
              proposedAction: generated.decision.action,
              rejectReason: lastRejectReason,
              suggestedNextAction: review.suggestedNextAction,
              source: 'local_review',
            },
            isFinalAttempt
              ? {
                  action: 'WAIT',
                  inferredUserState: generated.decision.inferredUserState,
                  decisionSummary: `二次生成仍未通过本地复核，转为 WAIT (${review.rejectReason})`,
                  suggestedNextAction: review.suggestedNextAction,
                  nextCheckAt: Date.now() + waitDelayMins * 60000,
                }
              : {
                  inferredUserState: generated.decision.inferredUserState,
                  suggestedNextAction: review.suggestedNextAction,
                }
          );
        }

        if (!approvedDecision) {
          if (lastDecisionOutcome === 'api_failed') {
            activityLogger.upsertByEventId({
              eventId: selected.eventId,
              aiId: char.id,
              aiName: char.name,
              triggerType: selected.triggerType,
              triggerSource: 'WEB_FOREGROUND',
              triggerReason,
              requestedAction: `主动发起聊天 (${selected.triggerType})`,
              status: 'API_FAILED',
              failureReason: lastApiErrorMessage || '主动消息 API 调用失败',
              apiCallMade: anyApiCallMade,
              tokenUsed: anyApiCallMade ? totalTokenUsed : 0,
              requestId: lastRequestId,
              episodeId: episode.episodeId,
            });
            backgroundEvaluationStore.recordEvaluation({
              aiId: char.id,
              aiName: char.name,
              contextTypesUsed,
              decision: 'FAILED',
              triggered: false,
              skipOrRejectReason: lastApiErrorMessage || '主动消息 API 调用失败',
              executionResult: 'FAILED',
              source: 'foreground_tick',
              triggerType: selected.triggerType,
              eventId: selected.eventId,
              requestId: lastRequestId,
            });
          } else if (lastDecisionOutcome === 'deferred') {
            activityLogger.upsertByEventId({
              eventId: selected.eventId,
              aiId: char.id,
              aiName: char.name,
              triggerType: selected.triggerType,
              triggerSource: 'WEB_FOREGROUND',
              triggerReason,
              requestedAction: `主动发起聊天 (${selected.triggerType})`,
              status: 'DEFERRED',
              failureReason: lastRejectReason || '本次主动联系已暂缓或取消',
              apiCallMade: anyApiCallMade,
              tokenUsed: anyApiCallMade ? totalTokenUsed : 0,
              requestId: lastRequestId,
              episodeId: episode.episodeId,
            });
            backgroundEvaluationStore.recordEvaluation({
              aiId: char.id,
              aiName: char.name,
              contextTypesUsed,
              decision: 'WAIT',
              triggered: false,
              skipOrRejectReason: lastRejectReason || '本次主动联系已暂缓或取消',
              executionResult: 'SKIPPED',
              source: 'foreground_tick',
              triggerType: selected.triggerType,
              eventId: selected.eventId,
              requestId: lastRequestId,
            });
          }
          continue;
        }

        if (approvedDecision && (approvedDecision.messages?.length || approvedDecision.candidateText.trim())) {
          const currentEp = getActiveProactiveEpisode(char.id) || episode;

          // Post-API / Pre-dispatch safety check: stop delivery if user state / DND changed mid-request
          const postGate = proactiveGate.canSendAfterGeneration(char.id, selected.priority);
          if (!postGate.allowed) {
            activityLogger.upsertByEventId({
              eventId: selected.eventId,
              aiId: char.id,
              aiName: char.name,
              triggerType: selected.triggerType,
              triggerSource: 'WEB_FOREGROUND',
              triggerReason,
              requestedAction: `主动发起聊天 (${selected.triggerType})`,
              status: 'GENERATED_BUT_BLOCKED',
              blockReason: postGate.reason,
              failureReason: `API已生成，但用户状态在请求期间发生变化，因此停止发送：${postGate.reason}`,
              apiCallMade: anyApiCallMade,
              tokenUsed: anyApiCallMade ? totalTokenUsed : 0,
              requestId: lastRequestId,
              episodeId: currentEp.episodeId,
            });
            backgroundEvaluationStore.recordEvaluation({
              aiId: char.id,
              aiName: char.name,
              contextTypesUsed,
              decision: 'BLOCKED',
              triggered: false,
              skipOrRejectReason: postGate.reason || '发送前状态复核拦截',
              executionResult: 'BLOCKED',
              source: 'foreground_tick',
              triggerType: selected.triggerType,
              eventId: selected.eventId,
              requestId: lastRequestId,
            });
            continue;
          }

          const explicitMessages =
            approvedDecision.messages && approvedDecision.messages.length > 0
              ? approvedDecision.messages
              : [approvedDecision.candidateText.trim()];
          const deterministicMessageIds = explicitMessages.map(
            (_, idx) => `msg_proactive_${currentEp.episodeId}_init_${idx}`
          );

          const dispatchRes = await proactiveGate.dispatchProactiveMessage({
            aiId: char.id,
            triggerType: selected.triggerType,
            priority: selected.priority,
            eventId: selected.eventId,
            sourceSystem: 'proactiveEngine',
            eventData: selected.eventData,
            proposedText: explicitMessages.join('\n'),
            explicitMessages,
            deterministicMessageIds,
            contextSummary:
              `【主动会话 ${currentEp.episodeId} | ${approvedDecision.action}】${approvedDecision.decisionSummary || selected.triggerType}`,
            thinkingProcess: approvedDecision.thinkingProcess || undefined,
            reasoningAvailable: Boolean(approvedDecision.thinkingProcess?.trim()),
            reasoningSource: (approvedDecision as any).reasoningSource,
            episodeId: currentEp.episodeId,
            stepId: 'initial',
            intent: approvedDecision.intent,
            generatedAt: Date.now(),
          });

          if (dispatchRes.sent) {
            triggeredCount++;
            setLastSelectedCharId(char.id);
            if (dormancy.tier === 'minimal_daily') recordMinimalDailyEval(char.id, Date.now());
            if (selected.triggerType === 'life_signal' && selected.eventData?.signalType) {
              markLifeSignalEmitted(selected.eventData.signalType, Date.now());
            }
            // Module 06: Apply AI_INFERRED pause ONLY AFTER current round message is persisted!
            if (approvedDecision.pauseProactiveMinutes && approvedDecision.pauseProactiveMinutes > 0) {
              applyAiTemporaryPause(
                approvedDecision.pauseProactiveMinutes,
                approvedDecision.decisionSummary ||
                  `AI开启临时免打扰 (${approvedDecision.pauseProactiveMinutes}分钟)`,
                Date.now(),
                {
                  sourceAiId: char.id,
                  category: 'ai_inferred',
                }
              );
            }
            const persistedIds =
              dispatchRes.messageIds && dispatchRes.messageIds.length > 0
                ? dispatchRes.messageIds
                : dispatchRes.messageId
                ? [dispatchRes.messageId]
                : [];

            // Module 10: Track topic-level prompt feedback (never suppresses character on 1 greeting)
            const topicKey =
              selected.eventData?.id
                ? `life_${selected.eventData.id}`
                : selected.eventData?.topicTitle || selected.eventData?.title || '';
            if (topicKey && selected.triggerType !== 'greeting') {
              const priorUnreplied = Boolean(currentEp.sentCount > 0 && !currentEp.answeredAt);
              recordTopicFeedback(char.id, topicKey, {
                prompted: true,
                ignored: priorUnreplied,
                nowMs: Date.now(),
              });
            }

            attachMessageIdsToApiLog(lastRequestId, persistedIds);
            activityLogger.upsertByEventId({
              eventId: selected.eventId,
              aiId: char.id,
              aiName: char.name,
              triggerType: selected.triggerType,
              triggerSource: 'WEB_FOREGROUND',
              triggerReason,
              requestedAction: `主动发送消息 (${persistedIds.length}条)`,
              status: 'SENT',
              apiCallMade: anyApiCallMade,
              tokenUsed: anyApiCallMade ? totalTokenUsed : 0,
              requestId: lastRequestId,
              messageIds: persistedIds,
              episodeId: currentEp.episodeId,
              metadata: generatedMemoryMeta || undefined,
            });

            const evalDecision: BackgroundEvaluationDecision = [
              'life_event_followup',
              'menstrual_care',
              'important_event',
              'followup_topic',
              'device_life_event',
              'app_usage',
              'weather_alert',
            ].includes(selected.triggerType)
              ? 'TRIGGER_CARE'
              : 'TRIGGER_MESSAGE';
            backgroundEvaluationStore.recordEvaluation({
              aiId: char.id,
              aiName: char.name,
              contextTypesUsed,
              decision: evalDecision,
              triggered: true,
              executionResult: 'SUCCESS',
              source: 'foreground_tick',
              triggerType: selected.triggerType,
              eventId: selected.eventId,
              requestId: lastRequestId,
            });

            const nowSent = Date.now();
            const followUpEnabled = settings.followUpEnabled !== false;
            const plan: ProactiveFollowUpStep[] =
              followUpEnabled && Array.isArray(approvedDecision.followUpPlan)
                ? approvedDecision.followUpPlan.slice(0, 2).map((step, idx) => ({
                    ...step,
                    status: 'pending' as const,
                    scheduledAt:
                      idx === 0 ? nowSent + (step.delayMinutes || 15) * 60000 : undefined,
                    workTag: `proactive_ep_${currentEp.episodeId}`,
                  }))
                : [];

            const nextEpisodeStatus =
              plan.length > 0 && approvedDecision.eventStatus !== 'completed'
                ? 'waiting_for_user'
                : 'completed';

            appendProactiveMessagesToEpisode(currentEp.episodeId, persistedIds, {
              intent: approvedDecision.intent,
              topic: approvedDecision.topic,
              inferredUserState: approvedDecision.inferredUserState,
              action: approvedDecision.action,
              decisionSummary: approvedDecision.decisionSummary,
              suggestedNextAction: approvedDecision.suggestedNextAction,
              nextCheckAt: approvedDecision.nextCheckAt,
              status: nextEpisodeStatus,
              followUpPlan: plan,
              followUpAt: approvedDecision.followUpAt ?? null,
              pauseProactiveMinutes: approvedDecision.pauseProactiveMinutes,
              stepId: 'initial',
            });

            // Schedule first follow-up step (+15m) on Android WorkManager (0 extra API calls when due!)
            if (plan.length > 0 && nextEpisodeStatus === 'waiting_for_user') {
              const firstStep = plan[0];
              void scheduleNativeFollowUpStep({
                episodeId: currentEp.episodeId,
                aiId: char.id,
                stepId: firstStep.stepId,
                delayMinutes: firstStep.delayMinutes || 15,
              });
            } else if (approvedDecision.followUpAt && approvedDecision.followUpAt > nowSent) {
              void scheduleNativeFollowUpAt({
                episodeId: currentEp.episodeId,
                aiId: char.id,
                eventId: selected.eventId,
                targetTimestampMs: approvedDecision.followUpAt,
              });
            }

            if (selected.triggerType === 'life_event_followup' && selected.eventData?.id) {
              const lifeEvtId = selected.eventData.id;
              const currentEvents = getLifeEventsSync();
              const target = currentEvents.find((e) => e.id === lifeEvtId);
              if (target) {
                const count = (target.followUpCount || 0) + 1;
                await updateLifeEvent(lifeEvtId, {
                  followUpCount: count,
                  lastFollowUpAt: Date.now(),
                  nextFollowUpAt: Date.now() + 3600000 * 24 * Math.min(count, 3),
                });
              }
            }
          } else {
            activityLogger.upsertByEventId({
              eventId: selected.eventId,
              aiId: char.id,
              aiName: char.name,
              triggerType: selected.triggerType,
              triggerSource: 'WEB_FOREGROUND',
              triggerReason,
              requestedAction: `主动发起聊天 (${selected.triggerType})`,
              status: 'SEND_FAILED',
              failureReason: dispatchRes.reason || '发送主动消息失败',
              apiCallMade: anyApiCallMade,
              tokenUsed: anyApiCallMade ? totalTokenUsed : 0,
              requestId: lastRequestId,
              episodeId: currentEp.episodeId,
            });
            backgroundEvaluationStore.recordEvaluation({
              aiId: char.id,
              aiName: char.name,
              contextTypesUsed,
              decision: 'FAILED',
              triggered: false,
              skipOrRejectReason: dispatchRes.reason || '发送主动消息失败',
              executionResult: 'FAILED',
              source: 'foreground_tick',
              triggerType: selected.triggerType,
              eventId: selected.eventId,
              requestId: lastRequestId,
            });
          }
        }
      }

      runtimeState.lastGlobalCheckAt = Date.now();
      saveProactiveRuntimeState(runtimeState);
      void syncProactiveStateToNative();

      return { triggeredCount };
    } catch (e) {
      console.error('Proactive engine execution error:', e);
      return { triggeredCount: 0 };
    } finally {
      this.isChecking = false;
    }
  }

  private describeCandidate(candidate: ProactiveTriggerCandidate): string {
    const d = candidate.eventData || {};
    switch (candidate.triggerType) {
      case 'weather_alert':
        return d.weatherEventTitle || d.weatherSummary || '天气变化提醒';
      case 'menstrual_care':
        return `经期预计 ${d.daysBefore ?? 2} 天后到来，准备关心`;
      case 'important_event':
        return `重要日程提醒：${d.eventTitle || '约定'} (${d.eventDate || ''})`;
      case 'followup_topic':
        return `待跟进话题：${d.topicTitle || '此前约定事项'}`;
      case 'inactivity_timeout':
        return `距离上次真实聊天已约 ${d.hoursInactive ?? 12} 小时`;
      case 'greeting':
        return `${d.greetingType === 'morning' ? '早安' : d.greetingType === 'noon' ? '午间' : '晚安'}时段问候`;
      case 'device_life_event':
        return `手机电量低 (${d.batteryLevel ?? 15}%) 提醒`;
      case 'app_usage':
        return `连续使用手机约 ${d.durationMinutes ?? 120} 分钟关怀`;
      case 'life_event_followup':
        return `生活状态连续跟进：${d.title || '近况关心'}`;
      case 'life_signal':
        return d.summary || '本地生活状态变化提醒';
      case 'autonomous_chat':
        return `自由主动聊天（距上次互动约 ${d.hoursSinceChat ?? 1} 小时）`;
      default:
        return candidate.triggerType;
    }
  }

  /**
   * Execute a pre-generated unreplied follow-up step (+15m -> +60m after previous) locally.
   * Performs ALL 9 local pre-send checks and makes ZERO AI API calls!
   */
  public async executeScheduledFollowUpStep(
    episodeId: string,
    stepId: string,
    nowMs: number = Date.now()
  ): Promise<{ sent: boolean; reason?: string; messageIds?: string[]; nextStepScheduled?: string }> {
    const guardCheck = aiCapabilityGuard.canExecute('proactive_chat');
    if (!guardCheck.allowed) {
      return { sent: false, reason: guardCheck.reason || '已开启「今天别打扰我」，定时追问已暂停' };
    }
    const ep = getProactiveEpisodeById(episodeId);
    if (!ep) {
      return { sent: false, reason: '未找到对应主动会话' };
    }

    const characters = loadCharacters();
    const charName = characters.find((c) => c.id === ep.characterId)?.name || ep.characterId;
    const stepEventId = `${ep.eventId || episodeId}_step_${stepId}`;
    const stepTriggerReason = `未回复定时追问 (${stepId}${ep.currentTopic ? ` · ${ep.currentTopic}` : ''})`;

    const gateCheck = await proactiveGate.canSendFollowUpStep({
      episodeId,
      aiId: ep.characterId,
      stepId,
      nowMs,
    });

    if (!gateCheck.allowed) {
      const remainingAfterCancel = (ep.followUpPlan || []).some(
        (s) => s.stepId !== stepId && s.status === 'pending'
      );
      updateEpisodeFollowUpStep(
        episodeId,
        stepId,
        {
          status: 'cancelled',
          cancelReason: gateCheck.reason || 'gate_blocked',
        },
        remainingAfterCancel
          ? undefined
          : {
              status: 'cancelled',
              closedAt: nowMs,
              endReason: gateCheck.reason || 'followup_blocked',
            }
      );
      activityLogger.upsertByEventId({
        eventId: stepEventId,
        aiId: ep.characterId,
        aiName: charName,
        triggerType: ep.triggerSource || 'followup_topic',
        triggerSource: 'SCHEDULED_FOLLOWUP',
        triggerReason: stepTriggerReason,
        requestedAction: `执行定时追问 (${stepId})`,
        status: 'BLOCKED',
        blockReason: gateCheck.reason,
        failureReason: gateCheck.reason,
        apiCallMade: false,
        tokenUsed: 0,
        episodeId,
        timestamp: nowMs,
      });
      return { sent: false, reason: gateCheck.reason };
    }

    const plan = ep.followUpPlan || [];
    const stepIndex = plan.findIndex((s) => s.stepId === stepId);
    const step = stepIndex >= 0 ? plan[stepIndex] : null;
    if (!step || step.status !== 'pending' || step.messages.length === 0) {
      return { sent: false, reason: '追问步骤无效或已取消' };
    }

    const deterministicMessageIds = step.messages.map(
      (_, idx) => `msg_proactive_${episodeId}_${stepId}_${idx}`
    );

    const dispatchRes = await proactiveGate.dispatchProactiveMessage({
      aiId: ep.characterId,
      triggerType: ep.triggerSource || 'inactivity_timeout',
      priority: 'low',
      eventId: ep.eventId || `${episodeId}_${stepId}`,
      sourceSystem: 'proactiveEngine',
      proposedText: step.messages.join('\n'),
      explicitMessages: step.messages,
      deterministicMessageIds,
      episodeId,
      stepId,
      intent: ep.currentIntent || '未回复轻量追问',
      generatedAt: nowMs,
      isFollowUpStep: true,
      skipTypingDelay: true,
      nowMs,
    });

    if (!dispatchRes.sent) {
      const remainingAfterFail = (ep.followUpPlan || []).some(
        (s) => s.stepId !== stepId && s.status === 'pending'
      );
      updateEpisodeFollowUpStep(
        episodeId,
        stepId,
        {
          status: 'failed',
          failureReason: dispatchRes.reason || 'send_failed',
        },
        remainingAfterFail
          ? undefined
          : {
              status: 'closed',
              closedAt: nowMs,
              endReason: dispatchRes.reason || 'followup_failed',
            }
      );
      activityLogger.upsertByEventId({
        eventId: stepEventId,
        aiId: ep.characterId,
        aiName: charName,
        triggerType: ep.triggerSource || 'followup_topic',
        triggerSource: 'SCHEDULED_FOLLOWUP',
        triggerReason: stepTriggerReason,
        requestedAction: `执行定时追问 (${stepId})`,
        status: 'SEND_FAILED',
        failureReason: dispatchRes.reason || '发送定时追问失败',
        apiCallMade: false,
        tokenUsed: 0,
        episodeId,
        timestamp: nowMs,
      });
      return { sent: false, reason: dispatchRes.reason };
    }

    markStepIdExecuted(episodeId, stepId);

    const sentMsgIds = dispatchRes.messageIds || deterministicMessageIds;
    activityLogger.upsertByEventId({
      eventId: stepEventId,
      aiId: ep.characterId,
      aiName: charName,
      triggerType: ep.triggerSource || 'followup_topic',
      triggerSource: 'SCHEDULED_FOLLOWUP',
      triggerReason: stepTriggerReason,
      requestedAction: `执行定时追问 (${stepId} · ${sentMsgIds.length}条)`,
      status: 'SENT',
      apiCallMade: false,
      tokenUsed: 0,
      messageIds: sentMsgIds,
      episodeId,
      timestamp: nowMs,
    });

    // Determine whether a 2nd follow-up step (+60m after previous) remains
    let nextStepScheduled: string | undefined;
    const remainingStep = plan.slice(stepIndex + 1).find((s) => s.status === 'pending');

    updateEpisodeFollowUpStep(
      episodeId,
      stepId,
      {
        status: 'sent',
        executedAt: nowMs,
        messageIds: sentMsgIds,
      },
      {
        sentCount: ep.sentCount + 1,
        proactiveMessageIds: [
          ...ep.proactiveMessageIds,
          ...sentMsgIds.filter((id) => !ep.proactiveMessageIds.includes(id)),
        ],
        status: remainingStep ? 'waiting_for_user' : 'completed',
        closedAt: remainingStep ? undefined : nowMs,
      }
    );

    if (remainingStep) {
      const delayMins = remainingStep.delayAfterPreviousMinutes || 60;
      updateEpisodeFollowUpStep(episodeId, remainingStep.stepId, {
        scheduledAt: nowMs + delayMins * 60000,
      });
      nextStepScheduled = remainingStep.stepId;
      void scheduleNativeFollowUpStep({
        episodeId,
        aiId: ep.characterId,
        stepId: remainingStep.stepId,
        delayMinutes: delayMins,
      });
    }

    return {
      sent: true,
      messageIds: dispatchRes.messageIds,
      nextStepScheduled,
    };
  }

  /**
   * Helper: Plan & Generate structured proactive decision via backend API using dynamic episode context.
   * Enforces strict JSON schema validation and handles 429/503/offline/bad-JSON safely.
   */
  public async generateProactiveMessage(
    character: any,
    candidate: ProactiveTriggerCandidate,
    userProfile: any,
    apiConfig: any,
    episodeOverride?: ProactiveEpisode | null
  ): Promise<{
    text: string;
    thinkingProcess?: string;
    decision?: ProactivePlanDecision;
    episodeId?: string;
    errorMessage?: string;
    requestId?: string;
    tokenUsed?: number;
    apiCallMade?: boolean;
    memoryRetrievalMeta?: {
      evidenceTier: string;
      sources: string[];
      hitCount: number;
      failedSources: string[];
    };
  }> {
    const requestId = `proactive_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    if (aiCapabilityGuard.isPaused()) {
      return {
        text: '',
        errorMessage: '已开启「今天别打扰我」，已阻止主动消息生成',
        requestId,
        apiCallMade: false,
      };
    }
    let apiInvoked = false;
    try {
      const episode = episodeOverride ?? getActiveProactiveEpisode(character.id);
      const { structuredMessages } = await this.buildEpisodeStructuredContext(character.id, episode);
      const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });

      // Enforce per-AI context_care permission and strict per-AI memory isolation
      const contextCarePerm = permissionManager.checkAiPermission(character.id, 'context_care');
      const contextCareAllowed = contextCarePerm !== 'DENY';
      const sanitizedCharacter = contextCareAllowed
        ? character
        : {
            ...character,
            memories: [],
            memoryMetadata: undefined,
          };

      let vaultMemoriesSummary: string | undefined;
      let memoryContextBlock: string | undefined;
      let memoryRetrievalMeta:
        | { evidenceTier: string; sources: string[]; hitCount: number; failedSources: string[] }
        | undefined;
      const ongoingTopicsForPrompt = contextCareAllowed
        ? selectReviewCandidates(character.id, Date.now())
        : [];
      const multiEventCorrelations = contextCareAllowed
        ? correlateMultiEventTopics(getActiveOngoingTopics(character.id, Date.now()))
        : [];

      if (contextCareAllowed) {
        try {
          const chunks = await getAiMemoryChunks(character.id);
          if (chunks.length > 0) {
            vaultMemoriesSummary = chunks
              .slice(-6)
              .map((c) => `· ${c.fileName}: ${(c.text || '').replace(/\s+/g, ' ').slice(0, 90)}`)
              .join('\n')
              .slice(0, 600);
          }
        } catch {
          vaultMemoriesSummary = undefined;
        }
        try {
          const activeLifeEvts = getLifeEventsSync({
            status: ['pending', 'ongoing', 'waiting'],
            characterId: character.id,
          });
          const retrievalRes = await buildProactiveMemoryContext({
            character: sanitizedCharacter,
            triggerSummary: this.describeCandidate(candidate),
            contextCareAllowed,
            authorizedLifeEvents: activeLifeEvts.map((e) => ({
              title: e.title,
              summary: e.summary,
              latestProgress: e.latestProgress,
              status: e.status,
            })),
            ongoingTopics: ongoingTopicsForPrompt.map((t) => ({
              title: t.title,
              summary: t.summary,
              status: t.status,
            })),
          });
          memoryContextBlock = retrievalRes.formattedPromptBlock;
          memoryRetrievalMeta = {
            evidenceTier: retrievalRes.evidenceTier,
            sources: retrievalRes.sources,
            hitCount: retrievalRes.hitCount,
            failedSources: retrievalRes.failedSources,
          };
        } catch {
          memoryContextBlock = undefined;
          memoryRetrievalMeta = {
            evidenceTier: 'NOT_FOUND',
            sources: [],
            hitCount: 0,
            failedSources: ['unified_memory_retriever'],
          };
        }
      }

      const gatedDeviceContext = await deviceContextManager.getContextForAi(character.id).catch(() => null);
      const deviceContextForAiParts: string[] = [];
      if (gatedDeviceContext?.battery) {
        deviceContextForAiParts.push(
          `手机电量 ${gatedDeviceContext.battery.level}% (${gatedDeviceContext.battery.isCharging ? '充电中' : '未充电'})`
        );
      }
      if (gatedDeviceContext?.foregroundApp?.available) {
        deviceContextForAiParts.push(
          `当前前台应用 ${gatedDeviceContext.foregroundApp.appName} (连续 ${gatedDeviceContext.foregroundApp.continuousUsageMinutes || 0} 分钟)`
        );
      }
      const deviceContextForAi = deviceContextForAiParts.join('；') || undefined;

      await ensureBackendReady(`proactive:${character?.id || 'ai'}`);
      apiInvoked = true;
      const res = await apiFetch('/api/gemini/proactive-generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId,
          eventId: candidate.eventId,
          episodeId: episode?.episodeId,
          character: sanitizedCharacter,
          triggerType: candidate.triggerType,
          eventData: candidate.eventData,
          userProfile,
          recentMessages: structuredMessages,
          episode,
          rejectedAttempts: episode?.rejectedAttempts || [],
          currentTime: nowStr,
          apiConfig,
          contextCareAllowed,
          vaultMemoriesSummary,
          memoryContextBlock,
          ongoingTopics: ongoingTopicsForPrompt.map((t) => ({
            topicId: t.topicId,
            title: t.title,
            summary: t.summary,
            status: t.status,
            priority: t.priority,
            unrepliedCount: t.unrepliedCount,
          })),
          multiEventCorrelations: multiEventCorrelations.map((g) => ({
            groupId: g.groupId,
            summary: g.summary,
          })),
          deviceContextForAi,
        }),
      });

      const data = await res.json().catch(() => null);
      const respRequestId = typeof data?.requestId === 'string' && data.requestId ? data.requestId : requestId;
      const respTokenUsed =
        typeof data?.tokenUsed === 'number'
          ? data.tokenUsed
          : typeof data?.usage?.totalTokens === 'number'
          ? data.usage.totalTokens
          : typeof data?.usage?.promptTokens === 'number' && typeof data?.usage?.completionTokens === 'number'
          ? data.usage.promptTokens + data.usage.completionTokens
          : undefined;

      if (
        res.status === 429 ||
        data?.isQuotaExceeded ||
        data?.error?.includes('429') ||
        data?.error?.includes('RESOURCE_EXHAUSTED') ||
        data?.error?.includes('Quota exceeded') ||
        data?.error?.includes('配额用尽')
      ) {
        console.warn('[proactiveEngine] 检测到 AI 模型配额超限(429 RESOURCE_EXHAUSTED)，开启 30 分钟避让保护');
        proactiveGate.markQuotaExhausted(30 * 60 * 1000);
        return {
          text: '',
          errorMessage: '模型配额超限，已开启本地冷却保护',
          requestId: respRequestId,
          tokenUsed: respTokenUsed,
          apiCallMade: apiInvoked,
        };
      }

      if (res.status === 503 || data?.isServiceBusy || data?.error?.includes('503')) {
        proactiveGate.recordServiceBusyBackoff();
        return {
          text: '',
          errorMessage: '当前模型繁忙，请稍后重试',
          requestId: respRequestId,
          tokenUsed: respTokenUsed,
          apiCallMade: apiInvoked,
        };
      }

      if (!data || !data.success || data.schemaError) {
        return {
          text: '',
          thinkingProcess: data?.thinkingProcess,
          errorMessage: data?.error || '模型返回结构校验未通过，已安全丢弃',
          requestId: respRequestId,
          tokenUsed: respTokenUsed,
          apiCallMade: apiInvoked,
        };
      }

      const validated = validateAndNormalizeProactiveResponse(data);
      if (!validated.valid || !validated.data) {
        return {
          text: '',
          thinkingProcess: data?.thinkingProcess,
          errorMessage: validated.error || '结构化 JSON 校验失败',
          requestId: respRequestId,
          tokenUsed: respTokenUsed,
          apiCallMade: apiInvoked,
        };
      }

      proactiveGate.resetServiceBusyBackoff();
      const normalized = validated.data;
      const legacyAction: ProactiveAction = mapStructuredToLegacyAction(
        normalized.action,
        episode?.sentCount || 0
      );
      const candidateText = normalized.messages.join('\n');
      const delayMins =
        typeof data.nextCheckDelayMinutes === 'number' && data.nextCheckDelayMinutes > 0
          ? data.nextCheckDelayMinutes
          : normalized.pauseProactiveMinutes > 0
          ? normalized.pauseProactiveMinutes
          : 90;

      const decision: ProactivePlanDecision = {
        action: legacyAction,
        structuredAction: normalized.action,
        intent: normalized.intent || candidate.triggerType,
        topic: normalized.topic || episode?.currentTopic || candidate.triggerType,
        inferredUserState: normalized.inferredUserState,
        candidateText,
        messages: normalized.messages,
        pauseProactiveMinutes: normalized.pauseProactiveMinutes,
        followUpPlan: normalized.followUpPlan,
        followUpAt: typeof normalized.followUpAt === 'number' ? normalized.followUpAt : null,
        eventStatus: normalized.eventStatus,
        decisionSummary: normalized.decisionSummary || '',
        suggestedNextAction: normalized.suggestedNextAction,
        nextCheckAt:
          normalized.action === 'defer'
            ? (typeof normalized.followUpAt === 'number' ? normalized.followUpAt : Date.now() + delayMins * 60000)
            : undefined,
        thinkingProcess: data.thinkingProcess || undefined,
      };
      if (data.reasoningSource) {
        (decision as any).reasoningSource = data.reasoningSource;
      }

      return {
        text: candidateText,
        thinkingProcess: data.thinkingProcess || undefined,
        decision,
        episodeId: episode?.episodeId,
        requestId: respRequestId,
        tokenUsed: respTokenUsed,
        apiCallMade: apiInvoked,
        memoryRetrievalMeta,
      };
    } catch (e: any) {
      const msg = String(e?.message || '');
      if (/503|overloaded|busy/i.test(msg)) {
        proactiveGate.recordServiceBusyBackoff();
        return {
          text: '',
          errorMessage: '当前模型繁忙，请稍后重试',
          requestId,
          apiCallMade: apiInvoked,
        };
      }
      console.warn('[proactiveEngine] API call failed for proactive generation');
      return {
        text: '',
        errorMessage: '网络暂不可用，事件已保留',
        requestId,
        apiCallMade: apiInvoked,
      };
    }
  }

  /**
   * Helper to trigger system / Android notification
   */
  public showSystemNotification(title: string, body: string, charId: string): void {
    if (typeof window === 'undefined' || aiCapabilityGuard.isPaused()) return;
    const characters = loadCharacters();
    const char = characters.find((c) => c.id === charId);
    const ts = Date.now();
    void nativeNotificationService.notifyAiMessage(
      {
        id: charId,
        name: char?.name || title,
        avatar: char?.avatar,
        notificationAvatar: char?.notificationAvatar,
      },
      body,
      {
        messageId: `proactive_engine_${ts}`,
        bubbleIndex: 0,
        timestamp: ts,
        triggerSource: 'proactive_engine',
      }
    );
  }

  private isInQuietHours(
    currentHM: string,
    quietConfig: { enabled: boolean; startStr: string; endStr: string }
  ): boolean {
    if (!quietConfig.enabled) return false;
    const start = quietConfig.startStr || '23:30';
    const end = quietConfig.endStr || '08:00';

    if (start > end) {
      return currentHM >= start || currentHM <= end;
    } else {
      return currentHM >= start && currentHM <= end;
    }
  }

  private calculateNextPeriodDays(data: any): number | null {
    const startDateStr =
      data.lastPeriodStartDate ||
      (data.records && data.records.length > 0 ? data.records[data.records.length - 1].startDate : undefined);
    if (!startDateStr) return null;
    const lastStart = new Date(startDateStr).getTime();
    if (isNaN(lastStart)) return null;

    const cycleLen = data.avgCycleLength || 28;
    const nextStart = lastStart + cycleLen * 86400000;
    const now = Date.now();
    const diffDays = Math.ceil((nextStart - now) / 86400000);
    return diffDays;
  }

  private calculateDaysToDate(targetDateStr: string, todayStr: string): number | null {
    if (!targetDateStr) return null;
    const target = new Date(targetDateStr).getTime();
    const today = new Date(todayStr).getTime();
    if (isNaN(target) || isNaN(today)) return null;

    const diffMs = target - today;
    return Math.round(diffMs / 86400000);
  }
}

export const proactiveEngine = ProactiveEngine.getInstance();
