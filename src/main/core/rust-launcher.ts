/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { spawn } = require('node:child_process') as {
  spawn: typeof import('node:child_process').spawn;
};
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { APP_ROOT } = require('../../shared/repo-paths') as { APP_ROOT: string };

interface RustAppLike {
  resourcesPath?: string | null;
  isPackaged?: boolean;
  getPath(name: string): string;
}

interface ResolvedRustPaths {
  root: string;
  dir: string;
  executable: string;
}

interface PrepareRustBinaryOptions {
  beforeBuild?: (info: ResolvedRustPaths) => unknown;
}

interface WaitUnlockedOptions {
  timeoutMs?: number;
  intervalMs?: number;
}

function newestMtime(target: string): number {
  let stat: import('node:fs').Stats;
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

function needsRustBuild(dir: string, executable: string): boolean {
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

function resolveRustPaths(app: RustAppLike): ResolvedRustPaths {
  const root = APP_ROOT;
  const resDir = (app.resourcesPath ||
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath) as string;
  const dir = app.isPackaged ? path.join(resDir, 'gui-v3') : path.join(root, 'native/gui-v3');
  const executable = path.join(dir, app.isPackaged ? '' : 'target/release', 'cibyp-gui.exe');
  return { root, dir, executable };
}

function rustEnv(app: RustAppLike, key?: unknown): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, CIBYP_USER_DATA: app.getPath('userData') };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CIBYP_V3_SESSION;
  if (app.isPackaged)
    env.CIBYP_PACKAGED_RESOURCES =
      app.resourcesPath || (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof key === 'string' && /^[a-z0-9_:.-]{1,256}$/i.test(key)) env.CIBYP_V3_SESSION = key;
  return env;
}

function executableWritable(executable: string): boolean {
  try {
    const fd = fs.openSync(executable, 'r+');
    fs.closeSync(fd);
    return true;
  } catch {
    return false;
  }
}

async function waitForExecutableUnlocked(
  executable: string,
  { timeoutMs = 0, intervalMs = 120 }: WaitUnlockedOptions = {},
): Promise<boolean> {
  if (!fs.existsSync(executable)) return true;
  const until = Date.now() + timeoutMs;
  for (;;) {
    if (executableWritable(executable)) return true;
    if (Date.now() >= until) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, intervalMs));
  }
}

const LOCKED_EXE_MESSAGE =
  'cibyp-gui.exe 正在被运行中的 CIBYP 占用，无法重新编译。请先退出 CIBYP（托盘右键 → 退出）后再重试。';

async function prepareRustBinary(
  app: RustAppLike,
  { beforeBuild }: PrepareRustBinaryOptions = {},
): Promise<ResolvedRustPaths> {
  if (process.platform !== 'win32') throw Error('V3 的独立窗口目前支持 Windows');
  const { root, dir, executable } = resolveRustPaths(app);
  if (!app.isPackaged && needsRustBuild(dir, executable)) {
    if (typeof beforeBuild === 'function') await beforeBuild({ root, dir, executable });
    // Windows 不允许覆盖正在运行的 exe；等旧托盘/窗口进程释放文件后再调用 cargo。
    const unlocked = await waitForExecutableUnlocked(executable, {
      timeoutMs: typeof beforeBuild === 'function' ? 15000 : 0,
    });
    if (!unlocked) throw Error(LOCKED_EXE_MESSAGE);
    // Only invoke cargo when Rust sources or manifests are newer than the release binary.
    await new Promise<void>((resolve, reject) => {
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
      build.stderr!.on('data', (data) => {
        output = (output + data).slice(-1500);
      });
      build.once('error', reject);
      build.once('exit', (code) => {
        if (code === 0) return resolve();
        const locked =
          /failed to remove file|os error 5|拒绝访问/i.test(output) &&
          !output.includes(LOCKED_EXE_MESSAGE);
        reject(Error((output || 'Rust 编译失败') + (locked ? '\n' + LOCKED_EXE_MESSAGE : '')));
      });
    });
  }
  if (!fs.existsSync(executable)) throw Error('缺少 V3 桌面程序，请安装包含 Rust 窗口的版本');
  return { root, dir, executable };
}

async function spawnRustWindow(
  app: RustAppLike,
  key?: unknown,
  lang?: unknown,
): Promise<{ ok: true }> {
  const { root, dir, executable } = resolveRustPaths(app);
  const args = typeof lang === 'string' && lang ? ['--lang', lang] : [];
  // windowsHide must stay false for GUI apps: otherwise Windows sets STARTF_USESHOWWINDOW=SW_HIDE
  // and ignores the process's first ShowWindow call.
  const child = spawn(executable, args, {
    cwd: app.isPackaged ? dir : root,
    env: rustEnv(app, key),
    stdio: 'ignore',
    windowsHide: false,
    detached: true,
  });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
  return { ok: true };
}

let launching: Promise<{ ok: true }> | undefined;
async function launch(app: RustAppLike, key?: unknown): Promise<{ ok: true }> {
  await prepareRustBinary(app);
  return spawnRustWindow(app, key);
}

function openRustWindow(app: RustAppLike, key?: unknown): Promise<{ ok: true }> {
  return (launching ??= launch(app, key).finally(() => {
    launching = undefined;
  }));
}
export {
  openRustWindow,
  prepareRustBinary,
  spawnRustWindow,
  resolveRustPaths,
  needsRustBuild,
  waitForExecutableUnlocked,
};
