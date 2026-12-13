/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');
const { pruneCache } = require('../../packages/npm/lib/runtime.cjs');
const { registerDesktop } = require('../../packages/npm/lib/desktop.cjs');
const { AppUpdates } = require('../../src/main/services/app-updates');

test('pruneCache deletes old npm runtimes, old launchers, and stale archives while keeping active runtime', async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-prune-cache-'));
  t.after(() => fs.rm(base, { recursive: true, force: true }));

  const keepRuntime = '1.10.0-alpha.9-win32-x64-111111111111';
  const oldRuntime = '1.10.0-alpha.8-win32-x64-222222222222';
  const keepLauncher = 'launcher-1.10.0-alpha.9-aaaaaaaaaaaa';
  const oldLauncher = 'launcher-1.10.0-alpha.7-bbbbbbbbbbbb';

  await fs.mkdir(path.join(base, keepRuntime), { recursive: true });
  await fs.mkdir(path.join(base, oldRuntime), { recursive: true });
  await fs.mkdir(path.join(base, keepLauncher), { recursive: true });
  await fs.mkdir(path.join(base, oldLauncher), { recursive: true });
  await fs.mkdir(path.join(base, '1.10.0-alpha.9.staging-deadbeef'), { recursive: true });
  await fs.writeFile(path.join(base, 'current.json'), '{"channel":"preview"}');
  await fs.writeFile(path.join(base, '1.10.0-alpha.9.archive-abc.tar.gz'), 'stale archive');
  await fs.writeFile(path.join(base, 'download.part'), 'stale part');

  const res = await pruneCache(base, {
    keepRuntimeDir: keepRuntime,
    keepLauncherDir: keepLauncher,
  });
  assert.ok(res.removed.includes(oldRuntime));
  assert.ok(res.removed.includes(oldLauncher));
  assert.ok(res.removed.includes('1.10.0-alpha.9.archive-abc.tar.gz'));
  assert.ok(res.removed.includes('download.part'));

  const remaining = (await fs.readdir(base)).sort();
  assert.deepEqual(remaining, ['current.json', keepRuntime, keepLauncher].sort());
});

test('npm registerDesktop cleanly overwrites manual CIBYP shortcuts while preserving unrelated apps', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-conflict-desktop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const env = {
    XDG_DATA_HOME: path.join(root, 'xdg'),
    CIBYP_CACHE_DIR: path.join(root, 'cache'),
  };
  const runtime = {
    directory: path.join(env.CIBYP_CACHE_DIR, 'next'),
    asset: {
      resources: 'CIBYP.app/Contents/Resources',
      node: 'CIBYP.app/Contents/Resources/node/node',
      entry: 'CIBYP.app/Contents/Resources/cli/launch.cjs',
      executable: 'CIBYP.app/Contents/MacOS/CIBYP',
    },
  };
  const run = async () => {};

  // Linux: manual CIBYP desktop entry (without X-CIBYP-Managed=npm) gets overwritten cleanly
  const appsDir = path.join(env.XDG_DATA_HOME, 'applications');
  await fs.mkdir(appsDir, { recursive: true });
  const desktopFile = path.join(appsDir, 'cibyp.desktop');
  await fs.writeFile(
    desktopFile,
    '[Desktop Entry]\nName=Could I Be Your Partner\nStartupWMClass=could-i-be-your-partner\nExec=/opt/cibyp/cibyp\n',
  );
  await registerDesktop(runtime, { platform: 'linux', env, home: root, run });
  assert.match(await fs.readFile(desktopFile, 'utf8'), /X-CIBYP-Managed=npm/);

  // Linux: unrelated desktop entry is still protected
  await fs.writeFile(desktopFile, '[Desktop Entry]\nName=Unrelated App\nExec=/usr/bin/other\n');
  await assert.rejects(
    registerDesktop(runtime, { platform: 'linux', env, home: root, run }),
    /not managed by CIBYP/,
  );

  // macOS: manual CIBYP.app bundle (with org.b5-software.cibyp in Info.plist) gets overwritten cleanly
  const macApps = path.join(root, 'Applications');
  const macApp = path.join(macApps, 'Could I Be Your Partner.app');
  await fs.mkdir(path.join(macApp, 'Contents'), { recursive: true });
  await fs.writeFile(
    path.join(macApp, 'Contents/Info.plist'),
    '<plist><dict><key>CFBundleIdentifier</key><string>org.b5-software.cibyp</string></dict></plist>',
  );
  await registerDesktop(runtime, {
    platform: 'darwin',
    env: { ...env, CIBYP_DESKTOP_DIR: macApps },
    home: root,
    run,
  });
  assert.equal(await fs.readFile(path.join(macApp, '.cibyp-managed'), 'utf8'), 'npm');
});

test(
  'Windows Remove-CibypNpmConflict removes CIBYP npm shims and cache while preserving other npm globals',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-win-conflict-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const npmDir = path.join(root, 'npm');
    const localApp = path.join(root, 'local');
    const startMenu = path.join(root, 'startmenu');
    await fs.mkdir(path.join(npmDir, 'node_modules/cibyp'), { recursive: true });
    await fs.mkdir(path.join(localApp, 'cibyp/npm/1.0.0-win32-x64'), { recursive: true });
    await fs.mkdir(startMenu, { recursive: true });
    await fs.writeFile(
      path.join(npmDir, 'node_modules/cibyp/package.json'),
      JSON.stringify({ name: 'cibyp', version: '1.0.0' }),
    );
    await fs.writeFile(path.join(npmDir, 'cibyp.cmd'), '@echo cibyp');
    await fs.writeFile(path.join(npmDir, 'cibyp-tui.cmd'), '@echo tui');
    await fs.writeFile(path.join(npmDir, 'other-tool.cmd'), '@echo keep me');

    const ps = `$ErrorActionPreference='Stop'; . './build/cli/path-management.ps1'; Remove-CibypNpmConflict -NpmGlobalDir '${npmDir}' -LocalAppDataDir '${localApp}' -StartMenuProgramsDir '${startMenu}'`;
    const res = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(res.status, 0, res.stderr);
    await assert.rejects(fs.stat(path.join(npmDir, 'cibyp.cmd')), { code: 'ENOENT' });
    await assert.rejects(fs.stat(path.join(npmDir, 'cibyp-tui.cmd')), { code: 'ENOENT' });
    await assert.rejects(fs.stat(path.join(npmDir, 'node_modules/cibyp')), { code: 'ENOENT' });
    await assert.rejects(fs.stat(path.join(localApp, 'cibyp/npm')), { code: 'ENOENT' });
    assert.equal(await fs.readFile(path.join(npmDir, 'other-tool.cmd'), 'utf8'), '@echo keep me');
  },
);

test('AppUpdates cleans stale installers on restore, uses CN mirrors, and spawns VS Code-style auto-relaunch helpers', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-vscode-update-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const bytes = Buffer.from('verified setup payload');
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const asset = {
    name: 'Could-I-Be-Your-Partner-Setup-2.0.0-x64.exe',
    size: bytes.length,
    digest: 'sha256:' + sha256,
    browser_download_url:
      'https://github.com/B5-Software/Could-I-Be-Your-Partner/releases/download/v2.0.0/setup.exe',
  };

  // 1. After upgrading to 2.0.0, restore() automatically deletes stale installer + pending.json
  const updatesDir = path.join(dir, 'updates');
  await fs.mkdir(updatesDir, { recursive: true });
  const staleExe = path.join(updatesDir, asset.name);
  await fs.writeFile(staleExe, bytes);
  await fs.writeFile(
    path.join(updatesDir, 'pending.json'),
    JSON.stringify({ phase: 'ready', kind: 'installer', version: '2.0.0', file: staleExe, sha256 }),
  );
  const alreadyUpdated = new AppUpdates({
    app: { getVersion: () => '2.0.0', getPath: () => dir, getAppPath: () => dir },
    settings: () => ({ resources: { mirror: 'cn' } }),
    publish() {},
    platform: 'win32',
    arch: 'x64',
    env: {},
  });
  await alreadyUpdated.restore();
  await assert.rejects(fs.stat(staleExe), { code: 'ENOENT' });
  await assert.rejects(fs.stat(path.join(updatesDir, 'pending.json')), { code: 'ENOENT' });

  // 2. Windows silent update spawns detached install-win.cjs helper with /S and auto-relaunch
  let seenMirrors = null;
  let launchedArgs = null;
  const winUpdater = new AppUpdates({
    app: {
      getVersion: () => '1.0.0',
      getPath: (name) => (name === 'exe' ? 'C:\\Program Files\\CIBYP\\CIBYP.exe' : dir),
      getAppPath: () => dir,
      quit() {},
    },
    settings: () => ({ resources: { mirror: 'cn' }, updates: { channel: 'all' } }),
    publish() {},
    platform: 'win32',
    arch: 'x64',
    env: {},
    json: async () => [{ tag_name: 'v2.0.0', assets: [asset] }],
    download: async (_asset, file, opts) => {
      seenMirrors = opts.mirrors;
      await fs.writeFile(file, bytes);
    },
    launch: (_cmd, args) => {
      launchedArgs = args;
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
  });
  await winUpdater.start();
  await winUpdater.operation;
  assert.ok(Array.isArray(seenMirrors) && seenMirrors[0].startsWith('https://ghfast.top/'));
  const installRes = await winUpdater.install();
  assert.equal(installRes.ok, true);
  assert.ok(launchedArgs && launchedArgs[0].endsWith('install-win.cjs'));
  const helperSrc = await fs.readFile(launchedArgs[0], 'utf8');
  assert.match(helperSrc, /"\/S"/);
  assert.match(helperSrc, /cp\.spawn\(appExe/);

  // 3. npm launcher update spawns detached relaunch-runtime.cjs to auto-relaunch the new runtime
  const cache = path.join(dir, 'npm-cache');
  const staged = path.join(cache, '2.0.0-win32-x64-aaaaaaaaaaaa');
  await fs.mkdir(path.join(staged, 'app'), { recursive: true });
  const runtimeAsset = {
    sha256,
    entry: 'app/launch.cjs',
    node: 'node.exe',
    executable: 'cibyp.exe',
  };
  for (const k of ['entry', 'node', 'executable']) {
    await fs.writeFile(path.join(staged, runtimeAsset[k]), bytes);
  }
  await fs.writeFile(path.join(staged, '.cibyp-runtime.json'), JSON.stringify({ sha256 }));
  let launcherHelperArgs = null;
  const npmUpdater = new AppUpdates({
    app: {
      getVersion: () => '1.0.0',
      getPath: () => dir,
      getAppPath: () => path.join(cache, '1.0.0-win32-x64-bbbbbbbbbbbb/app'),
      quit() {},
    },
    settings: () => ({ resources: { mirror: 'cn' }, updates: { channel: 'all' } }),
    publish() {},
    platform: 'win32',
    arch: 'x64',
    env: { CIBYP_CACHE_DIR: cache },
    launch: (_cmd, args) => {
      launcherHelperArgs = args;
      const child = new EventEmitter();
      child.unref = () => {};
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
  });
  npmUpdater.state = {
    phase: 'ready',
    kind: 'launcher',
    version: '2.0.0',
    runtime: { directory: staged, asset: runtimeAsset },
  };
  const npmRes = await npmUpdater.install();
  assert.equal(npmRes.ok, true);
  assert.ok(launcherHelperArgs && launcherHelperArgs[0].endsWith('relaunch-runtime.cjs'));
  const relaunchSrc = await fs.readFile(launcherHelperArgs[0], 'utf8');
  assert.match(relaunchSrc, /cp\.spawn\(newNode,\[newEntry,"gui"\]/);
});
