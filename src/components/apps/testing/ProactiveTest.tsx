import React, { useState } from 'react';
import { Bell, AlertTriangle } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import {
  PROACTIVE_PRESETS,
  runProactiveTestScenario,
} from '../../../lib/testing/proactiveTestRunner';
import type { TestExecutionMode, TestReport } from '../../../lib/testing/testTypes';
import { TestReportView } from './TestReport';

interface ProactiveTestProps {
  character: AiCharacter;
  isDark: boolean;
}

export const ProactiveTest: React.FC<ProactiveTestProps> = ({ character, isDark }) => {
  const [mode, setMode] = useState<TestExecutionMode>('simulate');
  const [customMinutes, setCustomMinutes] = useState('180');
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<TestReport | null>(null);
  const [lastPresetId, setLastPresetId] = useState<string>('silence_3h');

  const cardCls = isDark
    ? 'bg-slate-800/90 border-slate-700 text-slate-100'
    : 'bg-white border-sky-100 text-slate-800';
  const btnCls = isDark
    ? 'bg-slate-900 border-slate-700 text-sky-100'
    : 'bg-sky-50 border-sky-200 text-sky-900';

  const execute = async (presetId: string, minsOverride?: number) => {
    const preset = PROACTIVE_PRESETS.find((p) => p.id === presetId) || {
      id: 'custom_gap',
      label: `模拟 ${minsOverride ?? 0} 分钟未聊天`,
      silenceMinutes: Math.max(0, minsOverride ?? 0),
    };
    setLastPresetId(preset.id);
    setRunning(true);
    try {
      const res = await runProactiveTestScenario(character, { ...preset, mode });
      setReport(res);
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold flex items-center gap-1.5">
            <Bell className="w-4 h-4 text-sky-500" />
            AI主动消息测试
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
          <div className={`rounded-xl border p-2.5 text-[11px] flex items-start gap-1.5 ${isDark ? 'bg-amber-900/40 border-amber-700 text-amber-100' : 'bg-amber-50 border-amber-200 text-amber-900'}`}>
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>本次测试可能调用真实API、消耗额度，并产生真实聊天消息或系统通知。用户明确设置的免打扰、全局暂停和禁止权限始终有效。</span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-2">
          {PROACTIVE_PRESETS.map((p) => (
            <button
              key={p.id}
              disabled={running}
              onClick={() => void execute(p.id)}
              className={`rounded-xl border px-2.5 py-2 text-[11px] font-semibold text-left active:scale-[0.98] disabled:opacity-50 ${btnCls}`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 pt-1">
          <input
            type="number"
            min={0}
            value={customMinutes}
            onChange={(e) => setCustomMinutes(e.target.value)}
            placeholder="自定义分钟数"
            className={`flex-1 rounded-xl border px-3 py-2 text-xs outline-none ${
              isDark ? 'bg-slate-900 border-slate-600 text-slate-100' : 'bg-white border-sky-200 text-slate-800'
            }`}
          />
          <button
            disabled={running}
            onClick={() => void execute('custom_gap', Math.max(0, Number(customMinutes) || 0))}
            className="px-3.5 py-2 rounded-xl bg-sky-500 text-white text-xs font-bold disabled:opacity-50"
          >
            {running ? '执行中…' : '自定义时长判断'}
          </button>
        </div>
      </section>

      <TestReportView
        report={report}
        isDark={isDark}
        onRetry={() => void execute(lastPresetId, Math.max(0, Number(customMinutes) || 0))}
      />
    </div>
  );
};
