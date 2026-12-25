/**
 * testDataIsolation.ts
 * Strict namespace & selective cleanup helpers for the Testing Center.
 * All test-only persistence lives strictly under the `test_center_v1_` prefix.
 * Selective cleanup ONLY deletes records carrying verified test IDs.
 */

import { deleteChatMessagesBatch, getAllChatMessagesForCharacter } from '../chatDb';
import type { AffectedTestRecord } from './testTypes';

export const TEST_STORAGE_PREFIX = 'test_center_v1_';
export const TEST_REPORTS_KEY = `${TEST_STORAGE_PREFIX}reports`;
export const TEST_SELECTED_CHAR_KEY = `${TEST_STORAGE_PREFIX}selected_character_id`;
export const TEST_TRACKED_RECORDS_KEY = `${TEST_STORAGE_PREFIX}tracked_records`;

/** Production keys that test utilities MUST NEVER overwrite directly. */
export const PROTECTED_PRODUCTION_KEY_PREFIXES = [
  'phone_proactive_',
  'proactive_',
  'ai_phone_api_settings',
  'ai_phone_messages',
  'ai_phone_characters',
  'ai_permissions',
  'wechat_',
] as const;

const REDACT_KEYS = /api[-_]?key|authorization|bearer|token|secret|password|cookie/i;

export function generateTestId(moduleId: string, scenarioId: string): string {
  const safeMod = String(moduleId || 'mod').replace(/[^a-zA-Z0-9_-]/g, '');
  const safeScn = String(scenarioId || 'scn').replace(/[^a-zA-Z0-9_-]/g, '');
  const rand = Math.random().toString(36).slice(2, 8);
  return `tc_${safeMod}_${safeScn}_${Date.now()}_${rand}`;
}

export function isTestStorageKey(key: string): boolean {
  return key.startsWith(TEST_STORAGE_PREFIX);
}

export function readTestStorage<T>(key: string, fallback: T): T {
  const fullKey = isTestStorageKey(key) ? key : `${TEST_STORAGE_PREFIX}${key}`;
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(fullKey);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeTestStorage<T>(key: string, value: T): boolean {
  const fullKey = isTestStorageKey(key) ? key : `${TEST_STORAGE_PREFIX}${key}`;
  if (PROTECTED_PRODUCTION_KEY_PREFIXES.some((p) => fullKey.startsWith(p))) {
    return false;
  }
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(fullKey, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function removeTestStorage(key: string): void {
  const fullKey = isTestStorageKey(key) ? key : `${TEST_STORAGE_PREFIX}${key}`;
  if (!isTestStorageKey(fullKey)) return;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(fullKey);
    }
  } catch {
    // ignore
  }
}

export function clearAllTestCenterStorage(): number {
  let removed = 0;
  try {
    if (typeof localStorage === 'undefined') return 0;
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && isTestStorageKey(k)) {
        toRemove.push(k);
      }
    }
    for (const k of toRemove) {
      localStorage.removeItem(k);
      removed += 1;
    }
  } catch {
    // ignore
  }
  return removed;
}

/** Deep-redact sensitive fields (API keys, auth headers, bearer tokens) from reports. */
export function redactSecretsFromObject<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value
      .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
      .replace(/sk-[A-Za-z0-9_-]{12,}/g, 'sk-[REDACTED]')
      .replace(/AIza[A-Za-z0-9_-]{20,}/g, 'AIza[REDACTED]') as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecretsFromObject(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACT_KEYS.test(k) && k !== 'tokenUsage') {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactSecretsFromObject(v);
      }
    }
    return out as T;
  }
  return value;
}

export function loadTrackedTestRecords(): AffectedTestRecord[] {
  return readTestStorage<AffectedTestRecord[]>(TEST_TRACKED_RECORDS_KEY, []);
}

export function trackAffectedTestRecords(records: AffectedTestRecord[]): void {
  if (!records || records.length === 0) return;
  const existing = loadTrackedTestRecords();
  const seen = new Set(existing.map((r) => `${r.kind}:${r.id}`));
  const merged = [...existing];
  for (const r of records) {
    const key = `${r.kind}:${r.id}`;
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(r);
    }
  }
  writeTestStorage(TEST_TRACKED_RECORDS_KEY, merged.slice(-500));
}

/**
 * Safely delete ONLY chat messages verified to belong to a specific testId
 * (or tracked test chat_message IDs). NEVER wipes normal chat history.
 */
export async function cleanupRealTestChatRecords(targetTestId?: string): Promise<{
  deletedCount: number;
  skippedCount: number;
  errors: string[];
}> {
  const tracked = loadTrackedTestRecords();
  const candidates = tracked.filter(
    (r) => r.kind === 'chat_message' && r.characterId && (!targetTestId || r.testId === targetTestId)
  );
  if (candidates.length === 0) {
    return { deletedCount: 0, skippedCount: 0, errors: [] };
  }

  const byChar = new Map<string, Set<string>>();
  for (const c of candidates) {
    const charId = c.characterId!;
    if (!byChar.has(charId)) byChar.set(charId, new Set());
    byChar.get(charId)!.add(c.id);
  }

  let deletedCount = 0;
  let skippedCount = 0;
  const errors: string[] = [];
  const deletedIds = new Set<string>();

  for (const [charId, idSet] of byChar.entries()) {
    try {
      const msgs = await getAllChatMessagesForCharacter(charId);
      const verifiedIds: string[] = [];
      for (const m of msgs) {
        if (!idSet.has(m.id)) continue;
        // Double-check marker so an arbitrary production ID can never be removed.
        const hasTestMarker =
          m.id.startsWith('tc_') ||
          (typeof (m as any).testId === 'string' && (m as any).testId.startsWith('tc_')) ||
          (typeof (m as any).proactiveEventId === 'string' &&
            String((m as any).proactiveEventId).startsWith('tc_'));
        if (hasTestMarker) {
          verifiedIds.push(m.id);
        } else {
          skippedCount += 1;
        }
      }
      if (verifiedIds.length > 0) {
        const count = await deleteChatMessagesBatch(verifiedIds, charId);
        deletedCount += count;
        verifiedIds.forEach((id) => deletedIds.add(id));
      }
    } catch (err: any) {
      errors.push(err?.message || `清理角色 ${charId} 测试消息失败`);
    }
  }

  if (deletedIds.size > 0) {
    const remaining = tracked.filter((r) => !(r.kind === 'chat_message' && deletedIds.has(r.id)));
    writeTestStorage(TEST_TRACKED_RECORDS_KEY, remaining);
  }

  return { deletedCount, skippedCount, errors };
}
