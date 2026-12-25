/**
 * theaterMemoryTestRunner.ts
 * Zero-cost simulated diagnostics for Theater long-plot memory, full-history summaries,
 * dual timestamps, cross-session retrieval, per-AI isolation, and rollback invalidation.
 */

import type { AiCharacter, TheaterMessage, TheaterSession } from '../../types';
import {
  buildFullTheaterSummaryDigest,
  buildLayeredTheaterContext,
  formatRealDateShort,
  searchTheaterSessionsList,
} from '../theater/theaterMemory';
import { truncateAndRollbackSession } from '../theater/theaterHistory';
import { saveTestReport } from './testReportStore';
import type { TestReport, TestStep } from './testTypes';
import type { SelfCheckTask } from './testRunner';

export const THEATER_MEMORY_SCENARIOS = [
  { id: 'layered_over_60_recall', label: '突破60条召回早期剧情' },
  { id: 'summary_over_500_digest', label: '520条长剧场全脉络摘要' },
  { id: 'dual_timestamps', label: '真实时间+剧内时间并存' },
  { id: 'search_by_real_date', label: '按真实日期检索剧场' },
  { id: 'search_by_dialogue_keyword', label: '按历史原话关键词检索' },
  { id: 'per_ai_isolation', label: '不同AI剧场记忆隔离' },
  { id: 'delete_rollback_invalidation', label: '回滚清理过期分层索引' },
  { id: 'legacy_session_compat', label: '旧版缺字段存档兼容' },
] as const;

function makeDummySession(characterId: string, count: number, overrides?: Partial<TheaterSession>): TheaterSession {
  const baseTs = Date.now() - count * 60_000;
  const messages: TheaterMessage[] = [];
  for (let i = 0; i < count; i++) {
    messages.push({
      id: `tc_m_${i}`,
      sender: i % 2 === 0 ? 'user' : 'ai',
      text:
        i === 2
          ? '我把一枚刻着青铜怀表的钥匙藏在老钟楼第三级石阶下了。'
          : i === 180
          ? '中段转折：我们在雨夜的灯塔达成了秘密约定，绝不背叛彼此。'
          : i === count - 1
          ? '我们终于迎来了黎明，站在港口眺望海面。'
          : `第 ${i + 1} 轮日常推进对话。`,
      timestamp: baseTs + i * 60_000,
      storyTime: `王国历第${Math.floor(i / 20) + 1}天 黄昏`,
      storyLocation: i < 10 ? '老钟楼' : i < 200 ? '雨夜灯塔' : '黎明港口',
    });
  }
  return {
    id: `tc_theater_${characterId}`,
    characterId,
    selectedAiId: characterId,
    title: '青铜钟楼之谜',
    worldBackground: '蒸汽与海雾交织的虚构港口城市',
    initialScene: '王国历第1天 雨夜老钟楼',
    currentTime: '王国历第26天 清晨',
    currentLocation: '黎明港口',
    chapter: '终章',
    userRole: { id: 'ur_1', name: '旅人', avatar: '', gender: 'other', identity: '钟表匠学徒', description: '', secret: '' },
    aiRole: { id: 'ar_1', name: '沈舟', avatar: '', gender: 'other', identity: '灯塔守望者', description: '', secret: '' },
    messages,
    tasks: [{ id: 't1', text: '找到青铜怀表真相', completed: false }],
    inventory: [{ id: 'it1', name: '青铜钥匙', count: 1, description: '开启钟楼密室' }],
    intimacy: 78,
    status: 'playing',
    sourceType: 'theater',
    realityScope: 'fictional_story',
    sharedActivity: true,
    allowAiMemoryAccess: true,
    createdAt: baseTs,
    updatedAt: baseTs + (count - 1) * 60_000,
    ...overrides,
  };
}

export async function runTheaterMemoryTestScenario(
  character: AiCharacter,
  scenarioId: string
): Promise<TestReport> {
  const startedAt = Date.now();
  const steps: TestStep[] = [];
  let passed = false;
  let expectedResult = '';
  let actualResult = '';
  let testName = scenarioId;

  const check = (id: string, label: string, ok: boolean, detail: string) => {
    steps.push({ id, label, status: ok ? 'pass' : 'fail', detail });
    return ok;
  };

  switch (scenarioId) {
    case 'layered_over_60_recall': {
      testName = '突破 60 条限制召回早期剧情';
      expectedResult = '120 条剧情中，提问早期关键词可召回第 3 条原话';
      const s = makeDummySession(character.id, 120);
      const ctx = buildLayeredTheaterContext(s, '你还记得青铜怀表钥匙藏在哪吗');
      const ok1 = check('hit_old', '召回早期第3条原文', ctx.formattedPrompt.includes('第三级石阶下'), `早期命中=${ctx.stats.olderKeywordHitCount}条`);
      const ok2 = check('segments', '包含早期分段摘要', ctx.stats.segmentCount >= 2, `分段数=${ctx.stats.segmentCount}`);
      const ok3 = check('foreshadow', '包含未完伏笔与物品', ctx.formattedPrompt.includes('青铜钥匙'), `伏笔数=${ctx.stats.foreshadowingCount}`);
      passed = ok1 && ok2 && ok3;
      actualResult = `总消息=${ctx.stats.totalMessages}，早期召回=${ctx.stats.olderKeywordHitCount}，分段=${ctx.stats.segmentCount}`;
      break;
    }

    case 'summary_over_500_digest': {
      testName = '520 条长剧场全流程摘要';
      expectedResult = '全历史摘要同时覆盖开篇（第3条）、中段（第181条）与结局（第520条），不再仅截取最后25条';
      const s = makeDummySession(character.id, 520);
      const digest = buildFullTheaterSummaryDigest(s);
      const ok1 = check('early', '覆盖开篇阶段', digest.includes('青铜怀表'), '检查第3条');
      const ok2 = check('mid', '覆盖中段转折', digest.includes('雨夜的灯塔'), '检查第181条');
      const ok3 = check('end', '覆盖收尾结局', digest.includes('黎明'), '检查第520条');
      passed = ok1 && ok2 && ok3;
      actualResult = `摘要覆盖开篇=${ok1 ? '是' : '否'}，中段=${ok2 ? '是' : '否'}，结局=${ok3 ? '是' : '否'}（长度${digest.length}字）`;
      break;
    }

    case 'dual_timestamps': {
      testName = '真实时间与剧内时间双时间戳';
      expectedResult = '提示词与检索摘要同时标明真实日期与虚构剧内时间，互不混淆';
      const s = makeDummySession(character.id, 5);
      const ctx = buildLayeredTheaterContext(s, '继续');
      const realStr = formatRealDateShort(s.messages[0].timestamp);
      const ok1 = check('real_ts', '包含真实发送时间', ctx.formattedPrompt.includes('真实:'), realStr);
      const ok2 = check('story_ts', '包含虚构剧内时间', ctx.formattedPrompt.includes('剧内:王国历第1天'), '老钟楼');
      passed = ok1 && ok2;
      actualResult = passed ? '真实与剧内双时间戳均清晰存在' : '缺少双时间戳字段';
      break;
    }

    case 'search_by_real_date': {
      testName = '按真实日期检索剧场';
      expectedResult = '传入“昨天”精准匹配昨天有消息的剧场会话';
      const yest = Date.now() - 24 * 3600_000;
      const s = makeDummySession(character.id, 3, { createdAt: yest, updatedAt: yest });
      s.messages = s.messages.map((m) => ({ ...m, timestamp: yest }));
      const hits = searchTheaterSessionsList([s], character.id, '昨天玩的那个剧场');
      passed = check('date_hit', '按“昨天”命中剧场', hits.length === 1 && hits[0].matchedBy.includes('date'), `命中数=${hits.length}，方式=${hits[0]?.matchedBy.join(',') || '无'}`);
      actualResult = hits.length > 0 ? `命中《${hits[0].title}》（方式：${hits[0].matchedBy.join('、')}）` : '未命中';
      break;
    }

    case 'search_by_dialogue_keyword': {
      testName = '按历史对话原话关键词检索';
      expectedResult = '命中超过 60 条之外的早期原话“第三级石阶”';
      const s = makeDummySession(character.id, 150);
      const hits = searchTheaterSessionsList([s], character.id, '第三级石阶');
      passed = check('kw_hit', '命中早期对话原话', hits.length === 1 && hits[0].matchedBy.includes('dialogue') && hits[0].excerpt.includes('第三级石阶'), hits[0]?.excerpt.slice(0, 80) || '无');
      actualResult = hits.length > 0 ? '成功命中早期原话并附真实日期' : '未命中';
      break;
    }

    case 'per_ai_isolation': {
      testName = '不同 AI 剧场记忆严格隔离';
      expectedResult = '角色 B 搜索角色 A 的剧场标题/原话时返回 0 条';
      const sA = makeDummySession('char_a_only', 10);
      const hitsB = searchTheaterSessionsList([sA], 'char_b_other', '青铜怀表');
      const hitsA = searchTheaterSessionsList([sA], 'char_a_only', '青铜怀表');
      passed =
        check('b_empty', '角色 B 无法看到角色 A 剧场', hitsB.length === 0, `B命中=${hitsB.length}`) &&
        check('a_ok', '角色 A 正常命中自身剧场', hitsA.length === 1, `A命中=${hitsA.length}`);
      actualResult = `角色A命中=${hitsA.length}，角色B命中=${hitsB.length}`;
      break;
    }

    case 'delete_rollback_invalidation': {
      testName = '回滚后清空过期分层记忆';
      expectedResult = 'truncateAndRollbackSession 后 layeredMemory 与 memoirSummary 均被清除，防删后仍泄露';
      const s = makeDummySession(character.id, 10, {
        memoirSummary: '已过期旧总结',
        layeredMemory: {
          version: 1,
          updatedAt: Date.now(),
          messageCountAtBuild: 10,
          segments: [],
          keyEvents: ['未来被删事件'],
          foreshadowing: [],
        },
      });
      const rolled = truncateAndRollbackSession(s, 4);
      passed =
        check('cleared_mem', 'layeredMemory 已失效清除', rolled.layeredMemory === undefined, String(rolled.layeredMemory)) &&
        check('cleared_sum', 'memoirSummary 已清除', rolled.memoirSummary === undefined, String(rolled.memoirSummary)) &&
        check('msg_count', '消息保留为 4 条', rolled.messages.length === 4, `保留=${rolled.messages.length}`);
      actualResult = `消息=${rolled.messages.length}条，旧分层记忆=${rolled.layeredMemory ? '残留' : '已清除'}`;
      break;
    }

    case 'legacy_session_compat': {
      testName = '旧版缺字段存档兼容';
      expectedResult = '不含 storyTime/realityScope/allowAiMemoryAccess 的旧存档仍可正常检索且标记虚构共游';
      const legacy: any = {
        id: 'tc_legacy_1',
        characterId: character.id,
        title: '旧版雨夜书屋',
        worldBackground: '老城区书店',
        initialScene: '夜晚',
        currentTime: '深夜',
        currentLocation: '书店',
        chapter: '第一章',
        userRole: { name: '客人', identity: '读者', description: '' },
        aiRole: { name: '林', identity: '店员', description: '' },
        messages: [{ id: 'lm1', sender: 'user', text: '我买了一本旧诗集', timestamp: Date.now() }],
        tasks: [],
        inventory: [],
        intimacy: 20,
        status: 'ended',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      const hits = searchTheaterSessionsList([legacy], character.id, '旧诗集');
      passed = check('legacy_ok', '正常检索并自动标为 fictional_story', hits.length === 1 && hits[0].realityScope === 'fictional_story', `命中=${hits.length}，scope=${hits[0]?.realityScope}`);
      actualResult = hits.length > 0 ? '旧存档完全兼容并正确标注虚构范围' : '兼容性异常';
      break;
    }

    default:
      expectedResult = '已知剧场记忆场景';
      actualResult = `未知场景 ID: ${scenarioId}`;
  }

  const finishedAt = Date.now();
  const report: TestReport = {
    testId: `tc_thmem_${scenarioId}_${finishedAt}`,
    moduleId: 'theater_memory',
    scenarioId,
    testName,
    characterId: character.id,
    characterName: character.name,
    testMode: 'simulate',
    startedAt,
    finishedAt,
    durationMs: finishedAt - startedAt,
    status: passed ? 'PASS' : 'FAIL',
    steps,
    expectedResult,
    actualResult,
    apiCallCount: 0,
    tokenUsage: 0,
    affectedRecords: [],
  };
  saveTestReport(report);
  return report;
}

export function getTheaterMemorySelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  return THEATER_MEMORY_SCENARIOS.map((s) => ({
    moduleId: 'theater_memory',
    moduleTitle: '小剧场记忆与检索测试',
    taskName: s.label,
    run: () => runTheaterMemoryTestScenario(character, s.id),
  }));
}
