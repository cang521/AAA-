import React from 'react';
import {
  Activity,
  Bell,
  Clock,
  Cpu,
  Database,
  FileBarChart2,
  GitBranch,
  HeartPulse,
  MessageSquareText,
  MoonStar,
  Play,
  Pause,
  Square,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  UserCircle2,
  ChevronRight,
} from 'lucide-react';
import type { AiCharacter } from '../../../types';
import { TEST_MODULES } from '../../../lib/testing/testRegistry';
import type { SelfCheckProgress } from '../../../lib/testing/testTypes';
import { formatTestDuration } from '../../../lib/testing/testClock';
import { TestCharacterSelector } from './TestCharacterSelector';

interface TestHomeProps {
  characters: AiCharacter[];
  selectedCharId: string;
  onSelectChar: (id: string) => void;
  onOpenSection: (sectionId: string) => void;
  selfCheck: SelfCheckProgress | null;
  onStartSelfCheck: () => void;
  onPauseSelfCheck: () => void;
  onResumeSelfCheck: () => void;
  onCancelSelfCheck: () => void;
  reportCount: number;
  basicSummary: string;
  isDark: boolean;
}

const MODULE_ICONS: Record<string, React.ReactNode> = {
  proactive: <Bell className="w-4 h-4" />,
  life_state: <HeartPulse className="w-4 h-4" />,
  dnd: <ShieldCheck className="w-4 h-4" />,
  followup: <GitBranch className="w-4 h-4" />,
  dormancy: <MoonStar className="w-4 h-4" />,
  memory: <Database className="w-4 h-4" />,
  time: <Clock className="w-4 h-4" />,
  identity: <UserCircle2 className="w-4 h-4" />,
  message_mode: <MessageSquareText className="w-4 h-4" />,
  proactive_overhaul: <Sparkles className="w-4 h-4" />,
};

export const TestHome: React.FC<TestHomeProps> = ({
  characters,
  selectedCharId,
  onSelectChar,
  onOpenSection,
  selfCheck,
  onStartSelfCheck,
  onPauseSelfCheck,
  onResumeSelfCheck,
  onCancelSelfCheck,
  reportCount,
  basicSummary,
  isDark,
}) => {
  const cardCls = isDark
    ? 'bg-slate-800/90 border-slate-700 text-slate-100'
    : 'bg-white border-sky-100 text-slate-800';
  const subCls = isDark ? 'text-slate-300' : 'text-slate-600';

  return (
    <div className="space-y-3">
      <TestCharacterSelector
        characters={characters}
        selectedId={selectedCharId}
        onSelect={onSelectChar}
        isDark={isDark}
      />

      {/* 11. One-click comprehensive zero-cost self-check */}
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-sky-500" />
              一键全面自检
            </h2>
            <p className={`text-[11px] mt-0.5 ${subCls}`}>
              默认仅执行零成本模拟诊断，不调用付费 API、不修改正式数据。
            </p>
          </div>
          {!selfCheck?.running ? (
            <button
              onClick={onStartSelfCheck}
              disabled={characters.length === 0}
              className="shrink-0 flex items-center gap-1 px-3 py-2 rounded-xl bg-sky-500 text-white text-xs font-bold disabled:opacity-40"
            >
              {selfCheck ? <RotateCcw className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              {selfCheck ? '重新自检' : '开始自检'}
            </button>
          ) : (
            <div className="flex items-center gap-1.5 shrink-0">
              {selfCheck.paused ? (
                <button
                  onClick={onResumeSelfCheck}
                  className="p-2 rounded-xl bg-sky-500 text-white"
                  aria-label="继续"
                >
                  <Play className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  onClick={onPauseSelfCheck}
                  className="p-2 rounded-xl bg-amber-500 text-white"
                  aria-label="暂停"
                >
                  <Pause className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                onClick={onCancelSelfCheck}
                className="p-2 rounded-xl bg-rose-500 text-white"
                aria-label="取消"
              >
                <Square className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>

        {selfCheck && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] font-semibold">
              <span className="truncate">{selfCheck.currentModuleTitle} · {selfCheck.currentTestName}</span>
              <span className="shrink-0 ml-2">{selfCheck.percent}%</span>
            </div>
            <div className={`w-full h-2 rounded-full overflow-hidden ${isDark ? 'bg-slate-700' : 'bg-sky-100'}`}>
              <div
                className="h-full bg-sky-500 transition-all duration-200"
                style={{ width: `${selfCheck.percent}%` }}
              />
            </div>
            <div className={`grid grid-cols-3 gap-1.5 text-[11px] ${subCls}`}>
              <span>总计：{selfCheck.completedCount}/{selfCheck.totalCount}</span>
              <span className={isDark ? 'text-emerald-300 font-semibold' : 'text-emerald-700 font-semibold'}>
                通过：{selfCheck.passCount}
              </span>
              <span className={isDark ? 'text-rose-300 font-semibold' : 'text-rose-700 font-semibold'}>
                失败：{selfCheck.failCount}
              </span>
              <span className={isDark ? 'text-amber-300' : 'text-amber-800'}>
                被拦截：{selfCheck.blockedCount}
              </span>
              <span>未验证：{selfCheck.unverifiedCount}</span>
              <span>耗时：{formatTestDuration(selfCheck.elapsedMs)}</span>
            </div>
          </div>
        )}
      </section>

      {/* 1. Legacy basic runtime diagnostics */}
      <button
        onClick={() => onOpenSection('basic')}
        className={`w-full text-left rounded-2xl border p-3.5 shadow-sm flex items-center justify-between gap-2 active:scale-[0.99] transition ${cardCls}`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${isDark ? 'bg-sky-900/60 text-sky-300' : 'bg-sky-50 text-sky-700'}`}>
            <Cpu className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold">1. 基础运行诊断（原有功能）</div>
            <div className={`text-[11px] truncate ${subCls}`}>{basicSummary}</div>
          </div>
        </div>
        <ChevronRight className="w-4 h-4 shrink-0 opacity-60" />
      </button>

      {/* 2..10 Registered centralized test modules */}
      <div className="grid grid-cols-2 gap-2.5">
        {TEST_MODULES.map((mod) => (
          <button
            key={mod.id}
            onClick={() => onOpenSection(mod.id)}
            className={`text-left rounded-2xl border p-3 shadow-sm flex flex-col justify-between gap-2 active:scale-[0.99] transition ${cardCls}`}
          >
            <div className="flex items-center justify-between gap-1">
              <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${isDark ? 'bg-sky-900/60 text-sky-300' : 'bg-sky-50 text-sky-700'}`}>
                {MODULE_ICONS[mod.id] || <Activity className="w-4 h-4" />}
              </div>
              <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded-md ${isDark ? 'bg-slate-700 text-slate-200' : 'bg-sky-50 text-sky-800'}`}>
                {mod.supportsRealMode ? '模拟/真实' : '模拟诊断'}
              </span>
            </div>
            <div>
              <div className="text-xs font-bold leading-snug">
                {mod.order}. {mod.shortTitle}
              </div>
              <p className={`text-[10px] mt-0.5 line-clamp-2 ${subCls}`}>
                {mod.description}
              </p>
            </div>
          </button>
        ))}
      </div>

      {/* 12. Reports & History */}
      <button
        onClick={() => onOpenSection('history')}
        className={`w-full text-left rounded-2xl border p-3.5 shadow-sm flex items-center justify-between gap-2 active:scale-[0.99] transition ${cardCls}`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${isDark ? 'bg-slate-700 text-sky-300' : 'bg-sky-50 text-sky-700'}`}>
            <FileBarChart2 className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold">12. 测试报告与历史记录</div>
            <div className={`text-[11px] truncate ${subCls}`}>
              已保存 {reportCount} 条报告 · 支持复制、导出及安全清理
            </div>
          </div>
        </div>
        <ChevronRight className="w-4 h-4 shrink-0 opacity-60" />
      </button>
    </div>
  );
};
