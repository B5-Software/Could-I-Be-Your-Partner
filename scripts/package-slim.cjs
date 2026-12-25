/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * Default Rust-first slim packager:
 *   - Ships ZERO Node.js binaries and ZERO Electron binaries by default.
 *   - Bundles sealed Rust binaries (cibyp-backend-rs, cibyp-tui-rs, Windows cibyp-gui.exe,
 *     plus prepared wallet-signer / quant-engine / macos-tray when available)
 *     alongside the COMPLETE Node.js source tree in `app/`.
 *   - Generates `app/integrity-manifest.json`, compiles the Rust binaries with
 *     `CIBYP_INTEGRITY_ROOT_SHA256=<rootSha256>` pinned at compile time, and verifies
 *     both zero-Node/zero-Electron boundaries and sealed self-verification before archiving.
 *   - Node.js & Electron remain verifiable on-demand runtime resources locked by
 *     `app/build/cli/node-runtime.json` and `app/build/cli/electron-runtime.json`.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { generateIntegrityManifest, sha256File } = require('./lib/source-integrity.cjs');

const PROJECT_ROOT = path.resolve(__dirname, '..');

const PLATFORM_ALIAS = {
  win: 'win32',
  win32: 'win32',
  windows: 'win32',
  mac: 'darwin',
  darwin: 'darwin',
  macos: 'darwin',
  linux: 'linux',
};

const PLATFORM_LABEL = {
  win32: 'win',
  darwin: 'mac',
  linux: 'linux',
};

const FORBIDDEN_BINARY_NAMES = new Set([
  'node',
  'node.exe',
  'libnode.so',
  'libnode.dylib',
  'node.dll',
  'electron',
  'electron.exe',
  'electron.app',
  'ffmpeg.dll',
  'libffmpeg.so',
  'libffmpeg.dylib',
]);

const SKIPPED_SRC_SUBDIRS = new Set(['app-parts', 'node_modules', '.git', 'target', 'build']);
const SKIPPED_ASSET_SUBDIRS = new Set([
  'node',
  'codeoss',
  'tor',
  'ocr',
  'ocr-paddle',
  'voice-models',
  'aria2',
  'quant-engine',
  'wallet-signer',
  'gui-v3',
  'native-tray',
  'trng-firmware',
]);

function parseArgs(argv) {
  const opts = {
    platform: process.platform,
    arch: process.arch,
    outDir: path.join(PROJECT_ROOT, 'dist'),
    skipGuiV3: false,
    skipBuildBundle: false,
    skipArchive: false,
    skipNsis: false,
    locked: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--platform' && argv[i + 1]) {
      const norm = PLATFORM_ALIAS[argv[++i].toLowerCase()];
      if (!norm) throw new Error(`Unsupported platform: ${argv[i]}`);
      opts.platform = norm;
    } else if (arg === '--arch' && argv[i + 1]) {
      opts.arch = argv[++i].toLowerCase();
    } else if (arg === '--out' && argv[i + 1]) {
      opts.outDir = path.resolve(argv[++i]);
    } else if (arg === '--skip-gui-v3') {
      opts.skipGuiV3 = true;
    } else if (arg === '--skip-build-bundle') {
      opts.skipBuildBundle = true;
    } else if (arg === '--skip-archive') {
      opts.skipArchive = true;
    } else if (arg === '--no-nsis' || arg === '--skip-nsis') {
      opts.skipNsis = true;
    } else if (arg === '--locked') {
      opts.locked = true;
    }
  }
  return opts;
}

function rustTargetTriple(platform, arch) {
  if (platform === process.platform && arch === process.arch) return null;
  const map = {
    'win32-x64': 'x86_64-pc-windows-msvc',
    'win32-arm64': 'aarch64-pc-windows-msvc',
    'darwin-x64': 'x86_64-apple-darwin',
    'darwin-arm64': 'aarch64-apple-darwin',
    'linux-x64': 'x86_64-unknown-linux-gnu',
    'linux-arm64': 'aarch64-unknown-linux-gnu',
  };
  return map[`${platform}-${arch}`] || null;
}

function copyFilteredDir(srcDir, dstDir, filterFn) {
  if (!fs.existsSync(srcDir)) return;
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Refusing to package symlink into slim bundle: ${srcPath}`);
    }
    if (filterFn && !filterFn(srcPath, entry)) continue;
    if (entry.isDirectory()) {
      copyFilteredDir(srcPath, dstPath, filterFn);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function copyIfExists(srcRel, appDstRoot) {
  const src = path.join(PROJECT_ROOT, srcRel);
  if (!fs.existsSync(src)) return;
  const dst = path.join(appDstRoot, srcRel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function stageNodeSourceTree(appDstRoot, { platform }) {
  fs.mkdirSync(appDstRoot, { recursive: true });

  // 1. Top-level metadata & runtime lockfiles
  for (const rel of [
    'package.json',
    'package-lock.json',
    'LICENSE',
    'build-info.json',
    '.no-tarot',
    'build/cli/node-runtime.json',
    'build/cli/electron-runtime.json',
    'integrations/codeoss/runtime-lock.json',
    'integrations/codeoss/theme.cjs',
    'integrations/quant/runtime-lock.json',
    'integrations/wallet/runtime-lock.json',
    'integrations/tor/runtime-lock.json',
    'packages/npm/package.json',
    'build/package.json',
    'build/build/cli/node-runtime.json',
    'build/build/cli/electron-runtime.json',
  ]) {
    copyIfExists(rel, appDstRoot);
  }

  // 2. CLI launcher helpers (without node binary)
  const cliDir = path.join(PROJECT_ROOT, 'build/cli');
  if (fs.existsSync(cliDir)) {
    for (const entry of fs.readdirSync(cliDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (
        entry.name.endsWith('.cjs') ||
        entry.name.endsWith('.cmd') ||
        entry.name.endsWith('.ps1') ||
        entry.name === 'cibyp' ||
        entry.name.startsWith('cibyp-')
      ) {
        copyIfExists(path.join('build/cli', entry.name), appDstRoot);
      }
    }
  }

  // 3. Complete Node source directories (excluding build artifacts, TS sources, source maps, docs)
  const srcFilter = (fullPath, entry) => {
    if (entry.isDirectory()) {
      return !SKIPPED_SRC_SUBDIRS.has(entry.name);
    }
    const ext = path.extname(entry.name).toLowerCase();
    if (
      ext === '.map' ||
      ext === '.ts' ||
      ext === '.cts' ||
      ext === '.md' ||
      ext === '.mm' ||
      ext === '.gyp'
    ) {
      return false;
    }
    const posix = fullPath.split(path.sep).join('/');
    if (posix.includes('/src/main/native/') && entry.name === 'binding.gyp') return false;
    return true;
  };

  for (const dir of [
    'bin',
    'src',
    'build/backend',
    'build/packages',
    'build/integrations',
    'build/scripts/lib',
    'packages/remote',
    'packages/npm/lib',
    'packages/npm/bin',
    'scripts/lib',
    'integrations/codeoss/extension',
  ]) {
    copyFilteredDir(path.join(PROJECT_ROOT, dir), path.join(appDstRoot, dir), srcFilter);
  }

  // 4. Lightweight non-binary assets (icons, IME binary dicts, micro-firmware, core UI font)
  // Optional 65 MiB CJK font packs (`NotoSansSC`, `NotoSerifSC`, `LXGWWenKai`) are delivered
  // on demand via the `ui-fonts` runtime component in both Rust and Node backends.
  const assetsSrc = path.join(PROJECT_ROOT, 'assets');
  if (fs.existsSync(assetsSrc)) {
    copyFilteredDir(assetsSrc, path.join(appDstRoot, 'assets'), (fullPath, entry) => {
      const relFromAssets = path.relative(assetsSrc, fullPath).split(path.sep);
      if (relFromAssets.length >= 1 && SKIPPED_ASSET_SUBDIRS.has(relFromAssets[0])) {
        return false;
      }
      if (relFromAssets.join('/') === 'ime/ime-dict-zh.js') return false;
      if (platform !== 'win32' && relFromAssets.join('/') === 'ime/ime-dict-zh.idx') return false;
      if (platform !== 'darwin' && entry.name.endsWith('.icns')) return false;
      if (platform !== 'win32' && entry.name.endsWith('.ico')) return false;
      if (
        relFromAssets[0] === 'ui-fonts' &&
        (entry.name.startsWith('LXGWWenKai') ||
          entry.name.startsWith('NotoSerifSC') ||
          entry.name.startsWith('NotoSansSC'))
      ) {
        return false;
      }
      if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (ext === '.map' || ext === '.md') return false;
      }
      return true;
    });
  }
}

function runCargoBuild(manifestPath, extraArgs, env) {
  const args = ['build', '--release', '--manifest-path', manifestPath, ...extraArgs];
  console.log(`[package-slim] cargo ${args.join(' ')}`);
  const res = spawnSync('cargo', args, {
    cwd: PROJECT_ROOT,
    env,
    stdio: 'inherit',
    windowsHide: true,
    shell: false,
  });
  if (res.error || res.status !== 0) {
    throw new Error(
      `Cargo build failed (${manifestPath}): ${res.error?.message || `exit ${res.status}`}`,
    );
  }
}

function assertNoNodeOrElectronBinaries(dir) {
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    for (const entry of fs.readdirSync(cur, { withFileTypes: true })) {
      const full = path.join(cur, entry.name);
      const lower = entry.name.toLowerCase();
      if (FORBIDDEN_BINARY_NAMES.has(lower)) {
        throw new Error(`Slim package boundary violation: forbidden Node/Electron entry ${full}`);
      }
      if (entry.isSymbolicLink()) {
        throw new Error(`Slim package boundary violation: symlink detected at ${full}`);
      }
      if (entry.isDirectory()) {
        stack.push(full);
      }
    }
  }
}

function createSlimArchive(stageRoot, outFile, platform) {
  const parent = path.dirname(stageRoot);
  const folder = path.basename(stageRoot);
  fs.rmSync(outFile, { force: true });

  if (platform === 'win32' && outFile.endsWith('.zip')) {
    const tarRes = spawnSync('tar', ['-a', '-cf', outFile, '-C', parent, folder], {
      cwd: PROJECT_ROOT,
      windowsHide: true,
      encoding: 'utf8',
    });
    if (!tarRes.error && tarRes.status === 0 && fs.existsSync(outFile)) {
      return;
    }
    const AdmZip = require('adm-zip');
    const zip = new AdmZip();
    zip.addLocalFolder(stageRoot, folder);
    zip.writeZip(outFile);
    return;
  }

  const tarRes = spawnSync('tar', ['-czf', outFile, '-C', parent, folder], {
    cwd: PROJECT_ROOT,
    windowsHide: true,
    encoding: 'utf8',
  });
  if (tarRes.error || tarRes.status !== 0) {
    throw new Error(
      `Failed creating tar.gz archive: ${tarRes.stderr || tarRes.error?.message || tarRes.status}`,
    );
  }
}

function findMakensis() {
  const candidates = [
    process.env.MAKENSIS,
    'makensis',
    'C:\\Program Files (x86)\\NSIS\\makensis.exe',
    'C:\\Program Files\\NSIS\\makensis.exe',
  ].filter(Boolean);
  for (const cand of candidates) {
    const probe = spawnSync(cand, ['/VERSION'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
    });
    if (!probe.error && probe.status === 0) return cand;
  }
  return null;
}

function buildWindowsNsisInstaller(stageRoot, outFile, { version, arch }) {
  const makensis = findMakensis();
  if (!makensis) {
    console.warn('[package-slim] makensis not found; skipping Windows NSIS slim setup build');
    return null;
  }
  const nsiScript = path.join(PROJECT_ROOT, 'scripts', 'cibyp-slim-installer.nsi');
  const iconFile = path.join(PROJECT_ROOT, 'assets', 'icons', 'icons', 'icon.ico');
  const args = [
    '/V2',
    '/INPUTCHARSET',
    'UTF8',
    `/DAPP_VERSION=${version}`,
    `/DAPP_ARCH=${arch}`,
    `/DSTAGE_DIR=${stageRoot}`,
    `/DOUT_FILE=${outFile}`,
  ];
  if (fs.existsSync(iconFile)) {
    args.push(`/DICON_FILE=${iconFile}`);
  }
  args.push(nsiScript);
  fs.rmSync(outFile, { force: true });
  console.log(`[package-slim] Building lightweight Windows NSIS setup: ${path.basename(outFile)}`);
  const res = spawnSync(makensis, args, {
    cwd: PROJECT_ROOT,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10 * 60 * 1000,
  });
  if (res.error || res.status !== 0) {
    throw new Error(
      `makensis failed: ${res.stderr || res.stdout || res.error?.message || res.status}`,
    );
  }
  const size = fs.statSync(outFile).size;
  const sha256 = sha256File(outFile);
  console.log(
    `[package-slim] Created ${path.basename(outFile)} (${(size / 1024 / 1024).toFixed(2)} MiB, sha256=${sha256.slice(0, 12)})`,
  );
  return {
    file: path.basename(outFile),
    size,
    sha256,
    format: 'nsis',
  };
}

async function packageSlim(rawOpts = {}) {
  const opts = {
    platform: rawOpts.platform || process.platform,
    arch: rawOpts.arch || process.arch,
    outDir: rawOpts.outDir || path.join(PROJECT_ROOT, 'dist'),
    skipGuiV3: Boolean(rawOpts.skipGuiV3),
    skipBuildBundle: Boolean(rawOpts.skipBuildBundle),
    skipArchive: Boolean(rawOpts.skipArchive),
    skipNsis: Boolean(rawOpts.skipNsis),
    locked: Boolean(rawOpts.locked),
  };

  // 1. Refresh build-info.json & generated app bundles
  require('./build-info')();
  if (!opts.skipBuildBundle) {
    await require('./build-app-bundle').buildApp();
  }
  await require('./build-backend-ts.cjs').buildBackend({ quiet: true });
  require('./check-micro-firmware.cjs').verify();

  const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, 'package.json'), 'utf8'));
  const label = `${PLATFORM_LABEL[opts.platform] || opts.platform}-${opts.arch}`;
  const stageBase = path.join(opts.outDir, 'slim');
  const stageName = `cibyp-slim-${pkg.version}-${label}`;
  const stageRoot = path.join(stageBase, stageName);
  const appDir = path.join(stageRoot, 'app');

  fs.rmSync(stageRoot, { recursive: true, force: true });
  fs.mkdirSync(stageRoot, { recursive: true });

  console.log(`[package-slim] Staging complete Node source tree into ${appDir}`);
  stageNodeSourceTree(appDir, { platform: opts.platform });

  // 2. Generate tamper-evident integrity-manifest.json and compute compile-time root seal
  const integrityManifest = generateIntegrityManifest(appDir, { version: pkg.version });
  const rootSha256 = integrityManifest.rootSha256;
  console.log(
    `[package-slim] Sealed ${integrityManifest.fileCount} source files (rootSha256=${rootSha256.slice(0, 16)}...)`,
  );

  // 3. Build sealed Rust binaries with CIBYP_INTEGRITY_ROOT_SHA256 baked in at compile time
  const sealedEnv = {
    ...process.env,
    CIBYP_INTEGRITY_ROOT_SHA256: rootSha256,
  };
  const target = rustTargetTriple(opts.platform, opts.arch);
  const ext = opts.platform === 'win32' ? '.exe' : '';
  const babyManifest = path.join(PROJECT_ROOT, 'native/baby/Cargo.toml');
  const babyArgs = [
    '--bin',
    'cibyp-backend-rs',
    '--bin',
    'cibyp-tui-rs',
    '--bin',
    'cibyp-launcher',
  ];
  if (opts.locked) babyArgs.push('--locked');
  if (target) babyArgs.push('--target', target);
  runCargoBuild(babyManifest, babyArgs, sealedEnv);

  const babyTargetDir = target
    ? path.join(PROJECT_ROOT, 'native/baby/target', target, 'release')
    : path.join(PROJECT_ROOT, 'native/baby/target/release');

  const copiedBinaries = {};
  for (const spec of [
    { cargoBin: 'cibyp-launcher', outBase: 'cibyp' },
    { cargoBin: 'cibyp-backend-rs', outBase: 'cibyp-backend-rs' },
    { cargoBin: 'cibyp-tui-rs', outBase: 'cibyp-tui-rs' },
  ]) {
    const srcName = spec.cargoBin + ext;
    const dstName = spec.outBase + ext;
    const src = path.join(babyTargetDir, srcName);
    if (!fs.existsSync(src)) throw new Error(`Missing sealed Rust binary: ${src}`);
    const dst = path.join(stageRoot, dstName);
    fs.copyFileSync(src, dst);
    if (opts.platform !== 'win32') fs.chmodSync(dst, 0o755);
    copiedBinaries[spec.outBase] = {
      file: dstName,
      size: fs.statSync(dst).size,
      sha256: sha256File(dst),
    };
  }

  // Build sealed Windows native GUI V3 (cibyp-gui.exe)
  if (opts.platform === 'win32' && !opts.skipGuiV3) {
    require('./lib/ime-index.cjs').prepareImeIndex(PROJECT_ROOT);
    const guiManifest = path.join(PROJECT_ROOT, 'native/gui-v3/Cargo.toml');
    const guiArgs = [];
    if (opts.locked) guiArgs.push('--locked');
    if (target) guiArgs.push('--target', target);
    runCargoBuild(guiManifest, guiArgs, sealedEnv);
    const guiTargetDir = target
      ? path.join(PROJECT_ROOT, 'native/gui-v3/target', target, 'release')
      : path.join(PROJECT_ROOT, 'native/gui-v3/target/release');
    const guiSrc = path.join(guiTargetDir, 'cibyp-gui.exe');
    if (!fs.existsSync(guiSrc)) throw new Error(`Missing sealed GUI V3 binary: ${guiSrc}`);
    const guiDst = path.join(stageRoot, 'cibyp-gui.exe');
    fs.copyFileSync(guiSrc, guiDst);
    copiedBinaries['cibyp-gui'] = {
      file: 'cibyp-gui.exe',
      size: fs.statSync(guiDst).size,
      sha256: sha256File(guiDst),
    };
  }

  // Copy optional pre-prepared Rust native helper resources if present for this target
  const targetKey = `${opts.platform}-${opts.arch}`;
  for (const helper of [
    { from: `assets/wallet-signer/${targetKey}`, to: 'wallet-signer' },
    { from: `assets/quant-engine/${targetKey}`, to: 'quant-engine' },
    { from: `assets/native-tray/${targetKey}`, to: 'native-tray' },
  ]) {
    const absFrom = path.join(PROJECT_ROOT, helper.from);
    if (fs.existsSync(absFrom)) {
      copyFilteredDir(absFrom, path.join(stageRoot, helper.to));
    }
  }

  // 4. Write slim-manifest.json referencing the sealed Node/Electron resource lockfiles
  const nodeLock = JSON.parse(
    fs.readFileSync(path.join(appDir, 'build/cli/node-runtime.json'), 'utf8'),
  );
  const electronLock = JSON.parse(
    fs.readFileSync(path.join(appDir, 'build/cli/electron-runtime.json'), 'utf8'),
  );
  const slimManifest = {
    v: 2,
    kind: 'slim-rust-first',
    version: pkg.version,
    platform: opts.platform,
    arch: opts.arch,
    includesNode: false,
    includesElectron: false,
    includesNodeSource: true,
    integrityRootSha256: rootSha256,
    integrityFileCount: integrityManifest.fileCount,
    launcher: copiedBinaries.cibyp?.file || 'cibyp' + ext,
    binaries: copiedBinaries,
    runtimeResources: {
      node: {
        version: nodeLock.version,
        target: nodeLock.targets?.[targetKey] || null,
      },
      electron: {
        version: electronLock.version,
        target: electronLock.targets?.[targetKey] || null,
      },
    },
    builtAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(stageRoot, 'slim-manifest.json'),
    JSON.stringify(slimManifest, null, 2) + '\n',
    'utf8',
  );

  // 5. Strict boundary audit: zero Node / Electron binaries anywhere in staged slim directory
  assertNoNodeOrElectronBinaries(stageRoot);

  // 6. Live sealed binary verification when building on the host platform/arch
  if (opts.platform === process.platform && opts.arch === process.arch) {
    const backendBin = path.join(stageRoot, 'cibyp-backend-rs' + ext);
    const probeRes = spawnSync(backendBin, ['--probe'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    if (probeRes.error || probeRes.status !== 0) {
      throw new Error(`Sealed --probe failed: ${probeRes.stderr || probeRes.error}`);
    }
    const probe = JSON.parse(probeRes.stdout.trim());
    if (!probe.ok || probe.engine !== 'rust' || probe.sealed !== true) {
      throw new Error(
        `Expected sealed=true from cibyp-backend-rs --probe, got: ${probeRes.stdout}`,
      );
    }

    const verifyRes = spawnSync(backendBin, ['--verify-integrity', '--root', appDir], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
    });
    if (verifyRes.error || verifyRes.status !== 0) {
      throw new Error(
        `Sealed --verify-integrity failed on fresh slim bundle: ${verifyRes.stderr || verifyRes.error}`,
      );
    }
    const verifyReport = JSON.parse(verifyRes.stdout.trim());
    if (
      !verifyReport.ok ||
      verifyReport.sealed !== true ||
      verifyReport.rootSha256 !== rootSha256
    ) {
      throw new Error(`Sealed integrity verification mismatch: ${verifyRes.stdout}`);
    }

    const launcherBin = path.join(stageRoot, 'cibyp' + ext);
    const launcherProbeRes = spawnSync(launcherBin, ['--recovery', '--check', '--root', appDir], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });
    if (launcherProbeRes.error || launcherProbeRes.status !== 0) {
      throw new Error(
        `Sealed launcher --recovery --check failed: ${launcherProbeRes.stderr || launcherProbeRes.error}`,
      );
    }
    const launcherReport = JSON.parse(launcherProbeRes.stdout.trim());
    if (
      !launcherReport.ok ||
      launcherReport.sealed !== true ||
      launcherReport.capabilities?.integrityOk !== true
    ) {
      throw new Error(`Sealed launcher verification mismatch: ${launcherProbeRes.stdout}`);
    }
    console.log(
      `[package-slim] Live sealed verification PASSED (${verifyReport.fileCount} files, launcher+backend sealed=true)`,
    );
  }

  // 7. Package slim archive, optional lightweight Windows NSIS setup, and sidecar metadata JSON
  let archiveFile = null;
  let installerFile = null;
  let installerMeta = null;
  let metadataFile = null;
  let metadata = null;
  if (!opts.skipArchive) {
    const archiveExt = opts.platform === 'win32' ? '.zip' : '.tar.gz';
    const fileName = `${stageName}${archiveExt}`;
    archiveFile = path.join(opts.outDir, fileName);
    fs.mkdirSync(opts.outDir, { recursive: true });
    createSlimArchive(stageRoot, archiveFile, opts.platform);
    const archiveSha = sha256File(archiveFile);
    const archiveSize = fs.statSync(archiveFile).size;
    console.log(
      `[package-slim] Created ${fileName} (${(archiveSize / 1024 / 1024).toFixed(2)} MiB, sha256=${archiveSha.slice(0, 12)})`,
    );

    if (opts.platform === 'win32' && !opts.skipNsis) {
      const setupName = `cibyp-setup-${pkg.version}-win-${opts.arch}.exe`;
      const setupPath = path.join(opts.outDir, setupName);
      installerMeta = buildWindowsNsisInstaller(stageRoot, setupPath, {
        version: pkg.version,
        arch: opts.arch,
      });
      if (installerMeta) installerFile = setupPath;
    }

    metadata = {
      v: 2,
      kind: 'slim-rust-first',
      version: pkg.version,
      platform: opts.platform,
      arch: opts.arch,
      file: fileName,
      size: archiveSize,
      sha256: archiveSha,
      includesNode: false,
      includesElectron: false,
      includesNodeSource: true,
      integrityRootSha256: rootSha256,
      integrityFileCount: integrityManifest.fileCount,
      launcher: slimManifest.launcher,
      binaries: copiedBinaries,
      installer: installerMeta,
      runtimeResources: slimManifest.runtimeResources,
    };
    metadataFile = path.join(opts.outDir, `${stageName}.json`);
    fs.writeFileSync(metadataFile, JSON.stringify(metadata, null, 2) + '\n', 'utf8');
  }

  return {
    stageRoot,
    appDir,
    integrityManifest,
    slimManifest,
    archiveFile,
    installerFile,
    metadataFile,
    metadata,
  };
}

if (require.main === module) {
  packageSlim(parseArgs(process.argv.slice(2))).catch((err) => {
    console.error('[package-slim]', err.message || err);
    process.exitCode = 1;
  });
}

module.exports = {
  packageSlim,
  stageNodeSourceTree,
  assertNoNodeOrElectronBinaries,
};
