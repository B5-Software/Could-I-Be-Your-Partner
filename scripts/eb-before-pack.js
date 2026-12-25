/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * electron-builder beforePack 钩子（模块式）。
 * electron-builder 26 起不再支持 shell 命令字符串形式的钩子，
 * 只接受可解析的模块路径（default export 或命名导出 beforePack）。
 * 职责：打包前准备核心原生资源、刷新 build-info.json 并裁剪跨平台/跨架构原生二进制。
 */

'use strict';

const buildInfo = require('./build-info');

exports.beforePack = async (context) => {
  const platform = context.electronPlatformName;
  const arch = require('builder-util').Arch[context.arch];
  require('./check-micro-firmware.cjs').verify();
  await require('./lib/quant-engine-runtime.cjs').prepareQuantEngine(platform, arch);
  await require('./lib/wallet-signer-runtime.cjs').prepareWalletSigner(platform, arch);
  if (platform === 'win32') {
    require('./lib/gui-v3-runtime.cjs').prepareGuiV3(platform, arch);
  }
  // Tor, Code-OSS, and Node CLI runtime can be excluded for lighter offline builds.
  // Full Electron installers keep bundled Node unless CIBYP_BUNDLE_NODE=0 is explicitly set;
  // default slim packages use `scripts/package-slim.cjs` with zero Node & zero Electron binaries.
  if (process.env.CIBYP_BUNDLE_TOR === '1') {
    await require('./lib/tor-runtime.cjs').prepareTor(platform, arch);
  }
  if (process.env.CIBYP_BUNDLE_NODE !== '0') {
    await require('./prepare-cli').prepareCLI(platform, arch);
  }
  if (process.env.CIBYP_BUNDLE_CODEOSS === '1') {
    await require('./prepare-codeoss').prepareCodeOSS(platform, arch);
  }
  buildInfo();
  if (platform === 'darwin') {
    require('./build-macos-computer').buildMacComputer(arch);
  }
  // Platform-level negative-only `files` creates another unrestricted matcher
  // in electron-builder. Keep native platform + arch exclusions in the root allowlist.
  const platforms = ['win32', 'darwin', 'linux'];
  const arches = ['x64', 'arm64', 'ia32', 'arm'];
  const managedPrefixes = [
    '!assets/ui-fonts/',
    '!node_modules/onnxruntime-node/bin/napi-v6/',
    '!node_modules/node-pty/prebuilds/',
    '!node_modules/@serialport/bindings-cpp/prebuilds/',
  ];
  const exclusions = [
    ...(platform === 'win32'
      ? []
      : [
          '!assets/ui-fonts/LXGWWenKai-Regular.ttf',
          '!assets/ui-fonts/NotoSerifSC*.ttf',
          '!assets/ui-fonts/NotoSansSC*.ttf',
        ]),
    // onnxruntime-node: exclude other OSes AND other CPU architectures on the target OS
    ...platforms
      .filter((item) => item !== platform)
      .map((item) => `!node_modules/onnxruntime-node/bin/napi-v6/${item}/**`),
    ...arches
      .filter((item) => item !== arch)
      .map((item) => `!node_modules/onnxruntime-node/bin/napi-v6/${platform}/${item}/**`),
    // node-pty & serialport prebuilds: exclude non-target OS/arch combinations
    ...platforms.flatMap((p) =>
      arches
        .filter((a) => p !== platform || a !== arch)
        .flatMap((a) => [
          `!node_modules/node-pty/prebuilds/${p}-${a}/**`,
          `!node_modules/@serialport/bindings-cpp/prebuilds/${p}-${a}/**`,
        ]),
    ),
  ];
  for (const fileSet of context.packager.info.config.files || []) {
    if (typeof fileSet !== 'object' || fileSet.from) continue;
    const filters = Array.isArray(fileSet.filter) ? fileSet.filter : [fileSet.filter];
    // A process can package multiple platforms; replace the previous target's filters.
    fileSet.filter = [
      ...filters.filter(
        (filter) => filter && !managedPrefixes.some((prefix) => filter.startsWith(prefix)),
      ),
      ...exclusions,
    ];
  }
};
