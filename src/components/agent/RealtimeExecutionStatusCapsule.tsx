import React, { useId, useState, useSyncExternalStore } from 'react';
import { snapshot, watch, type Run } from '../../lib/agent/AgentExecutionStore';
import { TOOL_REGISTRY } from '../../lib/agent/ToolRegistry';
import { loadApiLogs } from '../../lib/storage';
import { getMessagesByIds } from '../../lib/chatDb';
import type { ChatMessage } from '../../types';
import './execution.css';

const icons = {
  device: 'M6 8h12v13H6zM8 5Q12 1 16 5M10 7Q12 5 14 7M12 16v1',
  save_memory: 'M12 6Q8 3 2 5v14Q8 17 12 20Q16 17 22 19V12M12 6V20M19 2v8M15 6h8',
  history_search:
    'M4 4h11a2 2 0 0 1 2 2v3M9 15H7l-4 3V6Q3 4 4 4 M7 8h4 M19 14a5 5 0 1 1-10 0 5 5 0 1 1 10 0 M18 18l4 4',
  memory_recall:
    'M12 5Q9 0 6 5Q2 6 4 11Q0 16 6 18Q8 23 12 19Q17 22 18 17Q23 14 19 10M12 5v14M6 5l2 3M18 2v6M15 5h6',
  auto_recall: 'M12 6Q8 3 2 5v14Q8 17 12 20Q16 17 22 19V5Q16 3 12 6V20M6 9l3 1M15 10l3-1',
  screen_view: 'M4 3h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V5q0-2 2-2M5 11Q12 2 19 11Q12 20 5 11M12 10v2M9 22h6',
  get_current_time: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
  weather_query: 'M6 18a4 4 0 1 1 0-8 6 6 0 0 1 11 1 4 4 0 0 1 1 8H7M3 8a4 4 0 0 1 7-4M5 1v1M1 4l1 1',
  trigger: 'M13 2L6 13h5l-1 9 8-12h-6zM4 6q-5 9 3 14M17 4q8 4 3 13',
  failure: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6m0 3v.3',
  success: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M7 12l3 3 7-7',
};
function Icon({ name }: { name: keyof typeof icons }) {
  const id = 'ice' + useId().replace(/:/g, '');
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={{ flexShrink: 0, display: 'inline', verticalAlign: 'middle' }}
    >
      <defs>
        <linearGradient id={id} x2=".6" y2="1">
          <stop stopColor="#38BDF8" />
          <stop offset="1" stopColor="#006DAA" />
        </linearGradient>
      </defs>
      <path
        d={icons[name]}
        fill="none"
        stroke={name === 'failure' ? '#b63c50' : 'url(#' + id + ')'}
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
export function RealtimeExecutionStatusCapsule({ id }: { id: string }) {
  const task = useSyncExternalStore(watch, () => snapshot(id));
  if (!task) return null;
  return (
    <div role="status" className="ice-live">
      <span className="ice-status">
        <Icon name={task.failed ? 'failure' : /…$|^未|^等待/.test(task.text) ? task.name : 'success'} />
        {task.text}
      </span>
    </div>
  );
}
function Original({
  id,
  role,
  jump,
  index,
}: {
  index: number;
  id: string;
  role: string;
  jump: (id: string) => void;
}) {
  const [status, set] = useState('');
  return (
    <button
      type="button"
      className="ice-link"
      onClick={async () => {
        try {
          const list = await getMessagesByIds(role, [id]);
          if (list.some((m) => m.id === id && m.characterId === role)) jump(id);
          else set('原始记录已删除');
        } catch {
          set('无法读取原文');
        }
      }}
    >
      {status || '原文 ' + (index + 1)}
    </button>
  );
}
export function ExecutionDetails({ run, jump }: { run: Run; jump: (id: string) => void }) {
  const titles = {
    ...TOOL_REGISTRY,
    device: '设备操作',
    save_memory: '保存记忆',
    auto_recall: '系统自动检索',
    screen_view: '查看屏幕',
  };
  return (
    <section className="ice-detail">
      <strong>本轮执行记录</strong>
      {run.steps.map((step) => (
        <details key={step.toolCallId}>
          <summary>
            <Icon name={step.name} /> {step.name === 'auto_recall' ? '' : 'AI 请求 · '}
            {titles[step.name]} · {step.state}
          </summary>
          <div>
            {new Date(step.startedAt).toLocaleTimeString()} · {step.duration} ms
          </div>
          {step.metrics && (
            <>
              <div>
                检索范围 {step.metrics.range} 条 ·{' '}
                {
                  {
                    VERIFIED: '有相关原始证据',
                    PARTIAL: '证据不完整',
                    CONFLICTED: '证据冲突',
                    NOT_FOUND: '未找到可靠证据',
                  }[step.metrics.tier]
                }
              </div>
              <div>
                {Object.entries(step.metrics.counts)
                  .map(([k, v]) => k + ' ' + (step.metrics!.errors.includes(k) ? '失败' : v))
                  .join(' · ')}
              </div>
              {step.metrics.ids.map((id, index) => (
                <Original key={id} index={index} role={run.roleId} id={id} jump={jump} />
              ))}
            </>
          )}
        </details>
      ))}
      {!run.steps.length && <div>本轮未记录工具调用。</div>}
      <div>
        私聊请求 {run.requests.length} 次 · 模型操作{' '}
        {run.steps.filter((x) => x.name !== 'auto_recall').length} 次 · {run.duration} ms
      </div>
      <div>
        私聊请求总 Token{' '}
        {run.requests.length && run.requests.every((r) => typeof r.total === 'number')
          ? run.requests.reduce((sum, r) => sum + (r.total ?? 0), 0)
          : '未完整返回'}
      </div>
      {run.requests.map((r, i) => (
        <details key={r.id}>
          <summary>
            请求 {i + 1} · Token {r.total ?? '未返回'}
          </summary>
          输入 {r.input ?? '未返回'} · 输出 {r.output ?? '未返回'}
          <br />
          {r.id}
        </details>
      ))}
      <small>任务 {run.runId}</small>
    </section>
  );
}
const triggers: Record<string, string> = {
  weather_alert: '天气提醒',
  important_event: '重要事件',
  inactivity_timeout: '距上次互动达到提醒时间',
  greeting: '问候',
  life_event_followup: '生活事件跟进',
  followup_topic: '话题跟进',
  app_usage: '应用使用情况',
  menstrual_care: '经期关怀',
  device_life_event: '设备事件',
};
export function TriggerDetails({ message, name }: { message: ChatMessage; name: string }) {
  const p = message.proactiveMeta;
  const trace = p?.trace;
  const logs = trace?.requests?.length ? loadApiLogs() : [];
  return (
    <section className="ice-detail">
      <strong>
        <Icon name="trigger" /> {name} · 私聊
      </strong>
      <div>{new Date(p?.generatedAt || message.timestamp).toLocaleString('zh-CN', { hour12: false })}</div>
      <div>
        来源 · {p?.fromBackgroundWorker ? 'Android 后台' : trace?.origin || p?.sourceSystem || '未记录'}
      </div>
      {p?.triggerType && <div>事件 · {triggers[p.triggerType] || p.triggerType}</div>}
      {trace ? (
        <>
          <div>决策 · {trace.decision}</div>
          <div>发送前检查 · {trace.checks.join('、')}</div>
          {trace.elapsed != null && <div>距用户上次发言 {Math.floor(trace.elapsed / 60000)} 分钟</div>}
          {trace.requests.map((id) => {
            const log = logs.find((l) => l.requestId === id);
            return (
              <div key={id}>
                关联请求 {id} · Token {log?.totalTokens ?? '未返回'}
              </div>
            );
          })}
        </>
      ) : (
        <div>此消息未保存详细条件与决策记录。</div>
      )}
      <small>任务 {p?.stepId || p?.eventId || p?.episodeId || message.turnId || message.id}</small>
    </section>
  );
}
