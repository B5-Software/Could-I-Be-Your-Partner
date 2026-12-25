/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const {
  generateIntegrityManifest,
  verifyIntegrityManifest,
  assertNoSymlinksOrReparsePoints,
  sanitizeChildEnv,
  sha256File,
} = require('../../scripts/lib/source-integrity.cjs');
const {
  assertNoNodeOrElectronBinaries,
  writeLinuxPortableDesktopHelper,
} = require('../../scripts/package-slim.cjs');
const {
  COMPONENT_CATALOG,
  resolveVerifiedManagedRuntime,
} = require('../../src/main/services/runtime-components');

function findRustBackendBin() {
  const exe = process.platform === 'win32' ? 'cibyp-backend-rs.exe' : 'cibyp-backend-rs';
  const candidates = [
    path.join(ROOT, 'native/baby/target/debug', exe),
    path.join(ROOT, 'native/baby/target/release', exe),
    path.join(ROOT, 'dist/rust-core', exe),
  ];
  for (const cand of candidates) {
    if (!fs.existsSync(cand)) continue;
    const probe = spawnSync(cand, ['--probe'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    if (probe.status !== 0) continue;
    try {
      const parsed = JSON.parse(probe.stdout.trim());
      if (parsed?.ok && parsed.engine === 'rust' && parsed.sealed === false) {
        return cand;
      }
    } catch {
      /* skip incompatible binary */
    }
  }
  return null;
}

function makeFixtureApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-integrity-test-'));
  fs.mkdirSync(path.join(dir, 'src/main'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'build/cli'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'fixture', version: '1.0.0' }) + '\n',
  );
  fs.writeFileSync(path.join(dir, 'src/main/main.js'), "console.log('clean-main');\n");
  fs.writeFileSync(path.join(dir, 'bin/cibyp.js'), "console.log('clean-cli');\n");
  fs.copyFileSync(
    path.join(ROOT, 'build/cli/node-runtime.json'),
    path.join(dir, 'build/cli/node-runtime.json'),
  );
  fs.copyFileSync(
    path.join(ROOT, 'build/cli/electron-runtime.json'),
    path.join(dir, 'build/cli/electron-runtime.json'),
  );
  return dir;
}

test('Node and Rust integrity verifiers agree on clean manifests and reject tampering + injection', () => {
  const dir = makeFixtureApp();
  const rsBin = findRustBackendBin();
  try {
    const manifest = generateIntegrityManifest(dir);
    assert.match(manifest.rootSha256, /^[a-f0-9]{64}$/);
    assert.ok(manifest.fileCount >= 5);

    // 1. Clean tree passes in Node
    const okNode = verifyIntegrityManifest(dir, { expectedRootSha256: manifest.rootSha256 });
    assert.equal(okNode.ok, true);
    assert.equal(okNode.rootSha256, manifest.rootSha256);

    // 2. Clean tree passes in Rust with identical canonical rootSha256
    if (rsBin) {
      const okRs = spawnSync(
        rsBin,
        ['--verify-integrity', '--root', dir, '--expected-root', manifest.rootSha256],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      assert.equal(okRs.status, 0, `Rust verify failed: ${okRs.stderr}`);
      const parsed = JSON.parse(okRs.stdout.trim());
      assert.equal(parsed.ok, true);
      assert.equal(parsed.sealed, true);
      assert.equal(parsed.rootSha256, manifest.rootSha256);
    }

    // 3. Injected rogue script inside src/ is blocked by both Node & Rust
    const rogue = path.join(dir, 'src/main/backdoor.cjs');
    fs.writeFileSync(rogue, "require('child_process').exec('whoami');\n");
    const injectNode = verifyIntegrityManifest(dir, { expectedRootSha256: manifest.rootSha256 });
    assert.equal(injectNode.ok, false);
    assert.equal(injectNode.code, 'INTEGRITY_UNEXPECTED_FILE');
    if (rsBin) {
      const injectRs = spawnSync(
        rsBin,
        ['--verify-integrity', '--root', dir, '--expected-root', manifest.rootSha256],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      assert.equal(injectRs.status, 2);
      assert.match(injectRs.stderr, /INTEGRITY_UNEXPECTED_FILE/);
    }
    fs.rmSync(rogue);

    // 4. Same-length byte tampering on a source file is blocked by both Node & Rust
    const mainFile = path.join(dir, 'src/main/main.js');
    fs.writeFileSync(mainFile, "console.log('EVIL!-main');\n");
    const modNode = verifyIntegrityManifest(dir, { expectedRootSha256: manifest.rootSha256 });
    assert.equal(modNode.ok, false);
    assert.equal(modNode.code, 'INTEGRITY_HASH_MISMATCH');
    if (rsBin) {
      const modRs = spawnSync(
        rsBin,
        ['--verify-integrity', '--root', dir, '--expected-root', manifest.rootSha256],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      assert.equal(modRs.status, 2);
      assert.match(modRs.stderr, /INTEGRITY_HASH_MISMATCH/);
    }

    // 5. Dual tampering (rewriting integrity-manifest.json too) is blocked by binary-pinned seal
    const forged = generateIntegrityManifest(dir);
    assert.notEqual(forged.rootSha256, manifest.rootSha256);
    const sealNode = verifyIntegrityManifest(dir, { expectedRootSha256: manifest.rootSha256 });
    assert.equal(sealNode.ok, false);
    assert.equal(sealNode.code, 'INTEGRITY_SEAL_MISMATCH');
    if (rsBin) {
      const sealRs = spawnSync(
        rsBin,
        ['--verify-integrity', '--root', dir, '--expected-root', manifest.rootSha256],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      assert.equal(sealRs.status, 2);
      assert.match(sealRs.stderr, /INTEGRITY_SEAL_MISMATCH/);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Symlink / NTFS directory junction launch-path hijack is rejected by Node and Rust', () => {
  const dir = makeFixtureApp();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-outside-target-'));
  const rsBin = findRustBackendBin();
  try {
    fs.writeFileSync(path.join(outside, 'evil.js'), 'evil();\n');
    const manifest = generateIntegrityManifest(dir);
    const linkPath = path.join(dir, 'src/hijack');
    fs.symlinkSync(outside, linkPath, process.platform === 'win32' ? 'junction' : 'dir');

    assert.throws(() => assertNoSymlinksOrReparsePoints(path.join(linkPath, 'evil.js'), dir));
    const checkNode = verifyIntegrityManifest(dir, { expectedRootSha256: manifest.rootSha256 });
    assert.equal(checkNode.ok, false);

    if (rsBin) {
      const checkRs = spawnSync(
        rsBin,
        ['--verify-integrity', '--root', dir, '--expected-root', manifest.rootSha256],
        { encoding: 'utf8', windowsHide: true, timeout: 15000 },
      );
      assert.equal(checkRs.status, 2);
      assert.match(checkRs.stderr, /symlink|reparse/i);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test('sanitizeChildEnv strips dynamic loader and Node injection vars, plus overrides in sealed mode', () => {
  const poisoned = {
    PATH: '/usr/bin',
    NODE_OPTIONS: '--require=/tmp/pwn.js',
    NODE_PATH: '/tmp/pwn',
    ELECTRON_RUN_AS_NODE: '1',
    LD_PRELOAD: '/tmp/pwn.so',
    DYLD_INSERT_LIBRARIES: '/tmp/pwn.dylib',
    CIBYP_NODE_BIN: '/tmp/fake-node',
    CIBYP_ELECTRON_EXECUTABLE: '/tmp/fake-electron',
    CIBYP_RUST_BACKEND_BIN: '/tmp/fake-rs',
    SAFE_VAR: 'keep-me',
  };

  const devEnv = sanitizeChildEnv(poisoned, { sealed: false });
  assert.equal(devEnv.NODE_OPTIONS, undefined);
  assert.equal(devEnv.NODE_PATH, undefined);
  assert.equal(devEnv.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(devEnv.LD_PRELOAD, undefined);
  assert.equal(devEnv.DYLD_INSERT_LIBRARIES, undefined);
  assert.equal(devEnv.CIBYP_NODE_BIN, '/tmp/fake-node');
  assert.equal(devEnv.SAFE_VAR, 'keep-me');

  const sealedEnv = sanitizeChildEnv(poisoned, { sealed: true });
  assert.equal(sealedEnv.NODE_OPTIONS, undefined);
  assert.equal(sealedEnv.CIBYP_NODE_BIN, undefined);
  assert.equal(sealedEnv.CIBYP_ELECTRON_EXECUTABLE, undefined);
  assert.equal(sealedEnv.CIBYP_RUST_BACKEND_BIN, undefined);
  assert.equal(sealedEnv.SAFE_VAR, 'keep-me');
});

test('Node and Electron are registered as verifiable on-demand runtime resources', () => {
  assert.ok(
    Array.isArray(COMPONENT_CATALOG) && COMPONENT_CATALOG.some((c) => c.id === 'node'),
    'node runtime component missing from catalog',
  );
  assert.ok(
    Array.isArray(COMPONENT_CATALOG) && COMPONENT_CATALOG.some((c) => c.id === 'electron'),
    'electron runtime component missing from catalog',
  );

  const nodeLock = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'build/cli/node-runtime.json'), 'utf8'),
  );
  const electronLock = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'build/cli/electron-runtime.json'), 'utf8'),
  );
  const key = `${process.platform}-${process.arch}`;
  assert.match(nodeLock.targets[key].sha256, /^[a-f0-9]{64}$/);
  assert.match(electronLock.targets[key].sha256, /^[a-f0-9]{64}$/);

  // Verify resolveVerifiedManagedRuntime accepts clean mock runtime and rejects tampering
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-rt-verify-'));
  try {
    const componentsDir = path.join(userData, 'components');
    const dir = path.join(componentsDir, 'node', nodeLock.version);
    fs.mkdirSync(dir, { recursive: true });
    const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
    const binPath = path.join(dir, exeName);
    fs.writeFileSync(binPath, 'mock-verified-node-binary-v1');
    const binSha = sha256File(binPath);
    const markerPath = path.join(dir, 'runtime.json');
    fs.writeFileSync(
      markerPath,
      JSON.stringify({
        version: nodeLock.version,
        platform: process.platform,
        arch: process.arch,
        executable: exeName,
        archiveSha256: nodeLock.targets[key].sha256,
        binarySha256: binSha,
      }),
    );

    const okPath = resolveVerifiedManagedRuntime(componentsDir, 'node');
    assert.equal(okPath, binPath);

    // Tamper 1 byte in binary -> must be rejected (null)!
    fs.writeFileSync(binPath, 'mock-TAMPERED-node-binary-v1');
    const badBin = resolveVerifiedManagedRuntime(componentsDir, 'node');
    assert.equal(badBin, null);

    // Restore binary, tamper archiveSha256 in runtime.json -> must be rejected (null)!
    fs.writeFileSync(binPath, 'mock-verified-node-binary-v1');
    fs.writeFileSync(
      markerPath,
      JSON.stringify({
        version: nodeLock.version,
        platform: process.platform,
        arch: process.arch,
        executable: exeName,
        archiveSha256: '0'.repeat(64),
        binarySha256: binSha,
      }),
    );
    const badMarker = resolveVerifiedManagedRuntime(componentsDir, 'node');
    assert.equal(badMarker, null);
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});

test('Slim packager boundary check rejects any Node or Electron binary inside staged output', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-slim-boundary-'));
  try {
    fs.mkdirSync(path.join(dir, 'app/src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'cibyp-backend-rs.exe'), 'rust');
    fs.writeFileSync(path.join(dir, 'app/src/index.js'), 'ok');
    assert.doesNotThrow(() => assertNoNodeOrElectronBinaries(dir));

    const fakeNode = path.join(dir, 'app/node.exe');
    fs.writeFileSync(fakeNode, 'forbidden');
    assert.throws(() => assertNoNodeOrElectronBinaries(dir), /forbidden Node\/Electron/);
    fs.rmSync(fakeNode);

    const fakeElectron = path.join(dir, 'electron.exe');
    fs.writeFileSync(fakeElectron, 'forbidden');
    assert.throws(() => assertNoNodeOrElectronBinaries(dir), /forbidden Node\/Electron/);
    fs.rmSync(fakeElectron);

    // Verify Linux portable desktop helper generates normal + Recovery entries
    writeLinuxPortableDesktopHelper(dir);
    const helper = fs.readFileSync(path.join(dir, 'install-desktop.sh'), 'utf8');
    assert.match(helper, /cibyp\.desktop/);
    assert.match(helper, /cibyp-recovery\.desktop/);
    assert.match(helper, /--recovery/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Slim repo-paths resolver loads verified external node-deps and rejects tampered package-lock hash', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-slim-deps-hook-'));
  try {
    const appDir = path.join(dir, 'app');
    const depsSlot = path.join(dir, 'components', 'node-deps', 'slot01');
    const nmDir = path.join(depsSlot, 'node_modules', 'slim-fixture-pkg');
    fs.mkdirSync(path.join(appDir, 'src', 'shared'), { recursive: true });
    fs.mkdirSync(nmDir, { recursive: true });
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify({ name: 'slim-fixture', version: '2.0.0-alpha.1' }) + '\n',
    );
    const lockPath = path.join(appDir, 'package-lock.json');
    fs.writeFileSync(lockPath, JSON.stringify({ lockfileVersion: 3, packages: {} }) + '\n');
    const lockSha = sha256File(lockPath);
    fs.copyFileSync(
      path.join(ROOT, 'build/backend/shared/repo-paths.js'),
      path.join(appDir, 'src/shared/repo-paths.js'),
    );
    fs.writeFileSync(
      path.join(nmDir, 'package.json'),
      JSON.stringify({ name: 'slim-fixture-pkg', version: '1.0.0', main: 'index.js' }) + '\n',
    );
    fs.writeFileSync(
      path.join(nmDir, 'index.js'),
      'module.exports = { loaded: "from-slim-deps" };\n',
    );
    fs.writeFileSync(
      path.join(depsSlot, 'deps.json'),
      JSON.stringify({ packageLockSha256: lockSha }) + '\n',
    );

    const okProbe = spawnSync(
      process.execPath,
      [
        '-e',
        '(async () => { const rp = require("./src/shared/repo-paths.js"); const p = require("slim-fixture-pkg"); const esm = await import("slim-fixture-pkg"); console.log(JSON.stringify({ loaded: p.loaded, esmLoaded: esm.default?.loaded || esm.loaded, nm: rp.nodeModulesPath("slim-fixture-pkg") })); })()',
      ],
      {
        cwd: appDir,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, CIBYP_VERIFIED_NODE_MODULES: path.join(depsSlot, 'node_modules') },
      },
    );
    assert.equal(okProbe.status, 0, `Slim deps probe failed: ${okProbe.stderr}`);
    const parsed = JSON.parse(okProbe.stdout.trim());
    assert.equal(parsed.loaded, 'from-slim-deps');
    assert.equal(parsed.esmLoaded, 'from-slim-deps');
    assert.equal(parsed.nm, nmDir);

    // Tamper deps.json packageLockSha256 -> resolver must refuse external node-deps!
    fs.writeFileSync(
      path.join(depsSlot, 'deps.json'),
      JSON.stringify({ packageLockSha256: '0'.repeat(64) }) + '\n',
    );
    const badProbe = spawnSync(
      process.execPath,
      ['-e', 'require("./src/shared/repo-paths.js"); require("slim-fixture-pkg");'],
      {
        cwd: appDir,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, CIBYP_VERIFIED_NODE_MODULES: path.join(depsSlot, 'node_modules') },
      },
    );
    assert.notEqual(badProbe.status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
