/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { Agent, request } = require('undici');
const { createAppPaths, candidateUserDataDirs } = require('./electron-shim');
const { readBackend, fileFor } = require('../main/core/backend-discovery');
const { BackendClient } = require('../shared/backend-client');

const ownerDispatcher = new Agent({ connections: 8 });
const retryableSocketErrors = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_SOCKET']);
const EXISTING_PROBE_TIMEOUT_MS = 10000;
const CLEAN_EXIT_GRACE_MS = 12000;

async function fetchOwner(url, options) {
  // The owner uses a loopback socket and must never inherit the model/web proxy.
  // Reuse the serialized RPC body, including its request ID, when a socket drops.
  const { method, headers, body, signal } = options;
  for (let attempt = 0; ; attempt++) {
    try {
      const { statusCode, body: response } = await request(url, {
        method,
        headers,
        body,
        signal,
        dispatcher: ownerDispatcher,
      });
      const text = await response.text();
      return { ok: statusCode >= 200 && statusCode < 300, status: statusCode, text: () => text };
    } catch (error) {
      if (signal?.aborted || attempt >= 2 || !retryableSocketErrors.has(error.code)) throw error;
      await delay(100 * (attempt + 1), undefined, { signal });
    }
  }
}

function clientFor(address, { fetchImpl = fetchOwner } = {}) {
  const url = new URL(address.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1')
    throw new Error('Invalid local backend address');
  return new BackendClient({
    ...address,
    fetchImpl,
    socketFactory: (url, token) =>
      new (require('ws'))(url, { headers: token ? { Authorization: 'Bearer ' + token } : {} }),
    onError: (error) => console.error('[backend]', error.message),
  });
}

async function probeBackend(address) {
  const probeFetch = (url, options) => {
    const timeout = AbortSignal.timeout(EXISTING_PROBE_TIMEOUT_MS);
    const signal =
      options?.signal && typeof AbortSignal.any === 'function'
        ? AbortSignal.any([options.signal, timeout])
        : timeout;
    return fetchOwner(url, { ...options, signal });
  };
  const probeClient = clientFor(address, { fetchImpl: probeFetch });
  try {
    const snapshot = await probeClient.request('snapshot', { metadataOnly: true });
    probeClient.close();
    return snapshot.pid === address.pid ? clientFor(address) : null;
  } catch {
    probeClient.close();
    return null;
  }
}

async function existingBackend(userData, fallbackDirs = []) {
  const seenFiles = new Set();
  const dirs = [userData, ...(Array.isArray(fallbackDirs) ? fallbackDirs : [])];
  for (const dir of dirs) {
    if (!dir) continue;
    const discoveryFile = fileFor(dir);
    if (seenFiles.has(discoveryFile)) continue;
    seenFiles.add(discoveryFile);
    const address = readBackend(dir);
    if (!address) continue;
    const client = await probeBackend(address);
    if (client) return client;
  }
  return null;
}

async function ensureBackend(
  args = [],
  { spawnProcess = spawn, cleanExitGraceMs = CLEAN_EXIT_GRACE_MS } = {},
) {
  const userData = createAppPaths().userData;
  const fallbackDirs = process.env.CIBYP_USER_DATA ? [] : candidateUserDataDirs();
  const existing = await existingBackend(userData, fallbackDirs);
  if (existing) return existing;
  const root = path.resolve(__dirname, '../..');
  fs.mkdirSync(path.join(userData, 'logs'), { recursive: true });
  const log = fs.openSync(path.join(userData, 'logs/backend.log'), 'a');
  const packagedResources = process.env.CIBYP_PACKAGED_RESOURCES || process.resourcesPath || '';
  const packagedNode = packagedResources
    ? path.join(packagedResources, 'node', process.platform === 'win32' ? 'node.exe' : 'node')
    : process.platform === 'win32'
      ? path.join(root, 'assets/node', 'win-' + process.arch, 'node.exe')
      : '';
  const executable =
    packagedNode && fs.existsSync(packagedNode)
      ? packagedNode
      : !process.versions.electron
        ? process.execPath
        : 'node';
  const flags = ['--headless', '--backend-owner', ...args.filter((a) => a === '--web')];
  const command = [
    '--optimize-for-size',
    '--no-sparkplug',
    path.join(root, 'src/tui/node-entry.js'),
    ...flags,
  ];
  const childEnv = { ...process.env, CIBYP_USER_DATA: userData };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const child = spawnProcess(executable, command, {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
    env: childEnv,
  });
  let failure;
  let cleanExitAt = 0;
  child.once('error', (error) => {
    failure = error;
  });
  child.once('exit', (code, signal) => {
    if (code) {
      failure = new Error(
        'Backend exited with code ' + code + '. See ' + path.join(userData, 'logs/backend.log'),
      );
    } else if (signal) {
      failure = new Error(
        'Backend exited with signal ' + signal + '. See ' + path.join(userData, 'logs/backend.log'),
      );
    } else {
      // Exit code 0 usually means another CIBYP instance (such as an already-open GUI)
      // holds the single-instance lock. Keep probing briefly in case it is still booting,
      // then report a clear error instead of hanging silently for 90 seconds.
      cleanExitAt = Date.now();
    }
  });
  child.unref();
  fs.closeSync(log);
  const until = Date.now() + 90000;
  while (Date.now() < until) {
    if (failure) throw failure;
    const client = await existingBackend(userData, fallbackDirs);
    if (client) return client;
    if (cleanExitAt && Date.now() - cleanExitAt >= cleanExitGraceMs) {
      throw new Error(
        'Another CIBYP instance is already running, but no reachable shared backend was published for ' +
          userData +
          '. See ' +
          path.join(userData, 'logs/backend.log'),
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error('Backend startup timed out. See ' + path.join(userData, 'logs/backend.log'));
}

async function launchClient(args, webOnly = false) {
  if (webOnly && args.includes('--stop')) {
    const userData = createAppPaths().userData;
    const fallbackDirs = process.env.CIBYP_USER_DATA ? [] : candidateUserDataDirs();
    const existing = await existingBackend(userData, fallbackDirs);
    if (!existing) {
      console.log('CIBYP backend is not running.');
      return;
    }
    try {
      await existing.request('backend:shutdown');
      console.log('CIBYP backend is stopping.');
    } finally {
      existing.close();
    }
    return;
  }
  const client = await ensureBackend(args);
  if (webOnly || args.includes('--headless')) {
    const result = await client.request('ipc:invoke', 'webControl:start');
    client.close();
    if (!result.ok) throw new Error(result.error);
    console.log('CIBYP WebUI: ' + result.url);
    console.log('Quit from the system tray, or run cibyp-webui --stop (stops the shared backend).');
    return;
  }
  const runtime = await require('./backend-runtime').createBackendRuntime(client);
  if (args.includes('--web')) await client.request('ipc:invoke', 'webControl:start');
  // Importing the terminal view doesn't load main.js, the VM, LLM providers,
  // browser automation, or native desktop services a second time.
  return require('./launch').startTui({
    runtime,
    argv: [process.execPath, 'cibyp-tui', ...args],
    getBootState: () => runtime.boot,
    onExit: (code) => {
      runtime.dispose();
      process.exitCode = code || 0;
    },
  });
}
module.exports = { ensureBackend, launchClient, existingBackend, clientFor };
