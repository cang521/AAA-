import type { retrieveUnifiedMemories } from '../UnifiedMemoryRetriever';
import type { ReadName } from './ToolRegistry';
export type ToolName = ReadName | 'device' | 'save_memory' | 'screen_view' | 'auto_recall';
export type Metrics = Awaited<ReturnType<typeof retrieveUnifiedMemories>>['metrics'];
export interface Step {
  toolCallId: string;
  name: ToolName;
  startedAt: number;
  duration: number;
  state: string;
  metrics?: Metrics;
}
export interface Run {
  runId: string;
  roleId: string;
  startedAt: number;
  duration: number;
  requests: { id: string; input?: number; output?: number; total?: number }[];
  steps: Step[];
}
export type Live = { key: string; name: ToolName; text: string; failed?: boolean };
const live = new Map<string, Live>();
const watchers = new Set<() => void>();
export function watch(fn: () => void) {
  watchers.add(fn);
  return () => {
    watchers.delete(fn);
  };
}
export const snapshot = (id: string) => live.get(id);
function publish(id: string, value?: Live) {
  if (value) live.set(id, value);
  else live.delete(id);
  watchers.forEach((fn) => fn());
}
// Persist only small metadata on its owning IndexedDB messages. No second copy of text.
export function createRun(roleId: string, taskId: string) {
  const run: Run = {
    roleId,
    runId: taskId + '-' + Date.now(),
    startedAt: Date.now(),
    duration: 0,
    requests: [],
    steps: [],
  };
  function request(data: any) {
    const a = data?.apiLog;
    const id = a?.requestId || data?.requestId || run.runId + '-' + run.requests.length;
    if (run.requests.some((v) => v.id === id)) return;
    const token = (x: unknown) => (typeof x === 'number' && a?.isRealTokens !== false ? x : undefined);
    run.requests.push({
      id,
      input: token(a?.promptTokens),
      output: token(a?.completionTokens),
      total: token(a?.totalTokens),
    });
  }
  async function track<T>(
    name: ToolName,
    text: string,
    fn: () => Promise<T>,
    describe: (r: T) => { state: string; metrics?: Metrics },
  ) {
    const startedAt = Date.now(),
      key = run.runId + '-' + run.steps.length;
    publish(roleId, { name, key, text });
    let outcome: { state: string; metrics?: Metrics } = { state: '执行失败' };
    try {
      const value = await fn();
      outcome = describe(value);
      return value;
    } finally {
      run.steps.push({ toolCallId: key, name, startedAt, duration: Date.now() - startedAt, ...outcome });
      if (snapshot(roleId)?.key === key) {
        const failed = /失败|不足|超时|拒绝|中断/.test(outcome.state);
        publish(roleId, { name, key, text: outcome.state, failed });
        setTimeout(
          () => {
            if (snapshot(roleId)?.key === key) publish(roleId);
          },
          failed ? 3000 : 1500,
        );
      }
    }
  }
  return { run, track, request };
}
