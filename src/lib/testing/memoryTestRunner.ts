/**
 * memoryTestRunner.ts
 * Tests cross-source memory & context retrieval independently for every source:
 * recent chat, full local chat, long-term memory, chat archive, AI memory vault,
 * offline sessions, imported history, agreements, ongoing topics, and Android native index.
 * Strictly honors context_care permissions and never writes test queries to long-term memory.
 */

import type { AiCharacter } from '../../types';
import { getAllChatMessagesForCharacter, getRecentChatMessages } from '../chatDb';
import { recallArchivedHistory } from '../chatArchiveDb';
import { getAiMemoryChunks } from '../aiMemoryVaultDb';
import { getSavedSessionsForCharacter } from '../offline/OfflineSessionDb';
import { getActiveOngoingTopics } from '../proactive/ongoingTopicsStore';
import { retrieveUnifiedMemories } from '../UnifiedMemoryRetriever';
import { permissionManager } from '../agent/PermissionManager';
import { isAndroidNativeRuntime } from '../proactive/proactiveNativeBridge';
import { loadApiSettings } from '../apiConfigStore';
import { createTestContext } from './testContext';
import { buildReport, type SelfCheckTask } from './testRunner';
import type { TestExecutionMode, TestReport, TestStep } from './testTypes';

export interface MemorySourceReportItem {
  sourceId: string;
  sourceName: string;
  accessed: boolean;
  authorized: boolean;
  searchableCount: number;
  effectiveRange: number | string;
  hitCount: number;
  latestHitAt?: number;
  durationMs: number;
  failureReason?: string;
  snippets: Array<{ text: string; timestamp?: number; isAiGenerated?: boolean }>;
}

export const MEMORY_RANGE_PROBES = [30, 100, 600, 1000, 5000, 10000] as const;

export async function runMemoryRetrievalTest(
  character: AiCharacter,
  params: {
    query: string;
    requestedRange?: number;
    mode?: TestExecutionMode;
  }
): Promise<{ report: TestReport; sources: MemorySourceReportItem[] }> {
  const mode: TestExecutionMode = params.mode ?? 'simulate';
  const query = (params.query || '').trim() || '我们以前讨论过什么电脑配置？';
  const requestedRange = Math.max(
    30,
    Math.min(10000, params.requestedRange ?? character.maxSearchableMessages ?? 100)
  );
  const ctx = createTestContext({
    moduleId: 'memory',
    scenarioId: `range_${requestedRange}`,
    mode,
    character,
  });

  const contextCarePerm = permissionManager.checkAiPermission(character.id, 'context_care');
  const authorized = contextCarePerm !== 'DENY';

  const keywords = query
    .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2);

  const matchText = (text: string): boolean => {
    if (!text) return false;
    if (keywords.length === 0) return true;
    return keywords.some((kw) => text.toLowerCase().includes(kw.toLowerCase()));
  };

  const sources: MemorySourceReportItem[] = [];

  // 1. Recent chat (continuous context window)
  {
    const t0 = Date.now();
    try {
      const recent = await getRecentChatMessages(character.id, Math.min(30, requestedRange));
      const hits = authorized ? recent.filter((m) => matchText(m.text || '')) : [];
      sources.push({
        sourceId: 'recent_chat',
        sourceName: '最近聊天记录',
        accessed: authorized,
        authorized,
        searchableCount: recent.length,
        effectiveRange: Math.min(30, requestedRange),
        hitCount: hits.length,
        latestHitAt: hits.length ? Math.max(...hits.map((h) => h.timestamp || 0)) : undefined,
        durationMs: Date.now() - t0,
        failureReason: authorized ? undefined : 'context_care 权限已禁止',
        snippets: hits.slice(-5).map((h) => ({
          text: `${h.sender === 'user' ? '用户' : character.name}: ${(h.text || '').slice(0, 140)}`,
          timestamp: h.timestamp,
          isAiGenerated: h.sender !== 'user',
        })),
      });
    } catch (e: any) {
      sources.push({
        sourceId: 'recent_chat',
        sourceName: '最近聊天记录',
        accessed: false,
        authorized,
        searchableCount: 0,
        effectiveRange: Math.min(30, requestedRange),
        hitCount: 0,
        durationMs: Date.now() - t0,
        failureReason: e?.message || '读取失败',
        snippets: [],
      });
    }
  }

  // 2. Full local chat history (honoring requestedRange 30~10000)
  {
    const t0 = Date.now();
    try {
      const allMsgs = await getAllChatMessagesForCharacter(character.id);
      const sliced = allMsgs.slice(-requestedRange);
      const hits = authorized ? sliced.filter((m) => matchText(m.text || '')) : [];
      sources.push({
        sourceId: 'full_chat',
        sourceName: '完整本地聊天记录',
        accessed: authorized,
        authorized,
        searchableCount: allMsgs.length,
        effectiveRange: requestedRange,
        hitCount: hits.length,
        latestHitAt: hits.length ? Math.max(...hits.map((h) => h.timestamp || 0)) : undefined,
        durationMs: Date.now() - t0,
        failureReason: authorized ? undefined : 'context_care 权限已禁止',
        snippets: hits.slice(-5).map((h) => ({
          text: `${h.sender === 'user' ? '用户' : character.name}: ${(h.text || '').slice(0, 140)}`,
          timestamp: h.timestamp,
          isAiGenerated: h.sender !== 'user',
        })),
      });

      // 2b. Imported history subset
      const imported = allMsgs.filter(
        (m) => Boolean((m as any).importSessionId) || Boolean((m as any).isImported)
      );
      const impHits = authorized ? imported.filter((m) => matchText(m.text || '')) : [];
      sources.push({
        sourceId: 'imported_history',
        sourceName: '已导入历史记录',
        accessed: authorized,
        authorized,
        searchableCount: imported.length,
        effectiveRange: '全部已导入',
        hitCount: impHits.length,
        latestHitAt: impHits.length ? Math.max(...impHits.map((h) => h.timestamp || 0)) : undefined,
        durationMs: 1,
        failureReason: authorized ? undefined : 'context_care 权限已禁止',
        snippets: impHits.slice(-3).map((h) => ({
          text: (h.text || '').slice(0, 140),
          timestamp: h.timestamp,
          isAiGenerated: h.sender !== 'user',
        })),
      });
    } catch (e: any) {
      sources.push({
        sourceId: 'full_chat',
        sourceName: '完整本地聊天记录',
        accessed: false,
        authorized,
        searchableCount: 0,
        effectiveRange: requestedRange,
        hitCount: 0,
        durationMs: Date.now() - t0,
        failureReason: e?.message || '读取失败',
        snippets: [],
      });
      sources.push({
        sourceId: 'imported_history',
        sourceName: '已导入历史记录',
        accessed: false,
        authorized,
        searchableCount: 0,
        effectiveRange: '全部已导入',
        hitCount: 0,
        durationMs: 0,
        failureReason: e?.message || '读取失败',
        snippets: [],
      });
    }
  }

  // 3. Long-term memories
  {
    const t0 = Date.now();
    const mems = Array.isArray(character.memories) ? character.memories : [];
    const hits = authorized ? mems.filter((m) => matchText(String(m || ''))) : [];
    sources.push({
      sourceId: 'long_term_memory',
      sourceName: '角色长期记忆',
      accessed: authorized,
      authorized,
      searchableCount: mems.length,
      effectiveRange: mems.length,
      hitCount: hits.length,
      durationMs: Date.now() - t0,
      failureReason: authorized ? undefined : 'context_care 权限已禁止',
      snippets: hits.slice(0, 5).map((h) => ({ text: String(h).slice(0, 140), isAiGenerated: false })),
    });
  }

  // 4. Chat archive DB
  {
    const t0 = Date.now();
    try {
      const archived = authorized ? await recallArchivedHistory(character.id, query, 'deep') : null;
      const hitCount = archived ? archived.matchedCount : 0;
      const snippetText = archived?.recalledText?.trim() || '';
      sources.push({
        sourceId: 'chat_archive',
        sourceName: '聊天归档库',
        accessed: authorized,
        authorized,
        searchableCount: hitCount,
        effectiveRange: '归档库全量索引',
        hitCount,
        durationMs: archived ? archived.durationMs : Date.now() - t0,
        failureReason: authorized ? undefined : 'context_care 权限已禁止',
        snippets: snippetText
          ? snippetText
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean)
              .slice(0, 5)
              .map((line) => ({ text: line.slice(0, 140), isAiGenerated: false }))
          : [],
      });
    } catch (e: any) {
      sources.push({
        sourceId: 'chat_archive',
        sourceName: '聊天归档库',
        accessed: false,
        authorized,
        searchableCount: 0,
        effectiveRange: '归档库',
        hitCount: 0,
        durationMs: Date.now() - t0,
        failureReason: e?.message || '归档库读取失败',
        snippets: [],
      });
    }
  }

  // 5. AI exclusive memory vault files
  {
    const t0 = Date.now();
    try {
      const chunks = authorized ? await getAiMemoryChunks(character.id) : [];
      const hits = chunks.filter((c) => matchText(`${c.fileName || ''} ${c.text || ''}`));
      sources.push({
        sourceId: 'memory_vault',
        sourceName: 'AI专属记忆文件',
        accessed: authorized,
        authorized,
        searchableCount: chunks.length,
        effectiveRange: chunks.length,
        hitCount: hits.length,
        durationMs: Date.now() - t0,
        failureReason: authorized ? undefined : 'context_care 权限已禁止',
        snippets: hits.slice(0, 5).map((c) => ({
          text: `${c.fileName || '记忆文档'}: ${(c.text || '').slice(0, 140)}`,
          isAiGenerated: false,
        })),
      });
    } catch (e: any) {
      sources.push({
        sourceId: 'memory_vault',
        sourceName: 'AI专属记忆文件',
        accessed: false,
        authorized,
        searchableCount: 0,
        effectiveRange: '记忆库',
        hitCount: 0,
        durationMs: Date.now() - t0,
        failureReason: e?.message || '记忆库读取失败',
        snippets: [],
      });
    }
  }

  // 6. Offline mode sessions
  {
    const t0 = Date.now();
    try {
      const sessions = authorized ? await getSavedSessionsForCharacter(character.id) : [];
      const hits = sessions.filter((s) =>
        matchText(
          `${s.sceneName || ''} ${s.sceneSnapshot?.name || ''} ${s.sceneSnapshot?.location || ''} ${s.sceneSnapshot?.atmosphere || ''} ${s.sceneSnapshot?.background || ''}`
        )
      );
      sources.push({
        sourceId: 'offline_sessions',
        sourceName: '线下模式经历',
        accessed: authorized,
        authorized,
        searchableCount: sessions.length,
        effectiveRange: sessions.length,
        hitCount: hits.length,
        latestHitAt: hits.length ? Math.max(...hits.map((s) => s.endedAt || s.startedAt || 0)) : undefined,
        durationMs: Date.now() - t0,
        failureReason: authorized ? undefined : 'context_care 权限已禁止',
        snippets: hits.slice(0, 4).map((s) => ({
          text: `${s.sceneName || s.sceneSnapshot?.name || '线下经历'}: ${(s.sceneSnapshot?.location || s.sceneSnapshot?.background || '').slice(0, 140)}`,
          timestamp: s.endedAt || s.startedAt,
          isAiGenerated: false,
        })),
      });
    } catch (e: any) {
      sources.push({
        sourceId: 'offline_sessions',
        sourceName: '线下模式经历',
        accessed: false,
        authorized,
        searchableCount: 0,
        effectiveRange: '线下记录',
        hitCount: 0,
        durationMs: Date.now() - t0,
        failureReason: e?.message || '线下记录读取失败',
        snippets: [],
      });
    }
  }

  // 7. Agreements (stored under character notes/agreements if present)
  {
    const t0 = Date.now();
    const rawAgreements: any[] = Array.isArray((character as any).agreements)
      ? (character as any).agreements
      : [];
    const hits = authorized
      ? rawAgreements.filter((a) => matchText(`${a?.title || ''} ${a?.summary || ''} ${String(a || '')}`))
      : [];
    sources.push({
      sourceId: 'agreements',
      sourceName: '用户与AI的约定',
      accessed: authorized,
      authorized,
      searchableCount: rawAgreements.length,
      effectiveRange: rawAgreements.length,
      hitCount: hits.length,
      durationMs: Date.now() - t0,
      failureReason: authorized ? undefined : 'context_care 权限已禁止',
      snippets: hits.slice(0, 4).map((a) => ({
        text: `${a?.title || ''} ${a?.summary || String(a || '')}`.trim().slice(0, 140),
        isAiGenerated: false,
      })),
    });
  }

  // 8. Ongoing topics
  {
    const t0 = Date.now();
    const topics = authorized ? getActiveOngoingTopics(character.id) : [];
    const hits = topics.filter((tp) => matchText(`${tp.title || ''} ${tp.summary || ''}`));
    sources.push({
      sourceId: 'ongoing_topics',
      sourceName: '正在进行中的事项',
      accessed: authorized,
      authorized,
      searchableCount: topics.length,
      effectiveRange: topics.length,
      hitCount: hits.length,
      latestHitAt: hits.length ? Math.max(...hits.map((tp) => tp.updatedAt || 0)) : undefined,
      durationMs: Date.now() - t0,
      failureReason: authorized ? undefined : 'context_care 权限已禁止',
      snippets: hits.slice(0, 4).map((tp) => ({
        text: `${tp.title || ''}: ${(tp.summary || '').slice(0, 120)}`,
        timestamp: tp.updatedAt,
        isAiGenerated: false,
      })),
    });
  }

  // 9. Android native background memory index
  {
    const isNative = isAndroidNativeRuntime();
    sources.push({
      sourceId: 'android_native_index',
      sourceName: 'Android原生后台记忆索引',
      accessed: false,
      authorized,
      searchableCount: 0,
      effectiveRange: isNative ? '上限 600 条（按需同步）' : '网页预览无原生索引',
      hitCount: 0,
      durationMs: 0,
      failureReason: isNative
        ? '需在原生后台巡检中实测触发（可在基础诊断页提交一次安卓后台巡检）'
        : '当前为网页预览环境，无 Android 原生文件系统',
      snippets: [],
    });
  }

  // Verify UnifiedMemoryRetriever honours requestedRange without truncating to 100
  let unifiedRangeUsed = 0;
  let unifiedHitCount = 0;
  let unifiedEvidenceTier = 'NOT_FOUND';
  let unifiedPromptBlock = '';
  try {
    const unified = await retrieveUnifiedMemories({
      character,
      userText: query,
      maxSearchableMessages: requestedRange,
      searchMode: 'deep',
    });
    unifiedRangeUsed = unified.metrics.searchRangeCount;
    unifiedHitCount = unified.metrics.retrievalHitCount;
    unifiedEvidenceTier = unified.evidenceTier;
    unifiedPromptBlock = unified.formattedPromptBlock;
  } catch {
    // keep metrics at 0
  }

  const rangeIntact = unifiedRangeUsed === requestedRange || !authorized;
  const steps: TestStep[] = [
    {
      id: 'range_check',
      label: `检索范围验证（请求 ${requestedRange} 条）`,
      status: rangeIntact ? 'pass' : 'fail',
      detail: `UnifiedMemoryRetriever 实际使用范围：${unifiedRangeUsed} 条（未硬编码截断至 100）`,
    },
    {
      id: 'sources_summary',
      label: `跨源检测完成（${sources.length} 个来源）`,
      status: authorized ? 'pass' : 'blocked',
      detail: `合计命中 ${sources.reduce((a, s) => a + s.hitCount, 0)} 条，证据等级：${unifiedEvidenceTier}`,
    },
  ];

  let apiCallCount = 0;
  let tokenUsage = 0;
  let status: TestReport['status'] = authorized ? (rangeIntact ? 'PASS' : 'FAIL') : 'BLOCKED';
  let actualResult = authorized
    ? `请求范围 ${requestedRange} 条，实际检索 ${unifiedRangeUsed} 条，统一检索命中 ${unifiedHitCount} 条`
    : 'context_care 权限已禁止，已严格屏蔽所有私有记忆来源';

  if (mode === 'simulate') {
    steps.push({
      id: 'api',
      label: 'API 回答测试',
      status: 'not_executed',
      detail: '模拟诊断模式未调用模型，且绝不将测试问题写入长期记忆',
    });
  } else if (!authorized) {
    steps.push({
      id: 'api',
      label: 'API 回答测试',
      status: 'not_executed',
      detail: '权限已禁止，安全中止',
    });
  } else {
    try {
      const apiCfg = loadApiSettings().textGeneration;
      const resp = await fetch('/api/gemini/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          character,
          messages: [{ id: ctx.testId, sender: 'user', text: query, timestamp: Date.now() }],
          memoryContext: unifiedPromptBlock,
          apiConfig: apiCfg,
        }),
      });
      apiCallCount = 1;
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || data?.error) {
        status = 'FAIL';
        const errMsg = data?.error || `HTTP ${resp.status}`;
        steps.push({ id: 'api', label: '真实 API 回答', status: 'fail', detail: errMsg });
        actualResult = `记忆检索成功，但模型调用失败：${errMsg}`;
      } else {
        tokenUsage = Number(data?.usage?.totalTokens || 0);
        const answer = String(data?.text || data?.reply || (Array.isArray(data?.messages) ? data.messages.join('\n') : '')).trim();
        steps.push({
          id: 'api',
          label: '真实 API 回答（未写入长期记忆）',
          status: 'pass',
          detail: answer ? `回答预览：${answer.slice(0, 120)}${answer.length > 120 ? '…' : ''}` : '模型返回空内容',
        });
        actualResult = `已提交 ${unifiedHitCount} 条证据给模型，获得回答（未污染长期记忆）`;
      }
    } catch (e: any) {
      apiCallCount = 1;
      status = 'FAIL';
      steps.push({ id: 'api', label: '真实 API 回答异常', status: 'fail', detail: e?.message || '网络异常' });
      actualResult = `模型请求异常：${e?.message || '网络异常'}`;
    }
  }

  const report = buildReport({
    testId: ctx.testId,
    moduleId: 'memory',
    scenarioId: `range_${requestedRange}`,
    testName: `记忆检索验证（${requestedRange}条）`,
    characterId: character.id,
    characterName: character.name,
    testMode: mode,
    startedAt: ctx.startedAt,
    status,
    steps,
    expectedResult: authorized
      ? `准确按 ${requestedRange} 条范围检索全部授权记忆源，不被硬编码 100 条截断`
      : 'context_care=DENY 时必须返回 0 条私有记忆',
    actualResult,
    blockReason: authorized ? undefined : 'context_care 权限为 DENY',
    apiCallCount,
    tokenUsage,
    metadata: { query, requestedRange, unifiedRangeUsed, unifiedHitCount, unifiedEvidenceTier },
  });

  return { report, sources };
}

export function getMemorySelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  return [100, 1000, 10000].map((range) => ({
    moduleId: 'memory',
    moduleTitle: '记忆与上下文检索测试',
    taskName: `跨源检索范围验证（${range}条）`,
    run: async () => (await runMemoryRetrievalTest(character, { query: '我们以前讨论过什么？', requestedRange: range })).report,
  }));
}
