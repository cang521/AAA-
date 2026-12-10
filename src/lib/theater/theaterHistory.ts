import type {
  AiCharacter,
  TheaterConquestStats,
  TheaterConquestState,
  TheaterMessage,
  TheaterSession,
  TheaterStateSnapshot,
  TheaterTempMemoryItem,
} from '../../types';
import {
  CONQUEST_STAT_FIELDS,
  clampConquestStat,
  normalizeConquestState,
  normalizeConquestStats,
} from './theaterConquest';

export function cloneConquestState(c?: TheaterConquestState): TheaterConquestState | undefined {
  const norm = normalizeConquestState(c);
  if (!norm) return undefined;
  return {
    ...norm,
    initialStats: { ...norm.initialStats },
    stats: { ...norm.stats },
    preTurnStatsSnapshot: norm.preTurnStatsSnapshot ? { ...norm.preTurnStatsSnapshot } : null,
    logs: norm.logs.map((l) => ({
      ...l,
      beforeStats: l.beforeStats ? { ...l.beforeStats } : undefined,
      afterStats: l.afterStats ? { ...l.afterStats } : undefined,
    })),
  };
}

export function captureSessionSnapshot(session: TheaterSession): TheaterStateSnapshot {
  return {
    currentLocation: session.currentLocation,
    currentTime: session.currentTime,
    chapter: session.chapter,
    intimacy: session.intimacy,
    conquestState: cloneConquestState(session.conquestState),
    tempMemories: Array.isArray(session.tempMemories)
      ? session.tempMemories.map((m) => ({ ...m }))
      : [],
  };
}

export function applySnapshotToSession(
  session: TheaterSession,
  snapshot: TheaterStateSnapshot
): TheaterSession {
  return {
    ...session,
    currentLocation: snapshot.currentLocation || session.currentLocation,
    currentTime: snapshot.currentTime || session.currentTime,
    chapter: snapshot.chapter || session.chapter,
    intimacy:
      typeof snapshot.intimacy === 'number'
        ? Math.max(0, Math.min(100, Math.round(snapshot.intimacy)))
        : session.intimacy,
    conquestState:
      snapshot.conquestState !== undefined
        ? cloneConquestState(snapshot.conquestState)
        : session.conquestState,
    tempMemories: Array.isArray(snapshot.tempMemories)
      ? snapshot.tempMemories.map((m) => ({ ...m }))
      : [],
  };
}

/**
 * If an ended memoir was synced from THIS theater session to `phone_ai_characters`,
 * remove only that exact entry upon rollback/truncation, without touching any other memories.
 */
export function removeSyncedTheaterMemoirIfNeeded(session: TheaterSession): void {
  if (!session.memoirSyncedText) return;
  const targetAiId = session.selectedAiId || session.characterId;
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem('phone_ai_characters');
    if (!raw) return;
    const chars: AiCharacter[] = JSON.parse(raw);
    if (!Array.isArray(chars)) return;
    const idx = chars.findIndex((c) => c.id === targetAiId);
    if (idx >= 0 && Array.isArray(chars[idx].memories)) {
      const nextMemories = chars[idx].memories.filter((m) => m !== session.memoirSyncedText);
      if (nextMemories.length !== chars[idx].memories.length) {
        chars[idx].memories = nextMemories;
        localStorage.setItem('phone_ai_characters', JSON.stringify(chars));
      }
    }
  } catch (e) {
    console.warn('Failed to rollback synced theater memoir:', e);
  }
}

function subtractConquestDelta(
  stats: TheaterConquestStats,
  delta?: Partial<TheaterConquestStats>
): TheaterConquestStats {
  if (!delta) return { ...stats };
  const next = { ...stats };
  for (const f of CONQUEST_STAT_FIELDS) {
    const d = delta[f.key];
    if (typeof d === 'number' && Number.isFinite(d) && d !== 0) {
      next[f.key] = clampConquestStat(next[f.key] - d);
    }
  }
  return next;
}

function adjustSnapshotByRemovedDelta(
  snap: TheaterStateSnapshot | undefined,
  removedMsg: TheaterMessage
): TheaterStateSnapshot | undefined {
  if (!snap) return undefined;
  const delta = removedMsg.stateDelta;
  if (!delta) return snap;

  const nextIntimacy =
    typeof delta.intimacyDelta === 'number'
      ? Math.max(0, Math.min(100, Math.round(snap.intimacy - delta.intimacyDelta)))
      : snap.intimacy;

  let nextConquest = cloneConquestState(snap.conquestState);
  if (nextConquest) {
    const nextStats = subtractConquestDelta(nextConquest.stats, delta.conquestDelta);
    const filteredLogs = (nextConquest.logs || []).filter((l) => l.messageId !== removedMsg.id);
    nextConquest = {
      ...nextConquest,
      stats: nextStats,
      logs: filteredLogs,
      missionCompleted:
        nextStats.strategyProgress >= 100 ||
        filteredLogs.some((l) => l.source === 'mission_completed'),
      missionFailed:
        nextStats.disgust >= 100 || filteredLogs.some((l) => l.source === 'mission_failed'),
    };
  }

  const nextTempMemories = Array.isArray(snap.tempMemories)
    ? snap.tempMemories.filter((tm) => tm.messageId !== removedMsg.id)
    : snap.tempMemories;

  return {
    ...snap,
    intimacy: nextIntimacy,
    conquestState: nextConquest,
    tempMemories: nextTempMemories,
  };
}

/**
 * Truncate session.messages to `keepCount` and accurately roll back ALL affected states:
 * - 攻略值 / 厌恶值 / 好感 / 信任 / 戒备 & conquest logs
 * - location / time / chapter / intimacy
 * - session temporary memories (`tempMemories`)
 * - any memoir synced from this session
 */
export function truncateAndRollbackSession(
  session: TheaterSession,
  keepCount: number
): TheaterSession {
  const safeKeepCount = Math.max(0, Math.min(keepCount, session.messages.length));
  const keptMessages = session.messages.slice(0, safeKeepCount);
  const removedMessages = session.messages.slice(safeKeepCount);

  if (removedMessages.length === 0) {
    return session;
  }

  removeSyncedTheaterMemoirIfNeeded(session);
  const removedIds = new Set(removedMessages.map((m) => m.id));

  // Preferred exact rollback: use `stateBefore` from the earliest removed message that carries it
  const firstSnapshotBeforeRemoved = removedMessages.find((m) => m.stateBefore)?.stateBefore;
  // Secondary exact rollback: use `stateAfter` of the last surviving message
  const lastKeptAfter = [...keptMessages].reverse().find((m) => m.stateAfter)?.stateAfter;
  // Tertiary fallback: initialBaselineSnapshot when truncating down to 0
  const fallbackSnap =
    firstSnapshotBeforeRemoved ||
    lastKeptAfter ||
    (keptMessages.length <= 1 ? session.initialBaselineSnapshot : undefined);

  let nextSession: TheaterSession = {
    ...session,
    messages: keptMessages,
    memoirSummary: undefined,
    memoirSyncedText: undefined,
    status: session.status === 'ended' ? 'playing' : session.status,
    lastError: undefined,
    updatedAt: Date.now(),
  };

  if (fallbackSnap) {
    nextSession = applySnapshotToSession(nextSession, fallbackSnap);
    // Ensure no leftover tempMemories or conquest logs tied to removed messages remain
    nextSession.tempMemories = (nextSession.tempMemories || []).filter(
      (tm) => !removedIds.has(tm.messageId)
    );
    if (nextSession.conquestState?.enabled) {
      const cleanedLogs = (nextSession.conquestState.logs || []).filter(
        (log) => !log.messageId || !removedIds.has(log.messageId)
      );
      const stats = normalizeConquestStats(
        nextSession.conquestState.stats,
        nextSession.conquestState.initialStats
      );
      nextSession.conquestState = {
        ...nextSession.conquestState,
        preTurnStatsSnapshot: null,
        preTurnMissionCompleted: undefined,
        preTurnMissionCompletedAt: undefined,
        preTurnMissionFailed: undefined,
        preTurnMissionFailedAt: undefined,
        missionCompleted:
          stats.strategyProgress >= 100 ||
          cleanedLogs.some((l) => l.source === 'mission_completed'),
        missionFailed:
          stats.disgust >= 100 || cleanedLogs.some((l) => l.source === 'mission_failed'),
        logs: cleanedLogs,
      };
    }
    return nextSession;
  }

  // Legacy reconstruction fallback if messages lacked snapshots
  let intimacy = session.intimacy;
  let conquest = cloneConquestState(session.conquestState);
  let currentLocation = session.currentLocation;
  let currentTime = session.currentTime;
  let chapter = session.chapter;

  // Reverse deltas in reverse chronological order
  for (let i = removedMessages.length - 1; i >= 0; i--) {
    const rm = removedMessages[i];
    const delta = rm.stateDelta;
    if (delta) {
      if (typeof delta.intimacyDelta === 'number') {
        intimacy = Math.max(0, Math.min(100, intimacy - delta.intimacyDelta));
      }
      if (delta.locationDelta?.before) currentLocation = delta.locationDelta.before;
      if (delta.timeDelta?.before) currentTime = delta.timeDelta.before;
      if (delta.chapterDelta?.before) chapter = delta.chapterDelta.before;
      if (conquest && delta.conquestDelta) {
        conquest.stats = subtractConquestDelta(conquest.stats, delta.conquestDelta);
      }
      if (conquest && typeof delta.strategyBefore === 'string') {
        conquest.currentStrategy = delta.strategyBefore;
      }
    }
  }

  const nextTempMemories: TheaterTempMemoryItem[] = (session.tempMemories || []).filter(
    (tm) => !removedIds.has(tm.messageId)
  );

  if (conquest) {
    const cleanedLogs = (conquest.logs || []).filter(
      (log) => !log.messageId || !removedIds.has(log.messageId)
    );
    conquest = {
      ...conquest,
      preTurnStatsSnapshot: null,
      preTurnMissionCompleted: undefined,
      preTurnMissionCompletedAt: undefined,
      preTurnMissionFailed: undefined,
      preTurnMissionFailedAt: undefined,
      missionCompleted:
        conquest.stats.strategyProgress >= 100 ||
        cleanedLogs.some((l) => l.source === 'mission_completed'),
      missionFailed:
        conquest.stats.disgust >= 100 || cleanedLogs.some((l) => l.source === 'mission_failed'),
      logs: cleanedLogs,
    };
  }

  return {
    ...nextSession,
    currentLocation,
    currentTime,
    chapter,
    intimacy,
    conquestState: conquest,
    tempMemories: nextTempMemories,
  };
}

/**
 * Remove ONE specific AI message ("仅删除该条") and subtract/roll back only the state changes,
 * logs, and temporary memories tied to that specific message.
 */
export function removeSingleAiMessageAndRollback(
  session: TheaterSession,
  targetMessageId: string
): TheaterSession {
  const idx = session.messages.findIndex((m) => m.id === targetMessageId);
  if (idx < 0) return session;

  // If it's the last message, full tail rollback is identical and exact
  if (idx === session.messages.length - 1) {
    return truncateAndRollbackSession(session, idx);
  }

  const targetMsg = session.messages[idx];
  const delta = targetMsg.stateDelta;
  const remainingBefore = session.messages.slice(0, idx);
  const remainingAfter = session.messages
    .slice(idx + 1)
    .map((m) => ({
      ...m,
      stateBefore: adjustSnapshotByRemovedDelta(m.stateBefore, targetMsg),
      stateAfter: adjustSnapshotByRemovedDelta(m.stateAfter, targetMsg),
    }));

  const nextMessages = [...remainingBefore, ...remainingAfter];
  const nextTempMemories = (session.tempMemories || []).filter(
    (tm) => tm.messageId !== targetMessageId
  );

  let nextIntimacy = session.intimacy;
  if (typeof delta?.intimacyDelta === 'number') {
    nextIntimacy = Math.max(0, Math.min(100, Math.round(nextIntimacy - delta.intimacyDelta)));
  }

  let nextLocation = session.currentLocation;
  if (delta?.locationDelta && !remainingAfter.some((m) => Boolean(m.stateDelta?.locationDelta))) {
    nextLocation = delta.locationDelta.before || nextLocation;
  }

  let nextTime = session.currentTime;
  if (delta?.timeDelta && !remainingAfter.some((m) => Boolean(m.stateDelta?.timeDelta))) {
    nextTime = delta.timeDelta.before || nextTime;
  }

  let nextChapter = session.chapter;
  if (delta?.chapterDelta && !remainingAfter.some((m) => Boolean(m.stateDelta?.chapterDelta))) {
    nextChapter = delta.chapterDelta.before || nextChapter;
  }

  let nextConquest = cloneConquestState(session.conquestState);
  if (nextConquest) {
    const nextStats = subtractConquestDelta(nextConquest.stats, delta?.conquestDelta);
    const cleanedLogs = (nextConquest.logs || []).filter(
      (log) => log.messageId !== targetMessageId
    );
    const hasRemainingComplete = cleanedLogs.some((l) => l.source === 'mission_completed');
    const hasRemainingFail = cleanedLogs.some((l) => l.source === 'mission_failed');
    const nextCompleted =
      nextStats.strategyProgress >= 100 ||
      (nextConquest.missionCompleted && !delta?.missionCompletedTriggered && hasRemainingComplete);
    const nextFailed =
      nextStats.disgust >= 100 ||
      (Boolean(nextConquest.missionFailed) && !delta?.missionFailedTriggered && hasRemainingFail);

    const hasSubsequentStrategy = remainingAfter.some((m) =>
      Boolean(m.stateDelta?.strategyAfter)
    );
    const nextStrategy =
      !hasSubsequentStrategy && typeof delta?.strategyBefore === 'string'
        ? delta.strategyBefore
        : nextConquest.currentStrategy;

    nextConquest = {
      ...nextConquest,
      stats: nextStats,
      currentStrategy: nextStrategy,
      preTurnStatsSnapshot: null,
      preTurnMissionCompleted: undefined,
      preTurnMissionCompletedAt: undefined,
      preTurnMissionFailed: undefined,
      preTurnMissionFailedAt: undefined,
      missionCompleted: nextCompleted,
      missionCompletedAt: nextCompleted ? nextConquest.missionCompletedAt : undefined,
      missionFailed: nextFailed,
      missionFailedAt: nextFailed ? nextConquest.missionFailedAt : undefined,
      logs: cleanedLogs,
    };
  }

  return {
    ...session,
    messages: nextMessages,
    currentLocation: nextLocation,
    currentTime: nextTime,
    chapter: nextChapter,
    intimacy: nextIntimacy,
    conquestState: nextConquest,
    tempMemories: nextTempMemories,
    lastError: undefined,
    updatedAt: Date.now(),
  };
}

export interface TheaterPlotCheckpoint {
  messageIndex: number;
  messageId: string;
  label: string;
  previewText: string;
  timestamp: number;
  strategyProgress: number;
  disgust: number;
  location: string;
  isSafe: boolean;
}

/**
 * List restorable plot checkpoints for "读取之前的剧情节点" (especially on Conquest Failure).
 */
export function getAvailablePlotNodes(session: TheaterSession): TheaterPlotCheckpoint[] {
  const nodes: TheaterPlotCheckpoint[] = [];
  const messages = session.messages || [];

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i];
    if (msg.sender !== 'ai' && i !== 0) continue;

    const snap =
      msg.stateAfter ||
      (i === 0 ? session.initialBaselineSnapshot : undefined);

    const strategyProgress =
      snap?.conquestState?.stats?.strategyProgress ??
      (i === 0 ? session.conquestState?.initialStats?.strategyProgress ?? 0 : 0);
    const disgust =
      snap?.conquestState?.stats?.disgust ??
      (i === 0 ? session.conquestState?.initialStats?.disgust ?? 0 : 0);
    const location = snap?.currentLocation || session.currentLocation;

    nodes.push({
      messageIndex: i,
      messageId: msg.id,
      label: i === 0 ? '开局节点（初始状态）' : `第 ${i} 幕剧情节点`,
      previewText: msg.text.replace(/\s+/g, ' ').slice(0, 60),
      timestamp: msg.timestamp,
      strategyProgress,
      disgust,
      location,
      isSafe: disgust < 100,
    });
  }

  return nodes.reverse();
}

/**
 * Restore the session back to the state immediately AFTER `messageIndex` (keeping 0..messageIndex).
 */
export function restoreSessionToPlotNode(
  session: TheaterSession,
  messageIndex: number
): TheaterSession {
  return truncateAndRollbackSession(session, messageIndex + 1);
}
