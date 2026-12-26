/**
 * ongoingTopicsStore.ts (Modules 09 & 10)
 *
 * Manages per-character OngoingTopic validity, completion/cancellation/expiration transitions,
 * multi-event correlation, review candidate selection, and topic-level feedback restraint.
 *
 * Principles:
 * - Strictly isolated per characterId (never cross-contaminates another character).
 * - Never turns ordinary casual greetings into forced todo items.
 * - Single unreplied greeting does NOT suppress character activity; repeated ignores lower ONLY that topic's priority.
 * - Explicit completion closes the topic; explicit refusal cancels it; user re-mention reactivates it.
 */

import type { OngoingTopic, OngoingTopicStatus, ProactiveTopicFeedback } from '../../types';

export const ONGOING_TOPICS_KEY = 'phone_proactive_ongoing_topics_v1';
export const TOPIC_FEEDBACK_KEY = 'phone_proactive_topic_feedback_v1';

const MAX_TOPICS_PER_CHARACTER = 40;
const DEFAULT_ACTIVE_TTL_MS = 7 * 24 * 3600 * 1000; // 7 days

const COMPLETION_REGEX =
  /(做完了|已完成|完成了|弄好了|搞定了|考完了|看完了|交完了|提交了|买好了|办好了|结束了|已经解决|已经处理|已经出发|已经到了|已经吃了|已经睡醒)/;
const REFUSAL_REGEX =
  /(别提了|不想聊这个|别问了|不要再问|别提醒|算了不去|取消了|不去了|不想做了|不用管了)/;

// Only explicit user statements can put an item on hold or reopen it.
const HOLD = /(?:暂时|目前|先|现在|近期)(?:就)?不(?:需要|用|买|考虑|看|聊|打算|着急)|(?:以后|后续|回头|到时候|需要时|要买).{0,16}再(?:来)?(?:问|找)你|先搁置/;
const REOPEN = /(?:现在|准备|决定|打算|重新|开始|还是)(?:要|想|来)?(?:买|看|挑|聊|考虑|选)|帮我(?:再)?(?:选|挑|看看|推荐)/;

function outcome(text:string) {
  if (REFUSAL_REGEX.test(text)) return 'cancelled';
  if (COMPLETION_REGEX.test(text)) return 'completed';
  if (HOLD.test(text)) return 'paused';
  if (REOPEN.test(text)) return 'active';
}

// Recover previous decisions from the permitted chat window, including short replies
// such as "先不买了" when the item was named in the preceding message.
export function quietTopicTerms(id:string, messages:ReadonlyArray<{sender:string; text?:string}>) {
  const topics=loadOngoingTopics(id);
  const quiet=new Set(topics.filter(t=>['completed','cancelled','paused'].includes(t.status) || t.suppressedByIgnore)
    .map(t=>t.title.trim()).filter(t=>t.length>=2));
  let lastItem='';
  for (const m of messages) {
    const text=(m.text||'').trim();
    const item=text.match(/(?:买(?!的话|的时候|了再|再问|好了)|挑选|选购|想换|还在看|帮我选|帮我挑)(?:一把|一张|一个|一台)?([一-龥a-zA-Z0-9]{2,14}?)(?:这个事|的事|的话|吗|呢|吧|了|[，。！？、,!? ]|$)/)?.[1]
      || text.match(/^([一-龥a-zA-Z0-9]{2,12}?)(?:我)?(?:先不买|暂时不|目前不|以后再|已经买)/)?.[1];
    const state=m.sender==='user' ? outcome(text) : undefined;
    if (state) {
      const terms=topics.filter(t=>topicMatchesMessage(t,text.toLowerCase())).map(t=>t.title);
      const subject=item || (state!=='active' && text.length<=45 && /^(?:我|嗯|那|这个|算了|先|目前|暂时|现在|后续|以后|别|不要|不用)/.test(text) ? lastItem : '');
      if(subject && !/^(暂时|现在|不需要|东西|什么|一个|一下|这个|那个|以后|的话|的时候|好了|到时候)$/.test(subject)) terms.push(subject);
      if (state==='active') {
        for(const term of quiet) if(text.includes(term)) quiet.delete(term);
      } else for(const term of terms) if(term.length>=2) quiet.add(term);
    }
    lastItem=item || '';
  }
  return [...quiet].slice(0,40);
}

export function mentionsQuietTopic(terms:string[], text:string) {
  return terms.some(term=>text.toLowerCase().includes(term.toLowerCase()));
}

function safeReadJson<T>(key: string, fallback: T): T {
  if (typeof localStorage === 'undefined') return fallback;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function safeWriteJson(key: string, value: unknown): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage write failures
  }
}

export function extractTopicKeywords(text: string): string[] {
  const stopWords = new Set([
    '今天', '明天', '昨天', '现在', '已经', '一个', '这个', '那个', '什么', '怎么', '可以', '没有', '一下', '还是', '因为', '所以', '觉得', '知道',
  ]);
  const tokens = (text || '')
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, ' ')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && !stopWords.has(s));
  return Array.from(new Set(tokens)).slice(0, 8);
}

export function loadAllOngoingTopics(): OngoingTopic[] {
  const list = safeReadJson<OngoingTopic[]>(ONGOING_TOPICS_KEY, []);
  return Array.isArray(list) ? list : [];
}

export function saveAllOngoingTopics(topics: OngoingTopic[]): void {
  const byChar = new Map<string, OngoingTopic[]>();
  for (const t of topics) {
    if (!t || !t.characterId || !t.topicId) continue;
    const arr = byChar.get(t.characterId) || [];
    arr.push(t);
    byChar.set(t.characterId, arr);
  }
  const trimmed: OngoingTopic[] = [];
  for (const arr of byChar.values()) {
    arr.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    trimmed.push(...arr.slice(0, MAX_TOPICS_PER_CHARACTER));
  }
  safeWriteJson(ONGOING_TOPICS_KEY, trimmed);
}

export function loadOngoingTopics(characterId: string): OngoingTopic[] {
  if (!characterId) return [];
  return loadAllOngoingTopics().filter((t) => t.characterId === characterId);
}

export function getActiveOngoingTopics(
  characterId: string,
  nowMs: number = Date.now()
): OngoingTopic[] {
  return loadOngoingTopics(characterId).filter((t) => {
    if (t.status !== 'active' && t.status !== 'uncertain') return false;
    if (t.expiresAt && t.expiresAt <= nowMs) return false;
    return true;
  });
}

export function isTopicClosedOrSuppressed(
  characterId: string,
  topicTitleOrId: string,
  nowMs: number = Date.now()
): boolean {
  if (!characterId || !topicTitleOrId) return false;
  const target = topicTitleOrId.trim().toLowerCase();
  const topics = loadOngoingTopics(characterId);
  const found = topics.find(
    (t) =>
      t.topicId === topicTitleOrId ||
      t.title.trim().toLowerCase() === target ||
      (target.length >= 2 && t.title.toLowerCase().includes(target))
  );
  if (!found) return false;
  if (found.status === 'paused' || found.status === 'completed' || found.status === 'cancelled' || found.status === 'expired') {
    return true;
  }
  if (found.expiresAt && found.expiresAt <= nowMs) {
    return true;
  }
  if (found.suppressedByIgnore) {
    return true;
  }
  return false;
}

export function upsertOngoingTopic(params: {
  topicId?: string;
  characterId: string;
  title: string;
  summary?: string;
  sourceType: OngoingTopic['sourceType'];
  sourceMessageIds?: string[];
  priority?: OngoingTopic['priority'];
  expiresAt?: number;
  nextReviewAt?: number;
  status?: OngoingTopicStatus;
  nowMs?: number;
}): OngoingTopic {
  const now = params.nowMs ?? Date.now();
  const all = loadAllOngoingTopics();
  const cleanTitle = params.title.trim().slice(0, 80);
  const existingIdx = all.findIndex(
    (t) =>
      t.characterId === params.characterId &&
      ((params.topicId && t.topicId === params.topicId) ||
        t.title.trim().toLowerCase() === cleanTitle.toLowerCase())
  );

  if (existingIdx >= 0) {
    const prev = all[existingIdx];
    const mergedMsgIds = Array.from(
      new Set([...(prev.sourceMessageIds || []), ...(params.sourceMessageIds || [])])
    ).slice(-12);
    const updated: OngoingTopic = {
      ...prev,
      title: cleanTitle || prev.title,
      summary: params.summary ? params.summary.trim().slice(0, 240) : prev.summary,
      status: params.status === 'active' && ['user_paused','user_refused','user_completed'].includes(prev.lastOutcome || '')
        ? prev.status : params.status ?? prev.status,
      priority: params.priority ?? prev.priority,
      sourceMessageIds: mergedMsgIds,
      keywords: Array.from(
        new Set([...(prev.keywords || []), ...extractTopicKeywords(`${cleanTitle} ${params.summary || ''}`)])
      ).slice(0, 10),
      updatedAt: now,
      lastMentionedAt: now,
      expiresAt: params.expiresAt ?? prev.expiresAt,
      nextReviewAt: params.nextReviewAt ?? prev.nextReviewAt,
    };
    all[existingIdx] = updated;
    saveAllOngoingTopics(all);
    return updated;
  }

  const created: OngoingTopic = {
    topicId:
      params.topicId ||
      `topic_${params.characterId}_${now}_${Math.random().toString(36).slice(2, 6)}`,
    characterId: params.characterId,
    title: cleanTitle,
    summary: (params.summary || cleanTitle).trim().slice(0, 240),
    status: params.status || 'active',
    sourceType: params.sourceType,
    sourceMessageIds: (params.sourceMessageIds || []).slice(-12),
    keywords: extractTopicKeywords(`${cleanTitle} ${params.summary || ''}`),
    priority: params.priority || 'medium',
    createdAt: now,
    updatedAt: now,
    lastMentionedAt: now,
    expiresAt: params.expiresAt ?? now + DEFAULT_ACTIVE_TTL_MS,
    nextReviewAt: params.nextReviewAt,
    followUpCount: 0,
    unrepliedCount: 0,
    suppressedByIgnore: false,
  };
  all.push(created);
  saveAllOngoingTopics(all);
  return created;
}

export function transitionTopicStatus(
  characterId: string,
  topicId: string,
  status: OngoingTopicStatus,
  reason?: string,
  nowMs: number = Date.now()
): OngoingTopic | null {
  const all = loadAllOngoingTopics();
  const idx = all.findIndex((t) => t.characterId === characterId && t.topicId === topicId);
  if (idx < 0) return null;
  const updated: OngoingTopic = {
    ...all[idx],
    status,
    updatedAt: nowMs,
    lastOutcome: reason || status,
    suppressedByIgnore: status === 'active' ? false : all[idx].suppressedByIgnore,
  };
  all[idx] = updated;
  saveAllOngoingTopics(all);
  return updated;
}

export function expireStaleTopics(characterId?: string, nowMs: number = Date.now()): number {
  const all = loadAllOngoingTopics();
  let expiredCount = 0;
  const next = all.map((t) => {
    if (characterId && t.characterId !== characterId) return t;
    if ((t.status === 'active' || t.status === 'uncertain') && t.expiresAt && t.expiresAt <= nowMs) {
      expiredCount++;
      return {
        ...t,
        status: 'expired' as OngoingTopicStatus,
        updatedAt: nowMs,
        lastOutcome: 'expired_by_ttl',
      };
    }
    return t;
  });
  if (expiredCount > 0) {
    saveAllOngoingTopics(next);
  }
  return expiredCount;
}

/**
 * Sync real structured life events / follow-up items into OngoingTopics without fabricating todos.
 */
export function syncOngoingTopicsFromLifeEvents(
  characterId: string,
  lifeEvents: Array<{
    id: string;
    characterId?: string;
    title: string;
    summary?: string;
    status: string;
    importance?: number;
    nextFollowUpAt?: number;
    sourceMessageIds?: string[];
  }>,
  nowMs: number = Date.now()
): OngoingTopic[] {
  if (!characterId || !Array.isArray(lifeEvents)) return [];
  const relevant = lifeEvents.filter((e) => !e.characterId || e.characterId === characterId);
  const synced: OngoingTopic[] = [];
  for (const evt of relevant) {
    if (!evt.title || evt.title.trim().length < 2) continue;
    const mappedStatus: OngoingTopicStatus =
      evt.status === 'completed' || evt.status === 'resolved'
        ? 'completed'
        : evt.status === 'cancelled'
        ? 'cancelled'
        : evt.status === 'expired'
        ? 'expired'
        : 'active';
    const topic = upsertOngoingTopic({
      topicId: `life_${evt.id}`,
      characterId,
      title: evt.title,
      summary: evt.summary || evt.title,
      sourceType: 'life_event',
      sourceMessageIds: evt.sourceMessageIds,
      priority: (evt.importance ?? 3) >= 4 ? 'high' : (evt.importance ?? 3) <= 2 ? 'low' : 'medium',
      nextReviewAt: evt.nextFollowUpAt,
      status: mappedStatus,
      nowMs,
    });
    synced.push(topic);
  }
  return synced;
}

function extractCjkPhrases(text: string): string[] {
  const clean = (text || '').replace(/[^\u4e00-\u9fa5]/g, '');
  const phrases = new Set<string>();
  const stop = new Set(['今天', '明天', '昨天', '现在', '已经', '一个', '这个', '那个', '什么', '怎么', '可以', '没有', '一下', '还是', '因为', '所以', '觉得', '知道', '关于', '准备', '修改']);
  for (let len = 4; len >= 2; len--) {
    for (let i = 0; i <= clean.length - len; i++) {
      const sub = clean.slice(i, i + len);
      if (!stop.has(sub)) phrases.add(sub);
    }
  }
  return Array.from(phrases);
}

function topicMatchesMessage(topic: OngoingTopic, lowerMsg: string): boolean {
  const titleLower = topic.title.trim().toLowerCase();
  if (titleLower.length >= 2 && lowerMsg.includes(titleLower)) return true;
  if (Array.isArray(topic.keywords) && topic.keywords.length > 0) {
    for (const kw of topic.keywords) {
      if (kw && lowerMsg.includes(kw.toLowerCase())) return true;
    }
  }
  const titlePhrases = extractCjkPhrases(topic.title);
  if (titlePhrases.some((p) => p.length >= 3 && lowerMsg.includes(p))) return true;
  return false;
}

/**
 * Update OngoingTopic state when the user sends a genuine chat message:
 * - explicit completion -> 'completed'
 * - explicit refusal -> 'cancelled'
 * - explicit re-mention of a suppressed/completed topic -> reactivate 'active' & reset unrepliedCount
 * - normal mention of an active topic -> reset unrepliedCount & refresh lastMentionedAt
 */
export function updateOngoingTopicsFromUserMessage(
  characterId: string,
  userMessageId: string,
  userText: string,
  nowMs: number = Date.now()
): { completed: string[]; cancelled: string[]; reactivated: string[] } {
  const result = { completed: [] as string[], cancelled: [] as string[], reactivated: [] as string[] };
  if (!characterId || !userText || !userText.trim()) return result;

  const lower = userText.trim().toLowerCase();
  const isCompleted = COMPLETION_REGEX.test(userText);
  const isRefused = REFUSAL_REGEX.test(userText);

  const all = loadAllOngoingTopics();
  let dirty = false;

  const next = all.map((t) => {
    if (t.characterId !== characterId) return t;
    if (!topicMatchesMessage(t, lower)) return t;

    dirty = true;
    const msgIds = Array.from(new Set([...(t.sourceMessageIds || []), userMessageId])).slice(-12);
    if (isRefused) {
      result.cancelled.push(t.topicId);
      recordTopicFeedback(characterId, t.topicId, { explicitlyRefused: true, nowMs });
      return {
        ...t,
        status: 'cancelled' as OngoingTopicStatus,
        sourceMessageIds: msgIds,
        updatedAt: nowMs,
        lastMentionedAt: nowMs,
        lastOutcome: 'user_refused',
      };
    }
    if (isCompleted) {
      result.completed.push(t.topicId);
      recordTopicFeedback(characterId, t.topicId, { completed: true, nowMs });
      return {
        ...t,
        status: 'completed' as OngoingTopicStatus,
        sourceMessageIds: msgIds,
        updatedAt: nowMs,
        lastMentionedAt: nowMs,
        lastOutcome: 'user_completed',
      };
    }
    if (HOLD.test(userText)) {
      return {...t,status:'paused' as const,updatedAt:nowMs,lastMentionedAt:nowMs,
        lastOutcome:'user_paused',sourceMessageIds:msgIds};
    }
    if (['paused','cancelled','completed'].includes(t.status) && !REOPEN.test(userText)) return t;
    if (t.suppressedByIgnore || ['uncertain','paused','completed','cancelled'].includes(t.status)) {
      result.reactivated.push(t.topicId);
    }
    recordTopicFeedback(characterId, t.topicId, { replied: true, nowMs });
    return {
      ...t,
      status: 'active' as OngoingTopicStatus,
      expiresAt: nowMs + DEFAULT_ACTIVE_TTL_MS,
      sourceMessageIds: msgIds,
      updatedAt: nowMs,
      lastMentionedAt: nowMs,
      unrepliedCount: 0,
      suppressedByIgnore: false,
      lastOutcome: 'user_mentioned',
    };
  });

  if (dirty) {
    saveAllOngoingTopics(next);
  }
  return result;
}

/**
 * Multi-event correlation: group active topics that share overlapping keywords or CJK phrases
 * so AI can connect related events naturally instead of sending repetitive isolated prompts.
 */
export function correlateMultiEventTopics(topics: OngoingTopic[]): Array<{
  groupId: string;
  sharedKeywords: string[];
  topics: OngoingTopic[];
  summary: string;
}> {
  const active = topics.filter((t) => t.status === 'active' || t.status === 'uncertain');
  const groups: Array<{
    groupId: string;
    sharedKeywords: string[];
    topics: OngoingTopic[];
    summary: string;
  }> = [];
  const used = new Set<string>();

  const findOverlap = (a: OngoingTopic, b: OngoingTopic): string[] => {
    const kwA = new Set((a.keywords || []).map((k) => k.toLowerCase()));
    const shared = (b.keywords || []).filter((k) => kwA.has(k.toLowerCase()));
    if (shared.length > 0) return shared;
    const phrasesA = extractCjkPhrases(a.title);
    const phrasesB = new Set(extractCjkPhrases(b.title));
    const longMatch = phrasesA.filter((p) => p.length >= 3 && phrasesB.has(p));
    return longMatch.slice(0, 2);
  };

  for (let i = 0; i < active.length; i++) {
    const a = active[i];
    if (used.has(a.topicId)) continue;
    const related: OngoingTopic[] = [a];
    const sharedSet = new Set<string>();

    for (let j = i + 1; j < active.length; j++) {
      const b = active[j];
      if (used.has(b.topicId)) continue;
      const overlap = findOverlap(a, b);
      if (overlap.length > 0) {
        related.push(b);
        overlap.forEach((k) => sharedSet.add(k));
        used.add(b.topicId);
      }
    }
    if (related.length >= 2) {
      used.add(a.topicId);
      const sharedKeywords = Array.from(sharedSet).slice(0, 4);
      groups.push({
        groupId: `corr_${a.topicId}`,
        sharedKeywords,
        topics: related,
        summary: `关联事件（关键词：${sharedKeywords.join('、')}）：${related
          .map((t) => t.title)
          .join(' / ')}`,
      });
    }
  }
  return groups;
}

/**
 * Select meaningful review candidates; returns [] when none exist (0 unnecessary model calls).
 */
export function selectReviewCandidates(
  characterId: string,
  nowMs: number = Date.now(),
  options?: { isDormant?: boolean }
): OngoingTopic[] {
  if (options?.isDormant) return [];
  const active = getActiveOngoingTopics(characterId, nowMs);
  return active
    .filter((t) => {
      if (t.suppressedByIgnore) return false;
      if (t.nextReviewAt && t.nextReviewAt > nowMs) return false;
      return true;
    })
    .sort((a, b) => {
      const weight = { high: 3, medium: 2, low: 1 };
      const diff = weight[b.priority] - weight[a.priority];
      if (diff !== 0) return diff;
      return (a.unrepliedCount || 0) - (b.unrepliedCount || 0);
    })
    .slice(0, 5);
}

// ============================================================================
// Topic-Level Feedback & Restraint (Module 10)
// ============================================================================

function loadFeedbackMap(): Record<string, ProactiveTopicFeedback> {
  return safeReadJson<Record<string, ProactiveTopicFeedback>>(TOPIC_FEEDBACK_KEY, {});
}

function saveFeedbackMap(map: Record<string, ProactiveTopicFeedback>): void {
  safeWriteJson(TOPIC_FEEDBACK_KEY, map);
}

function makeFeedbackKey(characterId: string, topicKey: string): string {
  return `${characterId}::${topicKey.trim().toLowerCase()}`;
}

export function getTopicFeedback(
  characterId: string,
  topicKey: string
): ProactiveTopicFeedback | null {
  if (!characterId || !topicKey) return null;
  const map = loadFeedbackMap();
  return map[makeFeedbackKey(characterId, topicKey)] || null;
}

/**
 * Record proactive topic feedback:
 * - Single unreplied greeting (unrepliedCount === 1) does NOT suppress character or topic!
 * - Repeated ignoring (unrepliedCount >= 2) marks ONLY that topic suppressedByIgnore/low priority.
 */
export function recordTopicFeedback(
  characterId: string,
  topicKey: string,
  outcome: {
    prompted?: boolean;
    ignored?: boolean;
    replied?: boolean;
    explicitlyRefused?: boolean;
    completed?: boolean;
    nowMs?: number;
  }
): ProactiveTopicFeedback {
  const now = outcome.nowMs ?? Date.now();
  const map = loadFeedbackMap();
  const key = makeFeedbackKey(characterId, topicKey);
  const prev: ProactiveTopicFeedback = map[key] || {
    topicKey,
    characterId,
    unrepliedCount: 0,
    ignoredCount: 0,
  };

  const next: ProactiveTopicFeedback = { ...prev };
  if (outcome.prompted) {
    next.lastPromptedAt = now;
  }
  if (outcome.ignored) {
    next.unrepliedCount = (prev.unrepliedCount || 0) + 1;
    next.ignoredCount = (prev.ignoredCount || 0) + 1;
  }
  if (outcome.replied) {
    next.unrepliedCount = 0;
    next.lastRepliedAt = now;
  }
  if (outcome.explicitlyRefused) {
    next.explicitlyRefused = true;
  }
  if (outcome.completed) {
    next.completed = true;
  }
  map[key] = next;
  saveFeedbackMap(map);

  // Sync suppression / followUpCount onto OngoingTopic (per-topic only, never global!)
  const all = loadAllOngoingTopics();
  let dirty = false;
  const updatedTopics = all.map((t) => {
    if (
      t.characterId === characterId &&
      (t.topicId === topicKey || t.title.trim().toLowerCase() === topicKey.trim().toLowerCase())
    ) {
      dirty = true;
      const followUpCount = outcome.prompted ? (t.followUpCount || 0) + 1 : t.followUpCount || 0;
      const unrepliedCount = next.unrepliedCount;
      const suppressedByIgnore =
        next.explicitlyRefused || next.completed ? true : unrepliedCount >= 2;
      return {
        ...t,
        followUpCount,
        unrepliedCount,
        suppressedByIgnore,
        priority: unrepliedCount >= 2 ? ('low' as const) : t.priority,
        updatedAt: now,
      };
    }
    return t;
  });
  if (dirty) {
    saveAllOngoingTopics(updatedTopics);
  }
  return next;
}

/**
 * Determine whether a topic is restrained by repeated ignores, refusal, or completion.
 * IMPORTANT: A single unreplied casual greeting (unrepliedCount <= 1) returns restrained: false!
 */
export function evaluateTopicRestraint(
  characterId: string,
  topicKey: string
): { restrained: boolean; reason?: string; unrepliedCount: number } {
  const fb = getTopicFeedback(characterId, topicKey);
  if (!fb) return { restrained: false, unrepliedCount: 0 };
  if (fb.completed) {
    return { restrained: true, reason: '该话题/计划已完成，停止重复追问', unrepliedCount: fb.unrepliedCount };
  }
  if (fb.explicitlyRefused) {
    return { restrained: true, reason: '用户已明确拒绝该话题，停止追问', unrepliedCount: fb.unrepliedCount };
  }
  if (fb.unrepliedCount >= 2) {
    return {
      restrained: true,
      reason: `该话题已连续 ${fb.unrepliedCount} 次未获回复，降低该话题追问优先级`,
      unrepliedCount: fb.unrepliedCount,
    };
  }
  return { restrained: false, unrepliedCount: fb.unrepliedCount };
}
