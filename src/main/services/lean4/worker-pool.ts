/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { pathToFileURL } = require('node:url') as {
  pathToFileURL: typeof import('node:url').pathToFileURL;
};
const { spawn } = require('node:child_process') as {
  spawn: typeof import('node:child_process').spawn;
};
const { buildSandboxedEnv, confineLeanCommand } = require('./sandbox') as {
  buildSandboxedEnv: (
    toolchainBinDir: string,
    scratchDir: string,
  ) => Record<string, string | undefined>;
  confineLeanCommand: (
    argv: string[],
    options?: { sandbox?: boolean; scratchDir?: string; sandboxRunner?: SandboxRunnerLike | null },
  ) => { argv: string[]; confined: boolean; backend: string };
};
const { shellQuote } = require('../../vm/vm-paths') as {
  shellQuote: (value: unknown) => string;
};

interface SandboxRunnerLike {
  detectBackend?: () => { available?: unknown; backend?: string } | null | undefined;
  confine?: (
    argv: string[],
    options: { mode: string; workspaceRoot: string },
  ) => { argv?: string[]; confined?: unknown } | null | undefined;
}

interface VmSshChannel {
  exec(
    command: string,
    callback: (err: Error | null | undefined, channel: WorkerStream) => void,
  ): unknown;
}

interface VmInstanceLike {
  state?: string;
  exec(command: string, options?: { timeoutMs?: number }): Promise<unknown>;
  ssh(): Promise<VmSshChannel>;
}

interface VmServiceLike {
  instance?: VmInstanceLike | null;
}

interface WorkerStdin {
  write(data: Buffer): unknown;
  destroy?(): unknown;
}

interface DataStream {
  on(event: 'data', listener: (chunk: Buffer | Uint8Array | string) => void): unknown;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeAllListeners?(event?: string): unknown;
  destroy?(): unknown;
}

interface WorkerStream extends WorkerStdin {
  stdin?: WorkerStdin | null;
  stdout?: DataStream | null;
  stderr?: DataStream | null;
  on(event: 'data', listener: (chunk: Buffer | Uint8Array | string) => void): unknown;
  on(event: 'close' | 'error' | 'exit', listener: (...args: unknown[]) => void): unknown;
  removeAllListeners?(event?: string): unknown;
  destroy?(): unknown;
  kill?(signal?: string): unknown;
  close?(): unknown;
  unref?(): unknown;
}

interface RawDiagnostic {
  severity?: number;
  range?: {
    start?: { line?: number; character?: number };
    end?: { line?: number; character?: number };
  };
  message?: unknown;
  [key: string]: unknown;
}

interface LspMessageParams {
  uri?: string;
  diagnostics?: RawDiagnostic[];
  textDocument?: { uri?: string };
  processing?: unknown[];
  [key: string]: unknown;
}

interface LspMessage {
  id?: number | null;
  method?: string;
  params?: LspMessageParams;
  error?: { message?: string; [key: string]: unknown } | null;
  result?: unknown;
  [key: string]: unknown;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface ActiveCheck {
  uri: string;
  diagnostics: RawDiagnostic[];
  finishedProgress: boolean;
  timer: ReturnType<typeof setTimeout>;
  finish: () => void;
  reject: (reason?: unknown) => void;
}

interface LeanDiagnostic {
  severity: string;
  line: number;
  col: number;
  endLine: number;
  message: string;
}

interface CheckResult {
  diagnostics: LeanDiagnostic[];
  elapsedMs: number;
  engine: string;
}

interface Lean4LspWorkerOptions {
  location?: string;
  leanBin: string;
  prefixArgs?: string[];
  binDir: string;
  scratchDir: string;
  threads?: string | number | null;
  memoryMB?: string | number | null;
  sandbox?: boolean;
  sandboxRunner?: SandboxRunnerLike | null;
  vmService?: VmServiceLike | null;
}

function resolveThreads(configured: unknown): number {
  const n = parseInt(configured as string, 10) || 0;
  if (n > 0) return Math.min(64, n);
  return Math.max(2, Math.min(16, os.cpus().length || 4));
}

function encodeLspMessage(obj: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(obj) as string, 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8');
  return Buffer.concat([header, body]);
}

/**
 * Persistent warm Lean 4 LSP worker (`lean --server`).
 * Keeps Std/Init `.olean` modules hot in RAM so proof verification finishes in ~30-150ms
 * instead of cold-starting `lean` every turn. Supports both Host and VM SSH streams.
 */
class Lean4LspWorker {
  declare location: string;
  declare leanBin: string;
  declare prefixArgs: string[];
  declare binDir: string;
  declare scratchDir: string;
  declare threads: number;
  declare memoryMB: number;
  declare sandbox: boolean;
  declare sandboxRunner: SandboxRunnerLike | null;
  declare vmService: VmServiceLike | null;
  declare proc: WorkerStream | null;
  declare stdin: WorkerStdin | null;
  declare ready: boolean;
  declare starting: Promise<void> | null;
  declare buf: Buffer;
  declare reqId: number;
  declare docSeq: number;
  declare pendingRpc: Map<number, PendingRpc>;
  declare activeCheck: ActiveCheck | null;
  declare queue: Promise<unknown>;
  declare stderrTail: string;

  constructor({
    location = 'host',
    leanBin,
    prefixArgs = [],
    binDir,
    scratchDir,
    threads,
    memoryMB,
    sandbox,
    sandboxRunner,
    vmService,
  }: Lean4LspWorkerOptions) {
    this.location = location;
    this.leanBin = leanBin;
    this.prefixArgs = Array.isArray(prefixArgs) ? prefixArgs : [];
    this.binDir = binDir;
    this.scratchDir = scratchDir;
    this.threads = resolveThreads(threads);
    this.memoryMB = Math.max(256, Math.min(32768, parseInt(memoryMB as string, 10) || 2048));
    this.sandbox = sandbox !== false;
    this.sandboxRunner = sandboxRunner || null;
    this.vmService = vmService || null;

    this.proc = null;
    this.stdin = null;
    this.ready = false;
    this.starting = null;
    this.buf = Buffer.alloc(0);
    this.reqId = 0;
    this.docSeq = 0;
    this.pendingRpc = new Map<number, PendingRpc>();
    this.activeCheck = null;
    this.queue = Promise.resolve();
    this.stderrTail = '';
  }

  async ensureStarted(): Promise<void> {
    if (this.ready && this.proc) return;
    if (this.starting) return this.starting;
    this.starting = this._start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async _start(): Promise<void> {
    this.dispose();
    const args = [
      ...this.prefixArgs,
      '--server',
      `--threads=${this.threads}`,
      '-M',
      String(this.memoryMB),
      '--trust=0',
    ];

    if (this.location === 'vm') {
      if (!this.vmService?.instance || this.vmService.instance.state !== 'ready') {
        throw new Error('VM is not ready for Lean 4 worker');
      }
      await this.vmService.instance.exec(`mkdir -p -- ${shellQuote(this.scratchDir)}`, {
        timeoutMs: 10000,
      });
      const cmd = `cd ${shellQuote(this.scratchDir)} && env -i PATH=${shellQuote(`${this.binDir}:/usr/bin:/bin`)} HOME=${shellQuote(this.scratchDir)} TMPDIR=${shellQuote(this.scratchDir)} LANG=C.UTF-8 ${shellQuote(this.leanBin)} ${args.map(shellQuote).join(' ')}`;
      const ssh = await this.vmService!.instance!.ssh();
      const stream = await new Promise<WorkerStream>((resolve, reject) => {
        ssh.exec(cmd, (err, ch) => (err ? reject(err) : resolve(ch)));
      });
      this.proc = stream;
      this.stdin = stream;
      stream.on('data', (chunk) => this._onData(chunk));
      stream.stderr?.on('data', (chunk) => {
        this.stderrTail = (this.stderrTail + chunk.toString()).slice(-4096);
      });
      stream.on('close', () => this._onExit(stream));
      stream.on('error', () => this._onExit(stream));
    } else {
      fs.mkdirSync(this.scratchDir, { recursive: true });
      const env = buildSandboxedEnv(this.binDir, this.scratchDir);
      const confined = confineLeanCommand([this.leanBin, ...args], {
        sandbox: this.sandbox,
        scratchDir: this.scratchDir,
        sandboxRunner: this.sandboxRunner,
      });
      const child = spawn(confined.argv[0], confined.argv.slice(1), {
        cwd: this.scratchDir,
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = child as unknown as WorkerStream;
      this.stdin = child.stdin as unknown as WorkerStdin;
      child.stdout.on('data', (chunk: Buffer) => this._onData(chunk));
      child.stderr.on('data', (chunk: Buffer) => {
        this.stderrTail = (this.stderrTail + chunk.toString()).slice(-4096);
      });
      child.on('exit', () => this._onExit(child));
      child.on('error', () => this._onExit(child));
    }

    const rootUri =
      this.location === 'vm' ? `file://${this.scratchDir}` : pathToFileURL(this.scratchDir).href;

    await this._rpc(
      'initialize',
      {
        processId: process.pid,
        rootUri,
        capabilities: {
          textDocument: {
            publishDiagnostics: { relatedInformation: true },
          },
        },
        initializationOptions: {
          hasWidgets: false,
        },
      },
      20000,
    );
    this._notify('initialized', {});
    this.ready = true;
  }

  _onExit(exitedProc?: unknown): void {
    if (exitedProc && this.proc && exitedProc !== this.proc) return;
    this.ready = false;
    this.proc = null;
    this.stdin = null;
    for (const [, p] of this.pendingRpc) {
      clearTimeout(p.timer);
      p.reject(
        new Error(
          `Lean 4 worker exited unexpectedly${this.stderrTail ? `: ${this.stderrTail.slice(-300)}` : ''}`,
        ),
      );
    }
    this.pendingRpc.clear();
    if (this.activeCheck) {
      const ac = this.activeCheck;
      this.activeCheck = null;
      clearTimeout(ac.timer);
      ac.reject(new Error('Lean 4 worker terminated during verification'));
    }
  }

  _onData(chunk: Buffer | Uint8Array | string): void {
    this.buf = Buffer.concat([this.buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    while (true) {
      const sepIdx = this.buf.indexOf('\r\n\r\n');
      if (sepIdx === -1) break;
      const headerStr = this.buf.slice(0, sepIdx).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(headerStr);
      if (!m) {
        this.buf = this.buf.slice(sepIdx + 4);
        continue;
      }
      const len = parseInt(m[1], 10);
      const total = sepIdx + 4 + len;
      if (this.buf.length < total) break;
      const jsonBuf = this.buf.slice(sepIdx + 4, total);
      this.buf = this.buf.slice(total);
      try {
        this._handleMessage(JSON.parse(jsonBuf.toString('utf8')));
      } catch {
        /* ignore malformed frame */
      }
    }
  }

  _handleMessage(msg: LspMessage): void {
    if (msg.id != null && this.pendingRpc.has(msg.id)) {
      const p = this.pendingRpc.get(msg.id)!;
      this.pendingRpc.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || 'LSP error'));
      else p.resolve(msg.result);
      return;
    }
    const ac = this.activeCheck;
    if (!ac) return;
    if (msg.method === 'textDocument/publishDiagnostics' && msg.params?.uri === ac.uri) {
      ac.diagnostics = Array.isArray(msg.params!.diagnostics) ? msg.params!.diagnostics : [];
      if (ac.finishedProgress) ac.finish();
    } else if (msg.method === '$/lean/fileProgress' && msg.params?.textDocument?.uri === ac.uri) {
      const processing = Array.isArray(msg.params!.processing) ? msg.params!.processing : [];
      if (processing.length === 0) {
        ac.finishedProgress = true;
        // Brief 20ms grace tick in case publishDiagnostics arrives immediately after progress=[]
        setTimeout(() => ac.finish(), 20);
      }
    }
  }

  _write(obj: unknown): void {
    if (!this.stdin) throw new Error('Lean 4 worker stdin unavailable');
    this.stdin.write(encodeLspMessage(obj));
  }

  _notify(method: string, params: unknown): void {
    this._write({ jsonrpc: '2.0', method, params });
  }

  _rpc(method: string, params: unknown, timeoutMs = 15000): Promise<unknown> {
    const id = ++this.reqId;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRpc.delete(id);
        reject(new Error(`Lean 4 LSP ${method} timed out`));
      }, timeoutMs);
      this.pendingRpc.set(id, { resolve, reject, timer });
      try {
        this._write({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pendingRpc.delete(id);
        reject(err);
      }
    });
  }

  check(code: string, { timeoutMs = 30000 }: { timeoutMs?: number } = {}): Promise<CheckResult> {
    const run = async (): Promise<CheckResult> => {
      await this.ensureStarted();
      const docName = `Check_${++this.docSeq}.lean`;
      const uri =
        this.location === 'vm'
          ? `file://${this.scratchDir}/${docName}`
          : pathToFileURL(path.join(this.scratchDir, docName)).href;
      const started = Date.now();
      return await new Promise<CheckResult>((resolve, reject) => {
        let settled = false;
        const finish = (): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (this.activeCheck?.uri === uri) this.activeCheck = null;
          try {
            this._notify('textDocument/didClose', { textDocument: { uri } });
          } catch {
            /* ignore */
          }
          resolve({
            diagnostics: (ac.diagnostics || []).map((d) => ({
              severity:
                d.severity === 1
                  ? 'error'
                  : d.severity === 2
                    ? 'warning'
                    : d.severity === 3
                      ? 'info'
                      : 'hint',
              line: (d.range?.start?.line ?? 0) + 1,
              col: (d.range?.start?.character ?? 0) + 1,
              endLine: (d.range?.end?.line ?? 0) + 1,
              message: String(d.message || ''),
            })),
            elapsedMs: Date.now() - started,
            engine: 'lsp-warm',
          });
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          this.activeCheck = null;
          this.dispose(); // Kill runaway proof worker so next check starts fresh
          reject(new Error(`Lean 4 verification timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        const ac: ActiveCheck = {
          uri,
          diagnostics: [],
          finishedProgress: false,
          timer,
          finish,
          reject,
        };
        this.activeCheck = ac;
        try {
          this._notify('textDocument/didOpen', {
            textDocument: { uri, languageId: 'lean4', version: 1, text: code },
          });
        } catch (err) {
          settled = true;
          clearTimeout(timer);
          this.activeCheck = null;
          reject(err);
        }
      });
    };
    const task = this.queue.then(run, run);
    this.queue = task.catch(() => {});
    return task;
  }

  dispose(): void {
    this.ready = false;
    for (const [, p] of this.pendingRpc) {
      clearTimeout(p.timer);
    }
    this.pendingRpc.clear();
    if (this.proc) {
      const proc = this.proc;
      this.proc = null;
      this.stdin = null;
      try {
        proc.removeAllListeners?.();
      } catch {
        /* ignore */
      }
      try {
        proc.stdout?.removeAllListeners?.();
        proc.stdout?.destroy?.();
      } catch {
        /* ignore */
      }
      try {
        proc.stderr?.removeAllListeners?.();
        proc.stderr?.destroy?.();
      } catch {
        /* ignore */
      }
      try {
        proc.stdin?.destroy?.();
      } catch {
        /* ignore */
      }
      try {
        if (typeof proc.kill === 'function') proc.kill('SIGKILL');
        else if (typeof proc.close === 'function') proc.close();
      } catch {
        /* ignore */
      }
      try {
        proc.unref?.();
      } catch {
        /* ignore */
      }
    }
    this.buf = Buffer.alloc(0);
  }
}

export = { Lean4LspWorker, resolveThreads, encodeLspMessage };
