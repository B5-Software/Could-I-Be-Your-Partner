/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const registerResourceIpc = require('../../src/main/ipc/resources');

test('ime:loadDict decompresses packaged zh dictionary and yields valid IME candidates', async () => {
  const handlers = new Map();
  const rootDir = path.resolve(__dirname, '../..');
  registerResourceIpc({
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    fs,
    path,
    app: { getAppPath: () => rootDir },
    dataPath: (...parts) => path.join(...parts),
    tarotDeck: [],
    tarotImagesDir: rootDir,
    userAvatarsDir: rootDir,
    getSettings: () => ({}),
    saveSettings: () => {},
    getRandomInt: () => 0,
    getRandomFloat: () => 0,
    getEntropySourceLabel: () => 'CSPRNG',
    normalizeAvatarPath: (p) => p,
    detectImageMime: () => 'image/png',
  });

  const loadDict = handlers.get('ime:loadDict');
  assert.equal(typeof loadDict, 'function', 'ime:loadDict IPC handler should be registered');

  const res = await loadDict({}, 'zh');
  assert.equal(res.ok, true, 'zh dictionary should load cleanly');
  assert.equal(typeof res.json, 'string');
  assert.ok(res.json.length > 100000, 'decompressed zh dictionary JSON should be substantial');

  // Verify the decompressed payload works with the renderer RIME-based IME engine
  const sandbox = { window: {} };
  const engineSrc = fs.readFileSync(
    path.join(rootDir, 'src/renderer/js/oskey/ime-engine.js'),
    'utf8',
  );
  vm.runInNewContext(engineSrc, sandbox);
  const engine = sandbox.window.ImeEngineInstance;
  assert.ok(engine, 'ImeEngineInstance should attach to window');

  const parsed = JSON.parse(res.json);
  engine.initZh(parsed);
  const candidates = engine.getCandidates('nihao', 10);
  assert.ok(Array.isArray(candidates) && candidates.length > 0, 'nihao should produce candidates');
  assert.equal(candidates[0].word, '你好');

  const invalid = await loadDict({}, 'fr');
  assert.equal(invalid.ok, false, 'unsupported language should return ok: false');
});
