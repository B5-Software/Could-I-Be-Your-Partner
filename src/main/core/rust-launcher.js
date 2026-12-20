/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function newestMtime(target) {
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    return 0;
  }
  if (!stat.isDirectory()) return stat.mtimeMs;
  let latest = 0;
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    const mtime = newestMtime(path.join(target, entry.name));
    if (mtime > latest) latest = mtime;
  }
  return latest;
}

function needsRustBuild(dir, executable) {
  if (!fs.existsSync(executable)) return true;
  const binTime = fs.statSync(executable).mtimeMs;
  const sources = [
    path.join(dir, 'Cargo.toml'),
    path.join(dir, 'Cargo.lock'),
    path.join(dir, 'build.rs'),
    path.join(dir, 'src'),
  ];
  return sources.some((src) => newestMtime(src) > binTime);
}

function resolveRustPaths(app) {
  const root = path.resolve(__dirname, '../../..');
  const dir = app.isPackaged
    ? path.join(process.resourcesPath, 'gui-v3')
    : path.join(root, 'native/gui-v3');
  const executable = path.join(dir, app.isPackaged ? '' : 'target/release', 'cibyp-gui.exe');
  return { root, dir, executable };
}

function rustEnv(app, key) {
  const env = { ...process.env, CIBYP_USER_DATA: app.getPath('userData') };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CIBYP_V3_SESSION;
  if (app.isPackaged) env.CIBYP_PACKAGED_RESOURCES = process.resourcesPath;
  if (typeof key === 'string' && /^[a-z0-9_:.-]{1,256}$/i.test(key)) env.CIBYP_V3_SESSION = key;
  return env;
}

async function prepareRustBinary(app) {
  if (process.platform !== 'win32') throw Error('V3 的独立窗口目前支持 Windows');
  const { root, dir, executable } = resolveRustPaths(app);
  if (!app.isPackaged && needsRustBuild(dir, executable)) {
    // Only invoke cargo when Rust sources or manifests are newer than the release binary.
    await new Promise((resolve, reject) => {
      const build = spawn(
        'cargo',
        ['build', '--release', '--locked', '--manifest-path', path.join(dir, 'Cargo.toml')],
        {
          cwd: root,
          env: rustEnv(app),
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
        },
      );
      let output = '';
      build.stderr.on('data', (data) => {
        output = (output + data).slice(-1500);
      });
      build.once('error', reject);
      build.once('exit', (code) =>
        code === 0 ? resolve() : reject(Error(output || 'Rust 编译失败')),
      );
    });
  }
  if (!fs.existsSync(executable)) throw Error('缺少 V3 桌面程序，请安装包含 Rust 窗口的版本');
  return { root, dir, executable };
}

async function spawnRustWindow(app, key) {
  const { root, dir, executable } = resolveRustPaths(app);
  // windowsHide must stay false for GUI apps: otherwise Windows sets STARTF_USESHOWWINDOW=SW_HIDE
  // and ignores the process's first ShowWindow call.
  const child = spawn(executable, [], {
    cwd: app.isPackaged ? dir : root,
    env: rustEnv(app, key),
    stdio: 'ignore',
    windowsHide: false,
    detached: true,
  });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
  return { ok: true };
}

let launching;
async function launch(app, key) {
  await prepareRustBinary(app);
  return spawnRustWindow(app, key);
}

function openRustWindow(app, key) {
  return (launching ??= launch(app, key).finally(() => {
    launching = undefined;
  }));
}
module.exports = {
  openRustWindow,
  prepareRustBinary,
  spawnRustWindow,
  resolveRustPaths,
  needsRustBuild,
};
