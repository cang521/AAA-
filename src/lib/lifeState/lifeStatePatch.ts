import type { LifeEventStatus, LifeEventType, LifeStatePatch } from '../../types';

export const LIFE_STATE_PATCH_ALLOWED_KEYS = new Set<keyof LifeStatePatch>([
  'action',
  'id',
  'type',
  'title',
  'summary',
  'status',
  'importance',
  'latestProgress',
  'resolutionSummary',
  'dueHours',
  'mood',
  'health',
  'plan',
  'activity',
]);

const VALID_ACTIONS = new Set(['none', 'create', 'update', 'resolve']);
const VALID_TYPES = new Set<LifeEventType>([
  'future_plan',
  'waiting_result',
  'ongoing_issue',
  'recent_emotion',
  'health_status',
  'temporary_goal',
  'custom',
]);
const VALID_STATUSES = new Set<LifeEventStatus>([
  'pending',
  'ongoing',
  'waiting',
  'completed',
  'cancelled',
]);

const TRIVIAL_NOOP_VALUES = new Set([
  '无',
  '无变化',
  '暂无变化',
  '无明显变化',
  '没有',
  '没有变化',
  '保持不变',
  '暂无',
  '正常',
  'none',
  'null',
  'n/a',
  'na',
  'unchanged',
  '-',
]);

function cleanPatchString(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || TRIVIAL_NOOP_VALUES.has(trimmed.toLowerCase())) {
    return undefined;
  }
  return trimmed.slice(0, maxLen);
}

/**
 * Whitelist-sanitize an incoming lifeStatePatch object from the AI reply.
 * Returns `{}` whenever no valid, meaningful life state change is present.
 */
export function sanitizeLifeStatePatch(raw: unknown): LifeStatePatch {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }

  const input = raw as Record<string, unknown>;
  const out: LifeStatePatch = {};

  if (typeof input.action === 'string' && VALID_ACTIONS.has(input.action)) {
    out.action = input.action as LifeStatePatch['action'];
  }
  if (out.action === 'none') {
    return {};
  }

  const id = cleanPatchString(input.id, 80);
  if (id) out.id = id;

  if (typeof input.type === 'string' && VALID_TYPES.has(input.type as LifeEventType)) {
    out.type = input.type as LifeEventType;
  }

  const title = cleanPatchString(input.title, 80);
  if (title) out.title = title;

  const summary = cleanPatchString(input.summary, 240);
  if (summary) out.summary = summary;

  if (typeof input.status === 'string' && VALID_STATUSES.has(input.status as LifeEventStatus)) {
    out.status = input.status as LifeEventStatus;
  }

  if (typeof input.importance === 'number' && Number.isFinite(input.importance)) {
    out.importance = Math.max(1, Math.min(5, Math.round(input.importance)));
  }

  const latestProgress = cleanPatchString(input.latestProgress, 200);
  if (latestProgress) out.latestProgress = latestProgress;

  const resolutionSummary = cleanPatchString(input.resolutionSummary, 200);
  if (resolutionSummary) out.resolutionSummary = resolutionSummary;

  if (typeof input.dueHours === 'number' && Number.isFinite(input.dueHours) && input.dueHours > 0) {
    out.dueHours = Math.max(1, Math.min(72, Math.round(input.dueHours)));
  }

  const mood = cleanPatchString(input.mood, 60);
  if (mood) out.mood = mood;

  const health = cleanPatchString(input.health, 80);
  if (health) out.health = health;

  const plan = cleanPatchString(input.plan, 120);
  if (plan) out.plan = plan;

  const activity = cleanPatchString(input.activity, 120);
  if (activity) out.activity = activity;

  // Verify semantic payload exists (not just bare action/type/importance without substance)
  const hasPayload = Boolean(
    out.title ||
      out.summary ||
      out.latestProgress ||
      out.resolutionSummary ||
      out.mood ||
      out.health ||
      out.plan ||
      out.activity ||
      (out.id && (out.action === 'resolve' || out.action === 'update'))
  );

  if (!hasPayload) {
    return {};
  }

  return out;
}

export function isEmptyLifeStatePatch(patch: unknown): boolean {
  const sanitized = sanitizeLifeStatePatch(patch);
  return Object.keys(sanitized).length === 0;
}
