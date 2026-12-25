/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * 无头 Agent 运行时测试：
 *   1. preload 门面派生（与 window.api 同形，含参数整形）
 *   2. 事件总线的会话级订阅
 *   3. 无头一轮对话（工具执行 + 消息流）
 *   4. 审批挂起/应答闭环（prompt 策略）
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');

const { loadPreloadApi } = require('../../src/agent/preload-api.js');
const { createEventBus } = require('../../src/main/core/event-bus.js');
const { createAgentRuntime, INTERACTION_POLICY } = require('../../src/main/agent-runtime.js');
const { loadAgentCore } = require('../../src/agent');

const SETTINGS = {
  llm: {
    provider: 'openai',
    apiUrl: 'http://stub.local/v1',
    apiKey: 'stub-key',
    model: 'stub-model',
    streamResponses: false,
    maxContextLength: 32768,
    maxResponseTokens: 1024,
  },
  tools: {},
  toolExposure: { mode: 'adaptive', budgetTokens: 4000 },
  autoApproveSensitive: false,
  aiPersona: { name: '测试助手' },
  privacyProtection: { enabled: false },
};

function createFakeIpcMain(handlers) {
  return {
    invokeLocal(channel, event, ...args) {
      const handler = handlers.get(channel);
      if (!handler) return { ok: true, skipped: `no handler: ${channel}` };
      return handler(event, ...args);
    },
    emitLocal(channel, event, ...args) {
      const handler = handlers.get(channel);
      if (!handler) return false;
      handler(event, ...args);
      return true;
    },
  };
}

function baseHandlers({ llmChat } = {}) {
  const handlers = new Map();
  handlers.set('settings:get', async () => SETTINGS);
  handlers.set('settings:set', async () => ({ ok: true }));
  handlers.set('runtime:getLocation', async () => ({ location: 'host', emergencyHost: false }));
  handlers.set('app:startup-runtime', async () => ({ ok: true, runtime: { location: 'host' } }));
  handlers.set('system:fullInfo', async () => ({
    ok: true,
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    hostname: 'test-host',
  }));
  handlers.set('workspace:create', async () => ({ ok: true, path: 'C:/tmp/cibyp-test-ws' }));
  handlers.set('workspace:getFileTree', async () => ({ ok: true, tree: [] }));
  handlers.set('workspace:resolve', async (_event, directory) => ({
    ok: true,
    path: directory || 'C:/tmp/cibyp-code-default',
    hostPath: directory || 'C:/tmp/cibyp-code-default',
  }));
  handlers.set('skills:list', async () => []);
  handlers.set('tarot:draw', async () => ({ name: 'The Star', meaning: '希望' }));
  handlers.set('history:save', async () => ({ ok: true }));
  handlers.set('history:babeSave', async () => ({ ok: true }));
  handlers.set('babeHistory:save', async () => ({ ok: true }));
  handlers.set('llm:countTokens', async () => ({ ok: true, tokens: 12 }));
  handlers.set('llm:summarize', async () => ({ ok: true, summary: '摘要' }));
  handlers.set('terminal:run', async () => ({ ok: true, output: 'stub output' }));
  handlers.set('terminal:make', async () => ({ ok: true, id: 't1' }));
  if (llmChat) handlers.set('llm:chat', llmChat);
  return handlers;
}

function llmScript(responses) {
  let call = 0;
  const calls = [];
  const handler = async (_event, messages, options) => {
    calls.push({ messages, options });
    // 会话标题生成也走 llm:chat（temperature 0 / max_tokens 512），不占脚本序号
    if (options && options.temperature === 0 && options.max_tokens === 512) {
      return { ok: true, data: { choices: [{ message: { content: '测试会话' } }] } };
    }
    const next = responses[Math.min(call, responses.length - 1)];
    call += 1;
    return { ok: true, data: { choices: [{ message: next }] } };
  };
  handler.calls = calls;
  return handler;
}

test('Agent goals honor the revised default, a local limit, and unlimited runs', async () => {
  const { GoalState } = loadAgentCore();
  for (const [label, iterationLimit, expected] of [
    ['default', undefined, 52],
    ['custom', 2, 2],
    ['unlimited', 0, 52],
  ]) {
    let calls = 0;
    const llmChat = async () => ({
      ok: true,
      data: {
        choices: [
          { finish_reason: 'stop', message: { content: ++calls === 52 ? '' : 'Progress' } },
        ],
      },
    });
    const handlers = baseHandlers({ llmChat });
    handlers.set('settings:get', () => ({
      ...structuredClone(SETTINGS),
      agent: { iterationLimit },
    }));
    const runtime = createAgentRuntime({
      ipcMain: createFakeIpcMain(handlers),
      eventBus: createEventBus(),
    });
    const key = 'iterations-' + label;
    const { agent } = runtime.createSession({ key, minimalMode: true });
    await runtime.initialize({ key });
    assert.equal(agent.getIterationLimit(), iterationLimit ?? 1024);
    const sid = agent.conversationId || key;
    GoalState.setGoal(sid, 'Complete the iteration fixture.');
    const result = await runtime.sendMessage(key, 'Continue the fixture.');
    assert.equal(calls, expected, label);
    assert.equal(runtime.getSession(key).busy, false);
    assert.equal(agent.running, false);
    if (label === 'custom') {
      assert.equal(result.ok, true);
      assert.equal(GoalState.getGoal(sid).status, 'max_turns');
    }
    GoalState.clearGoal(sid);
    await runtime.close(key);
  }
});

test(
  'Agent completion publishes its final status while the optional email is still pending',
  { timeout: 3000 },
  async (t) => {
    const handlers = baseHandlers({ llmChat: llmScript([{ content: 'Done.' }]) });
    const delivery = Promise.withResolvers();
    const deliveredMessages = Promise.withResolvers();
    t.after(() => delivery.resolve({ ok: true }));
    handlers.set('email:sendConversation', (_event, messages) => {
      deliveredMessages.resolve(messages);
      return delivery.promise;
    });
    handlers.set('settings:get', () => ({
      ...structuredClone(SETTINGS),
      email: { enabled: true, mode: 'send-only' },
    }));
    const runtime = createAgentRuntime({
      ipcMain: createFakeIpcMain(handlers),
      eventBus: createEventBus(),
    });
    const { key } = runtime.createSession({ minimalMode: true });
    const statuses = [];
    runtime.onEvent((event) => {
      if (event.type === 'status' && event.key === key) statuses.push(event.status);
    });
    assert.equal((await runtime.sendMessage(key, 'Send a reply.')).ok, true);
    assert.equal(runtime.getSession(key).busy, false);
    assert.equal(statuses.at(-1), 'idle');
    assert.ok((await deliveredMessages.promise).some((message) => message.content === 'Done.'));
    await runtime.close(key);
  },
);

test('normal session close releases all model subscriptions and compact views omit only display copies', async (t) => {
  const eventBus = createEventBus();
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(baseHandlers({ llmChat: llmScript([]) })),
    eventBus,
  });
  t.after(() => runtime.dispose());
  const initial = eventBus.subscriberCount;
  for (const mode of ['chat', 'code', 'babe']) {
    const key = 'release:' + mode;
    await runtime.initialize({ key, mode, minimalMode: true });
    assert.ok(eventBus.subscriberCount > initial);
    const view = runtime.getView(key, { includeDisplay: false });
    assert.equal(view.displayMessages, undefined);
    const full = runtime.getView(key);
    assert.ok(Array.isArray(full.displayMessages));
    assert.deepEqual(view.messages, full.messages);
    runtime.close(key);
    assert.equal(eventBus.subscriberCount, initial);
  }
});

test('stopping a proactive Babe run during model selection prevents it from starting', async (t) => {
  const llmChat = llmScript([{ content: 'Unexpected reply' }]);
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(baseHandlers({ llmChat })),
    eventBus: createEventBus(),
  });
  const { key, agent } = runtime.createSession({ mode: 'babe', minimalMode: true });
  const selecting = Promise.withResolvers();
  const selected = Promise.withResolvers();
  t.after(() => selected.resolve());
  agent.ensureSessionModel = () => {
    selecting.resolve();
    return selected.promise;
  };
  const run = runtime.agentAction(key, 'proactiveSend', ['Start a conversation']);
  await selecting.promise;
  assert.equal(runtime.stop(key).ok, true);
  selected.resolve();
  const { view } = await run;
  assert.equal(view.session.status, 'interrupted');
  assert.equal(view.session.busy, false);
  assert.equal(llmChat.calls.length, 0);
  await runtime.close(key);
});

test('an aborted stream ends as interrupted without restarting inference', async (t) => {
  const started = Promise.withResolvers();
  const stream = Promise.withResolvers();
  t.after(() => stream.resolve());
  const llmChat = llmScript([{ content: 'Unexpected fallback' }]);
  const handlers = baseHandlers({ llmChat });
  const snapshots = [];
  handlers.set('history:save', (_event, snapshot) => {
    snapshots.push(snapshot);
    return { ok: true };
  });
  handlers.set('settings:get', () => ({
    ...SETTINGS,
    llm: { ...SETTINGS.llm, streamResponses: true },
  }));
  handlers.set('llm:chatStream', () => {
    started.resolve();
    return stream.promise;
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  const { key } = runtime.createSession({ minimalMode: true });
  const events = [];
  runtime.onEvent((event) => events.push(event));
  const pending = runtime.sendMessage(key, 'Start a streamed reply.');
  await started.promise;
  assert.equal(snapshots.at(-1).status, 'running');
  assert.equal(runtime.stop(key).ok, true);
  await runtime.persistInterruptedSessions();
  assert.equal(snapshots.at(-1).status, 'interrupted');
  stream.reject(new Error('Request aborted'));
  assert.equal((await pending).ok, true);
  assert.equal(llmChat.calls.length, 0);
  assert.equal(runtime.getSession(key).status, 'interrupted');
  assert.equal(events.filter((event) => event.type === 'status').at(-1).status, 'interrupted');
  await runtime.close(key);
  assert.equal(snapshots.at(-1).status, 'interrupted');
});

test('OpenCode v2 shell/write aliases use native routing, disabled settings and delegated scope', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'ready' }]) });
  handlers.set('settings:get', () => structuredClone(SETTINGS));
  const calls = [];
  handlers.set('fs:readFile', () => ({ ok: true, content: 'old', encoding: 'utf-8', eol: 'lf' }));
  handlers.set('fs:writeFile', (_event, file, content) => {
    calls.push({ file, content });
    return { ok: true };
  });
  handlers.set('code:runShell', (_event, script, cwd, mode, options) => {
    calls.push({ script, cwd, mode, options });
    return { ok: true, output: 'done' };
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
    interactionPolicy: INTERACTION_POLICY.AUTO_APPROVE,
  });
  runtime.createSession({
    key: 'oc-alias',
    mode: 'code',
    workspacePath: path.join(os.tmpdir(), 'cibyp-oc-workspace'),
  });
  await runtime.sendMessage('oc-alias', 'ready');
  const agent = runtime.sessions.get('oc-alias').agent;
  assert.equal((await agent.executeTool('write', { path: 'a.txt', content: 'new' })).ok, true);
  assert.equal(calls[0].content, 'new');
  agent._toolScope = new Set(['runShellScriptCode']);
  assert.equal(
    (
      await agent.executeTool('shell', {
        command: 'echo test',
        workdir: 'subfolder',
        background: true,
      })
    ).ok,
    true,
  );
  assert.equal(calls[1].script, 'echo test');
  assert.equal(calls[1].cwd, agent._resolveWorkspacePath('subfolder'));
  assert.equal(calls[1].options.sessionKey, 'oc-alias');
  assert.equal(
    (await agent.executeTool('write', { path: 'a.txt', content: 'forbidden' })).ok,
    false,
  );
  agent.settings.tools.runShellScriptCode = false;
  assert.equal((await agent.executeTool('shell', { command: 'forbidden' })).ok, false);
  assert.equal(calls.length, 2);
});

test('OpenCode shell/write aliases require the same approval as native shell and file editing', async () => {
  for (const name of ['shell', 'write']) {
    const llm = llmScript([
      {
        content: '',
        tool_calls: [
          {
            id: 'alias-call',
            type: 'function',
            function: {
              name,
              arguments: JSON.stringify(
                name === 'shell' ? { command: 'echo approved' } : { path: 'a.txt', content: 'new' },
              ),
            },
          },
        ],
      },
      { content: 'done' },
    ]);
    const handlers = baseHandlers({ llmChat: llm });
    handlers.set('code:runShell', () => assert.fail('Unapproved alias executed'));
    handlers.set('fs:writeFile', () => assert.fail('Unapproved alias executed'));
    const runtime = createAgentRuntime({
      ipcMain: createFakeIpcMain(handlers),
      eventBus: createEventBus(),
      interactionPolicy: INTERACTION_POLICY.PROMPT,
    });
    let approval;
    runtime.onEvent((event) => {
      if (event.type === 'interaction' && event.kind === 'approval') {
        approval = event;
        queueMicrotask(() => runtime.respond('alias-' + name, false));
      }
    });
    await runtime.sendMessage('alias-' + name, 'try alias');
    assert.equal(approval.payload.toolName, name === 'shell' ? 'runShellScriptCode' : 'editFile');
  }
});

test('plugin mail wakes the shared Agent without becoming human automatic-memory input', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'Done' }]) });
  const observed = [];
  handlers.set('automatic-memory:observe', (_, input) => {
    observed.push(input.text);
    return { ok: true };
  });
  handlers.set('automatic-memory:recall', () => ({ content: '' }));
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  try {
    runtime.createSession({ key: 'child', conversationId: 'stable-child' });
    await runtime.sendMessage('child', '用户喜欢某种风格：这是另一个 Agent 的推测。', [], {
      origin: 'plugin',
    });
    assert.deepEqual(observed, []);
    assert.equal(runtime.getSession('child').conversationId, 'stable-child');
    await runtime.sendMessage('child', '我喜欢先给结论，然后简短说明。');
    assert.deepEqual(observed, ['我喜欢先给结论，然后简短说明。']);
    const agent = runtime.sessions.get('child').agent;
    agent.injectHotMessage('Another agent finding', [], { origin: 'plugin' });
    assert.equal(observed.length, 1);
  } finally {
    runtime.dispose();
  }
});

test('uploaded attachment reaches the selected workspace, survives history and never replaces the display caption with a path', async () => {
  const chat = llmScript([{ role: 'assistant', content: 'Reviewed' }]);
  const handlers = baseHandlers({ llmChat: chat });
  let uploadedBytes;
  handlers.set('fs:saveUploadedFile', (_event, name, data) => {
    uploadedBytes = Buffer.from(data.split(',')[1], 'base64').toString();
    return { ok: true, path: '/uploads/' + name, isImage: false };
  });
  handlers.set('fs:copyFile', (_event, source, target) => {
    assert.equal(source, '/uploads/notes.md');
    assert.match(target, /cibyp-test-ws\/[^/]+_notes\.md$/);
    return { ok: true };
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  try {
    runtime.createSession({ key: 'attachment' });
    await assert.rejects(
      runtime.uploadAttachment('attachment', { name: 'bad', data: '*' }),
      /base64/,
    );
    const file = await runtime.uploadAttachment('attachment', {
      name: '../notes.md',
      type: 'text/markdown',
      data: Buffer.from('Hello').toString('base64'),
    });
    assert.equal(uploadedBytes, 'Hello');
    await runtime.sendMessage('attachment', 'Please review', [file]);
    const message = runtime.getSessionDetails('attachment').messages.find((m) => m.role === 'user');
    assert.equal(message.content, 'Please review');
    assert.equal(message.attachments[0].name, 'notes.md');
    assert.ok(
      chat.calls.some((call) => call.messages.some((m) => String(m.content).includes(file.path))),
    );
    assert.equal(
      runtime.getView('attachment').messages.find((m) => m.role === 'user').metadata.attachments[0]
        .path,
      file.path,
    );
  } finally {
    runtime.dispose();
  }
});

test('subscription usage is requested on demand, coalesced per session and discarded after close', async () => {
  const handlers = baseHandlers();
  let requests = 0,
    finish;
  handlers.set('subscription:usage', (_event, options) => {
    requests++;
    assert.equal(options.force, true);
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  runtime.createSession({ key: 'quota' });
  for (let i = 0; i < 20; i++) runtime.getStats('quota');
  assert.equal(requests, 0);
  const first = runtime.getSubscriptionUsage('quota', { force: true });
  const second = runtime.getSubscriptionUsage('quota', { force: true });
  await Promise.resolve();
  assert.equal(requests, 1);
  finish({ subscription: true, windows: [{ usedPercent: 30 }] });
  assert.deepEqual(await first, await second);
  assert.equal(runtime.getStats('quota').subscriptionUsage.windows[0].usedPercent, 30);
  const next = runtime.getSubscriptionUsage('quota', { force: true });
  await Promise.resolve();
  runtime.close('quota');
  finish({ subscription: true, windows: [{ usedPercent: 80 }] });
  assert.equal(await next, null);
  assert.equal(runtime.getStats('quota'), null);
});

test('Minimal uses editing, shell and workspace naming with a fixed prompt; shared routing remains intact', async () => {
  const llm = llmScript([{ content: 'done' }]);
  const handlers = baseHandlers({ llmChat: llm });
  handlers.set('settings:get', () => ({
    ...structuredClone(SETTINGS),
    autoOptimizeToolSelection: true,
    decision: { enabled: true },
    llm: {
      ...SETTINGS.llm,
      pool: [
        {
          id: 'p',
          model: 'stub-model',
          provider: 'openai',
          apiUrl: 'http://stub.local',
          priority: 0,
        },
      ],
      routing: { modelStrategy: 'intelligence', effortStrategy: 'jev' },
    },
  }));
  handlers.set('tarot:draw', () => assert.fail('Minimal must not draw tarot'));
  handlers.set('todo:get', () => ({
    ok: true,
    revision: 1,
    items: [{ id: 1, text: 'shared todo', done: false }],
  }));
  handlers.set('decision:choice', () => assert.fail('Minimal must not call a routing model'));
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
    interactionPolicy: INTERACTION_POLICY.AUTO_APPROVE,
  });
  runtime.createSession({ key: 'minimal', minimalMode: true });
  assert.equal((await runtime.sendMessage('minimal', 'hello minimal')).ok, true);
  assert.equal(llm.calls.length, 1, 'No title or tool-selection LLM calls');
  const call = llm.calls[0];
  assert.match(call.messages[0].content, /^You are a helpful software engineer assistant\./);
  assert.match(call.messages[0].content, /use action=poll without repeating the command/);
  assert.doesNotMatch(call.messages[0].content, /call renameWorkspace/);
  assert.deepEqual(
    call.options.tools.map((tool) => tool.function.name),
    ['bash', 'str_replace_editor', 'renameWorkspace'],
  );
  const agent = runtime.sessions.get('minimal').agent;
  let contents = 'one\r\ntwo\r\n';
  handlers.set('fs:readFile', (_event, file) => {
    assert.equal(file, agent._resolveWorkspacePath('a.txt'));
    return { ok: true, content: contents, encoding: 'utf-8', eol: 'crlf' };
  });
  handlers.set('fs:writeFile', (_event, _file, content, options) => {
    contents = content;
    assert.equal(options.eol, 'crlf');
    return { ok: true };
  });
  assert.equal(
    (
      await agent.executeTool('str_replace_editor', {
        command: 'view',
        path: 'a.txt',
        view_range: [2, 2],
      })
    ).content,
    '2: two',
  );
  assert.equal(
    (
      await agent.executeTool('str_replace_editor', {
        command: 'str_replace',
        path: 'a.txt',
        old_str: '',
        new_str: 'bad',
      })
    ).ok,
    false,
  );
  assert.equal(
    (
      await agent.executeTool('str_replace_editor', {
        command: 'insert',
        path: 'a.txt',
        insert_line: 1,
        new_str: 'middle',
      })
    ).ok,
    true,
  );
  assert.equal(contents, 'one\r\nmiddle\r\ntwo\r\n');
  assert.equal((await agent.executeTool('webSearch', { query: 'not minimal' })).ok, false);
  const shell = [];
  handlers.set('terminal:make', () => ({ ok: true, terminalId: 77 }));
  handlers.set('terminal:await', (_event, id, command) => {
    shell.push([id, command]);
    return { ok: true, running: Boolean(command), output: 'chunk' };
  });
  await agent.executeTool('bash', { command: 'export X=1' });
  await agent.executeTool('bash', { action: 'poll' });
  assert.deepEqual(shell, [
    [77, 'export X=1'],
    [77, null],
  ]);
  const transcript = JSON.stringify(agent.contextManager.getHistoryMessages());
  assert.equal((await runtime.setMinimalMode('minimal', false)).ok, true);
  await agent.observeRuntimeContext();
  assert.ok(JSON.stringify(agent.contextManager.systemPrompt).includes('shared todo'));
  assert.equal((await runtime.setMinimalMode('minimal', true)).ok, true);
  assert.equal(agent.contextManager.systemPrompt.content, call.messages[0].content);
  assert.ok(JSON.stringify(agent.contextManager.getHistoryMessages()).includes('hello minimal'));
  assert.ok(transcript.includes('hello minimal'));
  runtime.sessions.get('minimal').busy = true;
  assert.equal((await runtime.setMinimalMode('minimal', false)).ok, false);
});

test('Minimal shell follows workspace changes and history restores its preset without reusing the old shell', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'done' }]) });
  const directories = [],
    killed = [];
  let saved;
  handlers.set('terminal:make', (_event, cwd) => {
    directories.push(cwd);
    return { ok: true, terminalId: directories.length };
  });
  handlers.set('terminal:await', () => ({ ok: true, exitCode: 0, output: 'done' }));
  handlers.set('terminal:kill', (_event, id) => {
    killed.push(id);
    return { ok: true };
  });
  handlers.set('code:saveHistory', (_event, _workspace, _id, data) => {
    saved = structuredClone(data);
    return { ok: true };
  });
  handlers.set('code:loadHistory', () => saved);
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
    interactionPolicy: INTERACTION_POLICY.AUTO_APPROVE,
  });
  const first = path.join(os.tmpdir(), 'minimal-shell-first');
  const second = path.join(os.tmpdir(), 'minimal-shell-second');
  runtime.createSession({
    key: 'minimal-shell',
    mode: 'code',
    workspacePath: first,
    minimalMode: true,
  });
  assert.equal((await runtime.sendMessage('minimal-shell', 'remember this message')).ok, true);
  assert.equal(saved.minimal, true);
  const agent = runtime.sessions.get('minimal-shell').agent;
  await agent.executeTool('bash', { command: 'echo first' });
  assert.equal((await runtime.setWorkspace('minimal-shell', second)).ok, true);
  await agent.executeTool('bash', { command: 'echo second' });
  assert.deepEqual(directories, [first, second]);
  assert.deepEqual(killed, [1]);
  const result = await runtime.openHistory('minimal-shell', saved.id);
  assert.equal(result.ok, true);
  assert.equal(result.minimalMode, true);
  assert.ok(JSON.stringify(result.messages).includes('remember this message'));
  assert.deepEqual(killed, [1, 2]);
  await agent.executeTool('bash', { command: 'echo restored' });
  assert.equal(directories[2], first);
});

test('LLM retries reach headless frontends as structured notifications without entering conversation history', async () => {
  const eventBus = createEventBus(),
    notices = [];
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'ready' }]) });
  const runtime = createAgentRuntime({ ipcMain: createFakeIpcMain(handlers), eventBus });
  runtime.onEvent((event) => {
    if (event.type === 'notification') notices.push(event);
  });
  await runtime.sendMessage('retry-main', 'hello');
  await runtime.sendMessage('retry-other', 'hello');
  const retry = {
    sessionKey: 'retry-main',
    attempt: 3,
    status: 429,
    kind: 'rate_limit',
    delayMs: 9000,
    error: 'Provider rate limit',
  };
  eventBus.publish('llm:retry', retry);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].key, 'retry-main');
  assert.equal(notices[0].notificationType, 'toast');
  assert.equal(notices[0].payload.retry.delayMs, 9000);
  assert.equal(notices[0].payload.retry.error, 'Provider rate limit');
  assert.ok(
    !JSON.stringify(
      runtime.sessions.get('retry-main').agent.contextManager.getHistoryMessages(),
    ).includes('Provider rate limit'),
  );
});

test('Code startup preserves the requested workspace and rejects changes during a task', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'done' }]) });
  let created = 0;
  handlers.set('workspace:create', () => {
    created++;
    return { ok: true, path: '/unexpected' };
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  const workspace = path.join(os.tmpdir(), 'requested-code-project');
  runtime.createSession({ key: 'code-workspace', mode: 'code', workspacePath: workspace });
  assert.equal((await runtime.sendMessage('code-workspace', 'hello')).ok, true);
  assert.equal(runtime.getSession('code-workspace').workspacePath, workspace);
  assert.equal(created, 0);
  runtime.sessions.get('code-workspace').busy = true;
  assert.equal((await runtime.setWorkspace('code-workspace', '/new')).ok, false);
  assert.equal((await runtime.openHistory('code-workspace', 'h1')).ok, false);
});

test('Chat keeps a selected workspace through initialization, tools and history reopening', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'Reply' }]) });
  const selected = path.join(os.tmpdir(), 'Chosen Chat folder');
  let saved;
  handlers.set('workspace:rename', () => assert.fail('Explicit folders must retain their names'));
  handlers.set('history:save', (_event, value) => {
    saved = structuredClone(value);
    return { ok: true };
  });
  handlers.set('history:get', () => saved);
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  const { agent } = runtime.createSession({ key: 'custom-chat', mode: 'chat' });
  assert.equal((await runtime.setWorkspace('custom-chat', selected, { local: true })).ok, true);
  assert.equal((await runtime.sendMessage('custom-chat', 'Use my folder')).ok, true);
  assert.equal(saved.workspacePath, selected);
  assert.equal(saved.hostWorkspacePath, selected);
  assert.equal(agent._scriptCwd(), selected);
  assert.equal(agent.codeWorkspacePath, null);
  const { id } = saved;
  runtime.createSession({ key: 'reopened-chat', mode: 'chat' });
  assert.equal((await runtime.openHistory('reopened-chat', id)).ok, true);
  assert.equal(runtime.getSession('reopened-chat').workspacePath, selected);
  assert.equal(runtime.getSession('reopened-chat').hostWorkspacePath, selected);
});

test('an image format rejection retries text once while preserving the image in history', async () => {
  const calls = [],
    events = [];
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const handlers = baseHandlers({
    llmChat: (_event, messages) => {
      calls.push(messages);
      return calls.length === 1
        ? {
            ok: false,
            kind: 'client',
            status: 400,
            retryable: false,
            error: 'Unsupported image_url format',
          }
        : { ok: true, data: { choices: [{ message: { content: 'Text fallback worked' } }] } };
    },
  });
  handlers.set('settings:get', () => ({
    ...SETTINGS,
    llm: { ...SETTINGS.llm, forceVision: true },
  }));
  handlers.set('fs:readFileBase64', () => ({ ok: true, data: image }));
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  runtime.onEvent((event) => events.push(event));
  const { agent } = runtime.createSession({ key: 'image-fixture', minimalMode: true });
  await runtime.sendMessage('image-fixture', 'Look at this', [
    { isImage: true, name: 'fixture.png', path: 'fixture.png' },
  ]);
  assert.equal(calls.length, 2);
  assert.match(JSON.stringify(calls[0]), /data:image\/png/);
  assert.doesNotMatch(JSON.stringify(calls[1]), /data:image\/png/);
  const transcript = JSON.stringify(agent.contextManager.getHistoryMessages());
  assert.ok(transcript.includes(image));
  assert.doesNotMatch(transcript, /Unsupported image_url/);
  assert.ok(
    events.some((event) => event.type === 'notification' && event.notificationType === 'toast'),
  );
});

test('Code file exports cannot trap later user messages in a completed Agent turn', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'done' }]) });
  const events = [];
  let finishExport;
  handlers.set(
    'workspace:sync',
    () =>
      new Promise((resolve) => {
        finishExport = resolve;
      }),
  );
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  runtime.onEvent((event) => events.push(event));
  runtime.createSession({ key: 'code-export', mode: 'code' });
  const result = await Promise.race([
    runtime.sendMessage('code-export', 'create files'),
    new Promise((_, reject) => {
      const timer = setTimeout(() => reject(new Error('Export blocked the Agent turn')), 2000);
      timer.unref();
    }),
  ]);
  assert.equal(result.ok, true);
  assert.equal(runtime.getSession('code-export').busy, false);
  finishExport({ ok: false, error: 'export failure' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(events.some((event) => event.content?.includes('export failure')));
});

test('stopping during initialization prevents the first LLM request', async () => {
  let requests = 0;
  let release;
  const handlers = baseHandlers({
    llmChat: () => {
      requests++;
      return { ok: true };
    },
  });
  handlers.set(
    'app:startup-runtime',
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  const pending = runtime.sendMessage('stop-init', 'do not send');
  runtime.stop('stop-init');
  release({ ok: true });
  assert.equal((await pending).stopped, true);
  assert.equal(requests, 0);
  assert.equal(runtime.getSession('stop-init').busy, false);
});

test('stopping while retaining the workspace does not let a late acknowledgement start inference', async (t) => {
  const llmChat = llmScript([{ content: 'Unexpected reply' }]);
  const handlers = baseHandlers({ llmChat });
  const retaining = Promise.withResolvers();
  const retained = Promise.withResolvers();
  t.after(() => retained.resolve({ ok: true }));
  handlers.set('workspace:retain', () => {
    retaining.resolve();
    return retained.promise;
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  const { key } = runtime.createSession({ key: 'stop-retain', minimalMode: true });
  const pending = runtime.sendMessage(key, 'Do not send.');
  await retaining.promise;
  assert.equal(runtime.stop(key).ok, true);
  retained.resolve({ ok: true });
  await pending;
  assert.equal(runtime.getSession(key).status, 'interrupted');
  assert.equal(runtime.getSession(key).busy, false);
  assert.equal(llmChat.calls.length, 0);
  await runtime.close(key);
});

// ---- 1. preload 门面派生 ----

test('preload 门面派生：方法同形且参数整形与渲染层一致', () => {
  const recorded = [];
  const api = loadPreloadApi({
    invoke: (channel, ...args) => {
      recorded.push({ channel, args });
      return Promise.resolve({ ok: true });
    },
  });

  assert.equal(typeof api.readFile, 'function');
  assert.equal(typeof api.getSettings, 'function');
  assert.equal(typeof api.runtime.getLocation, 'function');
  assert.equal(typeof api.aria2.addUri, 'function');

  api.readFile('C:/a.txt', 'utf-8');
  assert.deepEqual(recorded[0], { channel: 'fs:readFile', args: ['C:/a.txt', 'utf-8'] });

  // 参数整形：memoryUpdate(id, data) → invoke('memory:update', { id, data })
  // （门面对象诞生于 vm 沙箱，跨 realm 比较先归一化）
  api.memoryUpdate('m1', { note: 'x' });
  assert.deepEqual(JSON.parse(JSON.stringify(recorded[1])), {
    channel: 'memory:update',
    args: [{ id: 'm1', data: { note: 'x' } }],
  });

  api.getSettings();
  assert.equal(recorded[2].channel, 'settings:get');
});

test('preload 门面派生：事件订阅经 bridge.on 注册并可卸载', () => {
  const subscriptions = new Map();
  const api = loadPreloadApi({
    invoke: async () => ({ ok: true }),
    on: (channel, listener) => {
      if (!subscriptions.has(channel)) subscriptions.set(channel, new Set());
      subscriptions.get(channel).add(listener);
    },
    off: (channel, listener) => subscriptions.get(channel)?.delete(listener),
  });
  let received = null;
  const off = api.onStreamChunk((chunk) => {
    received = chunk;
  });
  assert.equal(subscriptions.get('llm:stream-chunk').size, 1);
  for (const listener of subscriptions.get('llm:stream-chunk'))
    listener({}, { requestId: 'r1', content: 'hi' });
  assert.equal(received.content, 'hi');
  off();
  assert.equal(subscriptions.get('llm:stream-chunk').size, 0);
});

// ---- 2. 事件总线 ----

test('事件总线：会话级订阅过滤 + 通配订阅', () => {
  const bus = createEventBus();
  const seenA = [];
  const seenAll = [];
  bus.subscribe('llm:stream-chunk', (p) => seenA.push(p), { sessionKey: 'a' });
  bus.subscribeAll((payload) => seenAll.push(payload));

  bus.publish('llm:stream-chunk', { sessionKey: 'a', content: '1' });
  bus.publish('llm:stream-chunk', { sessionKey: 'b', content: '2' });
  bus.publish('llm:stream-chunk', { content: 'global' });

  assert.deepEqual(
    seenA.map((p) => p.content),
    ['1', 'global'],
  ); // 无归属事件不过滤
  assert.equal(seenAll.length, 3);
});

// ---- 3. 无头一轮对话 ----

test('无头运行时：一轮对话完成，消息/工具事件成流', async () => {
  const llm = llmScript([
    {
      content: '',
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: {
            name: 'runTerminalCommand',
            arguments: JSON.stringify({ id: 't1', command: 'echo hi' }),
          },
        },
      ],
    },
    { content: '已完成：stub output' },
  ]);
  const handlers = baseHandlers({ llmChat: llm });
  const eventBus = createEventBus();
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus,
    interactionPolicy: INTERACTION_POLICY.AUTO_APPROVE,
    getSettings: () => SETTINGS,
    log: { warn() {} },
  });

  const events = [];
  runtime.onEvent((e) => events.push(e));

  const result = await runtime.sendMessage('s1', '跑一下 echo hi');
  assert.equal(result.ok, true, JSON.stringify(result));

  const kinds = events.map((e) => e.type);
  assert.ok(kinds.includes('message'), '应有消息事件');
  assert.ok(kinds.includes('tool-call'), '应有工具调用事件');
  assert.ok(kinds.includes('title'), '应有标题事件');

  const assistant = events.filter((e) => e.type === 'message' && e.role === 'assistant');
  assert.ok(assistant.some((e) => e.content === '已完成：stub output'));

  const toolCalls = events.filter((e) => e.type === 'tool-call');
  assert.equal(toolCalls[0].name, 'runTerminalCommand');
  assert.equal(toolCalls[0].status, 'running');
  assert.equal(toolCalls[1].status, 'done');
  assert.ok(String(toolCalls[1].result).includes('stub output'));

  // 会话快照可用
  const snap = runtime.getSession('s1');
  assert.equal(snap.key, 's1');
  assert.equal(snap.busy, false);
  assert.ok(runtime.listSessions().length === 1);
});

// ---- 4. 审批闭环 ----

test('无头运行时：危险命令挂起审批，应答后继续执行', async () => {
  const llm = llmScript([
    {
      content: '',
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: {
            name: 'runTerminalCommand',
            arguments: JSON.stringify({ id: 't1', command: 'rm -rf /tmp/x' }),
          },
        },
      ],
    },
    { content: '已执行危险命令' },
  ]);
  const handlers = baseHandlers({ llmChat: llm });
  const eventBus = createEventBus();
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus,
    interactionPolicy: INTERACTION_POLICY.PROMPT,
    getSettings: () => SETTINGS,
    log: { warn() {} },
  });

  const events = [];
  runtime.onEvent((e) => events.push(e));

  const pending = runtime.sendMessage('s2', '删除临时目录');
  // 等待审批事件出现
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (events.some((e) => e.type === 'interaction' && e.kind === 'approval')) {
        clearInterval(timer);
        resolve();
      }
    }, 10);
  });

  const approval = events.find((e) => e.type === 'interaction' && e.kind === 'approval');
  assert.equal(approval.kind, 'approval');
  assert.equal(approval.payload.toolName, 'runTerminalCommand');

  const accepted = runtime.respond('s2', true);
  assert.equal(accepted.ok, true);
  const result = await pending;
  assert.equal(result.ok, true, JSON.stringify(result));

  const assistant = events.filter((e) => e.type === 'message' && e.role === 'assistant');
  assert.ok(assistant.some((e) => e.content === '已执行危险命令'));
  assert.ok(events.some((e) => e.type === 'interaction-resolved'));
});

test('无头运行时：拒绝审批则工具不执行并回填拒绝原因', async () => {
  const llm = llmScript([
    {
      content: '',
      tool_calls: [
        {
          id: 'c1',
          type: 'function',
          function: {
            name: 'runTerminalCommand',
            arguments: JSON.stringify({ id: 't1', command: 'rm -rf /tmp/y' }),
          },
        },
      ],
    },
    { content: '好的，已跳过' },
  ]);
  const handlers = baseHandlers({ llmChat: llm });
  const eventBus = createEventBus();
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus,
    interactionPolicy: INTERACTION_POLICY.PROMPT,
    getSettings: () => SETTINGS,
    log: { warn() {} },
  });

  const events = [];
  runtime.onEvent((e) => events.push(e));
  const pending = runtime.sendMessage('s3', '删除另一个临时目录');
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (events.some((e) => e.type === 'interaction' && e.kind === 'approval')) {
        clearInterval(timer);
        resolve();
      }
    }, 10);
  });
  runtime.respond('s3', false);
  const result = await pending;
  assert.equal(result.ok, true, JSON.stringify(result));

  // 拒绝后第二轮 LLM 看到的是"用户拒绝了此操作"的工具结果
  const withTool = [...llm.calls].reverse().find((c) => c.messages.some((m) => m.role === 'tool'));
  assert.ok(withTool, '应有一轮包含工具结果的 LLM 调用');
  const toolMessage = withTool.messages.find((m) => m.role === 'tool');
  assert.ok(
    String(toolMessage.content).includes('拒绝'),
    `工具结果应说明拒绝：${toolMessage.content}`,
  );
});

test('无头运行时：中止与关闭会话', async () => {
  const handlers = baseHandlers({
    llmChat: async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ok: true, data: { choices: [{ message: { content: 'late' } }] } };
    },
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
    interactionPolicy: INTERACTION_POLICY.AUTO_APPROVE,
    getSettings: () => SETTINGS,
    log: { warn() {} },
  });
  const pending = runtime.sendMessage('s4', '慢慢来');
  runtime.stop('s4');
  const result = await pending;
  assert.equal(result.ok, true);
  assert.equal(runtime.close('s4').ok, true);
  assert.equal(runtime.getSession('s4'), null);
});

test('headless todos load at startup, synchronize globally and ignore stale snapshots', async () => {
  const eventBus = createEventBus();
  const handlers = baseHandlers();
  let stored = { revision: 2, counter: 1, items: [{ id: 1, text: 'Saved task', done: false }] };
  handlers.set('todo:get', async () => structuredClone(stored));
  const runtime = createAgentRuntime({ ipcMain: createFakeIpcMain(handlers), eventBus });
  const events = [];
  runtime.onEvent((event) => events.push(event));
  const a = runtime.createSession({ key: 'a' }).agent;
  const b = runtime.createSession({ key: 'b' }).agent;
  assert.deepEqual(await runtime.getTodos(), stored.items);
  assert.deepEqual(a.todoItems, b.todoItems);
  stored = { ...stored, revision: 3, items: [{ ...stored.items[0], done: true }] };
  eventBus.publish('todo:state', stored);
  assert.equal(a.todoItems[0].done, true);
  assert.equal(b.todoItems[0].done, true);
  assert.equal(
    events.at(-1).key,
    undefined,
    'Todo changes reach every frontend, regardless of active session',
  );
  const count = events.length;
  eventBus.publish('todo:state', { ...stored, revision: 1, items: [] });
  assert.equal(events.length, count, 'Stale revisions cannot roll back the list');
  assert.equal(b.todoItems[0].done, true);
});

test('/undo immediately after submission restores a message before Agent initialization admitted it', async () => {
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(baseHandlers()),
    eventBus: createEventBus(),
  });
  const submitted = runtime.sendMessage('early-undo', 'restore this draft');
  const undone = runtime.undo('early-undo');
  await submitted;
  assert.equal((await undone).text, 'restore this draft');
  assert.ok(
    !runtime.sessions
      .get('early-undo')
      .agent.contextManager.getHistoryMessages()
      .some((m) => m.content === 'restore this draft'),
  );
});

test('/undo removes the last raw turn from both stores while retaining independent summaries', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'done' }]) });
  let saved;
  handlers.set('history:save', (_event, value) => {
    saved = value;
    return { ok: true };
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  await runtime.sendMessage('undo', 'first');
  await runtime.sendMessage('undo', 'second');
  const context = runtime.sessions.get('undo').agent.contextManager;
  context.addMessage({
    role: 'user',
    content: 'a live settings update',
    metadata: { kind: 'context-update' },
  });
  context.summaries = ['obsolete'];
  context.pinnedMessages = [1];
  const result = await runtime.undo('undo');
  assert.equal(result.text, 'second');
  assert.equal(context.getHistoryMessages().filter((m) => m.role === 'user').length, 1);
  assert.equal(context.getHistoryMessages().find((m) => m.role === 'user').content, 'first');
  assert.deepEqual(context.summaries, ['obsolete']);
  assert.deepEqual(context.pinnedMessages, [1]);
  assert.equal(context._admittedSources, null);
  assert.ok(!JSON.stringify(saved).includes('second'));
  await runtime.sendMessage('undo', 'replacement');
  assert.ok(context.getHistoryMessages().some((m) => m.content === 'replacement'));
});

test('deleting a turn removes matching raw history and working messages, retains checkpoints and survives reload', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'done' }]) });
  let saved;
  handlers.set('history:save', (_event, value) => {
    saved = value;
    return { ok: true };
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  await runtime.sendMessage('delete-turn', 'first');
  await runtime.sendMessage('delete-turn', 'second');
  const context = runtime.sessions.get('delete-turn').agent.contextManager;
  const first = context.getHistoryMessages().find((m) => m.role === 'user');
  context.messages = [
    {
      role: 'assistant',
      content: 'A preserved checkpoint',
      metadata: { kind: 'checkpoint', compactedIds: [first.metadata.messageId] },
    },
    ...context.messages.slice(2),
  ];
  const checkpoint = context.messages[0];
  const deleted = [];
  runtime.onEvent((event) => {
    if (event.type === 'messages-deleted') deleted.push(event);
  });
  assert.equal((await runtime.deleteTurn('delete-turn', 'unknown')).ok, false);
  const session = runtime.sessions.get('delete-turn');
  session.busy = true;
  assert.equal((await runtime.deleteTurn('delete-turn', first.metadata.messageId)).ok, false);
  session.busy = false;
  const result = await runtime.deleteTurn('delete-turn', first.metadata.messageId);
  assert.equal(result.ok, true);
  assert.equal(result.retainedInSummary, true);
  assert.equal(context.messages[0], checkpoint);
  assert.ok(!context.getHistoryMessages().some((m) => m.content === 'first'));
  assert.ok(context.getHistoryMessages().some((m) => m.content === 'second'));
  assert.equal(deleted.length, 1);
  assert.ok(result.view.displayMessages.every((m) => m.id));
  context.loadFromHistory(saved.messages, saved.workingContext);
  assert.equal(context.messages[0].content, 'A preserved checkpoint');
  assert.ok(!context.getHistoryMessages().some((m) => m.content === 'first'));
  const second = context.getHistoryMessages().find((m) => m.role === 'user');
  const raw = await runtime.deleteTurn('delete-turn', second.metadata.messageId);
  assert.equal(raw.retainedInSummary, false);
  assert.equal(context.messages.length, 1);
  assert.equal(context.getHistoryMessages().length, 0);
});

test('/undo stops an active turn and withdraws an unconsumed hot message without deleting the preceding turn', async () => {
  let entered, release;
  const ready = new Promise((resolve) => {
    entered = resolve;
  });
  const handlers = baseHandlers({
    llmChat: async () => {
      entered();
      await new Promise((resolve) => {
        release = resolve;
      });
      return { ok: true, data: { choices: [{ message: { content: 'late' } }] } };
    },
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  const pending = runtime.sendMessage('hot-undo', 'original');
  await ready;
  await runtime.inject('hot-undo', 'keep this addition');
  await runtime.inject('hot-undo', 'withdraw this addition');
  const undo = runtime.undo('hot-undo');
  release();
  await pending;
  assert.equal((await undo).text, 'withdraw this addition');
  const history = runtime.sessions.get('hot-undo').agent.contextManager.getHistoryMessages();
  assert.ok(history.some((m) => m.content === 'original'));
  assert.ok(history.some((m) => m.content === 'keep this addition'));
  assert.ok(!history.some((m) => m.content === 'withdraw this addition'));
  assert.equal(runtime.getSession('hot-undo').busy, false);
});

test('shared settings hot updates reach headless Agents and preserve the web CodeOSS capability', async () => {
  const handlers = baseHandlers(),
    eventBus = createEventBus();
  let settings = structuredClone(SETTINGS);
  handlers.set('settings:get', async () => settings);
  handlers.set('settings:set', (_event, patch) => {
    settings = { ...settings, ...patch };
    return settings;
  });
  const runtime = createAgentRuntime({ ipcMain: createFakeIpcMain(handlers), eventBus });
  const agent = runtime.createSession({ key: 'settings-hot' }).agent;
  await runtime.saveSettings({ tarotVisible: false, tools: { codeIDE: true } });
  assert.equal(agent.settings.tarotVisible, false);
  assert.equal(agent.settings.tools.codeIDE, true);
  settings = { ...settings, tarotVisible: true };
  eventBus.publish('settings:changed', { tarotVisible: true });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(agent.settings.tarotVisible, true);
});
test('shared approval explicitly denies string responses and missing decisions', async () => {
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(baseHandlers()),
    eventBus: createEventBus(),
    getSettings: () => SETTINGS,
  });
  const session = runtime.createSession({ mode: 'chat' });
  for (const decision of ['denied', 'cancelled', null, false]) {
    const pending = runtime.requestPluginApproval({
      sessionKey: session.key,
      toolName: 'test-plugin',
    });
    runtime.respond(session.key, decision);
    assert.equal(await pending, 'denied');
  }
  const pending = runtime.requestPluginApproval({
    sessionKey: session.key,
    toolName: 'test-plugin',
  });
  runtime.respond(session.key, true);
  assert.equal(await pending, 'allowed-once');
  runtime.dispose();
});
test('mobile submissions acknowledge admission before inference, preserve task state and expose errors', async () => {
  let reject;
  const inference = new Promise((_resolve, failed) => {
    reject = failed;
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(baseHandlers({ llmChat: () => inference })),
    eventBus: createEventBus(),
    interactionPolicy: INTERACTION_POLICY.AUTO_APPROVE,
  });
  runtime.createSession({ key: 'mobile-admission', minimalMode: true });
  const accepted = await runtime.submitMessage('mobile-admission', 'Run the task');
  assert.equal(accepted.accepted, true);
  assert.equal(runtime.getSessionDetails(accepted.key).session.busy, true);
  reject(new Error('Fixture inference failed'));
  for (
    let attempt = 0;
    runtime.getSessionDetails(accepted.key).session.busy && attempt < 100;
    attempt++
  )
    await new Promise((resolve) => setTimeout(resolve, 10));
  const state = runtime.getSessionDetails(accepted.key).session;
  assert.equal(state.busy, false);
  assert.equal(state.status, 'error');
  assert.match(state.lastError, /Fixture inference failed/);
  runtime.dispose();
});

test('reported provider failures remain visible after the Agent returns normally', async () => {
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(
      baseHandlers({
        llmChat: async () => ({
          ok: false,
          error: 'Fixture unauthorized',
          kind: 'auth',
          status: 401,
        }),
      }),
    ),
    eventBus: createEventBus(),
    interactionPolicy: INTERACTION_POLICY.AUTO_APPROVE,
  });
  const session = runtime.createSession({ key: 'mobile-provider-error', minimalMode: true });
  await runtime.sendMessage(session.key, 'Run the task');
  const state = runtime.getSessionDetails(session.key).session;
  assert.equal(state.busy, false);
  assert.equal(state.status, 'error');
  assert.match(state.lastError, /Fixture unauthorized/);
  runtime.dispose();
});

test(
  'a plugin policy refusal encountered during retry stops further model attempts',
  { timeout: 5000 },
  async (t) => {
    let attempts = 0;
    const runtime = createAgentRuntime({
      ipcMain: createFakeIpcMain(
        baseHandlers({
          llmChat: async (_, __, options) => {
            if (!options.cibypAgentStep)
              return { ok: true, data: { choices: [{ message: { content: 'Fixture title' } }] } };
            attempts++;
            return attempts === 1
              ? { ok: false, error: 'Temporary provider fixture failure', kind: 'server' }
              : { ok: false, error: 'Plugin rejected fixture step', kind: 'plugin-policy' };
          },
        }),
      ),
      eventBus: createEventBus(),
      interactionPolicy: INTERACTION_POLICY.AUTO_APPROVE,
    });
    t.after(() => runtime.dispose());
    const session = runtime.createSession({ key: 'plugin-refusal', minimalMode: true });
    await runtime.sendMessage(session.key, 'Fixture task');
    assert.equal(attempts, 2);
    assert.equal(runtime.getSessionDetails(session.key).session.status, 'error');
    assert.match(runtime.getSessionDetails(session.key).session.lastError, /Plugin rejected/);
  },
);

test('provider policy refusals stop the shared Agent without repairing or retrying its context', async (t) => {
  const { providerFailure } = require('../../src/main/services/provider-failure');
  const error =
    "OpenCode's free models aren't available because we've detected abusive traffic from this IP address.";
  let attempts = 0;
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(
      baseHandlers({
        llmChat: async (_, __, options) => {
          if (!options.cibypAgentStep)
            return { ok: true, data: { choices: [{ message: { content: 'Fixture title' } }] } };
          attempts++;
          return providerFailure(error);
        },
      }),
    ),
    eventBus: createEventBus(),
    interactionPolicy: INTERACTION_POLICY.AUTO_APPROVE,
  });
  t.after(() => runtime.dispose());
  const session = runtime.createSession({ key: 'provider-refusal', minimalMode: true });
  await runtime.sendMessage(session.key, 'Keep this draft');
  assert.equal(attempts, 1);
  const state = runtime.getSessionDetails(session.key).session;
  assert.equal(state.busy, false);
  assert.equal(state.status, 'error');
  assert.equal(state.lastError, error);
  const history = runtime.sessions.get(session.key).agent.contextManager.getHistoryMessages();
  assert.ok(
    history.some((message) => message.role === 'user' && message.content === 'Keep this draft'),
  );
  assert.ok(!JSON.stringify(history).includes('正在自动重试'));
});

test('session model and reasoning selectors validate capabilities, persist overrides and keep global defaults unchanged', async () => {
  const settings = structuredClone(SETTINGS);
  settings.llm.pool = [
    {
      id: 'one',
      model: 'stub-model',
      provider: 'openai',
      apiUrl: settings.llm.apiUrl,
      apiKey: 'private',
      effort: 'low',
      enabled: true,
    },
    {
      id: 'two',
      model: 'reasoner',
      provider: 'openai',
      apiUrl: settings.llm.apiUrl,
      apiKey: 'secret',
      effort: 'high',
      enabled: true,
    },
  ];
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'done' }]) });
  handlers.set('settings:get', () => settings);
  handlers.set('llm:capabilities', () => ({
    ok: true,
    variants: [{ id: 'low' }, { id: 'high' }],
    defaultId: 'low',
  }));
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  runtime.createSession({ key: 'model-controls', minimalMode: true });
  await runtime.sendMessage('model-controls', 'hello');
  const agent = runtime.sessions.get('model-controls').agent,
    prefix = agent.contextManager.systemPrompt;
  const choices = await runtime.getSessionModels('model-controls');
  assert.ok(
    !JSON.stringify(choices).includes('private') && !JSON.stringify(choices).includes('secret'),
  );
  await runtime.selectSessionModel('model-controls', 'two');
  assert.equal(agent.getActiveModelId(), 'reasoner');
  assert.equal(agent.getActiveReasoningEffort(), 'high');
  assert.equal(settings.llm.model, 'stub-model');
  const revision = runtime.getView('model-controls').modelRevision;
  await runtime.configureSession('model-controls', {
    modelRevision: revision - 1,
    llmOverride: { model: 'stub-model', poolEntryId: 'one' },
  });
  assert.equal(
    agent.getActiveModelId(),
    'reasoner',
    'A delayed view must not revert a newer selection',
  );
  await runtime.setSessionReasoning('model-controls', 'low');
  assert.equal(agent.getActiveReasoningEffort(), 'low');
  await runtime.setSessionReasoning('model-controls', null);
  assert.equal(agent.getActiveReasoningEffort(), 'high');
  await assert.rejects(runtime.setSessionReasoning('model-controls', 'ultra'), /not supported/);
  assert.equal(
    agent.contextManager.systemPrompt,
    prefix,
    'Reasoning changes must not rewrite the prompt',
  );
  runtime.sessions.get('model-controls').busy = true;
  await assert.rejects(runtime.selectSessionModel('model-controls', 'one'), /current task/);
  runtime.sessions.get('model-controls').busy = false;
  const before = agent.llmOverride;
  handlers.set('history:save', () => ({ ok: false, error: 'write failed' }));
  await assert.rejects(runtime.selectSessionModel('model-controls', 'one'), /write failed/);
  assert.equal(agent.llmOverride, before);
  runtime.dispose();
});

test('late cleanup after a conversation closes is idempotent and cannot recreate deleted history', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'done' }]) });
  let writes = 0;
  handlers.set('history:save', () => {
    writes++;
    return { ok: true };
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  runtime.createSession({ key: 'closed-view', minimalMode: true });
  await runtime.sendMessage('closed-view', 'hello');
  runtime.close('closed-view');
  const before = writes;
  assert.equal((await runtime.agentAction('closed-view', 'resetOptimizedTools')).closed, true);
  assert.equal((await runtime.agentAction('closed-view', 'saveToHistory')).closed, true);
  assert.equal(writes, before);
  assert.equal(runtime.getView('closed-view'), null);
  await assert.rejects(runtime.agentAction('closed-view', 'executeTool', []), /Unknown session/);
  runtime.dispose();
});

test('context-only removal persists exclusions and a failed save rolls the shared context back', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'done' }]) });
  let saved;
  handlers.set('history:save', (_event, value) => {
    saved = value;
    return { ok: true };
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  runtime.createSession({ key: 'exclusions', minimalMode: true });
  await runtime.sendMessage('exclusions', 'keep');
  await runtime.sendMessage('exclusions', 'exclude');
  const agent = runtime.sessions.get('exclusions').agent,
    context = agent.contextManager;
  const id = context
    .getHistoryMessages()
    .findLast((m) => m.role === 'user' && m.metadata.kind !== 'context-update').metadata.messageId;
  const before = context.messages,
    history = context.historyMessages,
    system = context.systemPrompt;
  runtime.sessions.get('exclusions').compacting = true;
  assert.throws(() => runtime.getMessageEditPlan('exclusions', [id]), /current task/);
  await assert.rejects(runtime.editMessages('exclusions', [id]), /current task/);
  assert.equal(context.messages, before);
  assert.equal(context.historyMessages, history);
  runtime.sessions.get('exclusions').compacting = false;
  handlers.set('history:save', () => ({ ok: false, error: 'disk full' }));
  await assert.rejects(runtime.editMessages('exclusions', [id], 'context'), /disk full/);
  assert.equal(context.messages, before);
  assert.equal(context.historyMessages, history);
  handlers.set('history:save', (_event, value) => {
    saved = structuredClone(value);
    return { ok: true };
  });
  await runtime.editMessages('exclusions', [id], 'context');
  assert.ok(
    context
      .getHistoryMessages()
      .some((m) => m.metadata.messageId === id && m.metadata.contextExcluded),
  );
  assert.ok(!context.messages.some((m) => m.metadata.messageId === id));
  assert.equal(context.systemPrompt, system);
  await agent.loadFromHistory(saved);
  assert.ok(!context.messages.some((m) => m.metadata.messageId === id));
  runtime.dispose();
});

test('a cleanup-catalog failure after deleting messages cannot roll back the committed transcript', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'done' }]) });
  let saved;
  handlers.set('history:save', (_event, value) => {
    saved = structuredClone(value);
    return { ok: true };
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  try {
    runtime.createSession({ key: 'committed-delete', minimalMode: true });
    await runtime.sendMessage('committed-delete', 'delete this turn');
    const agent = runtime.sessions.get('committed-delete').agent;
    const id = agent.contextManager
      .getHistoryMessages()
      .find((m) => m.role === 'user' && m.metadata.kind !== 'context-update').metadata.messageId;
    assert.ok(agent.workspacePath);
    let retentionAttempts = 0;
    handlers.set('workspace:retain', () => {
      ++retentionAttempts;
      throw new Error('Cleanup catalog unavailable');
    });
    const result = await runtime.editMessages('committed-delete', [id], 'both');
    assert.equal(result.ok, true);
    assert.equal(retentionAttempts, 1);
    assert.ok(!saved.messages.some((m) => m.metadata?.messageId === id));
    assert.ok(!agent.contextManager.getHistoryMessages().some((m) => m.metadata?.messageId === id));
  } finally {
    runtime.dispose();
  }
});

test('live message admission emits authoritative IDs for repeated text without adding transcript content', async () => {
  const handlers = baseHandlers({ llmChat: llmScript([{ content: 'same reply' }]) });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  runtime.createSession({ key: 'stable-live-ids', minimalMode: true });
  const admitted = [];
  runtime.onEvent((event) => {
    if (event.type === 'agent-message' && event.messageType === 'message-stored')
      admitted.push(event.data);
  });
  await runtime.sendMessage('stable-live-ids', 'same input');
  await runtime.sendMessage('stable-live-ids', 'same input');
  const history = runtime.sessions
    .get('stable-live-ids')
    .agent.contextManager.getHistoryMessages()
    .filter(
      (message) =>
        ['user', 'assistant'].includes(message.role) && message.metadata?.kind !== 'context-update',
    );
  assert.equal(admitted.length, 4);
  assert.deepEqual(
    admitted.map((message) => message.messageId),
    history.map((message) => message.metadata.messageId),
  );
  assert.equal(new Set(admitted.map((message) => message.messageId)).size, 4);
  assert.deepEqual(
    admitted.map((message) => message.content),
    ['same input', 'same reply', 'same input', 'same reply'],
  );
  runtime.dispose();
});

test('hot-append while busy exposes pendingHotMessages and drains into the running loop', async () => {
  let releaseFirst;
  const firstStarted = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  let finishFirstCall;
  const firstCallGate = new Promise((resolve) => {
    finishFirstCall = resolve;
  });
  const calls = [];
  const handlers = baseHandlers({
    llmChat: async (_event, messages, options) => {
      calls.push({ messages, options });
      if (calls.length === 1) {
        releaseFirst();
        await firstCallGate;
        return {
          ok: true,
          data: {
            choices: [
              { message: { role: 'assistant', content: 'First part' }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          },
        };
      }
      return {
        ok: true,
        data: {
          choices: [
            { message: { role: 'assistant', content: 'Handled follow-up' }, finish_reason: 'stop' },
          ],
          usage: { prompt_tokens: 14, completion_tokens: 6, total_tokens: 20 },
        },
      };
    },
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  try {
    runtime.createSession({ key: 'hot-busy', minimalMode: true });
    const firstTurn = runtime.sendMessage('hot-busy', 'Start long work');
    await firstStarted;
    const injected = await runtime.inject('hot-busy', 'Also add unit tests');
    assert.deepEqual(injected, { ok: true, injected: true });
    // Plugin hot context should not leak into user-facing pendingHotMessages
    runtime.sessions
      .get('hot-busy')
      .agent.injectHotMessage('internal plugin hint', [], { origin: 'plugin' });
    assert.deepEqual(runtime.getView('hot-busy').pendingHotMessages, [
      { text: 'Also add unit tests', attachments: [] },
    ]);
    finishFirstCall();
    const res = await firstTurn;
    assert.equal(res.ok, true);
    assert.equal(calls.length, 2);
    assert.ok(
      calls[1].messages.some(
        (m) =>
          m.role === 'user' && String(m.content).includes('【用户追加消息】Also add unit tests'),
      ),
      'Second LLM call must include injected hot message',
    );
    assert.deepEqual(runtime.getView('hot-busy').pendingHotMessages, []);
  } finally {
    runtime.dispose();
  }
});

test('hot-append arriving during finishAgentRun save runs instead of stranding', async () => {
  const calls = [];
  let inFinalSave;
  const finalSaveEntered = new Promise((resolve) => {
    inFinalSave = resolve;
  });
  let releaseFinalSave;
  const finalSaveGate = new Promise((resolve) => {
    releaseFinalSave = resolve;
  });
  let strictSaveCount = 0;
  const handlers = baseHandlers({
    llmChat: async (_event, messages, options) => {
      calls.push({ messages, options });
      return {
        ok: true,
        data: {
          choices: [
            {
              message: { role: 'assistant', content: `Reply #${calls.length}` },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 },
        },
      };
    },
  });
  handlers.set('history:save', async (_event, _payload, opts) => {
    if (opts?.immediate) {
      strictSaveCount++;
      if (strictSaveCount === 1) {
        inFinalSave();
        await finalSaveGate;
      }
    }
    return { ok: true };
  });
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(handlers),
    eventBus: createEventBus(),
  });
  try {
    runtime.createSession({ key: 'hot-finishing', minimalMode: true });
    const firstTurn = runtime.sendMessage('hot-finishing', 'Turn 1');
    await finalSaveEntered;
    // Arrives while finishAgentRun is awaiting strict history:save (session.busy && session.finishing)
    const followUp = runtime.inject('hot-finishing', 'Turn 2 during finish');
    releaseFinalSave();
    const [firstRes, secondRes] = await Promise.all([firstTurn, followUp]);
    assert.equal(firstRes.ok, true);
    assert.equal(secondRes.ok, true);
    assert.equal(calls.length, 2);
    assert.ok(
      calls[1].messages.some(
        (m) => m.role === 'user' && String(m.content).includes('Turn 2 during finish'),
      ),
      'Message sent during finishAgentRun must trigger a follow-up LLM turn',
    );
    assert.equal(runtime.sessions.get('hot-finishing').agent.hotMessages.length, 0);
  } finally {
    runtime.dispose();
  }
});

test(
  'stop releases a noncooperative request and late output cannot overwrite the next turn',
  { timeout: 4000 },
  async (t) => {
    const started = Promise.withResolvers();
    const abandoned = Promise.withResolvers();
    const second = llmScript([{ content: 'new response' }]);
    let first = true;
    const handlers = baseHandlers({
      llmChat: (...args) => {
        if (!first) return second(...args);
        first = false;
        started.resolve();
        return abandoned.promise;
      },
    });
    handlers.set('settings:get', () => ({
      ...SETTINGS,
      llm: { ...SETTINGS.llm, streamResponses: false },
    }));
    const runtime = createAgentRuntime({
      ipcMain: createFakeIpcMain(handlers),
      eventBus: createEventBus(),
    });
    t.after(() => runtime.dispose());
    const { key, agent } = runtime.createSession({ minimalMode: true });
    const running = runtime.sendMessage(key, 'first turn');
    await started.promise;
    assert.equal(runtime.stop(key).ok, true);
    assert.equal(runtime.getSession(key).busy, false);
    assert.equal(runtime.getSession(key).status, 'interrupted');
    const follow = runtime.sendMessage(key, 'second turn');
    assert.equal((await running).ok, true);
    assert.equal((await follow).ok, true);
    abandoned.resolve({
      ok: true,
      data: {
        choices: [
          { message: { role: 'assistant', content: 'stale response' }, finish_reason: 'stop' },
        ],
      },
    });
    await new Promise((resolve) => setImmediate(resolve));
    const history = JSON.stringify(runtime.getView(key).messages);
    assert.match(history, /new response/);
    assert.doesNotMatch(history, /stale response/);
    assert.equal(agent._runWaiters.size, 0);
  },
);

test('automatic compaction keeps the old prompt intact by default, including provider overflows', async (t) => {
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(baseHandlers()),
    eventBus: createEventBus(),
  });
  t.after(() => runtime.dispose());
  const { agent } = runtime.createSession({});
  agent.settings = { ...structuredClone(SETTINGS), decision: { enabled: true } };
  const calls = [];
  const ctx = agent.contextManager;
  ctx.getStats = () => ({ basis: 'api', usageWithReserve: 95 });
  agent.getRuntimeToolSchemas = () => [];
  agent._decisionPruneContext = async () => {
    calls.push('decision');
    return 0;
  };
  ctx.pruneOldToolResults = () => {
    calls.push('prune');
    return 1;
  };
  ctx.hardTruncate = () => {
    calls.push('truncate');
    return 4;
  };
  agent._summarizeContext = async (_, opts) => {
    calls.push(opts.force ? 'forced' : 'summary');
    return { ok: false };
  };
  assert.equal((await agent._manageContext(ctx)).changed, false);
  ctx.getStats = () => ({ basis: 'api', usageWithReserve: 20 });
  assert.equal(await agent._recoverContextOverflow(), false);
  assert.deepEqual(calls.splice(0), ['summary', 'forced']);
  agent.settings.contextCompaction = {
    semanticSummary: false,
    decisionPruning: true,
    pruneToolResults: true,
    truncateOnOverflow: true,
  };
  assert.equal(await agent._recoverContextOverflow(), true);
  assert.equal(await agent._recoverContextOverflow(true), true);
  assert.deepEqual(calls.splice(0), ['decision', 'prune', 'truncate']);
  agent.settings.contextCompaction.enabled = false;
  assert.equal(await agent._recoverContextOverflow(), false);
  assert.deepEqual(calls, []);
});

test(
  'assisted approval uses an isolated model request, stores only the session choice and checks the resolved operation',
  { timeout: 6000 },
  async (t) => {
    const review = [];
    const tool = {
      id: 'edit-1',
      type: 'function',
      function: { name: 'write', arguments: JSON.stringify({ path: 'a.txt', content: 'new' }) },
    };
    const llm = llmScript([
      { content: 'private old answer' },
      { content: '', tool_calls: [tool] },
      { content: 'done' },
    ]);
    const handlers = baseHandlers({
      llmChat: (event, messages, options) => {
        if (options.purpose !== 'approval-review') return llm(event, messages, options);
        review.push({ messages, options });
        return {
          ok: true,
          data: {
            choices: [{ message: { content: '{"decision":"approve"}' }, finish_reason: 'stop' }],
          },
        };
      },
    });
    let saved;
    handlers.set('history:save', (_e, record) => {
      saved = structuredClone(record);
      return { ok: true };
    });
    const runtime = createAgentRuntime({
      ipcMain: createFakeIpcMain(handlers),
      eventBus: createEventBus(),
      interactionPolicy: INTERACTION_POLICY.PROMPT,
    });
    t.after(() => runtime.dispose());
    const session = runtime.createSession({ key: 'assist-user' });
    const other = runtime.createSession({ key: 'other-user' });
    let manual = 0;
    runtime.onEvent((e) => {
      if (e.type === 'interaction' && e.kind === 'approval') {
        manual++;
        queueMicrotask(() => runtime.respond(session.key, false));
      }
    });
    await runtime.sendMessage(session.key, 'irrelevant previous turn');
    const policy = await runtime.setSessionApproval(session.key, 'assist');
    assert.equal(policy.view.approvalPolicy, 'assist');
    assert.equal(saved.approvalOverride, 'assist');
    assert.equal(runtime.getView(other.key).approvalPolicy, 'ask');
    const actions = [];
    session.agent.executeTool = async (name, args) => {
      actions.push({ name, args });
      return { ok: true };
    };
    await runtime.sendMessage(session.key, 'write new to a.txt');
    assert.equal(review.length, 1);
    const { messages, options } = review[0];
    assert.deepEqual(
      messages.map((m) => m.role),
      ['system', 'user'],
    );
    assert.equal(options.tools, undefined);
    assert.equal(options.cibypPluginPromptApplied, true);
    assert.match(options.requestId, /^approval-/);
    assert.doesNotMatch(
      JSON.stringify(messages),
      /irrelevant previous|private old answer|stub-key/,
    );
    const input = JSON.parse(messages[1].content);
    assert.equal(input.goal, 'write new to a.txt');
    assert.equal(input.operation.name, 'editFile');
    assert.equal(input.operation.arguments.path, 'a.txt');
    assert.equal(manual, 0);
    assert.equal(actions.length, 1);
    assert.doesNotMatch(JSON.stringify(saved.messages), /decision.*approve|Review exactly/);
    await session.agent.loadFromHistory(saved);
    assert.equal(session.agent.getApprovalPolicy(), 'assist');
    await assert.rejects(runtime.setSessionApproval(session.key, 'always'), /Invalid/);
    assert.equal((await runtime.setSessionApproval(session.key, null)).view.approvalPolicy, 'ask');
    assert.equal(saved.approvalOverride, null);
  },
);

test('System One reviews each action, requires high confidence and never inherits transcript data or credentials', async (t) => {
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(baseHandlers()),
    eventBus: createEventBus(),
  });
  t.after(() => runtime.dispose());
  const { agent } = runtime.createSession({});
  agent.settings = {
    ...SETTINGS,
    approval: { defaultPolicy: 'assist', reviewer: 'system-one' },
    decision: { enabled: true },
  };
  agent._approvalGoal = 'read this page';
  const requests = [];
  let probability = 0.97;
  agent.host.api.decisionNoul = async (req) => {
    requests.push(req);
    return { value: true, probability };
  };
  const safe = { url: 'https://example.org/article' };
  assert.equal(await agent._assistApproval('webFetch', safe), true);
  probability = 0.67;
  assert.equal(await agent._assistApproval('webFetch', safe), false);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].usage, 'approvalReview');
  assert.equal(JSON.parse(requests[0].state).goal, 'read this page');
  assert.equal(await agent._assistApproval('deleteFile', { path: 'a.txt' }), false);
  assert.equal(
    await agent._assistApproval('webFetch', { url: 'https://example.org/?token=private' }),
    false,
  );
  assert.equal(await agent._assistApproval('webFetch', safe, true), false);
  assert.equal(
    await agent._assistApproval('runTerminalCommand', { command: 'Remove-Item a.txt' }),
    false,
  );
  assert.equal(requests.length, 2);
  agent.host.api.decisionNoul = async () => {
    throw Error('offline');
  };
  assert.equal(await agent._assistApproval('webFetch', safe), false);
  agent.settings.decision.enabled = false;
  assert.equal(await agent._assistApproval('webFetch', safe), false);
});

test(
  'hot /compact coalesces per session and runs before the next model step, even with auto-compaction disabled',
  { timeout: 7000 },
  async (t) => {
    const start = Promise.withResolvers(),
      resume = Promise.withResolvers();
    const order = [];
    const handlers = baseHandlers({
      llmChat: async (_event, messages, options) => {
        if (options.temperature === 0 && options.max_tokens === 512)
          return llmScript([{ content: 'fixture' }])(_event, messages, options);
        order.push('chat');
        if (order.length === 1) {
          start.resolve();
          await resume.promise;
        } else {
          assert.match(JSON.stringify(messages), /checkpoint-one/);
          assert.match(JSON.stringify(messages), /【用户追加消息】verify it/);
        }
        return {
          ok: true,
          data: {
            choices: [{ message: { role: 'assistant', content: 'done' }, finish_reason: 'stop' }],
          },
        };
      },
    });
    handlers.set('llm:summarize', async (_event, messages, options) => {
      order.push('summary');
      assert.match(messages.at(-1).content, /keep tests/);
      assert.equal(Object.hasOwn(options, 'max_tokens'), false);
      return { ok: true, content: 'checkpoint-one' };
    });
    handlers.set('settings:get', () => ({
      ...SETTINGS,
      contextCompaction: { enabled: false, summarizeMaxTokens: 2048 },
      llm: { ...SETTINGS.llm, streamResponses: false },
    }));
    const runtime = createAgentRuntime({
      ipcMain: createFakeIpcMain(handlers),
      eventBus: createEventBus(),
    });
    t.after(() => runtime.dispose());
    const { key, agent } = runtime.createSession({ minimalMode: true });
    const pending = runtime.sendMessage(key, 'long task '.repeat(300));
    await start.promise;
    try {
      for (const focus of ['old', 'keep tests']) {
        const result = await runtime.agentAction(key, 'compactNow', [focus]);
        assert.equal(result.result.queued, true);
        assert.equal(result.view.stats.compaction.phase, 'queued');
        assert.equal(agent.contextManager.exportWorkingState().compaction, null);
      }
      assert.equal((await runtime.inject(key, 'verify it')).ok, true);
      assert.deepEqual(order, ['chat']);
    } finally {
      resume.resolve();
    }
    assert.equal((await pending).ok, true);
    assert.deepEqual(order, ['chat', 'summary', 'chat']);
    assert.equal(agent.pendingCompaction, null);
    assert.equal(agent.contextManager.compactionState.phase, 'done');
    assert.equal(
      runtime.getView(key).messages.find((m) => m.content?.includes?.('verify it')).metadata
        .displayContent,
      'verify it',
    );
  },
);

test(
  'stopping a session drops queued compaction and re-arms the next run',
  { timeout: 5000 },
  async (t) => {
    const start = Promise.withResolvers();
    const handlers = baseHandlers({
      llmChat: () => {
        start.resolve();
        return new Promise(() => {});
      },
    });
    const runtime = createAgentRuntime({
      ipcMain: createFakeIpcMain(handlers),
      eventBus: createEventBus(),
    });
    t.after(() => runtime.dispose());
    const { key, agent } = runtime.createSession({ minimalMode: true });
    const pending = runtime.sendMessage(key, 'running');
    await start.promise;
    assert.equal((await runtime.agentAction(key, 'compactNow', [])).result.queued, true);
    runtime.stop(key);
    await pending;
    assert.equal(agent.pendingCompaction, null);
    assert.equal(agent.contextManager.compactionState, null);
  },
);

test('automatic compaction retries at a rising watermark after transient failures', async (t) => {
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(baseHandlers()),
    eventBus: createEventBus(),
  });
  t.after(() => runtime.dispose());
  const { agent } = runtime.createSession({});
  agent.settings = { ...structuredClone(SETTINGS), agent: { autoCompactMaxFailures: 1 } };
  let usage = 80,
    attempts = 0;
  const ctx = agent.contextManager;
  ctx.getStats = () => ({ basis: 'api', usageWithReserve: usage });
  agent.getRuntimeToolSchemas = () => [];
  agent._summarizeContext = async () => ({ ok: ++attempts === 3 });
  assert.equal((await agent._manageContext(ctx)).action, 'summary_failed');
  assert.equal((await agent._manageContext(ctx)).action, 'none');
  usage = 99.8;
  assert.equal((await agent._manageContext(ctx)).action, 'summary_failed');
  usage = 100;
  assert.equal((await agent._manageContext(ctx)).action, 'summary');
  assert.equal(attempts, 3);
  assert.equal(agent.autoCompactFailures, 0);
});

test('tool scheduling preference changes prompts in all modes without touching the executor', (t) => {
  const runtime = createAgentRuntime({
    ipcMain: createFakeIpcMain(baseHandlers()),
    eventBus: createEventBus(),
  });
  t.after(() => runtime.dispose());
  const { agent } = runtime.createSession({});
  agent.settings = { ...structuredClone(SETTINGS), agent: {} };
  for (const mode of ['chat', 'code', 'babe', 'minimal']) {
    agent.mode = mode;
    agent.minimalMode = mode === 'minimal';
    for (const [policy, expected] of [
      ['balanced', /Choose the number/],
      ['parallel', /Prefer parallel/],
      ['sequential', /Prefer sequential/],
    ]) {
      agent.settings.agent.toolCallStrategy = policy;
      const prompt = agent.getSystemPrompt();
      assert.match(prompt, expected);
      assert.doesNotMatch(prompt, /必须在一次回复中同时调用多个工具/);
      assert.match(prompt, /Respect approvals/);
    }
  }
});

test(
  'a deletion preview immediately after Stop waits for the last history write',
  { timeout: 5000 },
  async (t) => {
    const started = Promise.withResolvers();
    const handlers = baseHandlers({
      llmChat: () => {
        started.resolve();
        return new Promise(() => {});
      },
    });
    handlers.set('settings:get', () => ({
      ...SETTINGS,
      llm: { ...SETTINGS.llm, streamResponses: false },
    }));
    const runtime = createAgentRuntime({
      ipcMain: createFakeIpcMain(handlers),
      eventBus: createEventBus(),
    });
    t.after(() => runtime.dispose());
    const { key } = runtime.createSession({ minimalMode: true });
    const run = runtime.sendMessage(key, 'stop this task');
    await started.promise;
    const ids = runtime
      .getView(key)
      .messages.filter((m) => m.role === 'user' && m.metadata.kind !== 'context-update')
      .map((m) => m.metadata.messageId);
    assert.equal(ids.length, 1);
    runtime.stop(key);
    const plan = await runtime.getMessageEditPlan(key, ids);
    assert.equal(plan.selectedCount, 1);
    const result = await runtime.editMessages(key, ids);
    assert.ok(result.ok);
    await run;
    assert.ok(!runtime.getView(key).messages.some((m) => m.metadata?.messageId === ids[0]));
  },
);
