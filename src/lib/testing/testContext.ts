/**
 * testContext.ts
 * Immutable read-only character snapshot & isolated execution context for Testing Center.
 * Guarantees switching test targets or running simulations never mutates formal character configs.
 */

import type { AiCharacter } from '../../types';
import { loadCharacters } from '../storage';
import { createTestClock, type TestClock } from './testClock';
import {
  generateTestId,
  readTestStorage,
  TEST_SELECTED_CHAR_KEY,
  writeTestStorage,
} from './testDataIsolation';
import type { TestCharacterSnapshot, TestExecutionMode } from './testTypes';

export function cloneCharacterReadOnly(character: AiCharacter): AiCharacter {
  try {
    return JSON.parse(JSON.stringify(character)) as AiCharacter;
  } catch {
    return { ...character };
  }
}

export function listTestableCharacters(): AiCharacter[] {
  try {
    return loadCharacters().map(cloneCharacterReadOnly);
  } catch {
    return [];
  }
}

export function getSelectedTestCharacterId(): string | null {
  return readTestStorage<string | null>(TEST_SELECTED_CHAR_KEY, null);
}

export function setSelectedTestCharacterId(characterId: string): void {
  writeTestStorage(TEST_SELECTED_CHAR_KEY, characterId);
}

export function captureCharacterSnapshot(character: AiCharacter): TestCharacterSnapshot {
  return {
    character: cloneCharacterReadOnly(character),
    capturedAt: Date.now(),
    readOnly: true,
  };
}

export interface TestExecutionContext {
  testId: string;
  moduleId: string;
  scenarioId: string;
  mode: TestExecutionMode;
  character: AiCharacter;
  clock: TestClock;
  startedAt: number;
  apiCallLimit: number;
}

export function createTestContext(params: {
  moduleId: string;
  scenarioId: string;
  mode: TestExecutionMode;
  character: AiCharacter;
  initialNowMs?: number;
  apiCallLimit?: number;
}): TestExecutionContext {
  const safeLimit =
    params.mode === 'real'
      ? Math.max(1, Math.min(5, params.apiCallLimit ?? 1))
      : 0;
  return {
    testId: generateTestId(params.moduleId, params.scenarioId),
    moduleId: params.moduleId,
    scenarioId: params.scenarioId,
    mode: params.mode,
    character: cloneCharacterReadOnly(params.character),
    clock: createTestClock(params.initialNowMs ?? Date.now(), true),
    startedAt: Date.now(),
    apiCallLimit: safeLimit,
  };
}
