/**
 * BackgroundEvaluationStore.ts
 * Real audit store for background & foreground-tick AI proactive/care evaluation decisions.
 *
 * Strict Honesty Rules:
 * - Zero seeded, mock, or placeholder records.
 * - Records only genuine evaluation cycles from Web foreground ticks, Android WorkManager,
 *   or Android AiBackgroundEvaluationService.
 * - Never stores raw API keys, full chat logs, or screenshot image bytes.
 */

export type BackgroundEvaluationDecision =
  | 'SKIP'
  | 'BLOCKED'
  | 'WAIT'
  | 'TRIGGER_CARE'
  | 'TRIGGER_MESSAGE'
  | 'FAILED';

export type BackgroundEvaluationExecutionResult =
  | 'SUCCESS'
  | 'BLOCKED'
  | 'FAILED'
  | 'SKIPPED';

export type BackgroundEvaluationSource =
  | 'android_service'
  | 'workmanager'
  | 'foreground_tick';

export interface BackgroundEvaluationRecord {
  id: string;
  evaluatedAt: number;
  aiId: string;
  aiName: string;
  contextTypesUsed: string[];
  decision: BackgroundEvaluationDecision;
  triggered: boolean;
  skipOrRejectReason?: string;
  executionResult: BackgroundEvaluationExecutionResult;
  source: BackgroundEvaluationSource;
  triggerType?: string;
  eventId?: string;
  requestId?: string;
}

export const BG_EVAL_STORAGE_KEY = 'mobile_ai_bg_eval_records_v1';
const MAX_EVAL_RECORDS = 200;

function normalizeDecision(raw: unknown): BackgroundEvaluationDecision {
  const s = typeof raw === 'string' ? raw.toUpperCase() : '';
  if (
    s === 'SKIP' ||
    s === 'BLOCKED' ||
    s === 'WAIT' ||
    s === 'TRIGGER_CARE' ||
    s === 'TRIGGER_MESSAGE' ||
    s === 'FAILED'
  ) {
    return s;
  }
  return 'SKIP';
}

function normalizeExecResult(raw: unknown): BackgroundEvaluationExecutionResult {
  const s = typeof raw === 'string' ? raw.toUpperCase() : '';
  if (s === 'SUCCESS' || s === 'BLOCKED' || s === 'FAILED' || s === 'SKIPPED') {
    return s;
  }
  return 'SKIPPED';
}

function normalizeSource(raw: unknown): BackgroundEvaluationSource {
  const s = typeof raw === 'string' ? raw.toLowerCase() : '';
  if (s === 'android_service' || s === 'workmanager' || s === 'foreground_tick') {
    return s;
  }
  return 'foreground_tick';
}

class BackgroundEvaluationStore {
  private static instance: BackgroundEvaluationStore;
  private records: BackgroundEvaluationRecord[] = [];
  private listeners: Array<() => void> = [];

  private constructor() {
    this.loadFromStorage();
  }

  public static getInstance(): BackgroundEvaluationStore {
    if (!BackgroundEvaluationStore.instance) {
      BackgroundEvaluationStore.instance = new BackgroundEvaluationStore();
    }
    return BackgroundEvaluationStore.instance;
  }

  private loadFromStorage(): void {
    try {
      if (typeof localStorage === 'undefined') {
        this.records = [];
        return;
      }
      const raw = localStorage.getItem(BG_EVAL_STORAGE_KEY);
      if (!raw) {
        this.records = [];
        return;
      }
      const parsed = JSON.parse(raw);
      this.records = Array.isArray(parsed) ? parsed : [];
    } catch {
      this.records = [];
    }
  }

  public reloadFromStorage(): void {
    this.loadFromStorage();
    this.notify();
  }

  private saveToStorage(): void {
    try {
      if (typeof localStorage === 'undefined') return;
      if (this.records.length > MAX_EVAL_RECORDS) {
        this.records = this.records.slice(0, MAX_EVAL_RECORDS);
      }
      localStorage.setItem(BG_EVAL_STORAGE_KEY, JSON.stringify(this.records));
    } catch (e) {
      console.warn('[BackgroundEvaluationStore] saveToStorage failed:', e);
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  private notify(): void {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        // ignore listener failure
      }
    }
  }

  public recordEvaluation(
    input: Omit<BackgroundEvaluationRecord, 'id' | 'evaluatedAt'> & {
      id?: string;
      evaluatedAt?: number;
    }
  ): BackgroundEvaluationRecord {
    const record: BackgroundEvaluationRecord = {
      id:
        input.id ||
        `bgeval_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      evaluatedAt:
        typeof input.evaluatedAt === 'number' && Number.isFinite(input.evaluatedAt)
          ? input.evaluatedAt
          : Date.now(),
      aiId: String(input.aiId || 'system'),
      aiName: String(input.aiName || input.aiId || 'AI'),
      contextTypesUsed: Array.isArray(input.contextTypesUsed)
        ? input.contextTypesUsed.map((s) => String(s)).filter(Boolean)
        : [],
      decision: normalizeDecision(input.decision),
      triggered: Boolean(input.triggered),
      skipOrRejectReason: input.skipOrRejectReason
        ? String(input.skipOrRejectReason).slice(0, 300)
        : undefined,
      executionResult: normalizeExecResult(input.executionResult),
      source: normalizeSource(input.source),
      triggerType: input.triggerType ? String(input.triggerType) : undefined,
      eventId: input.eventId ? String(input.eventId) : undefined,
      requestId: input.requestId ? String(input.requestId) : undefined,
    };

    const existingIdx = this.records.findIndex((r) => r.id === record.id);
    if (existingIdx >= 0) {
      this.records[existingIdx] = record;
    } else {
      this.records.unshift(record);
    }

    if (this.records.length > MAX_EVAL_RECORDS) {
      this.records = this.records.slice(0, MAX_EVAL_RECORDS);
    }

    this.saveToStorage();
    this.notify();
    return record;
  }

  public importNativeEvaluations(rawArr: any[]): number {
    if (!Array.isArray(rawArr) || rawArr.length === 0) return 0;
    let added = 0;
    const existingIds = new Set(this.records.map((r) => r.id));

    for (const raw of rawArr) {
      if (!raw || typeof raw !== 'object') continue;
      const id =
        typeof raw.id === 'string' && raw.id.trim()
          ? raw.id.trim()
          : `bgeval_native_${raw.evaluatedAt || Date.now()}_${String(raw.aiId || 'ai')}`;
      if (existingIds.has(id)) continue;

      const rec: BackgroundEvaluationRecord = {
        id,
        evaluatedAt:
          typeof raw.evaluatedAt === 'number' && Number.isFinite(raw.evaluatedAt)
            ? raw.evaluatedAt
            : Date.now(),
        aiId: String(raw.aiId || 'system'),
        aiName: String(raw.aiName || raw.aiId || 'AI'),
        contextTypesUsed: Array.isArray(raw.contextTypesUsed)
          ? raw.contextTypesUsed.map((s: any) => String(s)).filter(Boolean)
          : [],
        decision: normalizeDecision(raw.decision),
        triggered: Boolean(raw.triggered),
        skipOrRejectReason: raw.skipOrRejectReason
          ? String(raw.skipOrRejectReason).slice(0, 300)
          : undefined,
        executionResult: normalizeExecResult(raw.executionResult),
        source: normalizeSource(raw.source || 'workmanager'),
        triggerType: raw.triggerType ? String(raw.triggerType) : undefined,
        eventId: raw.eventId ? String(raw.eventId) : undefined,
        requestId: raw.requestId ? String(raw.requestId) : undefined,
      };
      this.records.unshift(rec);
      existingIds.add(id);
      added++;
    }

    if (added > 0) {
      this.records.sort((a, b) => b.evaluatedAt - a.evaluatedAt);
      if (this.records.length > MAX_EVAL_RECORDS) {
        this.records = this.records.slice(0, MAX_EVAL_RECORDS);
      }
      this.saveToStorage();
      this.notify();
    }
    return added;
  }

  public getRecords(filters?: {
    aiId?: string;
    decision?: BackgroundEvaluationDecision | 'ALL';
  }): BackgroundEvaluationRecord[] {
    return this.records.filter((r) => {
      if (filters?.aiId && filters.aiId !== 'all' && r.aiId !== filters.aiId) {
        return false;
      }
      if (filters?.decision && filters.decision !== 'ALL' && r.decision !== filters.decision) {
        return false;
      }
      return true;
    });
  }

  public clearByUser(): void {
    this.records = [];
    this.saveToStorage();
    this.notify();
  }
}

export const backgroundEvaluationStore = BackgroundEvaluationStore.getInstance();
