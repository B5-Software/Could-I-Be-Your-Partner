/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * 打包前置资源准备（跨平台）：
 *   1. aria2 二进制（scripts/download-aria2.js --all，已存在即跳过）
 *   2. Font Awesome / Tesseract OCR / Three.js / IME 词库
 *      （scripts/fetch-assets.sh 或 fetch-assets.ps1，--skip-geogebra）
 *
 * GeoGebra 离线包与 UI 字体由 scripts/download-voice-models.js 负责，
 * fetch-assets 中重叠的 GeoGebra 部分跳过，避免重复下载。
 *
 * 这些资源均被 .gitignore 忽略（不在版本库），新克隆/CI 构建必须显式准备，
 * 否则 electron-builder 会因 extraResources（aria2）缺失而失败，
 * OCR / 图标 / IME / PCB3D 等功能静默缺失。
 */

'use strict';

const path = require('path');
const { spawnSync } = require('child_process');

const projectRoot = path.resolve(__dirname, '..');

function run(cmd, args) {
  console.log(`[prepare-build-assets] 执行: ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: projectRoot, shell: false, windowsHide: true });
  if (r.error) {
    console.error(`[prepare-build-assets] 启动失败: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`[prepare-build-assets] 退出码 ${r.status}（${cmd}）`);
    process.exit(r.status === null ? 1 : r.status);
  }
}

console.log('[prepare-build-assets] 开始准备打包资源...');

// 1. aria2 二进制（全部平台；extraResources 引用 assets/aria2/${os}-${arch}，缺失会打包失败）。
//    --all 模式单平台失败仅警告不退出（download-aria2.js 内已含 3 次下载重试）
run(process.execPath, [path.join(__dirname, 'download-aria2.js'), '--all']);

// 2. fetch-assets：Font Awesome / Three.js / IME 词库（OCR 模型与 GeoGebra 已移出默认安装包）
//    必须用 pwsh（PowerShell 7）：ps1 为 UTF-8 无 BOM，Windows PowerShell 5.1
//    会按 ANSI 解码，中文注释中的 UTF-8 字节可能被误读为引号导致解析失败
if (process.platform === 'win32') {
  const pwsh = 'pwsh';
  const args = [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(__dirname, 'fetch-assets.ps1'),
    '-SkipGeoGebra',
    '-SkipOCR',
  ];
  // Hide the child window: PowerShell then skips Windows taskbar COM initialization,
  // which can crash the CLR on ARM64 runners before the asset script starts.
  const r = spawnSync(pwsh, args, { stdio: 'inherit', cwd: projectRoot, shell: false, windowsHide: true });
  if (r.error) {
    // 老环境无 pwsh：退回 Windows PowerShell 5.1（脚本已带 UTF-8 BOM，可正确解析）
    run('powershell', args);
  } else if (r.status !== 0) {
    console.error(`[prepare-build-assets] 退出码 ${r.status}（pwsh）`);
    process.exit(r.status === null ? 1 : r.status);
  }
} else {
  run('bash', [path.join(__dirname, 'fetch-assets.sh'), '--skip-geogebra', '--skip-ocr']);
}

// 3. 确保中文 IME 压缩词库 assets/ime/ime-dict-zh.json.gz（约 16MB，替代 53MB 未压缩 JS）存在
run(process.execPath, [path.join(__dirname, 'build-ime-dicts.js'), '--compress-existing']);

console.log('[prepare-build-assets] 全部资源就绪');
