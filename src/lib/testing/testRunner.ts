/**
 * testRunner.ts
 * Shared execution engine for building structured reports and running the
 * one-click self-check suite with pause, cancel, progress tracking, and zero
 * accidental paid API calls.
 */

import { saveTestReportsBatch, saveTestReport } from './testReportStore';
import { trackAffectedTestRecords } from './testDataIsolation';
import type {
  SelfCheckProgress,
  TestReport,
  TestStatus,
  TestStep,
} from './testTypes';

export interface SelfCheckTask {
  moduleId: string;
  moduleTitle: string;
  taskName: string;
  run: () => Promise<TestReport>;
}

export function buildReport(params: {
  testId: string;
  moduleId: string;
  scenarioId: string;
  testName: string;
  characterId: string;
  characterName: string;
  testMode: 'simulate' | 'real';
  startedAt: number;
  status: TestStatus;
  steps: TestStep[];
  expectedResult: string;
  actualResult: string;
  blockReason?: string;
  errorMessage?: string;
  decision?: string;
  apiCallCount?: number;
  tokenUsage?: number;
  affectedRecords?: TestReport['affectedRecords'];
  metadata?: Record<string, unknown>;
  persist?: boolean;
}): TestReport {
  const finishedAt = Date.now();
  const report: TestReport = {
    testId: params.testId,
    moduleId: params.moduleId,
    scenarioId: params.scenarioId,
    testName: params.testName,
    characterId: params.characterId,
    characterName: params.characterName,
    testMode: params.testMode,
    startedAt: params.startedAt,
    finishedAt,
    durationMs: Math.max(0, finishedAt - params.startedAt),
    status: params.status,
    steps: params.steps,
    expectedResult: params.expectedResult,
    actualResult: params.actualResult,
    blockReason: params.blockReason,
    errorMessage: params.errorMessage,
    decision: params.decision,
    apiCallCount: params.apiCallCount ?? 0,
    tokenUsage: params.tokenUsage ?? 0,
    affectedRecords: params.affectedRecords ?? [],
    metadata: params.metadata,
  };
  if (report.affectedRecords.length > 0) {
    trackAffectedTestRecords(report.affectedRecords);
  }
  if (params.persist !== false) {
    saveTestReport(report);
  }
  return report;
}

export interface SelfCheckController {
  pause(): void;
  resume(): void;
  cancel(): void;
  isPaused(): boolean;
  isCancelled(): boolean;
}

export function createSelfCheckController(): SelfCheckController {
  let paused = false;
  let cancelled = false;
  return {
    pause: () => {
      paused = true;
    },
    resume: () => {
      paused = false;
    },
    cancel: () => {
      cancelled = true;
      paused = false;
    },
    isPaused: () => paused,
    isCancelled: () => cancelled,
  };
}

export async function runSelfCheckSuite(
  tasks: SelfCheckTask[],
  controller: SelfCheckController,
  onProgress: (progress: SelfCheckProgress) => void
): Promise<TestReport[]> {
  const startedAt = Date.now();
  const reports: TestReport[] = [];
  const totalCount = tasks.length;

  const emit = (currentModuleTitle: string, currentTestName: string, running: boolean) => {
    const completedCount = reports.length;
    const passCount = reports.filter((r) => r.status === 'PASS').length;
    const failCount = reports.filter((r) => r.status === 'FAIL').length;
    const blockedCount = reports.filter((r) => r.status === 'BLOCKED').length;
    const unverifiedCount = reports.filter(
      (r) =>
        r.status === 'NOT_EXECUTED' ||
        r.status === 'SKIPPED' ||
        r.status === 'UNSUPPORTED'
    ).length;
    onProgress({
      running,
      paused: controller.isPaused(),
      cancelled: controller.isCancelled(),
      currentModuleTitle,
      currentTestName,
      totalCount,
      completedCount,
      passCount,
      failCount,
      blockedCount,
      unverifiedCount,
      percent: totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 100,
      elapsedMs: Date.now() - startedAt,
      reports: [...reports],
    });
  };

  for (const task of tasks) {
    while (controller.isPaused() && !controller.isCancelled()) {
      emit(task.moduleTitle, `已暂停：${task.taskName}`, true);
      await new Promise((r) => setTimeout(r, 200));
    }
    if (controller.isCancelled()) {
      emit(task.moduleTitle, '已取消', false);
      break;
    }

    emit(task.moduleTitle, task.taskName, true);
    try {
      const report = await task.run();
      reports.push(report);
    } catch (err: any) {
      reports.push(
        buildReport({
          testId: `tc_selfcheck_err_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          moduleId: task.moduleId,
          scenarioId: 'self_check_error',
          testName: task.taskName,
          characterId: 'system',
          characterName: '系统自检',
          testMode: 'simulate',
          startedAt: Date.now(),
          status: 'FAIL',
          steps: [
            {
              id: 'exec',
              label: '执行异常',
              status: 'fail',
              detail: err?.message || '未知错误',
            },
          ],
          expectedResult: '正常完成模拟诊断',
          actualResult: '执行过程抛出异常',
          errorMessage: err?.message || '未知错误',
          persist: false,
        })
      );
    }
    emit(task.moduleTitle, task.taskName, true);
  }

  saveTestReportsBatch(reports);
  emit('自检完成', controller.isCancelled() ? '已取消' : '全部项目已执行完毕', false);
  return reports;
}
