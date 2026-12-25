/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function prepareGuiV3(platform, arch, projectRoot = path.resolve(__dirname, '../..')) {
  if (platform !== 'win32') return null;
  require('./ime-index.cjs').prepareImeIndex(projectRoot);
  const manifest = path.join(projectRoot, 'native/gui-v3/Cargo.toml');
  const destDir = path.join(projectRoot, 'assets/gui-v3', `${platform}-${arch}`);
  const dest = path.join(destDir, 'cibyp-gui.exe');
  if (process.env.CIBYP_SKIP_GUI_V3_BUILD === '1' && fs.existsSync(dest)) return dest;

  const args = ['build', '--release', '--locked', '--manifest-path', manifest];
  let binary = path.join(projectRoot, 'native/gui-v3/target/release/cibyp-gui.exe');
  if (arch === 'arm64' && process.arch !== 'arm64') {
    args.push('--target', 'aarch64-pc-windows-msvc');
    binary = path.join(
      projectRoot,
      'native/gui-v3/target/aarch64-pc-windows-msvc/release/cibyp-gui.exe',
    );
  }
  const result = spawnSync('cargo', args, {
    cwd: projectRoot,
    windowsHide: true,
    stdio: 'inherit',
    shell: false,
  });
  if (result.error || result.status !== 0) {
    throw new Error(
      'GUI V3 native build failed: ' + (result.error?.message || `exit ${result.status}`),
    );
  }
  if (!fs.existsSync(binary)) throw new Error(`GUI V3 binary missing: ${binary}`);
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(binary, dest);
  return dest;
}

module.exports = { prepareGuiV3 };
