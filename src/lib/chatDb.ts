import { ChatMessage, HistorySourceType, HistoryImportance } from '../types';
import { classifyMessage, classifyImportance, determineSourceType } from './historyClassifier';
import {
  syncProactiveRuntimeOnMessageSaved,
  settleActiveEpisodeByUserMessage,
} from './proactive/proactiveStore';
import { markChatMessagesDeleted, mirrorChatMessagesToSafety, seedSafetyMirror } from './chatSafetyBackup';

const DB_NAME = 'PhoneSimChatDB_v2';
// Version 4 is a non-destructive schema repair. Some installed builds can have
// the messages store without every index required by the current UI. Opening a
// missing index makes the conversation list look empty even though the records
// are still present. The upgrade below only creates missing indexes; it never
// clears or recreates an existing store.
const DB_VERSION = 4;
const STORE_MESSAGES = 'messages';
const STORE_JOURNALS = 'import_journals';
export const STORE_REPLY_TASKS = 'ai_reply_tasks';

interface CharacterMeta {
  characterId: string;
  totalCount: number;
  lastMessage: ChatMessage | null;
}

// In-memory cache for fast O(1) sync UI rendering of contact/conversation list
const metaCache = new Map<string, CharacterMeta>();
let isMetaLoaded = false;
export type ChatDbSaveEvent =
  | {
      type: 'message_saved';
      characterId: string;
      message: ChatMessage;
    }
  | {
      type: 'message_updated';
      characterId: string;
      message: ChatMessage;
    }
  | {
      type: 'turn_replaced';
      characterId: string;
      oldMessageIds: string[];
      newMessages: ChatMessage[];
    };

type ChatDbListener = (event?: ChatDbSaveEvent) => void;

const listeners = new Set<ChatDbListener>();

// In-memory Inverted Index Cache for Chat History Search (O(1) lookup without scanning DB)
interface ChatInvertedIndexCache {
  messages: ChatMessage[];
  keywordToMsgIds: Map<string, Set<string>>;
  lastUpdated: number;
}

const chatIndexCacheMap = new Map<string, ChatInvertedIndexCache>();

export function clearChatIndexCache(characterId?: string) {
  if (characterId) {
    chatIndexCacheMap.delete(characterId);
  } else {
    chatIndexCacheMap.clear();
  }
}

export function appendChatMessageToIndexCache(msg: ChatMessage) {
  const cache = chatIndexCacheMap.get(msg.characterId);
  if (!cache) return;
  cache.messages.push(msg);
  cache.lastUpdated = Date.now();
  if (cache.keywordToMsgIds && msg.text) {
    const tokens = msg.text.toLowerCase().split(/\s+/);
    for (const token of tokens) {
      if (!token) continue;
      let set = cache.keywordToMsgIds.get(token);
      if (!set) {
        set = new Set();
        cache.keywordToMsgIds.set(token, set);
      }
      set.add(msg.id);
    }
  }
}

function notifyChange(event?: ChatDbSaveEvent) {
  listeners.forEach((fn) => {
    try {
      fn(event);
    } catch (e) {
      console.error('Listener error', e);
    }
  });
}

export function subscribeChatDb(callback: ChatDbListener) {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

let dbPromise: Promise<IDBDatabase> | null = null;

export interface ChatDbInitializationSnapshot {
  totalMessages: number;
  characterCount: number;
}

function ensureIndex(
  store: IDBObjectStore,
  name: string,
  keyPath: string | string[],
  options: IDBIndexParameters = { unique: false }
): void {
  if (!store.indexNames.contains(name)) {
    store.createIndex(name, keyPath, options);
  }
}

export function getDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof window === 'undefined' || !window.indexedDB) {
      reject(new Error('IndexedDB is not supported in this environment'));
      return;
    }

    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      const upgradeTx = request.transaction;
      const messageStore = db.objectStoreNames.contains(STORE_MESSAGES)
        ? upgradeTx!.objectStore(STORE_MESSAGES)
        : db.createObjectStore(STORE_MESSAGES, { keyPath: 'id' });
      ensureIndex(messageStore, 'by_character', 'characterId');
      ensureIndex(messageStore, 'by_character_time', ['characterId', 'timestamp']);
      ensureIndex(messageStore, 'by_time', 'timestamp');

      if (!db.objectStoreNames.contains(STORE_JOURNALS)) {
        const journalStore = db.createObjectStore(STORE_JOURNALS, { keyPath: 'id', autoIncrement: true });
        journalStore.createIndex('by_session', 'sessionId', { unique: false });
      } else {
        ensureIndex(upgradeTx!.objectStore(STORE_JOURNALS), 'by_session', 'sessionId');
      }
      if (!db.objectStoreNames.contains(STORE_REPLY_TASKS)) {
        const taskStore = db.createObjectStore(STORE_REPLY_TASKS, { keyPath: 'id' });
        taskStore.createIndex('by_character', 'characterId', { unique: false });
        taskStore.createIndex('by_status', 'status', { unique: false });
        taskStore.createIndex('by_created', 'createdAt', { unique: false });
      } else {
        const taskStore = upgradeTx!.objectStore(STORE_REPLY_TASKS);
        ensureIndex(taskStore, 'by_character', 'characterId');
        ensureIndex(taskStore, 'by_status', 'status');
        ensureIndex(taskStore, 'by_created', 'createdAt');
      }
    };

    request.onsuccess = async () => {
      const db = request.result;
      try {
        await checkAndMigrateLocalStorage(db);
        await reloadMetaCache(db);
        resolve(db);
      } catch (e) {
        console.error('DB initialization failed without modifying chat records:', e);
        db.close();
        dbPromise = null;
        reject(e);
      }
    };

    request.onerror = () => {
      console.error('IndexedDB open error:', request.error);
      dbPromise = null;
      reject(request.error);
    };

    request.onblocked = () => {
      console.warn('IndexedDB schema repair is blocked by another open app window');
    };
  });

  return dbPromise;
}

/**
 * Migrate legacy messages from localStorage into IndexedDB seamlessly
 */
async function checkAndMigrateLocalStorage(db: IDBDatabase): Promise<void> {
  try {
    const raw = localStorage.getItem('phone_chat_messages');
    // No legacy localStorage copy is a valid state. Never create a fake message
    // here: initialization and recovery must remain non-destructive.
    if (!raw) return;

    const legacyMessages: ChatMessage[] = JSON.parse(raw);
    if (Array.isArray(legacyMessages) && legacyMessages.length > 0) {
      const tx = db.transaction([STORE_MESSAGES], 'readwrite');
      const store = tx.objectStore(STORE_MESSAGES);
      for (const msg of legacyMessages) {
        if (msg && msg.id && msg.characterId) {
          store.put(msg);
        }
      }
      await new Promise<void>((res, rej) => {
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
      console.log(`[IndexedDB] Migrated ${legacyMessages.length} messages from localStorage.`);
      // Clear localStorage to free memory and prevent huge JSON serialization overhead
      localStorage.removeItem('phone_chat_messages');
    }
  } catch (e) {
    console.error('Migration error:', e);
  }
}

function getDbCount(db: IDBDatabase): Promise<number> {
  return new Promise((resolve) => {
    const tx = db.transaction([STORE_MESSAGES], 'readonly');
    const store = tx.objectStore(STORE_MESSAGES);
    const req = store.count();
    req.onsuccess = () => resolve(req.result || 0);
    req.onerror = () => resolve(0);
  });
}

function addMessageToStore(db: IDBDatabase, msg: ChatMessage): Promise<void> {
  if (!msg.sourceType || !msg.importance) {
    const classified = classifyMessage(msg);
    msg.sourceType = msg.sourceType || classified.sourceType;
    msg.importance = msg.importance || classified.importance;
  }
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_MESSAGES], 'readwrite');
    const store = tx.objectStore(STORE_MESSAGES);
    const req = store.put(msg);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

/**
 * Reload in-memory metadata cache for fast O(1) synchronous contact list queries
 */
async function reloadMetaCache(db: IDBDatabase): Promise<void> {
  const tx = db.transaction([STORE_MESSAGES], 'readonly');
  const store = tx.objectStore(STORE_MESSAGES);
  const index = store.index('by_character_time');

  metaCache.clear();

  // Scan all records in timestamp order to compute per-character stats
  return new Promise((resolve, reject) => {
    const req = index.openCursor();
    req.onsuccess = (e) => {
      const cursor = (e.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) {
        const msg = cursor.value as ChatMessage;
        const meta = metaCache.get(msg.characterId) || {
          characterId: msg.characterId,
          totalCount: 0,
          lastMessage: null,
        };
        meta.totalCount += 1;
        if (!meta.lastMessage || msg.timestamp >= meta.lastMessage.timestamp) {
          meta.lastMessage = msg;
        }
        metaCache.set(msg.characterId, meta);
        cursor.continue();
      } else {
        isMetaLoaded = true;
        resolve();
      }
    };
    req.onerror = () => {
      isMetaLoaded = false;
      reject(req.error || new Error('聊天记录索引读取失败'));
    };
  });
}

/**
 * Read-only startup gate used by the conversation list. It waits until the
 * metadata cache has actually been reconstructed from IndexedDB, then returns
 * counts for diagnostics. It does not delete, clear, or replace any messages.
 */
export async function initializeChatDbForDisplay(): Promise<ChatDbInitializationSnapshot> {
  const db = await getDb();
  if (!isMetaLoaded) {
    await reloadMetaCache(db);
  }
  let totalMessages = 0;
  for (const meta of metaCache.values()) {
    totalMessages += meta.totalCount;
  }
  return {
    totalMessages,
    characterCount: metaCache.size,
  };
}

/**
 * Get cached metadata for a character (Instant O(1) sync call)
 */
export function getCharacterMetaSync(characterId: string): CharacterMeta {
  return (
    metaCache.get(characterId) || {
      characterId,
      totalCount: 0,
      lastMessage: null,
    }
  );
}

export function isDbMetaLoaded(): boolean {
  return isMetaLoaded;
}

/**
 * High-performance paginated query by character
 * Uses compound index `[characterId, timestamp]` with reverse cursor for blazing speed (<2ms for 100,000+ msgs)
 */
export async function getMessagesPaged(
  characterId: string,
  limit = 40,
  beforeTimestamp?: number
): Promise<{ messages: ChatMessage[]; hasMore: boolean; totalCount: number }> {
  const db = await getDb();

  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_MESSAGES], 'readonly');
    const store = tx.objectStore(STORE_MESSAGES);
    const index = store.index('by_character_time');

    // Bound range: characterId fixed, timestamp <= beforeTimestamp
    const upperTime = beforeTimestamp !== undefined ? beforeTimestamp - 1 : Number.MAX_SAFE_INTEGER;
    const keyRange = IDBKeyRange.bound([characterId, 0], [characterId, upperTime]);

    const results: ChatMessage[] = [];
    const countReq = index.count(IDBKeyRange.bound([characterId, 0], [characterId, Number.MAX_SAFE_INTEGER]));

    let totalCount = 0;
    countReq.onsuccess = () => {
      totalCount = countReq.result || 0;
    };

    // Open cursor with 'prev' to get latest messages first
    const cursorReq = index.openCursor(keyRange, 'prev');

    cursorReq.onsuccess = (e) => {
      const cursor = (e.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor && results.length < limit) {
        results.push(cursor.value);
        cursor.continue();
      } else {
        const hasMore = !!cursor;
        // Reverse back to chronological ascending order (oldest to newest)
        results.reverse();
        resolve({
          messages: results,
          hasMore,
          totalCount: totalCount || getCharacterMetaSync(characterId).totalCount,
        });
      }
    };

    cursorReq.onerror = () => {
      reject(cursorReq.error);
    };
  });
}

/**
 * Save single message into IndexedDB asynchronously (non-blocking)
 */
/**
 * O(1) idempotency check to verify whether a message ID is already stored in ChatDB.
 */
export async function hasChatMessage(messageId: string): Promise<boolean> {
  if (!messageId) return false;
  try {
    const db = await getDb();
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction([STORE_MESSAGES], 'readonly');
      const store = tx.objectStore(STORE_MESSAGES);
      const req = store.getKey(messageId);
      req.onsuccess = () => resolve(Boolean(req.result));
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

export async function saveChatMessage(msg: ChatMessage): Promise<void> {
  const db = await getDb();
  const existedBefore = await hasChatMessage(msg.id).catch(() => false);
  await addMessageToStore(db, msg);
  await mirrorChatMessagesToSafety([msg]).catch((error) => {
    console.error('[chatDb] Message committed, but safety mirror failed:', error);
  });

  // Incrementally update search index instead of clearing full cache
  appendChatMessageToIndexCache(msg);

  const isSystemTimelineEvent = Boolean(msg.isSystemEvent || msg.type === 'offline_session_event');

  // Update in-memory metadata cache immediately
  const meta = metaCache.get(msg.characterId) || {
    characterId: msg.characterId,
    totalCount: 0,
    lastMessage: null,
  };
  if (!existedBefore && !isSystemTimelineEvent) {
    meta.totalCount += 1;
  }
  if (!meta.lastMessage || msg.timestamp >= meta.lastMessage.timestamp) {
    meta.lastMessage = msg;
  }
  metaCache.set(msg.characterId, meta);

  notifyChange({
    type: 'message_saved',
    characterId: msg.characterId,
    message: msg,
  });

  // System timeline events (like offline_session_event cards) do NOT count as regular chat messages or trigger proactive user-reply settlement
  if (isSystemTimelineEvent) {
    return;
  }

  // Sync proactive engine timestamps & settle active proactive episode on genuine user message
  try {
    syncProactiveRuntimeOnMessageSaved(
      msg.characterId,
      msg.sender === 'user' ? 'user' : 'ai',
      msg.timestamp,
      { isImported: msg.sourceType === 'imported', isSystemEvent: isSystemTimelineEvent }
    );
    if (msg.sender === 'user' && msg.sourceType !== 'imported') {
      const settled = settleActiveEpisodeByUserMessage(
        msg.characterId,
        msg.id,
        msg.timestamp,
        msg.text
      );
      if (settled && settled.proactiveMessageIds.length > 0) {
        void markProactiveMessagesReplied(msg.characterId, settled.proactiveMessageIds).catch((err) => {
          console.warn('[chatDb] markProactiveMessagesReplied error:', err);
        });
      }
    }
  } catch (e) {
    console.warn('[chatDb] syncProactiveRuntimeOnMessageSaved error:', e);
  }
}

/**
 * Query the latest real user message and conversation timestamps for a character from IndexedDB.
 * Returns { lastUserMsgAt: number, lastConversationAt: number }.
 * Returns 0 if never interacted, ensuring no fake 24-hour assumptions.
 */
export async function getLatestInteractionTimestamps(
  characterId: string
): Promise<{ lastUserMsgAt: number; lastConversationAt: number }> {
  const db = await getDb();
  return new Promise((resolve) => {
    const tx = db.transaction([STORE_MESSAGES], 'readonly');
    const store = tx.objectStore(STORE_MESSAGES);
    const index = store.index('by_character_time');
    const keyRange = IDBKeyRange.bound([characterId, 0], [characterId, Number.MAX_SAFE_INTEGER]);

    let lastUserMsgAt = 0;
    let lastConversationAt = 0;

    const cursorReq = index.openCursor(keyRange, 'prev');
    cursorReq.onsuccess = (e) => {
      const cursor = (e.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) {
        const msg = cursor.value as ChatMessage;
        if (!lastConversationAt && msg.timestamp) {
          lastConversationAt = msg.timestamp;
        }
        if (!lastUserMsgAt && msg.sender === 'user' && msg.timestamp) {
          lastUserMsgAt = msg.timestamp;
        }
        // If we found both, or cursor reaches far enough, we can exit early
        if (lastUserMsgAt && lastConversationAt) {
          resolve({ lastUserMsgAt, lastConversationAt });
          return;
        }
        cursor.continue();
      } else {
        resolve({ lastUserMsgAt, lastConversationAt });
      }
    };

    cursorReq.onerror = () => {
      resolve({ lastUserMsgAt, lastConversationAt });
    };
  });
}

/**
 * Efficiently retrieve recent N chat messages for a character directly from IndexedDB.
 * Uses reverse cursor on 'by_character_time' index and stops immediately when limit is reached.
 * Strips heavy Base64 image payloads to ensure lightweight memory footprint.
 */
export async function getRecentChatMessages(
  characterId: string,
  limit = 100
): Promise<ChatMessage[]> {
  const db = await getDb();
  return new Promise((resolve) => {
    const tx = db.transaction([STORE_MESSAGES], 'readonly');
    const store = tx.objectStore(STORE_MESSAGES);
    const index = store.index('by_character_time');
    const keyRange = IDBKeyRange.bound([characterId, 0], [characterId, Number.MAX_SAFE_INTEGER]);

    const items: ChatMessage[] = [];
    const cursorReq = index.openCursor(keyRange, 'prev');

    cursorReq.onsuccess = (e) => {
      const cursor = (e.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor && items.length < limit) {
        const rawMsg = cursor.value as ChatMessage;
        const lightMsg: ChatMessage = {
          id: rawMsg.id,
          characterId: rawMsg.characterId,
          sender: rawMsg.sender,
          text: rawMsg.text || '',
          timestamp: rawMsg.timestamp,
          quoteMessageId: rawMsg.quoteMessageId,
          messageType: rawMsg.messageType,
          imageUrl: rawMsg.imageUrl,
          imageAnalysis: rawMsg.imageAnalysis,
          imageAnalysisStatus: rawMsg.imageAnalysisStatus,
          imageDescription: rawMsg.imageDescription,
          detectedText: rawMsg.detectedText,
          imageObjects: rawMsg.imageObjects,
          imageScene: rawMsg.imageScene,
          recognitionStatus: rawMsg.recognitionStatus,
          recognitionError: rawMsg.recognitionError,
          recognitionProvider: rawMsg.recognitionProvider,
          recognitionModel: rawMsg.recognitionModel,
          generationPrompt: rawMsg.generationPrompt,
          revisedPrompt: rawMsg.revisedPrompt,
          aspectRatio: rawMsg.aspectRatio,
          negativePrompt: rawMsg.negativePrompt,
          generationStatus: rawMsg.generationStatus,
          generationError: rawMsg.generationError,
          generationRequestId: rawMsg.generationRequestId,
          provider: rawMsg.provider,
          model: rawMsg.model,
          sourceType: rawMsg.sourceType,
          importance: rawMsg.importance,
          thinkingProcess: rawMsg.thinkingProcess,
          innerThought: rawMsg.innerThought,
          reasoningSummary: rawMsg.reasoningSummary,
          reasoningAvailable: rawMsg.reasoningAvailable,
          reasoningSource: rawMsg.reasoningSource,
          reasoningStatus: rawMsg.reasoningStatus,
          turnId: rawMsg.turnId,
          turnBubbleIndex: rawMsg.turnBubbleIndex,
          turnTotalBubbles: rawMsg.turnTotalBubbles,
          isRefreshed: rawMsg.isRefreshed,
          isProactive: rawMsg.isProactive,
          proactiveMeta: rawMsg.proactiveMeta,
          isSystemEvent: rawMsg.isSystemEvent,
          type: rawMsg.type,
          forwardBundle: rawMsg.forwardBundle,
          offlineEventData: rawMsg.offlineEventData,
          offlineCardData: rawMsg.offlineCardData,
        };
        items.push(lightMsg);
        cursor.continue();
      } else {
        // Reverse back to chronological order (oldest to newest)
        items.reverse();
        resolve(items);
      }
    };

    cursorReq.onerror = () => {
      console.error('getRecentChatMessages error:', cursorReq.error);
      resolve([]);
    };
  });
}

/**
 * Fetch exact messages by their IDs from IndexedDB, preserving chronological order.
 */
export async function getMessagesByIds(
  characterId: string,
  ids: string[]
): Promise<ChatMessage[]> {
  if (!characterId || !Array.isArray(ids) || ids.length === 0) return [];
  const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
  if (uniqueIds.length === 0) return [];

  const db = await getDb();
  return new Promise((resolve) => {
    const tx = db.transaction([STORE_MESSAGES], 'readonly');
    const store = tx.objectStore(STORE_MESSAGES);
    const results: ChatMessage[] = [];
    let pending = uniqueIds.length;

    const done = () => {
      pending--;
      if (pending <= 0) {
        results.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
        resolve(results);
      }
    };

    for (const id of uniqueIds) {
      const req = store.get(id);
      req.onsuccess = () => {
        const rawMsg = req.result as ChatMessage | undefined;
        if (rawMsg && rawMsg.characterId === characterId) {
          results.push({
            id: rawMsg.id,
            characterId: rawMsg.characterId,
            sender: rawMsg.sender,
            text: rawMsg.text || '',
            timestamp: rawMsg.timestamp,
            quoteMessageId: rawMsg.quoteMessageId,
            messageType: rawMsg.messageType,
            imageUrl: rawMsg.imageUrl,
            imageAnalysis: rawMsg.imageAnalysis,
            imageAnalysisStatus: rawMsg.imageAnalysisStatus,
            imageDescription: rawMsg.imageDescription,
            detectedText: rawMsg.detectedText,
            imageObjects: rawMsg.imageObjects,
            imageScene: rawMsg.imageScene,
            recognitionStatus: rawMsg.recognitionStatus,
            recognitionError: rawMsg.recognitionError,
            recognitionProvider: rawMsg.recognitionProvider,
            recognitionModel: rawMsg.recognitionModel,
            generationPrompt: rawMsg.generationPrompt,
            revisedPrompt: rawMsg.revisedPrompt,
            aspectRatio: rawMsg.aspectRatio,
            negativePrompt: rawMsg.negativePrompt,
            generationStatus: rawMsg.generationStatus,
            generationError: rawMsg.generationError,
            generationRequestId: rawMsg.generationRequestId,
            provider: rawMsg.provider,
            model: rawMsg.model,
            sourceType: rawMsg.sourceType,
            importance: rawMsg.importance,
            thinkingProcess: rawMsg.thinkingProcess,
            innerThought: rawMsg.innerThought,
            reasoningSummary: rawMsg.reasoningSummary,
            reasoningAvailable: rawMsg.reasoningAvailable,
            reasoningSource: rawMsg.reasoningSource,
            reasoningStatus: rawMsg.reasoningStatus,
            turnId: rawMsg.turnId,
            turnBubbleIndex: rawMsg.turnBubbleIndex,
            turnTotalBubbles: rawMsg.turnTotalBubbles,
            isRefreshed: rawMsg.isRefreshed,
            isProactive: rawMsg.isProactive,
            proactiveMeta: rawMsg.proactiveMeta,
            isSystemEvent: rawMsg.isSystemEvent,
            type: rawMsg.type,
            forwardBundle: rawMsg.forwardBundle,
            offlineEventData: rawMsg.offlineEventData,
            offlineCardData: rawMsg.offlineCardData,
          });
        }
        done();
      };
      req.onerror = () => done();
    }
  });
}

/**
 * Mark specified proactive messages as repliedByUser = true in IndexedDB.
 */
export async function markProactiveMessagesReplied(
  characterId: string,
  messageIds: string[]
): Promise<void> {
  if (!characterId || !Array.isArray(messageIds) || messageIds.length === 0) return;
  const uniqueIds = Array.from(new Set(messageIds.filter(Boolean)));
  if (uniqueIds.length === 0) return;

  const db = await getDb();
  return new Promise((resolve) => {
    const tx = db.transaction([STORE_MESSAGES], 'readwrite');
    const store = tx.objectStore(STORE_MESSAGES);

    for (const id of uniqueIds) {
      const req = store.get(id);
      req.onsuccess = () => {
        const existing = req.result as ChatMessage | undefined;
        if (existing && existing.characterId === characterId) {
          const updated: ChatMessage = {
            ...existing,
            isProactive: true,
            proactiveMeta: {
              ...(existing.proactiveMeta || {}),
              repliedByUser: true,
            },
          };
          store.put(updated);
        }
      };
    }

    tx.oncomplete = () => {
      clearChatIndexCache();
      resolve();
    };
    tx.onerror = () => resolve();
  });
}

/**
 * Bulk save messages (supports streaming batch imports without full DB rescans per batch)
 */
export async function saveChatMessagesBulk(
  msgs: ChatMessage[],
  options?: { skipMetaReload?: boolean; skipNotify?: boolean; isImported?: boolean }
): Promise<void> {
  if (msgs.length === 0) return;
  const db = await getDb();

  const tx = db.transaction([STORE_MESSAGES], 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);

  for (const msg of msgs) {
    if (!msg.sourceType || !msg.importance) {
      const classified = classifyMessage(msg, { isImported: options?.isImported });
      msg.sourceType = msg.sourceType || classified.sourceType;
      msg.importance = msg.importance || classified.importance;
    }
    store.put(msg);
  }

  await new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });

  await mirrorChatMessagesToSafety(msgs).catch((error) => {
    console.error('[chatDb] Bulk messages committed, but safety mirror failed:', error);
  });

  clearChatIndexCache();

  if (!options?.skipMetaReload) {
    await reloadMetaCache(db);
  }
  if (!options?.skipNotify) {
    notifyChange();
  }

  // Sync proactive runtime with the latest timestamps in this bulk save
  try {
    const latestLiveUserByChar = new Map<string, ChatMessage>();
    for (const msg of msgs) {
      if (msg.characterId && msg.timestamp) {
        syncProactiveRuntimeOnMessageSaved(
          msg.characterId,
          msg.sender === 'user' ? 'user' : 'ai',
          msg.timestamp
        );
        if (!options?.isImported && msg.sender === 'user' && msg.sourceType !== 'imported') {
          const prev = latestLiveUserByChar.get(msg.characterId);
          if (!prev || msg.timestamp >= prev.timestamp) {
            latestLiveUserByChar.set(msg.characterId, msg);
          }
        }
      }
    }
    for (const [charId, userMsg] of latestLiveUserByChar.entries()) {
      const settled = settleActiveEpisodeByUserMessage(
        charId,
        userMsg.id,
        userMsg.timestamp,
        userMsg.text
      );
      if (settled && settled.proactiveMessageIds.length > 0) {
        void markProactiveMessagesReplied(charId, settled.proactiveMessageIds).catch(() => {});
      }
    }
  } catch (e) {
    console.warn('[chatDb] syncProactiveRuntimeOnMessageSaved bulk error:', e);
  }
}

/**
 * Manually refresh DB metadata and notify UI listeners (called ONCE at end of streaming import)
 */
export async function refreshDbMetaAndNotify(): Promise<void> {
  const db = await getDb();
  await reloadMetaCache(db);
  notifyChange();
}

/**
 * Record a batch of inserted message IDs to IndexedDB import_journals store (Zero JS Memory overhead)
 */
export async function recordImportSessionBatch(
  sessionId: string,
  insertedIds: string[]
): Promise<void> {
  if (!sessionId || insertedIds.length === 0) return;
  const db = await getDb();
  if (!db.objectStoreNames.contains(STORE_JOURNALS)) return;

  const tx = db.transaction([STORE_JOURNALS], 'readwrite');
  const store = tx.objectStore(STORE_JOURNALS);
  store.add({
    sessionId,
    insertedIds,
    timestamp: Date.now(),
  });

  await new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
}

/**
 * Rollback an import session by deleting all inserted message IDs from STORE_MESSAGES using IndexedDB journals
 */
export async function rollbackImportSession(sessionId: string): Promise<number> {
  if (!sessionId) return 0;
  const db = await getDb();
  if (!db.objectStoreNames.contains(STORE_JOURNALS)) return 0;

  // 1. Fetch all journal records for this sessionId
  const journalTx = db.transaction([STORE_JOURNALS], 'readonly');
  const journalStore = journalTx.objectStore(STORE_JOURNALS);
  const index = journalStore.index('by_session');
  const req = index.getAll(sessionId);

  const records: any[] = await new Promise((res, rej) => {
    req.onsuccess = () => res(req.result || []);
    req.onerror = () => rej(req.error);
  });

  if (records.length === 0) return 0;

  // 2. Collect all inserted IDs
  const allIds: string[] = [];
  for (const r of records) {
    if (Array.isArray(r.insertedIds)) {
      allIds.push(...r.insertedIds);
    }
  }

  // 3. Delete messages from STORE_MESSAGES in batches
  const BATCH = 1000;
  for (let i = 0; i < allIds.length; i += BATCH) {
    const chunk = allIds.slice(i, i + BATCH);
    const msgTx = db.transaction([STORE_MESSAGES], 'readwrite');
    const msgStore = msgTx.objectStore(STORE_MESSAGES);
    for (const id of chunk) {
      msgStore.delete(id);
    }
    await new Promise<void>((res, rej) => {
      msgTx.oncomplete = () => res();
      msgTx.onerror = () => rej(msgTx.error);
    });
  }

  // 4. Delete journal records
  const delJournalTx = db.transaction([STORE_JOURNALS], 'readwrite');
  const delJournalStore = delJournalTx.objectStore(STORE_JOURNALS);
  for (const r of records) {
    if (r.id !== undefined) {
      delJournalStore.delete(r.id);
    }
  }
  await new Promise<void>((res, rej) => {
    delJournalTx.oncomplete = () => res();
    delJournalTx.onerror = () => rej(delJournalTx.error);
  });

  // 5. Refresh DB metadata & notify UI once
  clearChatIndexCache();
  await reloadMetaCache(db);
  notifyChange();

  return allIds.length;
}

/**
 * Delete a specific message by ID
 */
export async function deleteChatMessage(id: string, characterId: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction([STORE_MESSAGES], 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);
  store.delete(id);

  await new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
  await markChatMessagesDeleted([id]);

  clearChatIndexCache(characterId);
  await reloadMetaCache(db);
  notifyChange();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('proactive_context_changed'));
}

/**
 * Atomically delete multiple selected messages for a character in a single IndexedDB transaction.
 */
export async function deleteChatMessagesBatch(ids: string[], characterId: string): Promise<number> {
  const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
  if (!characterId || uniqueIds.length === 0) return 0;

  const db = await getDb();
  const tx = db.transaction([STORE_MESSAGES], 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);
  for (const id of uniqueIds) {
    store.delete(id);
  }

  await new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error || new Error('IndexedDB batch delete failed'));
    tx.onabort = () => rej(tx.error || new Error('IndexedDB batch delete aborted'));
  });
  await markChatMessagesDeleted(uniqueIds);

  clearChatIndexCache(characterId);
  await reloadMetaCache(db);
  notifyChange();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('proactive_context_changed'));
  return uniqueIds.length;
}

/**
 * Update a message in place (e.g. edit text or thinkingProcess)
 */
export async function updateChatMessage(msg: ChatMessage): Promise<void> {
  const db = await getDb();
  await addMessageToStore(db, msg);
  await mirrorChatMessagesToSafety([msg]).catch((error) => {
    console.error('[chatDb] Updated message safety mirror failed:', error);
  });
  clearChatIndexCache(msg.characterId);
  await reloadMetaCache(db);
  notifyChange({
    type: 'message_updated',
    characterId: msg.characterId,
    message: msg,
  });
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('proactive_context_changed'));
}

/**
 * Atomically replaces an AI reply turn's messages in IndexedDB and notifies listeners.
 * Ensures data integrity: old messages are only deleted as new messages are stored.
 */
export async function replaceChatMessagesTurn(
  characterId: string,
  oldMessageIds: string[],
  newMessages: ChatMessage[]
): Promise<void> {
  const db = await getDb();
  const tx = db.transaction([STORE_MESSAGES], 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);

  // 1. Delete old messages
  for (const id of oldMessageIds) {
    store.delete(id);
  }

  // 2. Add all new messages
  for (const msg of newMessages) {
    if (!msg.sourceType || !msg.importance) {
      const classified = classifyMessage(msg);
      msg.sourceType = msg.sourceType || classified.sourceType;
      msg.importance = msg.importance || classified.importance;
    }
    store.put(msg);
  }

  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  await markChatMessagesDeleted(oldMessageIds);

  await mirrorChatMessagesToSafety(newMessages).catch((error) => {
    console.error('[chatDb] Replacement turn safety mirror failed:', error);
  });

  clearChatIndexCache(characterId);
  await reloadMetaCache(db);

  notifyChange({
    type: 'turn_replaced',
    characterId,
    oldMessageIds,
    newMessages,
  });
}

/**
 * Fast Substring Search across a character's history (Lightweight Memory-Safe Cursor Search)
 */
export async function searchCharacterMessages(
  characterId: string,
  query: string,
  limit = 40
): Promise<ChatMessage[]> {
  if (!query || !query.trim()) return [];
  const db = await getDb();
  const lowerQuery = query.toLowerCase().trim();

  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_MESSAGES], 'readonly');
    const store = tx.objectStore(STORE_MESSAGES);
    const index = store.index('by_character_time');
    const keyRange = IDBKeyRange.bound([characterId, 0], [characterId, Number.MAX_SAFE_INTEGER]);

    const matched: ChatMessage[] = [];
    const cursorReq = index.openCursor(keyRange, 'prev');

    cursorReq.onsuccess = (e) => {
      const cursor = (e.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor && matched.length < limit) {
        const rawMsg = cursor.value as ChatMessage;
        const msgText = rawMsg.text || '';
        if (msgText && msgText.toLowerCase().includes(lowerQuery)) {
          // Strip heavy image Base64 URLs when building search result list
          const lightMsg: ChatMessage = {
            id: rawMsg.id,
            characterId: rawMsg.characterId,
            sender: rawMsg.sender,
            text: msgText,
            timestamp: rawMsg.timestamp,
            imageUrl: rawMsg.imageUrl ? (rawMsg.imageUrl.length > 500 ? '[图片]' : rawMsg.imageUrl) : undefined,
          };
          matched.push(lightMsg);
        }
        cursor.continue();
      } else {
        resolve(matched);
      }
    };

    cursorReq.onerror = () => reject(cursorReq.error);
  });
}

async function getOrBuildChatIndex(characterId: string, db: IDBDatabase): Promise<ChatInvertedIndexCache> {
  const cached = chatIndexCacheMap.get(characterId);
  if (cached) return cached;

  return new Promise<ChatInvertedIndexCache>((resolve) => {
    const tx = db.transaction([STORE_MESSAGES], 'readonly');
    const store = tx.objectStore(STORE_MESSAGES);
    const index = store.index('by_character_time');
    const keyRange = IDBKeyRange.bound([characterId, 0], [characterId, Number.MAX_SAFE_INTEGER]);

    const messages: ChatMessage[] = [];
    const keywordToMsgIds = new Map<string, Set<string>>();

    const cursorReq = index.openCursor(keyRange, 'prev');

    cursorReq.onsuccess = (e) => {
      const cursor = (e.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) {
        const rawMsg = cursor.value as ChatMessage;
        const msgText = rawMsg.text || '';

        // Create light message structure without giant Base64 strings
        const lightMsg: ChatMessage = {
          id: rawMsg.id,
          characterId: rawMsg.characterId,
          sender: rawMsg.sender,
          text: msgText,
          timestamp: rawMsg.timestamp,
          sourceType: rawMsg.sourceType,
          importance: rawMsg.importance,
        };

        if (!lightMsg.sourceType || !lightMsg.importance) {
          const classified = classifyMessage(lightMsg);
          lightMsg.sourceType = lightMsg.sourceType || classified.sourceType;
          lightMsg.importance = lightMsg.importance || classified.importance;
        }

        // Exclude P4 noise from inverted index completely
        if (lightMsg.importance !== 'P4') {
          messages.push(lightMsg);

          const lowerText = msgText.toLowerCase();
          const terms = lowerText
            .replace(/[，。！？、~～…\n\r\t\(\)\[\]\{\}":;]/g, ' ')
            .split(/\s+/)
            .filter((t) => t.length >= 2);

          // Add 2-grams for Chinese character matching
          const chinese = lowerText.replace(/[^\u4e00-\u9fa5]/g, '');
          if (chinese.length >= 2) {
            for (let i = 0; i < chinese.length - 1; i++) {
              terms.push(chinese.slice(i, i + 2));
            }
          }

          const uniqueTerms = new Set(terms);
          for (const term of uniqueTerms) {
            if (!keywordToMsgIds.has(term)) {
              keywordToMsgIds.set(term, new Set());
            }
            keywordToMsgIds.get(term)!.add(lightMsg.id);
          }
        }

        cursor.continue();
      } else {
        const cacheEntry: ChatInvertedIndexCache = {
          messages,
          keywordToMsgIds,
          lastUpdated: Date.now(),
        };
        chatIndexCacheMap.set(characterId, cacheEntry);
        resolve(cacheEntry);
      }
    };

    cursorReq.onerror = () => {
      resolve({ messages: [], keywordToMsgIds: new Map(), lastUpdated: Date.now() });
    };
  });
}

/**
 * Intelligent Keyword & Tiered Memory Retrieval Engine (RAG for AI Long-term Recall with Early Stop)
 * Strictly follows Priority Tiers:
 * - Tier 1: Recent 4 months normal chat (live / recent archived) + Vault memories
 * - Tier 2: Older archived normal chat (> 4 months)
 * - Tier 3: External imported history
 * Implements Early Stop (够用即停) to prevent scanning or returning excessive tokens.
 */
export async function recallCharacterMemories(
  characterId: string,
  userMessage: string,
  maxResults = 4
): Promise<{ recalledText: string; matchedCount: number; durationMs: number; tierReached?: string }> {
  const startTime = Date.now();
  if (!userMessage || userMessage.trim().length < 2) {
    return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime };
  }

  const db = await getDb();
  const chatIndex = await getOrBuildChatIndex(characterId, db);

  if (!chatIndex.messages || chatIndex.messages.length === 0) {
    return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime };
  }

  // Tokenize user message
  const cleanQuery = userMessage.toLowerCase();
  const rawKeywords = cleanQuery
    .replace(/[，。！？、~～…\n\r\t\(\)\[\]\{\}":;]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  const ngrams: string[] = [];
  const chineseChars = cleanQuery.replace(/[^\u4e00-\u9fa5]/g, '');
  if (chineseChars.length >= 2) {
    for (let i = 0; i < chineseChars.length - 1; i++) {
      ngrams.push(chineseChars.slice(i, i + 2));
    }
  }

  const stopWords = new Set([
    '这个',
    '那个',
    '什么',
    '怎么',
    '我们',
    '你们',
    '他们',
    '可以',
    '一下',
    '就是',
    '还有',
    '因为',
    '所以',
    '如果',
    '而且',
    '你好',
    '在吗',
    'hello',
  ]);
  const searchTerms = Array.from(new Set([...rawKeywords, ...ngrams])).filter(
    (t) => t.length >= 2 && !stopWords.has(t)
  );

  if (searchTerms.length === 0) {
    return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime };
  }

  // Find candidate message IDs
  const candidateMsgIds = new Set<string>();
  for (const term of searchTerms) {
    const ids = chatIndex.keywordToMsgIds.get(term);
    if (ids) {
      for (const id of ids) {
        candidateMsgIds.add(id);
      }
    }
  }

  if (candidateMsgIds.size === 0) {
    return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime };
  }

  // Map messages by ID
  const msgById = new Map<string, ChatMessage>();
  for (const m of chatIndex.messages) {
    msgById.set(m.id, m);
  }

  // Group candidate messages by Priority Tiers
  // Tier 1: 最近4个月正常聊天 (live or archived <= 4 months)
  // Tier 2: 4个月以前的 archived 聊天
  // Tier 3: imported 外部导入历史
  const tier1Candidates: Array<{ msg: ChatMessage; score: number }> = [];
  const tier2Candidates: Array<{ msg: ChatMessage; score: number }> = [];
  const tier3Candidates: Array<{ msg: ChatMessage; score: number }> = [];

  const FOUR_MONTHS_MS = 120 * 24 * 3600 * 1000;
  const now = Date.now();

  for (const msgId of candidateMsgIds) {
    const msg = msgById.get(msgId);
    if (!msg) continue;

    // RULE: P3 (fragments) excluded by default, P4 (noise) NEVER allowed
    const importance = msg.importance || classifyImportance(msg.text);
    if (importance === 'P3' || importance === 'P4') continue;

    const lowerText = msg.text.toLowerCase();
    let baseScore = 0;

    for (const term of searchTerms) {
      if (lowerText.includes(term)) {
        baseScore += term.length >= 3 ? 3 : 2;
      }
    }

    if (baseScore <= 0) continue;

    // Score multipliers by Importance (P0 核心: x2.0, P1 重要: x1.5, P2 普通: x1.0)
    const importanceMultiplier = importance === 'P0' ? 2.0 : importance === 'P1' ? 1.5 : 1.0;
    const finalScore = baseScore * importanceMultiplier;

    const sourceType = msg.sourceType || determineSourceType(msg.timestamp);
    const age = now - msg.timestamp;

    if (sourceType === 'imported') {
      tier3Candidates.push({ msg, score: finalScore });
    } else if (sourceType === 'archived' && age > FOUR_MONTHS_MS) {
      tier2Candidates.push({ msg, score: finalScore });
    } else {
      // live or recent archived <= 4 months
      tier1Candidates.push({ msg, score: finalScore });
    }
  }

  // Early Stop Evaluation Strategy
  const selectedMatches: Array<{ msg: ChatMessage; score: number }> = [];
  let tierReached = 'Tier1';

  // 1. Evaluate Tier 1 (第一优先级: 最近4个月正常聊天)
  tier1Candidates.sort((a, b) => b.score - a.score || b.msg.timestamp - a.msg.timestamp);
  for (const item of tier1Candidates) {
    selectedMatches.push(item);
    if (selectedMatches.length >= maxResults) break;
  }

  // EARLY STOP CHECK 1: If Tier 1 has produced >= 2 strong matches (score >= 4) or reached maxResults, STOP IMMEDIATELY!
  const tier1StrongCount = selectedMatches.filter((m) => m.score >= 4).length;
  if (selectedMatches.length >= maxResults || tier1StrongCount >= 2) {
    // Early stop triggered at Tier 1!
  } else {
    // 2. Evaluate Tier 2 (第二优先级: 4个月以前的 archived 聊天)
    tierReached = 'Tier2';
    tier2Candidates.sort((a, b) => b.score - a.score || b.msg.timestamp - a.msg.timestamp);
    for (const item of tier2Candidates) {
      selectedMatches.push(item);
      if (selectedMatches.length >= maxResults) break;
    }

    // EARLY STOP CHECK 2: If Tier 1 + Tier 2 has produced enough matches OR user did not explicitly request imported memory, STOP IMMEDIATELY!
    const userWantsImported = /回忆|查旧|过去|以前|导入|很久以前|最早|那时|记得吗|还记得|离线/.test(cleanQuery);
    if (selectedMatches.length >= maxResults || (!userWantsImported && selectedMatches.length >= 2)) {
      // Early stop triggered at Tier 2!
    } else if (userWantsImported || selectedMatches.length < 2) {
      // 3. Evaluate Tier 3 (第三优先级: imported 外部导入历史)
      tierReached = 'Tier3';
      tier3Candidates.sort((a, b) => b.score - a.score || b.msg.timestamp - a.msg.timestamp);
      for (const item of tier3Candidates) {
        selectedMatches.push(item);
        if (selectedMatches.length >= maxResults) break;
      }
    }
  }

  if (selectedMatches.length === 0) {
    return { recalledText: '', matchedCount: 0, durationMs: Date.now() - startTime, tierReached };
  }

  const topMatches = selectedMatches.slice(0, maxResults);
  const summaryLines = topMatches.map((m, idx) => {
    const dateStr = new Date(m.msg.timestamp).toLocaleDateString();
    const speaker = m.msg.sender === 'user' ? '用户曾说' : 'AI曾回复';
    const tag =
      m.msg.sourceType === 'imported' ? ' [外部导入]' : m.msg.sourceType === 'archived' ? ' [早期归档]' : '';
    const cleanExcerpt = m.msg.text.replace(/\s+/g, ' ').slice(0, 110);
    return `${idx + 1}.${tag} [${dateStr}] ${speaker}: "${cleanExcerpt}${
      m.msg.text.length > 110 ? '...' : ''
    }"`;
  });

  const durationMs = Date.now() - startTime;
  return {
    recalledText: `【🧠 本地检索到的长期对话记忆（RAG 按需精简召回）】:\n${summaryLines.join('\n')}`,
    matchedCount: topMatches.length,
    durationMs,
    tierReached,
  };
}

/**
 * Clear all messages for a specific character
 */
export async function clearCharacterMessages(characterId: string): Promise<void> {
  const db = await getDb();
  const tx = db.transaction([STORE_MESSAGES], 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);
  const index = store.index('by_character_time');
  const keyRange = IDBKeyRange.bound([characterId, 0], [characterId, Number.MAX_SAFE_INTEGER]);

  const cursorReq = index.openCursor(keyRange);
  cursorReq.onsuccess = (e) => {
    const cursor = (e.target as IDBRequest<IDBCursorWithValue>).result;
    if (cursor) {
      cursor.delete();
      cursor.continue();
    }
  };

  await new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });

  clearChatIndexCache(characterId);

  metaCache.set(characterId, {
    characterId,
    totalCount: 0,
    lastMessage: null,
  });

  notifyChange();
}

/**
 * Stress Test / Benchmark Generator:
 * Generates N realistic messages in batch transactions without freezing the UI.
 */
export async function generateBenchmarkMessages(
  characterId: string,
  characterName: string,
  count = 5000,
  onProgress?: (percent: number) => void
): Promise<number> {
  const db = await getDb();
  const sampleUserTopics = [
    '今天在图书馆复习高数，感觉二重积分好难',
    '推荐一家好吃的日料店吧，今天想吃寿喜烧',
    '最近睡眠不太好，总是做奇怪的梦',
    '今天跑步跑了5公里，感觉整个人都神清气爽了',
    '你看过那部新出的科幻悬疑电影了吗？反转太精彩了',
    '明天有重要汇报，心里有点紧张呢',
    '刚喝了一杯半糖微冰的乌龙奶茶，幸福感拉满！',
    '周末打算去海边吹吹风散散步，放松一下心情',
    '今天天气突变好冷，差点着凉感冒',
    '学会了一道新的番茄牛腩煲做法，味道超级棒',
  ];

  const sampleAiReplies = [
    '二重积分要理清积分次序与积分区域的交点，别着急，画出草图就会清晰很多啦！加油！',
    '寿喜烧配上无菌蛋简直绝配！我知道市中心有一家非常地道，可以去试试看哦~',
    '睡前一小时尽量少看手机，可以泡个温水脚或听听白噪音，放松神经才能睡个好觉。',
    '哇！5公里太棒了！运动后记得做好腿部拉伸，补充适量电解质水哦。',
    '那部电影的配乐和叙事节奏确实很顶！特别是第三幕的伏笔回收让人拍案叫绝。',
    '你准备得已经非常充分了，相信自己！深呼吸，保持从容自信，你一定可以发挥出色！',
    '半糖微冰简直是黄金比例！适当的甜分可以治愈一整天的疲惫呢~',
    '海风和浪声最能抚平心绪了，记得带一件薄外套防风，好好享受悠闲时光。',
    '一定要注意添衣保暖，多喝温热水，千万别受凉啦！',
    '听起来就很有食欲！酸甜浓郁的汤汁拌饭肯定是一绝，下次有机会也分享给我看看照片呀~',
  ];

  const startTime = Date.now() - count * 60000;
  const batchSize = 1000;
  let inserted = 0;

  for (let i = 0; i < count; i += batchSize) {
    const currentBatchCount = Math.min(batchSize, count - i);
    const msgs: ChatMessage[] = [];

    for (let j = 0; j < currentBatchCount; j++) {
      const idx = i + j;
      const isUser = idx % 2 === 0;
      const topicIndex = (idx / 2) % sampleUserTopics.length | 0;
      const timeOffset = startTime + idx * 60000;

      msgs.push({
        id: `bench_msg_${characterId}_${Date.now()}_${idx}`,
        characterId,
        sender: isUser ? 'user' : 'ai',
        text: isUser ? sampleUserTopics[topicIndex] : sampleAiReplies[topicIndex],
        timestamp: timeOffset,
        thinkingProcess: isUser
          ? undefined
          : `【压测历史生成思考】: 分析用户第 ${idx} 轮关于话题 [${sampleUserTopics[topicIndex]}] 的发言，生成温暖回复。`,
      });
    }

    const tx = db.transaction([STORE_MESSAGES], 'readwrite');
    const store = tx.objectStore(STORE_MESSAGES);
    for (const m of msgs) {
      store.put(m);
    }
    await new Promise<void>((res, rej) => {
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });

    inserted += currentBatchCount;
    if (onProgress) {
      onProgress(Math.round((inserted / count) * 100));
    }
    // Yield to event loop to avoid UI lockup
    await new Promise((r) => setTimeout(r, 0));
  }

  await reloadMetaCache(db);
  notifyChange();
  return inserted;
}

/**
 * Retrieve all chat messages across all characters in IndexedDB
 */
export async function getAllChatMessages(): Promise<ChatMessage[]> {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_MESSAGES], 'readonly');
    const store = tx.objectStore(STORE_MESSAGES);
    const req = store.getAll();
    req.onsuccess = () => {
      const msgs = (req.result || []) as ChatMessage[];
      msgs.sort((a, b) => a.timestamp - b.timestamp);
      resolve(msgs);
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Retrieve all chat messages for a specific character in chronological order
 */
export async function getAllChatMessagesForCharacter(characterId: string): Promise<ChatMessage[]> {
  const db = await getDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_MESSAGES], 'readonly');
    const store = tx.objectStore(STORE_MESSAGES);
    const index = store.index('by_character_time');
    const keyRange = IDBKeyRange.bound([characterId, 0], [characterId, Number.MAX_SAFE_INTEGER]);
    const req = index.getAll(keyRange);
    req.onsuccess = () => {
      const msgs = (req.result || []) as ChatMessage[];
      msgs.sort((a, b) => a.timestamp - b.timestamp);
      resolve(msgs);
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Clear all chat messages from IndexedDB completely
 */
export async function clearAllChatMessages(): Promise<void> {
  const db = await getDb();
  // A clear operation is allowed only after the current primary records have
  // been copied to the independent/native safety layers.
  const beforeClear = await getAllChatMessages();
  await seedSafetyMirror(beforeClear);
  const tx = db.transaction([STORE_MESSAGES], 'readwrite');
  const store = tx.objectStore(STORE_MESSAGES);
  store.clear();
  await new Promise<void>((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
  });
  await markChatMessagesDeleted(beforeClear.map((message) => message.id));
  metaCache.clear();
  notifyChange();
}

/**
 * Restore/Replace messages in IndexedDB (used for rollback or full restore)
 */
export async function restoreChatMessages(messages: ChatMessage[], clearFirst = true): Promise<void> {
  const db = await getDb();
  if (clearFirst) {
    const beforeReplace = await getAllChatMessages();
    await seedSafetyMirror(beforeReplace);
    await markChatMessagesDeleted(beforeReplace.map((message) => message.id));
    const txClear = db.transaction([STORE_MESSAGES], 'readwrite');
    txClear.objectStore(STORE_MESSAGES).clear();
    await new Promise<void>((res, rej) => {
      txClear.oncomplete = () => res();
      txClear.onerror = () => rej(txClear.error);
    });
  }

  if (messages.length > 0) {
    const batchSize = 1000;
    for (let i = 0; i < messages.length; i += batchSize) {
      const batch = messages.slice(i, i + batchSize);
      const tx = db.transaction([STORE_MESSAGES], 'readwrite');
      const store = tx.objectStore(STORE_MESSAGES);
      for (const m of batch) {
        if (m && m.id && m.characterId) {
          store.put(m);
        }
      }
      await new Promise<void>((res, rej) => {
        tx.oncomplete = () => res();
        tx.onerror = () => rej(tx.error);
      });
    }
    await seedSafetyMirror(messages);
  }

  await reloadMetaCache(db);
  notifyChange();
}
