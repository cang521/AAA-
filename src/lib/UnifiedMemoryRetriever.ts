import { AiCharacter, ChatMessage } from '../types';
import { getRecentChatMessages } from './chatDb';
import { recallArchivedHistory } from './chatArchiveDb';
import { searchAiMemoryChunks } from './aiMemoryVaultDb';
import { getSavedSessionsForCharacter } from './offline/OfflineSessionDb';
import { loadFromStorage } from './storage';
import { activityLogger } from './agent/ActivityLogger';

export type MemoryEvidenceTier = 'VERIFIED' | 'PARTIAL' | 'NOT_FOUND' | 'CONFLICTED';

export interface RetrievedMemoryItem {
  sourceId: string;
  sourceName: string; // e.g. '长期记忆', '微信聊天记录', '归档库', 'AI记忆库', '线下模式', '导入记录', '世界书设定'
  tier: MemoryEvidenceTier;
  content: string;
  relevanceScore: number;
  timestamp?: number;
}

export interface UnifiedMemoryRetrievalResult {
  items: RetrievedMemoryItem[];
  evidenceTier: MemoryEvidenceTier;
  formattedPromptBlock: string;
  metrics: {
    continuousContextCount: number;
    searchRangeCount: number;
    retrievalHitCount: number;
  };
}

export async function retrieveUnifiedMemories(params: {
  character: AiCharacter;
  userText: string;
  maxSearchableMessages?: number;
  searchMode?: 'off' | 'auto' | 'deep';
}): Promise<UnifiedMemoryRetrievalResult> {
  const { character, userText } = params;
  const maxRange = Math.max(30, Math.min(10000, params.maxSearchableMessages ?? character.maxSearchableMessages ?? 100));
  const searchMode = params.searchMode ?? 'auto';

  const trimmedQuery = (userText || '').trim();
  const keywords = trimmedQuery
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  const items: RetrievedMemoryItem[] = [];

  // Source 1: Character static memories
  if (character.memories && character.memories.length > 0) {
    for (const mem of character.memories) {
      const match = keywords.length === 0 || keywords.some((kw) => mem.includes(kw));
      const tier: MemoryEvidenceTier = match ? 'VERIFIED' : 'PARTIAL';
      items.push({
        sourceId: 'character_memories',
        sourceName: '核心角色记忆',
        tier,
        content: mem,
        relevanceScore: match ? 0.95 : 0.4,
      });
    }
  }

  // Source 2: Main chat history (up to maxRange)
  let recentMessages: ChatMessage[] = [];
  try {
    recentMessages = await getRecentChatMessages(character.id, maxRange);
  } catch (e) {
    console.error('Failed to load recent chat messages for retrieval:', e);
  }

  if (keywords.length > 0 && searchMode !== 'off') {
    for (const msg of recentMessages) {
      if (!msg.text) continue;
      const isMatch = keywords.some((kw) => msg.text.includes(kw));
      if (isMatch) {
        const senderLabel = msg.sender === 'user' ? '用户' : character.name;
        items.push({
          sourceId: 'chat_history',
          sourceName: '微信历史聊天',
          tier: 'VERIFIED',
          content: `${senderLabel}: ${msg.text}`,
          relevanceScore: 0.85,
          timestamp: msg.timestamp,
        });
      }
    }
  }

  // Source 3: Archive DB
  if (searchMode !== 'off') {
    try {
      const archiveResult = await recallArchivedHistory(character.id, trimmedQuery, searchMode);
      if (archiveResult && archiveResult.recalledText) {
        items.push({
          sourceId: 'archive_db',
          sourceName: '历史聊天归档库',
          tier: 'VERIFIED',
          content: archiveResult.recalledText,
          relevanceScore: 0.8,
        });
      }
    } catch (e) {
      // ignore
    }
  }

  // Source 4: AI Memory Vault
  try {
    const vaultChunks = await searchAiMemoryChunks(character.id, trimmedQuery, 6);
    if (Array.isArray(vaultChunks)) {
      for (const chunk of vaultChunks) {
        items.push({
          sourceId: 'ai_memory_vault',
          sourceName: 'AI专属记忆空间',
          tier: 'VERIFIED',
          content: String(chunk.content || chunk.text || ''),
          relevanceScore: 0.9,
        });
      }
    }
  } catch (e) {
    // ignore
  }

  // Source 5: Offline Sessions & Bridge
  try {
    const offlineSessions = await getSavedSessionsForCharacter(character.id);
    if (Array.isArray(offlineSessions)) {
      for (const sess of offlineSessions.slice(-3)) {
        if (sess.contextSummary || sess.eventSummary) {
          const summaryText = sess.contextSummary || sess.eventSummary || '';
          const match = keywords.length === 0 || keywords.some((kw) => summaryText.includes(kw));
          if (match || searchMode === 'deep') {
            items.push({
              sourceId: 'offline_session',
              sourceName: '线下模式经历记录',
              tier: match ? 'VERIFIED' : 'PARTIAL',
              content: summaryText,
              relevanceScore: match ? 0.85 : 0.5,
              timestamp: sess.updatedAt,
            });
          }
        }
      }
    }
  } catch (e) {
    // ignore
  }

  // Source 6: Import journals & records
  try {
    const journals = loadFromStorage<any[]>('phone_import_journals', []);
    if (Array.isArray(journals)) {
      for (const j of journals.slice(-3)) {
        if (j.summary || j.fileName) {
          items.push({
            sourceId: 'import_records',
            sourceName: '外部导入记录档案',
            tier: 'PARTIAL',
            content: `导入文件: ${j.fileName} - 摘要: ${j.summary || '无'}`,
            relevanceScore: 0.6,
            timestamp: j.timestamp,
          });
        }
      }
    }
  } catch (e) {
    // ignore
  }

  // Source 7: World Book & System Cards
  try {
    const worldBooks = loadFromStorage<any[]>('phone_world_books', []);
    for (const wb of worldBooks) {
      if (wb.enabled !== false && Array.isArray(wb.entries)) {
        for (const entry of wb.entries) {
          if (entry.enabled !== false) {
            const isMatch = entry.constant || (entry.keyword && keywords.some((kw) => entry.keyword.includes(kw) || entry.content.includes(kw)));
            if (isMatch) {
              items.push({
                sourceId: 'world_book',
                sourceName: `世界书设定 (${wb.title})`,
                tier: entry.constant ? 'VERIFIED' : 'PARTIAL',
                content: `${entry.keyword ? `[${entry.keyword}] ` : ''}${entry.content}`,
                relevanceScore: entry.constant ? 0.75 : 0.85,
              });
            }
          }
        }
      }
    }
  } catch (e) {
    // ignore
  }

  // Sort items by relevance score descending
  items.sort((a, b) => b.relevanceScore - a.relevanceScore);

  // Determine overall evidence tier
  let overallTier: MemoryEvidenceTier = 'VERIFIED';
  if (items.length === 0) {
    overallTier = 'NOT_FOUND';
  } else if (items.every((i) => i.tier === 'PARTIAL')) {
    overallTier = 'PARTIAL';
  }

  const hitCount = items.length;
  const continuousCount = recentMessages.length;

  // Format prompt block with source tags & evidence tiering
  const promptLines: string[] = [];
  promptLines.push(`【跨源记忆检索结果 (检索范围: 最近 ${maxRange} 条 | 命中条目: ${hitCount})】`);

  if (overallTier === 'NOT_FOUND' || hitCount === 0) {
    promptLines.push(`[状态: MEMORY_NOT_FOUND] 未在多源记忆库中检索到与当前对话高度相关的特定历史或设定证据。请保持自然人设与角色常识进行回应，不得编造虚假回忆。`);
  } else {
    promptLines.push(`[状态: ${overallTier}] 成功从多源记忆库匹配到以下相关片段：`);
    for (const item of items.slice(0, 8)) {
      promptLines.push(`- [记忆源: ${item.sourceName} (${item.tier})] ${item.content}`);
    }
    if (overallTier === 'PARTIAL') {
      promptLines.push(`[提示: MEMORY_PARTIAL] 检索到的记忆证据较为零散，如有疑问可自然向用户确认。`);
    }
  }

  const formattedPromptBlock = promptLines.join('\n');

  // Log to AI activity logs using activityLogger
  activityLogger.log({
    aiId: character.id,
    aiName: character.name,
    eventType: 'ACTION_REQUEST',
    requestedAction: `跨源记忆检索 (${character.name})`,
    trigger: trimmedQuery || '常规对话检索',
    status: 'SENT',
    permissionResult: 'ALLOW',
    executionResult: 'SUCCESS',
    metadata: {
      searchRange: maxRange,
      hitCount,
      evidenceTier: overallTier,
    },
    timestamp: Date.now(),
  });

  return {
    items,
    evidenceTier: overallTier,
    formattedPromptBlock,
    metrics: {
      continuousContextCount: continuousCount,
      searchRangeCount: maxRange,
      retrievalHitCount: hitCount,
    },
  };
}
