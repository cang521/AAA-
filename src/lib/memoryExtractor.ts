import { apiFetch } from './localBackend';
import { loadCharacters } from './storage';
import { updateCharacterById, updateCharacterByIdIfExists } from './characterPersistence';
import {
  AiCharacter,
  CharacterMemoryMeta,
  ChatMessage,
  MemoryConsolidationItem,
  MemoryConsolidationPlan,
  MemoryExtractDecision,
  UserProfile,
} from '../types';
import {
  classifyMemoryCategoryAndTier,
  cleanPseudoMemories,
  getMemoryMeta,
  hasExplicitRememberIntent,
  isDuplicateMemory,
  isManualProtectedMemory,
  isPseudoMemory,
  pruneMemoryMetadata,
  sanitizeAndValidateMemoryOperations,
  selectTieredMemoriesForPrompt,
  stripMechanicalMemoryPrefix,
  VALID_MEMORY_CATEGORIES,
} from './memoryUtils';

export {
  classifyMemoryCategoryAndTier,
  cleanPseudoMemories,
  getMemoryMeta,
  hasExplicitRememberIntent,
  isDuplicateMemory,
  isManualProtectedMemory,
  isPseudoMemory,
  pruneMemoryMetadata,
  selectTieredMemoriesForPrompt,
};

export const MEMORY_EXTRACT_BATCH_THRESHOLD = 10;
export const MEMORY_EXTRACT_RECENT_WINDOW = 24;
const MEMORY_BUFFERS_STORAGE_KEY = 'ai_phone_memory_extract_buffers_v1';
const MAX_PROCESSED_TURN_KEYS = 50;

export interface PendingMemoryTurn {
  turnKey: string;
  text: string;
  timestamp: number;
}

export interface CharacterMemoryBufferState {
  pendingTurns: PendingMemoryTurn[];
  processedTurnKeys: string[];
}

export interface SmartMemoryExtractParams {
  character: AiCharacter;
  combinedUserText: string;
  recentMessages: ChatMessage[];
  userProfile?: UserProfile;
  apiConfig?: any;
  turnKey?: string;
  isReroll?: boolean;
  onUpdateCharacterMemories?: (
    updatedMemories: string[],
    updatedMeta?: Record<string, CharacterMemoryMeta>
  ) => void;
}

const inFlightCharacters = new Set<string>();

function readAllMemoryBuffers(): Record<string, CharacterMemoryBufferState> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(MEMORY_BUFFERS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, CharacterMemoryBufferState>;
  } catch {
    return {};
  }
}

function writeAllMemoryBuffers(buffers: Record<string, CharacterMemoryBufferState>): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(MEMORY_BUFFERS_STORAGE_KEY, JSON.stringify(buffers));
  } catch (err) {
    console.warn('[SmartMemoryExtractor] Failed to persist memory extract buffers:', err);
  }
}

function getOrCreateCharacterBuffer(
  buffers: Record<string, CharacterMemoryBufferState>,
  characterId: string
): CharacterMemoryBufferState {
  const existing = buffers[characterId];
  if (existing && Array.isArray(existing.pendingTurns)) {
    return {
      pendingTurns: existing.pendingTurns.filter(
        (t) => t && typeof t.text === 'string' && typeof t.turnKey === 'string'
      ),
      processedTurnKeys: Array.isArray(existing.processedTurnKeys)
        ? existing.processedTurnKeys.filter((k) => typeof k === 'string')
        : [],
    };
  }
  return { pendingTurns: [], processedTurnKeys: [] };
}

/**
 * Remove all buffered extraction state when a character is deleted.
 */
export function clearCharacterMemoryBuffer(characterId: string): void {
  if (!characterId) return;
  inFlightCharacters.delete(characterId);
  const buffers = readAllMemoryBuffers();
  if (characterId in buffers) {
    delete buffers[characterId];
    writeAllMemoryBuffers(buffers);
  }
}

/**
 * Inspect pending buffered user turns for a character (used for diagnostics/tests).
 */
export function getCharacterMemoryBufferState(characterId: string): CharacterMemoryBufferState {
  const buffers = readAllMemoryBuffers();
  return getOrCreateCharacterBuffer(buffers, characterId);
}

function resolveCurrentTargetIndex(
  targetIndex: number | null | undefined,
  sentSnapshotMemories: string[],
  latestMemories: string[]
): number {
  if (typeof targetIndex !== 'number' || !Number.isInteger(targetIndex)) return -1;
  if (targetIndex < 0 || targetIndex >= sentSnapshotMemories.length) return -1;
  const expectedText = sentSnapshotMemories[targetIndex];
  if (latestMemories[targetIndex] === expectedText) {
    return targetIndex;
  }
  return latestMemories.findIndex((m) => m === expectedText);
}

/**
 * Apply memoryOperations returned inside the single main chat API response locally.
 * - Never calls any external/language API.
 * - Respects autoExtractMemoryEnabled === false (ignores all operations immediately).
 * - Enforces at most 1 operation per turn, importance >= 85, confidence >= 0.85,
 *   manual memory protection, and duplicate checks.
 */
export async function applyMemoryOperationsFromReply(params: {
  characterId: string;
  autoExtractMemoryEnabled?: boolean;
  isReroll?: boolean;
  sentSnapshotMemories?: string[];
  operations?: MemoryExtractDecision[];
}): Promise<{ applied: boolean; updatedMemories?: string[] }> {
  const {
    characterId,
    autoExtractMemoryEnabled,
    isReroll,
    sentSnapshotMemories = [],
    operations,
  } = params;

  if (!characterId || autoExtractMemoryEnabled === false || isReroll) {
    return { applied: false };
  }
  if (!Array.isArray(operations) || operations.length === 0) {
    return { applied: false };
  }

  let applied = false;
  let updatedMemories: string[] | undefined;

  await updateCharacterByIdIfExists(characterId, (freshChar) => {
    if (freshChar.autoExtractMemoryEnabled === false) {
      return freshChar;
    }

    const nextMemories = [...(freshChar.memories || [])];
    const nextMeta: Record<string, CharacterMemoryMeta> = {
      ...(freshChar.memoryMetadata || {}),
    };

    // Re-map targetIndex if list shifted while main request was in flight
    const remappedOps = operations.map((op) => {
      if (
        (op.action === 'merge' || op.action === 'replace') &&
        typeof op.targetIndex === 'number'
      ) {
        const resolved = resolveCurrentTargetIndex(
          op.targetIndex,
          sentSnapshotMemories,
          nextMemories
        );
        return { ...op, targetIndex: resolved >= 0 ? resolved : null };
      }
      return op;
    });

    const validOps = sanitizeAndValidateMemoryOperations(
      remappedOps,
      nextMemories,
      nextMeta,
      1
    );
    if (validOps.length === 0) {
      return freshChar;
    }

    const decision = validOps[0];
    const { category, tier } = classifyMemoryCategoryAndTier(
      decision.content,
      decision.category,
      'auto'
    );

    if (
      (decision.action === 'merge' || decision.action === 'replace') &&
      typeof decision.targetIndex === 'number' &&
      decision.targetIndex >= 0 &&
      decision.targetIndex < nextMemories.length
    ) {
      const oldText = nextMemories[decision.targetIndex];
      if (isManualProtectedMemory(nextMeta, oldText)) {
        return freshChar;
      }
      nextMemories[decision.targetIndex] = decision.content;
      if (oldText !== decision.content) {
        delete nextMeta[oldText];
      }
      nextMeta[decision.content] = {
        tier,
        category,
        source: 'auto',
        importance: decision.importance,
        updatedAt: Date.now(),
      };
      applied = true;
    } else if (decision.action === 'add') {
      nextMemories.push(decision.content);
      nextMeta[decision.content] = {
        tier,
        category,
        source: 'auto',
        importance: decision.importance,
        updatedAt: Date.now(),
      };
      applied = true;
    }

    if (!applied) {
      return freshChar;
    }

    updatedMemories = nextMemories;
    return {
      ...freshChar,
      memories: nextMemories,
      memoryMetadata: pruneMemoryMetadata(nextMemories, nextMeta),
    };
  });

  return { applied, updatedMemories };
}

/**
 * @deprecated Normal private chat MUST NOT call this standalone extraction API.
 * Memory judgment is now executed inside the single main /api/gemini/chat response via applyMemoryOperationsFromReply.
 */
export async function triggerSmartMemoryExtraction(params: SmartMemoryExtractParams): Promise<void> {
  const {
    character,
    combinedUserText,
    recentMessages,
    userProfile,
    apiConfig,
    turnKey,
    isReroll,
    onUpdateCharacterMemories,
  } = params;

  if (!character?.id || !combinedUserText) return;
  if (isReroll) return;
  if (character.autoExtractMemoryEnabled === false) return;

  const trimmedInput = combinedUserText.trim();
  if (trimmedInput.length < 2) return;

  const effectiveTurnKey =
    turnKey ||
    `turn_${character.id}_${Date.now()}_${trimmedInput.slice(0, 24)}`;

  const buffers = readAllMemoryBuffers();
  const charBuffer = getOrCreateCharacterBuffer(buffers, character.id);

  // Prevent duplicate counting for the same turn
  if (charBuffer.processedTurnKeys.includes(effectiveTurnKey)) {
    return;
  }

  const isExplicit = hasExplicitRememberIntent(trimmedInput);
  charBuffer.pendingTurns.push({
    turnKey: effectiveTurnKey,
    text: trimmedInput,
    timestamp: Date.now(),
  });
  charBuffer.processedTurnKeys = [
    ...charBuffer.processedTurnKeys.slice(-(MAX_PROCESSED_TURN_KEYS - 1)),
    effectiveTurnKey,
  ];

  // Normal turns wait until 10 user messages accumulate
  if (!isExplicit && charBuffer.pendingTurns.length < MEMORY_EXTRACT_BATCH_THRESHOLD) {
    buffers[character.id] = charBuffer;
    writeAllMemoryBuffers(buffers);
    return;
  }

  if (inFlightCharacters.has(character.id)) {
    // Another extraction is currently running for this character; keep buffered turns for next round
    buffers[character.id] = charBuffer;
    writeAllMemoryBuffers(buffers);
    return;
  }

  const bufferedUserMessages = [...charBuffer.pendingTurns];
  charBuffer.pendingTurns = [];
  buffers[character.id] = charBuffer;
  writeAllMemoryBuffers(buffers);

  inFlightCharacters.add(character.id);
  try {
    // Always read latest character snapshot from storage before dispatching
    const latestChar =
      loadCharacters().find((c) => c.id === character.id) || character;
    if (latestChar.autoExtractMemoryEnabled === false) return;

    const sentSnapshotMemories = [...(latestChar.memories || [])];
    const protectedIndices: number[] = [];
    sentSnapshotMemories.forEach((mem, idx) => {
      if (isManualProtectedMemory(latestChar.memoryMetadata, mem)) {
        protectedIndices.push(idx);
      }
    });

    const contextWindowMessages = (Array.isArray(recentMessages) ? recentMessages : [])
      .slice(-MEMORY_EXTRACT_RECENT_WINDOW)
      .map((m) => ({
        sender: m.sender,
        text: m.text,
      }));

    const triggerReason = isExplicit ? 'explicit_remember' : 'batch_buffer';

    const res = await apiFetch('/api/gemini/extract-memories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        character: {
          id: latestChar.id,
          name: latestChar.name,
          persona: latestChar.persona,
          relationship: latestChar.relationship,
        },
        triggerReason,
        bufferedUserMessages: bufferedUserMessages.map((b) => ({
          text: b.text,
          timestamp: b.timestamp,
        })),
        userMessage: trimmedInput,
        recentMessages: contextWindowMessages,
        existingMemories: sentSnapshotMemories,
        protectedIndices,
        userProfile: { name: userProfile?.name },
        apiConfig,
      }),
    });

    if (!res.ok) return;

    const data = await res.json();
    const rawDecisions: MemoryExtractDecision[] = Array.isArray(data?.decisions)
      ? data.decisions
      : [];

    if (!data?.success || rawDecisions.length === 0) {
      return;
    }

    let finalAppliedMemories: string[] | null = null;
    let finalAppliedMeta: Record<string, CharacterMemoryMeta> | undefined;

    await updateCharacterByIdIfExists(latestChar.id, (freshChar) => {
      const nextMemories = [...(freshChar.memories || [])];
      const nextMeta: Record<string, CharacterMemoryMeta> = {
        ...(freshChar.memoryMetadata || {}),
      };
      let changed = false;
      let addedCount = 0;
      const maxAdds = isExplicit ? 3 : 2;

      for (const decision of rawDecisions) {
        if (!decision || decision.action === 'ignore') continue;
        if (typeof decision.importance !== 'number' || decision.importance < 85) continue;
        if (typeof decision.confidence !== 'number' || decision.confidence < 0.85) continue;

        const cleanContent = stripMechanicalMemoryPrefix(decision.content || '');
        if (!cleanContent || isPseudoMemory(cleanContent)) continue;

        const { category, tier } = classifyMemoryCategoryAndTier(
          cleanContent,
          decision.category,
          'auto',
          isExplicit
        );

        if (decision.action === 'merge' || decision.action === 'replace') {
          const resolvedIdx = resolveCurrentTargetIndex(
            decision.targetIndex,
            sentSnapshotMemories,
            nextMemories
          );
          if (resolvedIdx >= 0) {
            const oldText = nextMemories[resolvedIdx];
            // Never automatically overwrite or delete manually added/edited memories
            if (isManualProtectedMemory(nextMeta, oldText)) {
              continue;
            }
            if (!isDuplicateMemory(nextMemories, cleanContent, resolvedIdx)) {
              nextMemories[resolvedIdx] = cleanContent;
              if (oldText !== cleanContent) {
                delete nextMeta[oldText];
              }
              nextMeta[cleanContent] = {
                tier,
                category,
                source: 'auto',
                importance: decision.importance,
                updatedAt: Date.now(),
              };
              changed = true;
            }
            continue;
          }
          // Fall through only if target disappeared and explicit remember was requested
          if (!isExplicit) continue;
        }

        if (addedCount >= maxAdds) continue;
        if (!isDuplicateMemory(nextMemories, cleanContent)) {
          nextMemories.push(cleanContent);
          nextMeta[cleanContent] = {
            tier,
            category,
            source: 'auto',
            importance: decision.importance,
            updatedAt: Date.now(),
          };
          addedCount++;
          changed = true;
        }
      }

      if (!changed) {
        return freshChar;
      }

      const prunedMeta = pruneMemoryMetadata(nextMemories, nextMeta);
      finalAppliedMemories = nextMemories;
      finalAppliedMeta = prunedMeta;

      return {
        ...freshChar,
        memories: nextMemories,
        memoryMetadata: prunedMeta,
      };
    });

    if (finalAppliedMemories && onUpdateCharacterMemories) {
      onUpdateCharacterMemories(finalAppliedMemories, finalAppliedMeta);
    }
  } catch (err) {
    console.warn('[SmartMemoryExtractor] Smart memory extraction failed:', err);
  } finally {
    inFlightCharacters.delete(character.id);
  }
}

/**
 * Analyze existing character memories and return a structured consolidation proposal
 * WITHOUT mutating any stored memories.
 */
export async function analyzeMemoriesForConsolidation(params: {
  character: AiCharacter;
  userProfile?: UserProfile;
  apiConfig?: any;
}): Promise<{
  plan: MemoryConsolidationPlan;
  snapshotMemories: string[];
}> {
  const { character, userProfile, apiConfig } = params;
  const snapshotMemories = [...(character.memories || [])];

  if (snapshotMemories.length === 0) {
    return {
      snapshotMemories: [],
      plan: {
        summary: '当前角色暂无长期记忆可供整理。',
        items: [],
      },
    };
  }

  const protectedIndices: number[] = [];
  const memoryDetails = snapshotMemories.map((mem, idx) => {
    const meta = getMemoryMeta(character.memoryMetadata, mem);
    if (meta.source === 'manual') protectedIndices.push(idx);
    return {
      index: idx,
      text: mem,
      category: meta.category,
      tier: meta.tier,
      source: meta.source,
    };
  });

  const res = await apiFetch('/api/gemini/consolidate-memories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      character: {
        id: character.id,
        name: character.name,
        persona: character.persona,
        relationship: character.relationship,
      },
      existingMemories: snapshotMemories,
      protectedIndices,
      memoryDetails,
      userProfile: { name: userProfile?.name },
      apiConfig,
    }),
  });

  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.success || !data?.plan || !Array.isArray(data.plan.items)) {
    throw new Error(data?.error || '整理记忆分析失败，未修改任何现有记忆');
  }

  // Ensure every original index 0..N-1 is represented cleanly in the preview plan
  const covered = new Set<number>();
  const normalizedItems: MemoryConsolidationItem[] = [];

  data.plan.items.forEach((raw: any, i: number) => {
    const indices = Array.isArray(raw?.targetIndices)
      ? Array.from(
          new Set<number>(
            raw.targetIndices.filter(
              (n: unknown): n is number =>
                typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < snapshotMemories.length
            )
          )
        )
      : [];
    if (indices.length === 0) return;

    const uniqueIndices = indices.filter((idx) => !covered.has(idx));
    if (uniqueIndices.length === 0) return;
    uniqueIndices.forEach((idx) => covered.add(idx));

    const hasManual = uniqueIndices.some((idx) =>
      isManualProtectedMemory(character.memoryMetadata, snapshotMemories[idx])
    );
    const beforeTexts = uniqueIndices.map((idx) => snapshotMemories[idx]);

    let action = raw.action as MemoryConsolidationItem['action'];
    if (!['keep', 'merge', 'update', 'delete'].includes(action)) {
      action = 'keep';
    }
    if (action === 'merge' && uniqueIndices.length < 2) {
      action = raw.afterText && raw.afterText !== beforeTexts[0] ? 'update' : 'keep';
    }

    const afterText =
      action === 'delete'
        ? undefined
        : stripMechanicalMemoryPrefix(
            typeof raw.afterText === 'string' && raw.afterText.trim()
              ? raw.afterText
              : beforeTexts[0]
          );

    const { category, tier } = classifyMemoryCategoryAndTier(
      afterText || beforeTexts[0],
      VALID_MEMORY_CATEGORIES.has(raw.category) ? raw.category : undefined,
      hasManual ? 'manual' : 'auto'
    );

    normalizedItems.push({
      id: typeof raw.id === 'string' && raw.id ? raw.id : `consolidate_${i}`,
      action,
      targetIndices: uniqueIndices,
      beforeTexts,
      afterText,
      category,
      tier: raw.tier === 'core' || raw.tier === 'normal' ? raw.tier : tier,
      reason: typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : '保持原样',
      confidence: typeof raw.confidence === 'number' ? raw.confidence : 0.9,
      hasManualProtected: hasManual,
    });
  });

  // Backfill any memory index omitted by the model as 'keep' so user sees 100% coverage
  snapshotMemories.forEach((mem, idx) => {
    if (!covered.has(idx)) {
      const meta = getMemoryMeta(character.memoryMetadata, mem);
      normalizedItems.push({
        id: `keep_backfill_${idx}`,
        action: 'keep',
        targetIndices: [idx],
        beforeTexts: [mem],
        afterText: mem,
        category: meta.category,
        tier: meta.tier,
        reason: '完整且有价值的已有记忆，建议保留',
        confidence: 1,
        hasManualProtected: meta.source === 'manual',
      });
    }
  });

  return {
    snapshotMemories,
    plan: {
      summary: typeof data.plan.summary === 'string' ? data.plan.summary : undefined,
      items: normalizedItems,
    },
  };
}

/**
 * Atomically apply user-confirmed consolidation items.
 * Verifies the character's memories still match snapshotMemories to avoid blind overwrites,
 * and leaves existing memories completely intact if persistence fails.
 */
export async function applyConsolidationPlan(params: {
  characterId: string;
  snapshotMemories: string[];
  plan: MemoryConsolidationPlan;
  confirmedItemIds: Set<string>;
}): Promise<{ characters: AiCharacter[]; updatedCharacter: AiCharacter }> {
  const { characterId, snapshotMemories, plan, confirmedItemIds } = params;

  const { characters, character: updatedCharacter } = await updateCharacterById(characterId, (latestChar) => {
    const currentMemories = latestChar.memories || [];
    if (
      currentMemories.length !== snapshotMemories.length ||
      currentMemories.some((m, i) => m !== snapshotMemories[i])
    ) {
      throw new Error('整理期间记忆列表已被其他操作修改，已中止覆盖并保留当前数据，请重新打开整理预览。');
    }

    const oldMeta = latestChar.memoryMetadata || {};
    const nextMeta: Record<string, CharacterMemoryMeta> = { ...oldMeta };

    // Map each original index to its confirmed transformation
    const replaceAt = new Map<number, { text: string; meta: CharacterMemoryMeta }>();
    const dropIndices = new Set<number>();

    for (const item of plan.items) {
      const isConfirmed = confirmedItemIds.has(item.id);
      if (!isConfirmed || item.action === 'keep') {
        continue;
      }

      if (item.action === 'delete') {
        item.targetIndices.forEach((idx) => dropIndices.add(idx));
        continue;
      }

      const finalAfter = stripMechanicalMemoryPrefix(item.afterText || '');
      if (!finalAfter || isPseudoMemory(finalAfter)) {
        continue;
      }

      const sortedIndices = [...item.targetIndices].sort((a, b) => a - b);
      const anchorIdx = sortedIndices[0];
      const anyManual = sortedIndices.some((idx) =>
        isManualProtectedMemory(oldMeta, currentMemories[idx])
      );

      replaceAt.set(anchorIdx, {
        text: finalAfter,
        meta: {
          tier: anyManual ? 'core' : item.tier,
          category: item.category,
          source: anyManual ? 'manual' : 'auto',
          updatedAt: Date.now(),
        },
      });
      sortedIndices.slice(1).forEach((idx) => dropIndices.add(idx));
    }

    const rebuilt: string[] = [];
    const seenNormalized = new Set<string>();

    for (let i = 0; i < currentMemories.length; i++) {
      if (dropIndices.has(i)) continue;

      const replacement = replaceAt.get(i);
      const candidateText = replacement ? replacement.text : currentMemories[i];
      const dedupeKey = candidateText.trim().toLowerCase();
      if (!dedupeKey || seenNormalized.has(dedupeKey)) {
        continue;
      }
      seenNormalized.add(dedupeKey);
      rebuilt.push(candidateText);

      if (replacement) {
        nextMeta[candidateText] = replacement.meta;
      }
    }

    return {
      ...latestChar,
      memories: rebuilt,
      memoryMetadata: pruneMemoryMetadata(rebuilt, nextMeta),
    };
  });

  return { characters, updatedCharacter };
}
