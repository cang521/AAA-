import React, { useState, useEffect, useRef } from 'react';
import {
  TheaterSession,
  TheaterMessage,
  AiCharacter,
  TheaterConquestStats,
} from '../../../types';
import {
  sendTheaterChatMessage,
  generateTheaterMemoirSummary,
} from '../../../lib/theater/theaterEngine';
import {
  saveTheaterSessionToDb,
  deleteTheaterSessionFromDb,
} from '../../../lib/theater/theaterDb';
import { getResolvedSessionRoles } from '../../../lib/theater/theaterDrawHelpers';
import {
  createInitialConquestState,
  applyManualStatAdjustments,
  revertCurrentTurnManualEdits,
  resetConquestState,
} from '../../../lib/theater/theaterConquest';
import { useStableTextEditing } from '../../../hooks/useStableTextEditing';
import { TheaterFormattedText } from './TheaterFormattedText';
import { TheaterConquestPanel } from './TheaterConquestPanel';
import {
  ArrowLeft,
  Send,
  Shield,
  Sparkles,
  MapPin,
  Clock,
  Heart,
  Dice5,
  AlertCircle,
  RefreshCw,
  LogOut,
  X,
  MoreVertical,
  Trash2,
  Trophy,
} from 'lucide-react';

interface TheaterGamePlayViewProps {
  session: TheaterSession;
  characters: AiCharacter[];
  onBack: () => void;
  onUpdateSession: (updated: TheaterSession) => void;
  onDeletedSession?: (sessionId: string) => void;
}

export const TheaterGamePlayView: React.FC<TheaterGamePlayViewProps> = ({
  session,
  characters,
  onBack,
  onUpdateSession,
  onDeletedSession,
}) => {
  const [messages, setMessages] = useState<TheaterMessage[]>(session.messages || []);
  const [hasDraftText, setHasDraftText] = useState<boolean>(false);
  const [draftPreviewText, setDraftPreviewText] = useState<string>('');
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [lastError, setLastError] = useState<{ message: string; userMessageId?: string } | null>(
    session.lastError || null
  );

  const [showRoleCard, setShowRoleCard] = useState<boolean>(false);
  const [showDestinyModal, setShowDestinyModal] = useState<boolean>(false);
  const [destinyResult, setDestinyResult] = useState<string | null>(null);
  const [showEndModal, setShowEndModal] = useState<boolean>(false);
  const [memoirSummary, setMemoirSummary] = useState<string>(session.memoirSummary || '');
  const [saveToMemory, setSaveToMemory] = useState<boolean>(true);
  const [showMoreMenu, setShowMoreMenu] = useState<boolean>(false);
  const [showDeleteConfirmModal, setShowDeleteConfirmModal] = useState<boolean>(false);
  const [showMissionCompleteModal, setShowMissionCompleteModal] = useState<boolean>(false);

  const latestSessionRef = useRef<TheaterSession>(session);
  useEffect(() => {
    latestSessionRef.current = session;
    setMessages(session.messages || []);
    setLastError(session.lastError || null);
  }, [session]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const { userRole: resolvedUserRole, aiRole: resolvedAiRole } = getResolvedSessionRoles(session);
  const targetAiId = session.selectedAiId || session.characterId;
  const aiChar = characters.find((c) => c.id === targetAiId) || characters[0];

  const composerEditor = useStableTextEditing<HTMLTextAreaElement>({
    defaultValue: '',
    autoResize: true,
    minHeightPx: 40,
    maxHeightPx: 128,
    onHasTextChange: setHasDraftText,
    onValueChange: setDraftPreviewText,
  });

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isGenerating, lastError]);

  const commitSessionUpdate = async (nextSession: TheaterSession) => {
    latestSessionRef.current = nextSession;
    onUpdateSession(nextSession);
    await saveTheaterSessionToDb(nextSession);
  };

  // Manual conquest stat adjustments: authoritative, saved immediately, 0 API calls
  const handleManualConquestChange = async (patch: Partial<TheaterConquestStats>) => {
    const curr = latestSessionRef.current;
    if (!curr.conquestState?.enabled) return;
    const { nextState, newlyCompletedMission } = applyManualStatAdjustments(
      curr.conquestState,
      patch
    );
    const updatedSession: TheaterSession = {
      ...curr,
      conquestState: nextState,
      updatedAt: Date.now(),
    };
    await commitSessionUpdate(updatedSession);
    if (newlyCompletedMission) {
      setShowMissionCompleteModal(true);
    }
  };

  const handleRevertRoundConquest = async () => {
    const curr = latestSessionRef.current;
    if (!curr.conquestState?.enabled) return;
    const nextState = revertCurrentTurnManualEdits(curr.conquestState);
    const updatedSession: TheaterSession = {
      ...curr,
      conquestState: nextState,
      updatedAt: Date.now(),
    };
    await commitSessionUpdate(updatedSession);
  };

  const handleResetConquest = async () => {
    const curr = latestSessionRef.current;
    if (!curr.conquestState?.enabled) return;
    const nextState = resetConquestState(curr.conquestState);
    const updatedSession: TheaterSession = {
      ...curr,
      conquestState: nextState,
      updatedAt: Date.now(),
    };
    await commitSessionUpdate(updatedSession);
  };

  const handleEnableConquestFromMenu = async () => {
    setShowMoreMenu(false);
    const curr = latestSessionRef.current;
    if (curr.conquestState?.enabled) return;
    const nextState = createInitialConquestState(true);
    const updatedSession: TheaterSession = {
      ...curr,
      conquestState: nextState,
      updatedAt: Date.now(),
    };
    await commitSessionUpdate(updatedSession);
  };

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const curr = latestSessionRef.current;
    const cleanText = composerEditor.getValue().trim();
    if (!cleanText || isGenerating || curr.status === 'ended') return;

    const userMsg: TheaterMessage = {
      id: 'msg_' + Date.now(),
      sender: 'user',
      text: cleanText,
      timestamp: Date.now(),
    };

    const updatedMsgs = [...(curr.messages || messages), userMsg];
    setMessages(updatedMsgs);
    composerEditor.clear();
    setDraftPreviewText('');
    setHasDraftText(false);
    setIsGenerating(true);
    setLastError(null);

    const tempSession: TheaterSession = {
      ...curr,
      messages: updatedMsgs,
      lastError: undefined,
    };
    latestSessionRef.current = tempSession;

    try {
      const res = await sendTheaterChatMessage(tempSession, userMsg.text, undefined, aiChar);
      const newAiMsg = res.replyMessage;
      const finalMsgs = [...updatedMsgs, newAiMsg];

      const newIntimacy = Math.max(0, Math.min(100, tempSession.intimacy + (res.intimacyDelta || 0)));
      const updatedSession: TheaterSession = {
        ...tempSession,
        messages: finalMsgs,
        currentLocation: res.updatedLocation || tempSession.currentLocation,
        currentTime: res.updatedTime || tempSession.currentTime,
        chapter: res.updatedChapter || tempSession.chapter,
        intimacy: newIntimacy,
        conquestState: res.updatedConquestState ?? tempSession.conquestState,
        lastError: undefined,
        updatedAt: Date.now(),
      };

      setMessages(finalMsgs);
      setLastError(null);
      await commitSessionUpdate(updatedSession);

      if (res.newlyCompletedMission) {
        setShowMissionCompleteModal(true);
      }
    } catch (err: any) {
      console.error('Theater chat error:', err);
      const errInfo = {
        message: err?.message || '生成对话失败，请检查网络或API设置',
        userMessageId: userMsg.id,
      };
      setLastError(errInfo);

      const errSession: TheaterSession = {
        ...tempSession,
        lastError: errInfo,
        updatedAt: Date.now(),
      };
      await commitSessionUpdate(errSession);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleRetryLastMessage = async () => {
    const curr = latestSessionRef.current;
    const currentMsgs = curr.messages || messages;
    if (isGenerating || currentMsgs.length === 0) return;

    let targetUserMsg = currentMsgs[currentMsgs.length - 1];
    if (lastError?.userMessageId) {
      const found = currentMsgs.find((m) => m.id === lastError.userMessageId);
      if (found) targetUserMsg = found;
    }
    if (!targetUserMsg || targetUserMsg.sender !== 'user') return;

    setIsGenerating(true);
    setLastError(null);

    const tempSession: TheaterSession = {
      ...curr,
      messages: currentMsgs,
      lastError: undefined,
    };
    latestSessionRef.current = tempSession;

    try {
      const res = await sendTheaterChatMessage(
        tempSession,
        targetUserMsg.text,
        targetUserMsg.action,
        aiChar
      );
      const newAiMsg = res.replyMessage;
      const finalMsgs = [...currentMsgs, newAiMsg];

      const newIntimacy = Math.max(0, Math.min(100, tempSession.intimacy + (res.intimacyDelta || 0)));
      const updatedSession: TheaterSession = {
        ...tempSession,
        messages: finalMsgs,
        currentLocation: res.updatedLocation || tempSession.currentLocation,
        currentTime: res.updatedTime || tempSession.currentTime,
        chapter: res.updatedChapter || tempSession.chapter,
        intimacy: newIntimacy,
        conquestState: res.updatedConquestState ?? tempSession.conquestState,
        lastError: undefined,
        updatedAt: Date.now(),
      };

      setMessages(finalMsgs);
      setLastError(null);
      await commitSessionUpdate(updatedSession);

      if (res.newlyCompletedMission) {
        setShowMissionCompleteModal(true);
      }
    } catch (err: any) {
      console.error('Retry error:', err);
      const errInfo = {
        message: err?.message || '重试依然失败，请检查网络或API密钥配置',
        userMessageId: targetUserMsg.id,
      };
      setLastError(errInfo);
    } finally {
      setIsGenerating(false);
    }
  };

  const handleComposerKeyDown: React.KeyboardEventHandler<HTMLTextAreaElement> = (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !composerEditor.isCompositionActive(e.nativeEvent)) {
      e.preventDefault();
      void handleSendMessage();
    }
  };

  const handleTriggerDestinyCheck = async () => {
    const curr = latestSessionRef.current;
    const roll = Math.floor(Math.random() * 100) + 1;
    let outcome = '';
    if (roll >= 90) {
      outcome = `【大成功 (🎲 ${roll}/100)】命运之神眷顾！化解了危机，并洞悉了对方隐秘的动机。`;
    } else if (roll >= 50) {
      outcome = `【成功 (🎲 ${roll}/100)】进展顺利，通过了考验，局势渐入佳境。`;
    } else if (roll >= 20) {
      outcome = `【艰难通过 (🎲 ${roll}/100)】勉强过关，但引起了对方的警惕与审视。`;
    } else {
      outcome = `【大失败 (🎲 ${roll}/100)】意外横生！情况急转直下，陷入两难境地。`;
    }
    setDestinyResult(outcome);
    setShowDestinyModal(true);

    const systemMsg: TheaterMessage = {
      id: 'msg_' + Date.now(),
      sender: 'system',
      text: `🎲 【命运判定】${outcome}`,
      timestamp: Date.now(),
    };
    const updated = [...messages, systemMsg];
    setMessages(updated);
    const updatedSession: TheaterSession = { ...curr, messages: updated, updatedAt: Date.now() };
    await commitSessionUpdate(updatedSession);
  };

  const handleEndGame = async () => {
    setIsGenerating(true);
    const summary = await generateTheaterMemoirSummary(latestSessionRef.current);
    setMemoirSummary(summary);
    setIsGenerating(false);
    setShowEndModal(true);
  };

  const handleConfirmEnd = async () => {
    const curr = latestSessionRef.current;
    const endedSession: TheaterSession = {
      ...curr,
      status: 'ended',
      memoirSummary,
      updatedAt: Date.now(),
    };
    await commitSessionUpdate(endedSession);

    if (saveToMemory && aiChar) {
      try {
        const memKey = `phone_ai_characters`;
        const raw = localStorage.getItem(memKey);
        if (raw) {
          const chars: AiCharacter[] = JSON.parse(raw);
          const idx = chars.findIndex((c) => c.id === aiChar.id);
          if (idx >= 0) {
            if (!chars[idx].memories) chars[idx].memories = [];
            chars[idx].memories.unshift(`[小剧场经历: ${curr.title}] ${memoirSummary.slice(0, 100)}`);
            localStorage.setItem(memKey, JSON.stringify(chars));
          }
        }
      } catch (e) {
        console.error('Failed to sync theater memoir to AI memory', e);
      }
    }

    setShowEndModal(false);
    onBack();
  };

  const handleConfirmDeleteSession = async () => {
    const targetId = latestSessionRef.current.id;
    await deleteTheaterSessionFromDb(targetId);
    setShowDeleteConfirmModal(false);
    setShowMoreMenu(false);
    if (onDeletedSession) {
      onDeletedSession(targetId);
    } else {
      onBack();
    }
  };

  const showLiveBracketPreview = /[（\(\)）]/.test(draftPreviewText);

  return (
    <div className="theater-app flex flex-col h-full bg-[#F6FBFF] dark:bg-zinc-950 text-[#24445C] dark:text-zinc-100 select-none overflow-hidden font-sans relative">
      {/* Top Header Bar */}
      <div className="theater-header px-3 sm:px-4 py-2.5 sm:py-3 bg-white/95 dark:bg-zinc-900/90 backdrop-blur border-b border-[#CFE8F7] dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0 shadow-sm z-20">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
          <button
            type="button"
            onClick={onBack}
            className="theater-back-btn w-9 h-9 rounded-2xl bg-[#EAF6FF] dark:bg-zinc-800 flex items-center justify-center text-[#2B6CB0] dark:text-zinc-300 hover:bg-[#D9EDFC] transition shrink-0 active:scale-95"
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <h2 className="text-sm font-extrabold text-[#24445C] dark:text-zinc-100 truncate">
                {session.title}
              </h2>
              <span className="px-2 py-0.5 rounded-full bg-[#EAF6FF] dark:bg-zinc-800 text-[#2B6CB0] dark:text-sky-300 text-[10px] font-extrabold shrink-0 font-mono hidden sm:inline-block">
                {session.chapter}
              </span>
            </div>
            <div className="flex items-center gap-2 sm:gap-3 text-[11px] text-[#6F8798] dark:text-zinc-400 pt-0.5 min-w-0">
              <span className="flex items-center gap-1 truncate max-w-[100px] sm:max-w-[140px]">
                <MapPin className="w-3 h-3 text-[#3182CE] shrink-0" /> {session.currentLocation}
              </span>
              <span className="flex items-center gap-1 truncate">
                <Clock className="w-3 h-3 text-[#3182CE] shrink-0" /> {session.currentTime}
              </span>
              <span className="flex items-center gap-1 text-rose-500 font-bold shrink-0">
                <Heart className="w-3 h-3 fill-rose-500" /> {session.intimacy}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5 shrink-0 relative">
          <button
            type="button"
            onClick={() => setShowRoleCard(true)}
            className="px-2 sm:px-2.5 py-1.5 rounded-xl bg-[#EAF6FF] dark:bg-zinc-800 hover:bg-[#D9EDFC] text-[#2B6CB0] dark:text-sky-300 text-xs font-bold flex items-center gap-1 border border-[#CFE8F7] dark:border-zinc-700 transition"
          >
            <Shield className="w-3.5 h-3.5" />
            <span className="hidden xs:inline sm:inline">档案</span>
          </button>
          <button
            type="button"
            onClick={handleTriggerDestinyCheck}
            className="px-2 sm:px-2.5 py-1.5 rounded-xl bg-[#EAF6FF] dark:bg-zinc-800 hover:bg-[#D9EDFC] text-[#2B6CB0] dark:text-sky-300 text-xs font-bold flex items-center gap-1 border border-[#CFE8F7] dark:border-zinc-700 transition"
          >
            <Dice5 className="w-3.5 h-3.5" />
            <span className="hidden xs:inline sm:inline">判定</span>
          </button>
          {session.status !== 'ended' && (
            <button
              type="button"
              onClick={handleEndGame}
              className="px-2 sm:px-2.5 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-600 dark:bg-rose-950/40 dark:text-rose-400 text-xs font-bold flex items-center gap-1 border border-rose-200 dark:border-rose-900 transition"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>完结</span>
            </button>
          )}

          {/* Top-right Overflow Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setShowMoreMenu((prev) => !prev)}
              aria-label="更多剧场操作"
              className="w-8 h-8 rounded-xl bg-[#EAF6FF] dark:bg-zinc-800 hover:bg-[#D9EDFC] text-[#2B6CB0] dark:text-zinc-300 flex items-center justify-center border border-[#CFE8F7] dark:border-zinc-700 transition"
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {showMoreMenu && (
              <>
                <div
                  className="fixed inset-0 z-20"
                  onClick={() => setShowMoreMenu(false)}
                />
                <div className="absolute right-0 mt-1.5 w-44 rounded-2xl bg-white dark:bg-zinc-900 border border-[#CFE8F7] dark:border-zinc-800 shadow-xl py-1.5 z-30">
                  {!session.conquestState?.enabled && session.status !== 'ended' && (
                    <button
                      type="button"
                      onClick={handleEnableConquestFromMenu}
                      className="w-full px-3.5 py-2 text-left text-xs font-bold text-[#2B6CB0] dark:text-sky-300 hover:bg-[#EAF6FF] dark:hover:bg-zinc-800 flex items-center gap-2"
                    >
                      <Sparkles className="w-3.5 h-3.5" /> 开启攻略模式
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setShowMoreMenu(false);
                      setShowDeleteConfirmModal(true);
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-bold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center gap-2"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> 删除本次剧场
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible Conquest Panel (only when Conquest Mode is enabled, collapsed by default) */}
      {session.conquestState?.enabled && (
        <TheaterConquestPanel
          conquestState={session.conquestState}
          onManualChange={handleManualConquestChange}
          onRevertRound={handleRevertRoundConquest}
          onResetConquest={handleResetConquest}
        />
      )}

      {/* Main Messages Timeline */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4 max-w-3xl mx-auto w-full">
        {/* World Background & Opening Scene Banner */}
        <div className="p-4 rounded-3xl bg-white dark:bg-zinc-900 border border-[#CFE8F7] dark:border-zinc-800 text-xs text-[#6F8798] dark:text-zinc-400 space-y-1.5 shadow-[0_4px_16px_rgba(99,179,237,0.06)]">
          <div className="font-extrabold text-[#24445C] dark:text-zinc-200 flex items-center gap-1.5 text-xs">
            <Sparkles className="w-4 h-4 text-[#3182CE]" /> 世界法则与初始舞台
          </div>
          <p className="leading-relaxed text-[11px] sm:text-xs text-[#4A6478] dark:text-zinc-300">
            {session.worldBackground}
          </p>
        </div>

        {/* Messages List (Unified single bubble + bracket coloring for both user and AI) */}
        {messages.map((msg) => {
          if (msg.sender === 'system') {
            return (
              <div key={msg.id} className="flex justify-center my-2">
                <div className="px-4 py-2 rounded-2xl bg-[#EAF6FF] dark:bg-sky-950/50 border border-[#CFE8F7] dark:border-sky-800/40 text-xs text-[#2B6CB0] dark:text-sky-300 max-w-md text-center shadow-sm font-medium">
                  {msg.text}
                </div>
              </div>
            );
          }

          const isUser = msg.sender === 'user';
          const avatar = isUser ? '' : aiChar?.avatar;
          const name = isUser ? resolvedUserRole.name : resolvedAiRole.name;

          return (
            <div key={msg.id} className={`flex items-start gap-2.5 sm:gap-3 ${isUser ? 'flex-row-reverse' : ''}`}>
              {!isUser && (
                <img
                  src={avatar}
                  alt={name}
                  className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl object-cover shrink-0 border border-[#CFE8F7] dark:border-zinc-700 shadow-sm"
                />
              )}
              <div
                className={`max-w-[85%] sm:max-w-[76%] space-y-1.5 flex flex-col ${
                  isUser ? 'items-end' : 'items-start'
                }`}
              >
                <div className="text-[11px] text-[#6F8798] dark:text-zinc-400 font-medium px-1">
                  {name} •{' '}
                  {new Date(msg.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </div>

                <div
                  className={`px-4 py-3.5 rounded-3xl text-sm leading-relaxed select-text break-words [overflow-wrap:anywhere] ${
                    isUser
                      ? 'bg-[#E3F2FD] border border-[#B3DAF7] dark:bg-sky-950/60 dark:border-sky-800 rounded-tr-sm shadow-[0_4px_14px_rgba(99,179,237,0.14)]'
                      : 'bg-white dark:bg-zinc-900 border border-[#CFE8F7] dark:border-zinc-800 rounded-tl-sm shadow-[0_4px_16px_rgba(99,179,237,0.06)]'
                  }`}
                >
                  <TheaterFormattedText text={msg.text} legacyAction={msg.action} />
                </div>

                {/* AI Secret / Thoughts (if generated) */}
                {!isUser && msg.thoughts && (
                  <div className="text-[11px] text-[#6F8798] dark:text-zinc-500 italic px-2">
                    💭 心声: {msg.thoughts}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {/* Loading Bubble */}
        {isGenerating && (
          <div className="flex items-start gap-3 animate-fadeIn">
            <img
              src={aiChar?.avatar}
              alt={aiChar?.name}
              className="w-9 h-9 sm:w-10 sm:h-10 rounded-2xl object-cover shrink-0 border border-[#CFE8F7] dark:border-zinc-700 animate-pulse"
            />
            <div className="p-4 rounded-3xl bg-white dark:bg-zinc-900 border border-[#CFE8F7] dark:border-zinc-800 text-[#6F8798] dark:text-zinc-400 text-xs flex items-center gap-2 shadow-sm">
              <RefreshCw className="w-4 h-4 animate-spin text-[#3182CE]" />
              <span>{resolvedAiRole.name} 正在结合人设与当前剧情构思回应...</span>
            </div>
          </div>
        )}

        {/* Error Card & Retry Button */}
        {lastError && !isGenerating && (
          <div className="p-4 rounded-2xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 space-y-2.5 shadow-sm animate-fadeIn">
            <div className="flex items-start gap-2.5 text-xs text-rose-700 dark:text-rose-300 font-medium">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-500" />
              <div className="flex-1 leading-relaxed">
                <span className="font-bold">生成失败：</span>
                {lastError.message}
              </div>
            </div>
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={handleRetryLastMessage}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold shadow-sm flex items-center gap-1.5 transition active:scale-95"
              >
                <RefreshCw className="w-3.5 h-3.5" /> 重新生成
              </button>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Unified Bottom Input Bar (Single textarea + single Send button, matches Offline Mode UX) */}
      {session.status === 'ended' ? (
        <div className="p-4 bg-white/95 dark:bg-zinc-900 border-t border-[#CFE8F7] dark:border-zinc-800 text-center text-xs text-[#6F8798] dark:text-zinc-400 shrink-0 font-medium">
          该剧场冒险已完结，可前往「剧场存档」随时回顾完整回忆录。
        </div>
      ) : (
        <form
          onSubmit={handleSendMessage}
          className="p-3 sm:p-3.5 bg-white/95 dark:bg-zinc-900/95 backdrop-blur border-t border-[#CFE8F7] dark:border-zinc-800 shrink-0 space-y-2 max-w-3xl mx-auto w-full"
        >
          {/* Real-time bracket preview using the exact same parser & coloring as sent bubbles */}
          {showLiveBracketPreview && draftPreviewText.trim() && (
            <div className="px-3 py-2 rounded-xl bg-[#F6FBFF] dark:bg-zinc-950 border border-[#CFE8F7] dark:border-zinc-800 text-xs max-h-24 overflow-y-auto">
              <TheaterFormattedText text={draftPreviewText} compact />
            </div>
          )}

          <div className="flex items-end gap-2">
            <textarea
              key={session.id}
              ref={composerEditor.mergedRef}
              rows={1}
              defaultValue=""
              placeholder={`对 ${resolvedAiRole.name} 说点什么或用（）描写神态动作...`}
              {...composerEditor.eventProps}
              onKeyDown={handleComposerKeyDown}
              disabled={isGenerating}
              className="flex-1 py-2.5 px-3.5 rounded-xl bg-[#F6FBFF] dark:bg-zinc-950 border border-[#CFE8F7] dark:border-zinc-800 text-sm text-[#1F3A52] dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-sky-400/40 placeholder-[#8CA0AE] resize-none min-h-[40px] max-h-32 leading-relaxed"
            />
            <button
              type="submit"
              disabled={isGenerating || !hasDraftText}
              className={`px-4 sm:px-5 py-2.5 mb-0.5 rounded-xl font-bold text-sm transition flex items-center gap-1.5 shrink-0 active:scale-95 ${
                hasDraftText && !isGenerating
                  ? 'bg-[#3182CE] hover:bg-[#2B6CB0] text-white shadow-md shadow-sky-500/20'
                  : 'bg-[#D9EDFC] dark:bg-zinc-800 text-[#6F8798] dark:text-zinc-500 opacity-75'
              } disabled:cursor-not-allowed`}
            >
              <Send className="w-4 h-4" /> 发送
            </button>
          </div>
        </form>
      )}

      {/* Role Card Modal */}
      {showRoleCard && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-md bg-white dark:bg-zinc-900 rounded-3xl p-6 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-[#24445C] dark:text-zinc-100 flex items-center gap-2">
                <Shield className="w-5 h-5 text-[#3182CE]" /> 双人角色设定与秘密档案
              </h3>
              <button
                type="button"
                onClick={() => setShowRoleCard(false)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500 hover:bg-slate-200 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div className="p-4 rounded-2xl bg-[#F6FBFF] dark:bg-zinc-950 border border-[#CFE8F7] dark:border-zinc-800 space-y-1.5">
                <div className="text-xs font-bold text-[#2B6CB0] dark:text-sky-400 uppercase tracking-wider">
                  你的角色：{resolvedUserRole.name}
                </div>
                <div className="text-xs text-[#24445C] dark:text-zinc-300">
                  <strong>身份：</strong>
                  {resolvedUserRole.identity}
                </div>
                <div className="text-xs text-[#6F8798] dark:text-zinc-400 leading-relaxed">
                  <strong>你的隐藏秘密：</strong>
                  {resolvedUserRole.secret}
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-[#F6FBFF] dark:bg-zinc-950 border border-[#CFE8F7] dark:border-zinc-800 space-y-1.5">
                <div className="text-xs font-bold text-[#2B6CB0] dark:text-sky-400 uppercase tracking-wider">
                  {aiChar?.name} 的剧场角色：{resolvedAiRole.name}
                </div>
                <div className="text-xs text-[#24445C] dark:text-zinc-300">
                  <strong>身份：</strong>
                  {resolvedAiRole.identity}
                </div>
                <div className="text-xs text-[#6F8798] dark:text-zinc-400 leading-relaxed">
                  <strong>AI 隐秘动机：</strong>
                  {resolvedAiRole.secret}
                </div>
              </div>
            </div>

            <div className="text-right pt-2">
              <button
                type="button"
                onClick={() => setShowRoleCard(false)}
                className="px-5 py-2.5 rounded-xl bg-[#3182CE] text-white text-xs font-bold hover:bg-[#2B6CB0] transition shadow-sm"
              >
                返回剧场
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Destiny Check Result Modal */}
      {showDestinyModal && destinyResult && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-5 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-[#24445C] dark:text-zinc-100 flex items-center gap-2">
                <Dice5 className="w-4 h-4 text-[#3182CE]" /> 命运判定结果
              </h3>
              <button
                type="button"
                onClick={() => setShowDestinyModal(false)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#24445C] dark:text-zinc-200 leading-relaxed bg-[#F6FBFF] dark:bg-zinc-950 p-3.5 rounded-2xl border border-[#CFE8F7] dark:border-zinc-800">
              {destinyResult}
            </p>
            <div className="text-right">
              <button
                type="button"
                onClick={() => setShowDestinyModal(false)}
                className="px-4 py-2 rounded-xl bg-[#3182CE] text-white text-xs font-bold"
              >
                知道了
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Conquest Mission Complete Modal (Triggers ONLY once when 攻略值 reaches 100) */}
      {showMissionCompleteModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-6 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-[#24445C] dark:text-zinc-100 flex items-center gap-2">
                <Trophy className="w-5 h-5 text-amber-500" /> 攻略任务完成
              </h3>
              <button
                type="button"
                onClick={() => setShowMissionCompleteModal(false)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[#4A6478] dark:text-zinc-300 leading-relaxed">
              当前剧场攻略值已达到 100，本次攻略目标已达成。你可以继续停留在当前剧场自由推进后续剧情，也可以现在完结本次剧场。
            </p>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowMissionCompleteModal(false)}
                className="px-4 py-2 rounded-xl border border-[#CFE8F7] dark:border-zinc-700 text-xs font-bold text-[#2B6CB0] dark:text-sky-300 hover:bg-[#EAF6FF] transition"
              >
                继续游玩
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMissionCompleteModal(false);
                  void handleEndGame();
                }}
                className="px-4 py-2 rounded-xl bg-[#3182CE] hover:bg-[#2B6CB0] text-white text-xs font-bold shadow-sm transition"
              >
                完结剧场
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Current Theater Confirmation Modal */}
      {showDeleteConfirmModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-5 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-[#24445C] dark:text-zinc-100">
                确认删除本次剧场
              </h3>
              <button
                type="button"
                onClick={() => setShowDeleteConfirmModal(false)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#4A6478] dark:text-zinc-300 leading-relaxed">
              删除后，本次剧情、消息记录及攻略数据将无法恢复，是否继续？
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowDeleteConfirmModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 text-xs font-bold text-[#6F8798] dark:text-zinc-300"
              >
                取消
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteSession}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold transition"
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}

      {/* End Game Memoir Modal */}
      {showEndModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-lg bg-white dark:bg-zinc-900 rounded-3xl p-6 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-[#24445C] dark:text-zinc-100 flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-[#3182CE]" /> 剧场冒险完结报告
              </h3>
              <button
                type="button"
                onClick={() => setShowEndModal(false)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500 hover:bg-slate-200 transition"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 rounded-2xl bg-[#F6FBFF] dark:bg-zinc-950 border border-[#CFE8F7] dark:border-zinc-800 text-xs sm:text-sm text-[#24445C] dark:text-zinc-200 leading-relaxed italic space-y-2">
              <p>“{memoirSummary}”</p>
            </div>

            <div className="flex items-center gap-3 pt-1">
              <label className="flex items-center gap-2 text-xs text-[#24445C] dark:text-zinc-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={saveToMemory}
                  onChange={(e) => setSaveToMemory(e.target.checked)}
                  className="w-4 h-4 rounded text-[#3182CE] focus:ring-[#3182CE]"
                />
                同时将这段经历沉淀为「{aiChar?.name}」的长期记忆
              </label>
            </div>

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setShowEndModal(false)}
                className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-zinc-700 text-xs text-[#6F8798] dark:text-zinc-400 font-bold"
              >
                继续游戏
              </button>
              <button
                type="button"
                onClick={handleConfirmEnd}
                className="px-6 py-2.5 rounded-xl bg-[#3182CE] hover:bg-[#2B6CB0] text-white text-xs font-bold shadow-md shadow-sky-500/20 transition"
              >
                确认完结并归档
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
