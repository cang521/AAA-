import React, { useState } from 'react';
import { MoonStar } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import {
  DORMANCY_SCENARIOS,
  runDormancyTestScenario,
} from '../../../lib/testing/dormancyTestRunner';
import type { TestReport } from '../../../lib/testing/testTypes';
import { TestReportView } from './TestReport';

interface DormancyTestProps {
  character: AiCharacter;
  isDark: boolean;
}

export const DormancyTest: React.FC<DormancyTestProps> = ({ character, isDark }) => {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<TestReport | null>(null);
  const [lastId, setLastId] = useState('never_chatted');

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
      setReport(await runDormancyTestScenario(character, id));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <h2 className="text-sm font-bold flex items-center gap-1.5">
          <MoonStar className="w-4 h-4 text-sky-500" />
          角色休眠测试（模拟诊断）
        </h2>
        <p className={isDark ? 'text-[11px] text-slate-300' : 'text-[11px] text-slate-600'}>
          完全只读模拟，绝不会修改角色真实聊天记录或最后互动时间。
        </p>
        <div className="grid grid-cols-2 gap-2">
          {DORMANCY_SCENARIOS.map((s) => (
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

      {report?.metadata && (
        <section className={`rounded-2xl border p-3 text-xs grid grid-cols-2 gap-2 ${cardCls}`}>
          <div><b>活跃等级：</b>{String(report.metadata.tier)}</div>
          <div><b>进入休眠：</b>{report.metadata.isDormant ? '是' : '否'}</div>
          <div><b>允许后台判断：</b>{report.metadata.allowProactiveEval ? '允许' : '禁止'}</div>
          <div><b>允许调用API：</b>{report.metadata.allowApi ? '允许' : '禁止'}</div>
          <div className="col-span-2"><b>下次允许判断：</b>{String(report.metadata.nextEvalText)}</div>
          <div className="col-span-2"><b>满足恢复条件：</b>{report.metadata.canRecoverByUserMsg ? '收到真实用户消息即可唤醒' : '手动休眠中，需手动取消'}</div>
        </section>
      )}

      <TestReportView report={report} isDark={isDark} onRetry={() => void run(lastId)} />
    </div>
  );
};
