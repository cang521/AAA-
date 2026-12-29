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

const {
  parseUserBusyPauseIntent,
  isExplicitUserFreeIntent,
  isExplicitGlobalFreeIntent,
} = await import('../src/lib/proactive/proactiveBusyParser');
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
  settleActiveEpisodeByUserMessage,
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
  assert.equal(DEFAULT_PROACTIVE_SETTINGS.quietHours.enabled, false);
  assert.equal(DEFAULT_PROACTIVE_SETTINGS.schemaVersion, 4);
});

test('M04-02 migration upgrades legacy factory defaults but preserves custom overrides', () => {
  memStore.set(
    PROACTIVE_SETTINGS_KEY,
    JSON.stringify({
      enabled: true,
      inactivity: { enabled: true, hours: 12 },
      dailyCap: 5,
      minCooldownMinutes: 120,
      quietHours: { enabled: true, startStr: '23:30', endStr: '08:00' },
      schemaVersion: 1,
    })
  );
  const migrated = loadProactiveSettings();
  assert.equal(migrated.inactivity.hours, 3);
  assert.equal(migrated.dailyCap, 5);
  assert.equal(migrated.minCooldownMinutes, 45);
  assert.equal(migrated.quietHours.enabled, false);
  assert.equal(migrated.schemaVersion, 4);
});

// ---------------- Module 06: Self-Block Prevention & Upgrade Migration ----------------
test('M06-01 AI_INFERRED pause does NOT self-block in canSendAfterGeneration', () => {
  memStore.set(
    PROACTIVE_SETTINGS_KEY,
    JSON.stringify({
      ...DEFAULT_PROACTIVE_SETTINGS,
      quietHours: { enabled: false, startStr: '23:30', endStr: '08:00' },
    })
  );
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

// ---------------- 10-Module Refactor: 24 Acceptance Scenarios ----------------
const { resolveTextGenerationConfig } = await import('../src/lib/apiCapabilities');
const { resolveCharacterIdentityMode, buildIdentityModeHeader } = await import(
  '../src/lib/characterIdentity'
);
const {
  resolveCharacterTimeConfig,
  resolveEffectiveCharacterNow,
  formatMessageTimestampForPrompt,
  buildTimePerceptionPromptBlock,
} = await import('../src/lib/characterTimePerception');
const { resolveCharacterReplyMode, applyCharacterReplyMode } = await import(
  '../src/lib/wechatMultiBubble'
);
const {
  validateAndNormalizeProactiveResponse,
  describeInterventionOutcome,
} = await import('../src/lib/proactive/proactiveSchema');
const {
  quietTopicTerms, mentionsQuietTopic,
  upsertOngoingTopic,
  getActiveOngoingTopics,
  isTopicClosedOrSuppressed,
  updateOngoingTopicsFromUserMessage,
  correlateMultiEventTopics,
  selectReviewCandidates,
  recordTopicFeedback,
  evaluateTopicRestraint,
  expireStaleTopics,
} = await import('../src/lib/proactive/ongoingTopicsStore');
const { buildProactiveMemoryContext } = await import('../src/lib/UnifiedMemoryRetriever');
const { parseUnifiedChatResponse } = await import('../src/lib/aiReply/turnMetaHelpers');

test('S01-S02 life signals require explicit unlocked=true and never infer wake-up from brief locked screen-on', () => {
  const locked = detectLifeSignals(
    {
      nowMs: NOW,
      screenOn: true,
      unlocked: false,
      lastLockAt: NOW - 8 * HOUR,
      lastScreenOnAt: NOW - 10000,
    },
    {}
  );
  assert.equal(locked.some((e) => e.type === 'possible_wake_up' || e.type === 'sleep_reeval'), false);

  const unavailable = detectLifeSignals({ nowMs: NOW, continuousActiveMinutes: 60 }, {});
  assert.equal(unavailable.some((e) => e.type === 'possible_wake_up' || e.type === 'sleep_reeval'), false);
});

test('S03 leisure_session_long fires after >=30m unlocked social/video/game session', () => {
  const events = detectLifeSignals(
    {
      nowMs: NOW,
      unlocked: true,
      currentAppPackage: 'com.example.video',
      currentAppCategory: 'video',
      currentAppDurationMinutes: 45,
      continuousActiveMinutes: 45,
    },
    {}
  );
  assert.ok(events.some((e) => e.type === 'leisure_session_long'));
});

test('S04-S05 all 7 casual phrases do NOT trigger DND; explicit 2h DND matches USER_EXPLICIT', () => {
  const banned = [
    '我今天上班',
    '我明天要工作',
    '我昨天睡了八个小时',
    '我准备吃饭',
    '我好困',
    '我可能一会儿去睡觉',
    '你怎么还没有睡觉？',
  ];
  for (const phrase of banned) {
    const r = parseUserBusyPauseIntent(phrase, NOW);
    assert.equal(r.matched, false, `Casual phrase must NOT trigger DND: ${phrase}`);
  }
  const explicit = parseUserBusyPauseIntent('两小时内不要打扰我', NOW);
  assert.equal(explicit.matched, true);
  assert.equal(explicit.category, 'explicit_time');
  assert.ok(explicit.pauseUntilMs && explicit.pauseUntilMs >= NOW + 115 * 60000);
});

test('S06-S07 WAIT/SKIP/REVIEW_LATER/CLOSE never persist future messages or followUpPlan', () => {
  for (const rawAction of ['WAIT', 'SKIP', 'REVIEW_LATER', 'CLOSE', 'cancel', 'defer']) {
    const res = validateAndNormalizeProactiveResponse(
      {
        action: rawAction,
        messages: ['不应保存的未来消息'],
        followUpPlan: [{ stepId: 'f1', delayMinutes: 15, messages: ['不应存在'] }],
      },
      NOW
    );
    assert.equal(res.valid, true, `Action ${rawAction} should validate`);
    assert.deepEqual(res.data?.messages, [], `${rawAction} must strip messages`);
    assert.deepEqual(res.data?.followUpPlan, [], `${rawAction} must strip followUpPlan`);
  }
  const skipOutcome = describeInterventionOutcome('skip');
  assert.equal(skipOutcome.closesTopic, false);
  assert.equal(skipOutcome.keepsTopicForReview, true);
  const reviewOutcome = describeInterventionOutcome('review_later');
  assert.equal(reviewOutcome.keepsTopicForReview, true);
  assert.equal(reviewOutcome.closesEpisode, false);
  const parsedTurn = parseUnifiedChatResponse(
    JSON.stringify({
      messages: ['好的'],
      pauseDecision: { action: 'PAUSE', durationMinutes: 99999, reason: 'test' },
    })
  );
  assert.ok(parsedTurn.pauseDecision && parsedTurn.pauseDecision.durationMinutes <= 1440);
});

test('S08-S09 unified API config honors character override -> textApiConfig -> global apiConfig', () => {
  const globalCfg = resolveTextGenerationConfig({
    providerType: 'openai_compatible',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test-placeholder',
    model: 'global-model',
    temperature: 0.7,
    maxTokens: 1024,
  });
  assert.equal(globalCfg.model, 'global-model');
  assert.equal(globalCfg.temperature, 0.7);
  assert.equal(globalCfg.maxTokens, 1024);

  const nestedCfg = resolveTextGenerationConfig(
    {
      textApiConfig: {
        providerType: 'openai_compatible',
        baseUrl: 'https://nested.example.com/v1',
        apiKey: 'sk-nested-placeholder',
        model: 'nested-model',
        temperature: 0.5,
        maxTokens: 512,
      },
      model: 'flat-model',
    } as any,
    { modelName: 'char-model', temperature: 0.3, maxTokens: 2048 }
  );
  assert.equal(nestedCfg.model, 'char-model');
  assert.equal(nestedCfg.temperature, 0.3);
  assert.equal(nestedCfg.maxTokens, 2048);
  assert.equal(nestedCfg.baseUrl, 'https://nested.example.com/v1');
});

test('S10-S11 identityMode separates native_ai from roleplay without leaking human-body claims', () => {
  assert.equal(resolveCharacterIdentityMode({ persona: '' }), 'native_ai');
  assert.equal(resolveCharacterIdentityMode({ persona: '高校教师' }), 'roleplay');
  assert.equal(resolveCharacterIdentityMode({ identityMode: 'native_ai', persona: '高校教师' }), 'native_ai');

  const nativeHeader = buildIdentityModeHeader({
    mode: 'native_ai',
    name: '小助手',
    personality: '温和理性',
    context: 'chat',
  });
  assert.ok(nativeHeader.includes('原生AI') && nativeHeader.includes('不要假装自己是真人'));

  const rpHeader = buildIdentityModeHeader({
    mode: 'roleplay',
    name: '林夏',
    persona: '建筑设计师',
    context: 'chat',
  });
  assert.ok(rpHeader.includes('林夏') && rpHeader.includes('建筑设计师'));
});

test('S12-S15 time perception modes (realtime / custom / disabled) and dual timestamps stay isolated', () => {
  const realChar = { timeConfig: { timeMode: 'realtime' as const } };
  const disabledChar = { timeConfig: { timeMode: 'disabled' as const } };
  const customBase = new Date(2030, 0, 5, 20, 0, 0).getTime();
  const customChar = {
    timeConfig: {
      timeMode: 'custom' as const,
      virtualDateTimeMs: customBase,
      virtualAnchorRealMs: NOW,
      autoFlow: true,
      flowRate: 2,
      paused: false,
    },
  };

  assert.equal(resolveCharacterTimeConfig(realChar).timeMode, 'realtime');
  assert.equal(resolveEffectiveCharacterNow(disabledChar, NOW).effectiveNowMs, null);
  assert.equal(formatMessageTimestampForPrompt({ timestamp: NOW }, disabledChar), '');
  const effCustom = resolveEffectiveCharacterNow(customChar, NOW + HOUR);
  assert.equal(effCustom.isVirtual, true);
  assert.equal(effCustom.effectiveNowMs, customBase + 2 * HOUR);

  const disabledBlock = buildTimePerceptionPromptBlock({ character: disabledChar, realNowMs: NOW });
  assert.ok(disabledBlock.includes('已关闭'));
  const customBlock = buildTimePerceptionPromptBlock({ character: customChar, realNowMs: NOW });
  assert.ok(customBlock.includes('2030-01-05'));
});

test('S16-S17 per-character replyMode (split vs whole) isolates characters from global setting', () => {
  const charWhole = { replySettings: { replyMode: 'whole' as const } };
  const charSplit = { replySettings: { replyMode: 'split' as const } };
  const sample = '第一句话！第二句话。第三句话？';

  assert.equal(resolveCharacterReplyMode(charWhole, true), 'whole');
  assert.equal(resolveCharacterReplyMode(charSplit, false), 'split');

  const wholeOut = applyCharacterReplyMode([sample], sample, charWhole, {
    maxBubbles: 4,
    globalFallbackEnabled: true,
  });
  assert.equal(wholeOut.length, 1);
  assert.equal(wholeOut[0], sample);

  const splitOut = applyCharacterReplyMode([sample], sample, charSplit, {
    maxBubbles: 4,
    globalFallbackEnabled: false,
  });
  assert.ok(splitOut.length >= 2, `Expected split bubbles >= 2, got ${JSON.stringify(splitOut)}`);
});

test('S18-S19 buildProactiveMemoryContext strictly respects context_care=DENY', async () => {
  const denied = await buildProactiveMemoryContext({
    character: { id: 'char_p', name: '测试', memories: ['秘密记忆'] } as any,
    triggerSummary: '秘密',
    contextCareAllowed: false,
  });
  assert.equal(denied.hitCount, 0);
  assert.deepEqual(denied.sources, []);
  assert.ok(denied.formattedPromptBlock.includes('屏蔽'));
});

test('Deferred purchases stay quiet until the user explicitly reopens them', () => {
  const history = [
    { sender: 'ai', text: '还在看电竞椅吗？' },
    { sender: 'user', text: '暂时不需要，后续再买的话再问你。' },
    { sender: 'ai', text: '现在想买电竞椅吗？' },
    { sender: 'user', text: '晚安' },
  ];
  const quiet = quietTopicTerms('hold', history);
  assert.ok(mentionsQuietTopic(quiet, '山雨，还在看电竞椅吗？'));
  assert.ok(!mentionsQuietTopic(quiet, '早呀，昨晚睡得怎么样？'));
  assert.deepEqual(quietTopicTerms('hold', [...history, { sender: 'user', text: '现在想买电竞椅了' }]), []);
  const item = { characterId: 'hold', title: '电竞椅', sourceType: 'life_event' as const };
  upsertOngoingTopic(item);
  updateOngoingTopicsFromUserMessage('hold', 'a', '电竞椅暂时不买');
  assert.equal(upsertOngoingTopic({...item, status:'active'}).status, 'paused');
  updateOngoingTopicsFromUserMessage('hold', 'b', '昨天提到过电竞椅');
  assert.ok(isTopicClosedOrSuppressed('hold', '电竞椅'));
  assert.deepEqual(quietTopicTerms('other', []), []);
  updateOngoingTopicsFromUserMessage('hold', 'c', '现在想买电竞椅了');
  assert.ok(!isTopicClosedOrSuppressed('hold', '电竞椅'));
});

test('S20-S24 OngoingTopic completion, TTL expiry, multi-event correlation, single-unreplied restraint, and reactivation', () => {
  const t1 = upsertOngoingTopic({
    characterId: 'char_t',
    title: '周五项目汇报PPT',
    summary: '准备周五项目汇报的PPT',
    sourceType: 'chat',
    priority: 'high',
    nowMs: NOW,
  });
  const t2 = upsertOngoingTopic({
    characterId: 'char_t',
    title: '项目汇报演讲稿',
    summary: '修改项目汇报演讲稿',
    sourceType: 'life_event',
    priority: 'medium',
    nowMs: NOW,
  });
  const tOld = upsertOngoingTopic({
    characterId: 'char_t',
    title: '旧提醒',
    summary: '上周过期的提醒',
    sourceType: 'followup_item',
    expiresAt: NOW - 1000,
    nowMs: NOW - HOUR,
  });

  // Other character isolation
  assert.equal(getActiveOngoingTopics('char_other', NOW).length, 0);

  // Expiry
  const expiredCount = expireStaleTopics('char_t', NOW);
  assert.equal(expiredCount, 1);
  assert.equal(isTopicClosedOrSuppressed('char_t', tOld.topicId, NOW), true);

  // Multi-event correlation
  const corr = correlateMultiEventTopics(getActiveOngoingTopics('char_t', NOW));
  assert.ok(corr.length >= 1, 'Expected correlated topics on shared keywords');

  // Single unreplied greeting / prompt does NOT suppress topic or character (Scenario 21)
  recordTopicFeedback('char_t', t1.topicId, { prompted: true, ignored: true, nowMs: NOW });
  assert.equal(evaluateTopicRestraint('char_t', t1.topicId).restrained, false);

  // Repeated ignoring lowers ONLY that topic
  recordTopicFeedback('char_t', t1.topicId, { prompted: true, ignored: true, nowMs: NOW + 1000 });
  assert.equal(evaluateTopicRestraint('char_t', t1.topicId).restrained, true);
  assert.equal(evaluateTopicRestraint('char_t', t2.topicId).restrained, false);

  // Dormant returns [] review candidates (0 extra model calls)
  assert.equal(selectReviewCandidates('char_t', NOW, { isDormant: true }).length, 0);

  // User re-mention reactivates suppressed topic
  const react = updateOngoingTopicsFromUserMessage('char_t', 'u_1', '关于周五项目汇报PPT我想再改改', NOW + 2000);
  assert.ok(react.reactivated.includes(t1.topicId));
  assert.equal(evaluateTopicRestraint('char_t', t1.topicId).restrained, false);

  // User completion closes topic & stops follow-up (Scenario 20)
  const done = updateOngoingTopicsFromUserMessage('char_t', 'u_2', '周五项目汇报PPT已经做完了', NOW + 3000);
  assert.ok(done.completed.includes(t1.topicId));
  assert.equal(isTopicClosedOrSuppressed('char_t', t1.topicId, NOW + 4000), true);
  assert.equal(evaluateTopicRestraint('char_t', t1.topicId).restrained, true);
});

// ---------------- #217 Regression Suite (R01–R08) ----------------
import fs from 'node:fs';
import path from 'node:path';

test('R01 settleActiveEpisodeByUserMessage casual free intent clears ONLY active char AI_INFERRED pause', () => {
  applyAiTemporaryPause(120, 'A忙碌', NOW, { sourceAiId: 'char_a', category: 'ai_inferred' });
  applyAiTemporaryPause(120, 'B忙碌', NOW, { sourceAiId: 'char_b', category: 'ai_inferred' });
  settleActiveEpisodeByUserMessage('char_a', 'u_free_1', NOW + 1000, '我忙完了');
  assert.equal(getActiveProactivePauseState(NOW + 2000, 'char_a'), null, 'char_a pause should be cleared');
  const bPause = getActiveProactivePauseState(NOW + 2000, 'char_b');
  assert.ok(bPause && bPause.source === 'AI_INFERRED', 'char_b pause MUST remain active');

  // Repeat with "不忙了" and "睡醒了" while global USER_EXPLICIT is active
  applyAiTemporaryPause(120, 'A睡了', NOW + 3000, { sourceAiId: 'char_a', category: 'ai_inferred' });
  applyUserTemporaryPause(NOW + 3 * HOUR, '两小时勿扰', NOW + 3000, {
    category: 'explicit_time',
    source: 'USER_EXPLICIT',
  });
  settleActiveEpisodeByUserMessage('char_a', 'u_free_2', NOW + 4000, '睡醒了');
  const globalAfterCasual = getActiveProactivePauseState(NOW + 5000, 'char_b');
  assert.ok(
    globalAfterCasual && globalAfterCasual.source === 'USER_EXPLICIT',
    'Casual "睡醒了" must NOT wipe global USER_EXPLICIT pause'
  );
});

test('R02 settleActiveEpisodeByUserMessage explicit global cancel clears USER_EXPLICIT but protects USER_MANUAL', () => {
  applyAiTemporaryPause(120, 'B忙碌', NOW, { sourceAiId: 'char_b', category: 'ai_inferred' });
  applyUserTemporaryPause(NOW + 2 * HOUR, '明确勿扰', NOW, {
    category: 'explicit_time',
    source: 'USER_EXPLICIT',
  });
  settleActiveEpisodeByUserMessage('char_a', 'u_global_1', NOW + 1000, '解除免打扰');
  assert.equal(getActiveProactivePauseState(NOW + 2000, 'char_b'), null);

  applyUserTemporaryPause(NOW + 2 * HOUR, '手动暂停', NOW + 3000, {
    category: 'manual',
    source: 'USER_MANUAL',
  });
  settleActiveEpisodeByUserMessage('char_a', 'u_global_2', NOW + 4000, '解除免打扰');
  const stillManual = getActiveProactivePauseState(NOW + 5000, 'char_a');
  assert.ok(stillManual && stillManual.source === 'USER_MANUAL', 'USER_MANUAL must remain protected');
});

test('R03 isExplicitGlobalFreeIntent distinguishes global commands from casual chat', () => {
  assert.equal(isExplicitGlobalFreeIntent('解除免打扰'), true);
  assert.equal(isExplicitGlobalFreeIntent('取消免打扰'), true);
  assert.equal(isExplicitGlobalFreeIntent('恢复主动消息'), true);
  assert.equal(isExplicitGlobalFreeIntent('我忙完了'), false);
  assert.equal(isExplicitGlobalFreeIntent('不忙了'), false);
  assert.equal(isExplicitGlobalFreeIntent('别解除免打扰'), false);
  assert.equal(isExplicitGlobalFreeIntent('解除免打扰吗？'), false);
});

test('R04 validateAndNormalizeProactiveResponse NEVER stores pre-generated followUpPlan even on action=send', () => {
  const res = validateAndNormalizeProactiveResponse(
    {
      action: 'send',
      messages: ['你好呀'],
      followUpPlan: [{ stepId: 'f1', delayMinutes: 15, messages: ['预生成追问不应保存'] }],
      followUpAt: NOW + 2 * HOUR,
    },
    NOW
  );
  assert.equal(res.valid, true);
  assert.deepEqual(res.data?.followUpPlan, [], 'followUpPlan MUST be empty');
  assert.equal(res.data?.followUpAt, NOW + 2 * HOUR, 'followUpAt metadata MUST be kept');
  assert.equal(res.data?.eventStatus, 'waiting_for_user');
});

test('R05 validateAndNormalizeProactiveResponse handles uppercase & lowercase 5 modes consistently', () => {
  for (const m of ['SEND', 'WAIT', 'SKIP', 'CLOSE', 'REVIEW_LATER', 'defer', 'cancel']) {
    const isSend = m === 'SEND';
    const res = validateAndNormalizeProactiveResponse(
      {
        action: m,
        messages: isSend ? ['ok'] : ['should drop'],
      },
      NOW
    );
    assert.equal(res.valid, true, `Mode ${m} must validate`);
    assert.equal(res.data?.messages.length, isSend ? 1 : 0);
  }
});

test('R06 multi-message burst timestamps & custom paused / disabled redaction', () => {
  const realChar = { timeConfig: { timeMode: 'realtime' as const } };
  const t1 = new Date(2026, 11, 24, 8, 0, 0).getTime();
  const t2 = new Date(2026, 11, 24, 8, 15, 0).getTime();
  const p1 = formatMessageTimestampForPrompt({ sentAt: t1 }, realChar);
  const p2 = formatMessageTimestampForPrompt({ sentAt: t2 }, realChar);
  assert.ok(p1.includes('08:00:00') && p2.includes('08:15:00'), 'Each burst message keeps its original time');

  const customPaused = {
    timeConfig: {
      timeMode: 'custom' as const,
      virtualDateTimeMs: t1,
      virtualAnchorRealMs: NOW,
      autoFlow: true,
      flowRate: 60,
      paused: true,
    },
  };
  assert.equal(resolveEffectiveCharacterNow(customPaused, NOW + HOUR).effectiveNowMs, t1);

  const disabledChar = { timeConfig: { timeMode: 'disabled' as const } };
  assert.equal(formatMessageTimestampForPrompt({ sentAt: t1, timestamp: t2 }, disabledChar), '');
});

test('R07 Android Java source guard: #217 compile errors fixed & default-deny app sensing & sleep re-eval', () => {
  const execJava = fs.readFileSync(
    path.resolve('android/app/src/main/java/com/aistudio/aiphone/proactive/ProactiveNativeExecutor.java'),
    'utf8'
  );
  const storeJava = fs.readFileSync(
    path.resolve('android/app/src/main/java/com/aistudio/aiphone/proactive/ProactiveBackgroundStore.java'),
    'utf8'
  );

  // Compile fix declarations exist
  assert.ok(execJava.includes('JSONObject aiAppAwarenessPermissions = snapshot.optJSONObject("aiAppAwarenessPermissions");'));
  assert.ok(execJava.includes('JSONObject deviceLifeState = ProactiveBackgroundStore.getDeviceLifeState(context, now);'));

  // No premature clear inside runBackgroundInspection gate block
  const gateSlice = execJava.slice(
    execJava.indexOf('boolean canReevalAiSleepPause ='),
    execJava.indexOf('String blockReason = null;')
  );
  assert.equal(gateSlice.includes('clearCharacterAiInferredPause'), false);

  // replyMode whole support & 5 modes parser & no pre-generated followUpPlan prompt
  assert.ok(execJava.includes('"whole".equalsIgnoreCase(replyMode)'));
  assert.ok(execJava.includes('"review_later".equals(rawAction)'));
  assert.ok(execJava.includes('"skip".equals(rawAction)'));
  assert.equal(execJava.includes('请一次性在 followUpPlan 中生成'), false);

  // On-demand retrieval & ongoing topic native updates wired
  assert.ok(execJava.includes('searchMemoryIndexForCharacter('));
  assert.ok(execJava.includes('updateNativeOngoingTopic('));

  // Default DENY on empty monitored list & live re-check on read
  assert.ok(storeJava.includes('allowSet == null || allowSet.isEmpty() || !allowSet.contains(pkg)'));
  assert.ok(storeJava.includes('out.put("appDetailAllowed", globalAppDetailPermitted);'));
  assert.ok(storeJava.includes('canSensePackageDetail(context, curPkg)'));
});

test('R08 Server source guard: dual burst timestamps & no pre-generated followUpPlan bodies', () => {
  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.ok(serverSrc.includes('burstUserItems'));
  assert.ok(serverSrc.includes('const followUpPlan: any[] = [];'));
  assert.equal(serverSrc.includes('一次性生成 followUpPlan'), false);
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
