/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { spawn } = require('node:child_process') as {
  spawn: typeof import('node:child_process').spawn;
};
const { analyzeLeanSafety, buildSandboxedEnv, confineLeanCommand } = require('./sandbox') as {
  analyzeLeanSafety: (
    code: unknown,
    options?: { sandbox?: boolean },
  ) => { safe: boolean; violations: Array<{ id: string; reason: string }>; hasSorry: boolean };
  buildSandboxedEnv: (
    toolchainBinDir: string,
    scratchDir: string,
  ) => Record<string, string | undefined>;
  confineLeanCommand: (
    argv: string[],
    options?: { sandbox?: boolean; scratchDir?: string; sandboxRunner?: SandboxRunnerLike | null },
  ) => { argv: string[]; confined: boolean; backend: string };
};
const {
  DEFAULT_LEAN4_VERSION,
  detectHostToolchain,
  detectVmToolchain,
  installHostToolchain,
  installVmToolchain,
} = require('./toolchain') as {
  DEFAULT_LEAN4_VERSION: string;
  detectHostToolchain: (options?: {
    userDataPath?: string;
    customPath?: string;
    timeoutMs?: number;
  }) => ToolchainResult;
  detectVmToolchain: (vmService: VmServiceLike | null | undefined) => Promise<ToolchainResult>;
  installHostToolchain: (options?: {
    userDataPath?: string;
    version?: string;
    mirror?: string;
    signal?: AbortSignal;
    onProgress?: (info: Record<string, unknown>) => void;
  }) => Promise<unknown>;
  installVmToolchain: (options?: {
    vmService?: VmServiceLike | null;
    version?: string;
    mirror?: string;
    onProgress?: (info: Record<string, unknown>) => void;
  }) => Promise<unknown>;
};
const { Lean4LspWorker, resolveThreads } = require('./worker-pool') as {
  Lean4LspWorker: new (options: {
    location: 'host' | 'vm';
    leanBin: string;
    binDir: string;
    scratchDir: string;
    threads: number;
    memoryMB: number;
    sandbox: boolean;
    sandboxRunner: SandboxRunnerLike | null;
    vmService: VmServiceLike | null | undefined;
  }) => Lean4WorkerLike;
  resolveThreads: (configured: unknown) => number;
};
const { shellQuote } = require('../../vm/vm-paths') as {
  shellQuote: (value: unknown) => string;
};

interface RawLean4Settings {
  enabled?: unknown;
  sandbox?: unknown;
  keepWarm?: unknown;
  threads?: unknown;
  memoryMB?: unknown;
  maxHeartbeats?: unknown;
  maxRecDepth?: unknown;
  timeoutMs?: unknown;
  binaryPath?: unknown;
  version?: unknown;
  [key: string]: unknown;
}

interface Lean4Settings {
  enabled: boolean;
  sandbox: boolean;
  keepWarm: boolean;
  threads: number;
  memoryMB: number;
  maxHeartbeats: number;
  maxRecDepth: number;
  timeoutMs: number;
  binaryPath: string;
  version: string;
}

interface LeanDiagnostic {
  severity: string;
  line: number;
  col: number;
  endLine?: number;
  message: string;
}

interface Lean4HostSettings {
  lean4?: RawLean4Settings;
  runtime?: { location?: string; [key: string]: unknown };
  resources?: { mirror?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface InstallState {
  active: boolean;
  location: string | null;
  stage: string;
  percent: number;
  error: string | null;
  [key: string]: unknown;
}

interface SandboxRunnerLike {
  detectBackend?: () => { available?: unknown; backend?: string } | null | undefined;
  confine?: (
    argv: string[],
    options: { mode: string; workspaceRoot: string },
  ) => { argv?: string[]; confined?: unknown } | null | undefined;
}

interface VmExecResult {
  ok?: boolean;
  code?: number | null;
  stdout?: string;
  stderr?: string;
}

interface VmSftpLike {
  writeFile(path: string, data: string): Promise<unknown>;
}

interface VmInstanceLike {
  state?: string;
  exec(command: string, options?: { timeoutMs?: number }): Promise<VmExecResult>;
  sftp(): Promise<VmSftpLike>;
}

interface VmServiceLike {
  emergencyHost?: unknown;
  instance?: VmInstanceLike | null;
  prepareTerminalDirectory(dir: string): Promise<string>;
  start(): Promise<unknown>;
}

interface AvailableToolchain {
  available: true;
  source: string;
  leanBin: string;
  lakeBin: string | null;
  binDir: string;
  version: string;
}

interface UnavailableToolchain {
  available: false;
  source: string;
  leanBin: null;
  lakeBin: null;
  binDir?: string | null;
  version: null;
  vmReady?: boolean;
  reason?: string;
}

type ToolchainResult = AvailableToolchain | UnavailableToolchain;

interface CheckRunResult {
  diagnostics: LeanDiagnostic[];
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  elapsedMs: number;
  engine: string;
}

interface Lean4WorkerLike {
  leanBin?: string;
  threads?: number;
  memoryMB?: number;
  sandbox?: boolean;
  ready?: boolean;
  check(code: string, options?: { timeoutMs?: number }): Promise<CheckRunResult>;
  dispose(): void;
}

interface VmFsLike {
  resolveVmPath(filePath: string): { ok: true; vm: string } | { ok: false; error?: string };
  readBuffer(vmPath: string): Promise<Buffer>;
}

const DEFAULT_LEAN4_SETTINGS: Lean4Settings = {
  enabled: true,
  sandbox: true,
  keepWarm: true,
  threads: 0, // 0 = auto max performance (CPU cores)
  memoryMB: 2048,
  maxHeartbeats: 200000,
  maxRecDepth: 1000,
  timeoutMs: 30000,
  binaryPath: '',
  version: DEFAULT_LEAN4_VERSION,
};

function normalizeLean4Settings(raw: RawLean4Settings = {}): Lean4Settings {
  return {
    enabled: raw.enabled !== false,
    sandbox: raw.sandbox !== false,
    keepWarm: raw.keepWarm !== false,
    threads: Math.max(0, Math.min(64, parseInt(raw.threads as string, 10) || 0)),
    memoryMB: Math.max(256, Math.min(32768, parseInt(raw.memoryMB as string, 10) || 2048)),
    maxHeartbeats: Math.max(
      10000,
      Math.min(5000000, parseInt(raw.maxHeartbeats as string, 10) || 200000),
    ),
    maxRecDepth: Math.max(100, Math.min(10000, parseInt(raw.maxRecDepth as string, 10) || 1000)),
    timeoutMs: Math.max(3000, Math.min(300000, parseInt(raw.timeoutMs as string, 10) || 30000)),
    binaryPath: typeof raw.binaryPath === 'string' ? raw.binaryPath.trim() : '',
    version:
      typeof raw.version === 'string' && raw.version.trim()
        ? raw.version.trim()
        : DEFAULT_LEAN4_VERSION,
  };
}

function parseLeanJsonDiagnostics(
  stdout?: string | null,
  stderr?: string | null,
): LeanDiagnostic[] {
  const diagnostics: LeanDiagnostic[] = [];
  const lines = `${stdout || ''}\n${stderr || ''}`.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
      try {
        const obj = JSON.parse(trimmed);
        if (obj.data != null || obj.message != null) {
          diagnostics.push({
            severity: obj.severity || 'info',
            line: obj.pos?.line ?? 1,
            col: (obj.pos?.column ?? 0) + 1,
            endLine: obj.endPos?.line ?? obj.pos?.line ?? 1,
            message: String(obj.data ?? obj.message ?? ''),
          });
          continue;
        }
      } catch {
        /* fall through */
      }
    }
    const m = /^[^:]*:(\d+):(\d+):\s*(error|warning|info):\s*(.*)$/i.exec(trimmed);
    if (m) {
      diagnostics.push({
        severity: m[3].toLowerCase(),
        line: parseInt(m[1], 10),
        col: parseInt(m[2], 10),
        endLine: parseInt(m[1], 10),
        message: m[4],
      });
    }
  }
  return diagnostics;
}

interface Lean4ServiceOptions {
  getSettings?: () => Lean4HostSettings | null | undefined;
  getUserDataPath?: () => string;
  getVmService?: () => VmServiceLike | null | undefined;
  sandboxRunner?: SandboxRunnerLike | null;
  publishEvent?: (channel: string, payload: unknown) => void;
  ensureWorkspaceDir?: ((dir: string) => unknown) | null;
}

interface CliCheckOptions {
  code: string;
  location: 'host' | 'vm';
  toolchain: AvailableToolchain;
  cfg: Lean4Settings;
  timeoutMs: number;
  projectDir?: string | null;
}

interface Lean4CheckParams {
  code?: unknown;
  filePath?: string;
  overrides?: RawLean4Settings | null;
  location?: unknown;
  sandbox?: unknown;
  timeoutMs?: unknown;
  maxHeartbeats?: unknown;
  projectDir?: string | null;
  allowSorry?: unknown;
  [key: string]: unknown;
}

interface LakeBuildOptions {
  projectDir?: string | null;
  target?: string;
  timeoutMs?: number;
  location?: unknown;
}

interface Lean4InstallOptions {
  location?: unknown;
  version?: string;
  mirror?: string;
}

class Lean4Service {
  declare getSettings: () => Lean4HostSettings | null | undefined;
  declare getUserDataPath: () => string;
  declare getVmService: () => VmServiceLike | null | undefined;
  declare sandboxRunner: SandboxRunnerLike | null;
  declare publishEvent: (channel: string, payload: unknown) => void;
  declare ensureWorkspaceDir: ((dir: string) => unknown) | null;
  declare workers: { host: Lean4WorkerLike | null; vm: Lean4WorkerLike | null };
  declare installAbort: AbortController | null;
  declare installState: InstallState;

  constructor({
    getSettings = () => ({}),
    getUserDataPath = () => os.tmpdir(),
    getVmService = () => null,
    sandboxRunner = null,
    publishEvent = () => {},
    ensureWorkspaceDir = null,
  }: Lean4ServiceOptions = {}) {
    this.getSettings = getSettings;
    this.getUserDataPath = getUserDataPath;
    this.getVmService = getVmService;
    this.sandboxRunner = sandboxRunner;
    this.publishEvent = publishEvent;
    this.ensureWorkspaceDir = ensureWorkspaceDir;
    this.workers = { host: null, vm: null };
    this.installAbort = null;
    this.installState = { active: false, location: null, stage: 'idle', percent: 0, error: null };
  }

  get config(): Lean4Settings {
    return normalizeLean4Settings(this.getSettings()?.lean4 || {});
  }

  activeLocation(override?: unknown): 'host' | 'vm' {
    if (override === 'host' || override === 'vm') return override;
    const rt = this.getSettings()?.runtime || {};
    const vm = this.getVmService();
    return rt.location === 'vm' && vm && !vm.emergencyHost ? 'vm' : 'host';
  }

  async status(): Promise<unknown> {
    const cfg = this.config;
    const host = detectHostToolchain({
      userDataPath: this.getUserDataPath(),
      customPath: cfg.binaryPath,
    });
    const vm = await detectVmToolchain(this.getVmService());
    return {
      ok: true,
      config: cfg,
      effectiveThreads: resolveThreads(cfg.threads),
      activeLocation: this.activeLocation(),
      host: { ...host, workerWarm: !!this.workers.host?.ready },
      vm: { ...vm, workerWarm: !!this.workers.vm?.ready },
      install: { ...this.installState },
    };
  }

  _getOrCreateWorker(
    location: 'host' | 'vm',
    toolchain: AvailableToolchain,
    cfg: Lean4Settings,
  ): Lean4WorkerLike {
    const existing = this.workers[location];
    if (
      existing &&
      existing.leanBin === toolchain.leanBin &&
      existing.threads === resolveThreads(cfg.threads) &&
      existing.memoryMB === cfg.memoryMB &&
      existing.sandbox === cfg.sandbox
    ) {
      return existing;
    }
    if (existing) existing.dispose();
    const scratchDir =
      location === 'vm'
        ? '/tmp/cibyp-lean4-scratch'
        : path.join(this.getUserDataPath(), 'lean4', 'scratch');
    const worker = new Lean4LspWorker({
      location,
      leanBin: toolchain.leanBin,
      binDir: toolchain.binDir,
      scratchDir,
      threads: cfg.threads,
      memoryMB: cfg.memoryMB,
      sandbox: cfg.sandbox,
      sandboxRunner: this.sandboxRunner,
      vmService: this.getVmService(),
    });
    this.workers[location] = worker;
    return worker;
  }

  async _checkCli({
    code,
    location,
    toolchain,
    cfg,
    timeoutMs,
    projectDir,
  }: CliCheckOptions): Promise<CheckRunResult> {
    const started = Date.now();
    const args = [
      '--stdin',
      '--json',
      `--threads=${resolveThreads(cfg.threads)}`,
      '-M',
      String(cfg.memoryMB),
      '--trust=0',
      `-DmaxHeartbeats=${cfg.maxHeartbeats}`,
      `-DmaxRecDepth=${cfg.maxRecDepth}`,
    ];
    if (location === 'vm') {
      const vm = this.getVmService();
      if (!vm?.instance || vm.instance.state !== 'ready') throw new Error('VM is not ready');
      const remoteFile = `/tmp/cibyp-lean-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.lean`;
      const sftp = await vm.instance!.sftp();
      await sftp.writeFile(remoteFile, code);
      const cwd = projectDir ? await vm.prepareTerminalDirectory(projectDir) : '/tmp';
      const cliArgs = args.filter((a) => a !== '--stdin').concat(remoteFile);
      const runner =
        projectDir && toolchain.lakeBin
          ? `${shellQuote(toolchain.lakeBin)} env ${shellQuote(toolchain.leanBin)}`
          : shellQuote(toolchain.leanBin);
      const cmd = `cd ${shellQuote(cwd)} && ${runner} ${cliArgs.map(shellQuote).join(' ')}; rc=$?; rm -f ${shellQuote(remoteFile)}; exit $rc`;
      const r = await vm.instance!.exec(cmd, { timeoutMs });
      const diagnostics = parseLeanJsonDiagnostics(r.stdout, r.stderr);
      return {
        diagnostics,
        stdout: r.stdout || '',
        stderr: r.stderr || '',
        exitCode: r.code ?? (r.ok ? 0 : 1),
        elapsedMs: Date.now() - started,
        engine: 'cli-vm',
      };
    }

    const scratchDir = projectDir || path.join(this.getUserDataPath(), 'lean4', 'scratch');
    fs.mkdirSync(scratchDir, { recursive: true });
    const env: Record<string, string | undefined> = cfg.sandbox
      ? buildSandboxedEnv(toolchain.binDir, scratchDir)
      : { ...process.env, PATH: `${toolchain.binDir}${path.delimiter}${process.env.PATH || ''}` };
    const useLake = !!(
      projectDir &&
      toolchain.lakeBin &&
      (fs.existsSync(path.join(projectDir, 'lakefile.lean')) ||
        fs.existsSync(path.join(projectDir, 'lakefile.toml')))
    );
    const rawArgv = useLake
      ? [toolchain.lakeBin!, 'env', toolchain.leanBin, ...args]
      : [toolchain.leanBin, ...args];
    const confined = confineLeanCommand(rawArgv, {
      sandbox: cfg.sandbox && !useLake,
      scratchDir,
      sandboxRunner: this.sandboxRunner,
    });
    return await new Promise<CheckRunResult>((resolve) => {
      const child = spawn(confined.argv[0], confined.argv.slice(1), {
        cwd: scratchDir,
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, timeoutMs);
      child.stdout.on('data', (d: Buffer) => {
        stdout += d.toString();
      });
      child.stderr.on('data', (d: Buffer) => {
        stderr += d.toString();
      });
      child.on('error', (err: Error) => {
        clearTimeout(timer);
        resolve({
          diagnostics: [{ severity: 'error', line: 1, col: 1, message: err.message }],
          stdout,
          stderr: err.message,
          exitCode: 1,
          elapsedMs: Date.now() - started,
          engine: 'cli-host',
        });
      });
      child.on('close', (exitCode: number | null) => {
        clearTimeout(timer);
        if (timedOut) {
          resolve({
            diagnostics: [
              {
                severity: 'error',
                line: 1,
                col: 1,
                message: `Lean 4 timed out after ${timeoutMs}ms`,
              },
            ],
            stdout,
            stderr,
            exitCode: 124,
            elapsedMs: Date.now() - started,
            engine: 'cli-host',
          });
          return;
        }
        resolve({
          diagnostics: parseLeanJsonDiagnostics(stdout, stderr),
          stdout,
          stderr,
          exitCode: exitCode ?? 0,
          elapsedMs: Date.now() - started,
          engine: useLake ? 'lake-cli' : 'cli-host',
        });
      });
      child.stdin.end(code, 'utf8');
    });
  }

  async check(params: Lean4CheckParams = {}): Promise<unknown> {
    const cfg = normalizeLean4Settings({ ...this.config, ...(params.overrides || {}) });
    if (!cfg.enabled) return { ok: false, error: 'Lean 4 is disabled in settings' };

    const location = this.activeLocation(params.location);
    const sandbox = params.sandbox !== undefined ? params.sandbox !== false : cfg.sandbox;
    const timeoutMs = Math.max(3000, Math.min(300000, Number(params.timeoutMs) || cfg.timeoutMs));
    const maxHeartbeats = Math.max(
      10000,
      Math.min(5000000, Number(params.maxHeartbeats) || cfg.maxHeartbeats),
    );

    let code = typeof params.code === 'string' ? params.code : '';
    if (!code && params.filePath) {
      if (location === 'vm') {
        const vm = this.getVmService();
        const { VmFs } = require('../../vm/vm-fs') as {
          VmFs: new (options: { vmService: VmServiceLike | null | undefined }) => VmFsLike;
        };
        const io = new VmFs({ vmService: vm });
        const target = io.resolveVmPath(params.filePath);
        if (!target.ok) return { ok: false, error: target.error, location };
        code = (await io.readBuffer(target.vm)).toString('utf8');
      } else {
        code = fs.readFileSync(params.filePath, 'utf8');
      }
    }
    if (!code.trim()) return { ok: false, error: 'Lean 4 code is empty', location };

    // Static sandbox guardrail before spawning/sending to Lean
    const safety = analyzeLeanSafety(code, { sandbox });
    if (!safety.safe) {
      return {
        ok: false,
        verified: false,
        sandboxBlocked: true,
        violations: safety.violations,
        error: safety.violations.map((v) => v.reason).join('; '),
        location,
      };
    }

    const toolchain =
      location === 'vm'
        ? await detectVmToolchain(this.getVmService())
        : detectHostToolchain({ userDataPath: this.getUserDataPath(), customPath: cfg.binaryPath });

    if (!toolchain.available) {
      return {
        ok: false,
        verified: false,
        notInstalled: true,
        location,
        error: `Lean 4 toolchain is not installed on ${location}. Open Settings -> Resources or run leanEnv/install to install the managed Lean 4 runtime.`,
      };
    }

    // Wrap heartbeat & recursion limits as file preamble for LSP runs
    const preambleLines = [
      `set_option maxHeartbeats ${maxHeartbeats}`,
      `set_option maxRecDepth ${cfg.maxRecDepth}`,
    ];
    const hasCustomImports = /^\s*import\s+/m.test(code);
    const checkCode = hasCustomImports ? code : `${preambleLines.join('\n')}\n${code}`;
    const lineOffset = hasCustomImports ? 0 : preambleLines.length;

    let runRes: CheckRunResult;
    const useWarmLsp = cfg.keepWarm && !params.projectDir && !hasCustomImports;
    if (useWarmLsp) {
      try {
        const worker = this._getOrCreateWorker(location, toolchain, { ...cfg, sandbox });
        runRes = await worker.check(checkCode, { timeoutMs });
      } catch (err) {
        if (/timed out/i.test((err as { message?: string } | null | undefined)?.message || '')) {
          return {
            ok: false,
            verified: false,
            timedOut: true,
            error: (err as { message?: string }).message,
            location,
            sandboxed: sandbox,
            engine: 'lsp-warm',
          };
        }
        // Automatic resilient fallback to one-shot CLI
        runRes = await this._checkCli({
          code: checkCode,
          location,
          toolchain,
          cfg: { ...cfg, sandbox, maxHeartbeats },
          timeoutMs,
          projectDir: params.projectDir,
        });
      }
    } else {
      runRes = await this._checkCli({
        code: checkCode,
        location,
        toolchain,
        cfg: { ...cfg, sandbox, maxHeartbeats },
        timeoutMs,
        projectDir: params.projectDir,
      });
    }

    const diagnostics = (runRes.diagnostics || []).map((d) => ({
      ...d,
      line: Math.max(1, (d.line || 1) - lineOffset),
      endLine: Math.max(1, (d.endLine || d.line || 1) - lineOffset),
    }));
    const errors = diagnostics.filter((d) => d.severity === 'error');
    const warnings = diagnostics.filter((d) => d.severity === 'warning');
    const hasSorryDiag = diagnostics.some((d) =>
      /declaration uses 'sorry'|sorryAx/i.test(d.message),
    );
    const hasSorry = safety.hasSorry || hasSorryDiag;
    const allowSorry = params.allowSorry === true;
    const verified = errors.length === 0 && (allowSorry || !hasSorry);

    return {
      ok: true,
      verified,
      hasSorry,
      errorCount: errors.length,
      warningCount: warnings.length,
      diagnostics,
      elapsedMs: runRes.elapsedMs,
      engine: runRes.engine,
      location,
      sandboxed: sandbox,
      threads: resolveThreads(cfg.threads),
      leanVersion: toolchain.version,
    };
  }

  async lakeBuild({
    projectDir,
    target = '',
    timeoutMs = 180000,
    location,
  }: LakeBuildOptions = {}): Promise<unknown> {
    const loc = this.activeLocation(location);
    if (!projectDir) return { ok: false, error: 'projectDir is required' };
    const cfg = this.config;
    const toolchain =
      loc === 'vm'
        ? await detectVmToolchain(this.getVmService())
        : detectHostToolchain({ userDataPath: this.getUserDataPath(), customPath: cfg.binaryPath });
    if (!toolchain.available || !toolchain.lakeBin) {
      return {
        ok: false,
        notInstalled: true,
        location: loc,
        error: `Lean 4 / Lake is not installed on ${loc}`,
      };
    }
    const started = Date.now();
    const args = ['build', ...(target ? [target] : [])];

    if (loc === 'vm') {
      const vm = this.getVmService();
      const vmDir = await vm!.prepareTerminalDirectory(projectDir);
      const r = await vm!.instance!.exec(
        `cd ${shellQuote(vmDir)} && ${shellQuote(toolchain.lakeBin)} ${args.map(shellQuote).join(' ')}`,
        { timeoutMs },
      );
      return {
        ok: r.ok,
        exitCode: r.code ?? (r.ok ? 0 : 1),
        output: r.stdout || '',
        stderr: r.stderr || '',
        elapsedMs: Date.now() - started,
        location: 'vm',
      };
    }

    if (!fs.existsSync(projectDir)) {
      try {
        this.ensureWorkspaceDir?.(projectDir);
      } catch {
        /* ignore */
      }
    }
    if (!fs.existsSync(projectDir)) {
      return { ok: false, error: `Project directory does not exist: ${projectDir}` };
    }
    return await new Promise<Record<string, unknown>>((resolve) => {
      const child = spawn(toolchain.lakeBin!, args, {
        cwd: projectDir,
        env: {
          ...process.env,
          PATH: `${toolchain.binDir}${path.delimiter}${process.env.PATH || ''}`,
        },
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      let stderr = '';
      const timer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      }, timeoutMs);
      child.stdout.on('data', (d: Buffer) => {
        output += d.toString();
      });
      child.stderr.on('data', (d: Buffer) => {
        stderr += d.toString();
      });
      child.on('error', (err: Error) => {
        clearTimeout(timer);
        resolve({
          ok: false,
          error: err.message,
          location: 'host',
          elapsedMs: Date.now() - started,
        });
      });
      child.on('close', (code: number | null) => {
        clearTimeout(timer);
        resolve({
          ok: code === 0,
          exitCode: code ?? 1,
          output: output.slice(-32000),
          stderr: stderr.slice(-16000),
          elapsedMs: Date.now() - started,
          location: 'host',
        });
      });
    });
  }

  async install({ location, version, mirror }: Lean4InstallOptions = {}): Promise<unknown> {
    if (this.installState.active)
      return { ok: false, error: 'Lean 4 installation already in progress' };
    const loc = this.activeLocation(location);
    const cfg = this.config;
    const chosenVersion = version || cfg.version || DEFAULT_LEAN4_VERSION;
    const chosenMirror = mirror || this.getSettings()?.resources?.mirror || 'official';
    this.installAbort = new AbortController();
    this.installState = { active: true, location: loc, stage: 'starting', percent: 0, error: null };
    const emit = (patch: Record<string, unknown>): void => {
      this.installState = { ...this.installState, ...patch };
      try {
        this.publishEvent('lean4:install-progress', { ...this.installState });
      } catch {
        /* ignore */
      }
    };
    try {
      const detected =
        loc === 'vm'
          ? await installVmToolchain({
              vmService: this.getVmService(),
              version: chosenVersion,
              mirror: chosenMirror,
              onProgress: emit,
            })
          : await installHostToolchain({
              userDataPath: this.getUserDataPath(),
              version: chosenVersion,
              mirror: chosenMirror,
              signal: this.installAbort.signal,
              onProgress: emit,
            });
      emit({ active: false, stage: 'ready', percent: 100 });
      this.restartWorkers();
      return { ok: true, location: loc, toolchain: detected };
    } catch (error) {
      emit({ active: false, stage: 'error', error: (error as Error).message });
      return { ok: false, location: loc, error: (error as Error).message };
    } finally {
      this.installAbort = null;
    }
  }

  cancelInstall(): { ok: true } | { ok: false; error: string } {
    if (this.installAbort) {
      this.installAbort.abort();
      this.installState = {
        active: false,
        location: null,
        stage: 'canceled',
        percent: 0,
        error: null,
      };
      return { ok: true };
    }
    return { ok: false, error: 'No active Lean 4 installation' };
  }

  restartWorkers(): void {
    this.workers.host?.dispose();
    this.workers.vm?.dispose();
    this.workers.host = null;
    this.workers.vm = null;
  }

  dispose(): void {
    this.cancelInstall();
    this.restartWorkers();
  }
}

export = {
  Lean4Service,
  DEFAULT_LEAN4_SETTINGS,
  normalizeLean4Settings,
  parseLeanJsonDiagnostics,
};
