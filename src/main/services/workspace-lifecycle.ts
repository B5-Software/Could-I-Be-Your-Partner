/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
import type { Dirent } from 'node:fs';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');

interface PendingRename {
  from: string;
  to: string;
  name: string;
  direct?: boolean;
  initial?: boolean;
  [key: string]: unknown;
}
interface WorkspaceRecord {
  path: string;
  actual: string;
  storage: string;
  vmPath?: string | null;
  hostPath?: string | null;
  location?: string;
  materialized?: boolean;
  created?: number;
  hasChat?: boolean;
  name?: string;
  displayPath?: string;
  aliases?: string[];
  pendingRename?: PendingRename | null;
  namedAt?: number;
  [key: string]: unknown;
}
interface VmIoStat {
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
  isFile(): boolean;
  [key: string]: unknown;
}
interface VmDirEntry {
  name?: string;
  filename?: string;
  [key: string]: unknown;
}
interface VmIo {
  lstat(path: string): Promise<VmIoStat>;
  readdir(path: string, options?: { withFileTypes?: boolean }): Promise<Array<string | VmDirEntry>>;
  readFile(path: string, encoding: string): Promise<string>;
  rename(oldPath: string, newPath: string): Promise<unknown>;
  mkdir(path: string): Promise<unknown>;
  exists(path: string): Promise<boolean>;
  makeDirectory(path: string): Promise<{ ok: boolean; error?: unknown }>;
  unlink(path: string): Promise<unknown>;
  rmdir(path: string): Promise<unknown>;
  symlink(target: string, path: string, type?: string): Promise<unknown>;
  [key: string]: unknown;
}
interface WorkspaceIo {
  lstat(path: string): Promise<VmIoStat>;
  readdir(path: string, options?: { withFileTypes?: boolean }): Promise<Array<string | VmDirEntry>>;
  readFile(path: string, encoding: string): Promise<string>;
  rename(oldPath: string, newPath: string): Promise<unknown>;
  unlink(path: string): Promise<unknown>;
  rmdir(path: string): Promise<unknown>;
  symlink(target: string, path: string, type?: string): Promise<unknown>;
  [key: string]: unknown;
}
interface WorkspaceVmLike {
  instance?: { state?: string; sftp(): VmIo } | null;
  runtime?: { vm?: { workspaceMount?: string; [key: string]: unknown } } | null;
  _externMounts?: Map<string, string> | null;
  [key: string]: unknown;
}
interface WorkspaceLifecycleOptions {
  root: string;
  file?: string | null;
  vmService?: WorkspaceVmLike | null;
  activePaths?: () => string[];
  busyPaths?: () => string[];
}

function workspaceName(value: unknown): string {
  const name = String(value || '')
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^[. -]+|[. -]+$/g, '')
    .slice(0, 64);
  if (!name || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name))
    throw new Error('Choose a descriptive directory name');
  return name;
}

/** Only explicitly owned directories are renamed/cleaned. Stable aliases protect
 * running commands, history paths, VM mappings and the admitted prompt prefix. */
class WorkspaceLifecycle {
  declare root: string;
  declare file?: string | null;
  declare vm?: WorkspaceVmLike | null;
  declare records: Record<string, WorkspaceRecord>;
  declare locks: Set<string>;
  declare renameTargets: Set<string>;
  declare activePaths: () => string[];
  declare busyPaths: () => string[];
  constructor({
    root,
    file,
    vmService,
    activePaths = () => [],
    busyPaths = () => [],
  }: WorkspaceLifecycleOptions) {
    this.root = path.resolve(root);
    this.file = file;
    this.vm = vmService;
    this.activePaths = activePaths;
    try {
      const parsed = JSON.parse(fs.readFileSync(file as string, 'utf8'));
      this.records =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? (parsed as Record<string, WorkspaceRecord>)
          : {};
    } catch {
      this.records = {};
    }
    this.locks = new Set();
    this.renameTargets = new Set();
    this.busyPaths = busyPaths;
  }
  save(): void {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = this.file + '.' + process.pid + '.tmp';
    fs.writeFileSync(temp, JSON.stringify(this.records, null, 2) as string);
    fs.renameSync(temp, this.file);
  }
  register(
    directory: string,
    location = 'host',
    hostPath: string | null = null,
    options: { materialized?: unknown } = {},
  ): void {
    if (!directory || this.records[directory]) return;
    const hostOwned =
      location === 'vm' && hostPath && path.dirname(path.resolve(hostPath)) === this.root;
    this.records[directory] = {
      path: directory,
      actual: hostOwned ? hostPath : directory,
      storage: hostOwned ? hostPath : directory,
      vmPath: hostOwned ? directory : null,
      hostPath,
      location: hostOwned ? 'host' : location,
      materialized: options.materialized === true,
      created: Date.now(),
      hasChat: false,
      name: '',
    };
    this.save();
  }
  isOwnedHostPath(targetPath: unknown): boolean {
    if (!targetPath || typeof targetPath !== 'string') return false;
    const resolved = path.resolve(targetPath);
    const rootResolved = path.resolve(this.root);
    const cmp = (v: string): string => (process.platform === 'win32' ? v.toLowerCase() : v);
    const rel = path.relative(cmp(rootResolved), cmp(resolved));
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return true;
    const rec = this.record(targetPath) || this.record(resolved);
    return !!(rec && rec.location === 'host');
  }
  ensureMaterializedSync(targetPath: unknown): boolean {
    if (!targetPath || typeof targetPath !== 'string') return false;
    if (fs.existsSync(targetPath)) return true;
    if (!this.isOwnedHostPath(targetPath)) return false;
    fs.mkdirSync(targetPath, { recursive: true });
    const rec = this.record(targetPath) || this.record(path.resolve(targetPath));
    if (rec && !rec.materialized) {
      rec.materialized = true;
      try {
        this.save();
      } catch {
        /* ignore */
      }
    }
    return true;
  }
  async ensureMaterialized(targetPath: unknown): Promise<boolean> {
    if (!targetPath || typeof targetPath !== 'string') return false;
    const rec = this.record(targetPath);
    if (rec && rec.location === 'vm') {
      if (this.vm?.instance?.state !== 'ready') return false;
      const { VmFs } = require('../vm/vm-fs') as {
        VmFs: new (options: { vmService: WorkspaceVmLike }) => VmIo;
      };
      const io = new VmFs({ vmService: this.vm });
      const vmPath = rec.vmPath || rec.actual;
      if (!(await io.exists(vmPath))) {
        const res = await io.makeDirectory(vmPath);
        if (!res.ok) return false;
      }
      if (!rec.materialized) {
        rec.materialized = true;
        try {
          this.save();
        } catch {
          /* ignore */
        }
      }
      return true;
    }
    return this.ensureMaterializedSync(targetPath);
  }
  retain(directory: string, hasChat = true) {
    const record = this.records[directory];
    if (!record) return { ok: true, managed: false };
    record.hasChat = hasChat === true;
    this.save();
    return { ok: true, managed: true };
  }
  record(directory: string): WorkspaceRecord | undefined {
    return (
      this.records[directory] ||
      Object.values(this.records).find(
        (r) =>
          r.actual === directory || r.displayPath === directory || r.aliases?.includes(directory),
      )
    );
  }
  relocateRoot(fromRoot: string | null | undefined, toRoot: unknown): void {
    if (!toRoot || typeof toRoot !== 'string') return;
    const prev = path.resolve(fromRoot || this.root);
    const next = path.resolve(toRoot);
    this.root = next;
    const cmp = (v: string): string => (process.platform === 'win32' ? v.toLowerCase() : v);
    const rewrite = (value: unknown): unknown => {
      if (typeof value !== 'string' || !value) return value;
      const resolved = path.resolve(value);
      const rel = path.relative(cmp(prev), cmp(resolved));
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        const exactRel = path.relative(prev, resolved);
        return exactRel ? path.join(next, exactRel) : next;
      }
      return value;
    };
    const nextRecords: Record<string, WorkspaceRecord> = {};
    for (const [key, recRaw] of Object.entries(this.records || {})) {
      if (!recRaw || typeof recRaw !== 'object') continue;
      const rec = recRaw as WorkspaceRecord;
      const updated: WorkspaceRecord = {
        ...rec,
        path: rewrite(rec.path) as string,
        actual: rewrite(rec.actual) as string,
        storage: rewrite(rec.storage) as string,
        hostPath: rec.hostPath ? (rewrite(rec.hostPath) as string) : rec.hostPath,
        displayPath: rec.displayPath ? (rewrite(rec.displayPath) as string) : rec.displayPath,
        aliases: Array.isArray(rec.aliases)
          ? rec.aliases.map((alias) => rewrite(alias) as string)
          : rec.aliases,
      };
      nextRecords[rewrite(key) as string] = updated;
    }
    this.records = nextRecords;
    try {
      this.save();
    } catch {
      /* ignore */
    }
  }
  async adoptLegacy(historyDirectories: string[] = []): Promise<void> {
    // One-time migration is conservative: only old generated names, empty
    // directories and a complete readable history scan establish ownership.
    const referenced = new Set<unknown>();
    let scanned = 0;
    const scan = async (directory: string): Promise<void> => {
      let entries: Dirent[];
      try {
        entries = await fs.promises.readdir(directory, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        if (++scanned > 100000) throw new Error('History scan incomplete; skipping legacy cleanup');
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) await scan(file);
        else if (entry.name.endsWith('.json')) {
          const data = JSON.parse(await fs.promises.readFile(file, 'utf8'));
          if (data.workspacePath) referenced.add(data.workspacePath);
          if (data.workspace) referenced.add(data.workspace);
        }
      }
    };
    for (const directory of historyDirectories) await scan(directory);
    let rootEntries: Dirent[] = [];
    try {
      rootEntries = await fs.promises.readdir(this.root, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const entry of rootEntries) {
      if (
        !entry.isDirectory() ||
        !/^(?:[a-z0-9]{8,}_[a-z0-9]{3,8}|[a-f0-9]{16,64})$/.test(entry.name)
      )
        continue;
      const directory = path.join(this.root, entry.name);
      if (
        !referenced.has(directory) &&
        !this.record(directory) &&
        !(await fs.promises.readdir(directory)).length
      )
        this.register(directory);
    }
  }
  io(record: WorkspaceRecord | { location?: string }): Promise<WorkspaceIo> | WorkspaceIo {
    if (record.location !== 'vm') return Promise.resolve(fs.promises as unknown as WorkspaceIo);
    if (this.vm?.instance?.state !== 'ready') throw new Error('VM is not ready');
    return this.vm.instance.sftp() as WorkspaceIo;
  }
  allowed(record: WorkspaceRecord | { location?: string }, target: string): boolean {
    const parser = record.location === 'vm' ? path.posix : path;
    const root =
      record.location === 'vm' ? this.vm?.runtime?.vm?.workspaceMount || '/workspace' : this.root;
    return parser.dirname(parser.resolve(target)) === parser.resolve(root);
  }
  async inspect(directory: string) {
    const record = this.record(directory);
    if (!record)
      return {
        ok: true,
        managed: false,
        path: directory,
        name:
          String(directory || '')
            .replace(/[\\/]+$/, '')
            .split(/[\\/]/)
            .pop() || '',
      };
    const io = await this.io(record.vmPath ? { location: 'vm' } : record);
    let rawEntries: Array<string | VmDirEntry>;
    try {
      rawEntries = await io.readdir(record.vmPath || record.actual);
    } catch (error) {
      if (['ENOENT', 2].includes((error as { code?: unknown }).code as string | number)) {
        return {
          ok: true,
          managed: true,
          path: record.path,
          displayPath: record.displayPath || record.actual,
          name: record.name,
          needsNaming: false,
          empty: true,
          materialized: false,
        };
      }
      throw error;
    }
    const entries = rawEntries.filter(
      (entry) => (typeof entry === 'string' ? entry : entry.filename) !== '.cibyp-code-history',
    );
    return {
      ok: true,
      managed: true,
      path: record.path,
      displayPath: record.displayPath || record.actual,
      name: record.name,
      needsNaming: !record.name && entries.length > 0,
      empty: entries.length === 0,
      materialized: true,
    };
  }
  async removeLink(
    io: WorkspaceIo,
    record: WorkspaceRecord | { location?: string },
    target: string,
  ): Promise<void> {
    if (!this.allowed(record, target)) throw new Error('Workspace alias is outside its owned root');
    if (!(await io.lstat(target)).isSymbolicLink()) throw new Error('Expected a workspace alias');
    if (record.location === 'host' && process.platform === 'win32') await io.rmdir(target);
    else await io.unlink(target);
  }
  async link(
    io: WorkspaceIo,
    record: WorkspaceRecord | { location?: string },
    target: string,
    alias: string,
  ): Promise<unknown> {
    if (record.location === 'host')
      return io.symlink(target, alias, process.platform === 'win32' ? 'junction' : 'dir');
    return io.symlink(target, alias);
  }
  targetKey(directory: string): string {
    return process.platform === 'win32' ? directory.toLowerCase() : directory;
  }
  async reserveDestination(
    io: WorkspaceIo,
    parser: typeof path,
    from: string,
    name: string,
  ): Promise<string> {
    const suffix = crypto.createHash('sha256').update(from).digest('hex').slice(0, 6);
    const reservedKeys = new Set<string>(
      Object.values(this.records).flatMap((r) =>
        [r.path, r.actual, r.displayPath]
          .filter((p): p is string => Boolean(p))
          .map((p) => this.targetKey(p)),
      ),
    );
    reservedKeys.delete(this.targetKey(from));
    for (const candidate of [name, name + '-' + suffix]) {
      const destination = parser.join(parser.dirname(from), candidate);
      const key = this.targetKey(destination);
      if (this.renameTargets.has(key) || reservedKeys.has(key)) continue;
      this.renameTargets.add(key);
      try {
        await io.lstat(destination);
      } catch (error) {
        if (['ENOENT', 2].includes((error as { code?: unknown }).code as string | number))
          return destination;
        this.renameTargets.delete(key);
        throw error;
      }
      this.renameTargets.delete(key);
    }
    throw new Error('A directory with this name already exists');
  }
  finishDirectRename(record: WorkspaceRecord, destination: string, name: string): void {
    const oldActual = record.actual;
    if (record.vmPath) {
      if (this.vm?._externMounts instanceof Map && oldActual && oldActual !== destination) {
        const mounts = this.vm._externMounts;
        const lower = oldActual.toLowerCase();
        let vmRoot = mounts.get(oldActual);
        if (!vmRoot && process.platform === 'win32') {
          for (const [key, value] of mounts.entries()) {
            if (key.toLowerCase() === lower) {
              vmRoot = value;
              break;
            }
          }
        }
        if (vmRoot) {
          for (const key of [...mounts.keys()]) {
            if (key === oldActual || (process.platform === 'win32' && key.toLowerCase() === lower))
              mounts.delete(key);
          }
          mounts.set(destination, vmRoot);
        }
      }
      record.actual = destination;
      record.storage = destination;
      record.hostPath = destination;
      record.displayPath = destination;
      record.name = name;
      record.namedAt = Date.now();
      delete record.pendingRename;
      return;
    }
    const previous = record.path;
    delete this.records[previous];
    record.path = destination;
    record.actual = destination;
    record.storage = destination;
    if (record.hostPath === previous) record.hostPath = destination;
    record.name = name;
    record.displayPath = destination;
    record.namedAt = Date.now();
    delete record.pendingRename;
    this.records[destination] = record;
  }
  async recover(): Promise<void> {
    for (const record of Object.values(this.records)) {
      const pending = record.pendingRename;
      if (this.locks.has(record.path)) continue;
      if (!pending || !this.allowed(record, pending.from) || !this.allowed(record, pending.to))
        continue;
      if (record.location === 'vm' && this.vm?.instance?.state !== 'ready') continue;
      const io = await this.io(record);
      let destination: VmIoStat | undefined;
      try {
        destination = await io.lstat(pending.to);
      } catch (error) {
        if (!['ENOENT', 2].includes((error as { code?: unknown }).code as string | number))
          throw error;
      }
      if (destination?.isDirectory() && !destination.isSymbolicLink()) {
        let from: VmIoStat | undefined;
        try {
          from = await io.lstat(pending.from);
        } catch (error) {
          if (!['ENOENT', 2].includes((error as { code?: unknown }).code as string | number))
            throw error;
        }
        if (from && !from.isSymbolicLink())
          throw new Error('Workspace rename recovery found two storage directories');
        if (from?.isSymbolicLink()) {
          try {
            await this.removeLink(io, record, pending.from);
          } catch {
            /* ignore legacy link */
          }
        }
        this.finishDirectRename(record, pending.to, pending.name);
        this.save();
        continue;
      }
      delete record.pendingRename;
      this.save();
    }
  }
  async rename(
    directory: string,
    value: unknown,
    options: { beforeUse?: unknown; allowInitialAttachments?: unknown } = {},
  ) {
    const record = this.record(directory);
    if (!record || !this.allowed(record, record.actual))
      return {
        ok: false,
        code: 'EXTERNAL_WORKSPACE',
        error:
          'Only automatically created workspace directories can be renamed; keep user-selected project names unchanged',
      };
    if (this.locks.has(record.path)) throw new Error('Workspace is already being renamed');
    const name = workspaceName(value),
      parser = record.location === 'vm' ? path.posix : path;
    if (options?.beforeUse === true) return this.nameEmptyDirectory(record, name, parser, options);
    if (record.name === name)
      return { ok: true, ...((await this.inspect(record.path)) as Record<string, unknown>) };
    const lockKey = record.path;
    this.locks.add(lockKey);
    let io: WorkspaceIo;
    const old = record.actual;
    const previousPath = record.path;
    let destination: string | undefined;
    let moved = false;
    const before = { ...record };
    try {
      io = await this.io(record);
      destination = await this.reserveDestination(io, parser, old, name);
      let stat: VmIoStat | null = null;
      try {
        stat = await io.lstat(old);
      } catch (statErr) {
        if (!['ENOENT', 2].includes((statErr as { code?: unknown }).code as string | number))
          throw statErr;
      }
      if (!stat) {
        // Unmaterialized lazy workspace: pure metadata rename without creating an empty folder.
        this.finishDirectRename(record, destination, name);
        this.save();
        return {
          ok: true,
          method: 'direct-rename',
          virtual: true,
          previousPath,
          path: record.path,
          name,
          displayPath: destination,
          actualPath: record.actual,
          hostPath: record.hostPath || (record.location === 'host' ? destination : null),
          note: 'Workspace path renamed cleanly (directory will be created on first use).',
        };
      }
      if (stat.isSymbolicLink() || !stat.isDirectory())
        throw new Error('Workspace storage is not an owned directory');
      record.pendingRename = { from: old, to: destination, name, direct: true };
      this.save();
      await io.rename(old, destination);
      moved = true;
      this.finishDirectRename(record, destination, name);
      this.save();
      return {
        ok: true,
        method: 'direct-rename',
        previousPath,
        path: record.path,
        name,
        displayPath: destination,
        actualPath: record.actual,
        hostPath: record.hostPath || (record.location === 'host' ? destination : null),
        note: 'Workspace directory renamed directly without symlinks. Use the returned path for subsequent operations.',
      };
    } catch (error) {
      let restored = true;
      if (moved) {
        try {
          await io!.rename(destination!, old);
        } catch {
          restored = false;
        }
      }
      if (!record.vmPath && destination && this.records[destination] === record)
        delete this.records[destination];
      delete record.pendingRename;
      Object.assign(record, before);
      if (!restored)
        record.pendingRename = { from: old, to: destination as string, name, direct: true };
      this.records[previousPath] = record;
      try {
        this.save();
      } catch {
        /* The durable intent remains available for recovery. */
      }
      throw error;
    } finally {
      if (destination) this.renameTargets.delete(this.targetKey(destination));
      this.locks.delete(lockKey);
    }
  }
  async nameEmptyDirectory(
    record: WorkspaceRecord,
    name: string,
    parser: typeof path,
    options: { allowInitialAttachments?: unknown } = {},
  ) {
    const lockKey = record.path;
    const old = record.actual;
    const expectedOriginal = record.vmPath ? record.hostPath : record.path;
    if (record.hasChat || record.name || old !== expectedOriginal || record.pendingRename)
      return { ok: false, code: 'WORKSPACE_ALREADY_IN_USE' };
    this.locks.add(lockKey);
    let io: WorkspaceIo,
      destination: string | undefined,
      moved = false;
    const before = { ...record };
    const allowAttachments = options?.allowInitialAttachments === true;
    try {
      io = await this.io(record);
      let stat: VmIoStat | null = null;
      try {
        stat = await io.lstat(old);
      } catch (statErr) {
        if (!['ENOENT', 2].includes((statErr as { code?: unknown }).code as string | number))
          throw statErr;
      }
      if (!stat) {
        // Unmaterialized lazy workspace: rename path metadata only (never creates an empty dir).
        destination = await this.reserveDestination(io, parser, old, name);
        this.finishDirectRename(record, destination, name);
        this.save();
        return {
          ok: true,
          method: 'initial-rename',
          virtual: true,
          previousPath: lockKey,
          path: record.path,
          actualPath: record.actual,
          displayPath: destination,
          hostPath: record.hostPath || (record.location === 'host' ? destination : null),
          name,
        };
      }
      if (!stat.isDirectory() || stat.isSymbolicLink())
        return { ok: false, code: 'WORKSPACE_ALREADY_IN_USE' };
      if (!allowAttachments && (await io.readdir(old)).length)
        return { ok: false, code: 'WORKSPACE_ALREADY_IN_USE' };
      if (record.vmPath && !allowAttachments) {
        const vmEntries = await (await this.io({ location: 'vm' })).readdir(record.vmPath);
        if (vmEntries.length) return { ok: false, code: 'WORKSPACE_ALREADY_IN_USE' };
      }
      destination = await this.reserveDestination(io, parser, old, name);
      record.pendingRename = { from: old, to: destination, name, initial: true };
      this.save();
      if (record.hasChat || (!allowAttachments && (await io.readdir(old)).length))
        throw new Error('Workspace already in use');
      await io.rename(old, destination);
      moved = true;
      this.finishDirectRename(record, destination, name);
      this.save();
      return {
        ok: true,
        method: 'initial-rename',
        previousPath: lockKey,
        path: record.path,
        actualPath: record.actual,
        displayPath: destination,
        hostPath: record.hostPath || (record.location === 'host' ? destination : null),
        name,
      };
    } catch (error) {
      const pending = moved ? { from: old, to: destination as string, name, initial: true } : null;
      let rollbackFailed = false;
      if (moved) {
        try {
          await io!.rename(destination!, old);
        } catch {
          rollbackFailed = true;
        }
      }
      if (!record.vmPath && destination && this.records[destination] === record)
        delete this.records[destination];
      delete record.pendingRename;
      Object.assign(record, before);
      if (rollbackFailed) record.pendingRename = pending;
      this.records[lockKey] = record;
      try {
        this.save();
      } catch {
        /* The durable intent is usable on restart. */
      }
      throw error;
    } finally {
      if (destination) this.renameTargets.delete(this.targetKey(destination));
      this.locks.delete(lockKey);
    }
  }
  async cleanup({ shutdown = false }: { shutdown?: boolean } = {}) {
    await this.recover();
    const active = new Set<string>(shutdown ? [] : this.activePaths());
    const removed: string[] = [];
    for (const record of Object.values(this.records)) {
      if (
        record.hasChat ||
        record.pendingRename ||
        active.has(record.path) ||
        active.has(record.actual) ||
        this.busyPaths().includes(record.path) ||
        this.locks.has(record.path) ||
        !this.allowed(record, record.actual)
      )
        continue;
      if (record.location === 'vm' && this.vm?.instance?.state !== 'ready') continue;
      try {
        if (record.vmPath) {
          const mount = path.posix.resolve(this.vm?.runtime?.vm?.workspaceMount || '/workspace');
          const parent = path.posix.dirname(path.posix.resolve(record.vmPath));
          if (
            ![mount, path.posix.join(mount, '_external')].includes(parent) ||
            this.vm?.instance?.state !== 'ready' ||
            (await (await this.io({ location: 'vm' })).readdir(record.vmPath)).length
          )
            continue;
        }
        const io = await this.io(record),
          stat = await io.lstat(record.actual);
        // Never traverse a replaced workspace link before checking ownership,
        // including the internal history directory below it.
        if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
        // Looking at Code history can create an empty internal directory.
        // Remove only that empty directory; history payloads remain protected.
        if (record.location === 'host') {
          try {
            const history = path.join(record.actual, '.cibyp-code-history');
            if (!(await io.lstat(history)).isSymbolicLink()) {
              let names = await io.readdir(history);
              if (names.length === 1 && names[0] === 'index.json') {
                const indexFile = path.join(history, 'index.json');
                if (!(await io.lstat(indexFile)).isSymbolicLink()) {
                  const index = JSON.parse(await io.readFile(indexFile, 'utf8'));
                  if (index?.version === 2 && index.entries && !Object.keys(index.entries).length) {
                    await io.unlink(indexFile);
                    names = [];
                  }
                }
              }
              if (!names.length) await io.rmdir(history);
            }
          } catch {
            /* nonempty or absent */
          }
        }
        if (
          (await io.readdir(record.actual)).length ||
          record.hasChat ||
          this.locks.has(record.path) ||
          this.busyPaths().includes(record.path) ||
          (!shutdown && this.activePaths().includes(record.path))
        )
          continue;
        if (record.vmPath) await (await this.io({ location: 'vm' })).rmdir(record.vmPath);
        // rmdir is deliberately non-recursive and fails if a file appeared.
        await io.rmdir(record.actual);
        for (const alias of new Set<string | undefined>([
          record.storage || record.path,
          record.displayPath,
          ...(record.aliases || []),
        ]))
          if (alias && alias !== record.actual) {
            try {
              await this.removeLink(io, record, alias);
            } catch {
              /* absent */
            }
          }
        delete this.records[record.path];
        removed.push(record.path);
      } catch (error) {
        if (['ENOENT', 2].includes((error as { code?: unknown }).code as string | number)) {
          delete this.records[record.path];
          removed.push(record.path);
        }
      }
    }
    if (removed.length) this.save();
    return { ok: true, removed };
  }
}
export { WorkspaceLifecycle, workspaceName };
