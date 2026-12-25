import React, { useState } from 'react';
import { Clock } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import { TIME_SCENARIOS, runTimeTestScenario } from '../../../lib/testing/timeTestRunner';
import type { TestReport } from '../../../lib/testing/testTypes';
import { TestReportView } from './TestReport';

interface TimeTestProps {
  character: AiCharacter;
  isDark: boolean;
}

export const TimeTest: React.FC<TimeTestProps> = ({ character, isDark }) => {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<TestReport | null>(null);
  const [lastId, setLastId] = useState('msg_0800_0815_reply_1230');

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
      setReport(await runTimeTestScenario(character, id));
    } finally {
      setRunning(false);
    }
  };

  const preview = (report?.metadata?.preview as Record<string, string> | undefined) || undefined;

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <h2 className="text-sm font-bold flex items-center gap-1.5">
          <Clock className="w-4 h-4 text-sky-500" />
          时间感知测试（模拟诊断）
        </h2>
        <div className="space-y-1.5">
          {TIME_SCENARIOS.map((s) => (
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

      {preview && (
        <section className={`rounded-2xl border p-3 text-[11px] space-y-1.5 ${cardCls}`}>
          <div className="text-xs font-bold">时间信息对比</div>
          {Object.entries(preview).map(([k, v]) => (
            <div key={k} className={`rounded-xl p-2 whitespace-pre-wrap ${isDark ? 'bg-slate-900' : 'bg-sky-50'}`}>
              <b>{k}：</b>{v}
            </div>
          ))}
        </section>
      )}

      <TestReportView report={report} isDark={isDark} onRetry={() => void run(lastId)} />
    </div>
  );
};
