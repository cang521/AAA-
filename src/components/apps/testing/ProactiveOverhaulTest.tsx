import React, { useState } from 'react';
import { CheckCircle2, Layers, XCircle } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import {
  PROACTIVE_OVERHAUL_SCENARIOS,
  runProactiveOverhaulScenario,
} from '../../../lib/testing/proactiveOverhaulTestRunner';
import type { TestReport } from '../../../lib/testing/testTypes';
import { TestReportView } from './TestReport';

interface ProactiveOverhaulTestProps {
  character: AiCharacter;
  isDark: boolean;
}

export const ProactiveOverhaulTest: React.FC<ProactiveOverhaulTestProps> = ({
  character,
  isDark,
}) => {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<TestReport | null>(null);
  const [results, setResults] = useState<Record<string, 'PASS' | 'FAIL'>>({});
  const [lastId, setLastId] = useState<string>(PROACTIVE_OVERHAUL_SCENARIOS[0].id);

  const cardCls = isDark
    ? 'bg-slate-800/90 border-slate-700 text-slate-100'
    : 'bg-white border-sky-100 text-slate-800';
  const btnCls = isDark
    ? 'bg-slate-900 border-slate-700 text-sky-100'
    : 'bg-sky-50 border-sky-200 text-sky-900';

  const run = async (id: string) => {
    setLastId(id);
    setRunning(true);
    try {
      const r = await runProactiveOverhaulScenario(character, id);
      setReport(r);
      setResults((prev) => ({ ...prev, [id]: r.status === 'PASS' ? 'PASS' : 'FAIL' }));
    } finally {
      setRunning(false);
    }
  };

  const runAll = async () => {
    setRunning(true);
    const nextResults: Record<string, 'PASS' | 'FAIL'> = {};
    try {
      let last: TestReport | null = null;
      for (const s of PROACTIVE_OVERHAUL_SCENARIOS) {
        const r = await runProactiveOverhaulScenario(character, s.id);
        nextResults[s.id] = r.status === 'PASS' ? 'PASS' : 'FAIL';
        last = r;
      }
      setResults(nextResults);
      setReport(last);
    } finally {
      setRunning(false);
    }
  };

  const passedCount = Object.values(results).filter((v) => v === 'PASS').length;
  const doneCount = Object.keys(results).length;

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold flex items-center gap-1.5">
            <Layers className="w-4 h-4 text-sky-500" />
            主动系统专项测试（11项）
          </h2>
          <button
            disabled={running}
            onClick={() => void runAll()}
            className="px-2.5 py-1 rounded-lg bg-sky-500 text-white text-[11px] font-bold disabled:opacity-50"
          >
            {running ? '运行中…' : '一键全测'}
          </button>
        </div>
        <p className={isDark ? 'text-[11px] text-slate-300' : 'text-[11px] text-slate-600'}>
          零成本隔离模拟，执行后自动还原快照；不调用付费 API、不污染正式聊天记录、记忆或定时器。
          {doneCount > 0 ? ` 当前已测 ${doneCount}/${PROACTIVE_OVERHAUL_SCENARIOS.length}（通过 ${passedCount}）。` : ''}
        </p>
        <div className="grid grid-cols-1 gap-2">
          {PROACTIVE_OVERHAUL_SCENARIOS.map((s) => {
            const st = results[s.id];
            return (
              <button
                key={s.id}
                disabled={running}
                onClick={() => void run(s.id)}
                className={`text-left rounded-xl border px-3 py-2 flex items-center justify-between gap-2 disabled:opacity-50 ${btnCls}`}
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-bold truncate">{s.label}</div>
                  <div className={`text-[10px] truncate ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                    {s.description}
                  </div>
                </div>
                {st === 'PASS' ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                ) : st === 'FAIL' ? (
                  <XCircle className="w-4 h-4 text-rose-500 shrink-0" />
                ) : null}
              </button>
            );
          })}
        </div>
      </section>

      <TestReportView report={report} isDark={isDark} onRetry={() => void run(lastId)} />
    </div>
  );
};
