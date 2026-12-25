/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createAppPaths } = require('../../tui/electron-shim');
const rustLauncher = require('./rust-launcher');

const DEFAULT_ROOT = path.resolve(__dirname, '../../..');

function parseExplicitFrontend(argv = []) {
  let chosen = '';
  for (const arg of argv) {
    if (arg === '--v3' || arg === '--frontend=v3') chosen = 'v3';
    else if (arg === '--v2' || arg === '--frontend=v2' || arg === '--electron') chosen = 'v2';
    else if (arg === '--v1' || arg === '--frontend=v1') chosen = 'v1';
  }
  return chosen;
}

function readFrontendPreference(userData, argv = [], { platform = process.platform } = {}) {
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

function resolveElectronExecutable({ resources, executable, root = DEFAULT_ROOT } = {}) {
  if (executable) return executable;
  if (process.env.CIBYP_ELECTRON_EXECUTABLE) return process.env.CIBYP_ELECTRON_EXECUTABLE;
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

function stripLauncherFlags(args = []) {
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
  frontend,
  {
    userData,
    key,
    resources,
    executable,
    args = [],
    spawnProcess = spawn,
    platform = process.platform,
    root = DEFAULT_ROOT,
  } = {},
) {
  const targetUserData = userData || createAppPaths().userData;
  const effectiveFrontend =
    frontend === 'v3' && platform === 'win32' ? 'v3' : frontend === 'v2' ? 'v2' : 'v1';
  if (effectiveFrontend === 'v3' && platform === 'win32') {
    const shimApp = {
      isPackaged: !!resources,
      resourcesPath: resources || process.resourcesPath || '',
      getPath: () => targetUserData,
    };
    await rustLauncher.openRustWindow(shimApp, key);
    return { ok: true, frontend: 'v3', engine: 'rust' };
  }

  const electronBin = resolveElectronExecutable({ resources, executable, root });
  if (!electronBin) {
    throw new Error('Electron frontend executable is unavailable.');
  }
  const forwarded = stripLauncherFlags(args);
  const spawnArgs = resources
    ? ['--frontend-only', `--frontend=${effectiveFrontend}`, ...forwarded]
    : [root, '--frontend-only', `--frontend=${effectiveFrontend}`, ...forwarded];
  const env = {
    ...process.env,
    CIBYP_USER_DATA: targetUserData,
    CIBYP_FRONTEND: effectiveFrontend,
  };
  if (resources) env.CIBYP_PACKAGED_RESOURCES = resources;
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawnProcess(electronBin, spawnArgs, {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
    env,
  });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('spawn', resolve);
  });
  child.unref();
  return { ok: true, frontend: effectiveFrontend, engine: 'electron' };
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

async function shutdownOwnerForRebuild(client, meta) {
  let pid = Number(meta?.pid || 0);
  try {
    const snap = await client.request('snapshot', { metadataOnly: true });
    if (Number(snap?.pid)) pid = Number(snap.pid);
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
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function startApp(
  args = [],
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
  } = {},
) {
  const targetUserData = userData || createAppPaths().userData;
  const backendOnly = args.includes('--backend-only') || args.includes('--no-frontend');
  const frontend = readFrontendPreference(targetUserData, args, { platform });
  const shimApp = {
    isPackaged: !!resources,
    resourcesPath: resources || process.resourcesPath || '',
    getPath: () => targetUserData,
  };
  const rustPreparer =
    !backendOnly &&
    frontend === 'v3' &&
    platform === 'win32' &&
    (typeof prepareFrontendImpl === 'function' || launchFrontendImpl === launchFrontend)
      ? prepareFrontendImpl || rustLauncher.prepareRustBinary
      : null;
  const readDiscovery = () => {
    try {
      const discovery = require('./backend-discovery');
      const candidates = process.env.CIBYP_USER_DATA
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
  let client = null;
  let existingMeta = null;
  if (typeof existingBackendImpl === 'function') {
    const probed = await existingBackendImpl(targetUserData);
    if (probed) {
      client = probed.client || probed;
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
  // existing bridge. A separately requested web server must also survive a
  // closed window. Existing owners are shared across all frontends.
  if (!client && !backendOnly && frontend === 'v3' && !args.includes('--web')) {
    const result = await launchFrontendImpl(frontend, {
      userData: targetUserData, resources, executable, args, spawnProcess, platform,
    });
    return { ...result, embeddedOwner: true };
  }
  if (!client) {
    const ensure = ensureBackendImpl || require('../../tui/backend-connect').ensureBackend;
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

module.exports = {
  parseExplicitFrontend,
  readFrontendPreference,
  resolveElectronExecutable,
  launchFrontend,
  startApp,
};
