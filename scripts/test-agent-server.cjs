const http = require('node:http'),
  { spawn } = require('node:child_process'),
  assert = require('node:assert/strict');
const proxy = http.createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(
    JSON.stringify({
      choices: [
        {
          message: {
            role: 'assistant',
            content: JSON.stringify({
              readTool: { name: 'history_search', query: '生日礼物' },
              messages: [],
            }),
          },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
    }),
  );
});
proxy.listen(38126, '127.0.0.1', async () => {
  const child = spawn(process.execPath, ['dist/server.cjs'], {
    env: { ...process.env, PORT: '38127', XIAOSHOUJI_EMBEDDED_NODE: '1', NODE_ENV: 'production' },
    stdio: 'inherit',
  });
  try {
    await new Promise((r) => setTimeout(r, 1500));
    for (const enabled of [true, false]) {
      const r = await fetch('http://127.0.0.1:38127/api/gemini/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          apiConfig: {
            apiKey: 'test',
            providerType: 'openai_compatible',
            apiProtocol: 'openai_compatible',
            model: 'test',
            baseUrl: 'http://127.0.0.1:38126/v1',
          },
          character: { id: 'test', name: 'abc', memories: [] },
          userMessage: '礼物',
          conversationHistory: [],
          structuredUnifiedReply: true,
          allowAgentRead: enabled,
          aiPermissionsPaused: !enabled,
        }),
      });
      const v = await r.json();
      console.log(r.status, v.readCall, v.apiLog?.totalTokens, v.errorMessage || v.error);
      assert.equal(v.apiLog?.totalTokens, 15);
      assert.equal(v.readCall?.name, enabled ? 'history_search' : undefined);
    }
  } finally {
    child.kill();
    proxy.close();
  }
});
