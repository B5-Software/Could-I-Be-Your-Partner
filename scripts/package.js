/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * electron-builder 打包入口（build / build:win / build:mac / build:linux / dist / build-no-tarot*）：
 *   1. 刷新 build-info.json（Splash 顶部 git 哈希，与 dev 一致）
 *   2. 若 git 可用，把版本号改写为 semver build metadata：
 *        1.7.0-alpha.32 -> 1.7.0-alpha.32+9f7f7fb
 *      通过 electron-builder 的 extraMetadata 注入打包产物内的 package.json，
 *      安装后 app.getVersion() 即返回带 hash 的版本（About / 更新检测可见）。
 *      仓库内 package.json 保持干净，dev 模式（npm start）不受影响。
 *   3. 透传其余参数并启动 electron-builder
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');

function getGitHash() {
  try {
    const info = JSON.parse(fs.readFileSync(path.join(projectRoot, 'build-info.json'), 'utf-8'));
    return String(info.gitHash || '').trim();
  } catch {
    return '';
  }
}

/**
 * 剔除 ssh2 的可选原生依赖 cpu-features。
 *
 * 原因：cpu-features 的 npm 包里缺少 gyp 子模块（buildcheck.gypi），而 electron-builder
 * 的 @electron/rebuild 会扫描 node_modules 并对所有 native 模块重编译 →
 * 六个平台全部构建失败（gyp: buildcheck.gypi not found）。
 * ssh2 对它的引用包在 try/catch 里（lib/protocol/constants.js），缺失时自动回退纯 JS 实现，
 * 功能不受影响（仅少一点 CPU 特性探测的加速）。
 */
function dropUnbuildableOptionalDeps() {
  const targets = ['cpu-features'];
  for (const name of targets) {
    const dir = path.join(projectRoot, 'node_modules', name);
    if (!fs.existsSync(dir)) continue;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
      console.log(`[package] 已剔除无法编译的可选原生依赖: ${name}`);
    } catch (e) {
      console.warn(`[package] 剔除 ${name} 失败（可能被占用）: ${e.message}`);
    }
  }
}

async function main() {
  await require('./build-backend-ts.cjs').buildBackend({ quiet: true });
  await require('./check-runtime-deps.cjs').main(projectRoot);
  require('./prepare-cli').prepareLinuxInstallers();
  const pkg = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf-8'));
  const gitHash = getGitHash();
  const ebArgs = process.argv.slice(2);

  dropUnbuildableOptionalDeps();

  if (gitHash) {
    const version = `${pkg.version}+${gitHash}`;
    console.log(`[package] 版本号注入 build metadata: ${pkg.version} -> ${version}`);
    ebArgs.push(`--config.extraMetadata.version=${version}`);
  } else {
    console.log('[package] git 不可用，保持原版本号:', pkg.version);
  }

  // 发布统一由 CI 的 release job（gh release create）完成，electron-builder 不做自动发布。
  // electron-builder 26 在 CI 环境未显式指定 --publish 时默认 onTagOrDraft 触发发布，
  // 而 Actions runner 不会自动导出 GH_TOKEN/GITHUB_TOKEN，会导致构建完成后报错。
  if (!ebArgs.includes('--publish') && !ebArgs.includes('-p')) {
    ebArgs.push('--publish', 'never');
  }

  // 直接调用本地 electron-builder CLI（跨平台，避免 Windows 下 spawn .cmd 的 EINVAL 问题）
  const cli = path.join(projectRoot, 'node_modules', 'electron-builder', 'cli.js');
  process.exitCode = await require('./lib/package-retry.cjs').packageWithRetry({
    args: ebArgs,
    projectRoot,
    pkg,
    run: (builderArgs) =>
      new Promise((resolve, reject) => {
        const args = [
          '--require',
          path.join(__dirname, 'lib/build-fetch.cjs'),
          cli,
          ...builderArgs,
        ];
        console.log(`[package] 执行: ${process.execPath} ${args.join(' ')}`);
        const child = spawn(process.execPath, args, {
          cwd: projectRoot,
          stdio: ['inherit', 'pipe', 'pipe'],
          shell: false,
        });
        let output = '';
        const forward = (stream) => (chunk) => {
          stream.write(chunk);
          output = (output + chunk.toString()).slice(-128 * 1024);
        };
        child.stdout.on('data', forward(process.stdout));
        child.stderr.on('data', forward(process.stderr));
        child.once('error', reject);
        child.once('close', (code, signal) => resolve({ code: code ?? 1, signal, output }));
      }),
  });
}

if (require.main === module) {
  require('./build-info')();
  require('./build-app-bundle')
    .buildApp()
    .then(main)
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}
