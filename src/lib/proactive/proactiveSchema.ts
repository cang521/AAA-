/**
 * proactiveSchema.ts
 * Strict JSON schema validation & normalization for structured AI proactive responses.
 *
 * Enforces:
 * - action in ['send', 'defer', 'cancel', 'close']
 * - messages: sanitized non-empty string[] (never leaks raw JSON)
 * - pauseProactiveMinutes: 0 or clamped 15..1440 (15 min to 24 hours)
 * - followUpPlan: max 2 steps (default +15m then +60m after previous), each with sanitized non-empty messages[]
 * - followUpAt: optional future timestamp (ms)
 * - eventStatus in ['waiting_for_user', 'scheduled', 'answered', 'completed', 'cancelled']
 */

import {
  OngoingTopicCategoryLabel,
  ProactiveAction,
  ProactiveEventStatus,
  ProactiveFollowUpStep,
  ProactiveStructuredAction,
  ProactiveStructuredApiResponse,
  ProactiveTopicUpdateItem,
} from '../../types';
import { sanitizeReplyText } from '../thinkCleaner';

export const AI_PAUSE_MIN_MINUTES = 15;
export const AI_PAUSE_MAX_MINUTES = 24 * 60; // 1440 min (24h)
export const MAX_FOLLOWUP_STEPS = 2;

export const PROACTIVE_CONTACT_PROMPT_TEMPLATE =
  '距离你们上一次交流已经过去了{{实际间隔时间}}，现在是{{当前日期时间}}。你们已经有一段时间没有联系了，现在你可以主动找对方聊聊天。首先阅读近期聊天记录，理解最后的话题、情绪及当前生活状态。根据自身身份、性格和双方关系，自然表达想念、关心、好奇、陪伴欲和分享欲。即使没有待办事项，也可以单纯因为想念对方而主动联系。避免客服式回访、任务汇报、机械提醒、重复开场白及无关旧话题。不得虚构现实经历，不强迫用户回复。';

export function formatInactivityGapText(gapMs: number): string {
  if (!Number.isFinite(gapMs) || gapMs <= 0) return '一段时间';
  const totalMinutes = Math.max(1, Math.floor(gapMs / 60000));
  if (totalMinutes < 60) return `${totalMinutes}分钟`;
  const totalHours = Math.floor(totalMinutes / 60);
  const remMins = totalMinutes % 60;
  if (totalHours < 24) {
    return remMins > 0 ? `${totalHours}小时${remMins}分钟` : `${totalHours}小时`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}天${remHours}小时` : `${days}天`;
}

export function buildProactiveContactPrompt(gapMs: number, dateTimeStr: string): string {
  return PROACTIVE_CONTACT_PROMPT_TEMPLATE
    .replace('{{实际间隔时间}}', formatInactivityGapText(gapMs))
    .replace('{{当前日期时间}}', dateTimeStr || '当前时刻');
}

export const APP_USAGE_OPPORTUNITY_MILESTONES_MINUTES = [15, 30, 45, 60, 90] as const;

export interface AppUsageMilestoneEval {
  milestone: number;
  bucketKey: string;
  intent: 'sense_state' | 'casual_chat' | 'proactive_care' | 'high_care' | 'reeval_feedback';
  priority: 'low' | 'medium' | 'high';
  description: string;
}

export function evaluateAppUsageMilestone(durationMinutes: number): AppUsageMilestoneEval | null {
  if (!Number.isFinite(durationMinutes) || durationMinutes < 15) return null;
  if (durationMinutes >= 90) {
    const step = 90 + Math.floor((durationMinutes - 90) / 30) * 30;
    return {
      milestone: 90,
      bucketKey: `90p_${step}`,
      intent: 'reeval_feedback',
      priority: 'high',
      description: `持续使用约 ${Math.floor(durationMinutes)} 分钟（90m+ 反馈复评机会，非强制发送）`,
    };
  }
  if (durationMinutes >= 60) {
    return {
      milestone: 60,
      bucketKey: '60',
      intent: 'high_care',
      priority: 'high',
      description: `持续使用约 ${Math.floor(durationMinutes)} 分钟（60m 提高关心优先级机会）`,
    };
  }
  if (durationMinutes >= 45) {
    return {
      milestone: 45,
      bucketKey: '45',
      intent: 'proactive_care',
      priority: 'medium',
      description: `持续使用约 ${Math.floor(durationMinutes)} 分钟（45m 考虑主动关心机会）`,
    };
  }
  if (durationMinutes >= 30) {
    return {
      milestone: 30,
      bucketKey: '30',
      intent: 'casual_chat',
      priority: 'medium',
      description: `持续使用约 ${Math.floor(durationMinutes)} 分钟（30m 考虑闲聊机会）`,
    };
  }
  return {
    milestone: 15,
    bucketKey: '15',
    intent: 'sense_state',
    priority: 'low',
    description: `持续使用约 ${Math.floor(durationMinutes)} 分钟（15m 状态感知评估机会）`,
  };
}

const VALID_DYNAMIC_LABELS = new Set<OngoingTopicCategoryLabel>([
  '紧急',
  '重要',
  '普通',
  '暂缓',
  '无需提醒',
  '已结束',
]);

function normalizeTopicUpdates(raw: unknown): ProactiveTopicUpdateItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ProactiveTopicUpdateItem[] = [];
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== 'object') continue;
    const title = typeof (item as any).title === 'string' ? (item as any).title.trim().slice(0, 80) : '';
    if (!title) continue;
    const rawLabel = typeof (item as any).label === 'string' ? (item as any).label.trim() : '';
    const label = VALID_DYNAMIC_LABELS.has(rawLabel as OngoingTopicCategoryLabel)
      ? (rawLabel as OngoingTopicCategoryLabel)
      : undefined;
    const rawAct = typeof (item as any).action === 'string' ? (item as any).action.trim().toLowerCase() : '';
    const action = ['update', 'end', 'complete', 'cancel', 'pause', 'no_remind'].includes(rawAct)
      ? (rawAct as ProactiveTopicUpdateItem['action'])
      : undefined;
    out.push({
      topicId: typeof (item as any).topicId === 'string' ? (item as any).topicId.trim() : undefined,
      title,
      label,
      action,
      reason: typeof (item as any).reason === 'string' ? (item as any).reason.trim().slice(0, 120) : undefined,
    });
  }
  return out;
}

export interface SchemaValidationResult {
  valid: boolean;
  data?: ProactiveStructuredApiResponse;
  error?: string;
}

const VALID_STRUCTURED_ACTIONS = new Set<ProactiveStructuredAction>([
  'send',
  'defer',
  'skip',
  'review_later',
  'cancel',
  'close',
]);
const VALID_EVENT_STATUSES = new Set<ProactiveEventStatus>([
  'waiting_for_user',
  'scheduled',
  'answered',
  'completed',
  'cancelled',
]);

/**
 * Clamp AI-supplied pauseProactiveMinutes to 0 or [15, 1440] minutes.
 */
export function clampAiPauseMinutes(rawValue: unknown): number {
  if (typeof rawValue !== 'number' || !Number.isFinite(rawValue) || rawValue <= 0) {
    return 0;
  }
  const rounded = Math.round(rawValue);
  return Math.min(AI_PAUSE_MAX_MINUTES, Math.max(AI_PAUSE_MIN_MINUTES, rounded));
}

/**
 * Guard against leaking raw JSON or schema strings directly as chat bubbles.
 */
export function looksLikeRawJsonLeak(text: string): boolean {
  const trimmed = (text || '').trim();
  if (!trimmed) return false;
  if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    try {
      JSON.parse(trimmed);
      return true;
    } catch {
      if (/"(action|followUpPlan|pauseProactiveMinutes|eventStatus|messages)"\s*:/.test(trimmed)) {
        return true;
      }
    }
  }
  if (/```json/i.test(trimmed) || /"(followUpPlan|pauseProactiveMinutes|eventStatus)"\s*:/.test(trimmed)) {
    return true;
  }
  return false;
}

function sanitizeMessageArray(raw: unknown, maxItems: number = 3): string[] {
  const items: string[] = [];
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== 'string') continue;
      const clean = sanitizeReplyText(entry).trim();
      if (!clean || looksLikeRawJsonLeak(clean)) continue;
      items.push(clean);
      if (items.length >= maxItems) break;
    }
  } else if (typeof raw === 'string') {
    const clean = sanitizeReplyText(raw).trim();
    if (clean && !looksLikeRawJsonLeak(clean)) {
      const lines = clean
        .split(/\n+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !looksLikeRawJsonLeak(s));
      items.push(...lines.slice(0, maxItems));
    }
  }
  return items;
}

function parseFollowUpAtMs(raw: unknown, nowMs: number = Date.now()): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  let ts: number | null = null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    ts = raw > 1e12 ? raw : raw * 1000;
  } else if (typeof raw === 'string') {
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed)) {
      ts = parsed;
    }
  }
  if (ts === null) return null;
  // Must be at least 5 minutes in the future and at most 7 days in the future
  if (ts < nowMs + 5 * 60000 || ts > nowMs + 7 * 24 * 3600000) {
    return null;
  }
  return ts;
}

function mapAction(rawAction: unknown): ProactiveStructuredAction | null {
  if (typeof rawAction !== 'string') return null;
  const lower = rawAction.trim().toLowerCase();
  if (VALID_STRUCTURED_ACTIONS.has(lower as ProactiveStructuredAction)) {
    return lower as ProactiveStructuredAction;
  }
  // Backward compatibility mapping from legacy & uppercase intervention modes
  const upper = rawAction.trim().toUpperCase();
  if (upper === 'SEND' || upper === 'SEND_NEW' || upper === 'CONTINUE' || upper === 'CHANGE_DIRECTION') {
    return 'send';
  }
  if (upper === 'WAIT' || upper === 'DEFER') return 'defer';
  if (upper === 'SKIP') return 'skip';
  if (upper === 'REVIEW_LATER') return 'review_later';
  if (upper === 'CANCEL') return 'cancel';
  if (upper === 'CLOSE' || upper === 'END_EPISODE') return 'close';
  return null;
}

export function mapStructuredToLegacyAction(
  structuredAction: ProactiveStructuredAction,
  priorSentCount: number = 0
): ProactiveAction {
  if (structuredAction === 'send') {
    return priorSentCount > 0 ? 'CONTINUE' : 'SEND_NEW';
  }
  if (structuredAction === 'defer' || structuredAction === 'skip' || structuredAction === 'review_later') {
    return 'WAIT';
  }
  return 'END_EPISODE';
}

export function describeInterventionOutcome(structuredAction: ProactiveStructuredAction): {
  mode: 'SEND' | 'WAIT' | 'SKIP' | 'CLOSE' | 'REVIEW_LATER';
  closesEpisode: boolean;
  closesTopic: boolean;
  keepsTopicForReview: boolean;
  savesFutureMessages: boolean;
} {
  switch (structuredAction) {
    case 'send':
      return {
        mode: 'SEND',
        closesEpisode: false,
        closesTopic: false,
        keepsTopicForReview: true,
        savesFutureMessages: false,
      };
    case 'defer':
      return {
        mode: 'WAIT',
        closesEpisode: false,
        closesTopic: false,
        keepsTopicForReview: true,
        savesFutureMessages: false,
      };
    case 'skip':
      return {
        mode: 'SKIP',
        closesEpisode: false,
        closesTopic: false,
        keepsTopicForReview: true,
        savesFutureMessages: false,
      };
    case 'review_later':
      return {
        mode: 'REVIEW_LATER',
        closesEpisode: false,
        closesTopic: false,
        keepsTopicForReview: true,
        savesFutureMessages: false,
      };
    case 'cancel':
    case 'close':
    default:
      return {
        mode: 'CLOSE',
        closesEpisode: true,
        closesTopic: true,
        keepsTopicForReview: false,
        savesFutureMessages: false,
      };
  }
}

function normalizeFollowUpPlan(rawPlan: unknown): ProactiveFollowUpStep[] {
  if (!Array.isArray(rawPlan)) return [];
  const steps: ProactiveFollowUpStep[] = [];

  for (let i = 0; i < rawPlan.length && steps.length < MAX_FOLLOWUP_STEPS; i++) {
    const item = rawPlan[i];
    if (!item || typeof item !== 'object') continue;
    const msgs = sanitizeMessageArray((item as any).messages, 2);
    if (msgs.length === 0) continue;

    const idx = steps.length;
    const rawStepId =
      typeof (item as any).stepId === 'string' && (item as any).stepId.trim()
        ? (item as any).stepId.trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32)
        : `follow_${idx + 1}`;

    if (idx === 0) {
      const rawDelay = Number((item as any).delayMinutes);
      const delayMinutes =
        Number.isFinite(rawDelay) && rawDelay >= 5 && rawDelay <= 120 ? Math.round(rawDelay) : 15;
      steps.push({
        stepId: rawStepId || 'follow_1',
        delayMinutes,
        messages: msgs,
        status: 'pending',
      });
    } else {
      const rawAfterPrev = Number(
        (item as any).delayAfterPreviousMinutes ?? (item as any).delayMinutes
      );
      const delayAfterPreviousMinutes =
        Number.isFinite(rawAfterPrev) && rawAfterPrev >= 15 && rawAfterPrev <= 240
          ? Math.round(rawAfterPrev)
          : 60;
      steps.push({
        stepId: rawStepId || 'follow_2',
        delayAfterPreviousMinutes,
        messages: msgs,
        status: 'pending',
      });
    }
  }

  return steps;
}

/**
 * Validate and normalize an already-parsed object OR raw text response from the AI proactive endpoint.
 * On malformed JSON or schema failure, returns { valid: false } so raw JSON is NEVER sent to chat.
 */
export function validateAndNormalizeProactiveResponse(
  rawPayload: unknown,
  nowMs: number = Date.now()
): SchemaValidationResult {
  let obj: any = rawPayload;

  if (typeof rawPayload === 'string') {
    const stripped = rawPayload
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/```json\s*/gi, '')
      .replace(/```\s*/g, '')
      .trim();

    if (!stripped) {
      return { valid: false, error: 'AI 主动消息返回为空' };
    }
    try {
      obj = JSON.parse(stripped);
    } catch {
      const match = stripped.match(/\{[\s\S]*\}/);
      if (!match) {
        return { valid: false, error: 'AI 主动消息返回非合法 JSON 结构，已安全拦截' };
      }
      try {
        obj = JSON.parse(match[0]);
      } catch {
        return { valid: false, error: 'AI 主动消息 JSON 解析失败，已安全拦截' };
      }
    }
  }

  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { valid: false, error: 'AI 主动消息 JSON 根节点必须为对象' };
  }

  const action = mapAction(obj.structuredAction ?? obj.action);
  if (!action) {
    return { valid: false, error: `无效的 action 字段: ${String(obj.action)}` };
  }

  const messages =
    action === 'send'
      ? sanitizeMessageArray(
          Array.isArray(obj.messages) && obj.messages.length > 0
            ? obj.messages
            : obj.candidateText ?? obj.text,
          3
        )
      : [];

  if (action === 'send' && messages.length === 0) {
    return { valid: false, error: 'action 为 send 但缺少有效非空消息内容（或疑似原始 JSON 泄漏）' };
  }

  const pauseProactiveMinutes = clampAiPauseMinutes(obj.pauseProactiveMinutes);
  const followUpAt = parseFollowUpAtMs(obj.followUpAt ?? obj.nextCheckAt, nowMs);
  // Pre-generated future follow-up message bodies are deprecated; only schedule re-evaluation metadata (`followUpAt`).
  const followUpPlan: ProactiveFollowUpStep[] = [];

  let eventStatus: ProactiveEventStatus;
  if (
    typeof obj.eventStatus === 'string' &&
    VALID_EVENT_STATUSES.has(obj.eventStatus.trim() as ProactiveEventStatus)
  ) {
    eventStatus = obj.eventStatus.trim() as ProactiveEventStatus;
  } else if (action === 'send') {
    eventStatus = followUpAt ? 'waiting_for_user' : 'completed';
  } else if (action === 'defer' || action === 'review_later') {
    eventStatus = followUpAt ? 'scheduled' : 'waiting_for_user';
  } else if (action === 'skip') {
    eventStatus = 'waiting_for_user';
  } else if (action === 'cancel') {
    eventStatus = 'cancelled';
  } else {
    eventStatus = 'completed';
  }

  const intent =
    typeof obj.intent === 'string' && obj.intent.trim()
      ? obj.intent.trim().slice(0, 80)
      : action === 'send'
      ? '主动关怀'
      : action;

  const topicUpdates = normalizeTopicUpdates(obj.topicUpdates);
  const followUpReason =
    typeof obj.followUpReason === 'string' ? obj.followUpReason.trim().slice(0, 160) : undefined;

  return {
    valid: true,
    data: {
      action,
      messages,
      pauseProactiveMinutes,
      followUpPlan,
      followUpAt,
      followUpReason,
      eventStatus,
      intent,
      topic: typeof obj.topic === 'string' ? obj.topic.trim() : undefined,
      topicUpdates: topicUpdates.length > 0 ? topicUpdates : undefined,
      inferredUserState:
        typeof obj.inferredUserState === 'string' ? obj.inferredUserState.trim() : undefined,
      decisionSummary:
        typeof obj.decisionSummary === 'string' ? obj.decisionSummary.trim() : undefined,
      suggestedNextAction:
        typeof obj.suggestedNextAction === 'string' ? obj.suggestedNextAction.trim() : undefined,
      thinkingProcess:
        typeof obj.thinkingProcess === 'string' ? obj.thinkingProcess : undefined,
    },
  };
}
