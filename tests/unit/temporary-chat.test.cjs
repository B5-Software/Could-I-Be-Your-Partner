/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');

const { loadPreloadApi } = require('../../src/agent/preload-api.js');
const { createEventBus } = require('../../src/main/core/event-bus.js');
const { createAgentRuntime } = require('../../src/main/agent-runtime.js');
const { loadAgentCore } = require('../../src/agent');

test('older backends must confirm privacy before a temporary chat can be used', async () => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const closed = [];
  class Agent {
    mode = 'chat';
    contextManager = { loadFromHistory() {} };
    syncTokenLimits() {}
  }
  const api = {
    onBackendEvent() {},
    getSettings: async () => ({}),
    async backendRequest(method, arg) {
      if (method === 'listSessions') return [];
      if (method === 'initialize') {
        return {
          session: {
            key: arg.key,
            mode: arg.mode,
            ephemeral: arg.key === 'supported' && arg.ephemeral,
          },
        };
      }
      if (method === 'close') return closed.push(arg);
      throw new Error(
        "Error invoking remote method 'backend:request': Error: Unknown backend method",
      );
    },
  };
  const sharedT = require('../../src/shared/i18n.cjs').t;
  vm.runInNewContext(fs.readFileSync('src/renderer/js/backend-agent.js', 'utf8'), {
    Agent,
    window: { api, t: sharedT },
    t: sharedT,
    console,
  });
  const regular = Object.assign(new Agent(), { sessionKey: 'regular' });
  await regular.init();
  assert.equal((await regular.setTemporaryMode(true)).unsupported, true);
  assert.equal(regular.ephemeral, false);
  const temporary = Object.assign(new Agent(), { sessionKey: 'supported', ephemeral: true });
  await temporary.init();
  assert.equal(temporary.ephemeral, true);
  const stale = Object.assign(new Agent(), { sessionKey: 'unsupported', ephemeral: true });
  await assert.rejects(stale.init(), /后端未确认临时会话/);
  assert.deepEqual(closed, ['unsupported']);
});

function makeRuntimeFixture() {
  const savedHistoryCalls = [];
  const memoryRecallCalls = [];
  const memoryObserveCalls = [];
  const handlers = new Map();

  handlers.set('settings:get', async () => ({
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
  }));
  handlers.set('runtime:getLocation', async () => ({ location: 'host', emergencyHost: false }));
  handlers.set('app:startup-runtime', async () => ({ ok: true, runtime: { location: 'host' } }));
  handlers.set('system:fullInfo', async () => ({
    platform: process.platform,
    arch: process.arch,
    homedir: os.homedir(),
  }));
  handlers.set('workspace:create', async () => ({ ok: true, path: os.tmpdir() }));
  handlers.set('workspace:getFileTree', async () => ({ ok: true, tree: '' }));
  handlers.set('tarot:draw', async () => null);
  handlers.set('skills:list', async () => []);
  handlers.set('history:save', async (_, conv) => {
    savedHistoryCalls.push(conv);
    return { ok: true };
  });
  handlers.set('automaticMemory:recall', async (_, opts) => {
    memoryRecallCalls.push(opts);
    return { content: 'remembered-secret-fact' };
  });
  handlers.set('automaticMemory:observe', async (_, opts) => {
    memoryObserveCalls.push(opts);
    return { ok: true };
  });

  const ipcMain = {
    invokeLocal(channel, event, ...args) {
      const fn = handlers.get(channel);
      return fn ? fn(event, ...args) : { ok: true };
    },
    emitLocal() {
      return false;
    },
  };
  const eventBus = createEventBus();
  const bridge = {
    invoke: (channel, ...args) => ipcMain.invokeLocal(channel, {}, ...args),
    send: (channel, ...args) => ipcMain.emitLocal(channel, {}, ...args),
    on: (channel, cb) => eventBus.subscribe(channel, cb),
  };
  const api = loadPreloadApi(bridge);
  const core = loadAgentCore();
  const runtime = createAgentRuntime({
    api,
    core,
    eventBus,
    todos: { load: async () => [], list: () => [] },
    log: { warn: () => {}, error: () => {} },
  });

  return { runtime, eventBus, savedHistoryCalls, memoryRecallCalls, memoryObserveCalls };
}

test('temporary chat skips history persistence, skips memory recall/observe, and locks after first user message', async () => {
  const { runtime, eventBus, savedHistoryCalls, memoryRecallCalls } = makeRuntimeFixture();
  const events = [];
  const off = eventBus.subscribe('agent:session-event', (ev) => events.push(ev));

  try {
    // 1. Create directly as temporary chat
    const tempView = await runtime.initialize({
      key: 'session:chat:temp-1',
      mode: 'chat',
      temporary: true,
    });
    assert.equal(tempView.session.profile, 'default');
    assert.equal(tempView.session.temporary, true);
    assert.equal(tempView.session.ephemeral, true);
    assert.equal(memoryRecallCalls.length, 0, 'temporary chat must not recall automatic memory');

    await runtime.agentAction('session:chat:temp-1', 'saveToHistory', [{ strict: true }]);
    assert.equal(savedHistoryCalls.length, 0, 'temporary chat must not save history');

    // 2. Create regular session, toggle temporary ON before first message, then lock after user message
    const regView = await runtime.initialize({
      key: 'session:chat:reg-1',
      mode: 'chat',
    });
    assert.equal(regView.session.temporary, false);

    const onRes = await runtime.setTemporaryMode('session:chat:reg-1', true);
    assert.equal(onRes.ok, true);
    assert.equal(onRes.temporary, true);
    assert.ok(
      events.some(
        (e) => e.type === 'temporary' && e.key === 'session:chat:reg-1' && e.temporary === true,
      ),
    );

    // Simulate a user message being added to the session
    const session = runtime.getView('session:chat:reg-1');
    assert.equal(session.session.temporary, true);

    await runtime.configureSession('session:chat:reg-1', {
      pluginSeed: [{ role: 'user', content: 'sensitive note' }],
    });
    const lockRes = await runtime.setTemporaryMode('session:chat:reg-1', false);
    assert.equal(lockRes.ok, false, 'temporary mode must lock once user messages exist');
  } finally {
    off();
  }
});
