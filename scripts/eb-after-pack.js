/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * electron-builder afterPack 钩子：验证运行文件和安装包边界。
 */

'use strict';

module.exports = async function afterPack(context) {
  const fs = require('node:fs');
  const path = require('path');
  const asar = require('@electron/asar');
  const archive = path.join(context.packager.getResourcesDir(context.appOutDir), 'app.asar');
  require('./check-micro-firmware.cjs').verify(
    path.resolve(__dirname, '..'),
    path.join(archive + '.unpacked', 'assets', 'micro-firmware'),
  );
  require('../src/main/services/quant/native-binary').decode(
    path.join(context.packager.getResourcesDir(context.appOutDir), 'quant-engine'),
    context.electronPlatformName,
    require('builder-util').Arch[context.arch],
  );
  require('../src/main/services/wallet/native-binary').decode(
    path.join(context.packager.getResourcesDir(context.appOutDir), 'wallet-signer'),
    context.electronPlatformName,
    require('builder-util').Arch[context.arch],
  );
  const resourcesDir = context.packager.getResourcesDir(context.appOutDir);
  if (fs.existsSync(path.join(resourcesDir, 'node', 'runtime.json'))) {
    await require('./lib/packaged-cli.cjs').preparePackagedCLI(context);
  } else {
    console.log('[after-pack] Bundled Node runtime omitted (on-demand resource mode)');
  }
  const unpackedDir = archive + '.unpacked';
  if (fs.existsSync(unpackedDir)) {
    const manifest = require('./lib/source-integrity.cjs').generateIntegrityManifest(unpackedDir);
    console.log(
      `[after-pack] Sealed unpacked Node source tree (${manifest.fileCount} files, root=${manifest.rootSha256.slice(0, 12)})`,
    );
  }
  const entries = new Set(asar.listPackage(archive).map((file) => file.split(path.sep).join('/')));
  const dependencyAudit = require('./lib/runtime-dependencies.cjs');
  dependencyAudit.assertNoIssues(
    dependencyAudit.auditArchiveDependencies(entries, (file) =>
      asar.extractFile(archive, file.slice(1).split('/').join(path.sep)).toString('utf8'),
    ),
  );
  const preloads = fs
    .readdirSync(path.join(__dirname, '../src/preload'))
    .filter((file) => file === 'preload.ts' || file.endsWith('-preload.ts'))
    .map((file) => `/src/preload/generated/${file.replace(/\.ts$/, '.js')}`);
  const v3Preloads = fs
    .readdirSync(path.join(__dirname, '../src/preload/generated'))
    .filter((file) => file.startsWith('v3-') && file.endsWith('.js'))
    .map((file) => `/src/preload/generated/${file}`);
  const codeoss = path.join(context.packager.getResourcesDir(context.appOutDir), 'codeoss/app');
  if (fs.existsSync(codeoss)) {
    const lock = require('../integrations/codeoss/runtime-lock.json');
    for (const file of [
      'out/main.js',
      'out/vs/workbench/workbench.desktop.main.js',
      'product.json',
      'extensions/cibyp-workbench/dist/extension.cjs',
      'extensions/git/package.json',
    ]) {
      if (!fs.existsSync(path.join(codeoss, file)))
        throw new Error(`Packaged Code-OSS file missing: ${file}`);
    }
    require('./lib/codeoss-runtime.cjs').verifyCodeOSSDependencies(codeoss);
    const marker = JSON.parse(fs.readFileSync(path.join(codeoss, 'cibyp-runtime.json'), 'utf8'));
    if (
      marker.commit !== lock.commit ||
      marker.platform !== context.electronPlatformName ||
      marker.arch !== require('builder-util').Arch[context.arch]
    )
      throw new Error('Packaged Code-OSS target or version does not match the host');
    const product = JSON.parse(fs.readFileSync(path.join(codeoss, 'product.json'), 'utf8'));
    const checksum = require('node:crypto')
      .createHash('sha256')
      .update(fs.readFileSync(path.join(codeoss, 'out/vs/workbench/workbench.desktop.main.js')))
      .digest('base64')
      .replace(/=+$/, '');
    if (product.checksums['vs/workbench/workbench.desktop.main.js'] !== checksum)
      throw new Error('Packaged Code-OSS integrity metadata does not match its patched workbench');
  }
  for (const required of [
    '/LICENSE',
    '/bin/cibyp.js',
    '/bin/cibyp-tui.js',
    '/bin/cibyp-code.js',
    '/src/main/main.js',
    '/build/backend/main/main.js',
    '/src/main/services/quant/native-engine.js',
    '/src/main/services/quant/native-binary.js',
    '/src/main/services/native-resource.js',
    '/src/main/services/wallet/native-signer.js',
    '/src/main/services/wallet/native-binary.js',
    '/integrations/wallet/runtime-lock.json',
    '/integrations/quant/runtime-lock.json',
    '/integrations/codeoss/runtime-lock.json',
    '/integrations/codeoss/extension/dist/extension.cjs',
    '/scripts/lib/codeoss-patches.cjs',
    '/scripts/lib/codeoss-runtime.cjs',
    '/src/renderer/js/app.js',
    '/src/shared/generated/pricing.cjs',
    '/src/main/vm/generated/guest-tool-worker.cjs',
    ...preloads,
    ...v3Preloads,
  ]) {
    if (!entries.has(required)) throw new Error(`Packaged runtime file missing: ${required}`);
  }
  if (
    context.electronPlatformName === 'darwin' &&
    !entries.has('/src/main/native/macos-computer/cibyp_computer.node')
  ) {
    throw new Error('Packaged macOS Computer Use native module missing');
  }
  if (context.electronPlatformName === 'win32') {
    const guiV3 = path.join(
      context.packager.getResourcesDir(context.appOutDir),
      'gui-v3/cibyp-gui.exe',
    );
    if (!fs.existsSync(guiV3)) {
      throw new Error(`Packaged GUI V3 executable missing: ${guiV3}`);
    }
  }
  const forbidden = [
    '/.git',
    '/tests',
    '/docs',
    '/vm-os',
    '/claude-code-ref',
    '/assets/voice-models',
    '/assets/aria2',
    '/assets/quant-engine',
    '/native/quant-engine',
    '/assets/wallet-signer',
    '/native/wallet-signer',
    '/assets/gui-v3',
    '/native/gui-v3',
  ];
  for (const entry of entries) {
    if (forbidden.some((prefix) => entry === prefix || entry.startsWith(`${prefix}/`)))
      throw new Error(`Unexpected file in app package: ${entry}`);
  }
  console.log('[after-pack] Runtime files and package boundaries verified');
  if (
    context.electronPlatformName === 'win32' &&
    process.platform === 'win32' &&
    require('builder-util').Arch[context.arch] === process.arch
  ) {
    const result = require('node:child_process').spawnSync(
      process.execPath,
      [
        path.resolve(__dirname, '../tests/integration/packaged-startup.cjs'),
        path.join(context.appOutDir, context.packager.appInfo.productFilename + '.exe'),
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 150000 },
    );
    if (result.error || result.status !== 0)
      throw new Error(
        'Packaged GUI startup failed: ' + (result.stderr || result.error || result.stdout),
      );
    process.stdout.write(result.stdout);
  }
};
