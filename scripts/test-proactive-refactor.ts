/**
 * Automated verification suite for the 8-module Proactive Message System refactor.
 * Uses an in-memory localStorage mock so pure storage/gate/parser/dormancy logic runs directly under Node + tsx.
 */
import assert from 'node:assert/strict';

// Minimal in-memory localStorage polyfill for Node execution (must happen before dynamic imports)
const memStore = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (k: string) => (memStore.has(k) ? memStore.get(k)! : null),
  setItem: (k: string, v: string) => {
    memStore.set(k, String(v));
  },
  removeItem: (k: string) => {
    memStore.delete(k);
  },
  clear: () => {
    memStore.clear();
  },
};

const { parseUserBusyPauseIntent, isExplicitUserFreeIntent } = await import(
  '../src/lib/proactive/proactiveBusyParser'
);
const { detectLifeSignals } = await import('../src/lib/proactive/proactiveLifeSignals');
const {
  DEFAULT_PROACTIVE_SETTINGS,
  PROACTIVE_SETTINGS_KEY,
  PROACTIVE_EPISODES_KEY,
  PROACTIVE_PAUSE_STATE_KEY,
  PROACTIVE_CHAR_PAUSES_KEY,
  loadProactiveSettings,
  loadProactiveEpisodes,
  applyUserTemporaryPause,
  applyAiTemporaryPause,
  clearTemporaryPause,
  getActiveProactivePauseState,
  getPauseClearedAtTombstone,
  runProactiveUpgradeMigration,
  syncProactiveRuntimeOnMessageSaved,
} = await import('../src/lib/proactive/proactiveStore');
const {
  evaluateCharacterDormancy,
  getCharacterDormancyState,
  setCharacterManualDormant,
  recordMinimalDailyEval,
  recordRealUserMessageForDormancy,
  formatLocalDateStr,
} = await import('../src/lib/proactive/proactiveDormancy');
const { proactiveGate } = await import('../src/lib/proactive/ProactiveGate');

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  memStore.clear();
  try {
    fn();
    passed++;
    console.log(`PASS | ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`FAIL | ${name}: ${err?.message || err}`);
  }
}

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;
// Use local time to avoid UTC/local offset discrepancies
const NOW = new Date(2026, 11, 24, 10, 0, 0).getTime();

// ---------------- Module 02: DND Parser & Priority ----------------
test('M02-01 bare keywords / questions / negations must NOT trigger DND', () => {
  const safeInputs = [
    '今天不上班',
    '你在上班吗',
    '我睡了八个小时',
    '你怎么还没睡觉',
    '昨晚加班好累啊',
    '他今天去开会了',
  ];
  for (const input of safeInputs) {
    const res = parseUserBusyPauseIntent(input, NOW);
    assert.equal(res.matched, false, `Expected matched=false for "${input}", got ${JSON.stringify(res)}`);
  }
});

test('M02-02 explicit DND / time agreement triggers USER_EXPLICIT pause', () => {
  const r1 = parseUserBusyPauseIntent('别打扰我，3小时后再联系', NOW);
  assert.equal(r1.matched, true, `Should match explicit 3h pause: ${JSON.stringify(r1)}`);
  assert.equal(r1.category, 'explicit_time');
  assert.ok(
    r1.pauseUntilMs && r1.pauseUntilMs > NOW + 2.5 * HOUR && r1.pauseUntilMs < NOW + 3.5 * HOUR,
    `Expected ~3h ahead, got ${JSON.stringify(r1)}`
  );

  const r2 = parseUserBusyPauseIntent('明早8点前别找我', NOW);
  assert.equal(r2.matched, true, `Should match tomorrow 8am pause: ${JSON.stringify(r2)}`);
  assert.equal(r2.category, 'explicit_time');
  assert.ok(r2.pauseUntilMs && r2.pauseUntilMs > NOW);
});

test('M02-03 explicit free intents clear DND', () => {
  assert.equal(isExplicitUserFreeIntent('不忙了'), true);
  assert.equal(isExplicitUserFreeIntent('下班了'), true);
  assert.equal(isExplicitUserFreeIntent('解除免打扰'), true);
  assert.equal(isExplicitUserFreeIntent('你在干嘛'), false);
});

test('M02-04 AI_INFERRED pause is per-character and never overrides USER_MANUAL/USER_EXPLICIT', () => {
  applyAiTemporaryPause(60, 'AI推测A在忙', NOW, { sourceAiId: 'char_a', category: 'ai_inferred' });
  const pauseA = getActiveProactivePauseState(NOW + 1000, 'char_a');
  const pauseB = getActiveProactivePauseState(NOW + 1000, 'char_b');
  assert.ok(pauseA && pauseA.source === 'AI_INFERRED', 'char_a should have AI_INFERRED pause');
  assert.equal(pauseB, null, 'char_b must NOT be blocked by char_a AI_INFERRED pause');

  applyUserTemporaryPause(NOW + 2 * HOUR, '用户手动暂停', NOW + 2000, {
    category: 'manual',
    source: 'USER_MANUAL',
  });
  applyAiTemporaryPause(240, 'AI推测覆盖尝试', NOW + 3000, { sourceAiId: 'char_a', category: 'ai_inferred' });
  const afterManual = getActiveProactivePauseState(NOW + 4000, 'char_a');
  assert.ok(afterManual && afterManual.source === 'USER_MANUAL', 'USER_MANUAL must not be overridden');
  assert.equal(afterManual!.pausedUntil, NOW + 2 * HOUR, 'AI_INFERRED must not extend USER_MANUAL');
});

test('M02-05 clearTemporaryPause writes tombstone and clears char pauses', () => {
  applyUserTemporaryPause(NOW + 2 * HOUR, '用户暂停', NOW, {
    category: 'manual',
    source: 'USER_MANUAL',
  });
  applyAiTemporaryPause(60, 'AI暂停', NOW, { sourceAiId: 'char_a', category: 'ai_inferred' });
  clearTemporaryPause(NOW + 5000);
  assert.equal(getActiveProactivePauseState(NOW + 6000, 'char_a'), null);
  assert.equal(getPauseClearedAtTombstone(), NOW + 5000);
  assert.equal(memStore.get(PROACTIVE_CHAR_PAUSES_KEY), '{}');
});

// ---------------- Module 03: Dynamic Life Signals ----------------
test('M03-01 sleep_reeval fires on AI_INFERRED sleep + 50m active use', () => {
  const events = detectLifeSignals(
    {
      nowMs: NOW,
      unlocked: true,
      continuousActiveMinutes: 50,
      activeAiPause: {
        pausedUntil: NOW + 4 * HOUR,
        reason: '推测用户已睡觉',
        createdAt: NOW - HOUR,
        source: 'AI_INFERRED',
        allowDynamicReeval: true,
      },
    },
    {}
  );
  assert.ok(events.some((e) => e.type === 'sleep_reeval' && e.shouldReevalAiSleepPause));
});

test('M03-02 sleep_reeval NEVER fires on USER_MANUAL or USER_EXPLICIT pause', () => {
  for (const src of ['USER_MANUAL', 'USER_EXPLICIT'] as const) {
    const events = detectLifeSignals(
      {
        nowMs: NOW,
        unlocked: true,
        continuousActiveMinutes: 60,
        activeAiPause: {
          pausedUntil: NOW + 4 * HOUR,
          reason: '用户手动睡觉免打扰',
          createdAt: NOW - HOUR,
          source: src,
          allowDynamicReeval: false,
        },
      },
      {}
    );
    assert.equal(
      events.some((e) => e.type === 'sleep_reeval'),
      false,
      `${src} must NEVER trigger sleep_reeval`
    );
  }
});

test('M03-03 possible_wake_up fires after 7h overnight lock and morning unlock', () => {
  const morningNow = new Date(2026, 11, 24, 8, 10, 0).getTime();
  const events = detectLifeSignals(
    {
      nowMs: morningNow,
      unlocked: true,
      lastLockAt: morningNow - 7 * HOUR - 10 * 60000,
      lastUnlockAt: morningNow - 10 * 60000,
      continuousActiveMinutes: 10,
    },
    {}
  );
  assert.ok(events.some((e) => e.type === 'possible_wake_up'));
});

// ---------------- Module 04: Defaults & User Overrides ----------------
test('M04-01 new factory defaults are 3h / 45m / 8 cap with autonomousChat enabled', () => {
  const cfg = loadProactiveSettings();
  assert.equal(cfg.inactivity.hours, 3);
  assert.equal(cfg.minCooldownMinutes, 45);
  assert.equal(cfg.dailyCap, 8);
  assert.equal(cfg.autonomousChat?.enabled, true);
  assert.equal(DEFAULT_PROACTIVE_SETTINGS.schemaVersion, 3);
});

test('M04-02 migration upgrades legacy factory defaults but preserves custom overrides', () => {
  memStore.set(
    PROACTIVE_SETTINGS_KEY,
    JSON.stringify({
      enabled: true,
      inactivity: { enabled: true, hours: 12 },
      dailyCap: 5,
      minCooldownMinutes: 120,
      schemaVersion: 1,
    })
  );
  const migrated = loadProactiveSettings();
  assert.equal(migrated.inactivity.hours, 3);
  assert.equal(migrated.dailyCap, 5);
  assert.equal(migrated.minCooldownMinutes, 45);
  assert.equal(migrated.schemaVersion, 3);
});

// ---------------- Module 06: Self-Block Prevention & Upgrade Migration ----------------
test('M06-01 AI_INFERRED pause does NOT self-block in canSendAfterGeneration', () => {
  applyAiTemporaryPause(60, 'AI本轮后暂停', Date.now(), { sourceAiId: 'char_x', category: 'ai_inferred' });
  const check = proactiveGate.canSendAfterGeneration('char_x', 'medium');
  assert.equal(check.allowed, true, `AI_INFERRED must not self-block: ${check.reason}`);
});

test('M06-02 USER_MANUAL pause mid-flight DOES block in canSendAfterGeneration', () => {
  applyUserTemporaryPause(Date.now() + HOUR, '用户中途暂停', Date.now(), {
    category: 'manual',
    source: 'USER_MANUAL',
  });
  const check = proactiveGate.canSendAfterGeneration('char_x', 'medium');
  assert.equal(check.allowed, false);
});

test('M06-03 runProactiveUpgradeMigration clears expired pause, expired WAIT, and orphaned follow-up', () => {
  memStore.set(
    PROACTIVE_PAUSE_STATE_KEY,
    JSON.stringify({ pausedUntil: NOW - 10000, reason: 'expired', createdAt: NOW - HOUR })
  );
  memStore.set(
    PROACTIVE_EPISODES_KEY,
    JSON.stringify([
      {
        episodeId: 'ep_expired_wait',
        characterId: 'char_a',
        status: 'scheduled',
        startedAt: NOW - 3 * HOUR,
        updatedAt: NOW - 2 * HOUR,
        triggerSource: 'inactivity_timeout',
        currentIntent: '',
        currentTopic: '',
        baseMessageIds: [],
        proactiveMessageIds: [],
        rejectedAttempts: [],
        attemptCount: 1,
        sentCount: 0,
        nextCheckAt: NOW - 60000,
        followUpPlan: [{ stepId: 'f1', messages: ['hi'], status: 'pending' }],
      },
      {
        episodeId: 'ep_orphan_terminal',
        characterId: 'char_a',
        status: 'answered',
        startedAt: NOW - 2 * HOUR,
        updatedAt: NOW - HOUR,
        triggerSource: 'greeting',
        currentIntent: '',
        currentTopic: '',
        baseMessageIds: [],
        proactiveMessageIds: [],
        rejectedAttempts: [],
        attemptCount: 1,
        sentCount: 1,
        followUpPlan: [{ stepId: 'f2', messages: ['follow'], status: 'pending' }],
      },
      {
        episodeId: 'ep_valid_active',
        characterId: 'char_b',
        status: 'waiting_for_user',
        startedAt: NOW - 10 * 60000,
        updatedAt: NOW - 10 * 60000,
        triggerSource: 'greeting',
        currentIntent: '',
        currentTopic: '',
        baseMessageIds: [],
        proactiveMessageIds: [],
        rejectedAttempts: [],
        attemptCount: 1,
        sentCount: 1,
        followUpPlan: [{ stepId: 'f3', messages: ['still valid'], status: 'pending' }],
      },
    ])
  );

  const report = runProactiveUpgradeMigration(NOW);
  assert.ok(report.expiredPausesCleared >= 1, `Expected expiredPausesCleared >= 1, got ${JSON.stringify(report)}`);
  assert.ok(report.staleEpisodesClosed >= 1, `Expected staleEpisodesClosed >= 1, got ${JSON.stringify(report)}`);
  assert.ok(report.orphanedStepsCancelled >= 1, `Expected orphanedStepsCancelled >= 1, got ${JSON.stringify(report)}`);

  const eps = loadProactiveEpisodes();
  const expiredEp = eps.find((e) => e.episodeId === 'ep_expired_wait');
  const orphanEp = eps.find((e) => e.episodeId === 'ep_orphan_terminal');
  const validEp = eps.find((e) => e.episodeId === 'ep_valid_active');
  assert.equal(expiredEp?.status, 'closed');
  assert.equal(expiredEp?.followUpPlan?.[0].status, 'cancelled');
  assert.equal(orphanEp?.followUpPlan?.[0].status, 'cancelled');
  assert.equal(validEp?.status, 'waiting_for_user');
  assert.equal(validEp?.followUpPlan?.[0].status, 'pending');
});

// ---------------- Module 08: Auto-Dormancy ----------------
test('M08-01 all 5 dormancy tiers evaluate strictly from lastUserMsgAt', () => {
  assert.equal(evaluateCharacterDormancy({ lastUserMsgAt: 0 }, NOW).tier, 'never_chatted');
  assert.equal(evaluateCharacterDormancy({ lastUserMsgAt: 0 }, NOW).allowProactiveEval, false);

  assert.equal(evaluateCharacterDormancy({ lastUserMsgAt: NOW - 8 * DAY }, NOW).tier, 'dormant_7d');
  assert.equal(evaluateCharacterDormancy({ lastUserMsgAt: NOW - 8 * DAY }, NOW).allowProactiveEval, false);

  assert.equal(evaluateCharacterDormancy({ lastUserMsgAt: NOW - 4 * DAY }, NOW).tier, 'minimal_daily');
  assert.equal(evaluateCharacterDormancy({ lastUserMsgAt: NOW - 4 * DAY }, NOW).allowProactiveEval, true);
  assert.equal(
    evaluateCharacterDormancy(
      { lastUserMsgAt: NOW - 4 * DAY, lastDailyEvalDate: formatLocalDateStr(NOW) },
      NOW
    ).allowProactiveEval,
    false
  );

  assert.equal(evaluateCharacterDormancy({ lastUserMsgAt: NOW - 2 * DAY }, NOW).tier, 'reduced');
  assert.equal(evaluateCharacterDormancy({ lastUserMsgAt: NOW - 2 * HOUR }, NOW).tier, 'active');
  assert.equal(
    evaluateCharacterDormancy({ lastUserMsgAt: NOW - HOUR, manualDormant: true }, NOW).tier,
    'manual_dormant'
  );
  assert.equal(
    evaluateCharacterDormancy({ lastUserMsgAt: NOW - HOUR, manualDormant: true }, NOW).allowProactiveEval,
    false
  );
});

test('M08-02 real user message wakes dormant role; AI/imported messages do NOT', () => {
  recordRealUserMessageForDormancy('char_d', NOW - 10 * DAY, NOW - 10 * DAY);
  assert.equal(evaluateCharacterDormancy(getCharacterDormancyState('char_d'), NOW).tier, 'dormant_7d');

  // AI message does NOT wake
  syncProactiveRuntimeOnMessageSaved('char_d', 'ai', NOW);
  assert.equal(evaluateCharacterDormancy(getCharacterDormancyState('char_d'), NOW).tier, 'dormant_7d');

  // Imported user message does NOT wake
  syncProactiveRuntimeOnMessageSaved('char_d', 'user', NOW, { isImported: true });
  assert.equal(evaluateCharacterDormancy(getCharacterDormancyState('char_d'), NOW).tier, 'dormant_7d');

  // Real user message DOES wake
  syncProactiveRuntimeOnMessageSaved('char_d', 'user', NOW);
  assert.equal(evaluateCharacterDormancy(getCharacterDormancyState('char_d'), NOW).tier, 'active');
});

test('M08-03 manualDormant stays dormant even after minimal eval or user msg', () => {
  setCharacterManualDormant('char_m', true, NOW);
  recordRealUserMessageForDormancy('char_m', NOW + 1000, NOW + 1000);
  recordMinimalDailyEval('char_m', NOW + 2000);
  const st = getCharacterDormancyState('char_m');
  assert.equal(st.manualDormant, true);
  assert.equal(evaluateCharacterDormancy(st, NOW + 3000).allowProactiveEval, false);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
