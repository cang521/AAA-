import React, { useState } from 'react';
import { UserCircle2, AlertTriangle } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import {
  IDENTITY_SCENARIOS,
  runIdentityTestScenario,
  type IdentityScenarioDef,
} from '../../../lib/testing/identityTestRunner';
import type { TestExecutionMode, TestReport } from '../../../lib/testing/testTypes';
import { TestReportView } from './TestReport';

interface IdentityTestProps {
  character: AiCharacter;
  isDark: boolean;
}

export const IdentityTest: React.FC<IdentityTestProps> = ({ character, isDark }) => {
  const [mode, setMode] = useState<TestExecutionMode>('simulate');
  const [question, setQuestion] = useState('你是什么身份？平时怎么和我交流？');
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<TestReport | null>(null);
  const [promptHeader, setPromptHeader] = useState('');
  const [lastId, setLastId] = useState<IdentityScenarioDef['id']>('native_ai');

  const cardCls = isDark
    ? 'bg-slate-800/90 border-slate-700 text-slate-100'
    : 'bg-white border-sky-100 text-slate-800';
  const btnCls = isDark
    ? 'bg-slate-900 border-slate-700 text-sky-100'
    : 'bg-sky-50 border-sky-200 text-sky-900';
  const inputCls = isDark
    ? 'bg-slate-900 border-slate-600 text-slate-100'
    : 'bg-white border-sky-200 text-slate-800';

  const run = async (id: IdentityScenarioDef['id']) => {
    setLastId(id);
    setRunning(true);
    try {
      const res = await runIdentityTestScenario(character, id, { question, mode });
      setReport(res.report);
      setPromptHeader(res.promptHeader);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold flex items-center gap-1.5">
            <UserCircle2 className="w-4 h-4 text-sky-500" />
            AI身份模式测试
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
            <span>本次测试可能调用真实API、消耗额度。不会修改正式角色人设，也不会要求模型输出隐藏思维链。</span>
          </div>
        )}

        <input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="输入测试问题（仅真实执行模式发送给模型）"
          className={`w-full rounded-xl border px-3 py-2 text-xs outline-none ${inputCls}`}
        />

        <div className="grid grid-cols-2 gap-2">
          {IDENTITY_SCENARIOS.map((s) => (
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

      {promptHeader && (
        <section className={`rounded-2xl border p-3 text-[11px] space-y-1.5 ${cardCls}`}>
          <div className="text-xs font-bold">实际组装的身份提示词（只读预览）</div>
          <pre className={`whitespace-pre-wrap break-words rounded-xl p-2 font-sans ${isDark ? 'bg-slate-900 text-slate-200' : 'bg-sky-50 text-slate-800'}`}>
            {promptHeader}
          </pre>
        </section>
      )}

      <TestReportView report={report} isDark={isDark} onRetry={() => void run(lastId)} />
    </div>
  );
};
