import React, { useState } from 'react';
import { TheaterConquestState, TheaterConquestStats } from '../../../types';
import {
  CONQUEST_STAT_FIELDS,
  ConquestStatKey,
  formatConquestLogSourceLabel,
} from '../../../lib/theater/theaterConquest';
import {
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Trash2,
  Sparkles,
  History,
  Minus,
  Plus,
  Compass,
  Trophy,
  X,
} from 'lucide-react';

interface TheaterConquestPanelProps {
  conquestState: TheaterConquestState;
  onManualChange: (patch: Partial<TheaterConquestStats>) => void;
  onRevertRound: () => void;
  onResetConquest: () => void;
}

export const TheaterConquestPanel: React.FC<TheaterConquestPanelProps> = ({
  conquestState,
  onManualChange,
  onRevertRound,
  onResetConquest,
}) => {
  // Default collapsed as required
  const [isExpanded, setIsExpanded] = useState<boolean>(false);
  const [showLogs, setShowLogs] = useState<boolean>(false);
  const [showResetConfirm, setShowResetConfirm] = useState<boolean>(false);

  const stats = conquestState.stats;
  const hasUncommittedManualEdits = Boolean(conquestState.preTurnStatsSnapshot);
  const logs = conquestState.logs || [];

  const handleNumberInputChange = (key: ConquestStatKey, raw: string) => {
    if (raw === '') {
      onManualChange({ [key]: 0 });
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    onManualChange({ [key]: Math.max(0, Math.min(100, Math.round(parsed))) });
  };

  const handleStep = (key: ConquestStatKey, delta: number) => {
    const next = Math.max(0, Math.min(100, (stats[key] ?? 0) + delta));
    onManualChange({ [key]: next });
  };

  const getBarColorClass = (key: ConquestStatKey) => {
    switch (key) {
      case 'strategyProgress':
        return 'bg-[#3182CE]';
      case 'favor':
        return 'bg-rose-500';
      case 'trust':
        return 'bg-emerald-500';
      case 'disgust':
        return 'bg-amber-600';
      case 'guard':
        return 'bg-slate-500';
      default:
        return 'bg-[#3182CE]';
    }
  };

  return (
    <div className="bg-white/95 dark:bg-zinc-900/95 border-b border-[#CFE8F7] dark:border-zinc-800 shrink-0 z-10">
      {/* Collapsed Summary Header */}
      <div className="px-3.5 sm:px-4 py-2 max-w-3xl mx-auto flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setIsExpanded((prev) => !prev)}
          className="flex-1 min-w-0 flex items-center gap-2 text-left group"
          aria-expanded={isExpanded}
        >
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#EAF6FF] dark:bg-sky-950/60 text-[#2B6CB0] dark:text-sky-300 text-[11px] font-bold shrink-0">
            <Sparkles className="w-3 h-3 text-[#3182CE]" />
            攻略
          </span>
          <span className="text-xs font-extrabold text-[#24445C] dark:text-zinc-100 shrink-0">
            攻略值 {stats.strategyProgress}/100
          </span>
          {conquestState.missionCompleted && (
            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold shrink-0">
              <Trophy className="w-2.5 h-2.5" /> 已达成
            </span>
          )}
          <span className="hidden sm:inline text-[11px] text-[#6F8798] dark:text-zinc-400 truncate">
            · 好感 {stats.favor} · 信任 {stats.trust} · 厌恶 {stats.disgust} · 戒备 {stats.guard}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setIsExpanded((prev) => !prev)}
          className="px-2.5 py-1 rounded-xl bg-[#EAF6FF] dark:bg-zinc-800 hover:bg-[#D9EDFC] text-[#2B6CB0] dark:text-sky-300 text-[11px] font-bold flex items-center gap-1 shrink-0 transition"
        >
          <span>{isExpanded ? '收起攻略' : '攻略面板'}</span>
          {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
        </button>
      </div>

      {/* Expanded Panel */}
      {isExpanded && (
        <div className="border-t border-[#EAF6FF] dark:border-zinc-800 px-3.5 sm:px-4 py-3 max-w-3xl mx-auto max-h-[52vh] overflow-y-auto space-y-3 bg-[#F6FBFF]/70 dark:bg-zinc-950/60">
          {/* 5 Stats Controls */}
          <div className="space-y-2.5">
            {CONQUEST_STAT_FIELDS.map((field) => {
              const val = stats[field.key] ?? 0;
              return (
                <div
                  key={field.key}
                  className="p-2.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#CFE8F7] dark:border-zinc-800 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-xs font-extrabold text-[#24445C] dark:text-zinc-100 shrink-0">
                        {field.label}
                      </span>
                      <span className="text-[10px] text-[#6F8798] dark:text-zinc-400 truncate">
                        {field.description}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => handleStep(field.key, -1)}
                        aria-label={`减少${field.label}`}
                        className="w-6 h-6 rounded-lg bg-[#EAF6FF] dark:bg-zinc-800 text-[#2B6CB0] dark:text-zinc-200 hover:bg-[#D9EDFC] flex items-center justify-center transition active:scale-95"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={val}
                        onChange={(e) => handleNumberInputChange(field.key, e.target.value)}
                        aria-label={`${field.label}数值`}
                        className="w-12 text-center py-0.5 rounded-lg border border-[#CFE8F7] dark:border-zinc-700 bg-[#F6FBFF] dark:bg-zinc-950 text-xs font-extrabold text-[#24445C] dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-sky-400/40"
                      />
                      <button
                        type="button"
                        onClick={() => handleStep(field.key, 1)}
                        aria-label={`增加${field.label}`}
                        className="w-6 h-6 rounded-lg bg-[#EAF6FF] dark:bg-zinc-800 text-[#2B6CB0] dark:text-zinc-200 hover:bg-[#D9EDFC] flex items-center justify-center transition active:scale-95"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  {/* Progress + Slider */}
                  <div className="flex items-center gap-2">
                    <div className="flex-1 relative flex items-center">
                      <div className="w-full h-1.5 rounded-full bg-[#EAF6FF] dark:bg-zinc-800 overflow-hidden pointer-events-none">
                        <div
                          className={`h-full transition-all duration-150 ${getBarColorClass(field.key)}`}
                          style={{ width: `${val}%` }}
                        />
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        value={val}
                        onChange={(e) => handleNumberInputChange(field.key, e.target.value)}
                        aria-label={`${field.label}滑块`}
                        className="absolute inset-0 w-full opacity-0 cursor-pointer"
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Current AI Strategy (Internal reference, never mixed into chat bubbles) */}
          <div className="p-2.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#CFE8F7] dark:border-zinc-800 space-y-1">
            <div className="text-[11px] font-bold text-[#2B6CB0] dark:text-sky-400 flex items-center gap-1">
              <Compass className="w-3.5 h-3.5" /> 当前策略
            </div>
            <p className="text-xs text-[#4A6478] dark:text-zinc-300 leading-relaxed whitespace-pre-wrap break-words">
              {conquestState.currentStrategy?.trim()
                ? conquestState.currentStrategy
                : '尚未触发互动，AI 将依据当前实时攻略数值与人设自动调整本轮策略。'}
            </p>
          </div>

          {/* Manual Action Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onRevertRound}
                disabled={!hasUncommittedManualEdits}
                className="px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-[#CFE8F7] dark:border-zinc-700 text-[11px] font-bold text-[#2B6CB0] dark:text-sky-300 disabled:opacity-40 hover:bg-[#EAF6FF] transition flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" /> 恢复本轮修改
              </button>

              <button
                type="button"
                onClick={() => setShowResetConfirm(true)}
                className="px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-rose-200 dark:border-rose-900/60 text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 transition flex items-center gap-1"
              >
                <Trash2 className="w-3 h-3" /> 重置攻略数据
              </button>
            </div>

            <button
              type="button"
              onClick={() => setShowLogs((prev) => !prev)}
              className="px-3 py-1.5 rounded-xl bg-[#EAF6FF] dark:bg-zinc-800 text-[11px] font-bold text-[#2B6CB0] dark:text-sky-300 hover:bg-[#D9EDFC] transition flex items-center gap-1"
            >
              <History className="w-3 h-3" /> 数值变化记录 ({logs.length})
            </button>
          </div>

          <p className="text-[10px] text-[#6F8798] dark:text-zinc-400 leading-relaxed">
            手动调整数值后立即保存为本局权威数值，不会立即触发 AI 回复；下一次发送消息时将按最新数值生效。
          </p>

          {/* Stat Change Logs */}
          {showLogs && (
            <div className="p-2.5 rounded-2xl bg-white dark:bg-zinc-900 border border-[#CFE8F7] dark:border-zinc-800 space-y-2 max-h-44 overflow-y-auto">
              <div className="text-[11px] font-bold text-[#24445C] dark:text-zinc-200">数值变化记录</div>
              {logs.length === 0 ? (
                <div className="text-[11px] text-[#6F8798] dark:text-zinc-500">暂无数值变化记录</div>
              ) : (
                <div className="space-y-1.5">
                  {logs.map((entry) => {
                    const sourceBadgeClass =
                      entry.source === 'user_manual'
                        ? 'bg-sky-50 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300'
                        : entry.source === 'plot_change'
                        ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                        : entry.source === 'mission_completed'
                        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                        : 'bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300';

                    return (
                      <div
                        key={entry.id}
                        className="p-2 rounded-xl bg-[#F6FBFF] dark:bg-zinc-950 border border-[#EAF6FF] dark:border-zinc-800 space-y-0.5 text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${sourceBadgeClass}`}>
                            {formatConquestLogSourceLabel(entry.source)}
                          </span>
                          <span className="text-[10px] text-[#6F8798] dark:text-zinc-500 font-mono">
                            {new Date(entry.timestamp).toLocaleTimeString([], {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                        <div className="text-[#24445C] dark:text-zinc-200 font-medium break-words">
                          {entry.summary}
                        </div>
                        {entry.reason && (
                          <div className="text-[10px] text-[#6F8798] dark:text-zinc-400 break-words">
                            原因：{entry.reason}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Reset Confirmation Modal */}
      {showResetConfirm && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-5 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-[#24445C] dark:text-zinc-100">确认重置攻略数据</h3>
              <button
                type="button"
                onClick={() => setShowResetConfirm(false)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#4A6478] dark:text-zinc-300 leading-relaxed">
              重置后，攻略值、好感、信任、厌恶、戒备和当前策略将恢复到本局初始状态，是否继续？
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowResetConfirm(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 text-xs font-bold text-[#6F8798] dark:text-zinc-300"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  onResetConquest();
                  setShowResetConfirm(false);
                }}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition"
              >
                确认重置
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
