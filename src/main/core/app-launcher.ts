/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { APP_ROOT, ACTIVE_NODE_MODULES_DIR } = require('../../shared/repo-paths') as {
  APP_ROOT: string;
  ACTIVE_NODE_MODULES_DIR: string;
};
const { spawn } = require('node:child_process');
const { createAppPaths } = require('../../tui/electron-shim') as {
  createAppPaths(): { userData: string };
};
const rustLauncher = require('./rust-launcher');

const DEFAULT_ROOT = APP_ROOT;

interface SpawnedChild {
  once(event: string, listener: (...args: never[]) => void): unknown;
  unref(): void;
}
type SpawnProcess = (
  command: string,
  args: string[],
  options: {
    detached: boolean;
    stdio: string;
    windowsHide: boolean;
    env: Record<string, string | undefined>;
  },
) => SpawnedChild;
interface BackendResponse {
  pid?: number | string;
  ok?: boolean;
  [key: string]: unknown;
}
interface BackendClient {
  request(channel: string, ...args: unknown[]): Promise<BackendResponse | null | undefined>;
  close?: () => void;
}
interface BackendMeta {
  pid?: number | string;
  native?: boolean;
  desktopCapable?: boolean;
  [key: string]: unknown;
}
interface ShimApp {
  isPackaged: boolean;
  resourcesPath: string;
  getPath: () => string;
}
interface LaunchFrontendOptions {
  userData?: string;
  key?: string;
  resources?: string;
  executable?: string | null;
  args?: string[];
  spawnProcess?: SpawnProcess;
  platform?: NodeJS.Platform;
  root?: string;
}
interface LaunchFrontendResult {
  ok: boolean;
  frontend: string;
  engine: string;
}
type LaunchFrontendImpl = (
  frontend: string,
  options: LaunchFrontendOptions,
) => LaunchFrontendResult | Promise<LaunchFrontendResult>;
type EnsureBackend = (
  args: string[],
  options: { spawnProcess: SpawnProcess },
) => BackendClient | Promise<BackendClient>;
interface ExistingBackendProbe {
  client?: BackendClient;
  meta?: BackendMeta;
  address?: BackendMeta;
  request?: BackendClient['request'];
  close?: () => void;
}
type ExistingBackendImpl = (
  userData: string,
) => ExistingBackendProbe | null | undefined | Promise<ExistingBackendProbe | null | undefined>;
type PrepareFrontendImpl = (
  shimApp: ShimApp,
  options: { beforeBuild: () => Promise<void> },
) => unknown;
interface ResolveElectronOptions {
  userData?: string;
  resources?: string;
  executable?: string | null;
  root?: string;
  platform?: NodeJS.Platform;
  arch?: string;
}
interface ReadFrontendPreferenceOptions {
  platform?: NodeJS.Platform;
}
interface StartAppOptions {
  resources?: string;
  executable?: string | null;
  spawnProcess?: SpawnProcess;
  ensureBackendImpl?: EnsureBackend;
  existingBackendImpl?: ExistingBackendImpl;
  launchFrontendImpl?: LaunchFrontendImpl;
  prepareFrontendImpl?: PrepareFrontendImpl;
  platform?: NodeJS.Platform;
  userData?: string;
}

function parseExplicitFrontend(argv: string[] = []): string {
  let chosen = '';
  for (const arg of argv) {
    if (arg === '--v3' || arg === '--frontend=v3') chosen = 'v3';
    else if (arg === '--v2' || arg === '--frontend=v2' || arg === '--electron') chosen = 'v2';
    else if (arg === '--v1' || arg === '--frontend=v1') chosen = 'v1';
  }
  return chosen;
}

function readFrontendPreference(
  userData?: string | null,
  argv: string[] = [],
  { platform = process.platform }: ReadFrontendPreferenceOptions = {},
): string {
  let chosen = parseExplicitFrontend(argv);
  if (!chosen && userData) {
    try {
      const settingsPath = path.join(userData, 'data', 'settings.json');
      if (fs.existsSync(settingsPath)) {
        const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
        const fe = parsed?.theme?.frontend;
        if (fe === 'v1' || fe === 'v2' || fe === 'v3') chosen = fe;
      }
    } catch {
      /* Fall back to default frontend when settings cannot be parsed. */
    }
  }
  if (!chosen) chosen = 'v1';
  if (chosen === 'v3' && platform !== 'win32') return 'v2';
  return chosen;
}

function resolveElectronExecutable({
  userData = '',
  resources,
  executable,
  root = DEFAULT_ROOT,
  platform = process.platform,
  arch = process.arch,
}: ResolveElectronOptions = {}): string | null {
  if (executable) return executable;
  const integrity = require('../../../scripts/lib/source-integrity.cjs');
  const isSealedInstall = fs.existsSync(path.join(root, integrity.INTEGRITY_MANIFEST_NAME));
  // 1. Prefer verified on-demand Electron runtime resource under <userData>/components/electron/<ver>/
  if (userData) {
    const managed = require('../services/runtime-components').resolveVerifiedManagedRuntime(
      path.join(userData, 'components'),
      'electron',
      platform,
      arch,
    );
    if (managed) return managed;
  }
  // 2. Allow CIBYP_ELECTRON_EXECUTABLE override ONLY in unsealed dev runs (anti-hijack)
  if (!isSealedInstall && process.env.CIBYP_ELECTRON_EXECUTABLE) {
    return process.env.CIBYP_ELECTRON_EXECUTABLE;
  }
  if (resources) {
    try {
      const marker = JSON.parse(
        fs.readFileSync(path.join(resources, 'cli', 'runtime.json'), 'utf8'),
      );
      if (marker?.executable) {
        const candidate = path.resolve(resources, marker.executable);
        if (fs.existsSync(candidate)) return candidate;
      }
    } catch {
      /* Fall through to require('electron'). */
    }
  }
  try {
    const resolved = require('electron');
    if (typeof resolved === 'string' && resolved) return resolved;
  } catch {
    /* Optional Electron runtime not installed. */
  }
  void root;
  return null;
}

function stripLauncherFlags(args: string[] = []): string[] {
  return args.filter(
    (arg) =>
      arg !== '--backend-only' &&
      arg !== '--no-frontend' &&
      arg !== '--v1' &&
      arg !== '--v2' &&
      arg !== '--v3' &&
      arg !== '--electron' &&
      !String(arg).startsWith('--frontend='),
  );
}

async function launchFrontend(
  frontend: string,
  {
    userData,
    key,
    resources,
    executable,
    args = [],
    spawnProcess = spawn,
    platform = process.platform,
    root = DEFAULT_ROOT,
  }: LaunchFrontendOptions = {},
): Promise<LaunchFrontendResult> {
  const targetUserData = userData || createAppPaths().userData;
  const effectiveFrontend =
    frontend === 'v3' && platform === 'win32' ? 'v3' : frontend === 'v2' ? 'v2' : 'v1';
  if (effectiveFrontend === 'v3' && platform === 'win32') {
    const shimApp = {
      isPackaged: !!resources,
      resourcesPath:
        resources || (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || '',
      getPath: () => targetUserData,
    };
    await rustLauncher.openRustWindow(shimApp, key);
    return { ok: true, frontend: 'v3', engine: 'rust' };
  }

  const integrity = require('../../../scripts/lib/source-integrity.cjs');
  const isSealedInstall = fs.existsSync(path.join(root, integrity.INTEGRITY_MANIFEST_NAME));
  if (isSealedInstall) {
    const check = integrity.verifyIntegrityManifest(root);
    if (!check.ok) {
      throw new Error(`Refusing to launch Electron frontend (${check.code}): ${check.error}`);
    }
  }
  const electronBin = resolveElectronExecutable({
    userData: targetUserData,
    resources,
    executable,
    root,
    platform,
  });
  if (!electronBin) {
    throw new Error(
      '尚未安装 Electron 桌面界面组件。请先前往「设置 → 资源下载」安装 Electron 后再切换至 V1/V2 界面（或继续使用 V3 原生界面）。',
    );
  }
  const forwarded = stripLauncherFlags(args);
  const electronBase = path.basename(electronBin).toLowerCase();
  const isStandaloneElectron =
    electronBase === 'electron' ||
    electronBase === 'electron.exe' ||
    electronBin.includes(`${path.sep}components${path.sep}electron${path.sep}`);
  const spawnArgs =
    resources && !isStandaloneElectron
      ? ['--frontend-only', `--frontend=${effectiveFrontend}`, ...forwarded]
      : [root, '--frontend-only', `--frontend=${effectiveFrontend}`, ...forwarded];
  const env: Record<string, string | undefined> = {
    ...integrity.sanitizeChildEnv(process.env, { sealed: isSealedInstall }),
    CIBYP_USER_DATA: targetUserData,
    CIBYP_FRONTEND: effectiveFrontend,
  };
  if (
    ACTIVE_NODE_MODULES_DIR &&
    ACTIVE_NODE_MODULES_DIR !== path.join(root, 'node_modules') &&
    fs.existsSync(ACTIVE_NODE_MODULES_DIR)
  ) {
    env.NODE_PATH = ACTIVE_NODE_MODULES_DIR;
    env.CIBYP_VERIFIED_NODE_MODULES = ACTIVE_NODE_MODULES_DIR;
  }
  if (resources) env.CIBYP_PACKAGED_RESOURCES = resources;

  const child = spawnProcess(electronBin, spawnArgs, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    env,
  });
  await new Promise<void>((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
  return { ok: true, frontend: effectiveFrontend, engine: 'electron' };
}

function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown } | null | undefined)?.code === 'EPERM';
  }
}

async function shutdownOwnerForRebuild(
  client: BackendClient,
  meta: BackendMeta | null,
): Promise<void> {
  let pid = Number(meta?.pid || 0);
  try {
    const snap = await client.request('snapshot', { metadataOnly: true });
    if (snap && Number(snap.pid)) pid = Number(snap.pid);
  } catch {
    /* Fall back to the discovery pid. */
  }
  await client.request('backend:shutdown').catch(() => {});
  try {
    client.close?.();
  } catch {
    /* ignore */
  }
  const until = Date.now() + 15000;
  while (Date.now() < until && processAlive(pid)) {
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
}

async function startApp(
  args: string[] = [],
  {
    resources = process.env.CIBYP_PACKAGED_RESOURCES || '',
    executable,
    spawnProcess = spawn,
    ensureBackendImpl,
    existingBackendImpl,
    launchFrontendImpl = launchFrontend,
    prepareFrontendImpl,
    platform = process.platform,
    userData,
  }: StartAppOptions = {},
) {
  const targetUserData = userData || createAppPaths().userData;
  const backendOnly = args.includes('--backend-only') || args.includes('--no-frontend');
  const frontend = readFrontendPreference(targetUserData, args, { platform });
  const shimApp = {
    isPackaged: !!resources,
    resourcesPath:
      resources || (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || '',
    getPath: () => targetUserData,
  };
  const rustPreparer =
    !backendOnly &&
    frontend === 'v3' &&
    platform === 'win32' &&
    (typeof prepareFrontendImpl === 'function' || launchFrontendImpl === launchFrontend)
      ? prepareFrontendImpl || rustLauncher.prepareRustBinary
      : null;
  const readDiscovery = (): BackendMeta | null => {
    try {
      const discovery = require('./backend-discovery') as {
        readBackend(dir: string): BackendMeta | null;
      };
      const candidates: string[] = process.env.CIBYP_USER_DATA
        ? [targetUserData]
        : require('../../tui/electron-shim').candidateUserDataDirs();
      for (const dir of candidates) {
        const hit = discovery.readBackend(dir);
        if (hit) return hit;
      }
    } catch {
      /* ignore */
    }
    return null;
  };
  let client: BackendClient | null = null;
  let existingMeta: BackendMeta | null = null;
  if (typeof existingBackendImpl === 'function') {
    const probed = await existingBackendImpl(targetUserData);
    if (probed) {
      client = (probed.client || probed) as BackendClient;
      existingMeta = probed.meta || probed.address || null;
    }
  } else if (!ensureBackendImpl) {
    const found = readDiscovery();
    if (found) {
      client = await require('../../tui/backend-connect').existingBackend(
        targetUserData,
        process.env.CIBYP_USER_DATA
          ? []
          : require('../../tui/electron-shim').candidateUserDataDirs(),
      );
      if (client) existingMeta = found;
    }
  }
  if (rustPreparer) {
    // Rebuild V3 before booting the backend owner (which spawns the tray daemon from
    // cibyp-gui.exe). A running owner/tray locks the exe on Windows, so stop it first
    // and wait until the binary can be replaced.
    await rustPreparer(shimApp, {
      beforeBuild: async () => {
        if (!client) return;
        await shutdownOwnerForRebuild(client, existingMeta);
        client = null;
        existingMeta = null;
      },
    });
  }
  // The first native window can host the same headless owner inside its
  // existing bridge when using the Node backend. When Rust backend is selected
  // or a separately requested web server must survive a closed window, launch
  // the shared external backend owner instead.
  const preferredEngine = require('./backend-engine').readPreferredEngine(
    targetUserData,
    args,
    process.env,
  );
  if (
    !client &&
    !backendOnly &&
    frontend === 'v3' &&
    preferredEngine !== 'rust' &&
    !args.includes('--web')
  ) {
    const result = await launchFrontendImpl(frontend, {
      userData: targetUserData,
      resources,
      executable,
      args,
      spawnProcess,
      platform,
    });
    return { ...result, embeddedOwner: true };
  }
  if (!client) {
    const ensure =
      ensureBackendImpl ||
      (
        require('../../tui/backend-connect') as {
          ensureBackend: EnsureBackend;
        }
      ).ensureBackend;
    client = await ensure(args, { spawnProcess });
    existingMeta = readDiscovery();
  }
  let ownerPid = 0;
  try {
    const snap = await client.request('snapshot', { metadataOnly: true }).catch(() => null);
    ownerPid = Number(snap?.pid || existingMeta?.pid || 0);
    if (backendOnly) {
      return { ok: true, backendOnly: true, ownerPid };
    }
    if (
      (frontend === 'v1' || frontend === 'v2') &&
      existingMeta?.native &&
      existingMeta?.desktopCapable
    ) {
      const res = await client.request('desktop:open', { frontend }).catch(() => null);
      if (res?.ok !== false) {
        return { ok: true, frontend, engine: 'electron', reusedOwner: true, ownerPid };
      }
    }
    const result = await launchFrontendImpl(frontend, {
      userData: targetUserData,
      resources,
      executable,
      args,
      spawnProcess,
      platform,
    });
    return { ...result, ownerPid };
  } finally {
    client?.close?.();
  }
}

export {
  parseExplicitFrontend,
  readFrontendPreference,
  resolveElectronExecutable,
  launchFrontend,
  startApp,
};
