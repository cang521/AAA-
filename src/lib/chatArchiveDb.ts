import { ChatMessage } from '../types';
import { getDb, subscribeChatDb } from './chatDb';

export interface AiArchiveConfig {
  characterId: string;
  autoArchiveFrequency: 'off' | 'daily' | 'weekly' | 'monthly';
  searchMode: 'off' | 'auto' | 'deep';
  contextMessageCount?: number; // Custom normal chat context window limit (default 100)
  lastArchivedMessageId?: string;
  lastArchivedTimestamp?: number;
  lastArchivedAt?: number;
  archiveStatus: 'idle' | 'pending' | 'running' | 'completed' | 'failed';
  archiveVersion: number;
  lastFailedError?: string;
  pendingCount: number;
  archivedTotalCount: number;
}

export interface ChatHistoryIndexEntry {
  id: string;
  characterId: string;
  startMessageId: string;
  endMessageId: string;
  startTimestamp: number;
  endTimestamp: number;
  topic: string;
  keywords: string[];
  summary: string;
  messageCount: number;
  createdTimestamp: number;
}

const DB_NAME = 'PhoneSimArchiveDB_v1';
const DB_VERSION = 1;
const STORE_CONFIGS = 'ai_archive_configs';
const STORE_ARCHIVES = 'ai_archived_messages';
const STORE_INDEXES = 'ai_history_indexes';

let dbPromise: Promise<IDBDatabase> | null = null;
const configListeners = new Set<() => void>();
const continuousArchiveTimers = new Map<string, ReturnType<typeof setTimeout>>();
let stopContinuousArchive: (() => void) | null = null;

export function subscribeArchiveDb(callback: () => void) {
  configListeners.add(callback);
  return () => {
    configListeners.delete(callback);
  };
}

function notifyArchiveChange() {
  configListeners.forEach((fn) => {
    try {
      fn();
    } catch (e) {
      console.error('ArchiveDb listener error:', e);
    }
  });
}

function getArchiveDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB is not supported in this environment'));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains(STORE_CONFIGS)) {
        db.createObjectStore(STORE_CONFIGS, { keyPath: 'characterId' });
      }

      if (!db.objectStoreNames.contains(STORE_ARCHIVES)) {
        const store = db.createObjectStore(STORE_ARCHIVES, { keyPath: 'id' });
        store.createIndex('by_character', 'characterId', { unique: false });
        store.createIndex('by_character_time', ['characterId', 'timestamp'], { unique: false });
      }

      if (!db.objectStoreNames.contains(STORE_INDEXES)) {
        const store = db.createObjectStore(STORE_INDEXES, { keyPath: 'id' });
        store.createIndex('by_character', 'characterId', { unique: false });
        store.createIndex('by_character_time', ['characterId', 'startTimestamp'], { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      console.error('Archive IndexedDB open error:', request.error);
      reject(request.error);
    };
  });

  return dbPromise;
}

/**
  Fetch archive configuration and status for a specific AI Character
 */
export async function getAiArchiveConfig(characterId: string): Promise<AiArchiveConfig> {
  const db = await getArchiveDb();
  return new Promise((resolve) => {
    const tx = db.transaction([STORE_CONFIGS], 'readonly');
    const store = tx.objectStore(STORE_CONFIGS);
    const req = store.get(characterId);

    req.onsuccess = () => {
      const existing = req.result as AiArchiveConfig | undefined;
      if (existing) {
        resolve({
          autoArchiveFrequency: 'weekly',
          searchMode: 'auto',
          archiveStatus: 'idle',
          archiveVersion: 1,
          pendingCount: 0,
          archivedTotalCount: 0,
          ...existing,
          contextMessageCount:
            typeof existing.contextMessageCount === 'number' && existing.contextMessageCount > 0
              ? existing.contextMessageCount
              : 100,
        });
      } else {
        const defaultConfig: AiArchiveConfig = {
          characterId,
          autoArchiveFrequency: 'weekly',
          searchMode: 'auto',
          contextMessageCount: 100,
          archiveStatus: 'idle',
          archiveVersion: 1,
          pendingCount: 0,
          archivedTotalCount: 0,
        };
        resolve(defaultConfig);
      }
    };

    req.onerror = () => {
      resolve({
        characterId,
        autoArchiveFrequency: 'weekly',
        searchMode: 'auto',
        contextMessageCount: 100,
        archiveStatus: 'idle',
        archiveVersion: 1,
        pendingCount: 0,
        archivedTotalCount: 0,
      });
    };
  });
}

/**
 * Lightweight local evaluator to determine if historical chat searching is necessary.
 * 1. Mode 'off': Always returns false.
 * 2. Mode 'auto': Returns false for short casual chatter or when the query keywords are ALREADY
 *    present in the current conversationHistory window. Returns true when past info is referenced.
 * 3. Mode 'deep': Always returns true.
 */
export function shouldSearchChatHistory(
  userQuery: string,
  conversationHistory: Array<{ text?: string }> = [],
  mode: 'off' | 'auto' | 'deep' = 'auto'
): boolean {
  if (mode === 'off') return false;
  if (!userQuery || userQuery.trim().length < 2) return false;
  if (mode === 'deep') return true;

  const q = userQuery.trim().toLowerCase();

  // Filter out short casual chatter (<= 4 chars without explicit recall indicators)
  if (q.length <= 4 && !/记得|上次|之前|以前|曾经|过去|过往|当时/i.test(q)) {
    return false;
  }

  // Recall indicators regex
  const recallTriggerRegex =
    /(还记得|不记得|记不记得|记的|上次|之前|以前|曾经|去年|上个月|上周|前几天|说过的|提过的|讲过的|跟我说过|对我说过|是什么来着|叫什么来着|什么名字来着|那天|当时|那次|那件事|那个项目|那个客户|哪个)/i;

  if (!recallTriggerRegex.test(q)) {
    return false;
  }

  // Extract core search terms to check if current conversationHistory already covers them
  const cleanTerms = q
    .replace(/(还记得|不记得|记不记得|记的|上次|之前|以前|曾经|去年|上个月|上周|前几天|说过的|提过的|讲过的|跟我说过|对我说过|是什么来着|叫什么来着|什么名字来着|你|我|他|她|的|了|过|在|吗|呢|吧|啊|么|你还|回忆|记不起)/gi, ' ')
    .replace(/[，。！？、~～…\n\r\t\(\)\[\]\{\}":;]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length >= 2);

  if (cleanTerms.length > 0 && conversationHistory.length > 0) {
    const historyText = conversationHistory.map((m) => m.text || '').join(' ').toLowerCase();
    const allTermsCovered = cleanTerms.every((term) => historyText.includes(term));
    if (allTermsCovered) {
      // All search terms are already present in current conversation history! Skip past history search!
      return false;
    }
  }

  return true;
}

/**
 * Save / update archive configuration for an AI character
 */
export async function saveAiArchiveConfig(config: AiArchiveConfig): Promise<void> {
  const db = await getArchiveDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_CONFIGS], 'readwrite');
    const store = tx.objectStore(STORE_CONFIGS);
    const req = store.put(config);

    req.onsuccess = () => {
      notifyArchiveChange();
      resolve();
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Count unarchived pending messages for an AI character from primary chat DB
 */
export async function getPendingMessageCount(
  characterId: string,
  _lastArchivedTimestamp = 0
): Promise<number> {
  try {
    const primaryDb = await getDb();
    const primaryIds = await new Promise<string[]>((resolve) => {
      const tx = primaryDb.transaction(['messages'], 'readonly');
      const store = tx.objectStore('messages');
      const req = store.index('by_character').getAllKeys(characterId);
      req.onsuccess = () => resolve((req.result || []).map(String));
      req.onerror = () => resolve([]);
    });
    const archiveDb = await getArchiveDb();
    const archivedIds = await new Promise<Set<string>>((resolve) => {
      const tx = archiveDb.transaction([STORE_ARCHIVES], 'readonly');
      const req = tx.objectStore(STORE_ARCHIVES).index('by_character').getAllKeys(characterId);
      req.onsuccess = () => resolve(new Set((req.result || []).map(String)));
      req.onerror = () => resolve(new Set());
    });
    return primaryIds.reduce((count, id) => count + (archivedIds.has(id) ? 0 : 1), 0);
  } catch (e) {
    console.warn('Error counting pending messages:', e);
    return 0;
  }
}

/**
 * Extract keywords and topic summary for a chunk of messages
 */
function generateChunkIndex(
  characterId: string,
  chunkMsgs: ChatMessage[]
): ChatHistoryIndexEntry {
  const first = chunkMsgs[0];
  const last = chunkMsgs[chunkMsgs.length - 1];

  const allText = chunkMsgs.map((m) => m.text).join(' ');
  const cleanText = allText.toLowerCase().replace(/[，。！？、~～…\n\r\t\(\)\[\]\{\}":;]/g, ' ');

  // Extract bi-grams and distinct terms
  const terms = cleanText.split(/\s+/).filter((t) => t.length >= 2);
  const chinese = cleanText.replace(/[^\u4e00-\u9fa5]/g, '');
  if (chinese.length >= 2) {
    for (let i = 0; i < chinese.length - 1; i++) {
      terms.push(chinese.slice(i, i + 2));
    }
  }

  const stopWords = new Set(['这个', '那个', '什么', '怎么', '我们', '你们', '他们', '可以', '一下', '就是', '还有', '如果', '因为']);
  const uniqueKeywords = Array.from(new Set(terms.filter((t) => t.length >= 2 && !stopWords.has(t)))).slice(0, 20);

  const firstUserMsg = chunkMsgs.find((m) => m.sender === 'user');
  const topic = firstUserMsg
    ? firstUserMsg.text.slice(0, 30) + (firstUserMsg.text.length > 30 ? '...' : '')
    : `对话记录 (${new Date(first.timestamp).toLocaleDateString()})`;

  const snippet = chunkMsgs
    .slice(0, 4)
    .map((m) => `${m.sender === 'user' ? '用户' : 'AI'}: ${m.text.slice(0, 40)}`)
    .join(' | ');

  return {
    id: `idx_${characterId}_${first.timestamp}_${last.timestamp}`,
    characterId,
    startMessageId: first.id,
    endMessageId: last.id,
    startTimestamp: first.timestamp,
    endTimestamp: last.timestamp,
    topic,
    keywords: uniqueKeywords,
    summary: snippet,
    messageCount: chunkMsgs.length,
    createdTimestamp: Date.now(),
  };
}

/**
 * Perform incremental archiving for an AI character
 * Safety Guarantee: Raw messages in primary STORE_MESSAGES are NOT deleted!
 */
export async function performIncrementalArchive(
  characterId: string,
  isManual = false
): Promise<{ archivedCount: number; status: string; error?: string }> {
  const currentConfig = await getAiArchiveConfig(characterId);

  if (currentConfig.archiveStatus === 'running' && !isManual) {
    return { archivedCount: 0, status: 'running' };
  }

  // Update status to running
  await saveAiArchiveConfig({
    ...currentConfig,
    archiveStatus: 'running',
    lastFailedError: undefined,
  });

  try {
    const primaryDb = await getDb();
    // Read the character's primary messages. We intentionally do not rely only
    // on a timestamp cursor: two bubbles can share the same millisecond and an
    // interrupted previous run can advance a cursor past an unwritten record.
    const primaryMessages: ChatMessage[] = await new Promise((resolve, reject) => {
      const tx = primaryDb.transaction(['messages'], 'readonly');
      const store = tx.objectStore('messages');
      const req = store.index('by_character').getAll(characterId);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });

    const archiveDb = await getArchiveDb();
    const archivedIds = await new Promise<Set<string>>((resolve) => {
      const tx = archiveDb.transaction([STORE_ARCHIVES], 'readonly');
      const req = tx.objectStore(STORE_ARCHIVES).index('by_character').getAllKeys(characterId);
      req.onsuccess = () => resolve(new Set((req.result || []).map(String)));
      req.onerror = () => resolve(new Set());
    });
    const newMessages = primaryMessages.filter((message) => !archivedIds.has(message.id));

    if (newMessages.length === 0) {
      await saveAiArchiveConfig({
        ...currentConfig,
        archiveStatus: 'completed',
        pendingCount: 0,
        archivedTotalCount: archivedIds.size,
        lastArchivedAt: Date.now(),
      });
      return { archivedCount: 0, status: 'completed' };
    }

    // Sort chronologically ascending
    newMessages.sort((a, b) => a.timestamp - b.timestamp);

    // 1. Write messages incrementally to STORE_ARCHIVES
    const archiveTx = archiveDb.transaction([STORE_ARCHIVES], 'readwrite');
    const archiveStore = archiveTx.objectStore(STORE_ARCHIVES);

    for (const msg of newMessages) {
      archiveStore.put(msg);
    }

    await new Promise<void>((res, rej) => {
      archiveTx.oncomplete = () => res();
      archiveTx.onerror = () => rej(archiveTx.error);
    });

    // 2. Build lightweight index entries incrementally for new messages (chunks of 40)
    const CHUNK_SIZE = 40;
    const newIndexes: ChatHistoryIndexEntry[] = [];

    for (let i = 0; i < newMessages.length; i += CHUNK_SIZE) {
      const chunk = newMessages.slice(i, i + CHUNK_SIZE);
      if (chunk.length > 0) {
        newIndexes.push(generateChunkIndex(characterId, chunk));
      }
    }

    if (newIndexes.length > 0) {
      const indexTx = archiveDb.transaction([STORE_INDEXES], 'readwrite');
      const indexStore = indexTx.objectStore(STORE_INDEXES);

      for (const idx of newIndexes) {
        indexStore.put(idx);
      }

      await new Promise<void>((res, rej) => {
        indexTx.oncomplete = () => res();
        indexTx.onerror = () => rej(indexTx.error);
      });
    }

    // 3. Update archive cursor & state safely
    const lastMsg = newMessages[newMessages.length - 1];
    const updatedConfig: AiArchiveConfig = {
      ...currentConfig,
      lastArchivedMessageId: lastMsg.id,
      lastArchivedTimestamp: lastMsg.timestamp,
      lastArchivedAt: Date.now(),
      archiveStatus: 'completed',
      pendingCount: 0,
      archivedTotalCount: archivedIds.size + newMessages.length,
      lastFailedError: undefined,
    };

    await saveAiArchiveConfig(updatedConfig);
    return { archivedCount: newMessages.length, status: 'completed' };
  } catch (err: any) {
    console.error(`[ChatArchive] Incremental archive failed for ${characterId}:`, err);
    const errorMsg = err?.message || '文件或数据库写入失败';

    await saveAiArchiveConfig({
      ...currentConfig,
      archiveStatus: 'failed',
      lastFailedError: errorMsg,
    });

    return { archivedCount: 0, status: 'failed', error: errorMsg };
  }
}

/**
 * Check auto-archive schedules across all characters and run matured tasks
 */
export async function checkAndRunScheduledArchives(characterIds: string[]): Promise<void> {
  if (!characterIds || characterIds.length === 0) return;

  const now = Date.now();
  const DAY_MS = 24 * 3600 * 1000;
  const WEEK_MS = 7 * DAY_MS;
  const MONTH_MS = 30 * DAY_MS;

  for (const charId of characterIds) {
    try {
      const config = await getAiArchiveConfig(charId);
      if (config.autoArchiveFrequency === 'off') continue;

      const lastAt = config.lastArchivedAt || 0;
      let isDue = false;

      if (config.autoArchiveFrequency === 'daily' && now - lastAt >= DAY_MS) {
        isDue = true;
      } else if (config.autoArchiveFrequency === 'weekly' && now - lastAt >= WEEK_MS) {
        isDue = true;
      } else if (config.autoArchiveFrequency === 'monthly' && now - lastAt >= MONTH_MS) {
        isDue = true;
      }

      if (isDue) {
        console.log(`[ChatArchive] Auto-archive triggered for character: ${charId}`);
        await performIncrementalArchive(charId, false);
      }
    } catch (e) {
      console.warn(`[ChatArchive] Scheduled archive check failed for ${charId}:`, e);
    }
  }
}

/**
 * Real automatic archive: once a message is durably committed to ChatDB, queue
 * a short debounced incremental archive for that character. The selected
 * daily/weekly/monthly value remains a full integrity-audit interval; it is no
 * longer the only moment when a safety copy is made.
 */
export function startContinuousArchiveProtection(): () => void {
  if (stopContinuousArchive) return stopContinuousArchive;

  const unsubscribe = subscribeChatDb((event) => {
    if (!event || (event.type !== 'message_saved' && event.type !== 'message_updated' && event.type !== 'turn_replaced')) {
      return;
    }
    const characterId = event.characterId;
    const existing = continuousArchiveTimers.get(characterId);
    if (existing) clearTimeout(existing);
    continuousArchiveTimers.set(
      characterId,
      setTimeout(async () => {
        continuousArchiveTimers.delete(characterId);
        try {
          const config = await getAiArchiveConfig(characterId);
          if (config.autoArchiveFrequency !== 'off') {
            await performIncrementalArchive(characterId, false);
          }
        } catch (error) {
          console.error(`[ChatArchive] Continuous archive failed for ${characterId}:`, error);
        }
      }, 1500)
    );
  });

  stopContinuousArchive = () => {
    unsubscribe();
    for (const timer of continuousArchiveTimers.values()) clearTimeout(timer);
    continuousArchiveTimers.clear();
    stopContinuousArchive = null;
  };
  return stopContinuousArchive;
}

/**
 * Query lightweight index and retrieve relevant archived chat segments (<5ms response)
 */
export async function recallArchivedHistory(
  characterId: string,
  userQuery: string,
  mode: 'off' | 'auto' | 'deep' = 'auto'
): Promise<{ recalledText: string; matchedCount: number; durationMs: number }> {
  const startTime = Date.now();

  if (mode === 'off' || !userQuery || userQuery.trim().length < 2) {
    return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime };
  }

  try {
    const archiveDb = await getArchiveDb();

    // Load lightweight indexes for this character
    const indexes: ChatHistoryIndexEntry[] = await new Promise((resolve) => {
      const tx = archiveDb.transaction([STORE_INDEXES], 'readonly');
      const store = tx.objectStore(STORE_INDEXES);
      const index = store.index('by_character');
      const req = index.getAll(characterId);

      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });

    if (indexes.length === 0) {
      return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime };
    }

    // Clean query & extract search terms
    const cleanQuery = userQuery.toLowerCase();
    const terms = cleanQuery.replace(/[，。！？、~～…\n\r\t\(\)\[\]\{\}":;]/g, ' ').split(/\s+/).filter((t) => t.length >= 2);
    const chinese = cleanQuery.replace(/[^\u4e00-\u9fa5]/g, '');
    if (chinese.length >= 2) {
      for (let i = 0; i < chinese.length - 1; i++) {
        terms.push(chinese.slice(i, i + 2));
      }
    }

    const searchTerms = Array.from(new Set(terms)).filter((t) => t.length >= 2);
    if (searchTerms.length === 0) {
      return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime };
    }

    // Match query keywords against lightweight index entries
    const scoredIndexes: Array<{ idx: ChatHistoryIndexEntry; score: number }> = [];

    for (const idxEntry of indexes) {
      let score = 0;

      for (const term of searchTerms) {
        if (idxEntry.keywords.some((k) => k.includes(term))) {
          score += 3;
        }
        if (idxEntry.topic.toLowerCase().includes(term)) {
          score += 5;
        }
        if (idxEntry.summary.toLowerCase().includes(term)) {
          score += 2;
        }
      }

      if (score > 0) {
        scoredIndexes.push({ idx: idxEntry, score });
      }
    }

    if (scoredIndexes.length === 0) {
      return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime };
    }

    // Sort by match score descending
    scoredIndexes.sort((a, b) => b.score - a.score);

    // Limit top chunks: 2 chunks for auto mode, 5 chunks for deep mode
    const topChunks = scoredIndexes.slice(0, mode === 'deep' ? 5 : 2);

    // Fetch raw archived messages corresponding to these top matched index chunks ONLY
    const matchedMessages: ChatMessage[] = [];

    for (const chunkItem of topChunks) {
      const chunkMsgs: ChatMessage[] = await new Promise((resolve) => {
        const tx = archiveDb.transaction([STORE_ARCHIVES], 'readonly');
        const store = tx.objectStore(STORE_ARCHIVES);
        const index = store.index('by_character_time');

        const keyRange = IDBKeyRange.bound(
          [characterId, chunkItem.idx.startTimestamp],
          [characterId, chunkItem.idx.endTimestamp]
        );

        const req = index.getAll(keyRange);
        req.onsuccess = () => resolve(req.result || []);
        req.onerror = () => resolve([]);
      });

      matchedMessages.push(...chunkMsgs);
    }

    if (matchedMessages.length === 0) {
      return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime };
    }

    // Format concise historical context text
    const formattedSnippet = matchedMessages
      .slice(0, mode === 'deep' ? 12 : 6)
      .map((m) => `[${new Date(m.timestamp).toLocaleDateString()} ${m.sender === 'user' ? '用户' : 'AI'}]: ${m.text}`)
      .join('\n');

    const recalledText = `【历史归档记忆参考】\n${formattedSnippet}`;

    return {
      recalledText,
      matchedCount: matchedMessages.length,
      durationMs: Date.now() - startTime,
    };
  } catch (e) {
    console.warn('[ChatArchive] Memory recall error:', e);
    return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime };
  }
}

// Archive is a replica. Only return matching live IDs, never resurrect deletions.
export async function verifiedArchiveIds(characterId: string, rows: ChatMessage[]) {
  const db = await getArchiveDb();
  const store = db.transaction(STORE_ARCHIVES, 'readonly').objectStore(STORE_ARCHIVES);
  const ids = new Set<string>();
  await Promise.all(rows.map(row => new Promise<void>((resolve,reject) => {
    const req = store.get(row.id);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const old = req.result;
      if (old?.characterId === characterId && old.text === row.text && old.sender === row.sender) ids.add(row.id);
      resolve();
    };
  })));
  return ids;
}
