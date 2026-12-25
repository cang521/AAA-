import React, { useState } from 'react';
import { Database, AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import {
  MEMORY_RANGE_PROBES,
  runMemoryRetrievalTest,
  type MemorySourceReportItem,
} from '../../../lib/testing/memoryTestRunner';
import type { TestExecutionMode, TestReport } from '../../../lib/testing/testTypes';
import { formatTestTimestamp } from '../../../lib/testing/testClock';
import { TestReportView } from './TestReport';

interface MemoryTestProps {
  character: AiCharacter;
  isDark: boolean;
}

export const MemoryTest: React.FC<MemoryTestProps> = ({ character, isDark }) => {
  const [query, setQuery] = useState('我们以前讨论过什么电脑配置？');
  const [range, setRange] = useState<number>(character.maxSearchableMessages ?? 100);
  const [mode, setMode] = useState<TestExecutionMode>('simulate');
  const [running, setRunning] = useState(false);
  const [sources, setSources] = useState<MemorySourceReportItem[]>([]);
  const [report, setReport] = useState<TestReport | null>(null);
  const [expandedId, setExpandedId] = useState<string>('');

  const cardCls = isDark
    ? 'bg-slate-800/90 border-slate-700 text-slate-100'
    : 'bg-white border-sky-100 text-slate-800';
  const inputCls = isDark
    ? 'bg-slate-900 border-slate-600 text-slate-100'
    : 'bg-white border-sky-200 text-slate-800';

  const run = async (rangeOverride?: number) => {
    const targetRange = rangeOverride ?? range;
    setRange(targetRange);
    setRunning(true);
    try {
      const res = await runMemoryRetrievalTest(character, {
        query,
        requestedRange: targetRange,
        mode,
      });
      setSources(res.sources);
      setReport(res.report);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold flex items-center gap-1.5">
            <Database className="w-4 h-4 text-sky-500" />
            记忆与上下文检索测试
          </h2>
          <div className="flex rounded-xl overflow-hidden border border-sky-200 text-[11px] font-bold">
            <button
              onClick={() => setMode('simulate')}
              className={`px-2.5 py-1 ${mode === 'simulate' ? 'bg-sky-500 text-white' : isDark ? 'bg-slate-800 text-slate-300' : 'bg-white text-sky-800'}`}
            >
              模拟诊断
            </button>
            <button
              onClick={() => setMode('real')}
              className={`px-2.5 py-1 ${mode === 'real' ? 'bg-amber-500 text-white' : isDark ? 'bg-slate-800 text-slate-300' : 'bg-white text-sky-800'}`}
            >
              真实执行
            </button>
          </div>
        </div>

        {mode === 'real' && (
          <div className={`rounded-xl border p-2 text-[11px] flex items-start gap-1.5 ${isDark ? 'bg-amber-900/40 border-amber-700 text-amber-100' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>本次测试可能调用真实API、消耗额度。测试问题及测试回复绝不会自动写入长期记忆。</span>
          </div>
        )}

        <textarea
          rows={2}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="输入检索关键词或自然语言问题，例如：我上次提到的那件事情是什么？"
          className={`w-full rounded-xl border px-3 py-2 text-xs outline-none ${inputCls}`}
        />

        <div className="flex flex-wrap gap-1.5">
          {MEMORY_RANGE_PROBES.map((r) => (
            <button
              key={r}
              disabled={running}
              onClick={() => void run(r)}
              className={`px-2.5 py-1 rounded-xl border text-[11px] font-semibold ${
                range === r
                  ? 'bg-sky-500 text-white border-sky-500'
                  : isDark
                  ? 'bg-slate-900 border-slate-700 text-sky-100'
                  : 'bg-sky-50 border-sky-200 text-sky-900'
              }`}
            >
              {r}条
            </button>
          ))}
        </div>

        <button
          disabled={running}
          onClick={() => void run()}
          className="w-full py-2.5 rounded-xl bg-sky-500 text-white text-xs font-bold disabled:opacity-50"
        >
          {running ? '正在逐源检索…' : `开始跨源检索（${range}条）`}
        </button>
      </section>

      {sources.length > 0 && (
        <section className="space-y-2">
          {sources.map((s) => {
            const expanded = expandedId === s.sourceId;
            return (
              <div key={s.sourceId} className={`rounded-2xl border p-3 shadow-sm text-[11px] space-y-1 ${cardCls}`}>
                <button
                  onClick={() => setExpandedId(expanded ? '' : s.sourceId)}
                  className="w-full flex items-center justify-between gap-2 text-left"
                >
                  <span className="font-bold text-xs">{s.sourceName}</span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className={s.hitCount > 0 ? 'text-emerald-600 font-bold' : isDark ? 'text-slate-300' : 'text-slate-600'}>
                      命中 {s.hitCount} 条
                    </span>
                    {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </div>
                </button>
                <div className={`grid grid-cols-2 gap-1 ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>
                  <span>访问：{s.accessed ? '是' : '否'}</span>
                  <span>授权：{s.authorized ? '已授权' : '已屏蔽'}</span>
                  <span>可检记录：{s.searchableCount}</span>
                  <span>检索范围：{String(s.effectiveRange)}</span>
                  <span>耗时：{s.durationMs}ms</span>
                  <span>最新命中：{s.latestHitAt ? formatTestTimestamp(s.latestHitAt) : '无'}</span>
                </div>
                {s.failureReason && (
                  <div className={isDark ? 'text-amber-300' : 'text-amber-800'}>说明：{s.failureReason}</div>
                )}
                {expanded && s.snippets.length > 0 && (
                  <div className={`mt-1.5 pt-1.5 border-t space-y-1 ${isDark ? 'border-slate-700' : 'border-sky-100'}`}>
                    {s.snippets.map((sn, i) => (
                      <div key={i} className={`rounded-lg p-1.5 ${isDark ? 'bg-slate-900' : 'bg-sky-50'}`}>
                        {sn.isAiGenerated ? '【AI历史回复】' : ''}{sn.text}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </section>
      )}

      <TestReportView report={report} isDark={isDark} onRetry={() => void run()} />
    </div>
  );
};
