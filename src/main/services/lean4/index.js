/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { analyzeLeanSafety, buildSandboxedEnv, confineLeanCommand } = require('./sandbox');
const {
  DEFAULT_LEAN4_VERSION,
  detectHostToolchain,
  detectVmToolchain,
  installHostToolchain,
  installVmToolchain,
} = require('./toolchain');
const { Lean4LspWorker, resolveThreads } = require('./worker-pool');
const { shellQuote } = require('../../vm/vm-paths');

const DEFAULT_LEAN4_SETTINGS = {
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

function normalizeLean4Settings(raw = {}) {
  return {
    enabled: raw.enabled !== false,
    sandbox: raw.sandbox !== false,
    keepWarm: raw.keepWarm !== false,
    threads: Math.max(0, Math.min(64, parseInt(raw.threads, 10) || 0)),
    memoryMB: Math.max(256, Math.min(32768, parseInt(raw.memoryMB, 10) || 2048)),
    maxHeartbeats: Math.max(10000, Math.min(5000000, parseInt(raw.maxHeartbeats, 10) || 200000)),
    maxRecDepth: Math.max(100, Math.min(10000, parseInt(raw.maxRecDepth, 10) || 1000)),
    timeoutMs: Math.max(3000, Math.min(300000, parseInt(raw.timeoutMs, 10) || 30000)),
    binaryPath: typeof raw.binaryPath === 'string' ? raw.binaryPath.trim() : '',
    version:
      typeof raw.version === 'string' && raw.version.trim()
        ? raw.version.trim()
        : DEFAULT_LEAN4_VERSION,
  };
}

function parseLeanJsonDiagnostics(stdout, stderr) {
  const diagnostics = [];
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

class Lean4Service {
  constructor({
    getSettings = () => ({}),
    getUserDataPath = () => os.tmpdir(),
    getVmService = () => null,
    sandboxRunner = null,
    publishEvent = () => {},
    ensureWorkspaceDir = null,
  } = {}) {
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

  get config() {
    return normalizeLean4Settings(this.getSettings()?.lean4 || {});
  }

  activeLocation(override) {
    if (override === 'host' || override === 'vm') return override;
    const rt = this.getSettings()?.runtime || {};
    const vm = this.getVmService();
    return rt.location === 'vm' && vm && !vm.emergencyHost ? 'vm' : 'host';
  }

  async status() {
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

  _getOrCreateWorker(location, toolchain, cfg) {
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

  async _checkCli({ code, location, toolchain, cfg, timeoutMs, projectDir }) {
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
      const sftp = await vm.instance.sftp();
      await sftp.writeFile(remoteFile, code);
      const cwd = projectDir ? await vm.prepareTerminalDirectory(projectDir) : '/tmp';
      const cliArgs = args.filter((a) => a !== '--stdin').concat(remoteFile);
      const runner =
        projectDir && toolchain.lakeBin
          ? `${shellQuote(toolchain.lakeBin)} env ${shellQuote(toolchain.leanBin)}`
          : shellQuote(toolchain.leanBin);
      const cmd = `cd ${shellQuote(cwd)} && ${runner} ${cliArgs.map(shellQuote).join(' ')}; rc=$?; rm -f ${shellQuote(remoteFile)}; exit $rc`;
      const r = await vm.instance.exec(cmd, { timeoutMs });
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
    const env = cfg.sandbox
      ? buildSandboxedEnv(toolchain.binDir, scratchDir)
      : { ...process.env, PATH: `${toolchain.binDir}${path.delimiter}${process.env.PATH || ''}` };
    const useLake = !!(
      projectDir &&
      toolchain.lakeBin &&
      (fs.existsSync(path.join(projectDir, 'lakefile.lean')) ||
        fs.existsSync(path.join(projectDir, 'lakefile.toml')))
    );
    const rawArgv = useLake
      ? [toolchain.lakeBin, 'env', toolchain.leanBin, ...args]
      : [toolchain.leanBin, ...args];
    const confined = confineLeanCommand(rawArgv, {
      sandbox: cfg.sandbox && !useLake,
      scratchDir,
      sandboxRunner: this.sandboxRunner,
    });
    return await new Promise((resolve) => {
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
      child.stdout.on('data', (d) => {
        stdout += d.toString();
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString();
      });
      child.on('error', (err) => {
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
      child.on('close', (exitCode) => {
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

  async check(params = {}) {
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
        const { VmFs } = require('../../vm/vm-fs');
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

    let runRes;
    const useWarmLsp = cfg.keepWarm && !params.projectDir && !hasCustomImports;
    if (useWarmLsp) {
      try {
        const worker = this._getOrCreateWorker(location, toolchain, { ...cfg, sandbox });
        runRes = await worker.check(checkCode, { timeoutMs });
      } catch (err) {
        if (/timed out/i.test(err?.message || '')) {
          return {
            ok: false,
            verified: false,
            timedOut: true,
            error: err.message,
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

  async lakeBuild({ projectDir, target = '', timeoutMs = 180000, location } = {}) {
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
      const vmDir = await vm.prepareTerminalDirectory(projectDir);
      const r = await vm.instance.exec(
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
    return await new Promise((resolve) => {
      const child = spawn(toolchain.lakeBin, args, {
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
      child.stdout.on('data', (d) => {
        output += d.toString();
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString();
      });
      child.on('error', (err) => {
        clearTimeout(timer);
        resolve({
          ok: false,
          error: err.message,
          location: 'host',
          elapsedMs: Date.now() - started,
        });
      });
      child.on('close', (code) => {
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

  async install({ location, version, mirror } = {}) {
    if (this.installState.active)
      return { ok: false, error: 'Lean 4 installation already in progress' };
    const loc = this.activeLocation(location);
    const cfg = this.config;
    const chosenVersion = version || cfg.version || DEFAULT_LEAN4_VERSION;
    const chosenMirror = mirror || this.getSettings()?.resources?.mirror || 'official';
    this.installAbort = new AbortController();
    this.installState = { active: true, location: loc, stage: 'starting', percent: 0, error: null };
    const emit = (patch) => {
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
      emit({ active: false, stage: 'error', error: error.message });
      return { ok: false, location: loc, error: error.message };
    } finally {
      this.installAbort = null;
    }
  }

  cancelInstall() {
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

  restartWorkers() {
    this.workers.host?.dispose();
    this.workers.vm?.dispose();
    this.workers.host = null;
    this.workers.vm = null;
  }

  dispose() {
    this.cancelInstall();
    this.restartWorkers();
  }
}

module.exports = {
  Lean4Service,
  DEFAULT_LEAN4_SETTINGS,
  normalizeLean4Settings,
  parseLeanJsonDiagnostics,
};
