/**
 * testReportStore.ts
 * Persistent store for Testing Center reports under the `test_center_v1_` namespace.
 * Automatically redacts secrets before persisting or exporting.
 */

import {
  readTestStorage,
  redactSecretsFromObject,
  removeTestStorage,
  TEST_REPORTS_KEY,
  writeTestStorage,
} from './testDataIsolation';
import { formatTestDuration, formatTestTimestamp } from './testClock';
import type { TestReport, TestStatus } from './testTypes';

const MAX_STORED_REPORTS = 150;

export function loadTestReports(): TestReport[] {
  const raw = readTestStorage<TestReport[]>(TEST_REPORTS_KEY, []);
  return Array.isArray(raw) ? raw : [];
}

export function saveTestReport(report: TestReport): TestReport {
  const sanitized = redactSecretsFromObject(report);
  const existing = loadTestReports().filter((r) => r.testId !== sanitized.testId);
  const next = [sanitized, ...existing].slice(0, MAX_STORED_REPORTS);
  writeTestStorage(TEST_REPORTS_KEY, next);
  return sanitized;
}

export function saveTestReportsBatch(reports: TestReport[]): void {
  if (!reports || reports.length === 0) return;
  const sanitized = reports.map((r) => redactSecretsFromObject(r));
  const ids = new Set(sanitized.map((r) => r.testId));
  const existing = loadTestReports().filter((r) => !ids.has(r.testId));
  const next = [...sanitized, ...existing].slice(0, MAX_STORED_REPORTS);
  writeTestStorage(TEST_REPORTS_KEY, next);
}

export function clearTestReports(): void {
  removeTestStorage(TEST_REPORTS_KEY);
}

export function getTestStatusLabel(status: TestStatus): string {
  switch (status) {
    case 'PASS':
      return '通过';
    case 'FAIL':
      return '失败';
    case 'BLOCKED':
      return '被拦截';
    case 'SKIPPED':
      return '已跳过';
    case 'NOT_EXECUTED':
      return '未执行';
    case 'UNSUPPORTED':
      return '当前环境不支持';
    default:
      return status;
  }
}

export function getStepIcon(status: TestReport['steps'][number]['status']): string {
  switch (status) {
    case 'pass':
      return '✅';
    case 'fail':
      return '❌';
    case 'blocked':
      return '⛔';
    case 'skipped':
      return '⏭️';
    case 'not_executed':
      return '⏸️';
    case 'info':
    default:
      return 'ℹ️';
  }
}

export function formatReportAsText(report: TestReport): string {
  const clean = redactSecretsFromObject(report);
  const lines = [
    `测试项目：${clean.testName}`,
    `测试ID：${clean.testId}`,
    `测试角色：${clean.characterName} (${clean.characterId})`,
    `执行方式：${clean.testMode === 'real' ? '真实执行' : '模拟诊断'}`,
    `测试状态：${getTestStatusLabel(clean.status)} (${clean.status})`,
    `执行时间：${formatTestTimestamp(clean.startedAt)}`,
    `实际耗时：${formatTestDuration(clean.durationMs)}`,
    `API调用次数：${clean.apiCallCount}次`,
    clean.tokenUsage > 0 ? `Token消耗：${clean.tokenUsage}` : '',
    clean.decision ? `最终决策：${clean.decision}` : '',
    `预期结果：${clean.expectedResult}`,
    `实际结果：${clean.actualResult}`,
    clean.blockReason ? `拦截原因：${clean.blockReason}` : '',
    clean.errorMessage ? `错误信息：${clean.errorMessage}` : '',
    '',
    '执行步骤：',
    ...clean.steps.map(
      (s) => `${getStepIcon(s.status)} ${s.label}${s.detail ? ` — ${s.detail}` : ''}`
    ),
  ];
  return lines.filter((l, i, arr) => l !== '' || (i > 0 && arr[i - 1] !== '')).join('\n');
}

export function formatReportsBundleText(reports: TestReport[], title = '小手机测试中心报告'): string {
  const clean = reports.map((r) => redactSecretsFromObject(r));
  const counts = {
    PASS: clean.filter((r) => r.status === 'PASS').length,
    FAIL: clean.filter((r) => r.status === 'FAIL').length,
    BLOCKED: clean.filter((r) => r.status === 'BLOCKED').length,
    SKIPPED: clean.filter((r) => r.status === 'SKIPPED').length,
    NOT_EXECUTED: clean.filter((r) => r.status === 'NOT_EXECUTED').length,
    UNSUPPORTED: clean.filter((r) => r.status === 'UNSUPPORTED').length,
  };
  const header = [
    `=== ${title} ===`,
    `导出时间：${formatTestTimestamp(Date.now())}`,
    `总计：${clean.length} 项 | 通过：${counts.PASS} | 失败：${counts.FAIL} | 被拦截：${counts.BLOCKED} | 跳过：${counts.SKIPPED} | 未执行：${counts.NOT_EXECUTED} | 不支持：${counts.UNSUPPORTED}`,
    '说明：已自动脱敏，不包含API密钥、认证信息或隐私凭证。',
    '',
  ].join('\n');
  return header + clean.map((r, i) => `--- [${i + 1}] ---\n${formatReportAsText(r)}`).join('\n\n');
}
