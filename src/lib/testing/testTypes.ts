/**
 * testTypes.ts
 * Shared types for the centralized Testing Center.
 * Strictly isolated under src/lib/testing/. Production modules never import this file.
 */

import type { AiCharacter } from '../../types';

export type TestExecutionMode = 'simulate' | 'real';

export type TestStatus =
  | 'PASS'
  | 'FAIL'
  | 'BLOCKED'
  | 'SKIPPED'
  | 'NOT_EXECUTED'
  | 'UNSUPPORTED';

export type TestStepStatus =
  | 'pass'
  | 'fail'
  | 'blocked'
  | 'skipped'
  | 'not_executed'
  | 'info';

export interface TestStep {
  id: string;
  label: string;
  status: TestStepStatus;
  detail?: string;
  durationMs?: number;
}

export interface AffectedTestRecord {
  kind: 'chat_message' | 'api_log' | 'native_diagnostic' | 'report_only';
  id: string;
  characterId?: string;
  testId: string;
  note?: string;
}

export interface TestReport {
  testId: string;
  moduleId: string;
  scenarioId: string;
  testName: string;
  characterId: string;
  characterName: string;
  testMode: TestExecutionMode;
  startedAt: number;
  finishedAt: number;
  durationMs: number;
  status: TestStatus;
  steps: TestStep[];
  expectedResult: string;
  actualResult: string;
  blockReason?: string;
  errorMessage?: string;
  decision?: string;
  apiCallCount: number;
  tokenUsage: number;
  affectedRecords: AffectedTestRecord[];
  metadata?: Record<string, unknown>;
}

export interface TestModuleDefinition {
  id: string;
  order: number;
  title: string;
  shortTitle: string;
  description: string;
  accentColor: string;
  supportsRealMode: boolean;
  includedInSelfCheck: boolean;
  /** Lightweight UI/logic files for TEST_CENTER_MANIFEST cross-reference */
  uiFile: string;
  runnerFile: string;
  nativeFile?: string;
}

export interface TestScenarioDescriptor {
  id: string;
  moduleId: string;
  name: string;
  description: string;
  supportsRealMode: boolean;
  estimatedApiCalls?: number;
}

export interface SelfCheckProgress {
  running: boolean;
  paused: boolean;
  cancelled: boolean;
  currentModuleTitle: string;
  currentTestName: string;
  totalCount: number;
  completedCount: number;
  passCount: number;
  failCount: number;
  blockedCount: number;
  unverifiedCount: number;
  percent: number;
  elapsedMs: number;
  reports: TestReport[];
}

export interface TestCharacterSnapshot {
  character: AiCharacter;
  capturedAt: number;
  readOnly: true;
}

export interface RealExecutionOptions {
  apiCallLimit?: number;
  confirmedByUser?: boolean;
}

export interface TestSuiteExecutionResult {
  reports: TestReport[];
  cancelled: boolean;
  totalDurationMs: number;
}
