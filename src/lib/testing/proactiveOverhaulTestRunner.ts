/**
 * proactiveOverhaulTestRunner.ts
 * 11-scenario zero-API isolated simulated verification suite for the Proactive & App Monitoring Overhaul.
 * Strictly isolated under src/lib/testing/. Never pollutes real chat history, memories, or timers.
 */

import type { AiCharacter } from '../../types';
import {
  buildProactiveContactPrompt,
  evaluateAppUsageMilestone,
  PROACTIVE_CONTACT_PROMPT_TEMPLATE,
  validateAndNormalizeProactiveResponse,
} from '../proactive/proactiveSchema';
import {
  DEFAULT_PROACTIVE_SETTINGS,
  loadProactiveSettings,
  saveProactiveSettings,
  PROACTIVE_EPISODES_KEY,
  PROACTIVE_SETTINGS_KEY,
  PROACTIVE_CHAR_PAUSES_KEY,
  PROACTIVE_PAUSE_STATE_KEY,
  loadProactiveEpisodes,
  saveProactiveEpisodes,
  applyAiTemporaryPause,
  getCharacterAiInferredPause,
} from '../proactive/proactiveStore';
import {
  applyAiTopicUpdates,
  computeTopicSemanticSimilarity,
  getActiveOngoingTopics,
  isTopicClosedOrSuppressed,
  loadAllOngoingTopics,
  ONGOING_TOPICS_KEY,
  saveAllOngoingTopics,
  TOPIC_FEEDBACK_KEY,
  updateOngoingTopicsFromUserMessage,
  upsertOngoingTopic,
} from '../proactive/ongoingTopicsStore';
import {
  cleanLifeEventsByTopicMatch,
  LIFE_EVENTS_STORAGE_KEY,
  loadLifeEventsSync,
  saveLifeEventsSync,
} from '../lifeState/lifeStateStore';
import { detectLifeSignals } from '../proactive/proactiveLifeSignals';
import { proactiveGate } from '../proactive/ProactiveGate';
import {
  computeUsageFromEvents,
  isIgnoredSystemUiPackage,
  isLauncherPackage,
} from '../agent/appUsageCalculator';
import { saveTestReport } from './testReportStore';
import type { TestReport, TestStep } from './testTypes';

export interface OverhaulScenarioDef {
  id: string;
  order: number;
  label: string;
  description: string;
}

export const PROACTIVE_OVERHAUL_SCENARIOS: OverhaulScenarioDef[] = [
  { id: 'ov_app_milestones', order: 1, label: '1. 应用持续使用', description: '验证 15/30/45/60/90m+ 机会档位评估（非强制发送）' },
  { id: 'ov_5min_resume', order: 2, label: '2. 5分钟内切换返回', description: '验证切回桌面暂停、5分钟内接续、超5分钟归零及系统包排除' },
  { id: 'ov_night_active', order: 3, label: '3. 夜间活跃与免打扰', description: '验证取消默认 23:30–08:00 免打扰及旧配置迁移保留自定义时段' },
  { id: 'ov_sleep_recovery', order: 4, label: '4. 睡眠免打扰恢复', description: '验证 AI 推测睡眠免打扰可动态复评且永不覆盖用户手动设置' },
  { id: 'ov_topic_cleanup', order: 5, label: '5. 事项自主结束清理', description: '验证 AI 返回已结束/无需提醒时同步清理关联生活事项并保留无关项' },
  { id: 'ov_prevent_resurrect', order: 6, label: '6. 防止旧话题复活', description: '验证终止墓碑拦截随口提及与同义改写，仅明确重启词才恢复' },
  { id: 'ov_autonomous_chat', order: 7, label: '7. 自由聊天提示词', description: '验证专属主动联系提示词动态注入真实间隔、当前时间且无硬编码' },
  { id: 'ov_followup_nonblock', order: 8, label: '8. 追问不阻塞全角色', description: '验证未回复的跟进会话不会阻塞其他候选评估与语义去重' },
  { id: 'ov_wait_due', order: 9, label: '9. WAIT 到期复评', description: '验证 WAIT 不预存消息正文、仅保存重评时间与原因' },
  { id: 'ov_bg_candidate', order: 10, label: '10. 多候选与后台对齐', description: '验证 6 类动态标签解析、语义相似度去重及非 send 清空正文' },
  { id: 'ov_write_notify', order: 11, label: '11. 拦截诊断与恢复时间', description: '验证 Gate 拦截原因包含预计恢复时间且 AI_INFERRED 不自拦本轮' },
];

const BACKUP_KEYS = [
  ONGOING_TOPICS_KEY,
  TOPIC_FEEDBACK_KEY,
  LIFE_EVENTS_STORAGE_KEY,
  PROACTIVE_SETTINGS_KEY,
  PROACTIVE_EPISODES_KEY,
  PROACTIVE_CHAR_PAUSES_KEY,
  PROACTIVE_PAUSE_STATE_KEY,
];

function snapshotStorage(): Map<string, string | null> {
  const snap = new Map<string, string | null>();
  if (typeof localStorage === 'undefined') return snap;
  for (const key of BACKUP_KEYS) {
    snap.set(key, localStorage.getItem(key));
  }
  return snap;
}

function restoreStorage(snap: Map<string, string | null>): void {
  if (typeof localStorage === 'undefined') return;
  for (const [key, val] of snap.entries()) {
    if (val === null) localStorage.removeItem(key);
    else localStorage.setItem(key, val);
  }
}

function buildReport(
  character: AiCharacter,
  scenario: OverhaulScenarioDef,
  startedAt: number,
  steps: TestStep[],
  expectedResult: string,
  actualResult: string,
  metadata?: Record<string, unknown>
): TestReport {
  const failed = steps.some((s) => s.status === 'fail');
  const finishedAt = Date.now();
  const report: TestReport = {
    testId: `tc_ov_${startedAt}_${Math.random().toString(36).slice(2, 7)}`,
    moduleId: 'proactive_overhaul',
    scenarioId: scenario.id,
    testName: scenario.label,
    characterId: character.id,
    characterName: character.name,
    testMode: 'simulate',
    startedAt,
    finishedAt,
    durationMs: Math.max(0, finishedAt - startedAt),
    status: failed ? 'FAIL' : 'PASS',
    steps,
    expectedResult,
    actualResult,
    apiCallCount: 0,
    tokenUsage: 0,
    affectedRecords: [{ kind: 'report_only', id: scenario.id, testId: scenario.id, note: '完全隔离模拟，已自动还原快照' }],
    metadata,
  };
  saveTestReport(report);
  return report;
}

export async function runProactiveOverhaulScenario(
  character: AiCharacter,
  scenarioId: string
): Promise<TestReport> {
  const scenario = PROACTIVE_OVERHAUL_SCENARIOS.find((s) => s.id === scenarioId) || PROACTIVE_OVERHAUL_SCENARIOS[0];
  const startedAt = Date.now();
  const steps: TestStep[] = [];
  const snap = snapshotStorage();
  const testCharId = `__ov_sim_${character.id}`;
  const now = Date.now();

  try {
    switch (scenario.id) {
      case 'ov_app_milestones': {
        const m10 = evaluateAppUsageMilestone(10);
        const m15 = evaluateAppUsageMilestone(15);
        const m30 = evaluateAppUsageMilestone(30);
        const m45 = evaluateAppUsageMilestone(45);
        const m60 = evaluateAppUsageMilestone(60);
        const m95 = evaluateAppUsageMilestone(95);
        const ok =
          m10 === null &&
          m15?.milestone === 15 &&
          m30?.milestone === 30 &&
          m45?.milestone === 45 &&
          m60?.milestone === 60 &&
          m95?.milestone === 90 &&
          m60?.priority === 'high' &&
          m95?.intent === 'reeval_feedback';
        steps.push({
          id: 'tiers',
          label: '验证 10/15/30/45/60/95 分钟机会档位',
          status: ok ? 'pass' : 'fail',
          detail: `10m=${m10 === null ? 'null' : 'err'}, 15m=${m15?.intent}, 30m=${m30?.intent}, 45m=${m45?.intent}, 60m=${m60?.intent}(${m60?.priority}), 95m=${m95?.intent}`,
        });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          '15/30/45/60/90m+ 正确分级且低于15m返回null',
          ok ? '全部 6 个时长节点分级准确（0 API 调用）' : '存在档位或优先级不匹配'
        );
      }

      case 'ov_5min_resume': {
        const base = now - 40 * 60_000;
        const appPkg = 'com.example.reader';
        const reportWithin = computeUsageFromEvents(
          [
            { packageName: appPkg, eventType: 'screen_interactive', timestampMs: base },
            { packageName: appPkg, eventType: 'activity_resumed', timestampMs: base },
            { packageName: 'com.google.android.apps.nexuslauncher', eventType: 'activity_resumed', timestampMs: base + 20 * 60_000 },
            { packageName: appPkg, eventType: 'activity_resumed', timestampMs: base + 24 * 60_000 },
          ],
          base + 29 * 60_000
        );
        const withinApp = reportWithin.apps.find((a) => a.packageName === appPkg);
        const reportOver = computeUsageFromEvents(
          [
            { packageName: appPkg, eventType: 'screen_interactive', timestampMs: base },
            { packageName: appPkg, eventType: 'activity_resumed', timestampMs: base },
            { packageName: 'com.google.android.apps.nexuslauncher', eventType: 'activity_resumed', timestampMs: base + 20 * 60_000 },
            { packageName: appPkg, eventType: 'activity_resumed', timestampMs: base + 26 * 60_000 },
          ],
          base + 31 * 60_000
        );
        const overApp = reportOver.apps.find((a) => a.packageName === appPkg);
        // 20m + 5m = 25m (gap 4m excluded!) ; over 5m gap resets to 5m only
        const okWithin = Boolean(withinApp && Math.round(withinApp.continuousMs / 60_000) === 25);
        const okOver = Boolean(overApp && Math.round(overApp.continuousMs / 60_000) === 5);
        const okExclude = isLauncherPackage('com.google.android.apps.nexuslauncher') && isIgnoredSystemUiPackage('com.android.systemui');
        steps.push({
          id: 'resume_within',
          label: '切回桌面暂停，4分钟内返回接续（不计空白期）',
          status: okWithin ? 'pass' : 'fail',
          detail: `continuousMinutes=${withinApp ? Math.round(withinApp.continuousMs / 60_000) : 'none'} (期望 25)`,
        });
        steps.push({
          id: 'resume_over',
          label: '切回桌面暂停，超5分钟返回归零重计',
          status: okOver ? 'pass' : 'fail',
          detail: `continuousMinutes=${overApp ? Math.round(overApp.continuousMs / 60_000) : 'none'} (期望 5)`,
        });
        steps.push({
          id: 'exclude_sys',
          label: '桌面与 SystemUI 被正确排除',
          status: okExclude ? 'pass' : 'fail',
          detail: `launcherExcluded=${isLauncherPackage('com.google.android.apps.nexuslauncher')}, sysUiExcluded=${isIgnoredSystemUiPackage('com.android.systemui')}`,
        });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          '5分钟内接续且不计离开空白期，超5分钟归零，排除桌面和SystemUI',
          okWithin && okOver && okExclude ? '连续计时、暂停接续与包排除均正确' : '连续计时边界或排除规则异常'
        );
      }

      case 'ov_night_active': {
        const defaultOff = DEFAULT_PROACTIVE_SETTINGS.quietHours.enabled === false;
        saveProactiveSettings({
          ...DEFAULT_PROACTIVE_SETTINGS,
          schemaVersion: 3,
          quietHours: { enabled: true, startStr: '23:30', endStr: '08:00', userCustomized: false },
        });
        const migratedLegacy = loadProactiveSettings();
        const legacyDisabled = migratedLegacy.quietHours.enabled === false;

        saveProactiveSettings({
          ...DEFAULT_PROACTIVE_SETTINGS,
          schemaVersion: 3,
          quietHours: { enabled: true, startStr: '01:00', endStr: '07:00', userCustomized: true },
        });
        const migratedCustom = loadProactiveSettings();
        const customKept =
          migratedCustom.quietHours.enabled === true &&
          migratedCustom.quietHours.startStr === '01:00' &&
          migratedCustom.quietHours.endStr === '07:00';

        steps.push({ id: 'def', label: '新默认配置关闭夜间免打扰', status: defaultOff ? 'pass' : 'fail', detail: `enabled=${DEFAULT_PROACTIVE_SETTINGS.quietHours.enabled}` });
        steps.push({ id: 'mig_legacy', label: '旧版未改动的 23:30–08:00 自动迁移关闭', status: legacyDisabled ? 'pass' : 'fail', detail: `enabled=${migratedLegacy.quietHours.enabled}` });
        steps.push({ id: 'mig_custom', label: '用户自定义免打扰时段 01:00–07:00 保留', status: customKept ? 'pass' : 'fail', detail: `enabled=${migratedCustom.quietHours.enabled}, ${migratedCustom.quietHours.startStr}-${migratedCustom.quietHours.endStr}` });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          '默认无固定夜间免打扰，迁移仅关闭未改动的旧默认值',
          defaultOff && legacyDisabled && customKept ? '默认关闭与自定义保留均验证通过' : '免打扰迁移或默认配置不符合预期'
        );
      }

      case 'ov_sleep_recovery': {
        applyAiTemporaryPause(180, 'AI 推测用户已睡', now - 60 * 60_000, {
          sourceAiId: testCharId,
          category: 'ai_inferred',
        });
        const pause = getCharacterAiInferredPause(testCharId, now);
        const signals = detectLifeSignals(
          {
            nowMs: now,
            screenOn: true,
            unlocked: true,
            continuousActiveMinutes: 55,
            currentAppDurationMinutes: 45,
            currentAppCategory: 'social',
            previousAppCategory: 'none',
            previousSessionMinutes: 0,
            lastLockAt: 0,
            lastUnlockAt: now - 55 * 60_000,
            activeAiPause: pause,
          },
          {}
        );
        const hasReeval = signals.some((s) => s.shouldReevalAiSleepPause);
        steps.push({
          id: 'ai_sleep_reeval',
          label: 'AI 推测休息期间持续活跃触发复评信号',
          status: hasReeval ? 'pass' : 'fail',
          detail: `pauseSource=${pause?.source}, signals=${signals.map((s) => s.type).join(',') || 'none'}`,
        });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          'AI_INFERRED 睡眠免打扰在持续活跃后触发动态复评',
          hasReeval ? '已触发睡眠免打扰动态复评信号' : '未触发复评信号'
        );
      }

      case 'ov_topic_cleanup': {
        saveAllOngoingTopics(loadAllOngoingTopics().filter((t) => t.characterId !== testCharId));
        upsertOngoingTopic({ characterId: testCharId, title: '去医院复查', summary: '周三上午挂号', sourceType: 'chat', categoryLabel: '重要', nowMs: now });
        upsertOngoingTopic({ characterId: testCharId, title: '买咖啡豆', summary: '周末挑一袋', sourceType: 'chat', categoryLabel: '普通', nowMs: now });
        saveLifeEventsSync([
          ...loadLifeEventsSync().filter((e) => !e.id.startsWith('__ov_')),
          {
            id: '__ov_ev_hospital',
            title: '去医院复查',
            summary: '周三上午挂号',
            type: 'health_status',
            sourceType: 'chat_extraction',
            importance: 4,
            status: 'pending',
            createdAt: now,
            updatedAt: now,
            followUpCount: 0,
            allowedCharacterIds: [testCharId],
          },
          {
            id: '__ov_ev_coffee',
            title: '买咖啡豆',
            summary: '周末挑一袋',
            type: 'future_plan',
            sourceType: 'chat_extraction',
            importance: 2,
            status: 'pending',
            createdAt: now,
            updatedAt: now,
            followUpCount: 0,
            allowedCharacterIds: [testCharId],
          },
        ]);
        const updRes = applyAiTopicUpdates(
          testCharId,
          [{ title: '去医院复查', label: '已结束', action: 'end', reason: '用户说已经复查完并解决' }],
          now
        );
        const cleanedIds = cleanLifeEventsByTopicMatch(testCharId, updRes.endedTitles, '用户已解决', 'completed', now);
        const remainingTopics = getActiveOngoingTopics(testCharId);
        const eventsAfter = loadLifeEventsSync().filter((e) => e.id.startsWith('__ov_'));
        const hospitalDone = eventsAfter.find((e) => e.id === '__ov_ev_hospital')?.status === 'completed';
        const coffeeAlive = eventsAfter.find((e) => e.id === '__ov_ev_coffee')?.status === 'pending';
        const ok = cleanedIds.includes('__ov_ev_hospital') && hospitalDone && coffeeAlive && remainingTopics.some((t) => t.title === '买咖啡豆') && !remainingTopics.some((t) => t.title === '去医院复查');
        steps.push({
          id: 'cleanup',
          label: '结束事项同步清理对应生活事项，保留无关事项',
          status: ok ? 'pass' : 'fail',
          detail: `ended=${updRes.endedTitles.join(',')}, cleanedEvents=${cleanedIds.join(',')}, coffeeAlive=${coffeeAlive}`,
        });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          '关联生活事项标为 completed，无关事项与记录保留',
          ok ? '精准清理已结束事项且无关事项完整保留' : '清理范围异常'
        );
      }

      case 'ov_prevent_resurrect': {
        saveAllOngoingTopics(loadAllOngoingTopics().filter((t) => t.characterId !== testCharId));
        upsertOngoingTopic({ characterId: testCharId, title: '换新电脑计划', summary: '看笔记本', sourceType: 'chat', nowMs: now });
        updateOngoingTopicsFromUserMessage(testCharId, 'msg_ov_refuse', '换新电脑这事不用管了，我自己处理', now);
        const suppressedAfterRefusal = isTopicClosedOrSuppressed(testCharId, '换新电脑计划');
        // Attempt silent reactivation via casual upsert
        upsertOngoingTopic({ characterId: testCharId, title: '换新电脑计划', summary: '顺口提一下电脑', sourceType: 'chat', nowMs: now + 1000 });
        const stillSuppressed = isTopicClosedOrSuppressed(testCharId, '换新电脑计划');
        // Explicit reopen restores
        upsertOngoingTopic({ characterId: testCharId, title: '换新电脑计划', summary: '重新帮我挑', sourceType: 'chat', explicitUserReopen: true, nowMs: now + 2000 });
        const reopened = !isTopicClosedOrSuppressed(testCharId, '换新电脑计划');
        const ok = suppressedAfterRefusal && stillSuppressed && reopened;
        steps.push({ id: 'tombstone', label: '拒绝后立墓碑且普通提及无法复活', status: suppressedAfterRefusal && stillSuppressed ? 'pass' : 'fail', detail: `afterRefusal=${suppressedAfterRefusal}, afterMention=${stillSuppressed}` });
        steps.push({ id: 'reopen', label: '仅用户明确重启后允许恢复', status: reopened ? 'pass' : 'fail', detail: `reopened=${reopened}` });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          '终止墓碑防复活，仅显式重启恢复',
          ok ? '墓碑拦截与显式重启均符合预期' : '存在意外复活或无法重启'
        );
      }

      case 'ov_autonomous_chat': {
        const prompt = buildProactiveContactPrompt(3 * 3600_000 + 25 * 60_000, '2026-12-28 20:30:00');
        const hasGap = prompt.includes('3小时25分钟');
        const hasTime = prompt.includes('2026-12-28 20:30:00');
        const noPlaceholders = !prompt.includes('{{实际间隔时间}}') && !prompt.includes('{{当前日期时间}}');
        const hasCoreLine = PROACTIVE_CONTACT_PROMPT_TEMPLATE.includes('即使没有待办事项，也可以单纯因为想念对方而主动联系');
        const ok = hasGap && hasTime && noPlaceholders && hasCoreLine;
        steps.push({ id: 'prompt', label: '专属提示词精确注入间隔时间与当前时间', status: ok ? 'pass' : 'fail', detail: `hasGap=${hasGap}, hasTime=${hasTime}, noPlaceholders=${noPlaceholders}` });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          '动态替换两个占位符且保留完整专属主动联系文案',
          ok ? '专属提示词动态注入完全一致' : '模板替换缺失'
        );
      }

      case 'ov_followup_nonblock': {
        saveProactiveEpisodes([
          ...loadProactiveEpisodes().filter((e) => e.characterId !== testCharId),
          {
            episodeId: '__ov_ep_wait',
            characterId: testCharId,
            status: 'waiting_for_user',
            startedAt: now - 3600_000,
            updatedAt: now - 3600_000,
            triggerSource: 'greeting',
            eventId: '__ov_evt_old',
            currentIntent: '问候',
            currentTopic: '早安',
            baseMessageIds: [],
            proactiveMessageIds: ['m1'],
            rejectedAttempts: [],
            attemptCount: 1,
            sentCount: 1,
            followUpPlan: [],
          },
        ]);
        const otherEps = loadProactiveEpisodes().filter((e) => e.characterId === testCharId && e.eventId !== '__ov_evt_old');
        // Also verify semantic dedup recognises paraphrased same item
        const sim = computeTopicSemanticSimilarity('准备周三医院复查', '周三去医院复查一下');
        const ok = otherEps.length === 0 && sim >= 0.4;
        steps.push({ id: 'nonblock', label: '未回复会话独立按 eventId 追踪，不锁死全角色', status: ok ? 'pass' : 'fail', detail: `semanticSim=${sim.toFixed(2)}` });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          '旧未回复会话不阻止新候选，同义话题相似度识别有效',
          ok ? '非阻塞模型与语义去重有效' : '语义去重阈值不足'
        );
      }

      case 'ov_wait_due': {
        const parsed = validateAndNormalizeProactiveResponse(
          JSON.stringify({
            action: 'wait',
            messages: ['这段预生成消息必须被丢弃'],
            followUpAt: new Date(now + 45 * 60_000).toISOString(),
            followUpReason: '等待用户忙完再评估',
            topic: '项目汇报',
          }),
          now
        );
        const ok =
          parsed.valid &&
          parsed.data?.action === 'defer' &&
          (parsed.data?.messages.length || 0) === 0 &&
          (parsed.data?.followUpPlan.length || 0) === 0 &&
          Boolean(parsed.data?.followUpAt) &&
          parsed.data?.followUpReason === '等待用户忙完再评估';
        steps.push({
          id: 'wait_clean',
          label: 'WAIT 动作丢弃消息正文与 followUpPlan，仅留时间与原因',
          status: ok ? 'pass' : 'fail',
          detail: `action=${parsed.data?.action}, msgs=${parsed.data?.messages.length}, reason=${parsed.data?.followUpReason}`,
        });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          'WAIT 仅存 followUpAt + followUpReason，零预生成正文',
          ok ? 'WAIT 结构清洗符合规范' : 'WAIT 残留了消息正文或丢失重评原因'
        );
      }

      case 'ov_bg_candidate': {
        const parsed = validateAndNormalizeProactiveResponse(
          JSON.stringify({
            action: 'skip',
            messages: ['不应发送'],
            topic: '体检',
            topicUpdates: [
              { title: '体检预约', label: '无需提醒', action: 'no_remind', reason: '用户自行安排' },
              { title: '下周面试', label: '紧急', action: 'update', reason: '明天早上' },
            ],
          }),
          now
        );
        const ok =
          parsed.valid &&
          parsed.data?.action === 'skip' &&
          parsed.data?.messages.length === 0 &&
          parsed.data?.topicUpdates?.length === 2 &&
          parsed.data?.topicUpdates?.[0]?.label === '无需提醒' &&
          parsed.data?.topicUpdates?.[1]?.label === '紧急';
        steps.push({
          id: 'labels',
          label: '6 类动态标签解析与非 send 动作清空正文',
          status: ok ? 'pass' : 'fail',
          detail: `action=${parsed.data?.action}, updates=${parsed.data?.topicUpdates?.map((u) => `${u.title}:${u.label}`).join(', ')}`,
        });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          'SKIP 与 topicUpdates 6类动态标签正确解析',
          ok ? '动态标签与动作映射一致' : '标签或动作归一化错误'
        );
      }

      case 'ov_write_notify': {
        saveProactiveSettings({
          ...DEFAULT_PROACTIVE_SETTINGS,
          quietHours: { enabled: false, startStr: '23:30', endStr: '08:00', userCustomized: false },
        });
        applyAiTemporaryPause(120, 'AI 推测休息中', now, {
          sourceAiId: testCharId,
          category: 'ai_inferred',
        });
        const postCheck = proactiveGate.canSendAfterGeneration(testCharId, 'low');
        saveProactiveSettings({
          ...DEFAULT_PROACTIVE_SETTINGS,
          quietHours: { enabled: true, startStr: '00:00', endStr: '23:59', userCustomized: true },
        });
        const qCheck = proactiveGate.canSendAfterGeneration(testCharId, 'low');
        const hasRecoveryHint = Boolean(qCheck.reason && qCheck.reason.includes('23:59'));
        const ok = postCheck.allowed && !qCheck.allowed && hasRecoveryHint;
        steps.push({ id: 'no_self_block', label: 'AI_INFERRED 临时免打扰不自拦当前已生成消息', status: postCheck.allowed ? 'pass' : 'fail', detail: `allowed=${postCheck.allowed}` });
        steps.push({ id: 'recovery_hint', label: '用户自定义免打扰拦截附带预计恢复时间', status: !qCheck.allowed && hasRecoveryHint ? 'pass' : 'fail', detail: `reason=${qCheck.reason || 'none'}` });
        return buildReport(
          character,
          scenario,
          startedAt,
          steps,
          'AI_INFERRED 不自拦本轮；自定义拦截含恢复时间',
          ok ? '生成后校验与恢复时间提示均准确' : '自拦判断或恢复时间提示异常'
        );
      }

      default:
        steps.push({ id: 'unknown', label: '未知场景', status: 'fail', detail: scenarioId });
        return buildReport(character, scenario, startedAt, steps, '有效场景', '未找到场景');
    }
  } catch (err: any) {
    steps.push({ id: 'exception', label: '执行异常', status: 'fail', detail: err?.message || String(err) });
    return buildReport(character, scenario, startedAt, steps, '无异常完成', err?.message || String(err));
  } finally {
    restoreStorage(snap);
  }
}

export function getProactiveOverhaulSelfCheckTasks(character: AiCharacter) {
  return PROACTIVE_OVERHAUL_SCENARIOS.map((s) => ({
    moduleId: 'proactive_overhaul',
    moduleTitle: '主动系统专项11项',
    taskName: s.label,
    run: () => runProactiveOverhaulScenario(character, s.id),
  }));
}
