/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { buildSandboxedEnv, confineLeanCommand } = require('./sandbox');
const { shellQuote } = require('../../vm/vm-paths');

function resolveThreads(configured) {
  const n = parseInt(configured, 10) || 0;
  if (n > 0) return Math.min(64, n);
  return Math.max(2, Math.min(16, os.cpus().length || 4));
}

function encodeLspMessage(obj) {
  const body = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8');
  return Buffer.concat([header, body]);
}

/**
 * Persistent warm Lean 4 LSP worker (`lean --server`).
 * Keeps Std/Init `.olean` modules hot in RAM so proof verification finishes in ~30-150ms
 * instead of cold-starting `lean` every turn. Supports both Host and VM SSH streams.
 */
class Lean4LspWorker {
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
  }) {
    this.location = location;
    this.leanBin = leanBin;
    this.prefixArgs = Array.isArray(prefixArgs) ? prefixArgs : [];
    this.binDir = binDir;
    this.scratchDir = scratchDir;
    this.threads = resolveThreads(threads);
    this.memoryMB = Math.max(256, Math.min(32768, parseInt(memoryMB, 10) || 2048));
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
    this.pendingRpc = new Map();
    this.activeCheck = null;
    this.queue = Promise.resolve();
    this.stderrTail = '';
  }

  async ensureStarted() {
    if (this.ready && this.proc) return;
    if (this.starting) return this.starting;
    this.starting = this._start().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  async _start() {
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
      const ssh = await this.vmService.instance.ssh();
      const stream = await new Promise((resolve, reject) => {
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
      this.proc = child;
      this.stdin = child.stdin;
      child.stdout.on('data', (chunk) => this._onData(chunk));
      child.stderr.on('data', (chunk) => {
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

  _onExit(exitedProc) {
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

  _onData(chunk) {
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

  _handleMessage(msg) {
    if (msg.id != null && this.pendingRpc.has(msg.id)) {
      const p = this.pendingRpc.get(msg.id);
      this.pendingRpc.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.error) p.reject(new Error(msg.error.message || 'LSP error'));
      else p.resolve(msg.result);
      return;
    }
    const ac = this.activeCheck;
    if (!ac) return;
    if (msg.method === 'textDocument/publishDiagnostics' && msg.params?.uri === ac.uri) {
      ac.diagnostics = Array.isArray(msg.params.diagnostics) ? msg.params.diagnostics : [];
      if (ac.finishedProgress) ac.finish();
    } else if (msg.method === '$/lean/fileProgress' && msg.params?.textDocument?.uri === ac.uri) {
      const processing = Array.isArray(msg.params.processing) ? msg.params.processing : [];
      if (processing.length === 0) {
        ac.finishedProgress = true;
        // Brief 20ms grace tick in case publishDiagnostics arrives immediately after progress=[]
        setTimeout(() => ac.finish(), 20);
      }
    }
  }

  _write(obj) {
    if (!this.stdin) throw new Error('Lean 4 worker stdin unavailable');
    this.stdin.write(encodeLspMessage(obj));
  }

  _notify(method, params) {
    this._write({ jsonrpc: '2.0', method, params });
  }

  _rpc(method, params, timeoutMs = 15000) {
    const id = ++this.reqId;
    return new Promise((resolve, reject) => {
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

  check(code, { timeoutMs = 30000 } = {}) {
    const run = async () => {
      await this.ensureStarted();
      const docName = `Check_${++this.docSeq}.lean`;
      const uri =
        this.location === 'vm'
          ? `file://${this.scratchDir}/${docName}`
          : pathToFileURL(path.join(this.scratchDir, docName)).href;
      const started = Date.now();
      return await new Promise((resolve, reject) => {
        let settled = false;
        const finish = () => {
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
        const ac = { uri, diagnostics: [], finishedProgress: false, timer, finish, reject };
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

  dispose() {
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

module.exports = { Lean4LspWorker, resolveThreads, encodeLspMessage };
