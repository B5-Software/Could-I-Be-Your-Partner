/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs'),
  path = require('node:path') as typeof import('node:path'),
  { createHash } = require('node:crypto') as typeof import('node:crypto');
const { MAX_FILE, MAX_LINE, fail, identity, write, read, lines, page, digest } =
  require('./event-files') as typeof import('./event-files');
const { nativeSourceKey } = require('./native-markets') as {
  nativeSourceKey(product: string, venue?: string): string;
};
interface RecordingInstrument {
  id: string;
  [key: string]: unknown;
}
interface RecordingValue {
  version: number;
  recordingId: string;
  owner: string;
  name: string;
  product: string;
  venue: string;
  instrument: RecordingInstrument;
  assumptions: unknown;
  captureEngineSha256: unknown;
  createdAt: number;
  status: string;
  events: number;
  bytes: number;
  sha256: string | null;
  errors: number;
  timing: string;
  error: string | null;
  lastWallNs?: string;
  lastMonoNs?: string;
  endedAt?: number;
  endedMonoNs?: string;
  endedWallNs?: string;
  manifestHash?: string;
  [key: string]: unknown;
}
interface RecordingEventRow {
  sequence: number;
  wall_ns: string;
  mono_ns: string;
  method: string;
  params?: { instrument?: unknown; id?: unknown; [key: string]: unknown } | null;
  [key: string]: unknown;
}
interface ActiveRecording {
  value: RecordingValue;
  stream: import('node:fs').WriteStream;
  hash: ReturnType<typeof createHash>;
  origin: bigint;
  unsubscribe: (() => unknown) | null;
}
interface NativeSourceEntry {
  instrument?: RecordingInstrument;
  assumptions?: unknown;
  source: {
    desired?: boolean;
    captureSnapshot(callback: (seed: unknown) => unknown): unknown;
  };
  [key: string]: unknown;
}
interface RecordingFeedParams {
  instrument?: unknown;
  id?: unknown;
  [key: string]: unknown;
}
interface EventRecordingsService {
  directory: string;
  publish(event: Record<string, unknown>): unknown;
  workspace(id: string): unknown;
  nativeMarkets: { sources: Map<string, NativeSourceEntry> };
  native: {
    inspect(): { sha256: unknown };
    onFeed(listener: (method: string, params: RecordingFeedParams) => void): () => unknown;
  };
  [key: string]: unknown;
}
interface RecordingRequest {
  id: string;
  recordingId: string;
  operationId?: unknown;
  venue?: string;
  product: string;
  name?: unknown;
  offset?: number;
  limit?: number;
  [key: string]: unknown;
}
class EventRecordings {
  declare service: EventRecordingsService;
  declare directory: string;
  declare active: Map<string, ActiveRecording>;
  declare failedRecords: Map<string, RecordingValue>;
  declare queue: Promise<unknown>;
  constructor(service: EventRecordingsService) {
    this.service = service;
    this.directory = path.join(service.directory, 'recordings');
    this.active = new Map();
    this.failedRecords = new Map();
    this.queue = Promise.resolve();
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    for (const item of this.listAll())
      if (item.status === 'recording')
        this.persist({ ...item, status: 'interrupted', error: 'RECORDING_INTERRUPTED' });
  }
  folder(id: string): string {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) fail('RECORDING_ID_INVALID');
    return path.join(this.directory, id);
  }
  persist(value: RecordingValue): RecordingValue {
    write(path.join(this.folder(value.recordingId), 'manifest.json'), value);
    return value;
  }
  listAll(): RecordingValue[] {
    return fs
      .readdirSync(this.directory)
      .filter((id) => /^[a-f0-9]{64}$/.test(id))
      .map((id) => read(path.join(this.folder(id), 'manifest.json')) as RecordingValue);
  }
  get(id: string, owner: string): RecordingValue {
    const value =
      this.active.get(id)?.value ||
      this.failedRecords.get(id) ||
      (read(path.join(this.folder(id), 'manifest.json')) as RecordingValue);
    if (value.owner !== owner) fail('RECORDING_SCOPE_MISMATCH');
    return structuredClone(value);
  }
  changed(value: RecordingValue): void {
    try {
      this.service.publish({ type: 'quant-recordings-changed', id: value.owner });
    } catch {}
  }
  request(action: string, input: RecordingRequest): unknown {
    this.service.workspace(input.id);
    if (action === 'list')
      return page(
        this.listAll()
          .filter((v) => v.owner === input.id)
          .map(
            (v) =>
              this.active.get(v.recordingId)?.value || this.failedRecords.get(v.recordingId) || v,
          )
          .sort((a, b) => b.createdAt - a.createdAt),
        input,
      );
    if (action === 'get') return this.get(input.recordingId, input.id);
    if (action === 'events') return this.events(input);
    if (!['start', 'stop'].includes(action)) fail('UNKNOWN_RECORDING_ACTION');
    const task = this.queue.then(() => (action === 'start' ? this.start(input) : this.stop(input)));
    this.queue = task.catch(() => {});
    return task;
  }
  async start(input: RecordingRequest): Promise<unknown> {
    const venue = input.venue ?? 'coinbase';
    const key = nativeSourceKey(input.product, venue);
    const recordingId = identity(input.id, input.operationId),
      folder = this.folder(recordingId),
      file = path.join(folder, 'manifest.json');
    if (fs.existsSync(file)) {
      const old = this.get(recordingId, input.id);
      if (
        old.product !== input.product ||
        (old.venue ?? 'coinbase') !== venue ||
        (input.name && old.name !== String(input.name).trim())
      )
        fail('RECORDING_OPERATION_CONFLICT');
      return old;
    }
    if (this.active.size >= 4) fail('RECORDING_LIMIT');
    const entry = this.service.nativeMarkets.sources.get(key);
    if (!entry?.instrument || !entry.source.desired) fail('SOURCE_NOT_READY');
    const name = String(input.name || input.product).trim();
    if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name))
      fail('RECORDING_NAME_INVALID');
    return entry!.source.captureSnapshot((seed) => {
      const value: RecordingValue = {
        version: 1,
        recordingId,
        owner: input.id,
        name,
        product: input.product,
        venue,
        instrument: entry!.instrument!,
        assumptions: entry!.assumptions,
        captureEngineSha256: this.service.native.inspect().sha256,
        createdAt: Date.now(),
        status: 'recording',
        events: 0,
        bytes: 0,
        sha256: null,
        errors: 0,
        timing: 'host-adapter-input',
        error: null,
      };
      this.persist(value);
      const stream = fs.createWriteStream(path.join(folder, 'events.jsonl'), {
        flags: 'wx',
        mode: 0o600,
        highWaterMark: 1024 * 1024,
      });
      const item: ActiveRecording = {
        value,
        stream,
        hash: createHash('sha256'),
        origin: process.hrtime.bigint(),
        unsubscribe: null,
      };
      this.active.set(recordingId, item);
      stream.on('error', () => this.failed(item, 'RECORDING_WRITE_FAILED'));
      item.unsubscribe = this.service.native.onFeed((method, params) => {
        if ((params.instrument || params.id) === entry!.instrument!.id)
          this.append(item, method, params);
      });
      this.append(item, 'market.snapshot', seed);
      this.changed(value);
      return structuredClone(value);
    });
  }
  append(item: ActiveRecording, method: string, params: unknown): void {
    if (item.value.status !== 'recording') return;
    try {
      const mono = (process.hrtime.bigint() - item.origin).toString(),
        wall = (BigInt(Date.now()) * 1000000n).toString();
      const row = {
        sequence: item.value.events,
        wall_ns: wall,
        mono_ns: item.value.events === 0 ? '0' : mono,
        method,
        params,
      };
      const bytes = Buffer.from((JSON.stringify(row) as string) + '\n');
      if (
        bytes.length > MAX_LINE ||
        item.value.bytes + bytes.length > MAX_FILE ||
        item.stream.writableLength + bytes.length > 4 * MAX_LINE ||
        BigInt(mono) > 86400000000000n
      )
        return this.failed(item, 'RECORDING_QUOTA_OR_BACKPRESSURE');
      item.stream.write(bytes);
      item.hash.update(bytes);
      item.value.events++;
      item.value.bytes += bytes.length;
      item.value.lastWallNs = wall;
      item.value.lastMonoNs = row.mono_ns;
    } catch {
      this.failed(item, 'RECORDING_WRITE_FAILED');
    }
  }
  failed(item: ActiveRecording, error: string): void {
    if (item.value.status !== 'recording') return;
    item.value.status = 'failed';
    item.value.error = error;
    item.unsubscribe?.();
    item.stream.destroy();
    this.active.delete(item.value.recordingId);
    this.failedRecords.set(item.value.recordingId, item.value);
    if (this.failedRecords.size > 64)
      this.failedRecords.delete(this.failedRecords.keys().next().value!);
    try {
      this.persist(item.value);
    } catch {}
    this.changed(item.value);
  }
  async stop(input: RecordingRequest): Promise<RecordingValue> {
    const value = this.get(input.recordingId, input.id),
      item = this.active.get(input.recordingId);
    if (!item) return value;
    item.unsubscribe?.();
    const endedAt = Date.now(),
      endedMonoNs = (process.hrtime.bigint() - item.origin).toString(),
      endedWallNs = (BigInt(endedAt) * 1000000n).toString();
    try {
      await new Promise<void>((resolve, reject) => {
        item.stream.once('close', resolve);
        item.stream.once('error', reject);
        item.stream.end();
      });
      if (item.value.status !== 'recording') return this.get(input.recordingId, input.id);
      const fd = await fs.promises.open(
        path.join(this.folder(value.recordingId), 'events.jsonl'),
        'r+',
      );
      try {
        await fd.sync();
      } finally {
        await fd.close();
      }
      const complete: RecordingValue = {
        ...item.value,
        status: 'complete',
        endedAt,
        endedMonoNs,
        endedWallNs,
        sha256: item.hash.digest('hex'),
      };
      complete.manifestHash = digest(complete);
      this.persist(complete);
      item.value = complete;
      this.active.delete(value.recordingId);
      this.changed(item.value);
      return structuredClone(item.value);
    } catch {
      this.failed(item, 'RECORDING_WRITE_FAILED');
      return this.get(input.recordingId, input.id);
    }
  }
  async verify(id: string, owner: string): Promise<RecordingValue> {
    const value = this.get(id, owner);
    if (value.status !== 'complete' || value.version !== 1) fail('RECORDING_NOT_COMPLETE');
    const { manifestHash, ...metadata } = value;
    if (manifestHash !== digest(metadata)) fail('RECORDING_MANIFEST_HASH_MISMATCH');
    let count = 0,
      size = 0,
      last = -1n;
    const hash = createHash('sha256');
    for await (const bytes of lines(path.join(this.folder(id), 'events.jsonl'))) {
      hash.update(bytes);
      size += bytes.length;
      const row = JSON.parse(bytes as unknown as string) as RecordingEventRow,
        mono = BigInt(row.mono_ns);
      if (
        row.sequence !== count ||
        mono < last ||
        mono > 86400000000000n ||
        !/^\d{1,39}$/.test(row.wall_ns) ||
        !/^\d{1,20}$/.test(row.mono_ns) ||
        !['market.snapshot', 'market.delta', 'market.trade', 'market.invalidate'].includes(
          row.method,
        ) ||
        (row.params?.instrument || row.params?.id) !== value.instrument.id ||
        (count === 0 && (row.method !== 'market.snapshot' || mono !== 0n))
      )
        fail('RECORDING_EVENT_INVALID');
      last = mono;
      count++;
    }
    if (
      !count ||
      count !== value.events ||
      size !== value.bytes ||
      hash.digest('hex') !== value.sha256
    )
      fail('RECORDING_HASH_MISMATCH');
    if (
      value.endedMonoNs &&
      (!/^\d{1,20}$/.test(value.endedMonoNs) ||
        BigInt(value.endedMonoNs) < last ||
        BigInt(value.endedMonoNs) > 86400000000000n)
    )
      fail('RECORDING_EVENT_INVALID');
    return value;
  }
  async events(input: RecordingRequest) {
    const value = await this.verify(input.recordingId, input.id);
    page([], input);
    const offset = input.offset ?? 0,
      limit = input.limit ?? 20,
      items: RecordingEventRow[] = [];
    let count = 0;
    for await (const bytes of lines(path.join(this.folder(input.recordingId), 'events.jsonl'))) {
      if (count++ >= offset)
        items.push(JSON.parse(bytes as unknown as string) as RecordingEventRow);
      if (items.length === limit) break;
    }
    return {
      items,
      total: value.events,
      next: offset + limit < value.events ? offset + limit : null,
    };
  }
  dispose(): void {
    for (const item of [...this.active.values()]) this.failed(item, 'RECORDING_INTERRUPTED');
  }
}

export { EventRecordings };
