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
    } else if (arg === '--no-nsis' || arg === '--skip-nsis' || arg === '--no-installer') {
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

function writeLinuxPortableDesktopHelper(stageRoot) {
  const scriptPath = path.join(stageRoot, 'install-desktop.sh');
  const script = `#!/usr/bin/env sh
# SPDX-License-Identifier: GPL-3.0-or-later
# Installs user-level desktop menu shortcuts (including Recovery) and ~/.local/bin symlinks.
set -eu
DIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
APP_DIR="\${XDG_DATA_HOME:-\$HOME/.local/share}/applications"
BIN_DIR="\$HOME/.local/bin"
ICON_PATH="\$DIR/app/assets/icons/icons/256x256.png"
mkdir -p "\$APP_DIR" "\$BIN_DIR"
ln -sf "\$DIR/cibyp" "\$BIN_DIR/cibyp"
ln -sf "\$DIR/cibyp-tui-rs" "\$BIN_DIR/cibyp-tui"
cat > "\$APP_DIR/cibyp.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Could I Be Your Partner
Comment=Could I Be Your Partner
Exec="\$DIR/cibyp" %U
Icon=\$ICON_PATH
Terminal=false
Categories=Utility;Development;
StartupWMClass=could-i-be-your-partner
EOF
cat > "\$APP_DIR/cibyp-recovery.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Could I Be Your Partner (Recovery)
Comment=Boot Guard and Recovery Mode
Exec="\$DIR/cibyp" --recovery
Icon=\$ICON_PATH
Terminal=false
Categories=Utility;System;
EOF
chmod 755 "\$APP_DIR/cibyp.desktop" "\$APP_DIR/cibyp-recovery.desktop"
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "\$APP_DIR" || true
echo "[cibyp] Installed desktop entries in \$APP_DIR and CLI links in \$BIN_DIR"
`;
  fs.writeFileSync(scriptPath, script, { encoding: 'utf8', mode: 0o755 });
}

function buildMacosDmgInstaller(stageRoot, outFile, { version, arch }) {
  if (process.platform !== 'darwin') {
    console.warn('[package-slim] Non-macOS host; skipping macOS .dmg installer build');
    return null;
  }
  const hdiutil = spawnSync('/usr/bin/hdiutil', ['help'], { encoding: 'utf8', timeout: 5000 });
  if (hdiutil.error || hdiutil.status !== 0) {
    console.warn('[package-slim] hdiutil not found; skipping macOS .dmg build');
    return null;
  }

  const dmgWork = path.join(path.dirname(stageRoot), `.dmg-work-${arch}-${process.pid}`);
  const appBundle = path.join(dmgWork, 'Could I Be Your Partner.app');
  const contentsDir = path.join(appBundle, 'Contents');
  const macosDir = path.join(contentsDir, 'MacOS');
  const resourcesDir = path.join(contentsDir, 'Resources');

  fs.rmSync(dmgWork, { recursive: true, force: true });
  fs.mkdirSync(macosDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });

  try {
    for (const bin of ['cibyp', 'cibyp-backend-rs', 'cibyp-tui-rs']) {
      const src = path.join(stageRoot, bin);
      if (fs.existsSync(src)) {
        const dst = path.join(macosDir, bin);
        fs.copyFileSync(src, dst);
        fs.chmodSync(dst, 0o755);
      }
    }
    copyFilteredDir(path.join(stageRoot, 'app'), path.join(resourcesDir, 'app'));
    fs.copyFileSync(
      path.join(stageRoot, 'slim-manifest.json'),
      path.join(resourcesDir, 'slim-manifest.json'),
    );
    for (const helper of ['aria2', 'native-tray', 'wallet-signer', 'quant-engine']) {
      const src = path.join(stageRoot, helper);
      if (fs.existsSync(src)) {
        copyFilteredDir(src, path.join(resourcesDir, helper));
      }
    }
    const icnsSrc = path.join(PROJECT_ROOT, 'assets/icons/icons/icon.icns');
    if (fs.existsSync(icnsSrc)) {
      fs.copyFileSync(icnsSrc, path.join(resourcesDir, 'icon.icns'));
    }

    const shortVer = String(version).split('-')[0] || '2.0.0';
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleDisplayName</key><string>Could I Be Your Partner</string>
  <key>CFBundleExecutable</key><string>cibyp</string>
  <key>CFBundleIconFile</key><string>icon.icns</string>
  <key>CFBundleIdentifier</key><string>org.b5-software.cibyp</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Could I Be Your Partner</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${shortVer}</string>
  <key>CFBundleVersion</key><string>${version}</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSLocalNetworkUsageDescription</key><string>Connect to local WebUI and Remote devices on the local network.</string>
  <key>NSMicrophoneUsageDescription</key><string>Provide voice input and local wake-word processing.</string>
  <key>NSAppleEventsUsageDescription</key><string>Automate supported desktop workflows when explicitly authorized.</string>
</dict>
</plist>
`;
    fs.writeFileSync(path.join(contentsDir, 'Info.plist'), plist, 'utf8');

    // Ad-hoc sign so Apple Silicon (arm64) executes all bundled Mach-O binaries cleanly.
    const signRes = spawnSync(
      '/usr/bin/codesign',
      ['--force', '--deep', '--sign', '-', '--timestamp=none', appBundle],
      { encoding: 'utf8', timeout: 120000 },
    );
    if (signRes.error || signRes.status !== 0) {
      throw new Error(
        `macOS ad-hoc codesign failed: ${signRes.stderr || signRes.error?.message || signRes.status}`,
      );
    }

    fs.symlinkSync('/Applications', path.join(dmgWork, 'Applications'));
    fs.rmSync(outFile, { force: true });
    console.log(`[package-slim] Building lightweight macOS DMG: ${path.basename(outFile)}`);
    const dmgRes = spawnSync(
      '/usr/bin/hdiutil',
      [
        'create',
        '-volname',
        `Could I Be Your Partner ${version}`,
        '-srcfolder',
        dmgWork,
        '-ov',
        '-format',
        'UDZO',
        outFile,
      ],
      { encoding: 'utf8', timeout: 10 * 60 * 1000 },
    );
    if (dmgRes.error || dmgRes.status !== 0) {
      throw new Error(
        `hdiutil create failed: ${dmgRes.stderr || dmgRes.stdout || dmgRes.error?.message || dmgRes.status}`,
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
      format: 'dmg',
    };
  } finally {
    fs.rmSync(dmgWork, { recursive: true, force: true });
  }
}

function buildLinuxDebInstaller(stageRoot, outFile, { version, arch }) {
  if (process.platform !== 'linux') {
    console.warn('[package-slim] Non-Linux host; skipping Linux .deb installer build');
    return null;
  }
  const dpkgCheck = spawnSync('dpkg-deb', ['--version'], { encoding: 'utf8', timeout: 5000 });
  if (dpkgCheck.error || dpkgCheck.status !== 0) {
    console.warn('[package-slim] dpkg-deb not found; skipping Linux .deb installer build');
    return null;
  }

  const debArch = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : arch;
  // Debian version: replace leading prerelease `-` with `~` so 2.0.0~alpha.1 sorts before 2.0.0.
  const debVersion = String(version).replace(/-/, '~');
  const debWork = path.join(path.dirname(stageRoot), `.deb-work-${arch}-${process.pid}`);
  const optDir = path.join(debWork, 'opt/cibyp');
  const binDir = path.join(debWork, 'usr/bin');
  const appsDir = path.join(debWork, 'usr/share/applications');
  const debianDir = path.join(debWork, 'DEBIAN');

  fs.rmSync(debWork, { recursive: true, force: true });
  fs.mkdirSync(optDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(appsDir, { recursive: true });
  fs.mkdirSync(debianDir, { recursive: true });

  try {
    copyFilteredDir(stageRoot, optDir);
    for (const bin of [
      'cibyp',
      'cibyp-backend-rs',
      'cibyp-tui-rs',
      'install-desktop.sh',
      'aria2/aria2c',
    ]) {
      const target = path.join(optDir, bin);
      if (fs.existsSync(target)) fs.chmodSync(target, 0o755);
    }

    const wrappers = {
      cibyp: '#!/usr/bin/env sh\nexec /opt/cibyp/cibyp "$@"\n',
      'cibyp-tui': '#!/usr/bin/env sh\nexec /opt/cibyp/cibyp-tui-rs "$@"\n',
      'cibyp-code': '#!/usr/bin/env sh\nexec /opt/cibyp/cibyp-tui-rs --mode=code "$@"\n',
      'cibyp-webui':
        '#!/usr/bin/env sh\nexec /opt/cibyp/cibyp-backend-rs --desktop-owner --web --root /opt/cibyp/app "$@"\n',
    };
    for (const [name, body] of Object.entries(wrappers)) {
      fs.writeFileSync(path.join(binDir, name), body, { encoding: 'utf8', mode: 0o755 });
    }

    for (const sz of ['128x128', '256x256', '512x512']) {
      const srcIcon = path.join(PROJECT_ROOT, `assets/icons/icons/${sz}.png`);
      if (fs.existsSync(srcIcon)) {
        const dstDir = path.join(debWork, `usr/share/icons/hicolor/${sz}/apps`);
        fs.mkdirSync(dstDir, { recursive: true });
        fs.copyFileSync(srcIcon, path.join(dstDir, 'cibyp.png'));
      }
    }

    fs.writeFileSync(
      path.join(appsDir, 'cibyp.desktop'),
      `[Desktop Entry]
Type=Application
Name=Could I Be Your Partner
Comment=Rust-first AI Agent desktop and terminal workspace
Exec=/usr/bin/cibyp %U
Icon=cibyp
Terminal=false
Categories=Utility;Development;
StartupWMClass=could-i-be-your-partner
`,
      { encoding: 'utf8', mode: 0o644 },
    );
    fs.writeFileSync(
      path.join(appsDir, 'cibyp-recovery.desktop'),
      `[Desktop Entry]
Type=Application
Name=Could I Be Your Partner (Recovery)
Comment=Boot Guard and Recovery Mode for CIBYP
Exec=/usr/bin/cibyp --recovery
Icon=cibyp
Terminal=false
Categories=Utility;System;
`,
      { encoding: 'utf8', mode: 0o644 },
    );

    let totalBytes = 0;
    const walkSize = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) walkSize(p);
        else if (ent.isFile()) totalBytes += fs.statSync(p).size;
      }
    };
    walkSize(optDir);
    const installedKb = Math.max(1024, Math.ceil(totalBytes / 1024));

    fs.writeFileSync(
      path.join(debianDir, 'control'),
      `Package: could-i-be-your-partner
Version: ${debVersion}
Section: utils
Priority: optional
Architecture: ${debArch}
Installed-Size: ${installedKb}
Maintainer: B5-Software <b5-software@users.noreply.github.com>
Homepage: https://github.com/B5-Software/Could-I-Be-Your-Partner
Description: Could I Be Your Partner (Rust-first lightweight edition)
 Pure-Rust Boot Guard, Recovery, backend, TUI and WebUI workspace with
 tamper-evident source sealing and on-demand verified Node/Electron runtimes.
`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(debianDir, 'postinst'),
      `#!/bin/sh
set -e
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database /usr/share/applications || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q /usr/share/icons/hicolor || true
`,
      { encoding: 'utf8', mode: 0o755 },
    );
    fs.writeFileSync(
      path.join(debianDir, 'postrm'),
      `#!/bin/sh
set -e
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database /usr/share/applications || true
command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -q /usr/share/icons/hicolor || true
`,
      { encoding: 'utf8', mode: 0o755 },
    );

    fs.rmSync(outFile, { force: true });
    console.log(`[package-slim] Building lightweight Linux DEB: ${path.basename(outFile)}`);
    const debRes = spawnSync(
      'dpkg-deb',
      ['--build', '--root-owner-group', '-Zxz', debWork, outFile],
      { encoding: 'utf8', timeout: 10 * 60 * 1000 },
    );
    if (debRes.error || debRes.status !== 0) {
      throw new Error(
        `dpkg-deb failed: ${debRes.stderr || debRes.stdout || debRes.error?.message || debRes.status}`,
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
      format: 'deb',
    };
  } finally {
    fs.rmSync(debWork, { recursive: true, force: true });
  }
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
    if (opts.platform === 'darwin' && process.platform === 'darwin') {
      // Ad-hoc sign standalone Mach-O binaries before archiving so Apple Silicon
      // executes extracted slim tarballs (e.g. via npm launcher) cleanly.
      const sign = spawnSync(
        '/usr/bin/codesign',
        ['--force', '--sign', '-', '--timestamp=none', dst],
        {
          encoding: 'utf8',
          timeout: 30000,
        },
      );
      if (sign.error || sign.status !== 0) {
        throw new Error(
          `macOS codesign failed for ${dstName}: ${sign.stderr || sign.error?.message || sign.status}`,
        );
      }
    }
    copiedBinaries[spec.outBase] = {
      file: dstName,
      size: fs.statSync(dst).size,
      sha256: sha256File(dst),
    };
  }

  if (opts.platform === 'linux') {
    writeLinuxPortableDesktopHelper(stageRoot);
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

  // Copy target-specific native helper resources (aria2c, wallet-signer, quant-engine, macOS tray).
  // Asset folders use electron-builder naming (`win-x64`, `mac-arm64`, `linux-x64`), with `win32-x64` fallback.
  const targetKey = `${opts.platform}-${opts.arch}`;
  const includedHelpers = [];
  for (const helper of [
    {
      base: 'assets/aria2',
      to: 'aria2',
      exec: opts.platform === 'win32' ? 'aria2c.exe' : 'aria2c',
    },
    { base: 'assets/wallet-signer', to: 'wallet-signer' },
    { base: 'assets/quant-engine', to: 'quant-engine' },
    { base: 'assets/native-tray', to: 'native-tray', exec: 'cibyp-tray' },
  ]) {
    const absFrom =
      [
        path.join(PROJECT_ROOT, helper.base, label),
        path.join(PROJECT_ROOT, helper.base, targetKey),
      ].find((p) => fs.existsSync(p)) || null;
    if (absFrom) {
      const dstDir = path.join(stageRoot, helper.to);
      copyFilteredDir(absFrom, dstDir);
      includedHelpers.push(helper.to);
      if (helper.exec && opts.platform !== 'win32') {
        const execPath = path.join(dstDir, helper.exec);
        if (fs.existsSync(execPath)) {
          fs.chmodSync(execPath, 0o755);
          if (opts.platform === 'darwin' && process.platform === 'darwin') {
            spawnSync(
              '/usr/bin/codesign',
              ['--force', '--sign', '-', '--timestamp=none', execPath],
              {
                encoding: 'utf8',
                timeout: 30000,
              },
            );
          }
        }
      }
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
    helpers: includedHelpers,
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

    if (!opts.skipNsis) {
      if (opts.platform === 'win32') {
        const setupName = `cibyp-setup-${pkg.version}-win-${opts.arch}.exe`;
        const setupPath = path.join(opts.outDir, setupName);
        installerMeta = buildWindowsNsisInstaller(stageRoot, setupPath, {
          version: pkg.version,
          arch: opts.arch,
        });
        if (installerMeta) installerFile = setupPath;
      } else if (opts.platform === 'darwin') {
        const setupName = `cibyp-setup-${pkg.version}-mac-${opts.arch}.dmg`;
        const setupPath = path.join(opts.outDir, setupName);
        installerMeta = buildMacosDmgInstaller(stageRoot, setupPath, {
          version: pkg.version,
          arch: opts.arch,
        });
        if (installerMeta) installerFile = setupPath;
      } else if (opts.platform === 'linux') {
        const setupName = `cibyp-setup-${pkg.version}-linux-${opts.arch}.deb`;
        const setupPath = path.join(opts.outDir, setupName);
        installerMeta = buildLinuxDebInstaller(stageRoot, setupPath, {
          version: pkg.version,
          arch: opts.arch,
        });
        if (installerMeta) installerFile = setupPath;
      }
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
  writeLinuxPortableDesktopHelper,
};
