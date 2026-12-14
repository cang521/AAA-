// Run with Playwright available and a local Chromium. No real user profile, API or hardware.
import { build } from 'esbuild';
import assert from 'node:assert/strict';
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const output = await build({
  stdin: {
    contents: `
import React from 'react';
import {createRoot} from 'react-dom/client';
import {RealtimeExecutionStatusCapsule,ExecutionDetails,TriggerDetails} from './src/components/agent/RealtimeExecutionStatusCapsule';
export * from './src/lib/agent/ChatMessageBridge';
export function display(view,data){
  const node=document.createElement('div');document.body.appendChild(node);
  createRoot(node).render(React.createElement({live:RealtimeExecutionStatusCapsule,details:ExecutionDetails,trigger:TriggerDetails}[view],data));
}
export * from './src/lib/UnifiedMemoryRetriever';
export * from './src/lib/agent/AiCapabilityGuard';
export * from './src/lib/chatDb';
export * from './src/lib/chatArchiveDb';
export * from './src/lib/agent/ToolRegistry';
export * from './src/lib/offline/OfflineSessionDb';
export * from './src/lib/aiMemoryVaultDb';
export * from './src/lib/aiReply/AiReplyExecutor';
export * from './src/lib/storage';
`,
    resolveDir: process.cwd(),
  },
  globalName: 'agentTest',
  format: 'iife',
  platform: 'browser',
  loader: { '.css': 'empty' },
  bundle: true,
  write: false,
  define: { 'import.meta.env': '{}' },
});
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || '/usr/bin/chromium' });
try {
  const page = await browser.newPage();
  const requests = [];
  let calls = [];
  page.on('pageerror', (e) => console.warn(e.message));
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/gemini/chat') {
      requests.push(route.request().postDataJSON());
      const readCall = calls.shift();
      return route.fulfill({
        json: {
          success: true,
          requestId: 'test' + requests.length,
          apiLog: { isRealTokens: true, totalTokens: 33 },
          readCall,
          messages: readCall ? [] : ['收到'],
          text: readCall ? '' : '收到',
          actions: [],
        },
      });
    }
    return route.fulfill({ contentType: 'text/html', body: '<body></body>' });
  });
  await page.goto('http://localhost/');
  const load = () => page.addScriptTag({ content: output.outputFiles[0].text });
  await load();
  await page.evaluate(async () => {
    const db = window.agentTest;
    db.saveCharacters([{ id: 'a', name: '甲', memories: [], maxSearchableMessages: 10000, persona: '测试' }]);
    localStorage.setItem(
      'phone_world_books',
      JSON.stringify([{ entries: [{ constant: true, content: '虚构世界' }] }]),
    );
    const messages = Array.from({ length: 10000 }, (_, i) => ({
      characterId: 'a',
      sender: 'user',
      text: '好',
      id: 'id' + i,
      timestamp: 100000 + i,
    }));
    Object.assign(messages[5000], { text: '生日礼物是手绘贺图', turnId: 'birthday' });
    messages[5004].turnId = 'birthday';
    Object.assign(messages[5050], { text: '戒指', sender: 'ai' });
    messages.push({ characterId: 'b', sender: 'user', text: '秘密口令', id: 'other', timestamp: 2 });
    await db.saveChatMessagesBulk(messages, { skipNotify: true, skipMetaReload: true });
    await db.performIncrementalArchive('a');
    for (let i = 0; i < 5; i++)
      await db.saveOfflineSession({
        id: 's' + i,
        characterId: 'a',
        status: 'saved',
        startedAt: i,
        eventSummary: i === 4 ? '山顶日出' : '散步',
        sceneSnapshot: {},
        stateHistory: [],
      });
    await db.importFileToAiMemory('a', new File(['一起寻找翡翠松鼠'], '经历.txt', { type: 'text/plain' }));
  });
  await page.reload();
  await load();
  const query = (userText, maxSearchableMessages = 10000) =>
    page.evaluate(
      async (p) =>
        window.agentTest.retrieveUnifiedMemories({
          ...p,
          excludeIds: new Set(),
          character: window.agentTest.loadCharacters().find((c) => c.id === 'a'),
        }),
      { userText, maxSearchableMessages },
    );
  assert.equal(
    await page.evaluate(
      () => window.agentTest.loadCharacters().find((c) => c.id === 'a').maxSearchableMessages,
    ),
    10000,
  );
  assert.equal(
    await page.evaluate(async () => {
      const a = window.agentTest;
      const normalized = a.validateReadCall({ name: 'history_search', from: '2026-01-01T00:00:00Z' });
      return (
        a.validateReadCall(normalized)?.from === Date.UTC(2026, 0, 1) &&
        (await a.chatMessageBridge.postProactiveMultiBubbleMessage('deleted', 'hello', 'test')).length === 0
      );
    }),
    true,
  );
  const found = await query('去年生日礼物是什么？');
  assert.equal(found.metrics.tier, 'VERIFIED');
  assert.ok(found.metrics.ids.includes('id5004') && found.metrics.ids.includes('id4998'));
  assert.equal(found.metrics.counts['归档'], 1);
  assert.equal((await query('生日礼物', 100)).metrics.matched, 0);
  assert.notEqual((await query('戒指')).metrics.tier, 'VERIFIED');
  assert.equal((await query('秘密口令')).metrics.tier, 'NOT_FOUND');
  assert.equal((await query('山顶日出')).metrics.counts['线下经历'], 1);
  assert.ok((await query('翡翠松鼠')).metrics.counts['专属文件'] > 0);
  console.log('PASS: 10000, restart, range, group, archive, AI-only, isolation, newest session, vault');
  const send = (text) =>
    page.evaluate(
      (combinedUserText) =>
        window.agentTest.executeAiReplyTask({
          id: 'task' + Date.now(),
          characterId: 'a',
          userMessages: [],
          combinedUserText,
          currentTurnMessageIds: [],
          createdAt: Date.now(),
        }),
      text,
    );
  await send('你好');
  assert.equal(requests.length, 1);
  assert.ok(requests[0].conversationHistory.length <= 100);
  calls = [
    { name: 'history_search', query: '找不到这个' },
    { name: 'history_search', query: '生日礼物' },
  ];
  await page.evaluate(() => window.agentTest.display('live', { id: 'a' }));
  const generating = send('那个礼物呢');
  await page.locator('[role=status]').waitFor({ timeout: 8000 });
  await generating;
  assert.equal(requests.length, 4);
  assert.match(requests[3].recalledMemoriesSummary, /手绘贺图/);
  assert.ok(!JSON.stringify(requests[3].conversationHistory).includes('runId'));
  await page.reload();
  await load();
  const detail = await page.evaluate(
    async () => (await window.agentTest.getRecentChatMessages('a', 1))[0].execution,
  );
  await page.evaluate((run) => window.agentTest.display('details', { run }), detail);
  await page.getByText('私聊请求总 Token 99').waitFor({ timeout: 5000 });
  assert.equal(detail.requests.length, 3);
  assert.equal(detail.steps.filter((s) => s.name === 'history_search').length, 2);
  assert.equal(detail.requests[0].total, 33);
  await page.evaluate(() => window.agentTest.deleteChatMessage('id5000', 'a'));
  assert.equal((await query('生日礼物')).metrics.matched, 0);
  await page.locator('summary').nth(1).click();
  await page.locator('.ice-link').first().click();
  await page.getByText('原始记录已删除').waitFor({ timeout: 5000 });
  await page.evaluate(async () => {
    const a = window.agentTest;
    await a.chatMessageBridge.postProactiveMultiBubbleMessage('a', '你好', 'test', {
      triggerType: 'weather_alert',
      notifySystem: false,
      skipTypingDelay: true,
      trace: { origin: '检查', decision: '测试', checks: ['条件'], requests: [] },
    });
    const [message] = await a.getRecentChatMessages('a', 1);
    a.display('trigger', { message, name: '甲' });
  });
  await page.getByText('事件 · 天气提醒').waitFor({ timeout: 5000 });
  console.log(
    'PASS: live capsule, persisted proactive metadata, trigger details, token sum, deleted source UI',
  );
  await page.evaluate(async () => {
    const d = window.agentTest;
    await d.saveChatMessagesBulk(
      ['主色是蓝色', '主色不是蓝色'].map((text, i) => ({
        id: 'color' + i,
        text,
        characterId: 'a',
        sender: 'user',
        timestamp: Date.now() + i,
      })),
    );
  });
  assert.equal((await query('主色')).metrics.tier, 'CONFLICTED');
  const n = requests.length;
  calls = ['芒果', '苹果', '橙子'].map((query) => ({ name: 'history_search', query }));
  await send('水果');
  assert.equal(requests.length, n + 4);
  assert.equal(requests.at(-1).allowAgentRead, false);
  await page.evaluate(() => window.agentTest.aiCapabilityGuard.setPaused(true));
  await send('你还记得吗？');
  assert.equal(requests.at(-1).allowAgentRead, false);
  assert.equal(requests.at(-1).recalledMemoriesSummary, '');
  assert.equal(requests.at(-1).includeMemoryExtraction, false);
  assert.equal(
    await page.evaluate(() =>
      window.agentTest.validateReadCall({ name: 'history_search', query: '秘密', characterId: 'b' }),
    ),
    null,
  );
  console.log('PASS: conflict, request cap, pause and foreign ID rejection');
  console.log('PASS: single chat, two queries, result returned, message-bound usage, reload and deletion');
} finally {
  await browser.close();
}
