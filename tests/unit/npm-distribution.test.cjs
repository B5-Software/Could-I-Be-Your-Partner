/* SPDX-License-Identifier: GPL-3.0-or-later */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const {
  targets,
  archiveRuntime,
  preparePackage,
  prepareRuntimeManifest,
} = require('../../scripts/lib/npm-distribution.cjs');
const {
  ensureRuntime,
  selectTarget,
  inside,
  startRuntime,
  lockDirectory,
} = require('../../packages/npm/lib/runtime.cjs');
const { registerDesktop, desktopQuote } = require('../../packages/npm/lib/desktop.cjs');
const version = require('../../package.json').version;

async function fixtures(root) {
  const dist = path.join(root, 'assets');
  await fs.mkdir(dist);
  for (const key of targets) {
    const [platform, arch] = key.split('-');
    const app = path.join(dist, key);
    const resources = platform === 'darwin' ? 'CIBYP.app/Contents/Resources' : 'resources';
    const executable = platform === 'darwin' ? '../MacOS/CIBYP' : '../../CIBYP';
    const write = async (file, content) => {
      const destination = path.join(app, resources, file);
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, content);
    };
    await write('node/' + (platform === 'win32' ? 'node.exe' : 'node'), 'node fixture');
    await write('cli/launch.cjs', 'launcher fixture');
    await write('cli/runtime.json', JSON.stringify({ executable, platform, arch }));
    // Non-mac executable is at the unpacked root, one level above resources.
    if (platform !== 'darwin') await write('../CIBYP', 'app fixture');
    else await write(executable, 'app fixture');
    await write(
      'app.asar.unpacked/package.json',
      JSON.stringify({ version: version + '+fixture' }),
    );
    await write('app.asar.unpacked/keep.txt', 'bundled tools');
    if (platform !== 'darwin') {
      const marker = JSON.parse(
        await fs.readFile(path.join(app, resources, 'cli/runtime.json'), 'utf8'),
      );
      marker.executable = '../CIBYP';
      await write('cli/runtime.json', JSON.stringify(marker));
    }
    await archiveRuntime({ dist, platform, arch, version });
  }
  const output = path.join(root, 'packages');
  const manifest = await prepareRuntimeManifest({
    assets: dist,
    version,
    revision: 'a'.repeat(40),
  });
  await preparePackage({ output });
  return { output, manifest, dist };
}

test('GitHub runtimes serialize extraction, reuse the verified cache and reject damaged downloads', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-npm-runtime-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const { output, manifest, dist } = await fixtures(root);
  const platform = process.platform,
    arch = process.arch;
  const asset = selectTarget(manifest, platform, arch);
  assert.equal(asset.parts, undefined);
  const pkg = JSON.parse(await fs.readFile(path.join(output, 'cibyp/package.json'), 'utf8'));
  assert.equal(pkg.optionalDependencies, undefined);
  assert.equal(pkg.dependencies, undefined);
  assert.deepEqual(await fs.readdir(output), ['cibyp']);
  assert.equal(pkg.bin['cibyp-code'], 'bin/cibyp-code.cjs');
  await assert.rejects(preparePackage({ assets: dist, output, version }), /must be empty/);
  for (const unsafe of ['../outside', '/absolute', 'C:/outside', 'C:\\outside', '..'])
    assert.throws(() => inside(root, unsafe));
  const env = { CIBYP_CACHE_DIR: path.join(root, 'cache') };
  let downloads = 0;
  const download = async (item, destination) => {
    downloads++;
    await fs.copyFile(path.join(dist, item.file), destination);
  };
  const options = { platform, arch, env, download, prepareMac: async () => {}, log: () => {} };
  const [first, second] = await Promise.all([
    ensureRuntime(manifest, options),
    ensureRuntime(manifest, options),
  ]);
  assert.equal(first.directory, second.directory);
  assert.equal(downloads, 1);
  assert.equal(
    await fs.readFile(
      inside(first.directory, asset.resources + '/app.asar.unpacked/keep.txt'),
      'utf8',
    ),
    'bundled tools',
  );
  assert.deepEqual(
    (await fs.readdir(env.CIBYP_CACHE_DIR)).filter((name) => /staging|archive|lock/.test(name)),
    [],
  );
  const files = await fs.readdir(env.CIBYP_CACHE_DIR);
  await ensureRuntime(manifest, {
    ...options,
    download: () => assert.fail('cache must be offline'),
  });
  assert.deepEqual(await fs.readdir(env.CIBYP_CACHE_DIR), files);
  const badPart = path.join(dist, asset.file);
  const bytes = await fs.readFile(badPart);
  bytes[0] ^= 1;
  await fs.writeFile(badPart, bytes);
  await assert.rejects(
    ensureRuntime(manifest, { ...options, env: { CIBYP_CACHE_DIR: path.join(root, 'bad-cache') } }),
    /SHA-256 verification failed/,
  );
  assert.deepEqual(await fs.readdir(path.join(root, 'bad-cache')), []);
});

test('GUI launcher updates preserve other files and point at the new cached runtime', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-npm-desktop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const env = {
    XDG_DATA_HOME: path.join(root, 'desktop'),
    CIBYP_CACHE_DIR: path.join(root, 'cache'),
    APPDATA: path.join(root, 'roaming'),
  };
  const runtime = (name) => ({
    directory: path.join(env.CIBYP_CACHE_DIR, name),
    asset: {
      resources: 'resources',
      node: 'resources/node/node',
      entry: 'resources/cli/launch.cjs',
      executable: 'CIBYP',
    },
  });
  const old = runtime('old with spaces'),
    next = runtime('next');
  const run = async () => {};
  const shortcut = await registerDesktop(old, { platform: 'linux', env, home: root, run });
  await fs.writeFile(path.join(path.dirname(shortcut), 'unrelated.desktop'), 'keep');
  await registerDesktop(next, { platform: 'linux', env, home: root, run });
  assert.match(await fs.readFile(shortcut, 'utf8'), /cache[\\/]next/);
  assert.match(await fs.readFile(shortcut, 'utf8'), /Name=Could I Be Your Partner/);
  assert.equal(
    await fs.readFile(path.join(path.dirname(shortcut), 'unrelated.desktop'), 'utf8'),
    'keep',
  );
  assert.equal(desktopQuote('a "$`%'), '"a \\"\\$\\`%%"');
  let values;
  await registerDesktop(next, {
    platform: 'win32',
    env,
    home: root,
    run: async (_file, args) => {
      values = JSON.parse(
        Buffer.from(args.at(-1).match(/FromBase64String\('([^']+)'\)/)[1], 'base64').toString(),
      );
    },
  });
  assert.equal(values.executable, inside(next.directory, next.asset.executable));
  assert.equal(path.basename(values.shortcut), 'Could I Be Your Partner.lnk');
  const launchCommand = Buffer.from(values.arguments.split(' ').at(-1), 'base64').toString(
    'utf16le',
  );
  const launcherVersion = require('../../packages/npm/package.json').version;
  assert.ok(launchCommand.includes('launcher-' + launcherVersion));
  assert.match(launchCommand, /bin[\\/]cibyp\.cjs' --desktop$/);
  const mac = {
    ...next,
    asset: {
      ...next.asset,
      resources: 'CIBYP.app/Contents/Resources',
      executable: 'CIBYP.app/Contents/MacOS/CIBYP',
    },
  };
  const macOptions = {
    platform: 'darwin',
    env: { ...env, CIBYP_DESKTOP_DIR: path.join(root, 'Applications') },
    home: root,
    run,
  };
  const app = await registerDesktop(mac, macOptions);
  assert.equal(path.basename(app), 'Could I Be Your Partner.app');
  assert.match(
    await fs.readFile(path.join(app, 'Contents/Info.plist'), 'utf8'),
    /CFBundleDisplayName<\/key><string>Could I Be Your Partner/,
  );
  assert.match(
    await fs.readFile(path.join(app, 'Contents/MacOS/CIBYP'), 'utf8'),
    new RegExp('launcher-' + launcherVersion.replaceAll('.', '\\.')),
  );
  await registerDesktop(
    { ...mac, directory: path.join(env.CIBYP_CACHE_DIR, 'next revision') },
    macOptions,
  );
  assert.match(await fs.readFile(path.join(app, 'Contents/MacOS/CIBYP'), 'utf8'), /next revision/);
  const legacy = path.join(macOptions.env.CIBYP_DESKTOP_DIR, 'CIBYP.app');
  await fs.mkdir(legacy);
  await fs.writeFile(path.join(legacy, '.cibyp-managed'), 'npm');
  await registerDesktop(mac, macOptions);
  await assert.rejects(fs.stat(legacy), { code: 'ENOENT' });
  await fs.mkdir(legacy);
  await fs.writeFile(path.join(legacy, 'user-file'), 'keep');
  await registerDesktop(mac, macOptions);
  assert.equal(await fs.readFile(path.join(legacy, 'user-file'), 'utf8'), 'keep');
});

test(
  'a real global npm install contains only JavaScript and exposes all three commands',
  { timeout: 120000 },
  async (t) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-npm-install-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const output = path.join(root, 'packages');
    const pkg = await preparePackage({ output });
    const cwd = path.join(output, 'cibyp');
    const npmCLI =
      process.env.npm_execpath ||
      (process.platform !== 'win32' &&
        (await fs.realpath(path.join(path.dirname(process.execPath), 'npm')).catch(() => null))) ||
      path.resolve(
        path.dirname(process.execPath),
        process.platform === 'win32' ? 'node_modules' : '../lib/node_modules',
        'npm/bin/npm-cli.js',
      );
    const npm = (args, options = {}) =>
      run(process.execPath, [npmCLI, ...args], {
        timeout: 90000,
        maxBuffer: 1024 * 1024,
        ...options,
      });
    const packed = JSON.parse(
      (await npm(['pack', '--json', '--ignore-scripts'], { cwd })).stdout,
    )[0];
    require('../../scripts/publish-npm.cjs').verifyLauncher(pkg, packed);
    assert.ok(packed.size < 64 * 1024);
    const prefix = path.join(root, 'prefix');
    const env = {
      ...process.env,
      CIBYP_SKIP_INSTALL: '1',
      CIBYP_CACHE_DIR: path.join(root, 'cache'),
      npm_config_cache: path.join(root, 'npm-cache'),
    };
    await npm(
      [
        'install',
        '--global',
        '--prefix',
        prefix,
        '--offline',
        '--no-audit',
        '--no-fund',
        path.join(cwd, packed.filename),
      ],
      { env },
    );
    const modules = path.join(
      prefix,
      process.platform === 'win32' ? 'node_modules' : 'lib/node_modules',
    );
    assert.deepEqual(await fs.readdir(modules), ['cibyp']);
    for (const command of ['cibyp', 'cibyp-tui', 'cibyp-code']) {
      const result = await run(
        process.execPath,
        [path.join(modules, 'cibyp/bin', command + '.cjs'), '--version'],
        { env },
      );
      assert.equal(result.stdout.trim(), pkg.version);
    }
    await assert.rejects(fs.stat(path.join(modules, 'cibyp/runtime.json')), { code: 'ENOENT' });
  },
);

test('packaged commands receive literal arguments, exit codes and the existing working directory', async () => {
  const { EventEmitter } = require('node:events');
  let call;
  const code = await startRuntime(
    'code',
    ['--workspace=a $ folder'],
    { directory: path.resolve('runtime'), asset: { node: 'node', entry: 'launch.cjs' } },
    {
      spawnProcess(file, args, options) {
        call = { file, args, options };
        const child = new EventEmitter();
        queueMicrotask(() => child.emit('exit', 7, null));
        return child;
      },
    },
  );
  assert.equal(code, 7);
  assert.deepEqual(call.args.slice(1), ['code', '--workspace=a $ folder']);
  assert.equal(call.options.cwd, undefined);
});

test('slim manifest runtimes launch native Rust binaries and reclaim stale ownerless locks', async (t) => {
  const { EventEmitter } = require('node:events');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-npm-slim-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  // 1. Reclaim a stale (>10s old) ownerless lock directory automatically instead of deadlocking
  const staleLock = path.join(root, 'stale.lock');
  await fs.mkdir(staleLock);
  const oldTime = new Date(Date.now() - 20_000);
  await fs.utimes(staleLock, oldTime, oldTime);
  const unlock = await lockDirectory(staleLock, { log: () => {} });
  await unlock();
  await assert.rejects(fs.stat(staleLock), { code: 'ENOENT' });

  // 2. Slim target selection, desktop registration, and mode-aware native binary dispatch
  const manifest = {
    v: 2,
    kind: 'slim-rust-first',
    version: '2.0.0-alpha.1',
    targets: {
      'win32-x64': {
        file: 'cibyp-slim-2.0.0-alpha.1-win-x64.zip',
        sha256: 'a'.repeat(64),
        size: 128,
        binaries: {
          cibyp: { file: 'cibyp.exe' },
          'cibyp-backend-rs': { file: 'cibyp-backend-rs.exe' },
          'cibyp-tui-rs': { file: 'cibyp-tui-rs.exe' },
          'cibyp-gui': { file: 'cibyp-gui.exe' },
        },
      },
    },
  };
  const asset = selectTarget(manifest, 'win32', 'x64');
  assert.equal(asset.kind, 'slim');
  assert.equal(asset.format, 'zip');
  assert.equal(asset.launcher, 'cibyp-slim-2.0.0-alpha.1-win-x64/cibyp.exe');

  const rtDir = path.join(root, 'rt');
  await fs.mkdir(path.join(rtDir, asset.folder), { recursive: true });
  await fs.writeFile(inside(rtDir, asset.launcher), 'launcher');
  await fs.writeFile(inside(rtDir, asset.tui), 'tui');
  await fs.writeFile(inside(rtDir, asset.backend), 'backend');

  const calls = [];
  const spawnProcess = (file, args) => {
    calls.push({ file, args });
    const child = new EventEmitter();
    queueMicrotask(() => child.emit('exit', 0, null));
    return child;
  };
  await startRuntime('gui', ['--safe-mode'], { directory: rtDir, asset }, { spawnProcess });
  await startRuntime('code', ['--workspace=x'], { directory: rtDir, asset }, { spawnProcess });
  await startRuntime(
    'webui',
    ['--web-port', '4000'],
    { directory: rtDir, asset },
    { spawnProcess },
  );
  assert.equal(calls[0].file, inside(rtDir, asset.launcher));
  assert.deepEqual(calls[0].args, ['--safe-mode']);
  assert.equal(calls[1].file, inside(rtDir, asset.tui));
  assert.deepEqual(calls[1].args, ['--mode=code', '--workspace=x']);
  assert.equal(calls[2].file, inside(rtDir, asset.backend));
  assert.equal(calls[2].args[0], '--desktop-owner');
  assert.equal(calls[2].args[1], '--web');

  let winPayload;
  await registerDesktop(
    { directory: rtDir, asset },
    {
      platform: 'win32',
      env: { CIBYP_CACHE_DIR: root, APPDATA: path.join(root, 'roaming') },
      home: root,
      run: async (_file, args) => {
        winPayload = JSON.parse(
          Buffer.from(args.at(-1).match(/FromBase64String\('([^']+)'\)/)[1], 'base64').toString(),
        );
      },
    },
  );
  assert.equal(winPayload.executable, inside(rtDir, asset.launcher));
  assert.equal(
    path.basename(winPayload.recoveryShortcut),
    'Could I Be Your Partner (Recovery).lnk',
  );

  // 3. macOS and Linux slim desktop registration (native .app launcher + Linux recovery .desktop)
  const unixManifest = {
    v: 2,
    kind: 'slim-rust-first',
    version: '2.0.0-alpha.1',
    targets: {
      'darwin-arm64': {
        file: 'cibyp-slim-2.0.0-alpha.1-mac-arm64.tar.gz',
        sha256: 'b'.repeat(64),
        size: 256,
        binaries: {
          cibyp: { file: 'cibyp' },
          'cibyp-backend-rs': { file: 'cibyp-backend-rs' },
          'cibyp-tui-rs': { file: 'cibyp-tui-rs' },
        },
      },
      'linux-x64': {
        file: 'cibyp-slim-2.0.0-alpha.1-linux-x64.tar.gz',
        sha256: 'c'.repeat(64),
        size: 256,
        binaries: {
          cibyp: { file: 'cibyp' },
          'cibyp-backend-rs': { file: 'cibyp-backend-rs' },
          'cibyp-tui-rs': { file: 'cibyp-tui-rs' },
        },
      },
    },
  };
  const macAsset = selectTarget(unixManifest, 'darwin', 'arm64');
  const macRt = path.join(root, 'mac-rt');
  await fs.mkdir(path.join(macRt, macAsset.appDir, 'assets/icons/icons'), { recursive: true });
  await fs.writeFile(inside(macRt, macAsset.launcher), 'mac-bin');
  await fs.writeFile(
    path.join(macRt, macAsset.appDir, 'assets/icons/icons/icon.icns'),
    'icns-data',
  );
  const macApp = await registerDesktop(
    { directory: macRt, asset: macAsset },
    {
      platform: 'darwin',
      env: { CIBYP_CACHE_DIR: root, CIBYP_DESKTOP_DIR: path.join(root, 'MacApps') },
      home: root,
      run: async () => {},
    },
  );
  assert.equal(
    await fs.readFile(path.join(macApp, 'Contents/Resources/icon.icns'), 'utf8'),
    'icns-data',
  );
  assert.match(await fs.readFile(path.join(macApp, 'Contents/MacOS/CIBYP'), 'utf8'), /cibyp/);

  const linuxAsset = selectTarget(unixManifest, 'linux', 'x64');
  const linuxRt = path.join(root, 'linux-rt');
  await fs.mkdir(path.join(linuxRt, linuxAsset.folder), { recursive: true });
  await fs.writeFile(inside(linuxRt, linuxAsset.launcher), 'linux-bin');
  const linuxDesktop = await registerDesktop(
    { directory: linuxRt, asset: linuxAsset },
    {
      platform: 'linux',
      env: { CIBYP_CACHE_DIR: root, XDG_DATA_HOME: path.join(root, 'xdg') },
      home: root,
      run: async () => {},
    },
  );
  assert.match(await fs.readFile(linuxDesktop, 'utf8'), /Exec=.*cibyp.*%U/);
  const linuxRecovery = path.join(path.dirname(linuxDesktop), 'cibyp-recovery.desktop');
  assert.match(await fs.readFile(linuxRecovery, 'utf8'), /--recovery/);
});
