/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs: typeof import('node:fs') = require('node:fs');
const fsp: typeof import('node:fs/promises') = require('node:fs/promises');
const path: typeof import('node:path') = require('node:path');
const { pathToFileURL }: typeof import('node:url') = require('node:url');
const { randomUUID }: typeof import('node:crypto') = require('node:crypto');
const { FileSystem, FsError } = require('@deepseek-ai/dsh-fs');
const { currentExecution } = require('./execution-context');
const { TextDecoder }: typeof import('node:util') = require('node:util');
const sandboxRunner = require('../sandbox-runner');

interface BigIntStatsLike {
  dev: bigint | number;
  ino: bigint | number;
  size: bigint | number;
  mtimeNs: bigint | number;
  ctimeNs: bigint | number;
  mtimeMs: bigint | number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

interface FsInfo {
  version: string;
  type: string;
  size: number;
  isFile: boolean;
  isDirectory: boolean;
  mtimeMs: number;
}

interface ResolveOptions {
  signal?: AbortSignal;
  cwd?: string;
  [key: string]: unknown;
}

interface ResolvedPath {
  targetKey: string;
  displayPath: string;
}

interface GuardExpected {
  kind?: string;
  version?: string;
  [key: string]: unknown;
}

interface EditRequest {
  oldString: string;
  newString: string;
  replaceAll?: boolean;
  [key: string]: unknown;
}

interface ByteRange {
  offset?: number;
  length?: number;
  [key: string]: unknown;
}

interface FileSystemOptions {
  cwd?: string;
  authorizeWrite?: (target: unknown, policy: unknown, exec: unknown) => unknown;
  getSettings?: () => unknown;
  [key: string]: unknown;
}

function aborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new FsError('Operation aborted', 'FS_ABORTED');
}
function filePath(target: unknown): string {
  const value =
    typeof target === 'string'
      ? target
      : (target as { targetKey?: string } | null | undefined)?.targetKey;
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0'))
    throw new FsError('Invalid filesystem target', 'FS_NOT_FOUND');
  return value;
}
function version(st: BigIntStatsLike): string {
  return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
}
function info(st: BigIntStatsLike, noFollow = false): FsInfo {
  return {
    version: version(st),
    type:
      noFollow && st.isSymbolicLink()
        ? 'symlink'
        : st.isFile()
          ? 'file'
          : st.isDirectory()
            ? 'directory'
            : 'other',
    size: Number(st.size),
    isFile: st.isFile(),
    isDirectory: st.isDirectory(),
    mtimeMs: Number(st.mtimeMs),
  };
}
function text(bytes: Uint8Array): string {
  try {
    const value = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (value.includes('\0')) throw Error('binary');
    return value;
  } catch {
    throw new FsError('File is binary or is not valid UTF-8 text', 'FS_NOT_TEXT');
  }
}
const normalize = (s: string): string => s.replace(/\r\n/g, '\n');
class CibypFileSystem extends FileSystem {
  constructor(ctx: unknown, options: FileSystemOptions = {}) {
    super(ctx);
    this.options = options;
    this.locks = new Map();
  }
  base(): string {
    return currentExecution().cwd || this.options.cwd || process.cwd();
  }
  get sandboxMode(): string {
    // Advertise the enforcing provider even when its current mode is permissive.
    // Native tools then retain a policy and can render FS_SANDBOX_DENIED after
    // a live setting change instead of assuming an unconstrained filesystem.
    return this.ctx.root.get('sandboxPolicy')?.defaultMode || 'danger-full-access';
  }
  async authorize(target: unknown, supplied?: unknown): Promise<void> {
    const exec = currentExecution();
    const settings = (await this.options.getSettings?.()) || {};
    const own = sandboxRunner.policyForCall(
      settings,
      exec.mode || exec.agent?.mode || 'chat',
      exec.cwd || this.options.cwd,
    );
    // A plugin may tighten a call's policy; it cannot weaken the application's policy.
    const policy = own.mode === 'danger-full-access' ? supplied || own : own;
    if (
      policy.mode === 'read-only' ||
      (policy.mode === 'workspace-write' &&
        (!policy.workspaceRoot || !this.contains(policy.workspaceRoot, target)))
    )
      throw new FsError(
        'CIBYP sandbox policy does not permit writing this target',
        'FS_SANDBOX_DENIED',
      );
    if (this.options.authorizeWrite) await this.options.authorizeWrite(target, policy, exec);
  }
  async resolve(input: unknown, opts: ResolveOptions = {}): Promise<ResolvedPath> {
    aborted(opts.signal);
    if (typeof input !== 'string' || !input.trim() || input.includes('\0'))
      throw new FsError('Path must be non-empty', 'FS_NOT_FOUND');
    const absolute = path.resolve(opts.cwd || this.base(), input);
    let current = absolute;
    const tail: string[] = [];
    // Canonicalize existing ancestors even when the requested child is absent.
    while (true) {
      try {
        current = await fsp.realpath(current);
        break;
      } catch (error) {
        const failure = error as { code?: string };
        if (
          !['ENOENT', 'ENOTDIR'].includes(failure.code as string) ||
          path.dirname(current) === current
        )
          throw error;
        tail.unshift(path.basename(current));
        current = path.dirname(current);
      }
    }
    aborted(opts.signal);
    return { targetKey: path.join(current, ...tail), displayPath: absolute };
  }
  processPath(target: unknown): string {
    return filePath(target);
  }
  processPathFromHostPath(input: string): string | undefined {
    return path.isAbsolute(input) ? path.resolve(input) : undefined;
  }
  fileUrl(target: unknown): string {
    return pathToFileURL(filePath(target)).href;
  }
  contains(parent: unknown, child: unknown): boolean {
    const rel = path.relative(filePath(parent), filePath(child));
    return !rel || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
  }
  async stat(target: unknown, signal?: AbortSignal): Promise<FsInfo | undefined> {
    aborted(signal);
    try {
      const st = await fsp.stat(filePath(target), { bigint: true });
      aborted(signal);
      return info(st);
    } catch (error) {
      const failure = error as { code?: string };
      if (failure.code === 'ENOENT' || failure.code === 'ENOTDIR') return undefined;
      throw error;
    }
  }
  async lstat(
    input: string,
    opts: ResolveOptions = {},
    signal?: AbortSignal,
  ): Promise<FsInfo | undefined> {
    aborted(signal);
    try {
      const st = await fsp.lstat(path.resolve(opts.cwd || this.base(), input), { bigint: true });
      aborted(signal);
      return info(st, true);
    } catch (error) {
      const failure = error as { code?: string };
      if (['ENOENT', 'ENOTDIR'].includes(failure.code as string)) return undefined;
      throw error;
    }
  }
  async regular(target: unknown, signal?: AbortSignal): Promise<FsInfo> {
    const meta = await this.stat(target, signal);
    if (!meta) throw new FsError('File does not exist', 'FS_NOT_FOUND');
    if (meta.type !== 'file')
      throw new FsError('Target is not a regular file', 'FS_NOT_REGULAR_FILE');
    return meta;
  }
  async readText(target: unknown, signal?: AbortSignal): Promise<string> {
    await this.regular(target, signal);
    const result = text(await fsp.readFile(filePath(target), { signal }));
    aborted(signal);
    return result;
  }
  async streamText(target: unknown, signal?: AbortSignal): Promise<AsyncGenerator<string>> {
    await this.regular(target, signal);
    return (async function* () {
      const stream = fs.createReadStream(filePath(target), { signal });
      const decoder = new TextDecoder('utf-8', { fatal: true });
      try {
        for await (const chunk of stream) {
          aborted(signal);
          const value = decoder.decode(chunk, { stream: true });
          if (value.includes('\0')) throw new FsError('File is binary', 'FS_NOT_TEXT');
          yield value;
        }
        const tail = decoder.decode();
        if (tail) yield tail;
      } catch (error) {
        if (error instanceof TypeError) throw new FsError('Invalid UTF-8 text', 'FS_NOT_TEXT');
        throw error;
      } finally {
        stream.destroy();
      }
    })();
  }
  async readBytes(
    target: unknown,
    signal: AbortSignal | undefined,
    maximum: number,
  ): Promise<Buffer> {
    if (!Number.isSafeInteger(maximum) || maximum < 0)
      throw new FsError('Invalid byte bound', 'FS_TOO_LARGE');
    const meta = await this.regular(target, signal);
    if (meta.size > maximum) throw new FsError('File exceeds byte limit', 'FS_TOO_LARGE');
    const handle = await fsp.open(filePath(target), 'r');
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of handle.createReadStream({ autoClose: false })) {
        aborted(signal);
        size += chunk.length;
        if (size > maximum) throw new FsError('File exceeds byte limit', 'FS_TOO_LARGE');
        chunks.push(chunk);
      }
      return Buffer.concat(chunks);
    } finally {
      await handle.close();
    }
  }
  async readByteRange(
    target: unknown,
    range: ByteRange | null | undefined,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    if (
      ![range?.offset, range?.length].every(
        (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0,
      )
    )
      throw new FsError('Invalid byte range', 'FS_IO_ERROR');
    await this.regular(target, signal);
    const handle = await fsp.open(filePath(target), 'r');
    try {
      const result = Buffer.alloc(range!.length!);
      let size = 0;
      while (size < result.length) {
        aborted(signal);
        const r = await handle.read(result, size, result.length - size, range!.offset! + size);
        if (!r.bytesRead) break;
        size += r.bytesRead;
      }
      return result.subarray(0, size);
    } finally {
      await handle.close();
    }
  }
  async listDir(target: unknown, signal?: AbortSignal) {
    aborted(signal);
    const names = (await fsp.readdir(filePath(target))).sort();
    const result: Array<{ name: string; target: ResolvedPath } & FsInfo> = [];
    for (const name of names) {
      aborted(signal);
      const child = await this.resolve(path.join(filePath(target), name));
      const meta = await this.stat(child, signal);
      if (meta) result.push({ name, target: child, ...meta });
    }
    return result;
  }
  async watch(
    target: unknown,
    changed: (...args: unknown[]) => void,
    signal?: AbortSignal,
  ): Promise<() => Promise<void>> {
    aborted(signal);
    const directory = (await this.stat(target, signal))?.type === 'directory';
    const observed = filePath(target);
    const watcher = fs.watch(directory ? observed : path.dirname(observed), (_, name) => {
      if (directory || !name || name.toString() === path.basename(observed)) changed();
    });
    watcher.on('error', changed);
    let closed = false;
    const close = async () => {
      if (closed) return;
      closed = true;
      watcher.close();
    };
    this.ctx.effect(() => close);
    return close;
  }
  async locked<T>(target: unknown, task: () => T | PromiseLike<T>): Promise<T> {
    const key = filePath(target),
      prev = this.locks.get(key) || Promise.resolve();
    const operation = prev.then(task, task);
    const tail = operation.then(
      () => {},
      () => {},
    );
    this.locks.set(key, tail);
    try {
      return await operation;
    } finally {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    }
  }
  async guard(
    target: unknown,
    expected: GuardExpected | null | undefined,
    signal?: AbortSignal,
  ): Promise<FsInfo | undefined> {
    const meta = await this.stat(target, signal);
    if (meta && meta.type !== 'file')
      throw new FsError('Target is not a regular file', 'FS_NOT_REGULAR_FILE');
    if (expected?.kind === 'createIfAbsent' && meta)
      throw new FsError('Target already exists', 'FS_NOT_OBSERVED');
    if (expected?.version && meta?.version !== expected.version)
      throw new FsError('File changed since it was observed', 'FS_STALE_VERSION');
    return meta;
  }
  async publish(
    target: unknown,
    content: string,
    signal?: AbortSignal,
    expected?: GuardExpected | null,
  ): Promise<void> {
    aborted(signal);
    const file = filePath(target);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const temporary = path.join(path.dirname(file), '.cibyp-write-' + randomUUID());
    const previous = await fsp.stat(file).catch((error: unknown) => {
      const failure = error as { code?: string };
      if (failure.code !== 'ENOENT') throw error;
      return null;
    });
    try {
      await fsp.writeFile(temporary, content, {
        encoding: 'utf8',
        mode: previous?.mode || 0o600,
        flag: 'wx',
        signal,
      });
      aborted(signal);
      await this.guard(target, expected, signal);
      if (expected?.kind === 'createIfAbsent') await fsp.link(temporary, file);
      else await fsp.rename(temporary, file);
    } catch (error) {
      const failure = error as { code?: string };
      if (failure.code === 'EEXIST') throw new FsError('Target already exists', 'FS_NOT_OBSERVED');
      throw error;
    } finally {
      await fsp.rm(temporary, { force: true });
    }
  }
  writeText(
    target: unknown,
    content: string,
    expected: GuardExpected | null | undefined,
    signal: AbortSignal | undefined,
    sandboxPolicy?: unknown,
  ) {
    return this.locked(target, async () => {
      await this.authorize(target, sandboxPolicy);
      const meta = await this.guard(target, expected, signal);
      let before: string | null = null;
      if (meta && meta.size < 10 * 1024 * 1024)
        try {
          before = normalize(await this.readText(target, signal));
        } catch (error) {
          if ((error as { code?: string }).code !== 'FS_NOT_TEXT') throw error;
        }
      await this.publish(target, content, signal, expected);
      return {
        operation: meta ? 'update' : 'create',
        before,
        after: normalize(content),
        version: (await this.stat(target))!.version,
      };
    });
  }
  editText(
    target: unknown,
    edit: EditRequest,
    expected: GuardExpected | null | undefined,
    signal?: AbortSignal,
    sandboxPolicy?: unknown,
  ) {
    return this.locked(target, async () => {
      await this.authorize(target, sandboxPolicy);
      await this.guard(target, expected, signal);
      const raw = await this.readText(target, signal),
        before = normalize(raw);
      const old = normalize(edit.oldString),
        replacement = normalize(edit.newString);
      if (!old) throw new FsError('oldString must be non-empty', 'FS_EDIT_NOT_FOUND');
      const matches = before.split(old).length - 1;
      if (!matches) throw new FsError('No matching text', 'FS_EDIT_NOT_FOUND');
      if (!edit.replaceAll && matches !== 1)
        throw new FsError('Edit matches more than once', 'FS_AMBIGUOUS_EDIT');
      const after = edit.replaceAll
        ? before.split(old).join(replacement)
        : before.replace(old, () => replacement);
      await this.publish(
        target,
        raw.includes('\r\n') ? after.replace(/\n/g, '\r\n') : after,
        signal,
        expected,
      );
      return { before, after, version: (await this.stat(target))!.version };
    });
  }
}
export = { CibypFileSystem };
