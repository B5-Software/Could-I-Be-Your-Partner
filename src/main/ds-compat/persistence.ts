/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const path = require('node:path') as typeof import('node:path');
const { createHash, randomUUID } = require('node:crypto') as typeof import('node:crypto');
const {
  SessionPersistence,
  materializeCreateHeader,
  materializeAppendBatch,
  assertContiguous,
  validateStoredEvents,
} = require('@deepseek-ai/dsh-session-persistence');
const {
  SessionPersistenceNotFoundError,
  SessionAlreadyExistsError,
  SessionAlreadyOwnedError,
  SessionReadOnlyError,
  SessionHandleClosedError,
} = require('@deepseek-ai/dsh-session-persistence');
interface StoredEvent {
  [key: string]: unknown;
}
interface StoredHeader {
  id: string;
  [key: string]: unknown;
}
interface StoredDocument {
  header: StoredHeader;
  events: StoredEvent[];
  inheritedEventCount?: number;
  [key: string]: unknown;
}
interface ReadResult {
  events: StoredEvent[];
  eventState: 'detached';
}
interface SignalOptions {
  signal?: AbortSignal;
}
interface CreateOptions extends SignalOptions {
  inheritedEventCount?: number;
}
interface ReadOptions extends SignalOptions {
  [key: string]: unknown;
}
interface SessionHandle {
  id: string;
  header: StoredHeader;
  access: string;
  inheritedEventCount: number;
  read(offset?: number, length?: number, options?: ReadOptions): Promise<ReadResult>;
  append(events: StoredEvent[], options?: SignalOptions): Promise<void>;
  flush(options?: SignalOptions): Promise<void>;
  close(): Promise<void>;
  [Symbol.asyncDispose](): Promise<void>;
}
interface SessionStat {
  header: StoredHeader;
  eventCount: number;
  revision: string;
}
interface PersistenceContext {
  effect(callback: () => () => Promise<unknown>): unknown;
}
function error(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}
class CibypPersistence extends SessionPersistence {
  declare root: string;
  declare writers: Map<string, SessionHandle>;
  declare locks: Map<string, Promise<unknown>>;
  constructor(ctx: PersistenceContext, options: { dataDir: string }) {
    super(ctx);
    this.root = path.join(options.dataDir, 'plugin-session-journals');
    this.writers = new Map();
    this.locks = new Map();
    ctx.effect(() => async () => {
      await this.flush();
      await Promise.all([...this.writers.values()].map((handle) => handle.close()));
    });
  }
  file(id: unknown) {
    return path.join(this.root, createHash('sha256').update(String(id)).digest('hex') + '.json');
  }
  async document(id: string): Promise<StoredDocument> {
    try {
      const document = JSON.parse(await fs.readFile(this.file(id), 'utf8')) as StoredDocument;
      validateStoredEvents(document.header, document.events);
      return document;
    } catch (e) {
      if ((e as { code?: unknown }).code === 'ENOENT')
        throw Object.assign(new SessionPersistenceNotFoundError(id), { code: 'SESSION_NOT_FOUND' });
      throw e;
    }
  }
  locked<T>(id: string, run: () => Promise<T> | T): Promise<T> {
    const task = (this.locks.get(id) || Promise.resolve()).then(run, run);
    this.locks.set(id, task);
    task
      .finally(() => {
        if (this.locks.get(id) === task) this.locks.delete(id);
      })
      .catch(() => {});
    return task;
  }
  async write(document: StoredDocument) {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    const file = this.file(document.header.id),
      temporary = file + '.' + randomUUID() + '.tmp';
    try {
      const handle = await fs.open(temporary, 'wx', 0o600);
      try {
        await handle.writeFile(JSON.stringify(document));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true });
    }
  }
  create(header: unknown, options: CreateOptions = {}) {
    options.signal?.throwIfAborted();
    const meta = materializeCreateHeader(header) as StoredHeader;
    return this.locked(meta.id, async () => {
      if (await this.stat(meta.id))
        throw Object.assign(new SessionAlreadyExistsError(meta.id), {
          code: 'SESSION_ALREADY_EXISTS',
        });
      const inheritedEventCount = options.inheritedEventCount || 0;
      if (
        !Number.isSafeInteger(inheritedEventCount) ||
        inheritedEventCount < 0 ||
        (!meta.isSeeded && inheritedEventCount)
      )
        throw new TypeError('Invalid inherited event count');
      options.signal?.throwIfAborted();
      await this.write({ header: meta, events: [], inheritedEventCount });
      return this.handle(meta, 'write', inheritedEventCount);
    });
  }
  open(id: string, access: string, options: SignalOptions = {}) {
    options.signal?.throwIfAborted();
    if (!['read', 'write'].includes(access)) throw new TypeError('Invalid session access');
    return this.locked(id, async () => {
      const doc = await this.document(id);
      options.signal?.throwIfAborted();
      return this.handle(doc.header, access, doc.inheritedEventCount || 0);
    });
  }
  handle(header: StoredHeader, access: string, inheritedEventCount: number): SessionHandle {
    const id = header.id,
      service = this;
    let closed = false,
      closing: Promise<void> | undefined;
    if (access === 'write' && this.writers.has(id))
      throw Object.assign(new SessionAlreadyOwnedError(id), { code: 'SESSION_ALREADY_OWNED' });
    const check = (writing: boolean, signal?: AbortSignal) => {
      if (closed)
        throw Object.assign(new SessionHandleClosedError(id, 'operation'), {
          code: 'SESSION_HANDLE_CLOSED',
        });
      if (writing && access !== 'write')
        throw Object.assign(new SessionReadOnlyError(id, 'operation'), {
          code: 'SESSION_READ_ONLY',
        });
      signal?.throwIfAborted();
    };
    const handle: SessionHandle = {
      id,
      header,
      access,
      inheritedEventCount,
      async read(offset = 0, length, options = {}) {
        check(false, options.signal);
        if (
          !Number.isSafeInteger(offset) ||
          offset < 0 ||
          (length !== undefined && (!Number.isSafeInteger(length) || length < 0))
        )
          throw new TypeError('Invalid session read range');
        const document = await service.document(id);
        return {
          events: document.events.slice(offset, length === undefined ? undefined : offset + length),
          eventState: 'detached',
        };
      },
      append(events, options = {}) {
        check(true, options.signal);
        const batch = materializeAppendBatch(events) as StoredEvent[];
        return service.locked(id, async () => {
          check(true, options.signal);
          const doc = await service.document(id);
          assertContiguous(id, batch, doc.events.length);
          const combined = [...doc.events, ...batch];
          validateStoredEvents(header, combined);
          await service.write({ ...doc, events: combined });
        });
      },
      async flush(options = {}) {
        check(true, options.signal);
        await service.locks.get(id);
      },
      close() {
        return (closing ||= (async () => {
          if (access === 'write') await handle.flush();
          closed = true;
          if (service.writers.get(id) === handle) service.writers.delete(id);
        })());
      },
      [Symbol.asyncDispose]() {
        return handle.close();
      },
    };
    if (access === 'write') this.writers.set(id, handle);
    return handle;
  }
  async flush() {
    await Promise.all([...this.writers.values()].map((handle) => handle.flush()));
  }
  async stat(id: string, options: SignalOptions = {}): Promise<SessionStat | undefined> {
    options.signal?.throwIfAborted();
    try {
      const doc = await this.document(id);
      return {
        header: doc.header,
        eventCount: doc.events.length,
        revision: createHash('sha256').update(JSON.stringify(doc)).digest('hex'),
      };
    } catch (e) {
      if ((e as { code?: unknown }).code === 'SESSION_NOT_FOUND') return undefined;
      throw e;
    }
  }
  async list(options: SignalOptions = {}) {
    options.signal?.throwIfAborted();
    let names: string[];
    try {
      names = await fs.readdir(this.root);
    } catch (e) {
      if ((e as { code?: unknown }).code === 'ENOENT') return [];
      throw e;
    }
    const result: Array<SessionStat | undefined> = [];
    for (const name of names.filter((name) => /^[a-f0-9]{64}\.json$/.test(name))) {
      options.signal?.throwIfAborted();
      const doc = JSON.parse(await fs.readFile(path.join(this.root, name), 'utf8')) as {
        header: StoredHeader;
      };
      result.push(await this.stat(doc.header.id, options));
    }
    return result;
  }
}
export = { CibypPersistence };
