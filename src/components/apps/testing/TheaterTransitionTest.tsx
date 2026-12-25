import React, { useState } from 'react';
import { MessageSquareHeart } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import {
  THEATER_TRANSITION_SCENARIOS,
  runTheaterTransitionTestScenario,
} from '../../../lib/testing/theaterTransitionTestRunner';
import type { TestReport } from '../../../lib/testing/testTypes';
import { TestReportView } from './TestReport';

interface TheaterTransitionTestProps {
  character: AiCharacter;
  isDark: boolean;
}

export const TheaterTransitionTest: React.FC<TheaterTransitionTestProps> = ({ character, isDark }) => {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<TestReport | null>(null);
  const [lastId, setLastId] = useState<string>(THEATER_TRANSITION_SCENARIOS[0].id);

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
      setReport(await runTheaterTransitionTestScenario(character, id));
    } finally {
      setRunning(false);
    }
  };

  const runAll = async () => {
    setRunning(true);
    try {
      let last: TestReport | null = null;
      for (const s of THEATER_TRANSITION_SCENARIOS) {
        last = await runTheaterTransitionTestScenario(character, s.id);
      }
      setReport(last);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold flex items-center gap-1.5">
            <MessageSquareHeart className="w-4 h-4 text-sky-500" />
            剧场与微信衔接测试（7项）
          </h2>
          <button
            disabled={running}
            onClick={() => void runAll()}
            className="px-2.5 py-1 rounded-lg bg-sky-500 text-white text-[11px] font-bold disabled:opacity-50"
          >
            一键连跑
          </button>
        </div>
        <p className={isDark ? 'text-[11px] text-slate-300' : 'text-[11px] text-slate-600'}>
          校验共游状态感知、暂退不总结、完结完整总结不截断、单次幂等恢复真身微信及虚构/现实隔离。
        </p>
        <div className="grid grid-cols-2 gap-2">
          {THEATER_TRANSITION_SCENARIOS.map((s) => (
            <button
              key={s.id}
              disabled={running}
              onClick={() => void run(s.id)}
              className={`text-left rounded-xl border px-2.5 py-2 text-[11px] font-semibold disabled:opacity-50 ${btnCls}`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </section>

      <TestReportView report={report} isDark={isDark} onRetry={() => void run(lastId)} />
    </div>
  );
};
