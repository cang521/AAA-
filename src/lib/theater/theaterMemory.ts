/**
 * theaterMemory.ts
 *
 * Single authoritative Theater memory, layered long-plot context, full-history summary digest,
 * per-AI isolated retrieval, reality-vs-fiction tagging, and idempotent post-ending WeChat transition.
 */

import type {
  AiCharacter,
  ChatMessage,
  TheaterLayeredMemory,
  TheaterLayeredMemorySegment,
  TheaterMessage,
  TheaterSession,
} from '../../types';
import { loadTheaterSessionsFromDb } from './theaterDb';
import { saveChatMessage, getRecentChatMessages } from '../chatDb';
import { aiCapabilityGuard } from '../agent/AiCapabilityGuard';
import { permissionManager } from '../agent/PermissionManager';
import { apiFetch, ensureBackendReady } from '../localBackend';
import { getApiConfigForEngine } from '../apiConfigStore';

export const THEATER_ENDING_REPLY_LEDGER_KEY = 'theater_ending_reply_sent_v1';

export interface TheaterMemorySearchHit {
  sessionId: string;
  characterId: string;
  title: string;
  status: TheaterSession['status'];
  sourceType: 'theater';
  realityScope: 'fictional_story';
  sharedActivity: true;
  matchedBy: Array<'title' | 'date' | 'story_time' | 'role' | 'dialogue' | 'summary'>;
  excerpt: string;
  relevanceScore: number;
  realTimestamp: number;
  storyTime: string;
  storyLocation: string;
}

export interface LayeredTheaterContextResult {
  formattedPrompt: string;
  stats: {
    totalMessages: number;
    recentWindowCount: number;
    olderMessageCount: number;
    olderKeywordHitCount: number;
    segmentCount: number;
    keyEventCount: number;
    foreshadowingCount: number;
    estimatedChars: number;
  };
}

function getEffectiveAiId(session: TheaterSession): string {
  return session.selectedAiId || session.characterId || '';
}

function getSessionRoleNames(session: TheaterSession): { userName: string; aiName: string } {
  const userName = session.resolvedUserRole?.name || session.userRole?.name || '用户';
  const aiName = session.resolvedAiRole?.name || session.aiRole?.name || '角色';
  return { userName, aiName };
}

export function formatRealDateShort(ts?: number): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return '未知日期';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatRealDateTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts) || ts <= 0) return '未知时间';
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}月${day}日 ${hh}:${mm}`;
}

function extractKeywords(text: string): string[] {
  const raw = (text || '')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, ' ')
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2);
  const expanded = new Set<string>(raw);
  // Add 2-char Chinese bigrams for better recall on unspaced queries
  for (const w of raw) {
    if (/^[\u4e00-\u9fa5]{4,}$/.test(w)) {
      for (let i = 0; i <= w.length - 2; i += 2) {
        expanded.add(w.slice(i, i + 2));
      }
    }
  }
  return Array.from(expanded).slice(0, 18);
}

function formatMessageSingleLine(m: TheaterMessage, userName: string, aiName: string): string {
  const speaker = m.sender === 'user' ? userName : m.sender === 'ai' ? aiName : '【系统】';
  const body = (m.text || '').replace(/\s+/g, ' ').trim();
  const storyPart = m.storyTime || m.storyLocation
    ? `[剧内:${m.storyTime || ''}${m.storyLocation ? `·${m.storyLocation}` : ''}]`
    : '';
  return `${speaker}${storyPart}: ${body}`;
}

/**
 * Check if a message is a key plot event / turning point worth retaining in long-plot memory.
 */
function isKeyPlotMessage(m: TheaterMessage): boolean {
  if (m.sender === 'system' || m.sender === 'narrator') return true;
  if (m.stateDelta) {
    const d = m.stateDelta;
    if (
      d.chapterDelta ||
      d.locationDelta ||
      d.missionCompletedTriggered ||
      d.missionFailedTriggered ||
      (typeof d.intimacyDelta === 'number' && Math.abs(d.intimacyDelta) >= 2)
    ) {
      return true;
    }
  }
  const text = m.text || '';
  return /(答应|承诺|约定|秘密|钥匙|信物|真相|背叛|表白|决定|发誓|记得|密码|线索|命运判定|达成|失败)/.test(text);
}

/**
 * Build deterministic segmented layered memory across older messages (safe for 500+ messages).
 */
export function buildLayeredMemoryFromSession(
  session: TheaterSession,
  recentWindowSize = 24
): TheaterLayeredMemory {
  const messages = session.messages || [];
  const { userName, aiName } = getSessionRoleNames(session);
  const cutoff = Math.max(0, messages.length - recentWindowSize);
  const older = messages.slice(0, cutoff);

  const segmentSize = 25;
  const segments: TheaterLayeredMemorySegment[] = [];
  for (let i = 0; i < older.length; i += segmentSize) {
    const chunk = older.slice(i, i + segmentSize);
    if (chunk.length === 0) continue;
    const first = chunk[0];
    const last = chunk[chunk.length - 1];
    const keyMsgs = chunk.filter(isKeyPlotMessage).slice(0, 3);
    const chosen = keyMsgs.length > 0 ? keyMsgs : [first, last];
    const snippets = chosen
      .map((m) => formatMessageSingleLine(m, userName, aiName).slice(0, 90))
      .join('；');
    segments.push({
      id: `seg_${i}_${i + chunk.length - 1}`,
      startIndex: i,
      endIndex: i + chunk.length - 1,
      realDateRange: `${formatRealDateShort(first.timestamp)}~${formatRealDateShort(last.timestamp)}`,
      storyTimeRange: `${first.storyTime || session.currentTime}~${last.storyTime || session.currentTime}`,
      summary: snippets,
      keyMessageIds: chosen.map((m) => m.id),
    });
  }

  const keyEvents: string[] = [];
  for (const m of older) {
    if (isKeyPlotMessage(m)) {
      keyEvents.push(formatMessageSingleLine(m, userName, aiName).slice(0, 110));
    }
  }

  const foreshadowing: string[] = [];
  for (const t of session.tasks || []) {
    if (!t.completed && t.text) foreshadowing.push(`未完成目标：${t.text}`);
  }
  for (const item of session.inventory || []) {
    if (item.name) {
      foreshadowing.push(`物品/线索：${item.name}${item.count > 1 ? `x${item.count}` : ''}${item.description ? `（${item.description}）` : ''}`);
    }
  }
  for (const tm of session.tempMemories || []) {
    if (tm.summary) foreshadowing.push(`记忆锚点：${tm.summary}`);
  }

  return {
    version: 1,
    updatedAt: Date.now(),
    messageCountAtBuild: messages.length,
    segments,
    keyEvents: keyEvents.slice(-20),
    foreshadowing: foreshadowing.slice(-16),
  };
}

/**
 * Invalidate stale derived memory snapshots after message truncation, deletion, or rollback.
 */
export function invalidateTheaterDerivedMemory(session: TheaterSession): TheaterSession {
  return {
    ...session,
    layeredMemory: undefined,
  };
}

/**
 * Build the 6-layer long-plot context sent to the Theater model.
 * Eliminates the fixed `slice(-60)` ceiling by combining:
 * 1) Current state & worldview
 * 2) Unresolved foreshadowing / tasks / items
 * 3) Segmented history summary (from older turns)
 * 4) Key plot events & choices
 * 5) Keyword recall across ALL earlier original messages (60+ turns ago!)
 * 6) Recent continuous verbatim window with dual timestamps
 */
export function buildLayeredTheaterContext(
  session: TheaterSession,
  currentUserText: string,
  options?: {
    recentWindowSize?: number;
    maxBudgetChars?: number;
  }
): LayeredTheaterContextResult {
  const messages = session.messages || [];
  const { userName, aiName } = getSessionRoleNames(session);
  const recentWindowSize = Math.max(12, Math.min(40, options?.recentWindowSize ?? 28));
  const maxBudgetChars = options?.maxBudgetChars ?? 16000;

  const cutoff = Math.max(0, messages.length - recentWindowSize);
  const olderMessages = messages.slice(0, cutoff);
  const recentMessages = messages.slice(cutoff);

  const layered =
    session.layeredMemory && session.layeredMemory.messageCountAtBuild === messages.length
      ? session.layeredMemory
      : buildLayeredMemoryFromSession(session, recentWindowSize);

  const keywords = extractKeywords(currentUserText);
  const olderKeywordHits: Array<{ idx: number; msg: TheaterMessage; score: number }> = [];
  if (keywords.length > 0 && olderMessages.length > 0) {
    for (let i = 0; i < olderMessages.length; i++) {
      const m = olderMessages[i];
      if (!m.text) continue;
      let score = 0;
      for (const kw of keywords) {
        if (m.text.includes(kw)) score += 1;
      }
      if (score > 0) {
        olderKeywordHits.push({ idx: i, msg: m, score });
      }
    }
    olderKeywordHits.sort((a, b) => b.score - a.score || b.idx - a.idx);
  }
  const topHits = olderKeywordHits.slice(0, 8).sort((a, b) => a.idx - b.idx);

  const sections: string[] = [];

  if (layered.foreshadowing.length > 0) {
    sections.push(`【未完伏笔/物品/目标】\n${layered.foreshadowing.map((x) => `- ${x}`).join('\n')}`);
  }

  if (layered.segments.length > 0) {
    const segBudget = Math.max(1200, Math.floor(maxBudgetChars * 0.22));
    const segLines: string[] = [];
    let used = 0;
    for (const seg of layered.segments) {
      const line = `- 第${seg.startIndex + 1}~${seg.endIndex + 1}条 (${seg.storyTimeRange}): ${seg.summary}`;
      if (used + line.length > segBudget && segLines.length >= 2) break;
      segLines.push(line);
      used += line.length;
    }
    sections.push(`【早期分段剧情摘要（共覆盖${olderMessages.length}条更早记录）】\n${segLines.join('\n')}`);
  }

  if (layered.keyEvents.length > 0) {
    sections.push(`【关键转折与选择】\n${layered.keyEvents.slice(-10).map((e) => `- ${e}`).join('\n')}`);
  }

  if (topHits.length > 0) {
    const hitLines = topHits.map((h) => {
      const m = h.msg;
      return `- [第${h.idx + 1}条·真实${formatRealDateShort(m.timestamp)}] ${formatMessageSingleLine(m, userName, aiName)}`;
    });
    sections.push(`【早期原文关键词召回（突破最近60条限制）】\n${hitLines.join('\n')}`);
  }

  const recentLines = recentMessages.map((m, idx) => {
    const realNum = cutoff + idx + 1;
    const roleName = m.sender === 'user' ? userName : m.sender === 'ai' ? aiName : '【系统/命运】';
    const unifiedBody =
      m.action && !m.text.includes(m.action)
        ? `（${m.action.replace(/^[（\(]+|[）\)]+$/g, '')}） ${m.text}`
        : m.text;
    const thoughtsPart = m.sender === 'ai' && m.thoughts ? ` [隐秘心声: ${m.thoughts}]` : '';
    const timeTag = `[真实:${formatRealDateTime(m.timestamp)}${m.storyTime ? ` | 剧内:${m.storyTime}` : ''}${m.storyLocation ? `·${m.storyLocation}` : ''}]`;
    return `${realNum}. ${timeTag} ${roleName}: ${unifiedBody}${thoughtsPart}`;
  });
  sections.push(`【近期连续对话（最近${recentMessages.length}条，总消息${messages.length}条）】\n${recentLines.join('\n')}`);

  const formattedPrompt = sections.join('\n\n');
  return {
    formattedPrompt,
    stats: {
      totalMessages: messages.length,
      recentWindowCount: recentMessages.length,
      olderMessageCount: olderMessages.length,
      olderKeywordHitCount: topHits.length,
      segmentCount: layered.segments.length,
      keyEventCount: layered.keyEvents.length,
      foreshadowingCount: layered.foreshadowing.length,
      estimatedChars: formattedPrompt.length,
    },
  };
}

/**
 * Build a complete full-history digest for generating the ending memoir summary.
 * Eliminates the old `slice(-25)` truncation so 500+ message theaters accurately summarize early/middle/late acts.
 */
export function buildFullTheaterSummaryDigest(session: TheaterSession): string {
  const messages = session.messages || [];
  const { userName, aiName } = getSessionRoleNames(session);
  if (messages.length === 0) return '（暂无对话记录）';

  const startReal = formatRealDateShort(messages[0]?.timestamp || session.createdAt);
  const endReal = formatRealDateShort(messages[messages.length - 1]?.timestamp || session.updatedAt);

  const lines: string[] = [];
  lines.push(`真实游玩时间：${startReal} 至 ${endReal}（共 ${messages.length} 条记录）`);
  lines.push(`剧本时间跨度：${session.initialScene} → ${session.currentTime} · ${session.currentLocation}`);

  // 1) Opening act (first 6 messages)
  const opening = messages.slice(0, 6);
  lines.push('\n[开篇阶段]');
  opening.forEach((m, i) => {
    lines.push(`${i + 1}. ${formatMessageSingleLine(m, userName, aiName).slice(0, 140)}`);
  });

  // 2) Full middle timeline segmented highlights (covering even 500+ message stories)
  const middleStart = 6;
  const middleEnd = Math.max(middleStart, messages.length - 12);
  if (middleEnd > middleStart) {
    const middle = messages.slice(middleStart, middleEnd);
    const keyMiddle = middle.filter(isKeyPlotMessage);
    const maxSegments = 12;
    const step = Math.max(1, Math.floor(middle.length / maxSegments));
    lines.push(`\n[中段全流程脉络（覆盖第${middleStart + 1}~${middleEnd}条）]`);
    const picked = new Set<number>();
    for (let i = 0; i < middle.length; i += step) {
      picked.add(i);
      const m = middle[i];
      lines.push(`${middleStart + i + 1}. ${formatMessageSingleLine(m, userName, aiName).slice(0, 120)}`);
    }
    if (keyMiddle.length > 0) {
      lines.push('\n[关键转折与名场面]');
      keyMiddle.slice(0, 12).forEach((m) => {
        const idx = messages.indexOf(m);
        if (!picked.has(idx - middleStart)) {
          lines.push(`${idx + 1}. ${formatMessageSingleLine(m, userName, aiName).slice(0, 140)}`);
        }
      });
    }
  }

  // 3) Ending act (last 12 messages)
  const tailStart = Math.max(opening.length, messages.length - 12);
  if (tailStart < messages.length) {
    lines.push('\n[收尾与结局阶段]');
    messages.slice(tailStart).forEach((m, i) => {
      lines.push(`${tailStart + i + 1}. ${formatMessageSingleLine(m, userName, aiName).slice(0, 140)}`);
    });
  }

  if (session.tasks && session.tasks.length > 0) {
    lines.push('\n[目标完成情况]');
    session.tasks.forEach((t) => {
      lines.push(`- ${t.completed ? '已完成' : '未完成'}：${t.text}`);
    });
  }

  return lines.join('\n');
}

function parseDateQueryHint(query: string, nowMs: number): { dateStrings: string[]; rawLabel?: string } {
  const dates: string[] = [];
  if (/今天/.test(query)) {
    dates.push(formatRealDateShort(nowMs));
    return { dateStrings: dates, rawLabel: '今天' };
  }
  if (/昨天/.test(query)) {
    dates.push(formatRealDateShort(nowMs - 24 * 3600 * 1000));
    return { dateStrings: dates, rawLabel: '昨天' };
  }
  if (/前天/.test(query)) {
    dates.push(formatRealDateShort(nowMs - 2 * 24 * 3600 * 1000));
    return { dateStrings: dates, rawLabel: '前天' };
  }
  const isoMatch = query.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    dates.push(`${isoMatch[1]}-${isoMatch[2].padStart(2, '0')}-${isoMatch[3].padStart(2, '0')}`);
    return { dateStrings: dates, rawLabel: isoMatch[0] };
  }
  const cnMatch = query.match(/(\d{1,2})月(\d{1,2})[日号]/);
  if (cnMatch) {
    const m = cnMatch[1].padStart(2, '0');
    const d = cnMatch[2].padStart(2, '0');
    dates.push(`-${m}-${d}`);
    return { dateStrings: dates, rawLabel: cnMatch[0] };
  }
  return { dateStrings: [] };
}

/**
 * Search ALL Theater sessions belonging strictly to `characterId` (playing, paused, ended).
 * Respects `allowAiMemoryAccess !== false` and tags every result as `fictional_story`.
 */
export function searchTheaterSessionsList(
  sessions: TheaterSession[],
  characterId: string,
  query: string,
  options?: {
    forceHistoryIntent?: boolean;
    nowMs?: number;
    maxResults?: number;
  }
): TheaterMemorySearchHit[] {
  if (!characterId || !Array.isArray(sessions) || sessions.length === 0) return [];
  const trimmed = (query || '').trim();
  const nowMs = options?.nowMs ?? Date.now();
  const maxResults = options?.maxResults ?? 6;
  const keywords = extractKeywords(trimmed);
  const theaterIntent = /(剧场|小剧场|剧本|演绎|剧情|结局|玩过|共同演|扮演|角色扮演)/.test(trimmed);
  const dateHint = parseDateQueryHint(trimmed, nowMs);

  const scoped = sessions.filter(
    (s) => s && getEffectiveAiId(s) === characterId && s.allowAiMemoryAccess !== false
  );

  const hits: TheaterMemorySearchHit[] = [];

  for (const s of scoped) {
    const matchedBy = new Set<TheaterMemorySearchHit['matchedBy'][number]>();
    let score = 0;
    const { userName, aiName } = getSessionRoleNames(s);

    // Match title / worldview / chapter
    if (trimmed && s.title && (trimmed.includes(s.title) || keywords.some((kw) => s.title.includes(kw)))) {
      matchedBy.add('title');
      score += 1.2;
    }

    // Match roles
    if (
      keywords.some(
        (kw) =>
          userName.includes(kw) ||
          aiName.includes(kw) ||
          (s.resolvedAiRole?.identity || '').includes(kw) ||
          (s.resolvedUserRole?.identity || '').includes(kw)
      )
    ) {
      matchedBy.add('role');
      score += 0.9;
    }

    // Match real dates
    const realDateSet = new Set<string>([
      formatRealDateShort(s.createdAt),
      formatRealDateShort(s.updatedAt),
    ]);
    if (s.endedAt) realDateSet.add(formatRealDateShort(s.endedAt));
    for (const m of s.messages || []) {
      realDateSet.add(formatRealDateShort(m.timestamp));
    }
    const dateMatched = dateHint.dateStrings.some((hint) =>
      Array.from(realDateSet).some((rd) => (hint.startsWith('-') ? rd.endsWith(hint) : rd === hint))
    );
    if (dateMatched) {
      matchedBy.add('date');
      score += 1.0;
    }

    // Match fictional story time / location
    if (
      keywords.some(
        (kw) =>
          (s.currentTime || '').includes(kw) ||
          (s.currentLocation || '').includes(kw) ||
          (s.messages || []).some(
            (m) => (m.storyTime || '').includes(kw) || (m.storyLocation || '').includes(kw)
          )
      )
    ) {
      matchedBy.add('story_time');
      score += 0.85;
    }

    // Match full memoirSummary
    if (s.memoirSummary && keywords.some((kw) => s.memoirSummary!.includes(kw))) {
      matchedBy.add('summary');
      score += 1.1;
    }

    // Match ALL original dialogue messages (even far beyond 60 turns!)
    const matchedMessages: TheaterMessage[] = [];
    for (const m of s.messages || []) {
      if (!m.text) continue;
      if (keywords.length > 0 && keywords.some((kw) => m.text.includes(kw))) {
        matchedMessages.push(m);
      } else if (dateMatched && dateHint.dateStrings.some((hint) => {
        const rd = formatRealDateShort(m.timestamp);
        return hint.startsWith('-') ? rd.endsWith(hint) : rd === hint;
      })) {
        matchedMessages.push(m);
      }
    }
    if (matchedMessages.length > 0) {
      matchedBy.add('dialogue');
      score += 1.0 + Math.min(0.6, matchedMessages.length * 0.12);
    }

    // Also surface active/paused or recent ended sessions when user explicitly asks about theater or history
    if (matchedBy.size === 0 && (theaterIntent || (options?.forceHistoryIntent && s.status !== 'ended'))) {
      score = s.status === 'ended' ? 0.65 : 0.78;
      matchedBy.add('title');
    }

    if (matchedBy.size === 0) continue;

    const statusLabel = s.status === 'playing' ? '进行中' : s.status === 'paused' ? '已暂停' : '已完结';
    const parts: string[] = [
      `《${s.title}》（${statusLabel}｜虚构共游·非现实经历｜角色：我饰${aiName}，你饰${userName}｜真实日期:${formatRealDateShort(s.updatedAt)}｜剧内时间:${s.currentTime || '未设定'}）`,
    ];
    if (s.memoirSummary) {
      parts.push(`总结：${s.memoirSummary}`);
    }
    if (matchedMessages.length > 0) {
      const sample = matchedMessages
        .slice(-3)
        .map((m) => `[真实${formatRealDateShort(m.timestamp)}] ${formatMessageSingleLine(m, userName, aiName).slice(0, 120)}`)
        .join(' / ');
      parts.push(`命中原话：${sample}`);
    }

    hits.push({
      sessionId: s.id,
      characterId,
      title: s.title,
      status: s.status,
      sourceType: 'theater',
      realityScope: 'fictional_story',
      sharedActivity: true,
      matchedBy: Array.from(matchedBy),
      excerpt: parts.join('；'),
      relevanceScore: score,
      realTimestamp: s.endedAt || s.updatedAt || s.createdAt,
      storyTime: s.currentTime || '',
      storyLocation: s.currentLocation || '',
    });
  }

  hits.sort((a, b) => b.relevanceScore - a.relevanceScore || b.realTimestamp - a.realTimestamp);
  return hits.slice(0, maxResults);
}

export async function searchTheaterSessionsForCharacter(
  characterId: string,
  query: string,
  options?: { forceHistoryIntent?: boolean; maxResults?: number }
): Promise<TheaterMemorySearchHit[]> {
  try {
    const sessions = await loadTheaterSessionsFromDb();
    return searchTheaterSessionsList(sessions, characterId, query, options);
  } catch {
    return [];
  }
}

/**
 * Build WeChat co-play awareness block for a character if they have an active/paused theater.
 * Explicitly separates fictional story from reality.
 */
export function formatTheaterCoPlayPromptBlockFromSessions(
  characterId: string,
  sessions: TheaterSession[]
): string {
  if (!characterId || !Array.isArray(sessions) || sessions.length === 0) return '';
  const active = sessions
    .filter(
      (s) =>
        s &&
        getEffectiveAiId(s) === characterId &&
        s.allowAiMemoryAccess !== false &&
        (s.status === 'playing' || s.status === 'paused')
    )
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];

  if (!active) return '';

  const { userName, aiName } = getSessionRoleNames(active);
  const statusText = active.status === 'playing' ? '正在进行中' : '暂时退出/暂停中';
  return `【小剧场共游状态感知（虚构剧情·非现实）】
你和用户目前有一场${statusText}的小剧场：《${active.title}》。
- 剧本角色：你扮演「${aiName}」，用户扮演「${userName}」
- 当前进度：${active.chapter} · 剧内时间「${active.currentTime}」· 地点「${active.currentLocation}」（共${active.messages?.length || 0}条剧情）
- 最近更新（真实时间）：${formatRealDateTime(active.updatedAt)}
【边界规则】在微信聊天里请保持你原本的真实身份与说话方式；只有用户提起小剧场或自然寒暄时可以提及「我们正在玩的那个剧本」，严禁把虚构剧场剧情当成现实中真实发生过的事。`;
}

export async function loadTheaterCoPlayPromptBlock(characterId: string): Promise<string> {
  try {
    const sessions = await loadTheaterSessionsFromDb();
    return formatTheaterCoPlayPromptBlockFromSessions(characterId, sessions);
  } catch {
    return '';
  }
}

/**
 * Generate a deterministic idempotency key for a formal theater ending event.
 */
export function buildTheaterEndingEventId(session: TheaterSession): string {
  if (session.endingEventId) return session.endingEventId;
  const endStamp = session.endedAt || session.updatedAt || Date.now();
  return `theater_end_${session.id}_${endStamp}`;
}

function readSentEndingReplyLedger(): Record<string, number> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(THEATER_ENDING_REPLY_LEDGER_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function markEndingReplySent(endingEventId: string, nowMs: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const ledger = readSentEndingReplyLedger();
    ledger[endingEventId] = nowMs;
    const keys = Object.keys(ledger);
    if (keys.length > 200) {
      keys.sort((a, b) => ledger[a] - ledger[b]);
      for (const k of keys.slice(0, keys.length - 200)) delete ledger[k];
    }
    localStorage.setItem(THEATER_ENDING_REPLY_LEDGER_KEY, JSON.stringify(ledger));
  } catch {
    // ignore storage errors
  }
}

export function hasEndingReplyBeenSent(endingEventId: string): boolean {
  if (!endingEventId) return false;
  const ledger = readSentEndingReplyLedger();
  return Boolean(ledger[endingEventId]);
}

/**
 * Remove synced theater memory entries belonging to a deleted/rolled-back session
 * without touching any other memories.
 */
export function removeTheaterMemoryForSession(session: TheaterSession): void {
  const targetAiId = getEffectiveAiId(session);
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem('phone_ai_characters');
    if (!raw) return;
    const chars: AiCharacter[] = JSON.parse(raw);
    if (!Array.isArray(chars)) return;
    const idx = chars.findIndex((c) => c.id === targetAiId);
    if (idx < 0 || !Array.isArray(chars[idx].memories)) return;

    const titleMarker = `《${session.title}》`;
    const legacyMarker = `[小剧场经历: ${session.title}]`;
    const nextMemories = chars[idx].memories.filter((m) => {
      if (session.memoirSyncedText && m === session.memoirSyncedText) return false;
      if (m.includes(`session:${session.id}`)) return false;
      if (m.startsWith('[小剧场虚构共游') && m.includes(titleMarker)) return false;
      if (m.startsWith(legacyMarker)) return false;
      return true;
    });

    if (nextMemories.length !== chars[idx].memories.length) {
      chars[idx].memories = nextMemories;
      localStorage.setItem('phone_ai_characters', JSON.stringify(chars));
    }
  } catch {
    // non-blocking
  }
}

export interface PostTheaterReplyResult {
  sent: boolean;
  skipped?: boolean;
  reason?: string;
  endingEventId: string;
  messageId?: string;
  replyText?: string;
  errorMessage?: string;
}

/**
 * Trigger EXACTLY ONE idempotent WeChat AI message after a theater formally ends.
 * - NEVER triggers on temporary exit (`paused`), archive reopen, refresh, or summary retry.
 * - Respects global pause (`aiCapabilityGuard.isPaused()`) and `proactive_chat` permission.
 * - Reverts AI strictly back to its real WeChat identity (not the fictional theater role).
 */
export async function triggerPostTheaterWeChatReply(params: {
  session: TheaterSession;
  character: AiCharacter;
  userProfile?: any;
  fullSummary: string;
  apiConfig?: any;
  nowMs?: number;
  customGenerator?: (prompt: string) => Promise<string>;
  customSaveMessage?: (msg: ChatMessage) => Promise<void>;
}): Promise<PostTheaterReplyResult> {
  const { session, character, fullSummary } = params;
  const nowMs = params.nowMs ?? Date.now();
  const endingEventId = buildTheaterEndingEventId(session);

  if (session.status !== 'ended') {
    return { sent: false, skipped: true, reason: 'NOT_FORMALLY_ENDED', endingEventId };
  }
  if (session.endingReplySentAt || hasEndingReplyBeenSent(endingEventId)) {
    return { sent: false, skipped: true, reason: 'ALREADY_SENT_IDEMPOTENT', endingEventId };
  }
  if (aiCapabilityGuard.isPaused()) {
    return { sent: false, skipped: true, reason: 'PAUSED_OR_DND', endingEventId };
  }
  const proactivePerm = permissionManager.checkAiPermission(character.id, 'proactive_chat');
  if (proactivePerm === 'DENY') {
    return { sent: false, skipped: true, reason: 'PERMISSION_DENIED', endingEventId };
  }

  const { userName, aiName } = getSessionRoleNames(session);
  const transitionPrompt = `你刚刚和用户一起正式玩完了一场名为《${session.title}》的小剧场（虚构故事共游）。
在刚才的剧场里你扮演「${aiName}」，用户扮演「${userName}」。
现在小剧场已经正式结束，请立刻脱离虚构角色，恢复你在微信私聊中「${character.name}」原本的真实身份与说话习惯，主动给用户发【一条】自然、像真人刚打完剧情发来的微信消息（1~2句，可以轻声回味刚才那段剧情或关心用户，严禁把虚构剧情当成现实中真实发生过的事）。

【剧场完整总结（虚构共游）】
${fullSummary}`;

  try {
    let replyText = '';
    if (params.customGenerator) {
      replyText = (await params.customGenerator(transitionPrompt)).trim();
    } else {
      await ensureBackendReady('theater-post-wechat');
      const apiConfig = params.apiConfig || getApiConfigForEngine();
      const recentChat = await getRecentChatMessages(character.id, 12).catch(() => []);
      const res = await apiFetch('/api/gemini/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          character,
          userMessage: transitionPrompt,
          conversationHistory: recentChat,
          userProfile: params.userProfile,
          apiConfig,
          textApiConfig: apiConfig?.textApiConfig,
          isProactiveTrigger: true,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        return {
          sent: false,
          reason: 'API_ERROR',
          endingEventId,
          errorMessage: data?.errorMessage || data?.error || `HTTP ${res.status}`,
        };
      }
      if (Array.isArray(data.messages) && data.messages.length > 0) {
        replyText = data.messages.map((s: any) => String(s || '').trim()).filter(Boolean).join('\n');
      } else if (typeof data.reply === 'string') {
        replyText = data.reply.trim();
      }
    }

    if (!replyText) {
      return { sent: false, reason: 'EMPTY_REPLY', endingEventId };
    }

    const messageId = `theater_end_msg_${endingEventId}`;
    const chatMsg: ChatMessage = {
      id: messageId,
      characterId: character.id,
      sender: 'ai',
      text: replyText,
      timestamp: nowMs,
      sentAt: nowMs,
      type: 'text',
      ...( {
        sourceType: 'theater',
        realityScope: 'fictional_story',
        sharedActivity: true,
        theaterSessionId: session.id,
        theaterEndingEventId: endingEventId,
      } as any ),
    };

    if (params.customSaveMessage) {
      await params.customSaveMessage(chatMsg);
    } else {
      await saveChatMessage(chatMsg);
    }
    markEndingReplySent(endingEventId, nowMs);

    return {
      sent: true,
      endingEventId,
      messageId,
      replyText,
    };
  } catch (err: any) {
    return {
      sent: false,
      reason: 'NETWORK_OR_SAVE_ERROR',
      endingEventId,
      errorMessage: err?.message || String(err),
    };
  }
}
