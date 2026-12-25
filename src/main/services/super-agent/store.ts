/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs: typeof import('node:fs') = require('node:fs'),
  path: typeof import('node:path') = require('node:path');
const { randomUUID, createHash } = require('node:crypto') as typeof import('node:crypto');

interface SuperEvent {
  id: string;
  operationId?: string;
  fingerprint?: string;
  threadId?: string;
  scope?: string;
  mode?: string;
  workspacePath?: string;
  hostWorkspacePath?: string;
  text?: string;
  source?: string;
  observation?: boolean;
  at?: number;
  status: string;
  taskId?: string | null;
  reason?: string;
  [key: string]: unknown;
}

interface SuperTask {
  id: string;
  title?: string;
  scope?: string;
  mode?: string;
  observation?: boolean;
  status: string;
  inputIds: string[];
  threadIds?: string[];
  generation: number;
  attempts: number;
  tokens: number;
  consumed?: number;
  createdAt?: number;
  updatedAt?: number;
  lastProgress?: number;
  summary?: string;
  evidence?: string[];
  workerKey?: string;
  conversationId?: string;
  workspacePath?: string;
  hostWorkspacePath?: string;
  pendingReport?: SuperReport | null;
  reason?: string;
  wakeAt?: number;
  reviewedAt?: number;
  watchdogNote?: string;
  activeTool?: string;
  lastTool?: string;
  lastToolName?: string;
  repeated?: number;
  progress?: Array<{ at: number; tool: string; repeated: number; [key: string]: unknown }>;
  [key: string]: unknown;
}

interface SuperReport {
  status: string;
  summary: string;
  evidence: string[];
  wakeAt: number;
  [key: string]: unknown;
}

interface SuperDelivery {
  id: string;
  taskId: string;
  generation: number;
  summary: string;
  status: string;
  at: number;
  read: boolean;
  [key: string]: unknown;
}

interface SuperState {
  version: number;
  revision: number;
  paused: boolean;
  events: SuperEvent[];
  tasks: SuperTask[];
  deliveries: SuperDelivery[];
  [key: string]: unknown;
}

const clone = <T>(v: T): T => structuredClone(v);
const digest = (v: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(v) as string)
    .digest('hex');
const STATES: string[] = [
  'queued',
  'running',
  'waiting',
  'needs_attention',
  'completed',
  'stopped',
];
class SuperStore {
  declare file: string;
  declare state: SuperState;
  declare lockFile: string;
  declare token: string;
  declare closed: boolean;
  declare error: boolean;

  constructor(directory: string) {
    this.file = path.join(directory, 'state.json');
    this.state = { version: 1, revision: 0, paused: false, events: [], tasks: [], deliveries: [] };
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    this.lockFile = path.join(directory, 'owner.lock');
    this.token = randomUUID();
    this.acquire();
    try {
      if (fs.existsSync(this.file)) {
        if (fs.statSync(this.file).size > 32 * 1024 * 1024) throw Error('SUPER_STORAGE_LIMIT');
        const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as {
          state: SuperState;
          checksum: string;
        };
        if (digest(saved.state) !== saved.checksum) throw Error('SUPER_STORAGE_INVALID');
        this.validate(saved.state);
        this.state = saved.state;
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }
  acquire(): void {
    for (let i = 0; i < 2; i++) {
      try {
        const fd = fs.openSync(this.lockFile, 'wx', 0o600);
        try {
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token: this.token }));
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        const raw = fs.readFileSync(this.lockFile, 'utf8'),
          owner = JSON.parse(raw) as { pid: number; token: unknown };
        if (!Number.isInteger(owner.pid) || owner.pid < 1 || typeof owner.token !== 'string')
          throw Error('SUPER_STORAGE_LOCKED');
        try {
          process.kill(owner.pid, 0);
          throw Error('SUPER_STORAGE_LOCKED');
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw Error('SUPER_STORAGE_LOCKED');
        }
        if (fs.readFileSync(this.lockFile, 'utf8') !== raw) throw Error('SUPER_STORAGE_LOCKED');
        fs.unlinkSync(this.lockFile);
      }
    }
    throw Error('SUPER_STORAGE_LOCKED');
  }
  validate(s: SuperState | null | undefined): void {
    if (
      !s ||
      s.version !== 1 ||
      !Number.isSafeInteger(s.revision) ||
      typeof s.paused !== 'boolean' ||
      !Array.isArray(s.tasks) ||
      !Array.isArray(s.events) ||
      !Array.isArray(s.deliveries) ||
      s.tasks.length > 1000 ||
      s.events.length > 10000 ||
      s.deliveries.length > 10000
    )
      throw Error('SUPER_STORAGE_INVALID');
    for (const rows of [s.tasks, s.events, s.deliveries])
      if (
        new Set(rows.map((r) => r.id)).size !== rows.length ||
        rows.some((r) => typeof r.id !== 'string')
      )
        throw Error('SUPER_STORAGE_INVALID');
    for (const t of s.tasks)
      if (
        !STATES.includes(t.status) ||
        !Array.isArray(t.inputIds) ||
        !Number.isSafeInteger(t.generation) ||
        !Number.isSafeInteger(t.attempts) ||
        !Number.isFinite(t.tokens) ||
        typeof t.scope !== 'string'
      )
        throw Error('SUPER_STORAGE_INVALID');
    for (const e of s.events)
      if (
        !['pending', 'routing', 'assigned', 'ignored', 'needs_attention'].includes(e.status) ||
        typeof e.text !== 'string' ||
        typeof e.threadId !== 'string' ||
        (e.taskId && !s.tasks.some((t) => t.id === e.taskId))
      )
        throw Error('SUPER_STORAGE_INVALID');
    for (const t of s.tasks)
      if (t.inputIds.some((id) => !s.events.some((e) => e.id === id && e.taskId === t.id)))
        throw Error('SUPER_STORAGE_INVALID');
  }
  change<T>(fn: (state: SuperState) => T): T {
    if (this.closed || this.error) throw Error('SUPER_STORAGE_UNAVAILABLE');
    const next = clone(this.state),
      result = fn(next);
    next.revision++;
    this.validate(next);
    const text = JSON.stringify({ state: next, checksum: digest(next) }) as string;
    if (Buffer.byteLength(text) > 32 * 1024 * 1024) throw Error('SUPER_STORAGE_LIMIT');
    const temporary = this.file + '.' + randomUUID() + '.tmp';
    try {
      const fd = fs.openSync(temporary, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, text);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temporary, this.file);
      if (process.platform !== 'win32') {
        const dir = fs.openSync(path.dirname(this.file), 'r');
        try {
          fs.fsyncSync(dir);
        } finally {
          fs.closeSync(dir);
        }
      }
      this.state = next;
      return clone(result);
    } catch (error) {
      this.error = true;
      throw error;
    } finally {
      if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    }
  }
  close(): void {
    this.closed = true;
    try {
      if (
        (JSON.parse(fs.readFileSync(this.lockFile, 'utf8')) as { token?: string }).token ===
        this.token
      )
        fs.unlinkSync(this.lockFile);
    } catch {
      /* never delete another owner's lock */
    }
  }
}
export = { SuperStore, STATES, digest };
