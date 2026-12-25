/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const caps = require('../../src/shared/backend-capabilities');
const engineKit = require('../../src/main/core/backend-engine');
const { BackendServer } = require('../../src/main/core/backend-server');
const { createBackendDispatch } = require('../../src/main/core/backend-dispatch');
const { createEventBus } = require('../../src/main/core/event-bus');

test('backend capabilities manifest distinguishes full Node and lightweight Rust features consistently', () => {
  assert.equal(caps.normalizeEngine('rs'), 'rust');
  assert.equal(caps.normalizeEngine('baby'), 'rust');
  assert.equal(caps.normalizeEngine('nodejs'), 'node');
  assert.equal(caps.normalizeEngine('unknown', 'node'), 'node');

  const nodeFeatures = caps.featuresForEngine('node');
  const rustFeatures = caps.featuresForEngine('rust');
  assert.equal(nodeFeatures.chat, true);
  assert.equal(nodeFeatures.vm, true);
  assert.equal(nodeFeatures.browserControl, true);
  assert.equal(nodeFeatures.quant, true);
  assert.equal(nodeFeatures.wallet, true);

  assert.equal(rustFeatures.chat, true);
  assert.equal(rustFeatures.code, true);
  assert.equal(rustFeatures.babe, true);
  assert.equal(rustFeatures.search, true);
  assert.equal(rustFeatures.terminal, true);
  assert.equal(rustFeatures.mcp, true);
  assert.equal(rustFeatures.remoteV2, true);
  assert.equal(rustFeatures.hardwareDevices, true);
  assert.equal(rustFeatures.vm, false);
  assert.equal(rustFeatures.browserControl, false);
  assert.equal(rustFeatures.computerUse, false);
  assert.equal(rustFeatures.dsPlugins, false);
  assert.equal(rustFeatures.quant, false);
  assert.equal(rustFeatures.wallet, false);

  assert.equal(caps.featureForChannel('pw:navigate'), 'browserControl');
  assert.equal(caps.featureForChannel('vm:start'), 'vm');
  assert.equal(caps.featureForChannel('ds:listPlugins'), 'dsPlugins');
  assert.equal(caps.featureForRpc('quant:request'), 'quant');
  assert.equal(caps.featureForTool('ds__demo__ping'), 'dsPlugins');
  assert.equal(caps.featureForTool('pw_click'), 'browserControl');

  const err = caps.capabilityErrorPayload('browserControl', 'node');
  assert.equal(err.ok, false);
  assert.equal(err.code, 'CAPABILITY_UNAVAILABLE');
  assert.equal(err.feature, 'browserControl');
  assert.equal(err.requiredEngine, 'node');
  assert.equal(err.switchable, true);
});

test('readPreferredEngine applies CLI > env > settings.json > node precedence and switch session handoff is one-shot', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-engine-pref-'));
  try {
    fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(tmp, 'data', 'settings.json'),
      JSON.stringify({ runtime: { backendEngine: 'rust' } }),
    );
    assert.equal(engineKit.readPreferredEngine(tmp, [], {}), 'rust');
    assert.equal(engineKit.readPreferredEngine(tmp, [], { CIBYP_BACKEND_ENGINE: 'node' }), 'node');
    assert.equal(
      engineKit.readPreferredEngine(tmp, ['--engine=rust'], { CIBYP_BACKEND_ENGINE: 'node' }),
      'rust',
    );

    const serverA = new BackendServer({ dispatch: () => ({}), eventBus: createEventBus() });
    serverA.sessions.set('a'.repeat(48), { expires: Date.now() + 60000 });
    const exported = serverA.exportSwitchSessions();
    assert.equal(exported.length, 1);

    engineKit.writeSwitchSession(tmp, exported, { running: true, host: '127.0.0.1', port: 3456 });
    const handoff = engineKit.consumeSwitchSession(tmp);
    assert.equal(handoff.web.running, true);
    assert.equal(handoff.web.port, 3456);
    assert.equal(handoff.sessions.length, 1);
    assert.equal(engineKit.consumeSwitchSession(tmp), null);

    const serverB = new BackendServer({ dispatch: () => ({}), eventBus: createEventBus() });
    assert.equal(serverB.importSwitchSessions(handoff.sessions), 1);
    assert.equal(serverB.sessions.has('a'.repeat(48)), true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('performEngineSwitch enforces probe, busy/trading guards, persists preference, exports web sessions, and spawns replacement', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-engine-switch-'));
  const fakeRustBin = path.join(tmp, engineKit.rustBinaryName());
  fs.writeFileSync(fakeRustBin, 'stub');
  try {
    const events = [];
    const eventBus = createEventBus();
    eventBus.subscribe('backend:switching', (payload) => events.push(payload));

    // 1. Missing/failing probe refuses switch
    const missingRes = await engineKit.performEngineSwitch({
      currentEngine: 'node',
      targetEngine: 'rust',
      userData: tmp,
      env: { CIBYP_RUST_BACKEND_BIN: fakeRustBin },
      probeRust: () => ({ ok: false, error: 'corrupt binary' }),
    });
    assert.equal(missingRes.ok, false);
    assert.equal(missingRes.code, 'ENGINE_UNAVAILABLE');

    // 2. Busy session blocks without force
    const busyRes = await engineKit.performEngineSwitch({
      currentEngine: 'node',
      targetEngine: 'rust',
      userData: tmp,
      env: { CIBYP_RUST_BACKEND_BIN: fakeRustBin },
      probeRust: () => ({ ok: true, engine: 'rust', protocol: 1 }),
      runtime: { listSessions: () => [{ key: 's1', busy: true }] },
    });
    assert.equal(busyRes.ok, false);
    assert.equal(busyRes.code, 'RESOURCE_BUSY');

    // 3. Active trading guard blocks switch
    const tradeRes = await engineKit.performEngineSwitch({
      currentEngine: 'node',
      targetEngine: 'rust',
      userData: tmp,
      env: { CIBYP_RUST_BACKEND_BIN: fakeRustBin },
      probeRust: () => ({ ok: true, engine: 'rust', protocol: 1 }),
      runtime: { listSessions: () => [] },
      dispatch: {
        reserveTradingRestart: () => {
          throw new Error('UPDATE_TRADING_EXCHANGE_PENDING');
        },
      },
    });
    assert.equal(tradeRes.ok, false);
    assert.equal(tradeRes.code, 'UPDATE_TRADING_EXCHANGE_PENDING');

    // 4. Clean forced switch persists setting, exports WebUI sessions, broadcasts event, and spawns Rust binary
    const stopped = [];
    let savedEngine = '';
    const spawned = [];
    let shutdownCalled = false;
    const okRes = await engineKit.performEngineSwitch({
      currentEngine: 'node',
      targetEngine: 'rust',
      force: true,
      userData: tmp,
      env: { CIBYP_RUST_BACKEND_BIN: fakeRustBin },
      probeRust: () => ({ ok: true, engine: 'rust', protocol: 1 }),
      runtime: {
        listSessions: () => [{ key: 's1', busy: true }],
        stop: async (k) => stopped.push(k),
      },
      eventBus,
      webControlService: {
        status: () => ({ running: true, host: '127.0.0.1', port: 3456 }),
        backend: {
          exportSwitchSessions: () => [{ token: 't'.repeat(40), expires: Date.now() + 60000 }],
        },
      },
      saveEngineSetting: async (engine) => {
        savedEngine = engine;
      },
      spawnProcess: (exe, args) => {
        spawned.push({ exe, args });
        return { unref() {} };
      },
      shutdownCurrent: () => {
        shutdownCalled = true;
      },
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.switching, true);
    assert.equal(okRes.to, 'rust');
    assert.deepEqual(stopped, ['s1']);
    assert.equal(savedEngine, 'rust');
    assert.equal(events.length, 1);
    assert.equal(events[0].to, 'rust');
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0].exe, fakeRustBin);
    assert.ok(spawned[0].args.includes('--desktop-owner'));
    assert.ok(spawned[0].args.includes('--wait-pid'));
    assert.ok(spawned[0].args.includes('--web'));

    const handoff = engineKit.consumeSwitchSession(tmp);
    assert.equal(handoff.web.port, 3456);
    assert.equal(handoff.sessions.length, 1);

    await new Promise((r) => setTimeout(r, 160));
    assert.equal(shutdownCalled, true);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('backend-dispatch and remote v2 expose backendEngine, capabilities, and switchEngine RPCs', async () => {
  const eventBus = createEventBus();
  let switchedTo = '';
  const dispatch = createBackendDispatch({
    runtime: {
      listSessions: () => [],
      getView: () => ({}),
      setExternalToolService: () => {},
    },
    bridge: { invoke: async () => ({}), send: () => {}, on: () => {}, off: () => {} },
    eventBus,
    backendEngine: 'node',
    getAvailableEngines: () => ({ node: true, rust: true, rustPath: '/fake/cibyp-backend-rs' }),
    switchEngine: async ({ targetEngine }) => {
      switchedTo = targetEngine;
      return { ok: true, switching: true, from: 'node', to: targetEngine };
    },
  });

  const snap = await dispatch({ method: 'snapshot', args: [{ metadataOnly: true }] });
  assert.equal(snap.backendEngine, 'node');
  assert.equal(snap.availableEngines.rust, true);
  assert.equal(snap.features.quant, true);
  assert.equal(snap.features.vm, true);

  const capInfo = await dispatch({ method: 'backend:capabilities', args: [] });
  assert.equal(capInfo.backendEngine, 'node');
  assert.equal(capInfo.features.chat, true);

  const switchRes = await dispatch({
    method: 'backend:switchEngine',
    args: [{ engine: 'rust', force: false }],
  });
  assert.equal(switchRes.ok, true);
  assert.equal(switchedTo, 'rust');

  const health = await dispatch.remote.handle(
    { jsonrpc: '2.0', id: 'h1', method: 'system.health', params: {} },
    { id: 'test', scopes: ['system.read'] },
  );
  assert.equal(health.result.engine, 'node');
  assert.equal(health.result.features.hardwareDevices, true);

  switchedTo = '';
  const remoteSwitch = await dispatch.remote.handle(
    {
      jsonrpc: '2.0',
      id: 's1',
      method: 'system.switchEngine',
      params: { engine: 'rust', operationId: 'op-switch-1' },
    },
    { id: 'test', scopes: ['system.manage'] },
  );
  assert.equal(remoteSwitch.result.ok, true);
  assert.equal(switchedTo, 'rust');
});
