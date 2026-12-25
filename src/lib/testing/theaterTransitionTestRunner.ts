/**
 * theaterTransitionTestRunner.ts
 * Zero-cost simulated diagnostics for Theater co-play awareness, temporary exit vs ending,
 * unsliced full ending summary, single idempotent WeChat reply, and reality/fiction isolation.
 */

import type { AiCharacter, ChatMessage, TheaterSession } from '../../types';
import {
  buildTheaterEndingEventId,
  formatTheaterCoPlayPromptBlockFromSessions,
  searchTheaterSessionsList,
  triggerPostTheaterWeChatReply,
} from '../theater/theaterMemory';
import { permissionManager } from '../agent/PermissionManager';
import { saveTestReport } from './testReportStore';
import type { TestReport, TestStep } from './testTypes';
import type { SelfCheckTask } from './testRunner';

async function withScopedProactivePermission<T>(
  aiId: string,
  state: 'ALLOW' | 'DENY',
  fn: () => Promise<T>
): Promise<T> {
  const original = permissionManager.checkAiPermission.bind(permissionManager);
  permissionManager.checkAiPermission = (targetAiId: string, permissionId: string) => {
    if (targetAiId === aiId && permissionId === 'proactive_chat') {
      return state;
    }
    return original(targetAiId, permissionId);
  };
  try {
    return await fn();
  } finally {
    permissionManager.checkAiPermission = original;
  }
}

export const THEATER_TRANSITION_SCENARIOS = [
  { id: 'coplay_awareness_active', label: '进行中/暂停共游感知' },
  { id: 'temp_exit_no_summary_no_reply', label: '暂退不总结不发微信' },
  { id: 'ending_full_unsliced_summary', label: '完结总结不截断100字' },
  { id: 'ending_single_wechat_reply', label: '完结仅发1次真身微信' },
  { id: 'idempotent_reopen_no_duplicate', label: '重开归档不重复发消息' },
  { id: 'reality_vs_fiction_isolation', label: '虚构与现实严格隔离' },
  { id: 'allow_memory_access_false', label: '关闭记忆访问严禁检索' },
] as const;

function makeSession(characterId: string, overrides?: Partial<TheaterSession>): TheaterSession {
  const now = Date.now();
  return {
    id: `tc_trans_${characterId}_${Math.floor(Math.random() * 100000)}`,
    characterId,
    selectedAiId: characterId,
    title: '星海车站',
    worldBackground: '虚构的漂浮列车站',
    initialScene: '午夜站台',
    currentTime: '清晨六点',
    currentLocation: '观景车厢',
    chapter: '终幕',
    userRole: { id: 'ur_2', name: '乘客', avatar: '', gender: 'other', identity: '旅人', description: '', secret: '' },
    aiRole: { id: 'ar_2', name: '列车长', avatar: '', gender: 'other', identity: '守护者', description: '', secret: '' },
    messages: [
      { id: 'm1', sender: 'user', text: '我们一起看第一缕阳光吧。', timestamp: now - 60_000, storyTime: '清晨五点半', storyLocation: '站台' },
    ],
    tasks: [],
    inventory: [],
    intimacy: 80,
    status: 'playing',
    sourceType: 'theater',
    realityScope: 'fictional_story',
    sharedActivity: true,
    allowAiMemoryAccess: true,
    createdAt: now - 60_000,
    updatedAt: now,
    ...overrides,
  };
}

export async function runTheaterTransitionTestScenario(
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
    case 'coplay_awareness_active': {
      testName = '进行中/暂停共游状态微信感知';
      expectedResult = '进行中与暂停中均生成正确的虚构边界感知块，其他角色不可见';
      const active = makeSession(character.id, { status: 'playing' });
      const paused = makeSession(character.id, { status: 'paused', title: '午后花房' });
      const b1 = formatTheaterCoPlayPromptBlockFromSessions(character.id, [active]);
      const b2 = formatTheaterCoPlayPromptBlockFromSessions(character.id, [paused]);
      const bOther = formatTheaterCoPlayPromptBlockFromSessions('other_ai_999', [active]);
      passed =
        check('playing', '进行中剧场可见', b1.includes('《星海车站》') && b1.includes('正在进行中'), b1.slice(0, 60)) &&
        check('paused', '暂停中剧场可见', b2.includes('《午后花房》') && b2.includes('暂停中'), b2.slice(0, 60)) &&
        check('isolated', '其他角色不可见', bOther === '', `长度=${bOther.length}`);
      actualResult = passed ? '共游状态与边界规则准确生成且角色隔离' : '状态感知异常';
      break;
    }

    case 'temp_exit_no_summary_no_reply': {
      testName = '暂时退出（paused）不触发完结微信';
      expectedResult = 'paused 状态调用 triggerPostTheaterWeChatReply 必须跳过且不生成消息';
      const paused = makeSession(character.id, { status: 'paused' });
      let called = 0;
      const res = await triggerPostTheaterWeChatReply({
        session: paused,
        character,
        fullSummary: '测试',
        customGenerator: async () => {
          called += 1;
          return '不应触发';
        },
        customSaveMessage: async () => {
          called += 1;
        },
      });
      passed = check('skipped', '跳过发送且未调用生成/写入', !res.sent && res.skipped === true && called === 0, `reason=${res.reason}，调用=${called}`);
      actualResult = `sent=${res.sent}，reason=${res.reason}`;
      break;
    }

    case 'ending_full_unsliced_summary': {
      testName = '正式完结完整总结不截断';
      expectedResult = '超过 100 字（约 260 字）的完整总结在检索时完整保留';
      const longSummary =
        '从午夜站台初遇到穿过风暴峡谷，我们在观景车厢并肩守望了整整一夜，彼此分享了各自珍藏的旧车票与秘密约定；' +
        '途中虽然因信号中断陷入短暂迷茫，但最终在清晨六点顺利抵达终点，在第一缕阳光里定格了这段令人难忘的虚构冒险旅程。' +
        '这一段落特地超过一百字，用来确认系统不会再对小剧场回忆录执行 slice(0, 100) 截断处理！';
      const ended = makeSession(character.id, { status: 'ended', memoirSummary: longSummary, endedAt: Date.now() });
      const hits = searchTheaterSessionsList([ended], character.id, '旧车票');
      passed = check('no_trunc', '保留超过100字后的尾部文字', hits.length === 1 && hits[0].excerpt.includes('不会再对小剧场回忆录执行 slice(0, 100)'), `总结原长=${longSummary.length}`);
      actualResult = hits.length > 0 ? '完整总结无截断并可按尾部关键词检索' : '总结被截断或未命中';
      break;
    }

    case 'ending_single_wechat_reply': {
      testName = '正式完结触发 1 次恢复真身微信';
      expectedResult = '有权限时生成 1 条脱离剧本角色、带 fictional_story 标记的微信消息；无权限时严格拦截';
      const ended = makeSession(character.id, { status: 'ended', endedAt: Date.now() });
      const deniedRes = await withScopedProactivePermission(character.id, 'DENY', () =>
        triggerPostTheaterWeChatReply({
          session: ended,
          character,
          fullSummary: '我们完成了星海车站之旅。',
          customGenerator: async () => '无权限时不应触发',
          customSaveMessage: async () => {
            throw new Error('无权限时不应写入消息');
          },
        })
      );
      const saved: ChatMessage[] = [];
      let capturedPrompt = '';
      const res = await withScopedProactivePermission(character.id, 'ALLOW', () =>
        triggerPostTheaterWeChatReply({
          session: ended,
          character,
          fullSummary: '我们完成了星海车站之旅。',
          customGenerator: async (prompt) => {
            capturedPrompt = prompt;
            return '刚陪你走完星海车站那段剧情，感觉还挺意犹未尽的。';
          },
          customSaveMessage: async (msg) => {
            saved.push(msg);
          },
        })
      );
      const ok0 = check('deny_blocked', '无权限时严格拦截', !deniedRes.sent && deniedRes.reason === 'PERMISSION_DENIED', `reason=${deniedRes.reason}`);
      const ok1 = check('sent_once', '有权限时成功写入 1 条消息', res.sent && saved.length === 1, `写入=${saved.length}条`);
      const ok2 = check('revert_identity', '提示词明确要求脱离剧场角色恢复真身', capturedPrompt.includes('脱离虚构角色') && capturedPrompt.includes(character.name), '已校验提示词');
      const ok3 = check('tagged', '消息携带虚构共游标记', (saved[0] as any)?.realityScope === 'fictional_story' && (saved[0] as any)?.sourceType === 'theater', `scope=${(saved[0] as any)?.realityScope}`);
      passed = ok0 && ok1 && ok2 && ok3;
      actualResult = `拦截=${deniedRes.reason}，发送=${res.sent ? '成功' : '失败'}，写入=${saved.length}条`;
      break;
    }

    case 'idempotent_reopen_no_duplicate': {
      testName = '重开归档不重复发完结微信';
      expectedResult = '同一 endingEventId 第二次调用被幂等拦截，不会再发送第二条消息';
      const endedAt = Date.now();
      const eventId = `tc_idem_${endedAt}`;
      const ended = makeSession(character.id, { status: 'ended', endedAt, endingEventId: eventId });
      const saved: ChatMessage[] = [];
      const { first, second } = await withScopedProactivePermission(character.id, 'ALLOW', async () => {
        const r1 = await triggerPostTheaterWeChatReply({
          session: ended,
          character,
          fullSummary: '第一次完结总结',
          customGenerator: async () => '第一条回复',
          customSaveMessage: async (m) => {
            saved.push(m);
          },
        });
        const r2 = await triggerPostTheaterWeChatReply({
          session: ended,
          character,
          fullSummary: '重开归档或重复触发',
          customGenerator: async () => '不应发出的第二条回复',
          customSaveMessage: async (m) => {
            saved.push(m);
          },
        });
        return { first: r1, second: r2 };
      });
      passed =
        check('first_ok', '首次发送成功', first.sent && saved.length === 1, `first=${first.sent}`) &&
        check('second_blocked', '第二次幂等跳过', !second.sent && second.skipped === true && saved.length === 1, `reason=${second.reason}，总条数=${saved.length}`) &&
        check('det_key', 'endingEventId 保持稳定', buildTheaterEndingEventId(ended) === eventId, eventId);
      actualResult = `首次=${first.sent}，二次=${second.reason}，总写入=${saved.length}条`;
      break;
    }

    case 'reality_vs_fiction_isolation': {
      testName = '虚构剧场与现实经历严格隔离';
      expectedResult = '检索结果明确标注 fictional_story 与「虚构共游·非现实经历」';
      const ended = makeSession(character.id, { status: 'ended', memoirSummary: '虚构的车站重逢' });
      const hits = searchTheaterSessionsList([ended], character.id, '车站重逢');
      passed = check(
        'fiction_tag',
        '标注 fictional_story 及非现实说明',
        hits.length === 1 &&
          hits[0].sourceType === 'theater' &&
          hits[0].realityScope === 'fictional_story' &&
          hits[0].sharedActivity === true &&
          hits[0].excerpt.includes('虚构共游·非现实经历'),
        hits[0]?.excerpt.slice(0, 90) || '无'
      );
      actualResult = passed ? '虚构标签与边界提示均完备' : '隔离标注缺失';
      break;
    }

    case 'allow_memory_access_false': {
      testName = '关闭记忆访问的剧场禁止检索与感知';
      expectedResult = 'allowAiMemoryAccess=false 时，检索与微信状态感知均返回空';
      const hidden = makeSession(character.id, { status: 'playing', allowAiMemoryAccess: false });
      const hits = searchTheaterSessionsList([hidden], character.id, '星海车站');
      const block = formatTheaterCoPlayPromptBlockFromSessions(character.id, [hidden]);
      passed = check('blocked', '检索=0 且感知块为空', hits.length === 0 && block === '', `hits=${hits.length}，blockLen=${block.length}`);
      actualResult = `hits=${hits.length}，感知块长度=${block.length}`;
      break;
    }

    default:
      expectedResult = '已知衔接测试场景';
      actualResult = `未知场景 ID: ${scenarioId}`;
  }

  const finishedAt = Date.now();
  const report: TestReport = {
    testId: `tc_thtrans_${scenarioId}_${finishedAt}`,
    moduleId: 'theater_transition',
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

export function getTheaterTransitionSelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  return THEATER_TRANSITION_SCENARIOS.map((s) => ({
    moduleId: 'theater_transition',
    moduleTitle: '剧场与微信衔接测试',
    taskName: s.label,
    run: () => runTheaterTransitionTestScenario(character, s.id),
  }));
}
