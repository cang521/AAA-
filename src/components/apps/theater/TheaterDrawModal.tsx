import React, { useState } from 'react';
import { AiCharacter, TheaterDrawResult, TheaterPreset } from '../../../types';
import { drawRandomTheaterResult } from '../../../lib/theater/theaterEngine';
import { selectDrawUserRole } from '../../../lib/theater/theaterDrawHelpers';
import { Sparkles, Shuffle, RefreshCw, X, ArrowRight, Compass, Check } from 'lucide-react';

interface TheaterDrawModalProps {
  characters: AiCharacter[];
  userNickname: string;
  onClose: () => void;
  onStartSession: (
    character: AiCharacter,
    preset: TheaterPreset,
    drawResult?: TheaterDrawResult,
    conquestEnabled?: boolean
  ) => void;
}

export const TheaterDrawModal: React.FC<TheaterDrawModalProps> = ({
  characters,
  onClose,
  onStartSession,
}) => {
  const [selectedCharId, setSelectedCharId] = useState<string>(characters[0]?.id || '');
  const [drawnState, setDrawnState] = useState<{
    preset: TheaterPreset;
    drawResult: TheaterDrawResult;
  } | null>(null);
  const [isDrawing, setIsDrawing] = useState<boolean>(false);
  const [hasRedrawn, setHasRedrawn] = useState<boolean>(false);
  const [conquestEnabled, setConquestEnabled] = useState<boolean>(false);

  const activeCharacter = characters.find((c) => c.id === selectedCharId) || characters[0];

  const handleDraw = async () => {
    if (!activeCharacter || isDrawing) return;
    setIsDrawing(true);
    try {
      await new Promise((r) => setTimeout(r, 450));
      const { preset, drawResult } = await drawRandomTheaterResult();
      // 新抽结果默认不分配用户/AI角色，必须由用户主动选择角色A或角色B
      setDrawnState({
        preset,
        drawResult: { ...drawResult, userRoleKey: undefined },
      });
    } catch (e) {
      console.error(e);
    } finally {
      setIsDrawing(false);
    }
  };

  const handleRedraw = async () => {
    if (hasRedrawn || isDrawing) return;
    setHasRedrawn(true);
    // 重抽前清除上一轮选择
    setDrawnState((prev) =>
      prev ? { ...prev, drawResult: { ...prev.drawResult, userRoleKey: undefined } } : null
    );
    await handleDraw();
  };

  const handleSelectRole = (key: 'A' | 'B') => {
    setDrawnState((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        drawResult: selectDrawUserRole(prev.drawResult, key),
      };
    });
  };

  const handleConfirmStart = () => {
    if (!drawnState || !activeCharacter) return;
    const { preset, drawResult } = drawnState;
    if (drawResult.userRoleKey !== 'A' && drawResult.userRoleKey !== 'B') {
      return;
    }
    onStartSession(activeCharacter, preset, drawResult, conquestEnabled);
  };

  const drawResult = drawnState?.drawResult || null;
  const userRoleKey = drawResult?.userRoleKey;
  const canConfirm = Boolean(activeCharacter && drawResult && (userRoleKey === 'A' || userRoleKey === 'B'));

  return (
    <div className="theater-app fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-3 sm:p-4 animate-fadeIn">
      <div className="w-full max-w-xl bg-white dark:bg-zinc-950 rounded-3xl shadow-2xl border border-sky-100 dark:border-zinc-800 overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-sky-100 dark:border-zinc-800 flex items-center justify-between shrink-0 bg-sky-50/40 dark:bg-zinc-900/40">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-sky-500/10 dark:bg-sky-400/10 flex items-center justify-center text-sky-600 dark:text-sky-400">
              <Shuffle className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-bold text-slate-800 dark:text-zinc-100">
                🎴 随机抽签剧场
              </h2>
              <p className="text-xs text-slate-500 dark:text-zinc-400">
                从现有70条剧场预设中随机抽取主题与双人角色，由你自由选择扮演
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-600 dark:text-zinc-400 hover:bg-slate-200 transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 sm:p-6 overflow-y-auto space-y-5 flex-1">
          {/* Step 1: Select AI Partner (no gender tags, switching keeps current draw & role choice) */}
          <div>
            <label className="block text-xs font-bold text-slate-700 dark:text-zinc-300 mb-2 uppercase tracking-wider">
              1. 选择同游 AI 伙伴
            </label>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-2.5">
              {characters.map((c) => {
                const isSelected = c.id === activeCharacter?.id;
                return (
                  <button
                    type="button"
                    key={c.id}
                    onClick={() => setSelectedCharId(c.id)}
                    className={`flex flex-col items-center p-3 rounded-2xl border transition text-center ${
                      isSelected
                        ? 'border-sky-500 bg-sky-50 dark:bg-sky-950/40 text-sky-800 dark:text-sky-300 shadow-sm font-bold'
                        : 'border-slate-200 dark:border-zinc-800 hover:border-sky-200 bg-white dark:bg-zinc-900 text-slate-700 dark:text-zinc-300'
                    }`}
                  >
                    <img
                      src={c.avatar}
                      alt={c.name}
                      className="w-12 h-12 rounded-full object-cover mb-1.5 shadow-sm"
                    />
                    <span className="text-xs truncate w-full">{c.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Draw Trigger or Result */}
          {!drawResult ? (
            <div className="text-center py-8 space-y-4">
              <div className="w-20 h-20 mx-auto rounded-3xl bg-sky-50 dark:bg-zinc-900 border border-sky-100 dark:border-zinc-800 flex items-center justify-center text-sky-500 shadow-inner">
                <Shuffle className={`w-10 h-10 ${isDrawing ? 'animate-spin' : ''}`} />
              </div>
              <p className="text-xs text-slate-500 dark:text-zinc-400 max-w-sm mx-auto leading-relaxed">
                点击摇签，随机抽取剧场主题、背景与角色A、角色B；抽签后由你亲自选择扮演哪一个角色。
              </p>
              <button
                type="button"
                onClick={handleDraw}
                disabled={isDrawing || !activeCharacter}
                className="px-8 py-3.5 rounded-2xl bg-sky-500 hover:bg-sky-600 disabled:opacity-50 text-white font-bold text-sm shadow-lg shadow-sky-500/25 transition flex items-center gap-2 mx-auto"
              >
                {isDrawing ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Sparkles className="w-4 h-4" />
                )}
                {isDrawing ? '正在抽取宿命之签...' : '开始抽取签池'}
              </button>
            </div>
          ) : (
            <div className="space-y-4 animate-fadeIn">
              <div className="p-4 sm:p-5 rounded-3xl bg-sky-50/50 dark:bg-zinc-900 border border-sky-200 dark:border-zinc-800 space-y-3.5 relative overflow-hidden">
                <div className="flex items-center justify-between gap-2">
                  <span className="px-2.5 py-1 rounded-full bg-sky-500 text-white text-[10px] font-extrabold tracking-wider font-mono">
                    #{drawResult.index || '01'} 命运之签
                  </span>
                  <span className="text-xs text-slate-400 truncate">
                    {drawResult.tags?.join(' · ')}
                  </span>
                </div>

                <h3 className="text-base sm:text-lg font-extrabold text-slate-800 dark:text-zinc-100">
                  {drawResult.title}
                </h3>

                {drawResult.summary && (
                  <p className="text-xs text-slate-600 dark:text-zinc-300 leading-relaxed">
                    {drawResult.summary}
                  </p>
                )}

                <div className="p-3 rounded-2xl bg-white dark:bg-zinc-950 border border-sky-100 dark:border-zinc-800 space-y-1.5 text-xs">
                  <div className="text-slate-500 dark:text-zinc-400 flex items-center gap-1 text-[11px] font-semibold">
                    <Compass className="w-3.5 h-3.5 text-sky-500" /> 世界设定与场景
                  </div>
                  <p className="text-slate-600 dark:text-zinc-300 text-[11px] leading-relaxed whitespace-pre-wrap break-words">
                    {drawResult.background}
                  </p>
                  <div className="text-[11px] text-slate-400 pt-1 border-t border-slate-100 dark:border-zinc-900">
                    初始地点：{drawResult.initialLocation || '未知'} · {drawResult.initialTime || '未知'}
                  </div>
                </div>

                {/* Role Selection Section */}
                <div className="space-y-2 pt-0.5">
                  <div className="flex items-center justify-between text-[11px] px-0.5">
                    <span className="font-bold text-slate-700 dark:text-zinc-200">
                      {userRoleKey
                        ? `已选择你的角色（另一个角色已分配给 ${activeCharacter?.name || 'AI'}）`
                        : `点击下方卡片或“我来扮演”，选择你想演的角色`}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-stretch">
                    {(
                      [
                        { key: 'A' as const, defaultLabel: '角色A', role: drawResult.roleA },
                        { key: 'B' as const, defaultLabel: '角色B', role: drawResult.roleB },
                      ]
                    ).map((item) => {
                      const isUserSelected = userRoleKey === item.key;
                      const isAiAssigned = Boolean(userRoleKey) && userRoleKey !== item.key;

                      const headerTitle = isUserSelected
                        ? '你的角色'
                        : isAiAssigned
                        ? `${activeCharacter?.name || 'AI'}的角色`
                        : item.defaultLabel;

                      const showRoleName =
                        Boolean(item.role.name) &&
                        item.role.name !== item.defaultLabel &&
                        !item.role.description.startsWith(item.role.name);

                      return (
                        <div
                          key={item.key}
                          role="button"
                          tabIndex={0}
                          aria-pressed={isUserSelected}
                          onClick={() => handleSelectRole(item.key)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleSelectRole(item.key);
                            }
                          }}
                          className={`h-full p-3.5 rounded-2xl border transition cursor-pointer flex flex-col justify-between gap-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                            isUserSelected
                              ? 'border-sky-500 ring-2 ring-sky-400/25 bg-sky-50/80 dark:bg-sky-950/35 shadow-sm'
                              : isAiAssigned
                              ? 'border-slate-200 dark:border-zinc-700 bg-slate-50/75 dark:bg-zinc-900/80 hover:border-sky-300'
                              : 'border-sky-100 dark:border-zinc-800 bg-white dark:bg-zinc-950 hover:border-sky-300'
                          }`}
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-1.5">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`text-[11px] font-extrabold truncate ${
                                    isUserSelected
                                      ? 'text-sky-700 dark:text-sky-300'
                                      : isAiAssigned
                                      ? 'text-slate-600 dark:text-zinc-300'
                                      : 'text-sky-600 dark:text-sky-400'
                                  }`}
                                >
                                  {headerTitle}
                                </span>
                                {userRoleKey && (
                                  <span className="text-[10px] text-slate-400 dark:text-zinc-500 shrink-0">
                                    ({item.defaultLabel})
                                  </span>
                                )}
                              </div>

                              {isUserSelected && (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-sky-500 text-white text-[10px] font-bold shrink-0">
                                  <Check className="w-2.5 h-2.5" /> 已选
                                </span>
                              )}
                            </div>

                            {showRoleName && (
                              <div className="text-xs font-bold text-slate-800 dark:text-zinc-100 break-words">
                                {item.role.name}
                              </div>
                            )}

                            <p className="text-xs text-slate-700 dark:text-zinc-200 font-medium leading-relaxed whitespace-pre-wrap break-words">
                              {item.role.description}
                            </p>
                          </div>

                          <div className="pt-1">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleSelectRole(item.key);
                              }}
                              className={`w-full py-1.5 px-3 rounded-xl text-[11px] font-bold transition flex items-center justify-center gap-1 cursor-pointer ${
                                isUserSelected
                                  ? 'bg-sky-500 text-white shadow-xs'
                                  : 'bg-sky-50 hover:bg-sky-100 text-sky-700 border border-sky-200/80 dark:bg-zinc-900 dark:hover:bg-zinc-800 dark:text-sky-300 dark:border-zinc-700'
                              }`}
                            >
                              {isUserSelected ? (
                                <>
                                  <Check className="w-3 h-3" />
                                  <span>已选 · 我来扮演</span>
                                </>
                              ) : (
                                <span>我来扮演</span>
                              )}
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Conquest Mode Toggle (Default OFF) */}
              <div className="p-3.5 rounded-2xl bg-white dark:bg-zinc-900 border border-sky-100 dark:border-zinc-800 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-800 dark:text-zinc-100 flex items-center gap-1.5">
                    <span>攻略模式：{conquestEnabled ? '开启' : '关闭'}</span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-zinc-400 mt-0.5">
                    开启后将启用独立攻略数值、策略推进与攻略完成弹窗（默认关闭）
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={conquestEnabled}
                  onClick={() => setConquestEnabled((prev) => !prev)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold shrink-0 transition border ${
                    conquestEnabled
                      ? 'bg-sky-500 text-white border-sky-500 shadow-sm'
                      : 'bg-slate-100 dark:bg-zinc-800 text-slate-600 dark:text-zinc-300 border-slate-200 dark:border-zinc-700'
                  }`}
                >
                  {conquestEnabled ? '已开启' : '关闭'}
                </button>
              </div>

              {/* Action Buttons */}
              <div className="flex items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={handleRedraw}
                  disabled={hasRedrawn || isDrawing}
                  className="flex-1 py-3 rounded-2xl border border-slate-200 dark:border-zinc-800 hover:border-sky-300 text-xs font-bold text-slate-600 dark:text-zinc-300 disabled:opacity-40 transition flex items-center justify-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isDrawing ? 'animate-spin' : ''}`} />
                  {hasRedrawn ? '仅限重抽一次' : '不满意，重抽一次'}
                </button>
                <button
                  type="button"
                  onClick={handleConfirmStart}
                  disabled={!canConfirm}
                  className="flex-1 py-3 rounded-2xl bg-sky-500 hover:bg-sky-600 disabled:bg-slate-200 disabled:text-slate-400 dark:disabled:bg-zinc-800 dark:disabled:text-zinc-500 disabled:shadow-none disabled:cursor-not-allowed text-white text-xs font-bold shadow-md shadow-sky-500/20 transition flex items-center justify-center gap-1.5"
                >
                  {canConfirm ? (
                    <>
                      <span>确认以此开局</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </>
                  ) : (
                    <span>请先选择你的角色</span>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
