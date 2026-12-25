/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function buildMacTray(arch = process.arch) {
  if (process.platform !== 'darwin') return;
  if (!['x64', 'arm64'].includes(arch)) throw new Error(`Unsupported macOS architecture: ${arch}`);
  const root = path.resolve(__dirname, '..');
  const src = path.join(root, 'native/macos-tray/tray.m');
  const outLocal = path.join(root, 'native/macos-tray/cibyp-tray');
  const outAssetDir = path.join(root, 'assets/native-tray', `mac-${arch}`);
  const outAsset = path.join(outAssetDir, 'cibyp-tray');
  const clangArch = arch === 'x64' ? 'x86_64' : 'arm64';
  const result = spawnSync(
    'clang',
    [
      '-fobjc-arc',
      '-O2',
      '-mmacosx-version-min=12.0',
      '-arch',
      clangArch,
      '-framework',
      'Cocoa',
      '-framework',
      'Foundation',
      src,
      '-o',
      outLocal,
    ],
    { stdio: 'inherit', shell: false },
  );
  if (result.error || result.status !== 0) {
    throw result.error || new Error(`macOS native tray build failed (${result.status})`);
  }
  fs.mkdirSync(outAssetDir, { recursive: true });
  fs.copyFileSync(outLocal, outAsset);
  fs.chmodSync(outLocal, 0o755);
  fs.chmodSync(outAsset, 0o755);
  console.log(`[tray] Built native macOS menu bar tray (${arch}) -> ${outAsset}`);
}

module.exports = { buildMacTray };
if (require.main === module) buildMacTray(process.argv[2] || process.arch);
