/**
 * AgentExecutionStore.ts
 * Unified Execution Record & Persistence for AI Agent tasks, tool calls, and trigger tracking.
 */

export type TriggerSource =
  | 'USER_MESSAGE'
  | 'SCHEDULED'
  | 'SYSTEM_EVENT'
  | 'SCENE_RULE'
  | 'AI_DECISION'
  | 'HYBRID'
  | 'MANUAL_TEST'
  | 'FOLLOW_UP'
  | 'UNKNOWN';

export type DecisionSource = 'AI_AUTONOMOUS' | 'SYSTEM_RULE' | 'USER_INITIATED' | 'HYBRID';

export interface AgentExecutionRecord {
  runId: string;
  requestId: string;
  toolCallId?: string;
  roleId: string;
  conversationId: string;
  messageIds?: string[];
  triggerSource: TriggerSource;
  decisionSource: DecisionSource;
  startedAt: number;
  finishedAt?: number;
  status: 'running' | 'success' | 'failed' | 'timeout' | 'interrupted';
  toolName?: string;
  sanitizedArguments?: Record<string, any>;
  resultSummary?: string;
  sourceMessageIds?: string[];
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  totalTokens: number;
  duration: number; // ms
  errorCode?: string;
  errorMessage?: string;
  triggerConditions?: {
    scheduledCheckMet?: boolean;
    dndActive?: boolean;
    proactiveEnabled?: boolean;
    offlineMode?: boolean;
    usageTimeMet?: boolean;
    permissionGranted?: boolean;
    sceneRuleMatched?: boolean;
  };
}

const EXECUTION_LOGS_KEY = 'phone_agent_execution_records_v1';

export class AgentExecutionStore {
  private static instance: AgentExecutionStore;
  private records: AgentExecutionRecord[] = [];
  private listeners: Array<() => void> = [];

  private constructor() {
    this.load();
  }

  public static getInstance(): AgentExecutionStore {
    if (!AgentExecutionStore.instance) {
      AgentExecutionStore.instance = new AgentExecutionStore();
    }
    return AgentExecutionStore.instance;
  }

  private load(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      const raw = localStorage.getItem(EXECUTION_LOGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.records = parsed;
        }
      }
    } catch (e) {
      console.warn('Failed to load agent execution records:', e);
      this.records = [];
    }
  }

  private persist(): void {
    if (typeof localStorage === 'undefined') return;
    try {
      this.records = this.records.slice(0, 300); // Keep newest 300 records
      localStorage.setItem(EXECUTION_LOGS_KEY, JSON.stringify(this.records));
      this.listeners.forEach((fn) => fn());
    } catch (e) {
      console.warn('Failed to persist agent execution records:', e);
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  public record(record: AgentExecutionRecord): void {
    const idx = this.records.findIndex((r) => r.runId === record.runId && r.requestId === record.requestId && r.toolCallId === record.toolCallId);
    if (idx >= 0) {
      this.records[idx] = { ...this.records[idx], ...record };
    } else {
      this.records.unshift(record);
    }
    this.persist();
  }

  public getRecordsForCharacter(roleId: string): AgentExecutionRecord[] {
    return this.records.filter((r) => r.roleId === roleId);
  }

  public getRecordByRunId(runId: string): AgentExecutionRecord | undefined {
    return this.records.find((r) => r.runId === runId);
  }

  public clearAll(): void {
    this.records = [];
    this.persist();
  }
}

export const agentExecutionStore = AgentExecutionStore.getInstance();
