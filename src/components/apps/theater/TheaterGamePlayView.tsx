import React, { useState, useEffect, useRef } from 'react';
import {
  TheaterSession,
  TheaterMessage,
  AiCharacter,
  TheaterConquestStats,
} from '../../../types';
import {
  sendTheaterChatMessage,
  generateTheaterMemoirSummaryResult,
  buildUnifiedTheaterReplyText,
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
import {
  captureSessionSnapshot,
  getAvailablePlotNodes,
  removeSingleAiMessageAndRollback,
  restoreSessionToPlotNode,
  truncateAndRollbackSession,
} from '../../../lib/theater/theaterHistory';
import {
  buildTheaterEndingEventId,
  formatRealDateShort,
  removeTheaterMemoryForSession,
  triggerPostTheaterWeChatReply,
} from '../../../lib/theater/theaterMemory';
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
  MoreHorizontal,
  Trash2,
  Trophy,
  Copy,
  Pencil,
  RotateCcw,
  XCircle,
  BookmarkCheck,
  Check,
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
  const [regeneratingMessageId, setRegeneratingMessageId] = useState<string | null>(null);
  const [lastError, setLastError] = useState<{ message: string; userMessageId?: string } | null>(
    session.lastError || null
  );

  const [showRoleCard, setShowRoleCard] = useState<boolean>(false);
  const [showDestinyModal, setShowDestinyModal] = useState<boolean>(false);
  const [destinyResult, setDestinyResult] = useState<string | null>(null);
  const [showEndModal, setShowEndModal] = useState<boolean>(false);
  const [memoirSummary, setMemoirSummary] = useState<string>(session.memoirSummary || '');
  const [memoirFailed, setMemoirFailed] = useState<boolean>(Boolean(session.memoirFailed));
  const [memoirError, setMemoirError] = useState<string>(session.memoirErrorMessage || '');
  const [saveToMemory, setSaveToMemory] = useState<boolean>(true);
  const [showMoreMenu, setShowMoreMenu] = useState<boolean>(false);
  const [showDeleteConfirmModal, setShowDeleteConfirmModal] = useState<boolean>(false);
  const [showMissionCompleteModal, setShowMissionCompleteModal] = useState<boolean>(false);
  const [showMissionFailedModal, setShowMissionFailedModal] = useState<boolean>(false);
  const [showPlotNodesModal, setShowPlotNodesModal] = useState<boolean>(false);

  // Message Long-Press & Edit / Delete / Regenerate States
  const [actionMenuMsg, setActionMenuMsg] = useState<TheaterMessage | null>(null);
  const [editingUserMsg, setEditingUserMsg] = useState<{ id: string; originalText: string } | null>(
    null
  );
  const [pendingUserEditChoice, setPendingUserEditChoice] = useState<{
    messageId: string;
    newText: string;
  } | null>(null);
  const [pendingLatestUserReplyPrompt, setPendingLatestUserReplyPrompt] = useState<{
    messageId: string;
    newText: string;
  } | null>(null);
  const [pendingAiDeleteChoice, setPendingAiDeleteChoice] = useState<TheaterMessage | null>(null);
  const [pendingMiddleRegenConfirm, setPendingMiddleRegenConfirm] = useState<TheaterMessage | null>(
    null
  );
  const [toastText, setToastText] = useState<string | null>(null);

  const latestSessionRef = useRef<TheaterSession>(session);
  useEffect(() => {
    latestSessionRef.current = session;
    setMessages(session.messages || []);
    setLastError(session.lastError || null);
  }, [session]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressOriginRef = useRef<{ x: number; y: number } | null>(null);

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

  const showToast = (msg: string) => {
    setToastText(msg);
    setTimeout(() => {
      setToastText((prev) => (prev === msg ? null : prev));
    }, 2200);
  };

  const commitSessionUpdate = async (nextSession: TheaterSession) => {
    latestSessionRef.current = nextSession;
    setMessages(nextSession.messages || []);
    onUpdateSession(nextSession);
    await saveTheaterSessionToDb(nextSession);
  };

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    pressOriginRef.current = null;
  };

  const handleBubblePointerDown = (msg: TheaterMessage, clientX: number, clientY: number) => {
    if (msg.sender !== 'user' && msg.sender !== 'ai') return;
    clearLongPressTimer();
    pressOriginRef.current = { x: clientX, y: clientY };
    longPressTimerRef.current = setTimeout(() => {
      longPressTimerRef.current = null;
      pressOriginRef.current = null;
      setActionMenuMsg(msg);
    }, 450);
  };

  const handleBubblePointerMove = (clientX: number, clientY: number) => {
    if (!pressOriginRef.current) return;
    const dx = Math.abs(clientX - pressOriginRef.current.x);
    const dy = Math.abs(clientY - pressOriginRef.current.y);
    if (dx > 10 || dy > 10) {
      clearLongPressTimer();
    }
  };

  const handleCopyMessage = async (msg: TheaterMessage) => {
    const textToCopy = buildUnifiedTheaterReplyText(undefined, msg.text, msg.action);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(textToCopy);
      } else {
        const ta = document.createElement('textarea');
        ta.value = textToCopy;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      showToast('已复制到剪贴板');
    } catch {
      showToast('复制失败，请长按文本或检查权限');
    }
    setActionMenuMsg(null);
  };

  // Manual conquest stat adjustments: authoritative, saved immediately, 0 API calls
  const handleManualConquestChange = async (patch: Partial<TheaterConquestStats>) => {
    const curr = latestSessionRef.current;
    if (!curr.conquestState?.enabled) return;
    const { nextState, newlyCompletedMission, newlyFailedMission } = applyManualStatAdjustments(
      curr.conquestState,
      patch
    );
    const updatedSession: TheaterSession = {
      ...curr,
      conquestState: nextState,
      updatedAt: Date.now(),
    };
    await commitSessionUpdate(updatedSession);
    if (newlyFailedMission) {
      setShowMissionFailedModal(true);
    } else if (newlyCompletedMission) {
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

  const handleResetConquest = async (reasonText?: string) => {
    const curr = latestSessionRef.current;
    if (!curr.conquestState?.enabled) return;
    const nextState = resetConquestState(curr.conquestState, Date.now(), reasonText);
    const updatedSession: TheaterSession = {
      ...curr,
      conquestState: nextState,
      updatedAt: Date.now(),
    };
    await commitSessionUpdate(updatedSession);
    showToast('已重置本局攻略数值');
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

  const handleRestorePlotNode = async (messageIndex: number) => {
    if (isGenerating) return;
    const curr = latestSessionRef.current;
    const restored = restoreSessionToPlotNode(curr, messageIndex);
    await commitSessionUpdate(restored);
    setShowPlotNodesModal(false);
    setShowMissionFailedModal(false);
    showToast('已读取并恢复至所选剧情节点');
  };

  /**
   * Execute single AI reply call on top of an already prepared session whose latest message
   * is the triggering user message (never duplicates the user message).
   */
  const executeSingleAiTurn = async (
    preparedSession: TheaterSession,
    triggerUserText: string,
    triggerActionText: string | undefined,
    userMessageIdForError?: string,
    targetRegenId?: string
  ) => {
    setIsGenerating(true);
    if (targetRegenId) setRegeneratingMessageId(targetRegenId);
    setLastError(null);
    latestSessionRef.current = preparedSession;

    try {
      const res = await sendTheaterChatMessage(
        preparedSession,
        triggerUserText,
        triggerActionText,
        aiChar
      );
      const newAiMsg = res.replyMessage;
      const finalMsgs = [...preparedSession.messages, newAiMsg];
      const newIntimacy = Math.max(
        0,
        Math.min(100, preparedSession.intimacy + (res.intimacyDelta || 0))
      );

      const updatedSession: TheaterSession = {
        ...preparedSession,
        messages: finalMsgs,
        currentLocation: res.updatedLocation || preparedSession.currentLocation,
        currentTime: res.updatedTime || preparedSession.currentTime,
        chapter: res.updatedChapter || preparedSession.chapter,
        intimacy: newIntimacy,
        conquestState: res.updatedConquestState ?? preparedSession.conquestState,
        tempMemories: res.updatedTempMemories ?? preparedSession.tempMemories,
        lastError: undefined,
        updatedAt: Date.now(),
      };

      setLastError(null);
      await commitSessionUpdate(updatedSession);

      if (res.newlyFailedMission) {
        setShowMissionFailedModal(true);
      } else if (res.newlyCompletedMission) {
        setShowMissionCompleteModal(true);
      }
    } catch (err: any) {
      console.error('Theater chat error:', err);
      const errInfo = {
        message: err?.message || '生成对话失败，请检查网络或API设置',
        userMessageId: userMessageIdForError,
      };
      setLastError(errInfo);
      const errSession: TheaterSession = {
        ...preparedSession,
        lastError: errInfo,
        updatedAt: Date.now(),
      };
      await commitSessionUpdate(errSession);
    } finally {
      setIsGenerating(false);
      setRegeneratingMessageId(null);
    }
  };

  const handleStartEditUserMessage = (msg: TheaterMessage) => {
    setActionMenuMsg(null);
    if (isGenerating || latestSessionRef.current.status === 'ended') return;
    const rawCombined = buildUnifiedTheaterReplyText(undefined, msg.text, msg.action);
    setEditingUserMsg({ id: msg.id, originalText: rawCombined });
    composerEditor.setNativeValue(rawCombined, rawCombined.length);
    setDraftPreviewText(rawCombined);
    setHasDraftText(rawCombined.trim().length > 0);
    setTimeout(() => {
      composerEditor.elementRef.current?.focus();
    }, 30);
  };

  const handleCancelEditUserMessage = () => {
    setEditingUserMsg(null);
    composerEditor.clear();
    setDraftPreviewText('');
    setHasDraftText(false);
  };

  const handleSaveEditedUserMessageTextOnly = async (messageId: string, newText: string) => {
    const curr = latestSessionRef.current;
    const idx = curr.messages.findIndex((m) => m.id === messageId);
    if (idx < 0) return;
    const nextMsgs = curr.messages.map((m, i) =>
      i === idx ? { ...m, text: newText, action: undefined } : m
    );
    const updatedSession: TheaterSession = {
      ...curr,
      messages: nextMsgs,
      updatedAt: Date.now(),
    };
    await commitSessionUpdate(updatedSession);
    showToast('已替换原消息内容');
  };

  const handleRegenerateFromUserMessage = async (
    messageId: string,
    overrideNewText?: string
  ) => {
    if (isGenerating) return;
    const curr = latestSessionRef.current;
    const targetIdx = curr.messages.findIndex((m) => m.id === messageId);
    if (targetIdx < 0) return;

    // 1. Roll back EVERYTHING after this user message (truncating to keep 0..targetIdx)
    const rolledBack = truncateAndRollbackSession(curr, targetIdx + 1);
    const updatedMsgs = rolledBack.messages.map((m, i) =>
      i === targetIdx && overrideNewText !== undefined
        ? { ...m, text: overrideNewText, action: undefined }
        : m
    );
    const preparedSession: TheaterSession = {
      ...rolledBack,
      messages: updatedMsgs,
      lastError: undefined,
      updatedAt: Date.now(),
    };
    await commitSessionUpdate(preparedSession);

    const targetUserMsg = updatedMsgs[targetIdx];
    await executeSingleAiTurn(
      preparedSession,
      targetUserMsg.text,
      targetUserMsg.action,
      targetUserMsg.id
    );
  };

  const handleRequestRegenerateAiMessage = async (aiMsg: TheaterMessage) => {
    setActionMenuMsg(null);
    if (isGenerating || latestSessionRef.current.status === 'ended') return;
    const curr = latestSessionRef.current;
    const aiIdx = curr.messages.findIndex((m) => m.id === aiMsg.id);
    if (aiIdx < 0) return;

    // If there are subsequent messages after this middle AI message, ask confirmation first
    if (aiIdx < curr.messages.length - 1) {
      setPendingMiddleRegenConfirm(aiMsg);
      return;
    }
    await executeRegenerateAiMessage(aiMsg);
  };

  const executeRegenerateAiMessage = async (aiMsg: TheaterMessage) => {
    if (isGenerating) return;
    setPendingMiddleRegenConfirm(null);
    const curr = latestSessionRef.current;
    const aiIdx = curr.messages.findIndex((m) => m.id === aiMsg.id);
    if (aiIdx < 0) return;

    // Roll back target AI message AND anything after it before requesting new AI reply
    const rolledBack = truncateAndRollbackSession(curr, aiIdx);
    await commitSessionUpdate(rolledBack);

    const precedingUser = [...rolledBack.messages]
      .reverse()
      .find((m) => m.sender === 'user');

    const promptInputText = precedingUser
      ? precedingUser.text
      : `（请保持场景「${rolledBack.initialScene}」，重新演绎并开启对话）`;

    await executeSingleAiTurn(
      rolledBack,
      promptInputText,
      precedingUser?.action,
      precedingUser?.id,
      aiMsg.id
    );
  };

  const handleRequestDeleteAiMessage = async (aiMsg: TheaterMessage) => {
    setActionMenuMsg(null);
    if (isGenerating) return;
    const curr = latestSessionRef.current;
    const aiIdx = curr.messages.findIndex((m) => m.id === aiMsg.id);
    if (aiIdx < 0) return;

    if (aiIdx === curr.messages.length - 1) {
      // Latest AI message: immediately delete and roll back its state
      const rolledBack = truncateAndRollbackSession(curr, aiIdx);
      await commitSessionUpdate(rolledBack);
      showToast('已删除该条回复并回滚相关状态');
      return;
    }

    // Middle AI message: ask user "仅删除该条" vs "从此处截断"
    setPendingAiDeleteChoice(aiMsg);
  };

  const handleDeleteAiSingleOnly = async (aiMsg: TheaterMessage) => {
    setPendingAiDeleteChoice(null);
    if (isGenerating) return;
    const curr = latestSessionRef.current;
    const rolledBack = removeSingleAiMessageAndRollback(curr, aiMsg.id);
    await commitSessionUpdate(rolledBack);
    showToast('已删除该条消息并撤销其状态变化');
  };

  const handleTruncateFromAiMessage = async (aiMsg: TheaterMessage) => {
    setPendingAiDeleteChoice(null);
    if (isGenerating) return;
    const curr = latestSessionRef.current;
    const aiIdx = curr.messages.findIndex((m) => m.id === aiMsg.id);
    if (aiIdx < 0) return;
    const rolledBack = truncateAndRollbackSession(curr, aiIdx);
    await commitSessionUpdate(rolledBack);
    showToast('已从此处截断并回滚后续剧情状态');
  };

  const handleSendMessage = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const curr = latestSessionRef.current;
    const cleanText = composerEditor.getValue().trim();
    if (!cleanText || isGenerating || curr.status === 'ended') return;

    // Case 1: Saving an edited existing user message
    if (editingUserMsg) {
      const targetId = editingUserMsg.id;
      const targetIdx = curr.messages.findIndex((m) => m.id === targetId);
      setEditingUserMsg(null);
      composerEditor.clear();
      setDraftPreviewText('');
      setHasDraftText(false);

      if (targetIdx < 0) return;

      const hasFollowingMessages = targetIdx < curr.messages.length - 1;
      if (hasFollowingMessages) {
        // Ask user: "仅修改文字" vs "从此处重新生成"
        setPendingUserEditChoice({ messageId: targetId, newText: cleanText });
      } else {
        // Latest user message with no reply yet: save in-place, let user optionally trigger AI reply
        await handleSaveEditedUserMessageTextOnly(targetId, cleanText);
        setPendingLatestUserReplyPrompt({ messageId: targetId, newText: cleanText });
      }
      return;
    }

    // Case 2: Sending a brand-new user message
    const baseline = curr.initialBaselineSnapshot || captureSessionSnapshot(curr);
    const userMsg: TheaterMessage = {
      id: `msg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sender: 'user',
      text: cleanText,
      timestamp: Date.now(),
      storyTime: curr.currentTime,
      storyLocation: curr.currentLocation,
      chapter: curr.chapter,
      stateBefore: captureSessionSnapshot(curr),
    };

    const updatedMsgs = [...(curr.messages || messages), userMsg];
    composerEditor.clear();
    setDraftPreviewText('');
    setHasDraftText(false);

    const tempSession: TheaterSession = {
      ...curr,
      initialBaselineSnapshot: baseline,
      messages: updatedMsgs,
      lastError: undefined,
      updatedAt: Date.now(),
    };
    await commitSessionUpdate(tempSession);
    await executeSingleAiTurn(tempSession, userMsg.text, undefined, userMsg.id);
  };

  const handleRetryLastMessage = async () => {
    const curr = latestSessionRef.current;
    const currentMsgs = curr.messages || messages;
    if (isGenerating || currentMsgs.length === 0) return;

    let targetUserMsg = [...currentMsgs].reverse().find((m) => m.sender === 'user');
    if (lastError?.userMessageId) {
      const found = currentMsgs.find((m) => m.id === lastError.userMessageId);
      if (found) targetUserMsg = found;
    }
    if (!targetUserMsg || targetUserMsg.sender !== 'user') return;

    const tempSession: TheaterSession = {
      ...curr,
      messages: currentMsgs,
      lastError: undefined,
    };
    await executeSingleAiTurn(
      tempSession,
      targetUserMsg.text,
      targetUserMsg.action,
      targetUserMsg.id
    );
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
      storyTime: curr.currentTime,
      storyLocation: curr.currentLocation,
      chapter: curr.chapter,
      stateBefore: captureSessionSnapshot(curr),
    };
    const updated = [...messages, systemMsg];
    const updatedSession: TheaterSession = { ...curr, messages: updated, updatedAt: Date.now() };
    await commitSessionUpdate(updatedSession);
  };

  const handleTemporaryExit = async () => {
    const curr = latestSessionRef.current;
    // Temporary exit pauses co-play state ONLY — never generates summary or triggers WeChat ending reply
    if (curr.status === 'playing') {
      const pausedSession: TheaterSession = {
        ...curr,
        status: 'paused',
        sourceType: 'theater',
        realityScope: 'fictional_story',
        sharedActivity: true,
        updatedAt: Date.now(),
      };
      await commitSessionUpdate(pausedSession);
    }
    onBack();
  };

  const handleEndGame = async () => {
    setIsGenerating(true);
    setMemoirFailed(false);
    setMemoirError('');
    const result = await generateTheaterMemoirSummaryResult(latestSessionRef.current);
    if (result.ok && result.summary) {
      setMemoirSummary(result.summary);
      setMemoirFailed(false);
      setMemoirError('');
    } else {
      setMemoirSummary('');
      setMemoirFailed(true);
      setMemoirError(result.errorMessage || '生成总结失败，完整剧情存档已保留');
    }
    setIsGenerating(false);
    setShowEndModal(true);
  };

  const handleConfirmEnd = async () => {
    const curr = latestSessionRef.current;
    const endedAt = curr.endedAt || Date.now();
    const endingEventId = buildTheaterEndingEventId({ ...curr, endedAt });
    const fullSummary = (memoirSummary || '').trim();
    const realDateStr = formatRealDateShort(endedAt);
    const memoryEntryText = fullSummary
      ? `[小剧场虚构共游·《${curr.title}》|session:${curr.id}|真实日期:${realDateStr}|剧本时间:${curr.currentTime}|非现实经历] ${fullSummary}`
      : '';
    let didSyncMemory = false;

    if (saveToMemory && aiChar && memoryEntryText && curr.allowAiMemoryAccess !== false) {
      try {
        const memKey = `phone_ai_characters`;
        const raw = localStorage.getItem(memKey);
        if (raw) {
          const chars: AiCharacter[] = JSON.parse(raw);
          const idx = chars.findIndex((c) => c.id === aiChar.id);
          if (idx >= 0) {
            if (!chars[idx].memories) chars[idx].memories = [];
            // Deduplicate by session id tag before inserting full unsliced summary
            chars[idx].memories = chars[idx].memories.filter(
              (m) => !m.includes(`session:${curr.id}`) && m !== curr.memoirSyncedText
            );
            chars[idx].memories.unshift(memoryEntryText);
            localStorage.setItem(memKey, JSON.stringify(chars));
            didSyncMemory = true;
          }
        }
      } catch (e) {
        console.error('Failed to sync theater memoir to AI memory', e);
      }
    }

    let endedSession: TheaterSession = {
      ...curr,
      status: 'ended',
      endedAt,
      endingEventId,
      sourceType: 'theater',
      realityScope: 'fictional_story',
      sharedActivity: true,
      memoirSummary: fullSummary || curr.memoirSummary,
      memoirFailed: memoirFailed && !fullSummary,
      memoirErrorMessage: memoirFailed && !fullSummary ? memoirError : undefined,
      memoirSyncedText: didSyncMemory ? memoryEntryText : curr.memoirSyncedText,
      updatedAt: endedAt,
    };
    await commitSessionUpdate(endedSession);

    // Trigger EXACTLY ONE idempotent post-theater WeChat reply (reverts to real AI identity)
    if (aiChar && !endedSession.endingReplySentAt) {
      const replyRes = await triggerPostTheaterWeChatReply({
        session: endedSession,
        character: aiChar,
        fullSummary:
          fullSummary ||
          `我们刚刚正式玩完了虚构剧本《${curr.title}》（共${curr.messages?.length || 0}条剧情，最后停在${curr.currentTime}·${curr.currentLocation}）。`,
        nowMs: Date.now(),
      });
      if (replyRes.sent) {
        endedSession = {
          ...endedSession,
          endingReplySentAt: Date.now(),
          updatedAt: Date.now(),
        };
        await commitSessionUpdate(endedSession);
      }
    }

    setShowEndModal(false);
    onBack();
  };

  const handleConfirmDeleteSession = async () => {
    const curr = latestSessionRef.current;
    const targetId = curr.id;
    removeTheaterMemoryForSession(curr);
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
  const plotNodes = showPlotNodesModal ? getAvailablePlotNodes(latestSessionRef.current) : [];

  return (
    <div className="theater-app flex flex-col h-full bg-[#F6FBFF] dark:bg-zinc-950 text-[#24445C] dark:text-zinc-100 select-none overflow-hidden font-sans relative">
      {/* Inline Toast Notice */}
      {toastText && (
        <div className="fixed top-14 left-1/2 -translate-x-1/2 z-70 px-4 py-1.5 rounded-full bg-[#24445C] text-white text-xs font-bold shadow-lg flex items-center gap-1.5 animate-fadeIn">
          <Check className="w-3.5 h-3.5 text-sky-300" />
          <span>{toastText}</span>
        </div>
      )}

      {/* Top Header Bar */}
      <div className="theater-header px-3 sm:px-4 py-2.5 sm:py-3 bg-white/95 dark:bg-zinc-900/90 backdrop-blur border-b border-[#CFE8F7] dark:border-zinc-800 flex items-center justify-between gap-2 shrink-0 shadow-sm z-20">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => void handleTemporaryExit()}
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
                <div className="absolute right-0 mt-1.5 w-48 rounded-2xl bg-white dark:bg-zinc-900 border border-[#CFE8F7] dark:border-zinc-800 shadow-xl py-1.5 z-30">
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
                      setShowPlotNodesModal(true);
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs font-bold text-[#2B6CB0] dark:text-sky-300 hover:bg-[#EAF6FF] dark:hover:bg-zinc-800 flex items-center gap-2"
                  >
                    <BookmarkCheck className="w-3.5 h-3.5" /> 读取之前的剧情节点
                  </button>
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

      {/* Collapsible Conquest Panel (only when Conquest Mode is enabled) */}
      {session.conquestState?.enabled && (
        <TheaterConquestPanel
          conquestState={session.conquestState}
          onManualChange={handleManualConquestChange}
          onRevertRound={handleRevertRoundConquest}
          onResetConquest={() => void handleResetConquest()}
          onOpenPlotNodes={() => setShowPlotNodesModal(true)}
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

        {/* Messages List */}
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
          const isBeingEdited = editingUserMsg?.id === msg.id;

          return (
            <div
              key={msg.id}
              className={`flex items-start gap-2.5 sm:gap-3 group ${isUser ? 'flex-row-reverse' : ''}`}
            >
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
                <div className="flex items-center gap-1.5 text-[11px] text-[#6F8798] dark:text-zinc-400 font-medium px-1">
                  <span>
                    {name} •{' '}
                    {new Date(msg.timestamp).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                  <button
                    type="button"
                    onClick={() => setActionMenuMsg(msg)}
                    aria-label="消息操作菜单"
                    title="消息操作（可长按气泡打开）"
                    className="p-0.5 rounded-md opacity-70 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 hover:bg-[#EAF6FF] dark:hover:bg-zinc-800 text-[#6F8798] dark:text-zinc-400 transition"
                  >
                    <MoreHorizontal className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div
                  onTouchStart={(e) => {
                    const t = e.touches[0];
                    if (t) handleBubblePointerDown(msg, t.clientX, t.clientY);
                  }}
                  onTouchMove={(e) => {
                    const t = e.touches[0];
                    if (t) handleBubblePointerMove(t.clientX, t.clientY);
                  }}
                  onTouchEnd={clearLongPressTimer}
                  onTouchCancel={clearLongPressTimer}
                  onMouseDown={(e) => {
                    if (e.button === 0) handleBubblePointerDown(msg, e.clientX, e.clientY);
                  }}
                  onMouseMove={(e) => handleBubblePointerMove(e.clientX, e.clientY)}
                  onMouseUp={clearLongPressTimer}
                  onMouseLeave={clearLongPressTimer}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    clearLongPressTimer();
                    setActionMenuMsg(msg);
                  }}
                  className={`px-4 py-3.5 rounded-3xl text-sm leading-relaxed select-none touch-manipulation break-words [overflow-wrap:anywhere] transition ${
                    isBeingEdited ? 'ring-2 ring-sky-500' : ''
                  } ${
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
              <span>
                {regeneratingMessageId
                  ? `${resolvedAiRole.name} 正在重新构思回复...`
                  : `${resolvedAiRole.name} 正在结合身份权限、人设与当前剧情构思回应...`}
              </span>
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

      {/* Unified Bottom Input Bar */}
      {session.status === 'ended' ? (
        <div className="p-4 bg-white/95 dark:bg-zinc-900 border-t border-[#CFE8F7] dark:border-zinc-800 text-center text-xs text-[#6F8798] dark:text-zinc-400 shrink-0 font-medium">
          该剧场冒险已完结，可前往「剧场存档」随时回顾完整回忆录，或从右上角菜单读取历史节点继续。
        </div>
      ) : (
        <form
          onSubmit={handleSendMessage}
          className="p-3 sm:p-3.5 bg-white/95 dark:bg-zinc-900/95 backdrop-blur border-t border-[#CFE8F7] dark:border-zinc-800 shrink-0 space-y-2 max-w-3xl mx-auto w-full"
        >
          {/* Active Editing Banner */}
          {editingUserMsg && (
            <div className="px-3 py-1.5 rounded-xl bg-[#EAF6FF] dark:bg-sky-950/50 border border-[#B3DAF7] dark:border-sky-800 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-1.5 min-w-0 text-[#2B6CB0] dark:text-sky-300 font-bold">
                <Pencil className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">正在修改消息：{editingUserMsg.originalText}</span>
              </div>
              <button
                type="button"
                onClick={handleCancelEditUserMessage}
                className="px-2 py-0.5 rounded-lg bg-white dark:bg-zinc-900 text-[#6F8798] dark:text-zinc-300 text-[11px] font-bold border border-[#CFE8F7] dark:border-zinc-700 shrink-0"
              >
                取消
              </button>
            </div>
          )}

          {/* Real-time bracket preview */}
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
              placeholder={
                editingUserMsg
                  ? '编辑后的内容将直接替换原消息...'
                  : `对 ${resolvedAiRole.name} 说点什么或用（）描写神态动作...`
              }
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
              {editingUserMsg ? (
                <>
                  <Check className="w-4 h-4" /> 保存
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" /> 发送
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {/* Long-Press Message Action Sheet */}
      {actionMenuMsg && (
        <div
          className="fixed inset-0 z-60 flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-xs p-4 animate-fadeIn"
          onClick={() => setActionMenuMsg(null)}
        >
          <div
            className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-4 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-2.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-center pb-2 border-b border-[#EAF6FF] dark:border-zinc-800">
              <div className="text-xs font-extrabold text-[#24445C] dark:text-zinc-100">
                {actionMenuMsg.sender === 'user' ? '用户消息操作' : 'AI 消息操作'}
              </div>
              <p className="text-[11px] text-[#6F8798] dark:text-zinc-400 truncate mt-0.5 px-4">
                “{actionMenuMsg.text.slice(0, 36)}”
              </p>
            </div>

            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => void handleCopyMessage(actionMenuMsg)}
                className="w-full py-2.5 px-4 rounded-xl bg-[#F6FBFF] dark:bg-zinc-800 hover:bg-[#EAF6FF] text-[#24445C] dark:text-zinc-100 text-xs font-bold flex items-center justify-center gap-2 transition"
              >
                <Copy className="w-4 h-4 text-[#3182CE]" /> 复制
              </button>

              {actionMenuMsg.sender === 'user' && session.status !== 'ended' && (
                <>
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => handleStartEditUserMessage(actionMenuMsg)}
                    className="w-full py-2.5 px-4 rounded-xl bg-[#EAF6FF] dark:bg-sky-950/50 hover:bg-[#D9EDFC] text-[#2B6CB0] dark:text-sky-300 text-xs font-bold flex items-center justify-center gap-2 transition disabled:opacity-45"
                  >
                    <Pencil className="w-4 h-4" /> 修改
                  </button>
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => {
                      const target = actionMenuMsg;
                      setActionMenuMsg(null);
                      void handleRegenerateFromUserMessage(target.id);
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-[#3182CE] hover:bg-[#2B6CB0] text-white text-xs font-bold flex items-center justify-center gap-2 transition disabled:opacity-45"
                  >
                    <RotateCcw className="w-4 h-4" /> 从此处重新生成
                  </button>
                </>
              )}

              {actionMenuMsg.sender === 'ai' && (
                <>
                  {session.status !== 'ended' && (
                    <button
                      type="button"
                      disabled={isGenerating}
                      onClick={() => void handleRequestRegenerateAiMessage(actionMenuMsg)}
                      className="w-full py-2.5 px-4 rounded-xl bg-[#EAF6FF] dark:bg-sky-950/50 hover:bg-[#D9EDFC] text-[#2B6CB0] dark:text-sky-300 text-xs font-bold flex items-center justify-center gap-2 transition disabled:opacity-45"
                    >
                      <RotateCcw className="w-4 h-4" /> 重新回复
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isGenerating}
                    onClick={() => void handleRequestDeleteAiMessage(actionMenuMsg)}
                    className="w-full py-2.5 px-4 rounded-xl bg-rose-50 dark:bg-rose-950/50 hover:bg-rose-100 text-[#9F1239] dark:text-rose-300 text-xs font-bold flex items-center justify-center gap-2 transition disabled:opacity-45"
                  >
                    <Trash2 className="w-4 h-4" /> 删除
                  </button>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setActionMenuMsg(null)}
              className="w-full py-2 rounded-xl bg-slate-100 dark:bg-zinc-950 text-[#6F8798] dark:text-zinc-400 text-xs font-bold transition"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {/* Modal: Edited Earlier User Message -> "仅修改文字" vs "从此处重新生成" */}
      {pendingUserEditChoice && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-5 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-[#24445C] dark:text-zinc-100">
                如何应用本次修改？
              </h3>
              <button
                type="button"
                onClick={() => setPendingUserEditChoice(null)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#4A6478] dark:text-zinc-300 leading-relaxed">
              该消息后面已存在后续剧情，请选择保存方式：
            </p>
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => {
                  const payload = pendingUserEditChoice;
                  setPendingUserEditChoice(null);
                  void handleSaveEditedUserMessageTextOnly(payload.messageId, payload.newText);
                }}
                className="w-full py-2.5 px-4 rounded-xl border border-[#CFE8F7] dark:border-zinc-700 bg-[#F6FBFF] dark:bg-zinc-950 hover:bg-[#EAF6FF] text-xs font-bold text-[#24445C] dark:text-zinc-100 text-left space-y-0.5 transition"
              >
                <div>仅修改文字</div>
                <div className="text-[11px] font-normal text-[#6F8798] dark:text-zinc-400">
                  只修正原消息内容，保留后续剧情与数值
                </div>
              </button>
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => {
                  const payload = pendingUserEditChoice;
                  setPendingUserEditChoice(null);
                  void handleRegenerateFromUserMessage(payload.messageId, payload.newText);
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-[#3182CE] hover:bg-[#2B6CB0] text-white text-xs font-bold text-left space-y-0.5 transition"
              >
                <div>从此处重新生成</div>
                <div className="text-[11px] font-normal text-sky-100">
                  删除并回滚该消息之后的剧情、数值与临时记忆，按新内容重新生成回复
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Edited Latest User Message (no reply after it) -> optional trigger AI reply */}
      {pendingLatestUserReplyPrompt && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-5 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-[#24445C] dark:text-zinc-100">
                消息已修改
              </h3>
              <button
                type="button"
                onClick={() => setPendingLatestUserReplyPrompt(null)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#4A6478] dark:text-zinc-300 leading-relaxed">
              原消息内容已替换保存，是否立即让 {resolvedAiRole.name} 根据修改后的内容重新回复？
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingLatestUserReplyPrompt(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 text-xs font-bold text-[#6F8798] dark:text-zinc-300"
              >
                仅保存
              </button>
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => {
                  const payload = pendingLatestUserReplyPrompt;
                  setPendingLatestUserReplyPrompt(null);
                  void handleRegenerateFromUserMessage(payload.messageId, payload.newText);
                }}
                className="px-4 py-2 rounded-xl bg-[#3182CE] hover:bg-[#2B6CB0] text-white text-xs font-bold transition"
              >
                立即回复
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Delete Middle AI Message -> "仅删除该条" vs "从此处截断" */}
      {pendingAiDeleteChoice && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-5 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-[#24445C] dark:text-zinc-100">
                删除中间 AI 回复
              </h3>
              <button
                type="button"
                onClick={() => setPendingAiDeleteChoice(null)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#4A6478] dark:text-zinc-300 leading-relaxed">
              该条回复后面还有后续剧情，请选择删除方式（均会同步回滚对应数值与记忆）：
            </p>
            <div className="space-y-2">
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => void handleDeleteAiSingleOnly(pendingAiDeleteChoice)}
                className="w-full py-2.5 px-4 rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50/70 dark:bg-rose-950/40 hover:bg-rose-100 text-xs font-bold text-[#9F1239] dark:text-rose-200 text-left space-y-0.5 transition"
              >
                <div>仅删除该条</div>
                <div className="text-[11px] font-normal opacity-80">
                  移除该条消息并撤销其产生的攻略值、厌恶值与临时记忆，保留其余消息
                </div>
              </button>
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => void handleTruncateFromAiMessage(pendingAiDeleteChoice)}
                className="w-full py-2.5 px-4 rounded-xl bg-[#9F1239] hover:bg-rose-800 text-white text-xs font-bold text-left space-y-0.5 transition"
              >
                <div>从此处截断</div>
                <div className="text-[11px] font-normal text-rose-100">
                  删除该条及之后的全部剧情，完整回滚至此节点前的状态
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Confirm Regenerate Middle AI Message */}
      {pendingMiddleRegenConfirm && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-5 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-[#24445C] dark:text-zinc-100">
                确认重新回复？
              </h3>
              <button
                type="button"
                onClick={() => setPendingMiddleRegenConfirm(null)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#4A6478] dark:text-zinc-300 leading-relaxed">
              该条 AI 回复后面已有后续剧情。重新回复会先回滚并清除该条及之后的剧情、攻略值/厌恶值变化和临时记忆，再用此前有效上下文重新生成，是否继续？
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingMiddleRegenConfirm(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 dark:border-zinc-700 text-xs font-bold text-[#6F8798] dark:text-zinc-300"
              >
                取消
              </button>
              <button
                type="button"
                disabled={isGenerating}
                onClick={() => void executeRegenerateAiMessage(pendingMiddleRegenConfirm)}
                className="px-4 py-2 rounded-xl bg-[#3182CE] hover:bg-[#2B6CB0] text-white text-xs font-bold transition"
              >
                回滚并重新回复
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Conquest Failed Modal (厌恶值 === 100) */}
      {showMissionFailedModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/65 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-sm bg-white dark:bg-zinc-900 rounded-3xl p-6 shadow-2xl border border-rose-200 dark:border-rose-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-[#9F1239] dark:text-rose-300 flex items-center gap-2">
                <XCircle className="w-5 h-5" /> 攻略失败
              </h3>
              <button
                type="button"
                onClick={() => setShowMissionFailedModal(false)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[#4A6478] dark:text-zinc-300 leading-relaxed">
              当前厌恶值已达到 100，已判定为「攻略失败」。攻略值将停止正常增加，也不会因对方或自己随口道歉而自动恢复。请选择下一步操作：
            </p>

            <div className="space-y-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setShowMissionFailedModal(false);
                  setShowPlotNodesModal(true);
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-[#3182CE] hover:bg-[#2B6CB0] text-white text-xs font-bold flex items-center justify-center gap-1.5 transition"
              >
                <BookmarkCheck className="w-4 h-4" /> 读取之前的剧情节点
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowMissionFailedModal(false);
                  void handleResetConquest('攻略失败后用户选择重新攻略');
                }}
                className="w-full py-2.5 px-4 rounded-xl bg-[#9F1239] hover:bg-rose-800 text-white text-xs font-bold transition"
              >
                重新攻略（重置数值为初始状态）
              </button>
              <button
                type="button"
                onClick={() => setShowMissionFailedModal(false)}
                className="w-full py-2 rounded-xl border border-slate-200 dark:border-zinc-700 text-xs font-bold text-[#6F8798] dark:text-zinc-300"
              >
                暂留当前页面
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Plot Nodes Checkpoint Picker Modal */}
      {showPlotNodesModal && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-md bg-white dark:bg-zinc-900 rounded-3xl p-5 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4 max-h-[82vh] flex flex-col">
            <div className="flex items-center justify-between shrink-0">
              <h3 className="text-sm font-extrabold text-[#24445C] dark:text-zinc-100 flex items-center gap-2">
                <BookmarkCheck className="w-4 h-4 text-[#3182CE]" /> 读取之前的剧情节点
              </h3>
              <button
                type="button"
                onClick={() => setShowPlotNodesModal(false)}
                className="w-7 h-7 rounded-full bg-slate-100 dark:bg-zinc-800 flex items-center justify-center text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[11px] text-[#6F8798] dark:text-zinc-400 shrink-0 leading-relaxed">
              选择任意历史节点后，将彻底删除该节点之后的剧情与临时记忆，并把攻略值、厌恶值、场景状态恢复到当时快照。
            </p>

            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {plotNodes.length === 0 ? (
                <div className="text-center py-8 text-xs text-[#6F8798]">暂无可读取的历史节点</div>
              ) : (
                plotNodes.map((node) => (
                  <div
                    key={node.messageId}
                    className="p-3 rounded-2xl bg-[#F6FBFF] dark:bg-zinc-950 border border-[#CFE8F7] dark:border-zinc-800 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-[#24445C] dark:text-zinc-100">
                        {node.label}
                      </span>
                      <span className="text-[10px] text-[#6F8798] dark:text-zinc-400 font-mono">
                        {new Date(node.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                    </div>
                    {session.conquestState?.enabled && (
                      <div className="flex items-center gap-2 text-[11px] font-bold">
                        <span className="text-[#2B6CB0] dark:text-sky-300">
                          攻略值 {node.strategyProgress}/100
                        </span>
                        <span className="text-slate-300 dark:text-zinc-600">｜</span>
                        <span className="text-[#9F1239] dark:text-rose-300">
                          厌恶值 {node.disgust}/100
                        </span>
                        <span className="text-[10px] text-[#6F8798] font-normal truncate">
                          · {node.location}
                        </span>
                      </div>
                    )}
                    <p className="text-[11px] text-[#4A6478] dark:text-zinc-300 line-clamp-2">
                      {node.previewText}
                    </p>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={isGenerating}
                        onClick={() => void handleRestorePlotNode(node.messageIndex)}
                        className="px-3 py-1.5 rounded-xl bg-[#3182CE] hover:bg-[#2B6CB0] text-white text-[11px] font-bold transition"
                      >
                        读取此节点
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Role Card Modal */}
      {showRoleCard && (
        <div className="fixed inset-0 z-60 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fadeIn">
          <div className="w-full max-w-md bg-white dark:bg-zinc-900 rounded-3xl p-6 shadow-2xl border border-[#CFE8F7] dark:border-zinc-800 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-extrabold text-[#24445C] dark:text-zinc-100 flex items-center gap-2">
                <Shield className="w-5 h-5 text-[#3182CE]" /> 双人角色设定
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
              </div>

              <div className="p-4 rounded-2xl bg-[#F6FBFF] dark:bg-zinc-950 border border-[#CFE8F7] dark:border-zinc-800 space-y-1.5">
                <div className="text-xs font-bold text-[#2B6CB0] dark:text-sky-400 uppercase tracking-wider">
                  {aiChar?.name} 的剧场角色：{resolvedAiRole.name}
                </div>
                <div className="text-xs text-[#24445C] dark:text-zinc-300">
                  <strong>身份：</strong>
                  {resolvedAiRole.identity}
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

            {memoirFailed ? (
              <div className="p-4 rounded-2xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 text-xs text-amber-800 dark:text-amber-200 space-y-2.5">
                <div className="font-bold flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>总结生成失败，但完整剧情存档已保留</span>
                </div>
                <p className="leading-relaxed opacity-90">{memoirError || '请检查网络或模型接口后重试生成。'}</p>
                <button
                  type="button"
                  disabled={isGenerating}
                  onClick={() => void handleEndGame()}
                  className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold flex items-center gap-1.5 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isGenerating ? 'animate-spin' : ''}`} />
                  <span>重试生成总结</span>
                </button>
              </div>
            ) : (
              <div className="p-4 rounded-2xl bg-[#F6FBFF] dark:bg-zinc-950 border border-[#CFE8F7] dark:border-zinc-800 text-xs sm:text-sm text-[#24445C] dark:text-zinc-200 leading-relaxed italic space-y-2 max-h-60 overflow-y-auto">
                <p>“{memoirSummary}”</p>
              </div>
            )}

            <div className="flex items-center gap-3 pt-1">
              <label className="flex items-center gap-2 text-xs text-[#24445C] dark:text-zinc-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={saveToMemory}
                  onChange={(e) => setSaveToMemory(e.target.checked)}
                  className="w-4 h-4 rounded text-[#3182CE] focus:ring-[#3182CE]"
                />
                同时将完整虚构共游总结沉淀至「{aiChar?.name}」记忆库（与现实隔离）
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
                onClick={() => void handleConfirmEnd()}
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
