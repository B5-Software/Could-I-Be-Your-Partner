/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

const { readFrontendPreference, startApp } = require('../../src/main/core/app-launcher');
const {
  buildTrayLabels,
  resolveTrayBinary,
  createNativeTray,
} = require('../../src/main/core/native-tray');

test('readFrontendPreference honors CLI flags, settings.json, and non-win32 v3 fallback', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-launcher-'));
  try {
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'data', 'settings.json'),
      JSON.stringify({ theme: { frontend: 'v3' } }),
    );
    assert.equal(readFrontendPreference(dir, [], { platform: 'win32' }), 'v3');
    assert.equal(readFrontendPreference(dir, [], { platform: 'darwin' }), 'v2');
    assert.equal(readFrontendPreference(dir, [], { platform: 'linux' }), 'v2');
    assert.equal(readFrontendPreference(dir, ['--v1'], { platform: 'win32' }), 'v1');
    assert.equal(readFrontendPreference(dir, ['--frontend=v2'], { platform: 'win32' }), 'v2');
    assert.equal(readFrontendPreference(dir, ['--electron'], { platform: 'win32' }), 'v2');
    assert.equal(readFrontendPreference(dir, ['--v3'], { platform: 'win32' }), 'v3');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startApp embeds the first native owner and retains the separate backend for Electron or headless', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-start-app-'));
  try {
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'data', 'settings.json'),
      JSON.stringify({ theme: { frontend: 'v3' } }),
    );
    const events = [];
    const ensureBackendImpl = async () => {
      events.push('backend');
      return {
        request: async () => ({ pid: 4242 }),
        close: () => events.push('client-closed'),
      };
    };
    const launchFrontendImpl = async (frontend) => {
      events.push('frontend:' + frontend);
      return { ok: true, frontend, engine: frontend === 'v3' ? 'rust' : 'electron' };
    };

    const backendOnly = await startApp(['--backend-only'], {
      userData: dir,
      platform: 'win32',
      ensureBackendImpl,
      launchFrontendImpl,
    });
    assert.equal(backendOnly.backendOnly, true);
    assert.equal(backendOnly.ownerPid, 4242);
    assert.deepEqual(events, ['backend', 'client-closed']);

    events.length = 0;
    const v3Result = await startApp([], {
      userData: dir,
      platform: 'win32',
      ensureBackendImpl,
      launchFrontendImpl,
    });
    assert.equal(v3Result.engine, 'rust');
    assert.equal(v3Result.embeddedOwner, true);
    assert.deepEqual(events, ['frontend:v3']);

    events.length = 0;
    const v2Result = await startApp(['--frontend=v2'], {
      userData: dir,
      platform: 'win32',
      ensureBackendImpl,
      launchFrontendImpl,
    });
    assert.equal(v2Result.engine, 'electron');
    assert.deepEqual(events, ['backend', 'frontend:v2', 'client-closed']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('startApp prepares the V3 Rust binary before booting the backend/tray', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-start-v3-build-'));
  try {
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'data', 'settings.json'),
      JSON.stringify({ theme: { frontend: 'v3' } }),
    );

    // Fresh start: no stale owner, build must happen before ensureBackend spawns the tray.
    const freshEvents = [];
    const fresh = await startApp(['--web'], {
      userData: dir,
      platform: 'win32',
      existingBackendImpl: async () => null,
      prepareFrontendImpl: async (_app, { beforeBuild } = {}) => {
        freshEvents.push('prepare-start');
        await beforeBuild?.({});
        freshEvents.push('cargo-build');
      },
      ensureBackendImpl: async () => {
        freshEvents.push('boot-backend');
        return {
          request: async () => ({ pid: 6001 }),
          close: () => freshEvents.push('close-new'),
        };
      },
      launchFrontendImpl: async (frontend) => {
        freshEvents.push('launch:' + frontend);
        return { ok: true, frontend, engine: 'rust' };
      },
    });
    assert.equal(fresh.ownerPid, 6001);
    assert.deepEqual(freshEvents, [
      'prepare-start',
      'cargo-build',
      'boot-backend',
      'launch:v3',
      'close-new',
    ]);

    // Stale owner/tray holding the old exe: stop it before cargo rebuilds, then boot a new owner.
    const staleEvents = [];
    const oldClient = {
      request: async (method) => {
        if (method === 'snapshot') return { pid: 999999 };
        if (method === 'backend:shutdown') {
          staleEvents.push('shutdown-old');
          return { ok: true };
        }
        return {};
      },
      close: () => staleEvents.push('close-old'),
    };
    const rebuilt = await startApp(['--web'], {
      userData: dir,
      platform: 'win32',
      existingBackendImpl: async () => ({ client: oldClient, meta: { pid: 999999 } }),
      prepareFrontendImpl: async (_app, { beforeBuild } = {}) => {
        staleEvents.push('prepare-start');
        await beforeBuild?.({});
        staleEvents.push('cargo-build');
      },
      ensureBackendImpl: async () => {
        staleEvents.push('boot-backend');
        return {
          request: async () => ({ pid: 6002 }),
          close: () => staleEvents.push('close-new'),
        };
      },
      launchFrontendImpl: async (frontend) => {
        staleEvents.push('launch:' + frontend);
        return { ok: true, frontend, engine: 'rust' };
      },
    });
    assert.equal(rebuilt.ownerPid, 6002);
    assert.deepEqual(staleEvents, [
      'prepare-start',
      'shutdown-old',
      'close-old',
      'cargo-build',
      'boot-backend',
      'launch:v3',
      'close-new',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('native-tray resolves win32/darwin binaries, labels, and JSONL round-trip', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-tray-spec-'));
  try {
    const winBin = path.join(dir, 'native/gui-v3/target/release/cibyp-gui.exe');
    const macBin = path.join(dir, 'native/macos-tray/cibyp-tray');
    const macIcon = path.join(dir, 'assets/icons/icons/trayHeartTemplate.png');
    fs.mkdirSync(path.dirname(winBin), { recursive: true });
    fs.mkdirSync(path.dirname(macBin), { recursive: true });
    fs.mkdirSync(path.dirname(macIcon), { recursive: true });
    fs.writeFileSync(winBin, '');
    fs.writeFileSync(macBin, '');
    fs.writeFileSync(macIcon, '');

    assert.deepEqual(resolveTrayBinary({ platform: 'win32', root: dir, resources: '' }), {
      command: winBin,
      args: ['--tray'],
    });
    assert.deepEqual(resolveTrayBinary({ platform: 'darwin', root: dir, resources: '' }), {
      command: macBin,
      args: ['--icon', macIcon],
    });
    assert.equal(resolveTrayBinary({ platform: 'linux', root: dir, resources: '' }), null);

    assert.equal(buildTrayLabels('zh').quit, '退出');
    assert.equal(buildTrayLabels('en').quit, 'Quit');
    assert.equal(buildTrayLabels('de').quit, 'Beenden');

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const received = [];
    const child = Object.assign(new EventEmitter(), {
      pid: 9999,
      stdin,
      stdout,
      exitCode: null,
      kill() {
        this.exitCode = 0;
        this.emit('exit', 0);
      },
    });
    const sent = [];
    stdin.on('data', (chunk) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
        sent.push(JSON.parse(line));
      }
    });
    const tray = createNativeTray({
      binary: { command: 'mock-tray', args: ['--tray'] },
      spawnProcess: () => child,
      onClick: () => received.push('click'),
      onAction: (id) => received.push('action:' + id),
    });
    assert.equal(tray.isRunning(), true);
    tray.updateMenu({ language: 'en', webuiRunning: true, voiceWakeEnabled: true });
    tray.notify('Hello', 'World');
    stdout.write('{"event":"ready"}\n{"event":"click"}\n{"event":"action","id":"quit"}\n');
    tray.destroy();

    assert.ok(sent.some((m) => m.op === 'menu' && m.labels.quit === 'Quit' && m.webuiRunning));
    assert.ok(sent.some((m) => m.op === 'notify' && m.title === 'Hello'));
    assert.ok(sent.some((m) => m.op === 'quit'));
    assert.ok(received.includes('click'));
    assert.ok(received.includes('action:quit'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('gui-v3 modules never load electron', () => {
  const dir = path.resolve(__dirname, '../../src/gui-v3');
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.cts') && !file.endsWith('.ts')) continue;
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.doesNotMatch(text, /require\(['"]electron['"]\)/, file);
  }
});

test(
  'cibyp-gui.exe --tray emits ready, accepts menu updates, and exits 0 on quit',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const releaseExe = path.resolve(__dirname, '../../native/gui-v3/target/release/cibyp-gui.exe');
    const debugExe = path.resolve(__dirname, '../../native/gui-v3/target/debug/cibyp-gui.exe');
    const exe = fs.existsSync(releaseExe) ? releaseExe : fs.existsSync(debugExe) ? debugExe : '';
    if (!exe) {
      t.skip('cibyp-gui.exe has not been built in this test job');
      return;
    }
    const child = spawn(exe, ['--tray'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const exited = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error('cibyp-gui.exe --tray did not exit within 3s'));
      }, 3000);
      child.once('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    const ready = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for tray ready')), 3000);
      rl.once('line', (line) => {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(line));
        } catch (err) {
          reject(err);
        }
      });
    });
    assert.deepEqual(ready, { event: 'ready' });
    child.stdin.write(
      JSON.stringify({
        op: 'menu',
        tooltip: 'CIBYP Tray Smoke',
        webuiRunning: true,
        voiceWakeEnabled: false,
        labels: buildTrayLabels('en'),
      }) + '\n',
    );
    child.stdin.write(JSON.stringify({ op: 'quit' }) + '\n');
    child.stdin.end();
    assert.equal(await exited, 0);
    rl.close();
  },
);

test('relaunching different frontends reuses a single backend owner and avoids duplicate Electron owner', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-relaunch-'));
  try {
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'data', 'settings.json'),
      JSON.stringify({ theme: { frontend: 'v3' } }),
    );
    let backendBoots = 0;
    const desktopOpens = [];
    const launches = [];
    const makeClient = (pid) => ({
      request: async (method, payload) => {
        if (method === 'snapshot') return { pid };
        if (method === 'desktop:open') {
          desktopOpens.push(payload);
          return { ok: true };
        }
        return { ok: true };
      },
      close() {},
    });

    // First launch boots the backend once.
    const first = await startApp(['--v3', '--web'], {
      userData: dir,
      platform: 'win32',
      existingBackendImpl: async () => null,
      ensureBackendImpl: async () => {
        backendBoots++;
        return makeClient(7001);
      },
      launchFrontendImpl: async (frontend) => {
        launches.push(frontend);
        return { ok: true, frontend, engine: frontend === 'v3' ? 'rust' : 'electron' };
      },
    });
    assert.equal(backendBoots, 1);
    assert.equal(first.ownerPid, 7001);

    // Relaunch with v2 and v1 against existing pure-Node owner: zero extra backend boots.
    for (const flag of ['--v2', '--v1']) {
      const res = await startApp([flag], {
        userData: dir,
        platform: 'win32',
        existingBackendImpl: async () => ({
          client: makeClient(7001),
          meta: { pid: 7001, native: false, desktopCapable: false },
        }),
        ensureBackendImpl: async () => {
          backendBoots++;
          return makeClient(9999);
        },
        launchFrontendImpl: async (frontend) => {
          launches.push(frontend);
          return { ok: true, frontend, engine: 'electron' };
        },
      });
      assert.equal(res.ownerPid, 7001);
    }
    assert.equal(backendBoots, 1);
    assert.deepEqual(launches, ['v3', 'v2', 'v1']);

    // Against a legacy native Electron owner, --v2 invokes desktop:open instead of spawning.
    const legacy = await startApp(['--v2'], {
      userData: dir,
      platform: 'win32',
      existingBackendImpl: async () => ({
        client: makeClient(8002),
        meta: { pid: 8002, native: true, desktopCapable: true },
      }),
      ensureBackendImpl: async () => {
        throw new Error('Should not boot a duplicate backend');
      },
      launchFrontendImpl: async () => {
        throw new Error('Should reuse existing native Electron owner');
      },
    });
    assert.equal(legacy.reusedOwner, true);
    assert.deepEqual(desktopOpens, [{ frontend: 'v2' }]);

    // Verify Electron launcher forwards --frontend-only and --frontend=<v1|v2>.
    const { launchFrontend } = require('../../src/main/core/app-launcher');
    let spawnArgsSeen = null;
    const mockChild = Object.assign(new EventEmitter(), { unref() {} });
    await launchFrontend('v2', {
      userData: dir,
      platform: 'win32',
      executable: 'mock-electron.exe',
      spawnProcess: (_bin, argv) => {
        spawnArgsSeen = argv;
        setImmediate(() => mockChild.emit('spawn'));
        return mockChild;
      },
    });
    assert.ok(spawnArgsSeen.includes('--frontend-only'));
    assert.ok(spawnArgsSeen.includes('--frontend=v2'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CIBYP-CAD display labels contain no CIPYP-CAD typo across zh/en/de and V3', () => {
  const checkedFiles = [
    'native/gui-v3/src/ui/mod.rs',
    'native/gui-v3/src/ui/panels.rs',
    'native/gui-v3/src/webview_window.rs',
    'src/shared/locales/zh-CN.json',
    'src/shared/locales/en.json',
    'src/shared/locales/de.json',
    'src/renderer/js/i18n/zh-CN.js',
    'src/renderer/js/i18n/en.js',
    'src/renderer/js/i18n/de.js',
    'src/renderer/pages/cipypcad.html',
    'src/main/ipc/cad.js',
    'src/renderer/js/tools-def.js',
    'src/renderer/js/agent.js',
  ];
  const root = path.resolve(__dirname, '../..');
  for (const rel of checkedFiles) {
    const content = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(!content.includes('CIPYP-CAD'), `Found CIPYP-CAD typo in ${rel}`);
  }
});

test('main process guards async native tray startup and broadcasts tray:state to V3 bridge', () => {
  const root = path.resolve(__dirname, '../..');
  const mainSrc = fs.readFileSync(path.join(root, 'src/main/main.ts'), 'utf8');
  const bridgeSrc = fs.readFileSync(path.join(root, 'src/gui-v3/bridge.cts'), 'utf8');
  assert.match(mainSrc, /let nativeTrayStarting = false;/);
  assert.match(mainSrc, /eventBus\?\.publish\('tray:state'/);
  assert.match(
    mainSrc,
    /getTrayManaged:\s*\(\)\s*=>[\s\S]{0,120}nativeTrayStarting[\s\S]{0,120}appTray/,
  );
  assert.match(bridgeSrc, /if \(channel === 'tray:state'\)/);
  assert.match(bridgeSrc, /type: 'tray_prefs',\s*ownerTray: Boolean\(payload\?\.managed\)/);
});

test('frontend-window resolves real preload IPC channels and handles Rust backend desktop endpoint', () => {
  const root = path.resolve(__dirname, '../..');
  const compiledApiFacade = path.join(root, 'build/backend/preload/api-facade.js');
  const compiledSplashPreload = path.join(root, 'build/backend/preload/splash-preload.js');
  const combined =
    fs.readFileSync(compiledApiFacade, 'utf8') +
    '\n' +
    fs.readFileSync(compiledSplashPreload, 'utf8');
  const channels = new Set(
    [...combined.matchAll(/ipcRenderer\.(?:invoke|send)\(['"]([^'"]+)['"]/g)].map((m) => m[1]),
  );
  assert.ok(channels.has('app:renderer-ready'), 'app:renderer-ready must be discovered');
  assert.ok(channels.has('settings:get'), 'settings:get must be discovered');
  assert.ok(channels.has('runtime:getLocation'), 'runtime:getLocation must be discovered');
  assert.ok(channels.size > 400, `Expected >400 discovered IPC channels, got ${channels.size}`);

  const fwSrc = fs.readFileSync(path.join(root, 'src/main/frontend-window.ts'), 'utf8');
  assert.match(fwSrc, /path\.join\(__dirname,\s*'\.\.\/preload',\s*file\)/);
  assert.match(fwSrc, /addr\.engine === 'rust'/);
  assert.match(fwSrc, /app\.getAppMetrics\(\)/);
  assert.match(fwSrc, /ensureReconnected/);

  const { DEFAULT_PRELOAD, loadPreloadApi } = require('../../src/agent/preload-api');
  const api = loadPreloadApi(
    {
      invoke: async () => ({}),
      send: () => {},
      on: () => {},
      off: () => {},
    },
    { preloadPath: DEFAULT_PRELOAD },
  );
  assert.equal(typeof api.getSettings, 'function');
  assert.equal(typeof api.rendererReady, 'function');
});
