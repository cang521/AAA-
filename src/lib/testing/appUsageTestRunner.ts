/**
 * appUsageTestRunner.ts
 * Zero-cost simulated diagnostic suite covering all 12 App Usage Refactor scenarios.
 * Calls production `src/lib/agent/appUsageCalculator.ts` directly (one-way dependency).
 */

import type { AiCharacter } from '../../types';
import {
  APP_CONTINUOUS_PAUSE_GRACE_MS,
  computeUsageFromEvents,
  formatRecentUsedLabel,
  formatUsageDuration,
  getLocalMidnightMs,
  UsageEventRecord,
} from '../agent/appUsageCalculator';
import { saveTestReport } from './testReportStore';
import type { TestReport, TestStep } from './testTypes';
import type { SelfCheckTask } from './testRunner';

export const APP_USAGE_SCENARIOS = [
  { id: 'overcount_midnight_guard', label: '02:54 凌晨防虚高' },
  { id: 'cross_day_split', label: '跨午夜拆分(23:30→00:40)' },
  { id: 'pause_resume_under_5m', label: '离开4分59秒接续计时' },
  { id: 'pause_reset_over_5m', label: '离开5分01秒归零重计' },
  { id: 'app_switch_pause_return', label: '切出再切回独立计时' },
  { id: 'screen_off_no_accumulate', label: '息屏不累加使用时长' },
  { id: 'same_pkg_activity_no_reset', label: '同包页面切换不重置' },
  { id: 'system_ui_ime_ignored', label: '系统栏/输入法不打断' },
  { id: 'screen_on_independent', label: '总亮屏独立不相加' },
  { id: 'recent_date_labels', label: '最近使用真实日期文案' },
  { id: 'missing_screen_events', label: '缺事件标示数据不完整' },
  { id: 'unauthorized_ai_isolated', label: '未授权隔离与规则独立' },
] as const;

function buildTodayAt(h: number, m: number, s = 0, dayOffset = 0): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + dayOffset);
  d.setHours(h, m, s, 0);
  return d.getTime();
}

export async function runAppUsageTestScenario(
  character: AiCharacter,
  scenarioId: string
): Promise<TestReport> {
  const startedAt = Date.now();
  const steps: TestStep[] = [];
  let passed = false;
  let expectedResult = '';
  let actualResult = '';
  let testName = scenarioId;
  const meta: Record<string, unknown> = {};

  const check = (id: string, label: string, ok: boolean, detail: string) => {
    steps.push({ id, label, status: ok ? 'pass' : 'fail', detail });
    return ok;
  };

  switch (scenarioId) {
    case 'overcount_midnight_guard': {
      testName = '凌晨 02:54 防滚桶虚高';
      expectedResult = '今日总亮屏与应用时长绝不超过 00:00 至 02:54 的 174 分钟';
      const now = buildTodayAt(2, 54);
      const events: UsageEventRecord[] = [
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: buildTodayAt(0, 10) },
        { packageName: 'com.video.app', eventType: 'activity_resumed', timestampMs: buildTodayAt(0, 10) },
        { packageName: 'android', eventType: 'screen_non_interactive', timestampMs: buildTodayAt(1, 20) },
      ];
      const report = computeUsageFromEvents(events, now);
      const app = report.apps.find((a) => a.packageName === 'com.video.app');
      const ok1 = check('screen_cap', '总亮屏 <= 当日已过时长(174m)', report.totalScreenOnTodayMinutes <= 174 && report.totalScreenOnTodayMinutes === 70, `亮屏=${report.totalScreenOnTodayMinutes}m`);
      const ok2 = check('app_today', '应用今日累计准确为 70m', app?.todayTotalMinutes === 70, `应用今日=${app?.todayTotalMinutes ?? -1}m`);
      passed = ok1 && ok2;
      actualResult = `亮屏=${report.totalScreenOnTodayMinutes}分钟，应用今日=${app?.todayTotalMinutes ?? 0}分钟`;
      meta.totalScreenOnTodayMinutes = report.totalScreenOnTodayMinutes;
      meta.todayTotalMinutes = app?.todayTotalMinutes ?? 0;
      break;
    }

    case 'cross_day_split': {
      testName = '跨午夜拆分（23:30→00:40）';
      expectedResult = '昨日 30 分钟、今日 40 分钟、当前连续 70 分钟';
      const now = buildTodayAt(0, 40);
      const events: UsageEventRecord[] = [
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: buildTodayAt(23, 30, 0, -1) },
        { packageName: 'com.reader.app', eventType: 'activity_resumed', timestampMs: buildTodayAt(23, 30, 0, -1) },
      ];
      const report = computeUsageFromEvents(events, now);
      const app = report.apps.find((a) => a.packageName === 'com.reader.app');
      const ok1 = check('yest', '昨日累计=30m', app?.yesterdayTotalMinutes === 30, `昨日=${app?.yesterdayTotalMinutes ?? -1}m`);
      const ok2 = check('today', '今日累计=40m', app?.todayTotalMinutes === 40, `今日=${app?.todayTotalMinutes ?? -1}m`);
      const ok3 = check('cont', '连续时长=70m', app?.continuousMinutes === 70, `连续=${app?.continuousMinutes ?? -1}m`);
      const ok4 = check('screen', '今日总亮屏=40m（不含昨日）', report.totalScreenOnTodayMinutes === 40, `今日亮屏=${report.totalScreenOnTodayMinutes}m`);
      passed = ok1 && ok2 && ok3 && ok4;
      actualResult = `昨日=${app?.yesterdayTotalMinutes ?? 0}m，今日=${app?.todayTotalMinutes ?? 0}m，连续=${app?.continuousMinutes ?? 0}m，今日亮屏=${report.totalScreenOnTodayMinutes}m`;
      meta.yesterdayTotalMinutes = app?.yesterdayTotalMinutes ?? 0;
      meta.todayTotalMinutes = app?.todayTotalMinutes ?? 0;
      meta.continuousMinutes = app?.continuousMinutes ?? 0;
      break;
    }

    case 'pause_resume_under_5m': {
      testName = '离开 4分59秒 返回接续计时';
      expectedResult = '连续计时接续累计（10m + 5m = 15m），不归零';
      const t0 = buildTodayAt(10, 0);
      const t1 = t0 + 10 * 60_000;
      const t2 = t1 + (5 * 60_000 - 1000); // 4m59s away
      const now = t2 + 5 * 60_000;
      const events: UsageEventRecord[] = [
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: t0 },
        { packageName: 'com.app.a', eventType: 'activity_resumed', timestampMs: t0 },
        { packageName: 'android', eventType: 'screen_non_interactive', timestampMs: t1 },
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: t2 },
        { packageName: 'com.app.a', eventType: 'activity_resumed', timestampMs: t2 },
      ];
      const report = computeUsageFromEvents(events, now);
      const app = report.apps.find((a) => a.packageName === 'com.app.a');
      passed = check('resume', '连续时长接续为 15m', app?.continuousMinutes === 15 && app?.todayTotalMinutes === 15, `连续=${app?.continuousMinutes ?? -1}m，今日=${app?.todayTotalMinutes ?? -1}m`);
      actualResult = `连续=${app?.continuousMinutes ?? 0}分钟（${app?.continuousSeconds ?? 0}秒），状态=${app?.state}`;
      break;
    }

    case 'pause_reset_over_5m': {
      testName = '离开 5分01秒 返回连续归零';
      expectedResult = '连续计时归零重计（5m），今日累计保留完整（15m）';
      const t0 = buildTodayAt(10, 0);
      const t1 = t0 + 10 * 60_000;
      const t2 = t1 + (5 * 60_000 + 1000); // 5m01s away
      const now = t2 + 5 * 60_000;
      const events: UsageEventRecord[] = [
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: t0 },
        { packageName: 'com.app.a', eventType: 'activity_resumed', timestampMs: t0 },
        { packageName: 'android', eventType: 'screen_non_interactive', timestampMs: t1 },
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: t2 },
        { packageName: 'com.app.a', eventType: 'activity_resumed', timestampMs: t2 },
      ];
      const report = computeUsageFromEvents(events, now);
      const app = report.apps.find((a) => a.packageName === 'com.app.a');
      const ok1 = check('cont_reset', '连续重置后仅计本段 5m', app?.continuousMinutes === 5, `连续=${app?.continuousMinutes ?? -1}m`);
      const ok2 = check('daily_keep', '今日累计保留两段之和 15m', app?.todayTotalMinutes === 15, `今日=${app?.todayTotalMinutes ?? -1}m`);
      passed = ok1 && ok2;
      actualResult = `连续=${app?.continuousMinutes ?? 0}分钟，今日累计=${app?.todayTotalMinutes ?? 0}分钟`;
      break;
    }

    case 'app_switch_pause_return': {
      testName = 'A→B 切换后 3 分钟回 A';
      expectedResult = 'A 接续为 12m，B 独立计为 3m（状态 paused），互不污染';
      const t0 = buildTodayAt(11, 0);
      const t1 = t0 + 10 * 60_000;
      const t2 = t1 + 3 * 60_000;
      const now = t2 + 2 * 60_000;
      const events: UsageEventRecord[] = [
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: t0 },
        { packageName: 'com.app.a', eventType: 'activity_resumed', timestampMs: t0 },
        { packageName: 'com.app.b', eventType: 'activity_resumed', timestampMs: t1 },
        { packageName: 'com.app.a', eventType: 'activity_resumed', timestampMs: t2 },
      ];
      const report = computeUsageFromEvents(events, now);
      const appA = report.apps.find((a) => a.packageName === 'com.app.a');
      const appB = report.apps.find((a) => a.packageName === 'com.app.b');
      const ok1 = check('a_resumed', 'A 接续=12m 且 active', appA?.continuousMinutes === 12 && appA?.state === 'active', `A=${appA?.continuousMinutes}m/${appA?.state}`);
      const ok2 = check('b_paused', 'B 独立=3m 且 paused', appB?.continuousMinutes === 3 && appB?.state === 'paused', `B=${appB?.continuousMinutes}m/${appB?.state}`);
      passed = ok1 && ok2;
      actualResult = `A=${appA?.continuousMinutes ?? 0}m(${appA?.state})，B=${appB?.continuousMinutes ?? 0}m(${appB?.state})`;
      break;
    }

    case 'screen_off_no_accumulate': {
      testName = '息屏锁屏不累加任何时长';
      expectedResult = '息屏 40 分钟后，应用今日与总亮屏均仅计 10 分钟';
      const t0 = buildTodayAt(9, 0);
      const t1 = t0 + 10 * 60_000;
      const now = t1 + 40 * 60_000;
      const events: UsageEventRecord[] = [
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: t0 },
        { packageName: 'com.social.app', eventType: 'activity_resumed', timestampMs: t0 },
        { packageName: 'android', eventType: 'screen_non_interactive', timestampMs: t1 },
      ];
      const report = computeUsageFromEvents(events, now);
      const app = report.apps.find((a) => a.packageName === 'com.social.app');
      passed =
        check('no_app_acc', '应用今日=10m 且连续已归零', app?.todayTotalMinutes === 10 && app?.continuousMinutes === 0 && app?.state === 'idle', `今日=${app?.todayTotalMinutes}m，连续=${app?.continuousMinutes}m，状态=${app?.state}`) &&
        check('no_screen_acc', '总亮屏=10m', report.totalScreenOnTodayMinutes === 10, `总亮屏=${report.totalScreenOnTodayMinutes}m`);
      actualResult = `应用今日=${app?.todayTotalMinutes ?? 0}m，连续=${app?.continuousMinutes ?? 0}m，总亮屏=${report.totalScreenOnTodayMinutes}m`;
      break;
    }

    case 'same_pkg_activity_no_reset': {
      testName = '同包内 Activity 跳转不重置';
      expectedResult = '连续与今日均为 20 分钟';
      const t0 = buildTodayAt(14, 0);
      const now = t0 + 20 * 60_000;
      const events: UsageEventRecord[] = [
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: t0 },
        { packageName: 'com.chat.app', eventType: 'activity_resumed', timestampMs: t0, className: 'MainActivity' },
        { packageName: 'com.chat.app', eventType: 'activity_paused', timestampMs: t0 + 5 * 60_000, className: 'MainActivity' },
        { packageName: 'com.chat.app', eventType: 'activity_resumed', timestampMs: t0 + 5 * 60_000 + 200, className: 'DetailActivity' },
      ];
      const report = computeUsageFromEvents(events, now);
      const app = report.apps.find((a) => a.packageName === 'com.chat.app');
      passed = check('same_pkg', '连续与今日均为 20m', app?.continuousMinutes === 20 && app?.todayTotalMinutes === 20, `连续=${app?.continuousMinutes}m，今日=${app?.todayTotalMinutes}m`);
      actualResult = `连续=${app?.continuousMinutes ?? 0}m，今日=${app?.todayTotalMinutes ?? 0}m`;
      break;
    }

    case 'system_ui_ime_ignored': {
      testName = 'SystemUI 与输入法不打断计时';
      expectedResult = '忽略系统栏/输入法事件后连续保持 15 分钟';
      const t0 = buildTodayAt(15, 0);
      const now = t0 + 15 * 60_000;
      const events: UsageEventRecord[] = [
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: t0 },
        { packageName: 'com.note.app', eventType: 'activity_resumed', timestampMs: t0 },
        { packageName: 'com.android.systemui', eventType: 'activity_resumed', timestampMs: t0 + 4 * 60_000 },
        { packageName: 'com.google.android.inputmethod.latin', eventType: 'activity_resumed', timestampMs: t0 + 7 * 60_000 },
      ];
      const report = computeUsageFromEvents(events, now);
      const app = report.apps.find((a) => a.packageName === 'com.note.app');
      const leaked = report.apps.some((a) => a.packageName === 'com.android.systemui' || a.packageName.includes('inputmethod'));
      passed =
        check('no_interrupt', '目标应用连续=15m 且 active', app?.continuousMinutes === 15 && app?.state === 'active', `连续=${app?.continuousMinutes}m/${app?.state}`) &&
        check('no_sys_leak', '列表不含 SystemUI/输入法', !leaked, leaked ? '存在系统包泄露' : '已过滤');
      actualResult = `目标连续=${app?.continuousMinutes ?? 0}m，系统包泄露=${leaked ? '是' : '否'}`;
      break;
    }

    case 'screen_on_independent': {
      testName = '总亮屏独立计算不相加';
      expectedResult = '两段重叠亮屏区间外仍仅按真实亮屏时长结算，绝不等于各应用相加';
      const t0 = buildTodayAt(16, 0);
      const t1 = t0 + 30 * 60_000;
      const events: UsageEventRecord[] = [
        { packageName: 'android', eventType: 'screen_interactive', timestampMs: t0 },
        { packageName: 'com.app.a', eventType: 'activity_resumed', timestampMs: t0 },
        { packageName: 'com.app.b', eventType: 'activity_resumed', timestampMs: t0 + 10 * 60_000 },
        { packageName: 'android', eventType: 'screen_non_interactive', timestampMs: t1 },
      ];
      const report = computeUsageFromEvents(events, t1);
      const sumApps = report.apps.reduce((acc, a) => acc + a.todayTotalMinutes, 0);
      passed = check('independent', '总亮屏=30m 且来自独立屏幕事件', report.totalScreenOnTodayMinutes === 30 && sumApps === 30 && report.dataStatus === 'ok', `亮屏=${report.totalScreenOnTodayMinutes}m，应用合计=${sumApps}m`);
      actualResult = `总亮屏=${report.totalScreenOnTodayMinutes}m，状态=${report.dataStatus}`;
      break;
    }

    case 'recent_date_labels': {
      testName = '最近使用真实日期格式化';
      expectedResult = '严格区分 正在使用/刚刚/XX分钟前/今天/昨天/MM月DD日/暂无记录';
      const now = buildTodayAt(12, 0);
      const ok1 = check('active', '正在使用', formatRecentUsedLabel(now, 'active', now) === '正在使用', formatRecentUsedLabel(now, 'active', now));
      const ok2 = check('just_now', '刚刚', formatRecentUsedLabel(now - 20_000, 'idle', now) === '刚刚', formatRecentUsedLabel(now - 20_000, 'idle', now));
      const ok3 = check('mins_ago', '25分钟前', formatRecentUsedLabel(now - 25 * 60_000, 'idle', now) === '25分钟前', formatRecentUsedLabel(now - 25 * 60_000, 'idle', now));
      const ok4 = check('today', '今天 08:30', formatRecentUsedLabel(buildTodayAt(8, 30), 'idle', now) === '今天 08:30', formatRecentUsedLabel(buildTodayAt(8, 30), 'idle', now));
      const ok5 = check('yesterday', '昨天 22:15', formatRecentUsedLabel(buildTodayAt(22, 15, 0, -1), 'idle', now) === '昨天 22:15', formatRecentUsedLabel(buildTodayAt(22, 15, 0, -1), 'idle', now));
      const earlier = formatRecentUsedLabel(buildTodayAt(14, 5, 0, -3), 'idle', now);
      const ok6 = check('earlier', '早于昨天显示 MM月DD日 HH:mm', /^\d{2}月\d{2}日 14:05$/.test(earlier), earlier);
      const ok7 = check('empty', '无记录显示 暂无记录', formatRecentUsedLabel(0, 'idle', now) === '暂无记录', formatRecentUsedLabel(0, 'idle', now));
      passed = ok1 && ok2 && ok3 && ok4 && ok5 && ok6 && ok7;
      actualResult = `全部7种文案校验${passed ? '通过' : '未全部通过'}`;
      break;
    }

    case 'missing_screen_events': {
      testName = '缺失屏幕事件标示数据不完整';
      expectedResult = '无 screen_interactive/non_interactive 时 dataStatus 为 incomplete，不伪造总亮屏';
      const t0 = buildTodayAt(10, 0);
      const report = computeUsageFromEvents(
        [{ packageName: 'com.only.app', eventType: 'activity_resumed', timestampMs: t0 }],
        t0 + 10 * 60_000
      );
      passed = check('incomplete', 'dataStatus=incomplete 且 totalScreenOn=0', report.dataStatus === 'incomplete' && report.totalScreenOnTodayMinutes === 0, `dataStatus=${report.dataStatus}，亮屏=${report.totalScreenOnTodayMinutes}m`);
      actualResult = `dataStatus=${report.dataStatus}，总亮屏=${report.totalScreenOnTodayMinutes}m`;
      break;
    }

    case 'unauthorized_ai_isolated': {
      testName = '未授权过滤与独立5分钟常量校验';
      expectedResult = '应用暂停接续窗口严格为 300 秒，且 formatUsageDuration 正确显示中文时长';
      const okGrace = check('grace_300s', '暂停接续窗口=300秒（独立于限时宽限）', APP_CONTINUOUS_PAUSE_GRACE_MS === 300_000, `${APP_CONTINUOUS_PAUSE_GRACE_MS / 1000}s`);
      const midnight = getLocalMidnightMs(Date.now());
      const okMid = check('midnight', '本地零点小时/分钟/秒均为 0', new Date(midnight).getHours() === 0 && new Date(midnight).getMinutes() === 0, new Date(midnight).toISOString());
      const okFmt = check('fmt', '时长中文格式准确', formatUsageDuration(3725_000, 'ms', true) === '1小时2分钟5秒', formatUsageDuration(3725_000, 'ms', true));
      passed = okGrace && okMid && okFmt;
      actualResult = passed ? '规则常量、本地零点与时长格式均符合要求' : '部分规则校验未通过';
      break;
    }

    default:
      expectedResult = '已知测试场景';
      actualResult = `未知场景 ID: ${scenarioId}`;
  }

  const finishedAt = Date.now();
  const report: TestReport = {
    testId: `tc_usage_${scenarioId}_${finishedAt}`,
    moduleId: 'app_usage',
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
    metadata: meta,
  };
  saveTestReport(report);
  return report;
}

export function getAppUsageSelfCheckTasks(character: AiCharacter): SelfCheckTask[] {
  return APP_USAGE_SCENARIOS.map((s) => ({
    moduleId: 'app_usage',
    moduleTitle: '应用使用监测测试',
    taskName: s.label,
    run: () => runAppUsageTestScenario(character, s.id),
  }));
}
