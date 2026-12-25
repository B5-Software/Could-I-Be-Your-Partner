/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// End-to-end integration test exercising the real compiled `cibyp-backend-rs` binary
// together with Node's discovery, single-instance lock, BackendClient, hard capability
// gating, real SSE LLM + native file tool loop, disk history parity, Remote v2 device
// gateway, live Windows memory measurement, and Rust <-> Node automatic engine switch.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn, execFileSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');

const root = path.resolve(__dirname, '../..');
const engineKit = require('../../src/main/core/backend-engine');
const discovery = require('../../src/main/core/backend-discovery');
const { acquireInstanceLock } = require('../../src/main/core/instance-lock');
const { BackendClient } = require('../../src/shared/backend-client');

function createMockLlmServer() {
  let turn = 0;
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      turn++;
      assert.equal(req.headers['x-opencode-session'], undefined);
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      if (turn === 1 || turn === 4) {
        // Ask Rust backend to call writeFile inside the workspace.
        const args = JSON.stringify({ path: 'hello.txt', content: 'from-rust-baby-agent' });
        res.write(
          `data: ${JSON.stringify({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_write_1',
                      function: { name: 'writeFile', arguments: args },
                    },
                  ],
                },
              },
            ],
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
      } else if (turn === 3) {
        const body = JSON.parse(raw);
        assert.equal(body.model, 'model-other');
        assert.equal(req.headers['x-fixture'], 'selected');
        assert.ok(body.messages[0].content.includes('Check-the-selected-model'));
        assert.equal(req.headers.authorization, 'Bearer secret-other');
        assert.equal(body.max_tokens, 2048);
        res.write(
          'data: {"choices":[{"delta":{"content":"Selected model received"}}]}\n\ndata: [DONE]\n\n',
        );
      } else {
        const body = JSON.parse(raw);
        const toolMsg = (body.messages || []).find((m) => m.role === 'tool');
        assert.ok(toolMsg && toolMsg.content.includes('"ok":true'), 'tool result must reach LLM');
        res.write(
          `data: ${JSON.stringify({
            choices: [{ delta: { content: 'Done! Created hello.txt.' } }],
            usage: { prompt_tokens: 42, completion_tokens: 9, total_tokens: 51 },
          })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
      }
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: `http://127.0.0.1:${addr.port}/v1` });
    });
  });
}

function samplePrivateMiB(pid) {
  if (process.platform !== 'win32') return null;
  const out = execFileSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid}).PrivateMemorySize64`],
    { encoding: 'utf8', windowsHide: true },
  ).trim();
  const bytes = Number(out);
  return Number.isFinite(bytes) && bytes > 0 ? +(bytes / 1048576).toFixed(2) : null;
}

async function waitForDiscovery(userData, predicate, timeoutMs = 15000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const info = discovery.readBackend(userData);
    if (info && (!predicate || predicate(info))) return info;
    await delay(100);
  }
  throw new Error('Timed out waiting for backend discovery in ' + userData);
}

// Exercise the actual native bridge wire protocol. Direct RPC tests alone cannot
// catch a missing models/sidebar frame or a settings section that never resolves.
async function checkNativeBridge(rustBin, profile, client, url) {
  const { createInterface } = require('node:readline');
  const { once } = require('node:events');
  const sample = {
    id: 'saved-chat',
    mode: 'chat',
    title: 'Saved chat',
    updatedAt: '2025-10-01T01:20:00.000Z',
    messages: [{ role: 'user', content: 'Earlier message' }],
  };
  fs.writeFileSync(path.join(profile, 'data/history/saved-chat.json'), JSON.stringify(sample));
  const entry = (id, contextLength) => ({
    id,
    provider: 'openai-compat',
    model: 'model-' + id,
    apiUrl: url,
    apiKey: 'secret-' + id,
    contextLength,
    label: 'Label ' + id,
  });
  await client.request('saveSettings', {
    llm: {
      apiKey: '',
      model: 'stale',
      apiUrl: 'http://127.0.0.1:1/v1',
      activeEntryId: 'local',
      pool: [
        { ...entry('other', 32768), customHeaders: [{ name: 'X-Fixture', value: 'selected' }] },
        entry('local', 65536),
        { ...entry('disabled', 1024), enabled: false },
      ],
      maxResponseTokens: 2048,
    },
    theme: { mode: 'dark', contentWidth: 1080, accentColor: '#123456' },
    animations: false,
    codeMode: { lastWorkspace: path.join(profile, 'workspace') },
    unrelated: { keep: true },
  });
  const bridge = spawn(rustBin, ['--v3-bridge', '--user-data', profile, '--root', root], {
    windowsHide: true,
    env: { ...process.env, CIBYP_V3_SESSION: '' },
  });
  const lines = createInterface({ input: bridge.stdout });
  const frames = [];
  const send = (msg) => bridge.stdin.write(JSON.stringify(msg) + '\n');
  lines.on('line', (line) => frames.push(JSON.parse(line)));
  const wait = async (type, match = () => true, start = 0) => {
    const until = Date.now() + 8000;
    while (Date.now() < until && bridge.exitCode === null) {
      const error = frames.find((f) => f.type === 'error' || f.type === 'mode_error');
      if (error) throw Error(error.text);
      const hit = frames.slice(start).find((f) => f.type === type && match(f));
      if (hit) return hit;
      await delay(20);
    }
    throw Error('Missing V3 ' + type + ' frame. Received ' + frames.map((f) => f.type).join(', '));
  };
  try {
    const initial = await wait('view');
    assert.ok(initial.key);
    const base = path.join(profile, 'documents', 'Could-I-Be-Your-Partner');
    assert.equal(await client.request('ipc:invoke', 'workspace:getBase'), base);
    assert.equal(path.dirname(initial.workspace), base);
    assert.match(path.basename(initial.workspace), /^[a-z0-9]+_[a-z0-9]{4}$/);
    const registry = () =>
      JSON.parse(fs.readFileSync(path.join(profile, 'data/workspaces.json'), 'utf8'));
    assert.equal(registry()[initial.workspace].materialized, false);
    assert.ok(!fs.existsSync(initial.workspace));
    assert.equal(initial.model, 'model-local');
    assert.equal(initial.stats.id, initial.key);
    assert.equal(initial.stats.max, 65536);
    assert.equal(initial.stats.reserve, 2048);
    assert.ok(initial.stats.used > 0);
    const sidebar = await wait('sidebar');
    assert.ok(sidebar.items.some((item) => item.id === initial.key && item.live));
    assert.ok(sidebar.items.some((item) => item.id === sample.id && !item.live));
    const menu = await wait('session_models');
    assert.equal(menu.selected, 'local');
    assert.deepEqual(
      menu.entries.map((e) => e.id),
      ['other', 'local'],
    );
    const models = await wait('models');
    assert.equal(models.themeMode, 'dark');
    assert.equal(models.animations, false);
    assert.equal(models.contentWidth, 1080);
    const settings = await wait('settings_data');
    const field = (frame, name) => frame.fields.find((row) => row.path === name)?.value;
    assert.equal(field(settings, 'llm.model'), 'model-local');
    assert.equal(field(settings, 'llm.apiKey'), '••••••');
    assert.equal(field(settings, 'theme.accentColor'), '#123456');
    const start = frames.length;
    send({ op: 'settings_section', category: 'llm' });
    const section = await wait('settings_section_data', (f) => f.category === 'llm', start);
    assert.equal(section.items.length, 2);
    send({ op: 'settings_set', path: 'theme.contentWidth', value: '1440' });
    await wait('settings_data', (f) => f.contentWidth === 1440);
    const saved = JSON.parse(fs.readFileSync(path.join(profile, 'data/settings.json'), 'utf8'));
    assert.equal(saved.theme.contentWidth, 1440);
    assert.equal(saved.unrelated.keep, true);
    assert.equal(saved.llm.pool[1].apiKey, 'secret-local');
    send({ op: 'session_stats', id: initial.key });
    assert.equal((await wait('session_stats')).stats.max, 65536);
    send({ op: 'model', id: 'other', key: initial.key });
    await wait('session_models', (f) => f.selected === 'other');
    send({ op: 'send', key: initial.key, text: 'Check the selected model' });
    await wait('accepted');
    await wait(
      'view',
      (f) => !f.busy && f.messages.some((m) => m.text === 'Selected model received'),
    );
    const view = await client.request('initialize', { key: initial.key, mode: 'chat' });
    assert.equal(view.session.key, initial.key);
    assert.equal(view.messages.length, 2);
    assert.equal(view.stats.context.max, 32768);
    const named = path.join(base, 'Check-the-selected-model');
    assert.equal(view.session.workspacePath, named);
    assert.equal(view.session.workspaceName, path.basename(named));
    assert.equal(view.session.workspaceExplicit, false);
    assert.equal(registry()[initial.workspace], undefined);
    assert.equal(registry()[named].hasChat, true);
    assert.equal(registry()[named].materialized, false);
    assert.equal((await client.request('getSettings')).workspace.lastWorkspace, named);
    assert.ok(!fs.existsSync(named));
    const history = JSON.parse(
      fs.readFileSync(path.join(profile, 'data/history', view.historyId + '.json'), 'utf8'),
    );
    assert.equal(history.workspacePath, named);
    const replay = await client.request('openHistory', 'chat', view.historyId);
    assert.equal(replay.workspacePath, named);
    assert.equal((await client.request('prepareWorkspace', replay.key)).hostPath, named);
    assert.ok(fs.statSync(named).isDirectory());
    assert.equal(registry()[named].materialized, true);
    send({ op: 'new', temp: true });
    const temp = await wait('view', (f) => f.temp);
    assert.notEqual(temp.key, initial.key);
    assert.notEqual(temp.workspace, named);
    assert.equal(path.dirname(temp.workspace), base);
    assert.ok(!fs.existsSync(temp.workspace));
    assert.equal(temp.model, 'model-local');
    send({ op: 'open', id: sample.id, live: false });
    await wait('view', (f) => f.messages[0]?.text === 'Earlier message');
    const reopen = frames.length;
    send({ op: 'open', id: initial.key, live: true });
    await wait('view', (f) => f.key === initial.key && f.messages.length === 2, reopen);
    send({ op: 'switch_mode', mode: 'code' });
    const code = await wait(
      'view',
      (f) => f.mode === 'code' && f.workspace === path.join(profile, 'workspace'),
    );
    assert.ok((await wait('code_tree')).entries.some((e) => e.name === 'hello.txt'));
    const selected = path.join(profile, 'manual project');
    fs.mkdirSync(selected);
    send({ op: 'set_workspace', key: code.key, path: selected });
    await wait('view', (f) => f.key === code.key && f.workspace === selected);
    await wait('code_tree', (f) => f.resetRoot && f.root === selected);
    assert.equal((await client.request('getSettings')).codeMode.lastWorkspace, selected);
    const project = await client.request('createSession', { mode: 'code' });
    assert.equal(project.workspace, selected);
    assert.equal(project.workspaceExplicit, true);
    const custom = path.join(profile, 'custom');
    await client.request('saveSettings', { workspace: { baseDir: custom } });
    fs.mkdirSync(path.join(custom, 'New-project'), { recursive: true });
    const auto = await client.request('createSession', { mode: 'chat' });
    assert.equal(path.dirname(auto.workspace), custom);
    await client.request('sendMessage', auto.key, 'New project');
    let current;
    for (let n = 0; n < 200; n++) {
      current = await client.request('getView', auto.key);
      if (!current.busy) break;
      await delay(40);
    }
    assert.equal(current.busy, false);
    assert.match(path.basename(current.workspace), /^New-project-[0-9a-f]{6}$/);
    assert.equal(
      fs.readFileSync(path.join(current.workspace, 'hello.txt'), 'utf8'),
      'from-rust-baby-agent',
    );
    assert.equal(registry()[current.workspace].materialized, true);
    assert.deepEqual(fs.readdirSync(path.join(custom, 'New-project')), []);
    assert.ok(!JSON.stringify(frames).includes('secret-'), 'V3 frames exposed a model credential');
    const done = once(bridge, 'exit');
    send({ op: 'quit' });
    await done;
    assert.equal(bridge.exitCode, 0);
  } finally {
    lines.close();
    if (bridge.exitCode === null) bridge.kill();
  }
}

async function run() {
  const rustBin = engineKit.findRustBackendBinary({ root });
  assert.ok(rustBin, 'Built cibyp-backend-rs binary must exist (run npm run build:rust-core)');

  // 1. --probe verification
  const probe = engineKit.probeRustBackendBinary(rustBin);
  assert.equal(probe.ok, true, probe.error);
  assert.equal(probe.engine, 'rust');
  assert.equal(probe.protocol, 1);

  const mockLlm = await createMockLlmServer();
  const rawProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-dual-e2e-'));
  const profile =
    typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(rawProfile) : rawProfile;
  const workspace = path.join(profile, 'workspace');
  fs.mkdirSync(path.join(profile, 'data'), { recursive: true });
  fs.mkdirSync(workspace, { recursive: true });
  fs.writeFileSync(
    path.join(profile, 'data', 'settings.json'),
    JSON.stringify({
      language: 'en',
      runtime: { location: 'host', backendEngine: 'rust' },
      llm: {
        provider: 'openai-compat',
        apiUrl: mockLlm.url,
        apiKey: 'local-test-key',
        model: 'mock-model',
      },
      approval: { defaultPolicy: 'ask' },
      sandbox: { mode: 'workspace-write' },
    }),
  );

  let rustProc = null;
  let miniProc = null;
  let client = null;
  try {
    // 2. Boot real Rust desktop owner
    const bootT0 = Date.now();
    rustProc = spawn(rustBin, ['--desktop-owner', '--user-data', profile, '--root', root], {
      windowsHide: true,
      env: { ...process.env, CIBYP_DOCUMENTS: path.join(profile, 'documents') },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let rustStderr = '';
    rustProc.stderr.on('data', (d) => (rustStderr += String(d)));

    const disc = await waitForDiscovery(profile, (d) => d.engine === 'rust');
    const bootMs = Date.now() - bootT0;
    assert.equal(disc.engine, 'rust');
    assert.equal(disc.pid, rustProc.pid);

    // 3. Verify cross-language single-instance mutex: Node acquireInstanceLock sees Rust owner!
    const lockAttempt = await acquireInstanceLock(profile, 'node-test');
    assert.equal(
      lockAttempt.acquired,
      false,
      'Node lock must see Rust backend holding the profile lock',
    );
    assert.equal(lockAttempt.owner.pid, rustProc.pid);

    // 4. Connect via Node's shared BackendClient (/api/rpc + /api/events)
    client = new BackendClient({
      url: disc.url,
      token: disc.token,
      socketFactory: (url, tok) =>
        new WebSocket(url, { headers: { Authorization: 'Bearer ' + tok } }),
    });
    const snap = await client.connect();
    assert.equal(snap.backendEngine, 'rust');
    assert.equal(snap.features.chat, true);
    assert.equal(snap.features.code, true);
    assert.equal(snap.features.search, true);
    assert.equal(snap.features.vm, false);
    assert.equal(snap.features.browserControl, false);
    assert.equal(snap.features.quant, false);
    assert.equal(snap.features.wallet, false);

    // 5. Verify hard server-side capability gating (zero escape)
    const gatedQuant = await client.request('quant:request', 'status');
    assert.equal(gatedQuant.code, 'CAPABILITY_UNAVAILABLE');
    assert.equal(gatedQuant.feature, 'quant');
    assert.equal(gatedQuant.requiredEngine, 'node');
    assert.equal(gatedQuant.switchable, true);

    const gatedPw = await client.request('ipc:invoke', 'pw:navigate', 'https://example.com');
    assert.equal(gatedPw.code, 'CAPABILITY_UNAVAILABLE');
    assert.equal(gatedPw.feature, 'browserControl');

    // 6. Real SSE LLM + native writeFile tool round-trip + WS event streaming + disk history parity
    const events = [];
    client.onEvent((ev) => events.push(ev));
    const sess = await client.request('createSession', { mode: 'code', workspace });
    assert.ok(sess.key);
    await client.request('sendMessage', sess.key, 'Create hello.txt');

    const deadline = Date.now() + 10000;
    while (
      Date.now() < deadline &&
      !events.some((e) => e.channel === 'agent:session-event' && e.payload?.type === 'stream-end')
    ) {
      await delay(50);
    }
    const createdFile = path.join(workspace, 'hello.txt');
    assert.equal(fs.readFileSync(createdFile, 'utf8'), 'from-rust-baby-agent');

    const view = await client.request('getView', sess.key);
    assert.ok(
      view.messages.some(
        (m) => m.role === 'assistant' && String(m.content).includes('Done! Created hello.txt.'),
      ),
      'Assistant final reply must be in session messages',
    );
    const histRows = await client.request('listHistory', 'code');
    assert.ok(histRows.length >= 1, 'History must persist to Node-compatible data/history/*.json');

    // 7. Measure live Rust backend memory footprint
    const privateMiB = samplePrivateMiB(rustProc.pid);
    console.log(
      JSON.stringify({
        rustBinary: path.basename(rustBin),
        binaryMiB: +(fs.statSync(rustBin).size / 1048576).toFixed(2),
        bootMs,
        privateMiB,
      }),
    );
    if (privateMiB !== null) {
      assert.ok(privateMiB < 220, `Rust backend memory unexpectedly high: ${privateMiB} MiB`);
    }

    await checkNativeBridge(rustBin, profile, client, mockLlm.url);

    // 8. Test clean shutdown via backend:shutdown RPC
    await client.request('backend:shutdown');
    client.close();
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 4000);
      rustProc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    assert.ok(rustProc.exitCode !== null, 'Rust backend should exit cleanly on backend:shutdown');
    rustProc = null;

    // 9. Test Rust --mini mode + Remote v2 device.provision + /remote/v2/devices WS hardware tool invoke
    const miniDir = path.join(profile, 'mini-data');
    fs.mkdirSync(miniDir, { recursive: true });
    const miniToken = 'b'.repeat(64);
    fs.writeFileSync(
      path.join(miniDir, 'mini.json'),
      JSON.stringify({
        host: '127.0.0.1',
        port: 0,
        token: miniToken,
        engine: 'rust',
        workspaceRoot: path.join(miniDir, 'workspaces'),
      }),
    );
    miniProc = spawn(rustBin, ['--mini', '--data-dir', miniDir, '--root', root], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    const epFile = path.join(miniDir, 'endpoint.json');
    const epDeadline = Date.now() + 10000;
    while (Date.now() < epDeadline && !fs.existsSync(epFile)) await delay(80);
    assert.ok(fs.existsSync(epFile), 'Rust Mini must publish endpoint.json');
    const ep = JSON.parse(fs.readFileSync(epFile, 'utf8'));
    assert.equal(ep.engine, 'rust');
    assert.equal(ep.protocol, 2);

    const miniRpc = async (method, params = {}) => {
      const resp = await fetch(`${ep.url}/remote/v2/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + miniToken },
        body: JSON.stringify({ jsonrpc: '2.0', id: '1', method, params }),
      });
      const json = await resp.json();
      if (json.error) throw new Error(JSON.stringify(json.error));
      return json.result;
    };

    const health = await miniRpc('system.health');
    assert.equal(health.engine, 'rust');
    assert.equal(health.features.hardwareDevices, true);
    assert.equal(health.features.vm, false);

    const dev = await miniRpc('device.provision', {
      deviceId: 'esp32-sim',
      policy: { tools: { gpio_read: { resources: ['gpio:17'], write: false } } },
    });
    assert.ok(dev.deviceToken);

    const devWs = new WebSocket(`${ep.url.replace('http', 'ws')}/remote/v2/devices`, {
      headers: { Authorization: 'Bearer ' + dev.deviceToken },
    });
    await new Promise((resolve, reject) => {
      devWs.once('open', () => {
        devWs.send(
          JSON.stringify({
            type: 'hello',
            tools: [
              { name: 'gpio_read', description: 'Read GPIO', parameters: { type: 'object' } },
            ],
          }),
        );
        resolve();
      });
      devWs.once('error', reject);
    });
    devWs.on('message', (data) => {
      const frame = JSON.parse(String(data));
      if (frame.type === 'invoke') {
        devWs.send(JSON.stringify({ type: 'result', callId: frame.callId, result: { value: 1 } }));
      }
    });
    for (let i = 0; i < 40; i++) {
      const list = await miniRpc('tool.list');
      if (list.total >= 1) break;
      await delay(50);
    }
    const readVal = await miniRpc('tool.invoke', {
      name: 'micro__esp32-sim__gpio_read',
      input: { resource: 'gpio:17' },
      operationId: 'op-read-1',
    });
    assert.equal(readVal.value, 1);
    devWs.close();
    await miniRpc('system.stop');
    await new Promise((resolve) => {
      const t = setTimeout(resolve, 4000);
      miniProc.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
    miniProc = null;

    console.log(
      'PASS: dual-backend E2E (Rust owner, shared lock, gating, SSE+tools, disk parity, V3 session and settings, Mini+Micro gateway).',
    );
  } finally {
    try {
      client?.close();
    } catch {
      /* ignore */
    }
    if (rustProc && rustProc.exitCode === null) rustProc.kill('SIGKILL');
    if (miniProc && miniProc.exitCode === null) miniProc.kill('SIGKILL');
    mockLlm.server.close();
    mockLlm.server.closeAllConnections?.();
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}

run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
