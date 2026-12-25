import { AiCharacter, ChatMessage } from '../types';
import { getRecentChatMessages } from './chatDb';
import { recallArchivedHistory } from './chatArchiveDb';
import { searchAiMemoryChunks } from './aiMemoryVaultDb';
import { getSavedSessionsForCharacter } from './offline/OfflineSessionDb';
import { loadFromStorage } from './storage';
import { activityLogger } from './agent/ActivityLogger';
import { searchTheaterSessionsForCharacter } from './theater/theaterMemory';

export type MemoryEvidenceTier = 'VERIFIED' | 'PARTIAL' | 'NOT_FOUND' | 'CONFLICTED';
export type MemoryProvenance =
  | 'user_stated'
  | 'verified_fact'
  | 'history_summary'
  | 'ai_generated'
  | 'inference';

export interface RetrievedMemoryItem {
  sourceId: string;
  sourceName: string;
  sourceCategoryTag: string; // 【用户真实原话】等
  tier: MemoryEvidenceTier;
  provenance?: MemoryProvenance;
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
    sources: string[];
    failedSources: string[];
  };
}

export async function retrieveUnifiedMemories(params: {
  character: AiCharacter;
  userText: string;
  maxSearchableMessages?: number;
  searchMode?: 'off' | 'auto' | 'deep';
  authorizedLifeEvents?: Array<{ title: string; summary?: string; latestProgress?: string; status?: string }>;
  agreements?: Array<{ title: string; summary?: string }>;
  ongoingTopics?: Array<{ title: string; summary?: string; status?: string }>;
}): Promise<UnifiedMemoryRetrievalResult> {
  const { character, userText } = params;
  const maxRange = Math.max(30, Math.min(10000, params.maxSearchableMessages ?? character.maxSearchableMessages ?? 100));
  const searchMode = params.searchMode ?? 'auto';

  const trimmedQuery = (userText || '').trim();
  const sourcesSearched = new Set<string>();
  const failedSources: string[] = [];

  // Rule IV: Force trigger history retrieval for specific intent expressions
  const forceHistoryIntent = /(记得|还记得|不记得|以前|之前|上次|当时|那次|那天|讨论过|聊过|说过|提过|答应过|约定|记不记得|那个事情|过去|回忆|查一下聊天记录)/i.test(trimmedQuery);

  const keywords = trimmedQuery
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  const items: RetrievedMemoryItem[] = [];

  // Source 1: Character static memories (Manual Long-term Memory -> A/B tier)
  sourcesSearched.add('character_memories');
  if (character.memories && character.memories.length > 0) {
    for (const mem of character.memories) {
      const match = forceHistoryIntent || keywords.length === 0 || keywords.some((kw) => mem.includes(kw));
      const tier: MemoryEvidenceTier = match ? 'VERIFIED' : 'PARTIAL';
      items.push({
        sourceId: 'character_memories',
        sourceName: '核心角色记忆',
        sourceCategoryTag: '【手动长期记忆】',
        tier,
        provenance: 'verified_fact',
        content: mem,
        relevanceScore: match ? 0.95 : 0.3,
      });
    }
  }

  // Source 2: Main chat history (up to maxRange)
  sourcesSearched.add('chat_history');
  let recentMessages: ChatMessage[] = [];
  try {
    recentMessages = await getRecentChatMessages(character.id, maxRange);
  } catch (e) {
    failedSources.push('chat_history');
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
          provenance: isUser ? 'user_stated' : 'ai_generated',
          content: `${senderLabel}: ${msg.text}`,
          relevanceScore: isUser ? 0.9 : 0.5,
          timestamp: msg.timestamp,
        });
      }
    }
  }

  // Source 3: Archive DB
  if (searchMode !== 'off') {
    sourcesSearched.add('archive_db');
    try {
      const archiveResult = await recallArchivedHistory(character.id, trimmedQuery, searchMode);
      if (archiveResult && archiveResult.recalledText) {
        items.push({
          sourceId: 'archive_db',
          sourceName: '历史聊天归档库',
          sourceCategoryTag: '【聊天归档原文】',
          tier: 'VERIFIED',
          provenance: 'user_stated',
          content: archiveResult.recalledText,
          relevanceScore: 0.8,
        });
      }
    } catch {
      failedSources.push('archive_db');
    }
  }

  // Source 4: AI Memory Vault
  sourcesSearched.add('ai_memory_vault');
  try {
    const vaultChunks = await searchAiMemoryChunks(character.id, trimmedQuery, 6);
    if (vaultChunks && vaultChunks.recalledText) {
      items.push({
        sourceId: 'ai_memory_vault',
        sourceName: 'AI专属记忆空间',
        sourceCategoryTag: '【AI专属记忆文件】',
        tier: 'VERIFIED',
        provenance: 'verified_fact',
        content: vaultChunks.recalledText,
        relevanceScore: 0.9,
      });
    }
  } catch {
    failedSources.push('ai_memory_vault');
  }

  // Source 5: Offline Sessions & Bridge
  sourcesSearched.add('offline_session');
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
              provenance: 'history_summary',
              content: summaryText,
              relevanceScore: match ? 0.85 : 0.5,
              timestamp: sess.updatedAt,
            });
          }
        }
      }
    }
  } catch {
    failedSources.push('offline_session');
  }

  // Source 6: Import journals & records (isolated to character when characterId exists)
  sourcesSearched.add('import_records');
  try {
    const journals = loadFromStorage<any[]>('phone_import_journals', []);
    if (Array.isArray(journals)) {
      const scopedJournals = journals.filter(
        (j) => !j?.characterId || j.characterId === character.id
      );
      for (const j of scopedJournals.slice(-3)) {
        if (j.summary || j.fileName) {
          items.push({
            sourceId: 'import_records',
            sourceName: '外部导入记录档案',
            sourceCategoryTag: '【系统摘要】',
            tier: 'PARTIAL',
            provenance: 'history_summary',
            content: `导入文件: ${j.fileName} - 摘要: ${j.summary || '无'}`,
            relevanceScore: 0.6,
            timestamp: j.timestamp,
          });
        }
      }
    }
  } catch {
    failedSources.push('import_records');
  }

  // Source 7: World Book & System Cards (isolated when bound to characterId)
  sourcesSearched.add('world_book');
  try {
    const worldBooks = loadFromStorage<any[]>('phone_world_books', []);
    for (const wb of worldBooks) {
      if (wb.characterId && wb.characterId !== character.id) continue;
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
                provenance: 'verified_fact',
                content: `${entry.keyword ? `[${entry.keyword}] ` : ''}${entry.content}`,
                relevanceScore: entry.constant ? 0.75 : 0.85,
              });
            }
          }
        }
      }
    }
  } catch {
    failedSources.push('world_book');
  }

  // Source 8: Authorized Life Events
  if (Array.isArray(params.authorizedLifeEvents) && params.authorizedLifeEvents.length > 0) {
    sourcesSearched.add('life_events');
    for (const evt of params.authorizedLifeEvents.slice(0, 6)) {
      items.push({
        sourceId: 'life_events',
        sourceName: '用户近期生活事件',
        sourceCategoryTag: '【授权生活事件】',
        tier: 'VERIFIED',
        provenance: 'verified_fact',
        content: `${evt.title}${evt.summary ? `：${evt.summary}` : ''}${evt.latestProgress ? `（进展：${evt.latestProgress}）` : ''}`,
        relevanceScore: 0.88,
      });
    }
  }

  // Source 9: Agreements / Ongoing Topics
  if (Array.isArray(params.agreements) && params.agreements.length > 0) {
    sourcesSearched.add('agreements');
    for (const ag of params.agreements.slice(0, 4)) {
      items.push({
        sourceId: 'agreements',
        sourceName: '约定事项',
        sourceCategoryTag: '【约定与计划】',
        tier: 'VERIFIED',
        provenance: 'user_stated',
        content: `${ag.title}${ag.summary ? `：${ag.summary}` : ''}`,
        relevanceScore: 0.9,
      });
    }
  }

  if (Array.isArray(params.ongoingTopics) && params.ongoingTopics.length > 0) {
    sourcesSearched.add('ongoing_topics');
    for (const tp of params.ongoingTopics.slice(0, 5)) {
      items.push({
        sourceId: 'ongoing_topics',
        sourceName: '持续话题',
        sourceCategoryTag: '【进行中话题】',
        tier: tp.status === 'uncertain' ? 'PARTIAL' : 'VERIFIED',
        provenance: tp.status === 'uncertain' ? 'inference' : 'history_summary',
        content: `[${tp.status || 'active'}] ${tp.title}${tp.summary ? `：${tp.summary}` : ''}`,
        relevanceScore: 0.86,
      });
    }
  }

  // Source 10: Theater Co-Play Experiences (strictly isolated to characterId & tagged fictional_story)
  if (searchMode !== 'off') {
    sourcesSearched.add('theater_experience');
    try {
      const theaterHits = await searchTheaterSessionsForCharacter(character.id, trimmedQuery, {
        forceHistoryIntent,
        maxResults: 4,
      });
      for (const hit of theaterHits) {
        items.push({
          sourceId: 'theater_experience',
          sourceName: `小剧场共游《${hit.title}》`,
          sourceCategoryTag: '【小剧场虚构共游记录·非现实事件】',
          tier: hit.matchedBy.some((m) => m === 'dialogue' || m === 'summary' || m === 'date')
            ? 'VERIFIED'
            : 'PARTIAL',
          provenance: 'history_summary',
          content: hit.excerpt,
          relevanceScore: Math.min(0.92, 0.55 + hit.relevanceScore * 0.25),
          timestamp: hit.realTimestamp,
        });
      }
    } catch {
      failedSources.push('theater_experience');
    }
  }

  // Sort items by relevance score descending
  items.sort((a, b) => b.relevanceScore - a.relevanceScore);

  // Determine overall evidence tier & rule enforcement (Rule VI & VII)
  const hasUserVerified = items.some((i) => i.tier === 'VERIFIED' && (
    i.sourceCategoryTag === '【用户真实原话】' ||
    i.sourceCategoryTag === '【手动长期记忆】' ||
    i.sourceCategoryTag === '【线下经历记录】' ||
    i.sourceCategoryTag === '【小剧场虚构共游记录·非现实事件】'
  ));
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
    if (items.some((i) => i.sourceId === 'theater_experience')) {
      promptLines.push('[虚构与现实隔离规则] 标注为【小剧场虚构共游记录·非现实事件】的内容是双方共同玩过的虚构剧本，严禁当作现实生活中真实发生过的经历。');
    }
    if (overallTier === 'PARTIAL') {
      promptLines.push(`[状态: MEMORY_PARTIAL]
检索到的记忆证据较为零散或部分缺失，模型只能复述已确认部分，其余必须说明不确定。`);
    }
  }

  const formattedPromptBlock = promptLines.join('\n');

  const sourcesList = Array.from(sourcesSearched);
  const retrievedProvenanceCounts = items.slice(0, 8).map((item) => ({
    sourceId: item.sourceId,
    provenance: item.provenance || (item.tier === 'VERIFIED' ? 'verified_fact' : 'history_summary'),
  }));

  // Log to AI activity logs using activityLogger
  activityLogger.log({
    aiId: character.id,
    aiName: character.name,
    eventType: 'ACTION_REQUEST',
    requestedAction: `跨源记忆检索 (${character.name})`,
    trigger: trimmedQuery || '常规对话检索',
    status: 'SENT',
    permissionResult: 'ALLOW',
    executionResult: failedSources.length === 0 ? 'SUCCESS' : 'FAILED',
    metadata: {
      searchRange: maxRange,
      hitCount,
      evidenceTier: overallTier,
      forceHistoryIntent,
      sources: sourcesList,
      failedSources,
      provenanceSample: retrievedProvenanceCounts,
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
      sources: sourcesList,
      failedSources,
    },
  };
}

/**
 * Shared proactive retrieval entry point reusing retrieveUnifiedMemories (Module 08).
 * Strictly enforces per-character isolation and context_care permission.
 */
export async function buildProactiveMemoryContext(params: {
  character: AiCharacter;
  triggerSummary: string;
  contextCareAllowed: boolean;
  authorizedLifeEvents?: Array<{ title: string; summary?: string; latestProgress?: string; status?: string }>;
  agreements?: Array<{ title: string; summary?: string }>;
  ongoingTopics?: Array<{ title: string; summary?: string; status?: string }>;
}): Promise<{
  formattedPromptBlock: string;
  evidenceTier: MemoryEvidenceTier;
  sources: string[];
  hitCount: number;
  failedSources: string[];
}> {
  if (!params.contextCareAllowed) {
    return {
      formattedPromptBlock: '【跨源记忆检索】: 已按用户权限屏蔽（context_care=DENY，禁止读取记忆库/归档/线下记录/生活事件）',
      evidenceTier: 'NOT_FOUND',
      sources: [],
      hitCount: 0,
      failedSources: [],
    };
  }
  const result = await retrieveUnifiedMemories({
    character: params.character,
    userText: params.triggerSummary,
    maxSearchableMessages: params.character.maxSearchableMessages ?? 100,
    searchMode: 'auto',
    authorizedLifeEvents: params.authorizedLifeEvents,
    agreements: params.agreements,
    ongoingTopics: params.ongoingTopics,
  });
  return {
    formattedPromptBlock: result.formattedPromptBlock,
    evidenceTier: result.evidenceTier,
    sources: result.metrics.sources,
    hitCount: result.metrics.retrievalHitCount,
    failedSources: result.metrics.failedSources,
  };
}
