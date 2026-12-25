/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Measure the real bridge/owner process from outside. No --expose-gc,
// inspector, heap limit, working-set trimming or test preload in the owner.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { execFileSync, spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { createInterface } = require('node:readline');
const assert = require('node:assert/strict');
const modelIndex = require('../../src/main/services/model-index');
const root = path.resolve(__dirname, '../..');
const flags = process.argv.slice(2);
const option = (name) => flags.find((v) => v.startsWith('--' + name + '='))?.slice(name.length + 3);
const node = option('node') || path.join(root, 'assets/node', 'win-' + process.arch, 'node.exe');

function fixture() {
  const file = option('catalog');
  if (file) return JSON.parse(fs.readFileSync(file)).data;
  return Object.fromEntries(
    Array.from({ length: 330 }, (_, i) => [
      'gateway-' + i,
      {
        api: 'https://gateway-' + i + '.invalid/',
        models: Object.fromEntries(
          Array.from({ length: 33 }, (_, j) => [
            'fixture-' + (i * 33 + j),
            {
              reasoning: true,
              limit: { context: 131072 + j, output: 32768 },
              cost: { input: 1, output: j + i },
              description: 'fixture'.repeat(75),
            },
          ]),
        ),
      },
    ]),
  );
}

async function run() {
  if (process.platform !== 'win32') throw Error('This test measures Windows private bytes');
  if (!fs.existsSync(node)) throw Error('Prepare the local CLI runtime first');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-owner-memory-'));
  const data = path.join(profile, 'data');
  const workspace = path.join(profile, 'workspace');
  const documents = path.join(profile, 'documents');
  let child,
    timer,
    stderr = '';
  const samples = {};
  try {
    for (const dir of [data, documents, workspace]) fs.mkdirSync(dir);
    const models = path.join(data, 'models-dev.json');
    const now = Date.now();
    if (flags.includes('--no-index'))
      fs.writeFileSync(models, JSON.stringify({ data: fixture(), fetchedAt: now }));
    else modelIndex.build(fs, models, fixture(), now, true);
    fs.writeFileSync(
      path.join(data, 'settings.json'),
      JSON.stringify({
        onboardingCompleted: true,
        runtime: { location: 'host' },
        trayEnabled: false,
        closeToTray: 'never',
        updates: { autoCheckEnabled: false },
        notifications: { enabled: false },
        voice: { wakeEnabled: false },
        automaticMemory: { enabled: false },
        decision: { enabled: false },
        codeMode: { lastWorkspace: workspace },
        theme: { frontend: 'v3', mode: 'light' },
        llm: {
          ...(flags.includes('--refresh')
            ? {}
            : { opencodeVersion: { version: '2.0.30', fetchedAt: now } }),
          provider: 'openai-compat',
          apiUrl: 'http://127.0.0.1:1/v1',
          apiKey: 'local-fixture',
          model: 'fixture-1',
        },
      }),
    );
    child = spawn(node, ['--optimize-for-size', 'src/gui-v3/bridge.cjs', '--live'], {
      cwd: root,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, CIBYP_USER_DATA: profile, CIBYP_DOCUMENTS: documents },
    });
    const lines = createInterface({ input: child.stdout });
    child.stderr.on('data', (b) => {
      stderr = (stderr + b).slice(-2000);
    });
    timer = setTimeout(() => child.kill(), 90000);
    const send = (frame) => child.stdin.write(JSON.stringify(frame) + '\n');
    const next = (type, request) =>
      new Promise((resolve, reject) => {
        const onLine = (line) => {
          const frame = JSON.parse(line);
          if (frame.type !== type) return;
          lines.off('line', onLine);
          child.off('exit', failed);
          resolve(frame);
        };
        const failed = () => reject(Error('Exited before ' + type + '\n' + stderr));
        lines.on('line', onLine);
        child.once('exit', failed);
        if (request) send(request);
      });
    function sample(phase) {
      const bytes = Number(
        execFileSync(
          'powershell.exe',
          [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            '(Get-Process -Id ' + child.pid + ').PrivateMemorySize64',
          ],
          { encoding: 'utf8', windowsHide: true },
        ),
      );
      assert.ok(bytes > 0);
      samples[phase] = +(bytes / 1048576).toFixed(2);
    }
    const connection = await next('connection');
    assert.equal(connection.ownerPid, child.pid);
    sample('connected');
    await delay(2500);
    sample('ready');
    await delay(12500);
    sample('idle');
    if (!flags.includes('--idle-only')) {
      if (!flags.includes('--skip-ime'))
        for (let i = 0; i < 2; i++) {
          const { keyboard } = await next('ime_data', {
            op: 'ime',
            action: 'key',
            key: 'n',
            token: i + 1,
            mode: 'zh',
          });
          assert.equal(keyboard.preedit, 'n');
          sample('ime' + i);
          send({ op: 'ime', action: 'close' });
          await delay(1000);
          sample('dismissed' + i);
        }
      if (!flags.includes('--skip-settings')) {
        for (let i = 0; i < 8; i++) await next('settings_data', { op: 'settings_load' });
        await next('tools_data', { op: 'tools_load' });
        sample('tools');
      }
      await delay(15000);
      sample('afterUse');
    }
    console.log(JSON.stringify({ node, flags, privateMiB: samples }));
    if (option('target')) {
      const target = Number(option('target'));
      for (const key of ['idle', 'afterUse'])
        if (key in samples) assert.ok(samples[key] < target, key + ' exceeded ' + target + ' MiB');
    }
  } finally {
    if (child?.pid && child.exitCode === null && child.signalCode === null) {
      child.stdin.end('{"op":"quit","force":true}\n');
      await once(child, 'exit');
    }
    clearTimeout(timer);
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  }
}
run().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
