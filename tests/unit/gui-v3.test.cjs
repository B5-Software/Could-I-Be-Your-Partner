/* SPDX-License-Identifier: GPL-3.0-or-later */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { rows, makeBridge, home } = require('../../src/gui-v3/bridge.cjs');

test('native settings preserve string types, mask keys and validate numeric ranges', () => {
  const { nativeFields, settingValue } = require('../../src/gui-v3/settings.cjs');
  const settings = {
    llm: { model: '123', apiKey: 'hidden-key', pool: [{ apiKey: 'nested-key' }] },
    theme: { contentWidth: 1280 },
    ime: { enabled: false },
  };
  const catalog = {
    fields: [
      { path: 'llm.model', category: 'llm', label: '模型' },
      { path: 'llm.apiKey', category: 'llm', label: '密钥', secret: true },
      { path: 'llm.pool', category: 'llm', label: '模型池' },
      { path: 'theme.contentWidth', category: 'theme', label: '宽度', min: 720, max: 1920 },
      { path: 'ime.enabled', category: 'osk', label: '输入法' },
    ],
  };
  const fields = nativeFields(catalog, settings);
  assert.ok(!JSON.stringify(fields).includes('hidden-key'));
  assert.ok(!JSON.stringify(fields).includes('nested-key'));
  assert.equal(fields.find((f) => f.path === 'ime.enabled').category, 'ime');
  assert.equal(settingValue(catalog, settings, 'llm.model', '456'), '456');
  assert.equal(settingValue(catalog, settings, 'llm.apiKey', '123'), '123');
  assert.equal(settingValue(catalog, settings, 'theme.contentWidth', '1600'), 1600);
  assert.throws(() => settingValue(catalog, settings, 'theme.contentWidth', '2000'), /超出/);
  assert.throws(() => settingValue(catalog, settings, 'llm.pool', '[]'), /专用管理/);
  assert.equal(settingValue(catalog, settings, 'fonts.zh', 'Noto Sans SC'), 'Noto Sans SC');
});

test('native MCP settings list hides credentials and dispatches only its declared actions', async () => {
  const { sectionRows, sectionAction } = require('../../src/gui-v3/settings.cjs');
  const calls = [];
  const call = async (...args) => {
    calls.push(args);
    return args[1] === 'mcp:listServers'
      ? [{ name: 'local', status: 'connected', env: { KEY: 'secret' } }]
      : { ok: true };
  };
  const rows = await sectionRows(call, 'mcp');
  assert.equal(rows[0].action, 'mcp-disconnect');
  assert.ok(!JSON.stringify(rows).includes('secret'));
  await sectionAction(call, 'mcp', rows[0].action, rows[0].target);
  assert.deepEqual(calls.at(-1), ['ipc:invoke', 'mcp:disconnect', 'local']);
  await assert.rejects(sectionAction(call, 'mcp', 'vm-stop', ''), /不支持/);
});

test('native history keeps readable reasoning and strips protocol data', () => {
  const result = rows({
    messages: [
      { role: 'assistant', reasoning_content: '思考', providerReasoning: { signature: 'opaque' } },
      { role: 'user', content: 'hidden', metadata: { kind: 'context-update' } },
      { role: 'tool', name: 'read', content: 'a'.repeat(5000) },
    ],
    activeStream: { reasoning: 'live' },
  });
  assert.deepEqual(result[0], { role: 'assistant', text: '', reasoning: '思考' });
  assert.ok(result[1].text.length < 200);
  assert.deepEqual(result[2], { role: 'stream', text: '', reasoning: 'live' });
  assert.equal(result.length, 3);
});

test('cold start lists only titles and selectable model metadata, then exits', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-index-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'data'));
  const save = (name, obj) =>
    fs.writeFile(path.join(dir, 'data', name + '.json'), JSON.stringify(obj));
  await save('history-index', {
    version: 3,
    entries: { a: { id: 'old', title: '历史', preview: 'private' } },
  });
  await save('settings', {
    llm: { apiKey: 'private', pool: [{ id: 'b', model: 'example', apiKey: 'private' }] },
  });
  const frames = [];
  assert.ok(await home(dir, (x) => frames.push(x)));
  assert.deepEqual(
    frames.map((x) => x.type),
    ['view', 'sidebar', 'models', 'parked'],
  );
  assert.deepEqual(frames[1].items, [{ id: 'old', title: '历史' }]);
  assert.ok(!JSON.stringify(frames).includes('private'));
});

test('native sessions reject stale sends and outdated approvals and isolate streaming', async () => {
  const calls = [],
    frames = [];
  let s;
  const call = async (method, ...args) => {
    calls.push([method, ...args]);
    switch (method) {
      case 'createSession':
        s = args[0];
        return s;
      case 'getSettings':
        return { llm: { model: 'example', apiKey: 'private' } };
      case 'getView':
        return {
          session: s,
          pendingInteraction: { kind: 'approval', id: 'fresh', payload: { tool: 'example' } },
        };
      case 'listSessions':
        return [s];
      case 'listHistory':
        return [];
      case 'respond':
        return { ok: true };
      default:
        throw Error('unexpected ' + method);
    }
  };
  const bridge = makeBridge(call, (x) => frames.push(x), 'v3:test');
  await bridge.command({ op: 'new', temp: true });
  assert.ok(s.temporary && s.ephemeral);
  assert.equal(s.key, 'v3:test');
  bridge.event({ type: 'stream-chunk', key: 'other', data: { content: 'wrong' } });
  bridge.event({ type: 'stream-chunk', key: s.key, data: { reasoning_content: 'thinking' } });
  assert.deepEqual(
    frames.filter((x) => x.type === 'delta'),
    [{ type: 'delta', key: s.key, text: '', reasoning: 'thinking' }],
  );
  await bridge.command({ op: 'send', key: 'old', text: 'draft' });
  assert.equal(frames.at(-2).type, 'rejected');
  assert.equal(frames.at(-2).text, 'draft');
  await bridge.command({ op: 'answer', key: s.key, id: 'old', allow: true });
  assert.equal(frames.at(-1).type, 'error');
  assert.ok(!calls.some(([name]) => name === 'respond' || name === 'sendMessage'));
  await bridge.command({ op: 'answer', key: s.key, id: 'fresh', allow: false });
  assert.deepEqual(
    calls.find(([name]) => name === 'respond'),
    ['respond', s.key, false, 'fresh'],
  );
  assert.ok(!JSON.stringify(frames).includes('private'));
});

test('surface request and child permission allowlist block escalation', () => {
  const { surfaceRequest, childCanCall } = require('../../src/gui-v3/surfaces.cjs');
  assert.equal(surfaceRequest('', 'skill-editor:open', { id: 'demo' }).page, 'skill-editor');
  assert.equal(surfaceRequest('skill-editor', 'surface:drag').command, 'drag');
  assert.equal(surfaceRequest('skill-editor', 'surface:maximizeToggle').command, 'maximizeToggle');
  assert.throws(() => surfaceRequest('voice-bar', 'surface:maximizeToggle'));
  assert.throws(() => surfaceRequest('', 'voice-capture:open'));
  assert.throws(() => surfaceRequest('', 'unknown:open'));
  assert.throws(() => surfaceRequest('skill-editor', 'idiom:open'));
  assert.throws(() => surfaceRequest('skill-editor', 'idiom:close'));
  assert.throws(() => surfaceRequest('cipypcad', 'cipypcad:confirmClose', 'other'));
  assert.equal(surfaceRequest('cipypcad', 'cipypcad:confirmClose', 'cancel').value, 'cancel');
  assert.equal(surfaceRequest('vm-desktop', 'vm:close').page, 'vm-desktop');

  assert.equal(childCanCall('skill-editor', 'desktop:upload-start', ['x', 10]), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['settings:set', {}]), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['window:close']), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['tray:set-enabled', true]), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['backend:remote-connect', {}]), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['codeoss:open']), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['skills:list']), true);
  assert.equal(childCanCall('vm-desktop', 'ipc:invoke', ['vm:graphicsStatus']), true);
  assert.equal(childCanCall('vm-desktop', 'ipc:invoke', ['fs:readFile', '/etc/passwd']), false);
  assert.equal(childCanCall('voice-capture', 'ipc:send', ['voice:audio', {}]), true);
  assert.equal(childCanCall('voice-capture', 'ipc:invoke', ['voice:tts:speak', {}]), false);
  assert.equal(childCanCall('sanguosha', 'ipc:invoke', ['sanguosha:aiDecision']), true);
  assert.equal(childCanCall('guesscharacter', 'ipc:invoke', ['avatar-frames:get', 'x']), true);
  assert.equal(childCanCall('idiom', 'ipc:invoke', ['sanguosha:aiDecision']), false);
});

test('desktop:loaded strips spoofed page/command fields and chunked uploads support >12 MiB', async () => {
  const { createDesktop, sanitizeLoadedPayload } = require('../../src/gui-v3/desktop.cjs');
  assert.deepEqual(
    sanitizeLoadedPayload({ page: 'evil', command: 'open', title: 'OK', errors: ['e1'] }),
    { title: 'OK', errors: ['e1'] },
  );
  const nativeCalls = [];
  const saved = [];
  const owner = {
    pid: 42,
    backend: true,
    desktop: { request: async () => null, close() {} },
    call: async (method, ...args) => {
      if (method === 'getSettings') return { trayEnabled: false, closeToTray: 'never' };
      if (method === 'ipc:invoke' && args[0] === 'runtime:getLocation') return { location: 'host' };
      if (method === 'ipc:invoke' && args[0] === 'fs:saveUploadedFile') {
        saved.push({ name: args[1], size: args[2].byteLength });
        return { ok: true, path: '/tmp/' + args[1] };
      }
      return { ok: true };
    },
    close() {},
  };
  const desktop = await createDesktop(
    async (op, payload) => {
      nativeCalls.push({ op, payload });
      return { ok: true };
    },
    () => {},
    { owner },
  );
  await desktop.request('skill-editor', 'desktop:loaded', {
    page: 'voice-capture',
    command: 'open',
    title: 'Editor',
    errors: [],
  });
  assert.deepEqual(nativeCalls[0], {
    op: 'surface',
    payload: { page: 'skill-editor', command: 'loaded', title: 'Editor', errors: [] },
  });

  // Chunked upload > 12 MiB (14 MiB total across 4 chunks)
  const chunk = Buffer.alloc(4 * 1024 * 1024, 7);
  const last = Buffer.alloc(2 * 1024 * 1024, 9);
  const total = chunk.byteLength * 3 + last.byteLength;
  const { uploadId } = await desktop.request('', 'desktop:upload-start', 'big.bin', total);
  await desktop.request('', 'desktop:upload-chunk', uploadId, 0, chunk);
  await desktop.request('', 'desktop:upload-chunk', uploadId, 1, chunk);
  await desktop.request('', 'desktop:upload-chunk', uploadId, 2, chunk);
  await desktop.request('', 'desktop:upload-chunk', uploadId, 3, last);
  const uploaded = await desktop.request('', 'desktop:upload-finish', uploadId);
  assert.equal(uploaded.ok, true);
  assert.deepEqual(saved, [{ name: 'big.bin', size: total }]);
  await assert.rejects(
    desktop.request('', 'desktop:upload-start', 'huge.bin', 101 * 1024 * 1024),
    /100 MiB/,
  );
  await assert.rejects(
    desktop.request('skill-editor', 'desktop:upload-start', 'child.bin', 10),
    /Unknown child capability/,
  );
  desktop.close();
});

test('desktopTools routes answers only to owning window and /local/desktop rejects WebUI/Origin', async () => {
  const { createEventBus } = require('../../src/main/core/event-bus');
  const { BackendServer } = require('../../src/main/core/backend-server');
  const desktopTools = require('../../src/main/core/desktop-tools')({ handle() {} }, () => null);
  const createDesktopEndpoint = require('../../src/main/core/desktop-endpoint');
  const desktop = createDesktopEndpoint({
    desktopTools,
    avatarPresets: () => [],
    avatarGenerate: () => ({ ok: false }),
  });

  const callsA = [];
  const callsB = [];
  const connA = desktopTools.connect((call) => callsA.push(call));
  const connB = desktopTools.connect((call) => callsB.push(call));
  connA.request('attach', 'session-a');
  connB.request('attach', 'session-b');
  const agent = { host: { gui: { canvas: { draw: () => 'fallback' }, spreadsheet: {} } } };
  desktopTools.decorate(agent, { profile: 'default', key: 'session-a' });
  const pending = agent.host.gui.canvas.draw('circle');
  assert.equal(callsA.length, 1);
  assert.equal(callsB.length, 0);
  // Spoofed reply from window B must be ignored.
  connB.request('result', callsA[0].id, { ok: true, from: 'spoofed-B' });
  // Closing window B must not cancel window A's request.
  connB.close();
  connA.request('result', callsA[0].id, { ok: true, from: 'A' });
  assert.deepEqual(await pending, { ok: true, from: 'A' });
  connA.close();

  const token = 'a'.repeat(64);
  const bus = createEventBus();
  const server = new BackendServer({
    dispatch: async () => ({}),
    eventBus: bus,
    token,
    ui: false,
    desktop,
  });
  const address = await server.start();
  const WebSocket = require('ws');
  const rejected = (headers) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${address.port}/local/desktop`, { headers });
      ws.on('open', () => {
        ws.close();
        resolve(false);
      });
      ws.on('error', () => resolve(true));
      ws.on('close', () => resolve(true));
    });
  try {
    assert.equal(
      await rejected({ Authorization: 'Bearer ' + token, Origin: 'http://127.0.0.1:3000' }),
      true,
    );
    assert.equal(await rejected({ Authorization: 'Bearer wrong-token' }), true);
    assert.equal(await rejected({ Authorization: 'Bearer ' + token }), false);
  } finally {
    await server.stop();
  }
});

test('localOwner reconnects and re-attaches when owner restarts on a new port', async () => {
  const { EventEmitter } = require('node:events');
  const { localOwner } = require('../../src/gui-v3/owner.cjs');
  const { createEventBus } = require('../../src/main/core/event-bus');
  const { BackendServer } = require('../../src/main/core/backend-server');
  const desktopTools = require('../../src/main/core/desktop-tools')({ handle() {} }, () => null);
  const createDesktopEndpoint = require('../../src/main/core/desktop-endpoint');
  const desktop = createDesktopEndpoint({
    desktopTools,
    avatarPresets: () => [],
    avatarGenerate: () => ({}),
  });
  const token = 'b'.repeat(64);
  const server1 = new BackendServer({
    dispatch: async () => ({}),
    eventBus: createEventBus(),
    token,
    desktop,
  });
  const server2 = new BackendServer({
    dispatch: async () => ({}),
    eventBus: createEventBus(),
    token,
    desktop,
  });
  const addr1 = await server1.start();
  const addr2 = await server2.start();
  const makeFakeClient = (url, pid) => {
    const em = new EventEmitter();
    return {
      url,
      token,
      snapshot: null,
      connect: async () => ({ pid }),
      onEvent: (fn) => em.on('ev', fn),
      emit: (e) => em.emit('ev', e),
      request: async () => ({ ok: true, pid }),
      close: () => em.removeAllListeners(),
    };
  };
  const c1 = makeFakeClient(addr1.url, 1001);
  const c2 = makeFakeClient(addr2.url, 2002);
  let calls = 0;
  const events = [];
  const owner = await localOwner(
    (ch, payload) => events.push([ch, payload]),
    async () => ({ ok: true }),
    {
      dir: os.tmpdir(),
      alternatives: [],
      retryDelayMs: 40,
      promoteOnDisconnect: false,
      existingBackend: async () => (++calls === 1 ? c1 : c2),
    },
  );
  try {
    assert.equal(owner.pid, 1001);
    await owner.desktop.request('window:toolHost', 'ready');
    await owner.desktop.request('window:toolHost', 'attach', 'chat-key');
    c1.emit({ type: 'connection', connected: false });
    for (let i = 0; i < 40 && owner.pid !== 2002; i++) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(owner.pid, 2002);
    assert.ok(events.some(([ch]) => ch === 'backend:reconnected'));
  } finally {
    owner.close();
    await server1.stop();
    await server2.stop();
  }
});

test('gui-v3 modules never load electron', () => {
  const fsSync = require('node:fs');
  const Module = require('node:module');
  const orig = Module._load;
  Module._load = function (request) {
    if (request === 'electron') throw Error('electron must not be required');
    return orig.apply(this, arguments);
  };
  try {
    const dir = path.resolve(__dirname, '../../src/gui-v3');
    const mods = fsSync.readdirSync(dir).filter((f) => f.endsWith('.cjs'));
    assert.ok(mods.length >= 9, 'expected full gui-v3 module suite');
    for (const mod of mods) {
      delete require.cache[require.resolve(path.join(dir, mod))];
      require(path.join(dir, mod));
    }
  } finally {
    Module._load = orig;
  }
});

test('restored scalar settings fields, secret masking, null overrides, and exclusions match V2', () => {
  const { nativeFields, settingValue } = require('../../src/gui-v3/settings.cjs');
  const settings = {
    babe: { name: '小暖', initialAffection: 40 },
    llm: {
      forceVision: true,
      externalVision: { apiUrl: 'https://example.invalid', apiKey: 'ext-secret', model: 'vis-1' },
    },
    sandbox: { modeOverrides: { chat: null, code: 'workspace-write', babe: '' } },
    ime: { opacity: 0.85 },
    resources: { mirror: 'https://mirror.invalid' },
    voice: { hotkey: 'Ctrl+Space' },
    proxy: { mode: 'system' },
    decision: { usage: { date: '2026-01-01', calls: 9 } },
    updates: { lastCheckedAt: 123456 },
  };
  const catalog = {
    fields: [
      { path: 'voice.hotkey', category: 'voice', label: '语音热键' },
      { path: 'proxy.mode', category: 'proxy', label: '代理模式' },
      { path: 'decision.usage.date', category: 'decision', label: '日期' },
      { path: 'decision.usage.calls', category: 'decision', label: '次数' },
      { path: 'updates.lastCheckedAt', category: 'updates', label: '检查时间' },
    ],
  };
  const fields = nativeFields(catalog, settings);
  const byPath = new Map(fields.map((f) => [f.path, f]));
  assert.ok(!JSON.stringify(fields).includes('ext-secret'));
  assert.equal(byPath.get('babe.name')?.value, '小暖');
  assert.equal(byPath.get('babe.initialAffection')?.value, '40');
  assert.equal(byPath.get('llm.forceVision')?.value, 'true');
  assert.equal(byPath.get('llm.externalVision.apiKey')?.secret, true);
  assert.equal(byPath.get('llm.externalVision.apiKey')?.value, '••••••');
  assert.equal(byPath.get('sandbox.modeOverrides.chat')?.value, '');
  assert.equal(byPath.get('ime.opacity')?.value, '0.85');
  assert.equal(byPath.get('resources.mirror')?.value, 'https://mirror.invalid');
  assert.equal(byPath.get('voice.hotkey')?.value, 'Ctrl+Space');
  assert.ok(byPath.get('proxy.mode')?.options.some((o) => o.value === 'manual'));
  assert.equal(byPath.has('decision.usage.date'), false);
  assert.equal(byPath.has('decision.usage.calls'), false);
  assert.equal(byPath.has('updates.lastCheckedAt'), false);
  assert.equal(settingValue(catalog, settings, 'sandbox.modeOverrides.chat', ''), null);
  assert.equal(
    settingValue(catalog, settings, 'sandbox.modeOverrides.code', 'workspace-write'),
    'workspace-write',
  );
});

test('bridge contracts match verified backend IPC payloads for todo, memory, babe, and code changes', async () => {
  const calls = [];
  const frames = [];
  const call = async (method, ...args) => {
    calls.push([method, ...args]);
    if (method === 'getTodos') return { items: [] };
    if (method === 'ipc:invoke' && args[0] === 'automatic-memory:list') {
      return { items: [], revision: 1 };
    }
    if (method === 'ipc:invoke' && args[0] === 'memory:list') return [];
    if (method === 'ipc:invoke' && args[0] === 'babe-relationship:edit') {
      return { ok: true, revision: 8 };
    }
    if (method === 'ipc:invoke' && args[0] === 'codeoss:changes') {
      return { ok: true, changes: [] };
    }
    return { ok: true };
  };
  const bridge = makeBridge(call, (x) => frames.push(x), 'v3:contracts');
  await bridge.command({ op: 'todo_add', text: '写测试' });
  await bridge.command({ op: 'todo_update', id: 3, text: '改测试' });
  await bridge.command({ op: 'todo_delete', id: 3 });
  assert.deepEqual(
    calls.find((c) => c[1] === 'todo:mutate' && c[2].action === 'add'),
    ['ipc:invoke', 'todo:mutate', { action: 'add', text: '写测试' }],
  );
  assert.deepEqual(
    calls.find((c) => c[1] === 'todo:mutate' && c[2].action === 'update'),
    ['ipc:invoke', 'todo:mutate', { action: 'update', id: 3, text: '改测试' }],
  );
  assert.deepEqual(
    calls.find((c) => c[1] === 'todo:mutate' && c[2].action === 'remove'),
    ['ipc:invoke', 'todo:mutate', { action: 'remove', id: 3 }],
  );

  await bridge.command({ op: 'memory_load', query: 'coffee' });
  assert.deepEqual(
    calls.find((c) => c[1] === 'automatic-memory:list'),
    ['ipc:invoke', 'automatic-memory:list', 'coffee'],
  );

  await bridge.command({ op: 'babe_memory_edit', revision: 7, id: 'm1', content: '冰美式' });
  await bridge.command({ op: 'babe_memory_delete', revision: 7, id: 'm1' });
  await bridge.command({ op: 'babe_reset', revision: 7 });
  assert.deepEqual(
    calls.filter((c) => c[1] === 'babe-relationship:edit').map((c) => c[2]),
    [
      { revision: 7, id: 'm1', content: '冰美式' },
      { revision: 7, id: 'm1', remove: true },
      { revision: 7, reset: true },
    ],
  );

  await bridge.command({ op: 'code_change_action', action: 'accept', id: 'chg-1' });
  assert.deepEqual(
    calls.find((c) => c[1] === 'codeoss:changes' && c[2] === 'accept'),
    ['ipc:invoke', 'codeoss:changes', 'accept', 'chg-1'],
  );
});

test('rich sections and wallet bridge never leak secrets', async () => {
  const { sectionData } = require('../../src/gui-v3/settings-sections.cjs');
  const { walletSection } = require('../../src/gui-v3/wallet-bridge.cjs');
  const call = async (method, ...args) => {
    if (method === 'getSettings') {
      return {
        llm: { apiKey: 'llm-top-secret', pool: [{ id: '1', model: 'm1', apiKey: 'pool-secret' }] },
        automation: {
          enabled: true,
          serverPort: 9999,
          tokens: [{ id: 't1', token: 'auto-secret' }],
        },
        email: { user: 'a@example.com', password: 'mail-password' },
      };
    }
    if (method === 'wallet:request' && args[0] === 'list') {
      return {
        wallets: [
          {
            id: 'w1',
            name: 'Main',
            address: '0x1234567890abcdef1234567890abcdef12345678',
            privateKey: 'priv-secret',
            mnemonic: 'seed-secret words',
            password: 'super-secret-wallet-pass-99',
          },
        ],
      };
    }
    if (method === 'ipc:invoke' && args[0] === 'mcp:listServers') {
      return [{ name: 'fs', status: 'connected', env: { API_TOKEN: 'mcp-secret' } }];
    }
    return { ok: true };
  };
  for (const cat of ['llm', 'automation', 'email', 'mcp', 'wallet']) {
    const out = await sectionData(call, cat);
    const dumped = JSON.stringify(out);
    for (const secret of [
      'llm-top-secret',
      'pool-secret',
      'auto-secret',
      'mail-password',
      'priv-secret',
      'seed-secret',
      'super-secret-wallet-pass-99',
      'mcp-secret',
    ]) {
      assert.ok(!dumped.includes(secret), `${cat} leaked ${secret}`);
    }
  }
  const wOut = JSON.stringify(await walletSection(call, 'accounts'));
  for (const secret of ['priv-secret', 'seed-secret', 'super-secret-wallet-pass-99']) {
    assert.ok(!wOut.includes(secret), `walletSection leaked ${secret}`);
  }
});

test('rust V3 UI contains no workbench escape hatches or stubs and all static IPCs are registered', () => {
  const fsSync = require('node:fs');
  const rustRoot = path.resolve(__dirname, '../../native/gui-v3/src');
  const walk = (dir) =>
    fsSync.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = path.join(dir, ent.name);
      return ent.isDirectory() ? walk(full) : ent.name.endsWith('.rs') ? [full] : [];
    });
  for (const file of walk(rustRoot)) {
    const src = fsSync.readFileSync(file, 'utf8');
    const rel = path.relative(rustRoot, file).replaceAll('\\', '/');
    for (const banned of [
      'OpenWorkbench',
      'open_workbench',
      '尚未接入',
      '请使用完整界面',
      'Code-OSS —',
    ]) {
      assert.ok(!src.includes(banned), `${rel} contains banned stub ${banned}`);
    }
    if (rel !== 'webview_window.rs') {
      assert.ok(!src.includes('完整工作台'), `${rel} contains banned 完整工作台`);
    }
  }

  const caps = JSON.parse(
    fsSync.readFileSync(path.resolve(__dirname, '../../src/shared/ipc-capabilities.json'), 'utf8'),
  );
  const allowed = new Set(Array.isArray(caps) ? caps : Object.keys(caps.channels || caps));
  if (Array.isArray(caps?.capabilities)) {
    for (const entry of caps.capabilities)
      allowed.add(typeof entry === 'string' ? entry : entry.channel);
  }
  const bridgeDir = path.resolve(__dirname, '../../src/gui-v3');
  const missing = [];
  for (const file of fsSync.readdirSync(bridgeDir).filter((f) => f.endsWith('.cjs'))) {
    const src = fsSync.readFileSync(path.join(bridgeDir, file), 'utf8');
    for (const re of [/\bipc\(\s*'([^']+)'/g, /call\(\s*'ipc:invoke'\s*,\s*'([^']+)'/g]) {
      let m;
      while ((m = re.exec(src))) {
        if (!allowed.has(m[1])) missing.push(`${file}: ${m[1]}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('effort preserves llmOverride reasoningEffort, open_workspace prepares lazy dir, frontend exposes v3, and slogans are removed', async () => {
  const calls = [];
  const frames = [];
  let createdKey = '';
  const call = async (method, ...args) => {
    calls.push([method, ...args]);
    if (method === 'createSession') {
      createdKey = args[0].key;
      return args[0];
    }
    if (method === 'getSettings') return { theme: { frontend: 'v3' }, llm: { model: 'm' } };
    if (method === 'listSessions') return [];
    if (method === 'listHistory') return [];
    if (method === 'getView') {
      return {
        session: { key: createdKey, mode: 'chat', title: 'Test', workspacePath: '' },
        llmOverride: { reasoningEffort: 'high' },
      };
    }
    if (method === 'setSessionReasoning') return { ok: true };
    if (method === 'getSessionModels') {
      return {
        busy: false,
        selected: 'e1',
        model: 'm',
        effort: 'high',
        defaultEffort: 'off',
        variants: [
          { id: 'off', label: '关闭' },
          { id: 'high', label: '高' },
        ],
        entries: [],
      };
    }
    if (method === 'prepareWorkspace') {
      return { ok: true, workspacePath: 'C:\\ws\\lazy-dir' };
    }
    if (method === 'ipc:invoke' && args[0] === 'workspace:openInExplorer') {
      return { ok: true, path: args[1] };
    }
    return { ok: true };
  };
  const bridge = makeBridge(call, (x) => frames.push(x), 'v3:fixes');
  await bridge.command({ op: 'new' });
  await bridge.command({ op: 'effort', key: createdKey, effort: 'high' });
  assert.deepEqual(
    calls.find((c) => c[0] === 'setSessionReasoning'),
    ['setSessionReasoning', createdKey, 'high'],
  );
  assert.equal(frames.filter((f) => f.type === 'view').at(-1).effort, 'high');
  assert.equal(frames.filter((f) => f.type === 'session_models').at(-1).effort, 'high');

  await bridge.command({ op: 'open_workspace', path: '' });
  assert.deepEqual(
    calls.find((c) => c[0] === 'prepareWorkspace'),
    ['prepareWorkspace', createdKey, null, { create: true }],
  );
  assert.deepEqual(
    calls.find((c) => c[1] === 'workspace:openInExplorer'),
    ['ipc:invoke', 'workspace:openInExplorer', 'C:\\ws\\lazy-dir'],
  );

  const { nativeFields } = require('../../src/gui-v3/settings.cjs');
  const fields = nativeFields({ fields: [] }, { theme: { frontend: 'v3' } });
  const frontendField = fields.find((f) => f.path === 'theme.frontend');
  assert.ok(frontendField, 'theme.frontend must be exposed in V3 settings');
  assert.deepEqual(
    frontendField.options.map((o) => o.value),
    ['v1', 'v2', 'v3'],
  );

  const fsSync = require('node:fs');
  const v2Shell = fsSync.readFileSync(
    path.resolve(__dirname, '../../src/renderer/core/frontend-shell.ts'),
    'utf8',
  );
  const v3Chat = fsSync.readFileSync(
    path.resolve(__dirname, '../../native/gui-v3/src/ui/chat.rs'),
    'utf8',
  );
  for (const slogan of ['今天，想聊些什么？', '冷峻精密的工程工作台']) {
    assert.ok(!v2Shell.includes(slogan), `V2 frontend-shell.ts still contains ${slogan}`);
    assert.ok(!v3Chat.includes(slogan), `V3 chat.rs still contains ${slogan}`);
  }
});
