import { LifeEvent, LifeEventStatus, LifeEventType, LifeStatePatch } from '../../types';
import { isEmptyLifeStatePatch, sanitizeLifeStatePatch } from './lifeStatePatch';

export const LIFE_EVENTS_STORAGE_KEY = 'phone_life_events_v1';

let lifeEventsCache: LifeEvent[] = [];
let isInitialized = false;
const listeners = new Set<() => void>();

function notifyListeners() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch (e) {
      console.error('[LifeStateStore] Listener error:', e);
    }
  });
}

export function subscribeLifeEvents(callback: () => void): () => void {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

export function loadLifeEventsSync(): LifeEvent[] {
  if (isInitialized) return lifeEventsCache;
  if (typeof window === 'undefined') return [];

  try {
    const raw = localStorage.getItem(LIFE_EVENTS_STORAGE_KEY);
    if (raw) {
      lifeEventsCache = JSON.parse(raw);
    } else {
      // Seed with initial default ongoing life event if empty
      lifeEventsCache = [
        {
          id: 'life_evt_seed_1',
          type: 'future_plan',
          title: '重要项目交付与沟通',
          summary: '近期正在准备重要项目的交付与后续工作汇报',
          status: 'ongoing',
          importance: 4,
          createdAt: Date.now() - 3600000 * 24,
          updatedAt: Date.now() - 3600000 * 24,
          nextFollowUpAt: Date.now() + 3600000 * 6,
          followUpCount: 0,
          sourceType: 'user_manual',
        },
      ];
      localStorage.setItem(LIFE_EVENTS_STORAGE_KEY, JSON.stringify(lifeEventsCache));
    }
  } catch (e) {
    console.error('[LifeStateStore] Failed to parse stored life events:', e);
    lifeEventsCache = [];
  }
  isInitialized = true;
  return lifeEventsCache;
}

export function saveLifeEventsSync(events: LifeEvent[]): void {
  lifeEventsCache = events;
  isInitialized = true;
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(LIFE_EVENTS_STORAGE_KEY, JSON.stringify(events));
    } catch (e) {
      console.error('[LifeStateStore] Failed to save life events to localStorage:', e);
    }
  }
  notifyListeners();
}

export function getLifeEventsSync(filter?: {
  status?: LifeEventStatus[];
  characterId?: string;
  type?: LifeEventType;
}): LifeEvent[] {
  const all = loadLifeEventsSync();
  return all.filter((evt) => {
    if (filter?.status && filter.status.length > 0 && !filter.status.includes(evt.status)) {
      return false;
    }
    if (filter?.type && evt.type !== filter.type) {
      return false;
    }
    if (filter?.characterId && evt.allowedCharacterIds && evt.allowedCharacterIds.length > 0) {
      if (!evt.allowedCharacterIds.includes(filter.characterId)) {
        return false;
      }
    }
    return true;
  });
}

export async function saveLifeEvent(
  eventInput: Partial<LifeEvent> & { title: string; type: LifeEventType }
): Promise<LifeEvent> {
  const all = loadLifeEventsSync();
  const now = Date.now();

  let target: LifeEvent;

  if (eventInput.id) {
    const idx = all.findIndex((e) => e.id === eventInput.id);
    if (idx >= 0) {
      target = {
        ...all[idx],
        ...eventInput,
        updatedAt: now,
      };
      all[idx] = target;
    } else {
      target = createLifeEventObject(eventInput, now);
      all.unshift(target);
    }
  } else {
    target = createLifeEventObject(eventInput, now);
    all.unshift(target);
  }

  saveLifeEventsSync(all);
  return target;
}

function createLifeEventObject(
  input: Partial<LifeEvent> & { title: string; type: LifeEventType },
  now: number
): LifeEvent {
  return {
    id: input.id || `life_evt_${now}_${Math.random().toString(36).substring(2, 7)}`,
    userId: input.userId || 'default_user',
    type: input.type,
    title: input.title,
    summary: input.summary || input.title,
    status: input.status || 'ongoing',
    importance: input.importance || 3,
    sourceMessageIds: input.sourceMessageIds || [],
    createdAt: input.createdAt || now,
    updatedAt: now,
    startAt: input.startAt,
    expectedEndAt: input.expectedEndAt,
    nextFollowUpAt: input.nextFollowUpAt || now + 3600000 * 12,
    expiresAt: input.expiresAt,
    followUpReason: input.followUpReason,
    latestProgress: input.latestProgress,
    followUpCount: input.followUpCount || 0,
    lastFollowUpAt: input.lastFollowUpAt,
    resolvedAt: input.resolvedAt,
    resolutionSummary: input.resolutionSummary,
    sourceType: input.sourceType || 'user_manual',
    allowedCharacterIds: input.allowedCharacterIds,
    metadata: input.metadata,
  };
}

export async function updateLifeEvent(
  id: string,
  updates: Partial<LifeEvent>
): Promise<LifeEvent | null> {
  const all = loadLifeEventsSync();
  const idx = all.findIndex((e) => e.id === id);
  if (idx < 0) return null;

  const updated: LifeEvent = {
    ...all[idx],
    ...updates,
    updatedAt: Date.now(),
  };

  all[idx] = updated;
  saveLifeEventsSync(all);
  return updated;
}

export async function deleteLifeEvent(id: string): Promise<boolean> {
  const all = loadLifeEventsSync();
  const newEvents = all.filter((e) => e.id !== id);
  if (newEvents.length !== all.length) {
    saveLifeEventsSync(newEvents);
    return true;
  }
  return false;
}

export async function resolveLifeEvent(
  id: string,
  resolutionSummary?: string
): Promise<LifeEvent | null> {
  const now = Date.now();
  return updateLifeEvent(id, {
    status: 'completed',
    resolvedAt: now,
    resolutionSummary: resolutionSummary || '已处理完成',
    latestProgress: resolutionSummary || '已结案完成',
  });
}

/**
 * Clean up active life events that match ended/refused/paused topics for a character.
 * Leaves raw chat history and unrelated life events untouched.
 */
export function cleanLifeEventsByTopicMatch(
  characterId: string,
  endedTitles: string[],
  reason: string = 'AI判断事项已结束或用户无需提醒',
  targetStatus: 'completed' | 'cancelled' = 'completed',
  nowMs: number = Date.now()
): string[] {
  if (!characterId || !Array.isArray(endedTitles) || endedTitles.length === 0) return [];
  const normalizedTargets = endedTitles
    .map((t) => (t || '').trim().toLowerCase())
    .filter((t) => t.length >= 2);
  if (normalizedTargets.length === 0) return [];

  const all = loadLifeEventsSync();
  const cleanedIds: string[] = [];
  const next = all.map((evt) => {
    if (evt.status === 'completed' || evt.status === 'cancelled') return evt;
    if (
      evt.allowedCharacterIds &&
      evt.allowedCharacterIds.length > 0 &&
      !evt.allowedCharacterIds.includes(characterId)
    ) {
      return evt;
    }
    const hay = `${evt.title || ''} ${evt.summary || ''}`.toLowerCase();
    const matched = normalizedTargets.some((t) => hay.includes(t) || t.includes((evt.title || '').toLowerCase()));
    if (!matched) return evt;
    cleanedIds.push(evt.id);
    return {
      ...evt,
      status: targetStatus,
      resolvedAt: nowMs,
      nextFollowUpAt: undefined,
      resolutionSummary: reason,
      latestProgress: reason,
      updatedAt: nowMs,
    };
  });
  if (cleanedIds.length > 0) {
    saveLifeEventsSync(next);
  }
  return cleanedIds;
}

/**
 * Returns a concise formatted text summary of active life events
 * for injection into AI system prompt (Context Injection for Life Continuity).
 */
export function getLifeContextForPrompt(characterId?: string): string {
  const activeEvents = getLifeEventsSync({
    status: ['pending', 'ongoing', 'waiting'],
    characterId,
  });

  if (activeEvents.length === 0) {
    return '';
  }

  const typeMap: Record<LifeEventType, string> = {
    future_plan: '【近期计划】',
    waiting_result: '【等待结果】',
    ongoing_issue: '【持续中的事项/困扰】',
    recent_emotion: '【近期情绪/状态】',
    health_status: '【身体健康状况】',
    temporary_goal: '【阶段性目标】',
    custom: '【近况事件】',
  };

  const lines = activeEvents.slice(0, 5).map((evt) => {
    const typeLabel = typeMap[evt.type] || '【近况事件】';
    const progressStr = evt.latestProgress ? ` (最新进展: ${evt.latestProgress})` : '';
    const statusStr = evt.status === 'waiting' ? ' [等待中]' : evt.status === 'pending' ? ' [尚未开始]' : '';
    return `- ${typeLabel} ${evt.title}: ${evt.summary}${progressStr}${statusStr}`;
  });

  return `\n【用户当前生活状态 (Current Life State)】\n${lines.join('\n')}\n(提示: 以上是用户最近正在经历的事情或未完结的动态。在交流或问候中请自然保留这份生活连续性，不需要突兀搬出来，但在合适的时候可以适度关心或跟进。)\n`;
}

/**
 * Return compact active life events for token-efficient single-call prompt context.
 */
export function getCompactActiveLifeEventsForPrompt(
  characterId?: string,
  limit = 5
): Array<{
  id: string;
  type: LifeEventType;
  title: string;
  summary: string;
  status: LifeEventStatus;
  latestProgress?: string;
}> {
  const active = getLifeEventsSync({
    status: ['pending', 'ongoing', 'waiting'],
    characterId,
  });
  return active.slice(0, limit).map((evt) => ({
    id: evt.id,
    type: evt.type,
    title: evt.title,
    summary: evt.summary,
    status: evt.status,
    ...(evt.latestProgress ? { latestProgress: evt.latestProgress } : {}),
  }));
}

/**
 * Whitelist-validate and merge lifeStatePatch returned from the single main chat API response.
 * Never makes any API calls, never overwrites the whole state, isolates created events per character,
 * and never throws so chat reply display cannot be disrupted.
 */
export async function applyLifeStatePatchFromReply(
  rawPatch: unknown,
  options: {
    characterId: string;
    sourceMessageIds?: string[];
    autoExtractEnabled?: boolean;
    isReroll?: boolean;
  }
): Promise<{ applied: boolean }> {
  try {
    if (!options?.characterId || options.autoExtractEnabled === false || options.isReroll) {
      return { applied: false };
    }
    if (isEmptyLifeStatePatch(rawPatch)) {
      return { applied: false };
    }

    const patch: LifeStatePatch = sanitizeLifeStatePatch(rawPatch);
    const { characterId, sourceMessageIds } = options;
    const incomingSourceIds = Array.isArray(sourceMessageIds)
      ? sourceMessageIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];

    const allEvents = loadLifeEventsSync();
    if (incomingSourceIds.length > 0) {
      const alreadyAppliedForSource = allEvents.some(
        (evt) =>
          Array.isArray(evt.sourceMessageIds) &&
          evt.sourceMessageIds.some((sid) => incomingSourceIds.includes(sid))
      );
      if (alreadyAppliedForSource) {
        return { applied: false };
      }
    }

    const canTouchEvent = (evt: LifeEvent) =>
      !evt.allowedCharacterIds ||
      evt.allowedCharacterIds.length === 0 ||
      evt.allowedCharacterIds.includes(characterId);

    if (patch.action === 'resolve' && patch.id) {
      const target = allEvents.find((e) => e.id === patch.id && canTouchEvent(e));
      if (target) {
        await resolveLifeEvent(target.id, patch.resolutionSummary || patch.latestProgress);
        if (incomingSourceIds.length > 0) {
          const mergedIds = Array.from(new Set([...(target.sourceMessageIds || []), ...incomingSourceIds])).slice(-20);
          await updateLifeEvent(target.id, { sourceMessageIds: mergedIds });
        }
        return { applied: true };
      }
    }

    if (patch.action === 'update' && patch.id) {
      const target = allEvents.find((e) => e.id === patch.id && canTouchEvent(e));
      if (target) {
        const updates: Partial<LifeEvent> = {};
        if (patch.latestProgress) updates.latestProgress = patch.latestProgress;
        if (patch.resolutionSummary) updates.resolutionSummary = patch.resolutionSummary;
        if (patch.status) updates.status = patch.status;
        if (patch.summary) updates.summary = patch.summary;
        if (patch.title) updates.title = patch.title;
        if (typeof patch.importance === 'number') updates.importance = patch.importance;

        if (Object.keys(updates).length > 0) {
          if (incomingSourceIds.length > 0) {
            updates.sourceMessageIds = Array.from(
              new Set([...(target.sourceMessageIds || []), ...incomingSourceIds])
            ).slice(-20);
          }
          await updateLifeEvent(target.id, updates);
          return { applied: true };
        }
      }
      return { applied: false };
    }

    // Normalize either explicit create OR compact patch fields (mood / health / plan / activity)
    let resolvedType: LifeEventType | undefined = patch.type;
    let resolvedTitle = patch.title;
    let resolvedSummary = patch.summary;

    if (!resolvedTitle) {
      if (patch.health) {
        resolvedType = resolvedType || 'health_status';
        resolvedTitle = patch.health.slice(0, 30);
        resolvedSummary = resolvedSummary || patch.health;
      } else if (patch.plan) {
        resolvedType = resolvedType || 'future_plan';
        resolvedTitle = patch.plan.slice(0, 30);
        resolvedSummary = resolvedSummary || patch.plan;
      } else if (patch.mood) {
        resolvedType = resolvedType || 'recent_emotion';
        resolvedTitle = patch.mood.slice(0, 30);
        resolvedSummary = resolvedSummary || patch.mood;
      } else if (patch.activity) {
        resolvedType = resolvedType || 'ongoing_issue';
        resolvedTitle = patch.activity.slice(0, 30);
        resolvedSummary = resolvedSummary || patch.activity;
      }
    }

    if (!resolvedTitle) {
      return { applied: false };
    }

    const finalType: LifeEventType = resolvedType || 'custom';
    const normalizedTitleKey = resolvedTitle.replace(/\s+/g, '').toLowerCase();

    // Avoid creating duplicate active events for the same character
    const existingSameTitle = allEvents.find(
      (evt) =>
        evt.status !== 'completed' &&
        evt.status !== 'cancelled' &&
        evt.allowedCharacterIds?.includes(characterId) &&
        evt.title.replace(/\s+/g, '').toLowerCase() === normalizedTitleKey
    );

    if (existingSameTitle) {
      await updateLifeEvent(existingSameTitle.id, {
        summary: resolvedSummary || existingSameTitle.summary,
        latestProgress: patch.latestProgress || resolvedSummary || existingSameTitle.latestProgress,
        status: patch.status || existingSameTitle.status,
      });
      return { applied: true };
    }

    const nowMs = Date.now();
    let followUpDelayMs = 3600000 * 12;
    if (typeof patch.dueHours === 'number' && patch.dueHours > 0) {
      followUpDelayMs = 3600000 * Math.min(patch.dueHours, 72);
    } else if (finalType === 'recent_emotion') {
      followUpDelayMs = 3600000 * 4;
    } else if (finalType === 'future_plan') {
      followUpDelayMs = 3600000 * 5;
    } else if (finalType === 'health_status') {
      followUpDelayMs = 3600000 * 6;
    }

    await saveLifeEvent({
      title: resolvedTitle,
      type: finalType,
      summary: resolvedSummary || resolvedTitle,
      status: patch.status || 'ongoing',
      importance: patch.importance || 3,
      latestProgress: patch.latestProgress,
      nextFollowUpAt: nowMs + followUpDelayMs,
      sourceType: 'chat_extraction',
      allowedCharacterIds: [characterId],
      sourceMessageIds: Array.isArray(sourceMessageIds) ? sourceMessageIds : [],
    });

    return { applied: true };
  } catch (err) {
    console.warn('[LifeStateStore] applyLifeStatePatchFromReply ignored malformed patch:', err);
    return { applied: false };
  }
}
