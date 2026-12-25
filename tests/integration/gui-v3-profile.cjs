/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path'),
  { spawn } = require('node:child_process');
const { once } = require('node:events');
const assert = require('node:assert/strict');
async function run() {
  const rust = process.argv.includes('--rust');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-v3-profile-'));
  try {
    const docs = path.join(dir, 'documents');
    fs.mkdirSync(docs);
    fs.mkdirSync(path.join(dir, 'data'));
    fs.writeFileSync(
      path.join(dir, 'data/settings.json'),
      JSON.stringify({
        onboardingCompleted: true,
        runtime: { location: 'host', backendEngine: rust ? 'rust' : 'node' },
        theme: { mode: 'dark' },
        updates: { autoCheckEnabled: false },
        voice: { wakeEnabled: false },
        llm: {
          provider: 'openai-compat',
          apiUrl: 'http://127.0.0.1:1/v1',
          model: 'fixture',
          apiKey: 'local',
          ...(rust && {
            activeEntryId: 'fixture-pool',
            pool: [
              {
                id: 'fixture-pool',
                provider: 'openai-compat',
                apiUrl: 'http://127.0.0.1:1/v1',
                model: 'selected',
                contextLength: 65536,
              },
            ],
          }),
        },
      }),
    );
    const proc = spawn(
      path.resolve(__dirname, '../../native/gui-v3/target/release/cibyp-gui.exe'),
      ['--hidden-test'],
      { windowsHide: true, env: { ...process.env, CIBYP_USER_DATA: dir, CIBYP_DOCUMENTS: docs } },
    );
    const [code] = await once(proc, 'exit');
    assert.equal(code, 0);
    const [a, b] = [502, 503].map((n) =>
      JSON.parse(fs.readFileSync(path.join(dir, 'sample-' + n + '.json'), 'utf8')),
    );
    console.log({ a, b });
    if (rust) {
      assert.equal(b.backend, 'rust');
      assert.ok(b.ready && b.shared && b.model && b.modelSelected);
      assert.ok(b.settingsLoaded && b.activeInSidebar);
      assert.equal(b.contextMax, 65536);
      assert.equal(b.themeMode, 'dark');
    } else {
      assert.ok(b.ready && !b.shared && b.model);
      assert.equal(b.node, null, 'Home should release its metadata reader');
    }
    for (const name of ['gui']) {
      const stats = b[name];
      console.log(
        name,
        'working set MiB',
        (stats.workingSet / 1048576).toFixed(2),
        'private commit MiB',
        (stats.private / 1048576).toFixed(2),
        'CPU milliseconds in six seconds',
        (stats.cpuMicros - a[name].cpuMicros) / 1000,
      );
    }
  } finally {
    await new Promise((resolve) => setTimeout(resolve, 2500));
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }
}
run().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
