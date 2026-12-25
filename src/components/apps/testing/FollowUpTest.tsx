import React, { useState } from 'react';
import { GitBranch } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import {
  FOLLOW_UP_SCENARIOS,
  runFollowUpTestScenario,
} from '../../../lib/testing/followUpTestRunner';
import type { TestReport } from '../../../lib/testing/testTypes';
import { TestReportView } from './TestReport';

interface FollowUpTestProps {
  character: AiCharacter;
  isDark: boolean;
}

export const FollowUpTest: React.FC<FollowUpTestProps> = ({ character, isDark }) => {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<TestReport | null>(null);
  const [lastId, setLastId] = useState('modes_5');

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
      setReport(await runFollowUpTestScenario(character, id));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <h2 className="text-sm font-bold flex items-center gap-1.5">
          <GitBranch className="w-4 h-4 text-sky-500" />
          WAIT及追问测试（模拟诊断）
        </h2>
        <p className={isDark ? 'text-[11px] text-slate-300' : 'text-[11px] text-slate-600'}>
          校验五种决策、WAIT 不预存未来正文、过期清理及重复事件拦截。
        </p>
        <div className="space-y-1.5">
          {FOLLOW_UP_SCENARIOS.map((s) => (
            <button
              key={s.id}
              disabled={running}
              onClick={() => void run(s.id)}
              className={`w-full text-left rounded-xl border px-3 py-2 text-xs font-semibold disabled:opacity-50 ${btnCls}`}
            >
              <div>{s.label}</div>
              <div className={isDark ? 'text-[10px] font-normal text-slate-300 mt-0.5' : 'text-[10px] font-normal text-slate-600 mt-0.5'}>
                {s.description}
              </div>
            </button>
          ))}
        </div>
      </section>
      <TestReportView report={report} isDark={isDark} onRetry={() => void run(lastId)} />
    </div>
  );
};
