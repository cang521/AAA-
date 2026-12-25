import React, { useEffect, useState } from 'react';
import { Copy, Trash2, Download, Check, ShieldAlert, RotateCcw } from 'lucide-react';
import type { TestReport } from '../../../lib/testing/testTypes';
import {
  clearTestReports,
  formatReportsBundleText,
  getTestStatusLabel,
  loadTestReports,
} from '../../../lib/testing/testReportStore';
import { cleanupRealTestChatRecords } from '../../../lib/testing/testDataIsolation';
import { formatTestDuration, formatTestTimestamp } from '../../../lib/testing/testClock';
import { TestReportView } from './TestReport';

interface TestHistoryProps {
  isDark: boolean;
  onRetryModule?: (moduleId: string) => void;
}

export const TestHistory: React.FC<TestHistoryProps> = ({ isDark, onRetryModule }) => {
  const [reports, setReports] = useState<TestReport[]>([]);
  const [selected, setSelected] = useState<TestReport | null>(null);
  const [statusFilter, setStatusFilter] = useState<'ALL' | TestReport['status']>('ALL');
  const [notice, setNotice] = useState('');
  const [copiedKey, setCopiedKey] = useState('');

  const reload = () => {
    const list = loadTestReports();
    setReports(list);
    if (selected) {
      setSelected(list.find((r) => r.testId === selected.testId) || null);
    }
  };

  useEffect(() => {
    reload();
  }, []);

  const filtered =
    statusFilter === 'ALL' ? reports : reports.filter((r) => r.status === statusFilter);
  const failedReports = reports.filter((r) => r.status === 'FAIL');

  const copyText = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setNotice(`已复制：${label}（已自动脱敏）`);
      window.setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      setNotice('当前环境无法访问剪贴板，请尝试导出文本文件。');
    }
  };

  const handleExport = () => {
    const text = formatReportsBundleText(reports, '小手机测试中心全部报告');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `xiaoshouji_test_report_${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    setNotice('已导出全部脱敏测试报告');
  };

  const handleCleanupChat = async () => {
    const res = await cleanupRealTestChatRecords();
    setNotice(
      `安全清理完成：删除确认属于测试的聊天记录 ${res.deletedCount} 条，跳过非测试记录 ${res.skippedCount} 条${res.errors.length ? `，错误：${res.errors.join('；')}` : ''}`
    );
  };

  const handleClearHistory = () => {
    clearTestReports();
    setReports([]);
    setSelected(null);
    setNotice('已清空测试历史（未影响正式聊天记录或记忆）');
  };

  const cardCls = isDark
    ? 'bg-slate-800/90 border-slate-700 text-slate-100'
    : 'bg-white border-sky-100 text-slate-800';

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3 shadow-sm space-y-2 ${cardCls}`}>
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-bold">测试报告与历史记录</h2>
          <span className={isDark ? 'text-[11px] text-slate-300' : 'text-[11px] text-slate-600'}>
            共 {reports.length} 条
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            onClick={() =>
              void copyText('all', formatReportsBundleText(reports), '全部报告')
            }
            disabled={reports.length === 0}
            className="flex items-center justify-center gap-1.5 py-2 rounded-xl bg-sky-500 text-white text-xs font-semibold disabled:opacity-40"
          >
            {copiedKey === 'all' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            复制全部报告
          </button>
          <button
            onClick={() =>
              void copyText(
                'failed',
                formatReportsBundleText(failedReports, '小手机测试中心失败项目'),
                '失败项目'
              )
            }
            disabled={failedReports.length === 0}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold disabled:opacity-40 ${
              isDark
                ? 'bg-rose-900/50 border-rose-700 text-rose-100'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {copiedKey === 'failed' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            复制失败项目 ({failedReports.length})
          </button>
          <button
            onClick={handleExport}
            disabled={reports.length === 0}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold disabled:opacity-40 ${
              isDark ? 'bg-slate-700 border-slate-600 text-sky-100' : 'bg-sky-50 border-sky-200 text-sky-800'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            导出全部报告
          </button>
          <button
            onClick={handleClearHistory}
            disabled={reports.length === 0}
            className={`flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold disabled:opacity-40 ${
              isDark ? 'bg-slate-700 border-slate-600 text-slate-200' : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            <Trash2 className="w-3.5 h-3.5" />
            清空测试历史
          </button>
        </div>

        <button
          onClick={() => void handleCleanupChat()}
          className={`w-full flex items-center justify-center gap-1.5 py-2 rounded-xl border text-xs font-semibold ${
            isDark
              ? 'bg-amber-900/40 border-amber-700 text-amber-100'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          安全清理测试产生的聊天记录（仅限带 testId 标记）
        </button>

        {notice && (
          <div className={isDark ? 'text-[11px] text-sky-200' : 'text-[11px] text-sky-800'}>
            {notice}
          </div>
        )}
      </section>

      <div className="flex flex-wrap gap-1.5">
        {(['ALL', 'PASS', 'FAIL', 'BLOCKED', 'UNSUPPORTED'] as const).map((st) => (
          <button
            key={st}
            onClick={() => setStatusFilter(st)}
            className={`px-2.5 py-1 rounded-xl text-[11px] font-semibold border ${
              statusFilter === st
                ? 'bg-sky-500 text-white border-sky-500'
                : isDark
                ? 'bg-slate-800 border-slate-700 text-slate-200'
                : 'bg-white border-sky-100 text-slate-700'
            }`}
          >
            {st === 'ALL' ? '全部' : getTestStatusLabel(st)}
          </button>
        ))}
      </div>

      {selected && (
        <TestReportView
          report={selected}
          isDark={isDark}
          onRetry={onRetryModule ? () => onRetryModule(selected.moduleId) : undefined}
        />
      )}

      <section className="space-y-2">
        {filtered.length === 0 ? (
          <div className={`rounded-2xl border p-4 text-xs ${cardCls}`}>
            当前筛选条件下暂无测试记录。
          </div>
        ) : (
          filtered.map((r) => (
            <div
              key={r.testId}
              onClick={() => setSelected(r)}
              className={`rounded-2xl border p-3 shadow-sm cursor-pointer active:scale-[0.99] transition ${cardCls} ${
                selected?.testId === r.testId ? 'ring-2 ring-sky-400' : ''
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-bold truncate">{r.testName}</div>
                  <div className={isDark ? 'text-[11px] text-slate-300 mt-0.5' : 'text-[11px] text-slate-600 mt-0.5'}>
                    {r.characterName} · {r.testMode === 'real' ? '真实执行' : '模拟'} · {formatTestTimestamp(r.startedAt)} · {formatTestDuration(r.durationMs)}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <span
                    className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                      r.status === 'PASS'
                        ? isDark
                          ? 'bg-emerald-900/70 text-emerald-200'
                          : 'bg-emerald-50 text-emerald-800'
                        : r.status === 'FAIL'
                        ? isDark
                          ? 'bg-rose-900/70 text-rose-200'
                          : 'bg-rose-50 text-rose-800'
                        : isDark
                        ? 'bg-amber-900/70 text-amber-200'
                        : 'bg-amber-50 text-amber-900'
                    }`}
                  >
                    {getTestStatusLabel(r.status)}
                  </span>
                  {r.status === 'FAIL' && onRetryModule && (
                    <button
                      aria-label="重新执行"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRetryModule(r.moduleId);
                      }}
                      className="p-1 rounded-lg bg-sky-500 text-white"
                    >
                      <RotateCcw className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
};
