/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { once } = require('node:events');
const root = path.resolve(__dirname, '../..');

async function run() {
  const reference = process.argv.includes('--v2-reference');
  const comprehensive = process.argv.includes('--all-settings');
  const ime =
    comprehensive &&
    ['zh.json.gz', 'en.js', 'de.js'].every((file) =>
      fs.existsSync(path.join(root, 'assets', 'ime', 'ime-dict-' + file)),
    );
  const mode = process.argv.includes('--debug') ? 'debug' : 'release';
  const executable = path.join(root, 'native/gui-v3/target', mode, 'cibyp-gui.exe');
  const cache = path.join(root, '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const profile = fs.mkdtempSync(path.join(cache, 'gui-v3-test-'));
  const workspace = path.join(profile, 'workspace');
  const fullCode = process.argv.includes('--codeoss');
  fs.writeFileSync(path.join(profile, '.v3-test-profile'), fullCode ? 'codeoss' : 'isolated');
  for (const dir of ['data', 'documents', 'workspace']) fs.mkdirSync(path.join(profile, dir));
  fs.writeFileSync(path.join(workspace, 'example.md'), '# V3 shared workspace\n');
  if (fullCode) {
    const { CodeOSSWebService } = require('../../src/main/services/codeoss-web');
    const cacheService = new CodeOSSWebService({
      bridge: { getSettings: () => ({ resources: { mirror: 'official' } }) },
      dataDirectory: path.join(cache, 'v3-fixtures'),
    });
    const archive = await cacheService.archive('win32-x64');
    const downloads = path.join(profile, 'data', 'codeoss-web', 'downloads');
    fs.mkdirSync(downloads, { recursive: true });
    fs.copyFileSync(archive, path.join(downloads, path.basename(archive)));
  }
  let requests = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    requests++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'fixture',
        model: 'fixture',
        choices: [
          {
            message: {
              role: 'assistant',
              content:
                'The same task continued across both interfaces.\n\n| Interface | Backend |\n| --- | --- |\n| V1 | Shared |\n| V2 | Shared |',
            },
            finish_reason: 'stop',
          },
        ],
        usage: reference
          ? { prompt_tokens: 32, completion_tokens: 20, total_tokens: 52 }
          : { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 },
      }),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  fs.writeFileSync(
    path.join(profile, 'data/settings.json'),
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
      animations: false,
      modalAnimations: false,
      codeMode: { lastWorkspace: workspace },
      theme: {
        frontend: reference ? 'v2' : 'v1',
        mode: 'light',
        backgroundColor: '#f7f8fa',
        accentColor: '#3d4148',
      },
      llm: {
        provider: 'openai-compat',
        apiUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
        apiKey: 'local-fixture',
        model: 'Fixture model',
        streamResponses: false,
        maxContextLength: reference ? 131072 : 32768,
        maxResponseTokens: reference ? 8192 : 1024,
      },
    }),
  );
  const proc = spawn(
    executable,
    [
      '--desktop-test',
      ...(reference ? ['--v2-reference'] : []),
      ...(comprehensive ? ['--all-settings'] : []),
      ...(ime ? ['--test-ime'] : []),
    ],
    {
      cwd: root,
      windowsHide: true,
      env: {
        ...process.env,
        CIBYP_USER_DATA: profile,
        CIBYP_DOCUMENTS: path.join(profile, 'documents'),
        npm_node_execpath: process.execPath,
      },
    },
  );
  proc.stderr.pipe(process.stderr);
  const timer = setTimeout(() => proc.kill(), comprehensive ? 360000 : 180000);
  const read = (file) =>
    fs.existsSync(path.join(profile, file))
      ? fs.readFileSync(path.join(profile, file), 'utf8')
      : '';
  const cleanup = async () => {
    for (let i = 0; i < 8; i++) {
      try {
        fs.rmSync(profile, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 400));
      }
    }
  };
  try {
    const [code] = await once(proc, 'exit');
    const info = JSON.parse(read('v3-result.json') || '{}');
    console.log(
      '[V3 desktop]',
      JSON.stringify({
        ok: info.ok,
        engine: info.engine,
        guiPrivateMiB: info.guiPrivateMiB,
        nodePrivateMiB: info.metrics?.nodePrivateMiB,
        gdiObjects: info.metrics?.gdiObjects,
        webviewCountDuringMain: info.webviewCountDuringMain,
        surfaceTest: info.surfaceTest,
        errors: info.errors,
      }),
      { requests },
    );
    assert.equal(code, 0);
    assert.equal(read('v3-error.txt'), '');
    assert.ok(info.ok, info.error || JSON.stringify(info.errors) || 'No result');
    assert.equal(info.engine, 'pure-rust-win32-tiny-skia');
    assert.ok(info.animationPaints >= 2, 'Expected intermediate animation frames in WM_PAINT');
    console.log(
      '[V3 desktop] Sidebar animation',
      info.animationPaints,
      'intermediate frames, intervals (ms)',
      info.animationIntervalsMs,
    );
    assert.ok(
      typeof info.guiPrivateMiB === 'number' && info.guiPrivateMiB > 0 && info.guiPrivateMiB < 80,
      'Expected pure-Rust GUI private RAM < 80 MiB, got ' + info.guiPrivateMiB,
    );
    assert.equal(
      info.webviewCountDuringMain,
      0,
      'Expected 0 msedgewebview2.exe processes during main window, got ' +
        info.webviewCountDuringMain,
    );
    assert.equal(
      info.surfaceTest?.ok,
      true,
      'On-demand WebView2 surface test failed: ' + JSON.stringify(info.surfaceTest),
    );
    assert.ok(requests > 0, 'No request made to local test provider');
    assert.deepEqual(info.errors, []);
    for (const name of [
      'cas',
      'cas-plane',
      'cas-space',
      'minimized',
      'terminal-many',
      'terminal-next',
    ])
      assert.ok(
        fs.existsSync(path.join(profile, 'v3-native-' + name + '.png')),
        'Missing ' + name + ' screenshot',
      );
    if (comprehensive) {
      assert.ok(
        fs.existsSync(path.join(profile, 'v3-native-keyboard.png')),
        'Missing keyboard screenshot',
      );
      if (ime) {
        assert.ok(
          fs.existsSync(path.join(profile, 'v3-native-keyboard-candidates.png')),
          'No Pinyin candidates',
        );
        assert.ok(
          fs.existsSync(path.join(profile, 'v3-native-keyboard-de.png')),
          'No German keyboard',
        );
      }
      const { categories } = require('../../src/shared/generated/settings-catalog.json');
      for (const { id } of categories) {
        const name = id === 'theme' ? 'settings' : id === 'debug' ? 'debug' : 'settings-' + id;
        assert.ok(
          fs.existsSync(path.join(profile, 'v3-native-' + name + '.png')),
          'Missing settings screenshot for ' + id,
        );
      }
    }
    fs.mkdirSync(path.join(cache, 'screenshots'), { recursive: true });
    for (const file of fs.readdirSync(profile).filter((f) => /^v3-[a-z0-9-]+\.png$/.test(f)))
      fs.copyFileSync(path.join(profile, file), path.join(cache, 'screenshots', file));
    fs.writeFileSync(path.join(cache, 'v3-result.json'), JSON.stringify(info, null, 2));
    console.log('[V3 desktop] PASS', {
      guiPrivateMiB: info.guiPrivateMiB,
      webviewCountDuringMain: info.webviewCountDuringMain,
    });
  } catch (error) {
    console.error(
      'Test profile:',
      profile,
      read('v3-error.txt'),
      read('v3-backend.log').slice(-1000),
    );
    throw error;
  } finally {
    clearTimeout(timer);
    server.close();
    if (!process.argv.includes('--keep-profile')) await cleanup();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
