/**
 * ActivityLogger - System Audit Logger
 *
 * All AI activities and proactive attempts are recorded here.
 * System Rules:
 * 1. AI CANNOT delete, modify, or hide audit records.
 * 2. Activity records are generated strictly by the system layer (never pre-seeded fake demos).
 * 3. Only the user has manual clear/prune authorization; empty remains [].
 * 4. One proactive attempt (eventId) maps to strictly ONE AiActivityLog record via upsertByEventId.
 */

import {
  AiActivityLog,
  ActivityEventType,
  ActivityPermissionResult,
  ActivityExecutionResult,
  ProactiveActivityStatus,
  ProactiveTriggerSource,
} from './types';

export const ACTIVITY_LOGS_STORAGE_KEY = 'mobile_ai_activity_logs_v1';

export interface UpsertProactiveActivityInput {
  eventId: string;
  aiId: string;
  aiName: string;
  triggerType: string;
  triggerSource: ProactiveTriggerSource | string;
  triggerReason: string;
  requestedAction?: string;
  status: ProactiveActivityStatus;
  blockReason?: string;
  apiCallMade: boolean;
  tokenUsed?: number;
  requestId?: string;
  messageIds?: string[];
  episodeId?: string;
  failureReason?: string;
  metadata?: Record<string, any>;
  timestamp?: number;
  createdAt?: number;
  updatedAt?: number;
}

function mapStatusToLegacyResults(status: ProactiveActivityStatus): {
  permissionResult: ActivityPermissionResult;
  executionResult: ActivityExecutionResult;
} {
  switch (status) {
    case 'SENT':
      return { permissionResult: 'ALLOW', executionResult: 'SUCCESS' };
    case 'BLOCKED':
      return { permissionResult: 'BLOCKED', executionResult: 'REJECTED' };
    case 'GENERATED_BUT_BLOCKED':
      return { permissionResult: 'BLOCKED', executionResult: 'REJECTED' };
    case 'DEFERRED':
      return { permissionResult: 'ALLOW', executionResult: 'NOT_ATTEMPTED' };
    case 'API_FAILED':
    case 'SEND_FAILED':
      return { permissionResult: 'ALLOW', executionResult: 'FAILED' };
    case 'PENDING':
    default:
      return { permissionResult: 'ALLOW', executionResult: 'NOT_ATTEMPTED' };
  }
}

function mergeStringArrays(a?: string[], b?: string[]): string[] | undefined {
  const combined = new Set<string>();
  if (Array.isArray(a)) a.forEach((v) => v && combined.add(String(v)));
  if (Array.isArray(b)) b.forEach((v) => v && combined.add(String(v)));
  return combined.size > 0 ? Array.from(combined) : undefined;
}

class ActivityLogger {
  private static instance: ActivityLogger;
  private logs: AiActivityLog[] = [];
  private listeners: Array<() => void> = [];

  private constructor() {
    this.loadLogs();
  }

  public static getInstance(): ActivityLogger {
    if (!ActivityLogger.instance) {
      ActivityLogger.instance = new ActivityLogger();
    }
    return ActivityLogger.instance;
  }

  public reloadFromStorage(): void {
    this.loadLogs();
    this.notify();
  }

  private loadLogs() {
    if (typeof window === 'undefined' && typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(ACTIVITY_LOGS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.logs = parsed.filter((item) => item && typeof item === 'object' && item.id);
          return;
        }
      }
    } catch (e) {
      console.warn('Failed to load activity logs from storage:', e);
    }
    // Never seed fake demo records when empty or cleared by user
    this.logs = [];
  }

  private persist() {
    if (typeof localStorage === 'undefined') return;
    try {
      // Keep up to 500 records sorted newest-first
      const sorted = [...this.logs].sort(
        (a, b) => (b.updatedAt || b.timestamp || 0) - (a.updatedAt || a.timestamp || 0)
      );
      const trimmed = sorted.slice(0, 500);
      this.logs = trimmed;
      localStorage.setItem(ACTIVITY_LOGS_STORAGE_KEY, JSON.stringify(trimmed));
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ai_activity_logs_changed'));
      }
    } catch (e) {
      console.warn('Failed to persist activity logs:', e);
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private notify() {
    this.listeners.forEach((l) => {
      try {
        l();
      } catch (e) {
        console.warn('ActivityLogger listener error:', e);
      }
    });
  }

  /**
   * Legacy system-audit entry method (used by PermissionManager, ActionExecutor, etc.).
   * Never creates fake entries on its own; strictly records caller-supplied system events.
   */
  public log(
    entry: Omit<AiActivityLog, 'id' | 'timestamp'> & { id?: string; timestamp?: number }
  ): AiActivityLog {
    if (entry.eventId) {
      return this.upsertByEventId({
        eventId: entry.eventId,
        aiId: entry.aiId,
        aiName: entry.aiName,
        triggerType: entry.triggerType || entry.eventType,
        triggerSource: entry.triggerSource || 'WEB_FOREGROUND',
        triggerReason: entry.triggerReason || entry.trigger,
        requestedAction: entry.requestedAction,
        status:
          entry.status ||
          (entry.permissionResult === 'BLOCKED' || entry.permissionResult === 'DENY'
            ? 'BLOCKED'
            : entry.executionResult === 'SUCCESS'
            ? 'SENT'
            : entry.executionResult === 'FAILED'
            ? 'API_FAILED'
            : 'PENDING'),
        blockReason: entry.blockReason || entry.failureReason,
        apiCallMade: Boolean(entry.apiCallMade),
        tokenUsed: entry.tokenUsed,
        requestId: entry.requestId,
        messageIds:
          entry.messageIds || (entry.relatedMessageId ? [entry.relatedMessageId] : undefined),
        episodeId: entry.episodeId,
        failureReason: entry.failureReason,
        metadata: entry.metadata,
        timestamp: entry.timestamp,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      });
    }

    const ts = entry.timestamp || Date.now();
    const newRecord: AiActivityLog = {
      ...entry,
      id: entry.id || 'act_' + ts + '_' + Math.random().toString(36).substring(2, 7),
      timestamp: ts,
      createdAt: entry.createdAt || ts,
      updatedAt: entry.updatedAt || ts,
      apiCallMade: entry.apiCallMade ?? false,
      tokenUsed: entry.apiCallMade ? entry.tokenUsed : entry.tokenUsed ?? 0,
    };

    if (entry.id) {
      const existingIdx = this.logs.findIndex((item) => item.id === entry.id);
      if (existingIdx >= 0) {
        this.logs[existingIdx] = { ...this.logs[existingIdx], ...newRecord };
        this.persist();
        this.notify();
        return this.logs[existingIdx];
      }
    }

    this.logs = [newRecord, ...this.logs];
    this.persist();
    this.notify();
    return newRecord;
  }

  /**
   * Idempotent single-record lifecycle writer keyed by unique eventId.
   * Ensures 1 proactive attempt (check -> optional API -> deliver/block/fail)
   * produces strictly 1 AiActivityLog record.
   */
  public upsertByEventId(input: UpsertProactiveActivityInput): AiActivityLog {
    const now = input.updatedAt || input.timestamp || Date.now();
    const eventId = String(input.eventId || '').trim();
    const legacy = mapStatusToLegacyResults(input.status);
    const mergedMsgs = mergeStringArrays(
      input.messageIds,
      undefined
    );
    const primaryMsgId = mergedMsgs && mergedMsgs.length > 0 ? mergedMsgs[0] : undefined;
    const requestedAction =
      input.requestedAction || `主动消息 (${input.triggerType || 'proactive'})`;

    if (eventId) {
      const idx = this.logs.findIndex((l) => l.eventId === eventId);
      if (idx >= 0) {
        const existing = this.logs[idx];
        const nextMsgIds = mergeStringArrays(existing.messageIds, mergedMsgs);
        const nextApiCallMade = Boolean(existing.apiCallMade || input.apiCallMade);
        const nextTokenUsed = nextApiCallMade
          ? typeof input.tokenUsed === 'number'
            ? input.tokenUsed
            : existing.tokenUsed
          : 0;
        const resolvedReason =
          input.blockReason ??
          input.failureReason ??
          (input.status === 'SENT' ? undefined : existing.blockReason || existing.failureReason);

        const updated: AiActivityLog = {
          ...existing,
          aiId: input.aiId || existing.aiId,
          aiName: input.aiName || existing.aiName,
          eventId,
          eventType: 'PROACTIVE_MESSAGE',
          requestedAction: input.requestedAction || existing.requestedAction || requestedAction,
          trigger: input.triggerReason || existing.trigger,
          triggerType: input.triggerType || existing.triggerType,
          triggerSource: input.triggerSource || existing.triggerSource,
          triggerReason: input.triggerReason || existing.triggerReason,
          status: input.status,
          blockReason:
            input.status === 'BLOCKED' || input.status === 'GENERATED_BUT_BLOCKED'
              ? resolvedReason
              : input.blockReason,
          failureReason:
            input.status === 'SENT'
              ? undefined
              : input.failureReason || input.blockReason || existing.failureReason,
          apiCallMade: nextApiCallMade,
          tokenUsed: nextTokenUsed,
          requestId: input.requestId || existing.requestId,
          messageIds: nextMsgIds,
          relatedMessageId: primaryMsgId || existing.relatedMessageId,
          episodeId: input.episodeId || existing.episodeId,
          permissionResult: legacy.permissionResult,
          executionResult: legacy.executionResult,
          timestamp: existing.timestamp || now,
          createdAt: existing.createdAt || existing.timestamp || now,
          updatedAt: now,
          metadata: {
            ...(existing.metadata || {}),
            ...(input.metadata || {}),
          },
        };

        this.logs[idx] = updated;
        this.persist();
        this.notify();
        return updated;
      }
    }

    const createdTs = input.createdAt || input.timestamp || now;
    const newRecord: AiActivityLog = {
      id: 'act_' + createdTs + '_' + Math.random().toString(36).substring(2, 7),
      eventId: eventId || undefined,
      aiId: input.aiId,
      aiName: input.aiName,
      timestamp: createdTs,
      createdAt: createdTs,
      updatedAt: now,
      eventType: 'PROACTIVE_MESSAGE' as ActivityEventType,
      requestedAction,
      trigger: input.triggerReason,
      triggerType: input.triggerType,
      triggerSource: input.triggerSource,
      triggerReason: input.triggerReason,
      status: input.status,
      blockReason:
        input.status === 'BLOCKED' || input.status === 'GENERATED_BUT_BLOCKED'
          ? input.blockReason || input.failureReason
          : input.blockReason,
      apiCallMade: input.apiCallMade,
      tokenUsed: input.apiCallMade ? input.tokenUsed : 0,
      requestId: input.requestId,
      messageIds: mergedMsgs,
      episodeId: input.episodeId,
      permissionResult: legacy.permissionResult,
      executionResult: legacy.executionResult,
      failureReason: input.failureReason || input.blockReason,
      relatedMessageId: primaryMsgId,
      metadata: input.metadata,
    };

    this.logs = [newRecord, ...this.logs];
    this.persist();
    this.notify();
    return newRecord;
  }

  /**
   * Idempotently import activity logs persisted by Android WorkManager native background workers.
   * Deduplicates by eventId or id; never creates duplicate records and never makes any API calls.
   */
  public importNativeActivityLogs(nativeLogs: any[]): number {
    if (!Array.isArray(nativeLogs) || nativeLogs.length === 0) return 0;
    let importedCount = 0;

    for (const raw of nativeLogs) {
      if (!raw || typeof raw !== 'object') continue;
      const aiId = String(raw.aiId || '').trim();
      if (!aiId) continue;

      const eventId = String(raw.eventId || '').trim();
      const status = (raw.status || 'BLOCKED') as ProactiveActivityStatus;
      const msgIds = Array.isArray(raw.messageIds)
        ? raw.messageIds.map((id: any) => String(id)).filter(Boolean)
        : raw.relatedMessageId
        ? [String(raw.relatedMessageId)]
        : undefined;

      if (eventId) {
        const existing = this.logs.find((l) => l.eventId === eventId);
        const incomingUpdatedAt = Number(raw.updatedAt || raw.timestamp || Date.now());
        if (
          existing &&
          existing.status === status &&
          (existing.updatedAt || existing.timestamp || 0) >= incomingUpdatedAt
        ) {
          continue;
        }

        this.upsertByEventId({
          eventId,
          aiId,
          aiName: String(raw.aiName || aiId),
          triggerType: String(raw.triggerType || 'proactive'),
          triggerSource: String(raw.triggerSource || 'ANDROID_BACKGROUND'),
          triggerReason: String(raw.triggerReason || raw.trigger || '后台定时主动巡检触发'),
          requestedAction:
            typeof raw.requestedAction === 'string' && raw.requestedAction.trim()
              ? raw.requestedAction
              : undefined,
          status,
          blockReason: raw.blockReason ? String(raw.blockReason) : undefined,
          apiCallMade: Boolean(raw.apiCallMade),
          tokenUsed: typeof raw.tokenUsed === 'number' ? raw.tokenUsed : raw.apiCallMade ? undefined : 0,
          requestId: raw.requestId ? String(raw.requestId) : undefined,
          messageIds: msgIds,
          episodeId: raw.episodeId ? String(raw.episodeId) : undefined,
          failureReason: raw.failureReason ? String(raw.failureReason) : undefined,
          metadata: raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : { fromNativeWorker: true },
          timestamp: Number(raw.createdAt || raw.timestamp || Date.now()),
          createdAt: Number(raw.createdAt || raw.timestamp || Date.now()),
          updatedAt: incomingUpdatedAt,
        });
        importedCount++;
      } else if (raw.id) {
        const rawId = String(raw.id);
        if (this.logs.some((l) => l.id === rawId)) continue;
        this.log({
          id: rawId,
          aiId,
          aiName: String(raw.aiName || aiId),
          eventType: (raw.eventType || 'PROACTIVE_MESSAGE') as ActivityEventType,
          requestedAction: String(raw.requestedAction || '后台主动消息'),
          trigger: String(raw.triggerReason || raw.trigger || 'Android 后台巡检'),
          triggerType: raw.triggerType ? String(raw.triggerType) : undefined,
          triggerSource: raw.triggerSource ? String(raw.triggerSource) : 'ANDROID_BACKGROUND',
          triggerReason: raw.triggerReason ? String(raw.triggerReason) : undefined,
          status,
          blockReason: raw.blockReason ? String(raw.blockReason) : undefined,
          apiCallMade: Boolean(raw.apiCallMade),
          tokenUsed: typeof raw.tokenUsed === 'number' ? raw.tokenUsed : 0,
          requestId: raw.requestId ? String(raw.requestId) : undefined,
          messageIds: msgIds,
          episodeId: raw.episodeId ? String(raw.episodeId) : undefined,
          permissionResult: mapStatusToLegacyResults(status).permissionResult,
          executionResult: mapStatusToLegacyResults(status).executionResult,
          failureReason: raw.failureReason ? String(raw.failureReason) : undefined,
          relatedMessageId: msgIds?.[0],
          timestamp: Number(raw.timestamp || Date.now()),
        });
        importedCount++;
      }
    }

    return importedCount;
  }

  public getAllLogs(): AiActivityLog[] {
    return [...this.logs];
  }

  public getTodayLogs(): AiActivityLog[] {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    const minTimestamp = startOfToday.getTime();
    return this.logs.filter((l) => (l.updatedAt || l.timestamp) >= minTimestamp);
  }

  public getLogsForAi(aiId: string): AiActivityLog[] {
    if (!aiId) return [];
    return this.logs.filter((l) => l.aiId === aiId);
  }

  /**
   * Strict per-AI isolated query of recent proactive activity logs (max limit=10).
   * Never exposes another AI's records or system-wide logs from another character.
   */
  public getRecentProactiveLogsForAi(aiId: string, limit = 10): AiActivityLog[] {
    if (!aiId || aiId === 'system') return [];
    return this.logs
      .filter(
        (l) =>
          l.aiId === aiId &&
          (l.eventType === 'PROACTIVE_MESSAGE' || Boolean(l.triggerType) || Boolean(l.status))
      )
      .sort((a, b) => (b.updatedAt || b.timestamp || 0) - (a.updatedAt || a.timestamp || 0))
      .slice(0, Math.max(1, limit));
  }

  /**
   * User-only action to clear activity records.
   * AI cannot call this! Never seeds fake demo logs afterward.
   */
  public clearAllLogsByUser(): void {
    this.logs = [];
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(ACTIVITY_LOGS_STORAGE_KEY, '[]');
      } catch {
        // ignore
      }
    }
    this.notify();
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ai_activity_logs_changed'));
    }
  }
}

export const activityLogger = ActivityLogger.getInstance();
