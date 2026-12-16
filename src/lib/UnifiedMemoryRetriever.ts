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
  sourceName: string;
  sourceCategoryTag: string; // 【用户真实原话】等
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

  // Rule IV: Force trigger history retrieval for specific intent expressions
  const forceHistoryIntent = /(记得|还记得|不记得|以前|之前|上次|当时|那次|那天|讨论过|聊过|说过|提过|答应过|约定|记不记得|那个事情|过去|回忆|查一下聊天记录)/i.test(trimmedQuery);

  const keywords = trimmedQuery
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  const items: RetrievedMemoryItem[] = [];

  // Source 1: Character static memories (Manual Long-term Memory -> A/B tier)
  if (character.memories && character.memories.length > 0) {
    for (const mem of character.memories) {
      const match = forceHistoryIntent || keywords.length === 0 || keywords.some((kw) => mem.includes(kw));
      const tier: MemoryEvidenceTier = match ? 'VERIFIED' : 'PARTIAL';
      items.push({
        sourceId: 'character_memories',
        sourceName: '核心角色记忆',
        sourceCategoryTag: '【手动长期记忆】',
        tier,
        content: mem,
        relevanceScore: match ? 0.95 : 0.3,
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

  if ((forceHistoryIntent || keywords.length > 0) && searchMode !== 'off') {
    for (const msg of recentMessages) {
      if (!msg.text) continue;
      const isMatch = forceHistoryIntent || keywords.some((kw) => msg.text.includes(kw));
      if (isMatch) {
        const isUser = msg.sender === 'user';
        const sourceCatTag = isUser ? '【用户真实原话】' : '【AI历史回复，仅供语气参考，不可作为事实证明】';
        const tier: MemoryEvidenceTier = isUser ? 'VERIFIED' : 'PARTIAL'; // C-level AI replies are partial/tone-only
        const senderLabel = isUser ? '用户' : character.name;
        items.push({
          sourceId: 'chat_history',
          sourceName: '微信历史聊天',
          sourceCategoryTag: sourceCatTag,
          tier,
          content: `${senderLabel}: ${msg.text}`,
          relevanceScore: isUser ? 0.9 : 0.5,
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
          sourceCategoryTag: '【聊天归档原文】',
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
    if (vaultChunks && vaultChunks.recalledText) {
      items.push({
        sourceId: 'ai_memory_vault',
        sourceName: 'AI专属记忆空间',
        sourceCategoryTag: '【AI专属记忆文件】',
        tier: 'VERIFIED',
        content: vaultChunks.recalledText,
        relevanceScore: 0.9,
      });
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
          const match = forceHistoryIntent || keywords.length === 0 || keywords.some((kw) => summaryText.includes(kw));
          if (match || searchMode === 'deep') {
            items.push({
              sourceId: 'offline_session',
              sourceName: '线下模式经历记录',
              sourceCategoryTag: '【线下经历记录】',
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
            sourceCategoryTag: '【系统摘要】',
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
            const isMatch = entry.constant || (entry.keyword && (forceHistoryIntent || keywords.some((kw) => entry.keyword.includes(kw) || entry.content.includes(kw))));
            if (isMatch) {
              items.push({
                sourceId: 'world_book',
                sourceName: `世界书设定 (${wb.title})`,
                sourceCategoryTag: '【系统摘要】',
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

  // Determine overall evidence tier & rule enforcement (Rule VI & VII)
  const hasUserVerified = items.some((i) => i.tier === 'VERIFIED' && (i.sourceCategoryTag === '【用户真实原话】' || i.sourceCategoryTag === '【手动长期记忆】' || i.sourceCategoryTag === '【线下经历记录】'));
  const hasOnlyAiReplies = items.length > 0 && items.every((i) => i.sourceCategoryTag === '【AI历史回复，仅供语气参考，不可作为事实证明】');

  let overallTier: MemoryEvidenceTier = 'VERIFIED';
  if (items.length === 0 || hasOnlyAiReplies) {
    overallTier = 'NOT_FOUND';
  } else if (!hasUserVerified) {
    overallTier = 'PARTIAL';
  }

  const hitCount = items.length;
  const continuousCount = recentMessages.length;

  // Format prompt block with strict source category tags & fallback rules
  const promptLines: string[] = [];
  promptLines.push(`【跨源记忆检索结果 (检索范围: 最近 ${maxRange} 条 | 命中条目: ${hitCount})】`);

  if (overallTier === 'NOT_FOUND' || hitCount === 0 || hasOnlyAiReplies) {
    promptLines.push(`[状态: MEMORY_NOT_FOUND]
没有检索到足以证明该共同经历的真实记录。禁止声称自己记得，禁止根据用户问题补写细节，禁止使用“当时我们、我一直记得、你那时”等肯定回忆句式。请贴合人设自然承认没有找到或记不清，并请用户补充。`);
  } else {
    promptLines.push(`[状态: ${overallTier}] 成功从多源记忆库匹配到以下片段：`);
    for (const item of items.slice(0, 8)) {
      promptLines.push(`${item.sourceCategoryTag} ${item.content}`);
    }
    if (overallTier === 'PARTIAL') {
      promptLines.push(`[状态: MEMORY_PARTIAL]
检索到的记忆证据较为零散或部分缺失，模型只能复述已确认部分，其余必须说明不确定。`);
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
      forceHistoryIntent,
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
