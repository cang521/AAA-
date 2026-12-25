import React, { useState } from 'react';
import { Copy, Check, AlertTriangle, RotateCcw } from 'lucide-react';
import type { TestReport } from '../../../lib/testing/testTypes';
import {
  formatReportAsText,
  getStepIcon,
  getTestStatusLabel,
} from '../../../lib/testing/testReportStore';
import { formatTestDuration, formatTestTimestamp } from '../../../lib/testing/testClock';

interface TestReportProps {
  report: TestReport | null;
  isDark: boolean;
  onRetry?: () => void;
}

export const TestReportView: React.FC<TestReportProps> = ({ report, isDark, onRetry }) => {
  const [copied, setCopied] = useState(false);

  if (!report) {
    return (
      <div
        className={`rounded-2xl border p-4 text-xs ${
          isDark ? 'bg-slate-800/80 border-slate-700 text-slate-300' : 'bg-white border-sky-100 text-slate-600'
        }`}
      >
        尚未执行测试，点击上方任意测试按钮开始验证。
      </div>
    );
  }

  const badgeClass = (() => {
    switch (report.status) {
      case 'PASS':
        return isDark ? 'bg-emerald-900/60 text-emerald-200 border-emerald-700' : 'bg-emerald-50 text-emerald-800 border-emerald-200';
      case 'FAIL':
        return isDark ? 'bg-rose-900/60 text-rose-200 border-rose-700' : 'bg-rose-50 text-rose-800 border-rose-200';
      case 'BLOCKED':
        return isDark ? 'bg-amber-900/60 text-amber-200 border-amber-700' : 'bg-amber-50 text-amber-900 border-amber-200';
      default:
        return isDark ? 'bg-slate-700 text-slate-200 border-slate-600' : 'bg-sky-50 text-sky-800 border-sky-200';
    }
  })();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatReportAsText(report));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section
      className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 text-xs ${
        isDark ? 'bg-slate-800/95 border-slate-700 text-slate-100' : 'bg-white border-sky-100 text-slate-800'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-bold text-sm">{report.testName}</div>
          <div className={isDark ? 'text-[11px] text-slate-300 mt-0.5' : 'text-[11px] text-slate-600 mt-0.5'}>
            角色：{report.characterName} · {report.testMode === 'real' ? '真实执行' : '模拟诊断'} · {formatTestTimestamp(report.startedAt)}
          </div>
        </div>
        <span className={`shrink-0 px-2 py-0.5 rounded-lg border text-[11px] font-bold ${badgeClass}`}>
          {getTestStatusLabel(report.status)}
        </span>
      </div>

      <div className={`grid grid-cols-3 gap-1.5 text-[11px] ${isDark ? 'text-slate-200' : 'text-slate-700'}`}>
        <div className={`rounded-xl px-2 py-1.5 ${isDark ? 'bg-slate-900/70' : 'bg-sky-50'}`}>
          耗时：{formatTestDuration(report.durationMs)}
        </div>
        <div className={`rounded-xl px-2 py-1.5 ${isDark ? 'bg-slate-900/70' : 'bg-sky-50'}`}>
          API：{report.apiCallCount} 次
        </div>
        <div className={`rounded-xl px-2 py-1.5 ${isDark ? 'bg-slate-900/70' : 'bg-sky-50'}`}>
          决策：{report.decision || '无'}
        </div>
      </div>

      <div className="space-y-1 text-[11px]">
        <div><b>预期：</b>{report.expectedResult}</div>
        <div><b>实际：</b>{report.actualResult}</div>
        {report.blockReason && (
          <div className={isDark ? 'text-amber-300 flex items-start gap-1' : 'text-amber-800 flex items-start gap-1'}>
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
            <span><b>拦截原因：</b>{report.blockReason}</span>
          </div>
        )}
        {report.errorMessage && (
          <div className={isDark ? 'text-rose-300' : 'text-rose-700'}>
            <b>错误：</b>{report.errorMessage}
          </div>
        )}
      </div>

      <div className={`rounded-xl p-2.5 space-y-1.5 border ${isDark ? 'bg-slate-900/70 border-slate-700' : 'bg-[#f5faff] border-sky-100'}`}>
        <div className="font-bold text-[11px]">执行步骤</div>
        {report.steps.map((s) => (
          <div key={s.id} className="text-[11px] leading-relaxed flex items-start gap-1.5">
            <span className="shrink-0">{getStepIcon(s.status)}</span>
            <div className="min-w-0">
              <span className="font-semibold">{s.label}</span>
              {s.detail ? (
                <span className={isDark ? 'text-slate-300' : 'text-slate-600'}> — {s.detail}</span>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center gap-2 pt-1">
        <button
          onClick={() => void handleCopy()}
          className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold ${
            isDark
              ? 'bg-slate-700 border-slate-600 text-sky-100'
              : 'bg-sky-50 border-sky-200 text-sky-800'
          }`}
        >
          {copied ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
          {copied ? '已复制脱敏报告' : '复制本次报告'}
        </button>
        {onRetry && (
          <button
            onClick={onRetry}
            className="flex items-center justify-center gap-1 px-3 py-2 rounded-xl bg-sky-500 text-white text-xs font-semibold"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            重跑
          </button>
        )}
      </div>
    </section>
  );
};
