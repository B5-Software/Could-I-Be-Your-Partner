/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const path = require('node:path') as typeof import('node:path');
const fs = require('node:fs') as typeof import('node:fs');
const { spawn } = require('node:child_process') as typeof import('node:child_process');

// Only these capabilities cross the private parent/child IPC pipe. The VM and
// all settings remain owned by the running TUI, never a second App instance.
const REQUEST_CHANNELS = new Set([
  'theme:get',
  'vm:graphicsStatus',
  'vm:graphicsStart',
  'vm:graphicsStop',
  'vm:graphicsChromium',
]);
const EVENT_CHANNELS = ['theme:apply', 'vm:graphics-log', 'vm:graphics-progress'];

function resolveElectronExecutable(): string {
  if (process.env.CIBYP_ELECTRON_EXECUTABLE) return process.env.CIBYP_ELECTRON_EXECUTABLE;
  if (process.versions.electron) return process.execPath;
  // Requiring "electron" here would return the Node runtime's Electron shim.
  // Resolve its installed executable without executing the auto-downloader.
  const directory = path.dirname(require.resolve('electron/package.json'));
  const executable = fs.readFileSync(path.join(directory, 'path.txt'), 'utf8').trim();
  const target = path.join(
    process.env.ELECTRON_OVERRIDE_DIST_PATH || path.join(directory, 'dist'),
    executable,
  );
  if (!fs.existsSync(target)) throw new Error('Electron desktop runtime is not installed');
  return target;
}

interface VmDesktopCompanionOptions {
  invoke: (channel: string, ...args: unknown[]) => unknown;
  subscribe: (channel: string, listener: (payload: unknown) => void) => () => void;
  spawnProcess?: typeof spawn;
  executable?: string;
  entryPath?: string;
  timeoutMs?: number;
}

interface ChildMessage {
  type?: string;
  id?: number;
  channel?: string;
  args?: unknown[];
  error?: string;
  result?: unknown;
  payload?: unknown;
  [key: string]: unknown;
}

class VmDesktopCompanion {
  declare invoke: (channel: string, ...args: unknown[]) => unknown;
  declare subscribe: (channel: string, listener: (payload: unknown) => void) => () => void;
  declare spawnProcess: typeof spawn;
  declare executable: string | undefined;
  declare entryPath: string;
  declare timeoutMs: number;
  declare opening: Promise<{ ok: true }> | null | undefined;
  declare child: import('node:child_process').ChildProcess | null | undefined;

  constructor({
    invoke,
    subscribe,
    spawnProcess = spawn,
    executable,
    entryPath,
    timeoutMs = 30000,
  }: VmDesktopCompanionOptions) {
    this.invoke = invoke;
    this.subscribe = subscribe;
    this.spawnProcess = spawnProcess;
    this.executable = executable;
    this.entryPath = entryPath || path.join(__dirname, 'vm-desktop-bootstrap.cjs');
    this.timeoutMs = timeoutMs;
  }

  open(theme: unknown, systemDark: unknown): Promise<{ ok: true }> {
    if (this.opening) return this.opening;
    if (this.child?.connected) {
      this._send(this.child, { type: 'focus' });
      return Promise.resolve({ ok: true });
    }
    const environment = { ...process.env };
    delete environment.ELECTRON_RUN_AS_NODE;
    const child = this.spawnProcess(
      this.executable || resolveElectronExecutable(),
      process.env.CIBYP_PACKAGED_RESOURCES ? ['--cibyp-vm-desktop'] : [this.entryPath],
      {
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        windowsHide: true,
        env: environment,
      },
    );
    this.child = child;
    child.stdout?.on('data', (data: unknown) => console.log('[vm-desktop]', String(data).trim()));
    child.stderr?.on('data', (data: unknown) => console.error('[vm-desktop]', String(data).trim()));
    const disposers = EVENT_CHANNELS.map((channel) =>
      this.subscribe(channel, (payload) => this._send(child, { type: 'event', channel, payload })),
    );
    this.opening = new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        child.kill();
        finish(new Error('VM desktop window startup timed out'));
      }, this.timeoutMs);
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.opening = null;
        if (error) reject(error);
        else resolve({ ok: true });
      };
      child.on('message', async (message: unknown) => {
        if (!message || typeof message !== 'object') return;
        const data = message as ChildMessage;
        if (data.type === 'ready') {
          finish();
          return;
        }
        if (data.type === 'failed') {
          finish(new Error(data.error || 'VM desktop startup failed'));
          child.kill();
          return;
        }
        if (data.type !== 'request' || !Number.isSafeInteger(data.id)) return;
        try {
          if (!REQUEST_CHANNELS.has(data.channel as string) || !Array.isArray(data.args))
            throw new Error('Unsupported desktop request');
          const result = await this.invoke(data.channel as string, ...data.args);
          this._send(child, { type: 'response', id: data.id, result });
        } catch (error) {
          this._send(child, {
            type: 'response',
            id: data.id,
            error: (error as Error).message,
          });
        }
      });
      const closed = (error: unknown) => {
        for (const dispose of disposers) dispose();
        if (this.child === child) this.child = null;
        finish(error instanceof Error ? error : new Error('VM desktop window closed'));
      };
      child.once('error', closed);
      child.once('exit', closed);
      this._send(child, { type: 'init', theme, systemDark });
    });
    return this.opening!;
  }

  _send(child: import('node:child_process').ChildProcess, message: Record<string, unknown>): void {
    if (!child.connected) return;
    child.send(message, (error) => {
      if (error) console.warn('[vm-desktop] IPC delivery failed:', error.message);
    });
  }

  dispose(): void {
    const child = this.child;
    if (!child) return;
    this._send(child, { type: 'shutdown' });
    const timer = setTimeout(() => {
      if (this.child === child) child.kill();
    }, 2000);
    timer.unref();
  }
}

export = { VmDesktopCompanion, REQUEST_CHANNELS, EVENT_CHANNELS };
