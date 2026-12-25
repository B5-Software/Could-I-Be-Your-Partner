/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { APP_ROOT, srcPath } = require('../../shared/repo-paths') as {
  APP_ROOT: string;
  srcPath: (...segments: string[]) => string;
};
const crypto: typeof import('node:crypto') = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process') as {
  spawn: typeof import('node:child_process').spawn;
  spawnSync: typeof import('node:child_process').spawnSync;
};
const { CAPABILITIES_VERSION, normalizeEngine, featuresForEngine } =
  require('../../shared/backend-capabilities') as {
    CAPABILITIES_VERSION: number;
    normalizeEngine: (value: unknown, fallback?: string) => string;
    featuresForEngine: (engine: unknown) => Record<string, boolean>;
  };

const DEFAULT_ROOT = APP_ROOT;
const SWITCH_SESSION_FILE = '.switch-session.json';
const SWITCH_PENDING_FILE = '.engine-switch-pending.json';
const SWITCH_SESSION_TTL_MS = 30000;

interface RustProbeResult {
  ok: boolean;
  error?: string;
  engine?: string;
  version?: string;
  protocol?: number;
  capabilitiesVersion?: number;
  path?: string;
}

interface RustProbePayload {
  ok?: boolean;
  engine?: string;
  version?: string;
  protocol?: unknown;
  capabilitiesVersion?: unknown;
}

interface AvailableEngines {
  node: boolean;
  rust: boolean;
  rustPath: string;
}

interface FindRustOptions {
  resources?: string;
  root?: string;
  env?: NodeJS.ProcessEnv;
  platform?: string;
  arch?: string;
}

interface ResolveNodeOptions {
  userData?: string;
  resources?: string;
  root?: string;
  platform?: string;
  arch?: string;
}

interface IntegritySuccess {
  ok: true;
  path?: string;
}

interface IntegrityFailure {
  ok: false;
  code?: string;
  error?: string;
}

interface SourceIntegrityApi {
  INTEGRITY_MANIFEST_NAME: string;
  verifyRuntimeExecutable(
    executable: string,
    options: { expectedSha256: string; trustedBaseDir: string },
  ): IntegritySuccess | IntegrityFailure;
  verifyIntegrityManifest(root: string): IntegritySuccess | IntegrityFailure;
  sanitizeChildEnv(env: NodeJS.ProcessEnv, options: { sealed: boolean }): NodeJS.ProcessEnv;
}

interface RuntimeComponentsApi {
  resolveVerifiedManagedRuntime(
    componentsDir: string,
    runtime: string,
    platform: string,
    arch: string,
  ): string | null | undefined;
}

interface SwitchSessionPayload {
  v?: unknown;
  createdAt?: unknown;
  expiresAt?: unknown;
  sessions?: unknown;
  web?: unknown;
  hotSessions?: unknown;
  [key: string]: unknown;
}

interface SpawnEngineOptions {
  userData?: string;
  args?: string[];
  waitPid?: number;
  preserveWeb?: boolean;
  webHost?: string;
  webPort?: number;
  resources?: string;
  root?: string;
  env?: NodeJS.ProcessEnv;
  spawnProcess?: typeof spawn;
  rustBinary?: string;
}

interface EngineSwitchSession {
  key?: unknown;
  busy?: unknown;
}

interface EngineSwitchRuntime {
  listSessions?: () => EngineSwitchSession[];
  stop?: (key: unknown) => unknown;
  exportHotSessions?: () => Promise<unknown[]>;
}

interface EngineSwitchDispatch {
  reserveTradingRestart?: () => () => void;
}

interface EngineSwitchWebStatus {
  running?: unknown;
  host?: string;
  port?: number;
}

interface EngineSwitchWebControl {
  status?: () => EngineSwitchWebStatus | null | undefined;
  backend?: {
    exportSwitchSessions?: () => unknown[];
  } | null;
}

interface EngineSwitchEventBus {
  publish?: (channel: string, payload: unknown) => unknown;
}

interface EngineSwitchOptions {
  currentEngine?: unknown;
  targetEngine?: unknown;
  force?: boolean;
  userData?: string;
  runtime?: EngineSwitchRuntime | null;
  dispatch?: EngineSwitchDispatch | null;
  eventBus?: EngineSwitchEventBus | null;
  webControlService?: EngineSwitchWebControl | null;
  saveEngineSetting?: (engine: string) => unknown;
  shutdownCurrent?: (info: { reason: string; from: string; to: string }) => unknown;
  resources?: string;
  root?: string;
  env?: NodeJS.ProcessEnv;
  spawnProcess?: typeof spawn;
  probeRust?: (binPath: string) => RustProbeResult;
}

interface EngineSwitchResult {
  ok: boolean;
  code?: string;
  error?: string;
  switched?: boolean;
  switching?: boolean;
  from?: string;
  to?: string;
  engine?: string;
  features?: Record<string, boolean>;
  busyCount?: number;
}

function osDirKey(platform: string = process.platform): string {
  if (platform === 'win32') return 'win';
  if (platform === 'darwin') return 'mac';
  return 'linux';
}

function parseExplicitEngine(
  argv: readonly unknown[] = [],
  env: NodeJS.ProcessEnv = process.env,
): string {
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '');
    if (arg.startsWith('--engine=')) return normalizeEngine(arg.slice('--engine='.length));
    if (arg.startsWith('--backend-engine='))
      return normalizeEngine(arg.slice('--backend-engine='.length));
    if ((arg === '--engine' || arg === '--backend-engine') && argv[i + 1]) {
      return normalizeEngine(argv[i + 1]);
    }
  }
  if (env?.CIBYP_BACKEND_ENGINE) return normalizeEngine(env.CIBYP_BACKEND_ENGINE);
  return '';
}

function readPreferredEngine(
  userData: string | null | undefined,
  argv: readonly unknown[] = [],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const explicit = parseExplicitEngine(argv, env);
  if (explicit) return explicit;
  if (userData) {
    for (const candidate of [
      path.join(userData, 'data', 'settings.json'),
      path.join(userData, 'settings.json'),
    ]) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as {
          runtime?: { backendEngine?: unknown };
        } | null;
        const configured = parsed?.runtime?.backendEngine;
        if (configured) return normalizeEngine(configured);
      } catch {
        /* ignore malformed settings and fall back to node */
      }
    }
  }
  return 'node';
}

function rustBinaryName(platform: string = process.platform): string {
  return platform === 'win32' ? 'cibyp-backend-rs.exe' : 'cibyp-backend-rs';
}

function findRustBackendBinary({
  resources = process.env.CIBYP_PACKAGED_RESOURCES ||
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ||
    '',
  root = DEFAULT_ROOT,
  env = process.env,
  platform = process.platform,
  arch = process.arch,
}: FindRustOptions = {}): string | null {
  const exe = rustBinaryName(platform);
  const targetDir = `${osDirKey(platform)}-${arch}`;
  const candidates: string[] = [];
  if (env?.CIBYP_RUST_BACKEND_BIN) candidates.push(path.resolve(env.CIBYP_RUST_BACKEND_BIN));
  if (resources) {
    candidates.push(path.join(resources, 'rust-core', exe));
    candidates.push(path.join(resources, 'rust-backend', targetDir, exe));
    candidates.push(path.join(resources, 'bin', exe));
    candidates.push(
      path.join(resources, 'app.asar.unpacked', 'assets', 'rust-backend', targetDir, exe),
    );
  }
  const bases = [root, srcPath(), process.cwd()].filter(Boolean);
  for (const base of bases) {
    candidates.push(path.join(base, 'dist', 'rust-core', exe));
    candidates.push(path.join(base, 'assets', 'rust-backend', targetDir, exe));
    candidates.push(path.join(base, 'native', 'baby', 'target', 'release', exe));
    candidates.push(path.join(base, 'native', 'baby', 'target', 'debug', exe));
  }
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const resolved = path.resolve(candidate);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    try {
      if (fs.statSync(resolved).isFile()) return resolved;
    } catch {
      /* continue */
    }
  }
  return null;
}

function probeRustBackendBinary(
  binPath: string | null | undefined,
  { timeoutMs = 3000 }: { timeoutMs?: number } = {},
): RustProbeResult {
  if (!binPath) return { ok: false, error: 'Rust backend binary not found' };
  try {
    const res = spawnSync(binPath, ['--probe'], {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
    });
    if (res.error) return { ok: false, error: res.error.message };
    if (res.status !== 0) {
      return {
        ok: false,
        error: (res.stderr || res.stdout || `exit ${res.status}`).trim().slice(0, 300),
      };
    }
    const parsed = JSON.parse(String(res.stdout || '').trim()) as RustProbePayload;
    if (!parsed?.ok || parsed.engine !== 'rust') {
      return { ok: false, error: 'Invalid Rust backend probe payload' };
    }
    return {
      ok: true,
      engine: 'rust',
      version: parsed.version || '0.1.0',
      protocol: Number(parsed.protocol || 1),
      capabilitiesVersion: Number(parsed.capabilitiesVersion || CAPABILITIES_VERSION),
      path: binPath,
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

function availableEngines(options: FindRustOptions = {}): AvailableEngines {
  const bin = findRustBackendBinary(options);
  return {
    node: true,
    rust: Boolean(bin),
    rustPath: bin || '',
  };
}

function resolveNodeExecutable({
  userData = '',
  resources = process.env.CIBYP_PACKAGED_RESOURCES ||
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ||
    '',
  root = DEFAULT_ROOT,
  platform = process.platform,
  arch = process.arch,
}: ResolveNodeOptions = {}): string {
  const integrity = require('../../../scripts/lib/source-integrity.cjs') as SourceIntegrityApi;
  if (userData) {
    const managed = (
      require('../services/runtime-components') as RuntimeComponentsApi
    ).resolveVerifiedManagedRuntime(path.join(userData, 'components'), 'node', platform, arch);
    if (managed) return managed;
  }
  const packagedNode = resources
    ? path.join(resources, 'node', platform === 'win32' ? 'node.exe' : 'node')
    : platform === 'win32'
      ? path.join(root, 'assets', 'node', 'win-' + arch, 'node.exe')
      : '';
  if (packagedNode && fs.existsSync(packagedNode)) {
    const markerPath = path.join(path.dirname(packagedNode), 'runtime.json');
    let expectedSha = '';
    try {
      expectedSha =
        (
          JSON.parse(fs.readFileSync(markerPath, 'utf8')) as {
            binarySha256?: string;
          }
        ).binarySha256 || '';
    } catch {
      /* unsealed dev tree */
    }
    const check = integrity.verifyRuntimeExecutable(packagedNode, {
      expectedSha256: expectedSha,
      trustedBaseDir: path.dirname(packagedNode),
    });
    if (check.ok) return check.path as string;
    throw new Error(check.error || 'Bundled Node runtime failed integrity verification');
  }
  if (!process.versions.electron) return process.execPath;
  return 'node';
}

function writeAtomicJson(file: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* ignore */
    }
    throw error;
  }
}

function switchSessionPath(userData: string): string {
  return path.join(userData, 'data', SWITCH_SESSION_FILE);
}

function writeSwitchSession(
  userData: string | null | undefined,
  sessions: unknown = [],
  webConfig: { running?: unknown; host?: unknown; port?: unknown } | null | undefined = null,
  hotSessions: unknown = [],
): string | null {
  if (!userData) return null;
  const now = Date.now();
  const payload = {
    v: 1,
    createdAt: now,
    expiresAt: now + SWITCH_SESSION_TTL_MS,
    sessions: Array.isArray(sessions) ? sessions : [],
    web: webConfig
      ? {
          running: Boolean(webConfig.running),
          host: String(webConfig.host || '127.0.0.1'),
          port: Number(webConfig.port || 3456),
        }
      : null,
    hotSessions: Array.isArray(hotSessions) ? hotSessions : [],
  };
  const file = switchSessionPath(userData);
  writeAtomicJson(file, payload);
  return file;
}

function consumeSwitchSession(userData: string | null | undefined): SwitchSessionPayload | null {
  if (!userData) return null;
  const file = switchSessionPath(userData);
  try {
    if (!fs.existsSync(file)) return null;
    const raw = fs.readFileSync(file, 'utf8');
    fs.rmSync(file, { force: true });
    const parsed = JSON.parse(raw) as SwitchSessionPayload | null;
    if (!parsed || parsed.v !== 1 || Number(parsed.expiresAt || 0) < Date.now()) return null;
    return parsed;
  } catch {
    try {
      fs.rmSync(file, { force: true });
    } catch {
      /* ignore */
    }
    return null;
  }
}

function switchPendingPath(userData: string): string {
  return path.join(userData, 'data', SWITCH_PENDING_FILE);
}

function writeSwitchPending(
  userData: string | null | undefined,
  info: Record<string, unknown> | null | undefined,
): void {
  if (!userData) return;
  writeAtomicJson(switchPendingPath(userData), {
    ...(info as Record<string, unknown>),
    createdAt: Date.now(),
  });
}

function readSwitchPending(userData: string | null | undefined): Record<string, unknown> | null {
  if (!userData) return null;
  try {
    const file = switchPendingPath(userData);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function clearSwitchPending(userData: string | null | undefined): void {
  if (!userData) return;
  try {
    fs.rmSync(switchPendingPath(userData), { force: true });
  } catch {
    /* ignore */
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | null | undefined)?.code === 'EPERM';
  }
}

async function waitForPidExit(pid: number, timeoutMs = 15000): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return true;
  const deadline = Date.now() + Math.max(500, timeoutMs);
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  return !isProcessAlive(pid);
}

function parseWaitPid(argv: readonly unknown[] = []): number {
  for (let i = 0; i < argv.length; i++) {
    const arg = String(argv[i] || '');
    if (arg.startsWith('--wait-pid=')) {
      const n = Number(arg.slice('--wait-pid='.length));
      return Number.isInteger(n) && n > 0 ? n : 0;
    }
    if (arg === '--wait-pid' && argv[i + 1]) {
      const n = Number(argv[i + 1]);
      return Number.isInteger(n) && n > 0 ? n : 0;
    }
  }
  return 0;
}

function spawnEngineProcess(
  engine: unknown,
  {
    userData,
    args = [],
    waitPid = 0,
    preserveWeb = false,
    webHost = '',
    webPort = 0,
    resources = process.env.CIBYP_PACKAGED_RESOURCES ||
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ||
      '',
    root = DEFAULT_ROOT,
    env = process.env,
    spawnProcess = spawn,
    rustBinary = '',
  }: SpawnEngineOptions = {},
): import('node:child_process').ChildProcess {
  const target = normalizeEngine(engine);
  const integrity = require('../../../scripts/lib/source-integrity.cjs') as SourceIntegrityApi;
  const isSealedInstall = fs.existsSync(path.join(root, integrity.INTEGRITY_MANIFEST_NAME));
  if (target === 'node' && isSealedInstall) {
    const check = integrity.verifyIntegrityManifest(root);
    if (!check.ok) {
      throw new Error(`Refusing to launch Node backend (${check.code}): ${check.error}`);
    }
  }
  fs.mkdirSync(path.join(userData as string, 'logs'), { recursive: true });
  const log = fs.openSync(path.join(userData as string, 'logs', 'backend.log'), 'a');
  const childEnv: NodeJS.ProcessEnv = {
    ...integrity.sanitizeChildEnv(env, { sealed: isSealedInstall }),
    CIBYP_USER_DATA: userData,
  };
  if (resources) childEnv.CIBYP_PACKAGED_RESOURCES = resources;

  let executable: string;
  let commandArgs: string[];
  if (target === 'rust') {
    const bin = rustBinary || findRustBackendBinary({ resources, root, env });
    if (!bin) {
      fs.closeSync(log);
      throw new Error('Rust backend binary is unavailable');
    }
    executable = bin;
    commandArgs = ['--desktop-owner', '--user-data', userData as string, '--root', root];
    if (waitPid > 0) commandArgs.push('--wait-pid', String(waitPid));
    if (preserveWeb || args.includes('--web')) {
      commandArgs.push('--web');
      if (webHost) commandArgs.push('--web-host', webHost);
      if (webPort > 0) commandArgs.push('--web-port', String(webPort));
    }
  } else {
    executable = resolveNodeExecutable({ userData, resources, root });
    const flags = ['--headless', '--backend-owner'];
    if (preserveWeb || args.includes('--web')) flags.push('--web');
    if (waitPid > 0) flags.push('--wait-pid', String(waitPid));
    commandArgs = [
      '--optimize-for-size',
      '--no-sparkplug',
      path.join(root, 'src', 'tui', 'node-entry.js'),
      ...flags,
    ];
  }

  const child = spawnProcess(executable, commandArgs, {
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
    env: childEnv,
  });
  child.unref?.();
  fs.closeSync(log);
  return child;
}

const activeEngineSwitches = new Map<string, { from: string; to: string; startedAt: number }>();

async function performEngineSwitch({
  currentEngine = 'node',
  targetEngine,
  force = false,
  userData,
  runtime,
  dispatch,
  eventBus,
  webControlService,
  saveEngineSetting,
  shutdownCurrent,
  resources,
  root = DEFAULT_ROOT,
  env = process.env,
  spawnProcess = spawn,
  probeRust = probeRustBackendBinary,
}: EngineSwitchOptions = {}): Promise<EngineSwitchResult> {
  const from = normalizeEngine(currentEngine);
  const to = normalizeEngine(targetEngine, '');
  if (!to || (to !== 'node' && to !== 'rust')) {
    return {
      ok: false,
      code: 'INVALID_ENGINE',
      error: `Unsupported backend engine: ${targetEngine}`,
    };
  }
  if (from === to) {
    return {
      ok: true,
      switched: false,
      engine: from,
      features: featuresForEngine(from),
    };
  }

  const switchKey = path.resolve(String(userData || 'default'));
  const inFlight = activeEngineSwitches.get(switchKey);
  if (inFlight && Date.now() - inFlight.startedAt < 20000) {
    if (inFlight.to === to) {
      return {
        ok: true,
        switched: true,
        switching: true,
        from: inFlight.from,
        to,
        engine: to,
        features: featuresForEngine(to),
      };
    }
    return {
      ok: false,
      code: 'SWITCH_IN_PROGRESS',
      error: `A backend switch (${inFlight.from} -> ${inFlight.to}) is already in progress.`,
    };
  }

  // 1. Validate target engine availability BEFORE touching settings or state.
  let rustBin = '';
  if (to === 'rust') {
    rustBin = findRustBackendBinary({ resources, root, env }) || '';
    const probe = probeRust(rustBin);
    if (!probe.ok) {
      return {
        ok: false,
        code: 'ENGINE_UNAVAILABLE',
        engine: to,
        error: `Rust backend is unavailable: ${probe.error}`,
      };
    }
  }

  // 2. Guard active sessions & live trading operations.
  const activeSessions = (runtime?.listSessions?.() || []).filter((s) => s.busy);
  if (activeSessions.length > 0 && !force) {
    return {
      ok: false,
      code: 'RESOURCE_BUSY',
      busyCount: activeSessions.length,
      error: `Active tasks (${activeSessions.length}) are still running; pass force=true to interrupt and switch.`,
    };
  }

  let releaseTradingGuard: (() => void) | null = null;
  if (typeof dispatch?.reserveTradingRestart === 'function') {
    try {
      releaseTradingGuard = dispatch.reserveTradingRestart();
    } catch (error) {
      return {
        ok: false,
        code: (error as Error).message || 'TRADING_BUSY',
        error: `Cannot switch backend while trading operations are active (${(error as Error).message}).`,
      };
    }
  }

  activeEngineSwitches.set(switchKey, { from, to, startedAt: Date.now() });
  try {
    // 3. Interrupt busy sessions gracefully when force=true.
    if (force && activeSessions.length > 0 && typeof runtime?.stop === 'function') {
      for (const s of activeSessions) {
        try {
          await runtime.stop(s.key);
        } catch {
          /* best effort */
        }
      }
    }

    // 4. Persist preferred backend engine to settings.json so subsequent launches follow it.
    if (typeof saveEngineSetting === 'function') {
      await saveEngineSetting(to);
    }

    // 5. Preserve active WebUI session tokens & prompt-cache-preserving hot sessions across handoff.
    const webStatus = webControlService?.status?.();
    const webRunning = Boolean(webStatus?.running);
    const exportedSessions = webControlService?.backend?.exportSwitchSessions?.() || [];
    const hotSessions = (await runtime?.exportHotSessions?.().catch(() => [])) || [];
    if (userData && (webRunning || exportedSessions.length > 0 || hotSessions.length > 0)) {
      writeSwitchSession(userData, exportedSessions, webStatus, hotSessions);
    }
    if (userData) {
      writeSwitchPending(userData, { from, to, oldPid: process.pid });
    }

    // 6. Notify all connected frontends before tearing down the current owner.
    try {
      eventBus?.publish?.('backend:switching', {
        from,
        to,
        pid: process.pid,
        preserveWeb: webRunning,
        ts: Date.now(),
      });
    } catch {
      /* ignore */
    }

    // 7. Spawn replacement backend detached, waiting on our PID to release lock/ports.
    spawnEngineProcess(to, {
      userData,
      waitPid: process.pid,
      preserveWeb: webRunning,
      webHost: webStatus?.host || '',
      webPort: webStatus?.port || 0,
      resources,
      root,
      env,
      spawnProcess,
      rustBinary: rustBin,
    });

    // 8. Schedule graceful shutdown of current owner after RPC response flushes.
    if (typeof shutdownCurrent === 'function') {
      setTimeout(() => {
        try {
          shutdownCurrent({ reason: 'engine-switch', from, to });
        } catch {
          /* ignore */
        }
      }, 120);
    }

    return {
      ok: true,
      switched: true,
      switching: true,
      from,
      to,
      engine: to,
      features: featuresForEngine(to),
    };
  } catch (error) {
    activeEngineSwitches.delete(switchKey);
    releaseTradingGuard?.();
    if (userData) clearSwitchPending(userData);
    return { ok: false, code: 'SWITCH_FAILED', error: (error as Error).message };
  }
}

export {
  parseExplicitEngine,
  readPreferredEngine,
  rustBinaryName,
  findRustBackendBinary,
  probeRustBackendBinary,
  availableEngines,
  resolveNodeExecutable,
  writeSwitchSession,
  consumeSwitchSession,
  writeSwitchPending,
  readSwitchPending,
  clearSwitchPending,
  waitForPidExit,
  parseWaitPid,
  spawnEngineProcess,
  performEngineSwitch,
};
