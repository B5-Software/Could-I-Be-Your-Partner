/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
const { t: _t } = require('../../shared/i18n.cjs') as {
  t: (key: string, params?: Record<string, unknown>) => string;
};
const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const crypto: typeof import('node:crypto') = require('node:crypto');
const { spawn, execFile } = require('node:child_process') as typeof import('node:child_process');
import type { ChildProcess } from 'node:child_process';
const { StringDecoder } = require('node:string_decoder') as typeof import('node:string_decoder');
const { shellQuote } = require('../vm/vm-paths') as { shellQuote: (value: unknown) => string };

const OUTPUT_LIMIT = 64 * 1024;
const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface SandboxError extends Error {
  code?: string;
  sandboxUnavailable?: boolean;
}
interface ConfineResult {
  argv: string[];
  confined?: boolean;
  error?: SandboxError;
}
interface VmExecResult {
  ok: boolean;
  code?: number | null;
  stdout?: string;
  stderr?: string;
}
interface VmSftpLike {
  writeFile(path: string, data: string | Uint8Array): Promise<unknown>;
  stat(path: string): Promise<{ size: number }>;
  createReadStream(path: string, options?: { start?: number; end?: number }): AsyncIterable<Buffer>;
}
interface VmInstanceLike {
  state: string;
  exec(
    command: string,
    options?: { timeoutMs?: number; maxBuffer?: number },
  ): Promise<VmExecResult>;
  sftp(): Promise<VmSftpLike>;
}
interface VmServiceLike {
  instance: VmInstanceLike;
  runtime: { workspaceMode?: string; location?: string };
  prepareTerminalDirectory(cwd?: string | null): Promise<string>;
  syncWorkspace(options: { direction: string; reason: string }): Promise<unknown>;
}
interface ShellJob {
  id: string;
  owner: string;
  status: string;
  command: string;
  output: string;
  stderr: string;
  code: number | null;
  signal?: NodeJS.Signals | null;
  location: string;
  directory?: string;
  child?: ChildProcess;
  pid?: number;
  closed?: Promise<unknown>;
  childClosed?: boolean;
  stopping?: Promise<void> | null;
  error?: string;
  sandboxed?: boolean;
  synced?: boolean;
  service?: VmServiceLike;
  instance?: VmInstanceLike;
  [key: string]: unknown;
}
interface ShellRunOptions {
  sessionKey?: string;
  mode?: string;
  timeoutMs?: number;
  yieldMs?: number;
  action?: string;
  jobId?: string | number;
  [key: string]: unknown;
}
interface ShellJobsOptions {
  getVmService?: () => VmServiceLike;
  isVmOperation: () => boolean;
  confine: (
    sandboxMode: string | null | undefined,
    cwd: string | null | undefined,
    argv: string[],
  ) => ConfineResult;
  isSandboxDenial?: (sandboxed: boolean | undefined, stderr: string) => boolean;
  ensureWorkspaceDir?: ((dir: string) => unknown) | null;
}

/** A wait budget releases the caller; it never terminates the owned process. */
class ShellJobs {
  declare getVmService?: () => VmServiceLike;
  declare isVmOperation: () => boolean;
  declare confine: (
    sandboxMode: string | null | undefined,
    cwd: string | null | undefined,
    argv: string[],
  ) => ConfineResult;
  declare isSandboxDenial: (sandboxed: boolean | undefined, stderr: string) => boolean;
  declare ensureWorkspaceDir: ((dir: string) => unknown) | null;
  declare jobs: Map<string, ShellJob>;
  declare closedOwners: Set<string>;
  declare disposed: boolean;

  constructor({
    getVmService,
    isVmOperation,
    confine,
    isSandboxDenial = () => false,
    ensureWorkspaceDir = null,
  }: ShellJobsOptions) {
    Object.assign(this, {
      getVmService,
      isVmOperation,
      confine,
      isSandboxDenial,
      ensureWorkspaceDir,
    });
    this.jobs = new Map();
    this.closedOwners = new Set();
    this.disposed = false;
  }
  async run(
    script: unknown,
    cwd: string | null | undefined,
    sandboxMode: string | null | undefined,
    options: ShellRunOptions = {},
  ) {
    try {
      if (this.disposed) throw new Error(_t('main.service.shell.exiting'));
      const owner = String(options.sessionKey || '');
      if (this.closedOwners.has(owner)) throw new Error(_t('main.service.shell.ownerClosed'));
      if (options.mode !== undefined && !['foreground', 'background'].includes(options.mode))
        throw new Error('Invalid shell execution mode');
      const waitMs =
        options.mode === 'foreground'
          ? (options.timeoutMs ?? options.yieldMs ?? 120000)
          : options.mode === 'background'
            ? 0
            : (options.yieldMs ?? (options.jobId ? 0 : 1000));
      if (options.action === 'list') {
        return {
          ok: true,
          jobs: [...this.jobs.values()]
            .filter((job) => job.owner === owner)
            .map((job) => ({
              jobId: job.id,
              location: job.location,
              status: job.status,
              command: job.command,
            })),
        };
      }
      if (options.jobId) {
        const job = this.jobs.get(String(options.jobId));
        if (!job || job.owner !== owner) throw new Error(_t('main.service.shell.notFound'));
        if (options.action === 'stop') await this.stop(job);
        return await this.wait(job, waitMs, options.mode === 'foreground');
      }
      if (typeof script !== 'string' || !script.trim())
        throw new Error(_t('main.service.shell.scriptRequired'));
      // Retain finished tasks for inspection, but bound the in-memory registry.
      for (const job of this.jobs.values()) {
        if (this.jobs.size < 200) break;
        if (job.status !== 'running') {
          this.jobs.delete(job.id);
          await this.cleanup(job);
        }
      }
      if (this.jobs.size >= 200) throw new Error(_t('main.service.shell.tooMany'));
      const job: ShellJob = {
        id: crypto.randomUUID(),
        owner,
        status: 'running',
        command: script.slice(0, 200),
        output: '',
        stderr: '',
        code: null,
        location: this.isVmOperation() ? 'vm' : 'host',
      };
      if (job.location === 'vm') await this.startVm(job, script, cwd);
      else await this.startHost(job, script, cwd, sandboxMode);
      this.jobs.set(job.id, job);
      if (this.disposed || this.closedOwners.has(owner)) {
        await this.stop(job);
        await this.cleanup(job);
        this.jobs.delete(job.id);
        throw new Error(_t('main.service.shell.ownerClosed'));
      }
      return await this.wait(job, waitMs, options.mode === 'foreground');
    } catch (error) {
      return {
        ok: false,
        error: (error as SandboxError).message,
        ...((error as SandboxError).code ? { code: (error as SandboxError).code } : {}),
        ...((error as SandboxError).sandboxUnavailable ? { sandboxUnavailable: true } : {}),
      };
    }
  }
  async startHost(
    job: ShellJob,
    script: string,
    cwd: string | null | undefined,
    sandboxMode: string | null | undefined,
  ) {
    const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'cibyp-shell-'));
    const file = path.join(directory, process.platform === 'win32' ? 'run.ps1' : 'run.sh');
    job.directory = directory;
    try {
      if (cwd && typeof cwd === 'string' && !fs.existsSync(cwd)) {
        try {
          this.ensureWorkspaceDir?.(cwd);
        } catch {
          /* ignore */
        }
      }
      const payload =
        process.platform === 'win32'
          ? '\uFEFF' +
            '[Console]::InputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $OutputEncoding = [Console]::OutputEncoding\r\n' +
            script
          : script;
      await fs.promises.writeFile(file, payload, 'utf8');
      const shell = process.platform === 'win32' ? 'powershell.exe' : '/bin/bash';
      const args =
        process.platform === 'win32'
          ? ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file]
          : [file];
      const wrapped = this.confine(sandboxMode, cwd, [shell, ...args]);
      if (wrapped.error) {
        wrapped.error.sandboxUnavailable = true;
        throw wrapped.error;
      }
      job.sandboxed = !!wrapped.confined;
      const child = spawn(wrapped.argv[0], wrapped.argv.slice(1), {
        cwd: cwd || undefined,
        windowsHide: true,
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      job.child = child;
      job.pid = child.pid;
      job.closed = new Promise<unknown>((resolve) => child.once('close', resolve));
      const attach = (stream: NodeJS.ReadableStream, key: 'output' | 'stderr') => {
        const decoder = new StringDecoder('utf8');
        stream.on('data', (chunk) => {
          job[key] = (job[key] + decoder.write(chunk)).slice(-OUTPUT_LIMIT);
        });
        stream.on('end', () => {
          job[key] = (job[key] + decoder.end()).slice(-OUTPUT_LIMIT);
        });
      };
      attach(child.stdout!, 'output');
      attach(child.stderr!, 'stderr');
      child.on('error', (error) => {
        job.error = error.message;
        job.status = 'failed';
      });
      child.on('exit', (code, signal) => {
        job.code = code;
        job.signal = signal;
      });
      child.on('close', (code, signal) => {
        job.childClosed = true;
        job.code = code;
        job.signal = signal;
        if (job.status === 'running') job.status = code === 0 ? 'completed' : 'failed';
      });
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve);
        child.once('error', reject);
      });
    } catch (error) {
      await this.cleanup(job);
      throw error;
    }
  }
  async startVm(job: ShellJob, script: string, cwd: string | null | undefined) {
    const service = this.getVmService!();
    const working = await service.prepareTerminalDirectory(cwd);
    job.service = service;
    job.instance = service.instance; // Poll the original guest even after runtime mode switches.
    job.directory = '/tmp/cibyp-shell-' + job.id;
    const created = await job.instance.exec(`mkdir -m 700 -- ${shellQuote(job.directory)}`, {
      timeoutMs: 20000,
    });
    if (!created.ok) throw new Error(created.stderr || _t('main.service.shell.vmCreateFail'));
    try {
      const sftp = await job.instance.sftp();
      await sftp.writeFile(job.directory + '/script.sh', script);
      await sftp.writeFile(
        job.directory + '/supervisor.cjs',
        await fs.promises.readFile(path.join(__dirname, '../vm/guest-shell-job.js')),
      );
      await sftp.writeFile(job.directory + '/stdout', '');
      await sftp.writeFile(job.directory + '/stderr', '');
      // Every inherited descriptor is redirected. Even an incorrectly backgrounded
      // server cannot hold the SSH exec request open after its launcher exits.
      const launched = await job.instance.exec(
        `nohup setsid node ${shellQuote(job.directory + '/supervisor.cjs')} ${shellQuote(job.directory)} ${shellQuote(working)} </dev/null >/dev/null 2>${shellQuote(job.directory + '/launcher-error')} & echo $!`,
        { timeoutMs: 20000 },
      );
      const pid = Number(launched.stdout?.trim());
      job.pid = pid;
      if (!launched.ok || !Number.isSafeInteger(pid) || pid <= 1)
        throw new Error(launched.stderr || _t('main.service.shell.vmLaunchFail'));
      job.sandboxed = true;
    } catch (error) {
      await this.cleanup(job);
      throw error;
    }
  }
  async readVm(job: ShellJob) {
    const instance = job.instance!;
    if (instance.state !== 'ready') throw new Error(_t('main.service.shell.vmStoppedQuery'));
    const result = await instance.exec(
      `if kill -0 -- -${job.pid} 2>/dev/null; then echo running; elif test -f ${shellQuote(job.directory + '/exit')}; then cat ${shellQuote(job.directory + '/exit')}; else echo stopped; fi`,
      { timeoutMs: 10000 },
    );
    if (!result.ok) throw new Error(result.stderr || _t('main.service.shell.vmQueryFail'));
    const state = result.stdout!.trim();
    if (state !== 'running') {
      job.code = /^\d+$/.test(state) ? Number(state) : null;
      if (job.status !== 'stopped')
        job.status = job.code === 0 ? 'completed' : job.code === null ? 'stopped' : 'failed';
    }
    const sftp = await instance.sftp();
    const files: Array<[string, 'output' | 'stderr']> = [
      ['stdout', 'output'],
      ['stderr', 'stderr'],
    ];
    for (const [file, key] of files) {
      const remote = job.directory + '/' + file;
      const stat = await sftp.stat(remote);
      const chunks: Buffer[] = [];
      if (stat.size) {
        const stream = sftp.createReadStream(remote, {
          start: Math.max(0, stat.size - OUTPUT_LIMIT),
          end: stat.size - 1,
        });
        for await (const chunk of stream) chunks.push(chunk);
      }
      let buf = Buffer.concat(chunks);
      if (stat.size > OUTPUT_LIMIT) {
        let trim = 0;
        while (trim < buf.length && (buf[trim] & 0xc0) === 0x80) trim++;
        if (trim > 0) buf = buf.subarray(trim);
      }
      job[key] = buf.toString('utf8');
    }
    if (
      job.status !== 'running' &&
      !job.synced &&
      job.service!.runtime.workspaceMode === 'shared'
    ) {
      job.synced = true;
      // Synchronization runs asynchronously so it cannot block status/results.
      job.service!.syncWorkspace({ direction: 'pull', reason: 'shell-job' }).catch(() => {});
    }
  }
  async wait(job: ShellJob, requested: unknown, foreground = false) {
    const waitMs = Math.max(0, Math.min(foreground ? 120000 : 10000, Number(requested) || 0));
    const deadline = Date.now() + waitMs;
    do {
      if (job.location === 'vm') await this.readVm(job);
      if (job.status !== 'running' || Date.now() >= deadline) break;
      await delay(Math.min(100, Math.max(1, deadline - Date.now())));
    } while (true);
    const running = job.status === 'running';
    return {
      ok: running || job.status === 'completed' || job.status === 'stopped',
      jobId: job.id,
      status: job.status,
      running,
      output: job.output,
      stderr: job.stderr,
      code: job.code,
      location: job.location,
      sandboxed: job.sandboxed,
      ...(running
        ? {
            hint: _t('main.service.shell.bgHint'),
          }
        : {}),
      ...(job.status === 'failed'
        ? {
            error: job.error || job.stderr || _t('main.service.shell.exitCode', { code: job.code }),
            sandboxDenied: this.isSandboxDenial(job.sandboxed, job.stderr),
          }
        : {}),
    };
  }
  async stop(job: ShellJob) {
    if (job.status !== 'running') return;
    if (job.stopping) return job.stopping;
    job.stopping = (async () => {
      if (job.location === 'vm') {
        if (job.instance!.state !== 'ready') throw new Error(_t('main.service.shell.vmStopped'));
        await job.instance!.exec(
          `kill -TERM -- -${job.pid} 2>/dev/null || true; sleep 0.2; kill -KILL -- -${job.pid} 2>/dev/null || true`,
          { timeoutMs: 10000 },
        );
      } else if (job.pid) {
        if (process.platform === 'win32')
          await new Promise<void>((resolve) =>
            execFile(
              'taskkill.exe',
              ['/PID', String(job.pid!), '/T', '/F'],
              { windowsHide: true, timeout: 10000 },
              () => resolve(),
            ),
          );
        else {
          try {
            process.kill(-job.pid, 'SIGTERM');
          } catch {
            /* exited */
          }
          await delay(200);
          try {
            process.kill(-job.pid, 'SIGKILL');
          } catch {
            /* exited */
          }
        }
        // taskkill returning does not mean Node has observed the final pipe/process
        // closure. Windows can still hold the working directory open at this point.
        await this.waitForHostClose(job);
      }
      job.status = 'stopped';
    })();
    try {
      await job.stopping;
    } finally {
      job.stopping = null;
    }
  }
  async waitForHostClose(job: ShellJob) {
    if (!job.closed || job.childClosed) return;
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        job.closed,
        new Promise<void>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(_t('main.service.shell.stopRetry'))), 10000);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async cleanup(job: ShellJob) {
    if (job.location === 'vm') {
      if (job.instance?.state === 'ready' && job.directory)
        await job.instance
          .exec(`rm -rf -- ${shellQuote(job.directory)}`, { timeoutMs: 10000 })
          .catch(() => {});
    } else if (job.directory) {
      await this.waitForHostClose(job);
      await fs.promises.rm(job.directory, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
    }
  }
  async dispose() {
    this.disposed = true;
    await Promise.allSettled(
      [...this.jobs.values()].map(async (job) => {
        await this.stop(job);
        await this.cleanup(job);
      }),
    );
    this.jobs.clear();
  }
  async releaseOwner(owner: string) {
    this.closedOwners.add(owner);
    await Promise.allSettled(
      [...this.jobs.values()]
        .filter((job) => job.owner === owner)
        .map(async (job) => {
          await this.stop(job);
          await this.cleanup(job);
          this.jobs.delete(job.id);
        }),
    );
  }
}
export { ShellJobs };
