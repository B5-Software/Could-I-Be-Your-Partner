/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * 工作区同步内核（shared 模式：宿主为准 + 双向增量同步）。
 *
 * 语义：
 *   - 宿主工作区是"文件权威"；VM 侧 /workspace 是镜像，供 Agent 在隔离环境里读写
 *   - 每次同步基于三方比较：baseline（上次同步后的共识）、host 现状、vm 现状
 *       host 变 + vm 未变      → 推送
 *       vm 变 + host 未变      → 拉回
 *       两侧都变且内容不同      → 冲突：较新一方胜出，败方另存 <name>.conflict-<ts>
 *       一侧删除 + 另一侧未变   → 同步删除
 *       新增（baseline 无）     → 复制到另一侧
 *   - 大文件/排除项不同步（node_modules、dist、.cache、*.qcow2 等），可配置
 *
 * 传输：tar over SSH（vm-tar 编解码，分批，单批上限 16MB/2000 文件），
 * 不做逐文件 SFTP——小文件多时这样快得多。
 *
 * 触发：VM 就绪（全量）、工具调用前（推）/ 后（拉）、手动同步按钮。
 */

'use strict';

const fs = require('fs') as typeof import('fs');
const path = require('path') as typeof import('path');
const { EventEmitter } = require('events') as typeof import('events');
const { writeTar, parseTar, dirEntriesFor } = require('./vm-tar') as {
  writeTar(entries: TarEntry[]): Buffer;
  parseTar(buf: Buffer): { entries: ParsedTarEntry[]; warnings: string[] };
  dirEntriesFor(relPaths: string[]): TarEntry[];
};
const { shellQuote } = require('./vm-paths') as { shellQuote(s: unknown): string };
const { scanDirectory, guestScanScript } = require('./workspace-manifest') as {
  scanDirectory(
    root: string | null,
    options: ScanOptions,
    cache?: Record<string, ScanEntry>,
  ): Promise<Record<string, ScanEntry>>;
  guestScanScript(root: string, options: ScanOptions, cacheFile: string): string;
};

interface ScanEntry {
  size?: number;
  mtimeMs?: number;
  ctimeMs?: number;
  hash?: string;
  skipped?: string;
  code?: string;
}

type FileMap = Record<string, ScanEntry>;

interface ScanExtraOption {
  regex?: string;
  flags?: string;
  text?: string;
}

interface ScanOptions {
  excludes: { segments: string[]; suffixes: string[]; prefixes: string[] };
  syncGit: boolean;
  maxBytes: number;
  extra: ScanExtraOption[];
}

interface TarEntry {
  name: string;
  data?: Buffer;
  mtime?: number;
  mode?: number;
  type?: string;
}

interface ParsedTarEntry {
  name: string;
  data: Buffer;
  type: string;
  mtime?: number;
}

interface BaselineEntry extends ScanEntry {
  host?: ScanEntry;
  vm?: ScanEntry;
}

interface SyncBaseline {
  version?: number;
  savedAt?: string | null;
  hostRoot?: string | null;
  vmMount?: string;
  files: Record<string, BaselineEntry>;
}

interface DiffConflict {
  rel: string;
  winner: 'host' | 'vm';
}

interface DiffResult {
  toVm: string[];
  toHost: string[];
  conflicts: DiffConflict[];
  deletesVm: string[];
  deletesHost: string[];
}

interface VmExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code: number;
}

interface VmSshStream {
  stderr: { on(event: 'data', listener: (chunk: Buffer) => void): unknown };
  on(event: 'data', listener: (chunk: Buffer) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  end(data?: unknown): unknown;
  close(): void;
  destroy(): void;
}

interface VmInstance {
  state?: string;
  exec(command: string, options?: { timeoutMs?: number }): Promise<VmExecResult>;
  ssh: {
    execStream(command: string): Promise<{ stream: VmSshStream; done: Promise<{ code: number }> }>;
  };
}

interface VmWorkspaceService {
  instance?: VmInstance | null;
}

interface WorkspaceSyncConfig {
  excludes?: Array<string | RegExp> | null;
  maxFileMB?: number;
  syncGit?: boolean;
  dryRun?: boolean;
}

interface WorkspaceSyncOptions {
  vmService?: VmWorkspaceService | null;
  hostRoot?: string | null;
  vmMount?: string;
  instanceDir?: string | null;
  options?: WorkspaceSyncConfig;
}

interface SkippedFile {
  rel: string;
  reason?: string;
  code?: string;
}

interface SyncStats {
  lastSyncAt: string | null;
  lastReason: string | null;
  pushed: number;
  pulled: number;
  conflicts: number;
  skipped: SkippedFile[];
  deleted: number;
}

interface SyncRunOptions {
  direction?: 'both' | 'push' | 'pull';
  reason?: string;
}

interface SyncSuccessResult {
  ok: true;
  reason: string;
  direction: 'both' | 'push' | 'pull';
  pushed: number;
  pulled: number;
  deleted: number;
  conflicts: DiffConflict[];
  skipped: SkippedFile[];
  ms: number;
  hostFiles: number;
  vmFiles: number;
}

interface SyncFailureResult {
  ok: false;
  error: string;
  reason?: string;
  ms?: number;
}

type SyncResult = SyncSuccessResult | SyncFailureResult;

const BATCH_MAX_BYTES = 16 * 1024 * 1024;
const BATCH_MAX_FILES = 2000;
const CONFLICT_SUFFIX = '.conflict-';
/** 冲突备份目录（位于工作区内但被排除同步，用户可见可查） */
const CONFLICT_DIR = '.cibyp-conflicts';
const DEFAULT_EXCLUDES = {
  segments: [
    'node_modules',
    'dist',
    'out',
    '.cache',
    '.next',
    '.nuxt',
    '.venv',
    'venv',
    '__pycache__',
    '.pytest_cache',
    '.idea',
    '.vs',
    CONFLICT_DIR,
  ],
  suffixes: ['.qcow2', '.img', '.vmdk', '.vhdx', '.iso', '.tar.gz', '.zip.tmp', '.log'],
  prefixes: [
    '.git/objects/pack/tmp_',
    '.git/index.lock',
    '.cibyp-ready',
    '.cibyp-host-import',
    '.cibyp-code-history',
  ],
};

function nowMs(): number {
  return Date.now();
}

function toPosix(p: unknown): string {
  const s = String(p);
  return path.sep === '\\' ? s.replace(/\\+/g, '/') : s;
}

class WorkspaceSync extends EventEmitter {
  declare vmService: VmWorkspaceService | null | undefined;
  declare hostRoot: string | null;
  declare vmMount: string;
  declare instanceDir: string | null;
  declare maxFileMB: number;
  declare syncGit: boolean;
  declare dryRun: boolean;
  declare excludes: Array<string | RegExp> | null;
  declare baselineFile: string | null;
  declare baseline: SyncBaseline;
  declare _chain: Promise<unknown>;
  declare _hostCache: Record<string, ScanEntry>;
  declare _stats: SyncStats;

  /**
   * @param {object} opts
   * @param {object} opts.vmService   提供 instance（含 exec/execStream/sftp）
   * @param {string} opts.hostRoot    宿主工作区根目录
   * @param {string} [opts.vmMount]   VM 内挂载点（默认 /workspace）
   * @param {string} [opts.instanceDir] baseline 落盘位置
   * @param {object} [opts.options]   { excludes, maxFileMB, syncGit, dryRun }
   */
  constructor(opts: WorkspaceSyncOptions = {}) {
    super();
    this.vmService = opts.vmService;
    this.hostRoot = opts.hostRoot ? path.resolve(opts.hostRoot) : null;
    this.vmMount = opts.vmMount || '/workspace';
    this.instanceDir = opts.instanceDir || null;
    const o = opts.options || {};
    this.maxFileMB = Number(o.maxFileMB) || 64;
    this.syncGit = !!o.syncGit;
    this.dryRun = !!o.dryRun;
    this.excludes = o.excludes && o.excludes.length ? o.excludes : null; // 额外正则/字符串
    this.baselineFile = this.instanceDir ? path.join(this.instanceDir, 'sync-baseline.json') : null;
    this.baseline = this._loadBaseline();
    this._chain = Promise.resolve();
    this._hostCache = {};
    this._stats = {
      lastSyncAt: null,
      lastReason: null,
      pushed: 0,
      pulled: 0,
      conflicts: 0,
      skipped: [],
      deleted: 0,
    };
  }

  get stats(): SyncStats & { baselineFiles: number } {
    return { ...this._stats, baselineFiles: Object.keys(this.baseline.files || {}).length };
  }

  // ---------------------------------------------------------------- baseline

  _loadBaseline(): SyncBaseline {
    try {
      if (this.baselineFile && fs.existsSync(this.baselineFile)) {
        const j = JSON.parse(fs.readFileSync(this.baselineFile, 'utf8')) as SyncBaseline | null;
        if (j && j.files && j.hostRoot === this.hostRoot && j.vmMount === this.vmMount) return j;
      }
    } catch {
      /* 损坏则重建 */
    }
    return { version: 1, savedAt: null, files: {} };
  }

  async _saveBaseline(files: Record<string, BaselineEntry>): Promise<void> {
    this.baseline = {
      version: 2,
      hostRoot: this.hostRoot,
      vmMount: this.vmMount,
      savedAt: new Date().toISOString(),
      files,
    };
    if (!this.baselineFile) return;
    try {
      await fs.promises.mkdir(path.dirname(this.baselineFile), { recursive: true });
      // 原子写：异常中断也不会留下截断的 JSON
      const tmp = `${this.baselineFile}.tmp`;
      await fs.promises.writeFile(tmp, JSON.stringify(this.baseline));
      await fs.promises.rename(tmp, this.baselineFile);
    } catch (e) {
      this.emit('warn', '保存同步基线失败: ' + (e as Error).message);
    }
  }

  // ---------------------------------------------------------------- 路径映射

  toVmPath(hostPath: string): string {
    if (!this.hostRoot) return this.vmMount;
    try {
      const rel = path.relative(this.hostRoot, path.resolve(hostPath));
      if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) return this.vmMount;
      return path.posix.join(this.vmMount, toPosix(rel));
    } catch {
      return this.vmMount;
    }
  }

  toHostPath(vmPath: unknown): string | null {
    const p = String(vmPath || '');
    const mount = String(this.vmMount || '/workspace').replace(/\/+$/, '');
    if (p !== mount && !p.startsWith(mount + '/')) return null;
    const rel = p.slice(mount.length).replace(/^\/+/, '');
    if (!rel) return this.hostRoot;
    return this.hostRoot ? path.join(this.hostRoot, ...rel.split('/')) : null;
  }

  // ---------------------------------------------------------------- 扫描

  /** 排除判定（大小写不敏感：Windows/macOS 文件系统默认不区分大小写） */
  shouldExclude(rel: string): boolean {
    const r = toPosix(rel).toLowerCase();
    const segs = r.split('/');
    for (const s of DEFAULT_EXCLUDES.segments) {
      if (segs.includes(String(s).toLowerCase())) return true;
    }
    if (!this.syncGit && (segs[0] === '.git' || segs.includes('.git'))) return true;
    for (const suf of DEFAULT_EXCLUDES.suffixes) {
      if (r.endsWith(String(suf).toLowerCase())) return true;
    }
    for (const pre of DEFAULT_EXCLUDES.prefixes) {
      if (r.startsWith(String(pre).toLowerCase())) return true;
    }
    if (this.excludes) {
      for (const pat of this.excludes) {
        try {
          if (pat instanceof RegExp) {
            if (pat.test(r)) return true;
            continue;
          }
          const needle = String(pat).replace(/\\/g, '/').toLowerCase();
          if (needle && r.includes(needle)) return true;
        } catch {
          /* ignore */
        }
      }
    }
    return false;
  }

  _scanOptions(): ScanOptions {
    return {
      excludes: DEFAULT_EXCLUDES,
      syncGit: this.syncGit,
      maxBytes: this.maxFileMB * 1024 * 1024,
      extra: (this.excludes || [])
        .map((value) =>
          value instanceof RegExp
            ? { regex: value.source, flags: value.flags.replace(/[gy]/g, '') }
            : { text: String(value).replace(/\\/g, '/').toLowerCase() },
        )
        .filter((value) => value.regex || value.text),
    };
  }

  async scanHost(): Promise<FileMap> {
    const files = await scanDirectory(this.hostRoot, this._scanOptions(), this._hostCache);
    this._hostCache = files;
    return files;
  }

  async scanVm(): Promise<FileMap> {
    const inst = this._instance();
    const identity = require('node:crypto').createHash('sha256').update(this.vmMount).digest('hex');
    const script = guestScanScript(
      this.vmMount,
      this._scanOptions(),
      '/tmp/cibyp-sync-' + identity + '.json',
    );
    const result = await inst.exec('node -e ' + shellQuote(script), { timeoutMs: 120000 });
    if (!result.ok) throw new Error('VM 工作区扫描失败: ' + (result.stderr || result.code));
    const files = JSON.parse(result.stdout) as FileMap | null;
    if (!files || typeof files !== 'object' || Array.isArray(files))
      throw new Error('VM 工作区清单无效');
    return files;
  }

  // ---------------------------------------------------------------- diff

  static sameEntry(a: ScanEntry | null | undefined, b: ScanEntry | null | undefined): boolean {
    if (!a || !b || a.skipped || b.skipped) return false;
    if (a.hash && b.hash) return a.hash === b.hash;
    return a.size === b.size && Math.abs((a.mtimeMs || 0) - (b.mtimeMs || 0)) < 1500;
  }

  diff(host: FileMap, vm: FileMap): DiffResult {
    const base = this.baseline.files || {};
    const toVm: string[] = [],
      toHost: string[] = [],
      conflicts: DiffConflict[] = [],
      deletesVm: string[] = [],
      deletesHost: string[] = [];
    const all = new Set([...Object.keys(host), ...Object.keys(vm), ...Object.keys(base)]);
    const blocked = [...Object.entries(host), ...Object.entries(vm)]
      .filter(([, entry]) => entry.skipped)
      .map(([rel]) => rel);
    for (const rel of all) {
      if (!WorkspaceSync.validRelative(rel)) throw new Error('Unsafe sync path: ' + rel);
      if (
        this.shouldExclude(rel) ||
        blocked.some((prefix) => rel === prefix || rel.startsWith(prefix + '/'))
      )
        continue;
      const b = base[rel],
        h = host[rel],
        v = vm[rel];
      const hostChanged = !WorkspaceSync.sameEntry(h, b?.host || b);
      const vmChanged = !WorkspaceSync.sameEntry(v, b?.vm || b);
      if (h && !v) {
        if (hostChanged)
          toVm.push(rel); // 宿主改 + VM 删 → 以宿主为准（复活到 VM）
        else if (b) deletesHost.push(rel); // 宿主未变、VM 删除 → 把删除同步到宿主
        continue;
      }
      if (!h && v) {
        if (vmChanged)
          toHost.push(rel); // VM 改 + 宿主删 → 保留 VM 的修改（拉回宿主）
        else if (b) deletesVm.push(rel); // VM 未变、宿主删除 → 把删除同步到 VM
        continue;
      }
      if (!h && !v) continue; // 两侧都没了 → 只是从 baseline 移除
      // 两侧都有
      if (hostChanged && vmChanged) {
        if (WorkspaceSync.sameEntry(h, v)) continue; // 内容一致（可能都改了一样）
        const winner: 'host' | 'vm' = (h.mtimeMs || 0) >= (v.mtimeMs || 0) ? 'host' : 'vm';
        conflicts.push({ rel, winner });
        if (winner === 'host') toVm.push(rel);
        else toHost.push(rel);
        continue;
      }
      if (hostChanged) toVm.push(rel);
      else if (vmChanged) toHost.push(rel);
    }
    return { toVm, toHost, conflicts, deletesVm, deletesHost };
  }

  // ---------------------------------------------------------------- 传输

  _instance(): VmInstance {
    const inst = this.vmService && this.vmService.instance;
    if (!inst || inst.state !== 'ready') {
      const e: Error & { code?: string } = new Error('虚拟机未就绪，无法同步工作区');
      e.code = 'VM_NOT_READY';
      throw e;
    }
    return inst;
  }

  /** 分批：按字节与文件数切分 */
  static batches(
    rels: string[],
    sizes: Record<string, { size?: number }> | null | undefined,
    maxBytes = BATCH_MAX_BYTES,
    maxFiles = BATCH_MAX_FILES,
  ): string[][] {
    const out: string[][] = [];
    let cur: string[] = [],
      bytes = 0;
    for (const rel of rels) {
      const sz = (sizes && sizes[rel] && sizes[rel].size) || 0;
      if (cur.length && (bytes + sz > maxBytes || cur.length >= maxFiles)) {
        out.push(cur);
        cur = [];
        bytes = 0;
      }
      cur.push(rel);
      bytes += sz;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  static validRelative(rel: unknown): boolean {
    return (
      typeof rel === 'string' &&
      rel.length > 0 &&
      !rel.startsWith('/') &&
      !rel.includes('\\') &&
      !/^[a-z]:/i.test(rel) &&
      !rel.includes('\0') &&
      rel.split('/').every((part) => part && part !== '.' && part !== '..')
    );
  }

  async safeHostPath(rel: string): Promise<string> {
    if (!WorkspaceSync.validRelative(rel)) throw new Error('Unsafe sync path: ' + rel);
    let cursor = this.hostRoot as string;
    for (const part of ['', ...rel.split('/')]) {
      if (part) cursor = path.join(cursor, part);
      try {
        if ((await fs.promises.lstat(cursor)).isSymbolicLink())
          throw new Error('Sync refuses symbolic links: ' + cursor);
      } catch (error) {
        if ((error as { code?: string }).code !== 'ENOENT') throw error;
      }
    }
    return cursor;
  }

  async checkHost(rel: string, expected: { hash?: string } | null | undefined): Promise<string> {
    const abs = await this.safeHostPath(rel);
    let data: Buffer | null = null;
    try {
      data = await fs.promises.readFile(abs);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') throw error;
    }
    if (
      data === null
        ? !!expected
        : !expected ||
          require('crypto').createHash('sha256').update(data).digest('hex') !== expected.hash
    )
      throw new Error('Host file changed during synchronization: ' + rel);
    return abs;
  }

  async checkVm(
    rels: string[],
    expected: Record<string, { hash?: string } | null | undefined>,
  ): Promise<void> {
    const script = `(${async function check(
      root: string,
      rels: string[],
      expected: Record<string, { hash?: string } | null | undefined>,
    ) {
      const fs = require('node:fs').promises,
        path = require('node:path'),
        crypto = require('node:crypto');
      for (const rel of rels) {
        if (
          !rel ||
          rel.startsWith('/') ||
          rel.split('/').some((p) => !p || p === '.' || p === '..')
        )
          throw new Error('Unsafe sync path');
        let current = root;
        for (const part of ['', ...rel.split('/')]) {
          if (part) current = path.join(current, part);
          try {
            if ((await fs.lstat(current)).isSymbolicLink())
              throw new Error('Sync refuses symbolic links');
          } catch (e) {
            if ((e as { code?: string }).code !== 'ENOENT') throw e;
          }
        }
        let data = null;
        try {
          data = await fs.readFile(current);
        } catch (e) {
          if ((e as { code?: string }).code !== 'ENOENT') throw e;
        }
        if (
          data === null
            ? !!expected[rel]
            : !expected[rel] ||
              crypto.createHash('sha256').update(data).digest('hex') !== expected[rel]!.hash
        )
          throw new Error('VM file changed during synchronization: ' + rel);
      }
    }.toString()})(${JSON.stringify(this.vmMount)},${JSON.stringify(rels)},${JSON.stringify(expected)}).catch(e=>{console.error(e.message);process.exitCode=1})`;
    const result = await this._instance().exec('node -e ' + shellQuote(script), {
      timeoutMs: 60000,
    });
    if (!result.ok) throw new Error(result.stderr || 'VM changed during synchronization');
  }

  /** 推送若干文件到 VM（tar over ssh） */
  async push(
    rels: string[],
    sizes: Record<string, ScanEntry> | null | undefined,
    expectedVm: Record<string, { hash?: string } | null | undefined> | null = null,
  ): Promise<{ files: number; bytes: number }> {
    if (!rels.length) return { files: 0, bytes: 0 };
    const inst = this._instance();
    sizes = sizes || (await this.scanHost());
    let files = 0,
      bytes = 0;
    for (const batch of WorkspaceSync.batches(rels, sizes)) {
      const entries: TarEntry[] = [];
      const transferred: string[] = [];
      for (const rel of batch) {
        const abs = await this.safeHostPath(rel);
        let data: Buffer | null = null;
        for (let attempt = 0; ; attempt++) {
          try {
            data = await fs.promises.readFile(abs);
            break;
          } catch (error) {
            if (
              !['EBUSY', 'EAGAIN', 'EPERM', 'EACCES', 'ENOENT'].includes(
                (error as { code?: string }).code as string,
              )
            )
              throw error;
            if (attempt >= 2) {
              this._stats.skipped.push({
                rel,
                reason: 'unavailable-file',
                code: (error as { code?: string }).code,
              });
              break;
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
          }
        }
        if (data === null) continue;
        if (
          sizes[rel]?.hash &&
          require('crypto').createHash('sha256').update(data).digest('hex') !== sizes[rel].hash
        )
          throw new Error('推送期间宿主文件发生变化: ' + rel);
        entries.push({
          name: rel,
          data,
          mtime: Math.floor(((sizes[rel] || {}) as ScanEntry).mtimeMs! / 1000),
        });
        transferred.push(rel);
        files++;
        bytes += data.length;
      }
      if (!entries.length) continue;
      const tar = writeTar([...dirEntriesFor(transferred), ...entries]);
      if (expectedVm)
        await this.checkVm(
          transferred,
          Object.fromEntries(transferred.map((rel) => [rel, expectedVm[rel] || null])),
        );
      await this._execWithStdin(
        inst,
        `tar -x -f - -C ${shellQuote(this.vmMount)} --no-same-owner --no-same-permissions`,
        tar,
        300000,
      );
      this.emit('progress', { direction: 'push', files, bytes });
    }
    return { files, bytes };
  }

  /** 从 VM 拉回若干文件；targetMap 可把某个 rel 落到别的宿主相对路径（冲突备份用） */
  async pull(
    rels: string[],
    targetMap: Map<string, string> | null = null,
    sizes: Record<string, ScanEntry> | null = null,
    expectedHost: Record<string, ScanEntry> | null = null,
  ): Promise<{ files: number; bytes: number }> {
    if (!rels.length) return { files: 0, bytes: 0 };
    const inst = this._instance();
    sizes = sizes || (await this.scanVm());
    let files = 0,
      bytes = 0;
    for (const batch of WorkspaceSync.batches(rels, sizes)) {
      const list = batch.map((r) => shellQuote(r)).join(' ');
      const cmd = `tar -c -f - -C ${shellQuote(this.vmMount)} --format=pax -- ${list}`;
      const buf = await this._execWithStdout(inst, cmd, 300000);
      if (!buf || !buf.length) continue;
      const { entries, warnings } = parseTar(buf);
      for (const w of warnings) this.emit('warn', 'pull: ' + w);
      for (const e of entries) {
        if (e.type !== '0') continue;
        const rel = e.name.replace(/^\.\//, '');
        if (!batch.includes(rel)) throw new Error('VM 返回了未请求的文件: ' + rel);
        const digest = require('crypto').createHash('sha256').update(e.data).digest('hex');
        if (sizes[rel]?.hash && digest !== sizes[rel].hash)
          throw new Error('拉取期间 VM 文件发生变化: ' + rel);
        const targetRel = (targetMap && targetMap.get(rel)) || rel;
        const abs = await this.safeHostPath(targetRel);
        if (expectedHost) {
          let current: Buffer | null = null;
          try {
            current = await fs.promises.readFile(abs);
          } catch (error) {
            if ((error as { code?: string }).code !== 'ENOENT') throw error;
          }
          if (
            current === null
              ? !!expectedHost[rel]
              : !expectedHost[rel] ||
                require('crypto').createHash('sha256').update(current).digest('hex') !==
                  expectedHost[rel].hash
          )
            throw new Error('拉取期间宿主文件发生变化，保留两端文件等待下次同步: ' + rel);
        }
        try {
          await fs.promises.mkdir(path.dirname(abs), { recursive: true });
          const temporary = abs + '.cibyp-sync-' + require('crypto').randomBytes(8).toString('hex');
          try {
            await fs.promises.writeFile(temporary, e.data, { flag: 'wx' });
            if (expectedHost) await this.checkHost(targetRel, expectedHost[rel]);
            await fs.promises.rename(temporary, abs);
          } finally {
            await fs.promises.rm(temporary, { force: true }).catch(() => {});
          }
          // 保留 mtime（tar 记录的是整秒）：否则拉回后宿主 mtime=now，下次 diff 会误判"宿主改了"
          if (e.mtime) {
            const t = new Date(Number(e.mtime) * 1000);
            try {
              await fs.promises.utimes(abs, t, t);
            } catch {
              /* ignore */
            }
          }
          files++;
          bytes += e.data.length;
        } catch (err) {
          throw new Error(`写入失败 ${targetRel}: ${(err as Error).message}`);
        }
      }
      this.emit('progress', { direction: 'pull', files, bytes });
    }
    return { files, bytes };
  }

  /** 删除（同步删除语义） */
  async deleteInVm(
    rels: string[],
    expected: Record<string, { hash?: string } | null | undefined> | null = null,
  ): Promise<number> {
    if (!rels.length) return 0;
    const inst = this._instance();
    if (rels.some((rel) => !WorkspaceSync.validRelative(rel)))
      throw new Error('Unsafe deletion path');
    if (expected)
      await this.checkVm(rels, Object.fromEntries(rels.map((rel) => [rel, expected[rel]])));
    const list = rels.map((r) => shellQuote(path.posix.join(this.vmMount, r))).join(' ');
    const result = await inst.exec(`rm -f -- ${list}`, { timeoutMs: 60000 });
    if (!result.ok) throw new Error('VM 删除同步失败: ' + result.stderr);
    return rels.length;
  }

  async deleteInHost(
    rels: string[],
    expected: Record<string, ScanEntry> | null = null,
  ): Promise<number> {
    let n = 0;
    for (const rel of rels) {
      const target = expected
        ? await this.checkHost(rel, expected[rel])
        : await this.safeHostPath(rel);
      await fs.promises.rm(target, { force: true });
      n++;
    }
    return n;
  }

  /** 冲突备份的宿主相对路径（放在 .cibyp-conflicts/ 下，不进同步） */
  conflictPathFor(rel: string, stamp: string): string {
    return `${CONFLICT_DIR}/${rel}${CONFLICT_SUFFIX}${stamp}`;
  }

  /** 冲突：败方另存（保数据，不静默丢） */
  async preserveConflict(
    rel: string,
    loserSide: 'host' | 'vm',
    hostSnapshot: Buffer | null | undefined,
    stamp?: string,
  ): Promise<void> {
    const relSafe = this.conflictPathFor(
      rel,
      stamp || new Date().toISOString().replace(/[:.]/g, '-'),
    );
    try {
      if (loserSide === 'host' && hostSnapshot) {
        const abs = path.join(this.hostRoot as string, ...relSafe.split('/'));
        await fs.promises.mkdir(path.dirname(abs), { recursive: true });
        await fs.promises.writeFile(abs, hostSnapshot);
      }
      this.emit('warn', `冲突保留（${loserSide === 'host' ? '宿主' : 'VM'}侧副本）: ${relSafe}`);
    } catch (e) {
      throw new Error('冲突保留失败: ' + (e as Error).message);
    }
  }

  // ---------------------------------------------------------------- 主入口

  /**
   * 同步（默认双向）。
   * @param {object} opts { direction: 'both'|'push'|'pull', reason }
   */
  sync(opts: SyncRunOptions = {}): Promise<unknown> {
    // 串行化：同一时间只跑一次，后到的排队（避免并发 tar 互相覆盖）
    const run = () => this._syncOnce(opts);
    this._chain = this._chain.then(run, run);
    return this._chain;
  }

  async _syncOnce({
    direction = 'both',
    reason = 'manual',
  }: SyncRunOptions = {}): Promise<SyncResult> {
    if (!this.hostRoot) {
      return { ok: false, error: '工作区目录不存在: ' + this.hostRoot };
    }
    const t0 = nowMs();
    this.emit('sync-start', { direction, reason });
    try {
      this._stats.skipped = [];
      const [host, vm] = await Promise.all([this.scanHost(), this.scanVm()]);
      this._stats.skipped = [...Object.entries(host), ...Object.entries(vm)]
        .filter(([, entry]) => entry.skipped)
        .map(([rel, entry]) => ({ rel, reason: entry.skipped }));
      const d = this.diff(host, vm);

      let toVm = d.toVm,
        toHost = d.toHost;
      if (direction === 'push') toHost = [];
      if (direction === 'pull') toVm = [];

      const beforePull = new Map<string, Buffer>();
      for (const conflict of d.conflicts.filter(
        (c) => c.winner === 'vm' && toHost.includes(c.rel),
      )) {
        beforePull.set(
          conflict.rel,
          await fs.promises.readFile(
            path.join(this.hostRoot as string, ...conflict.rel.split('/')),
          ),
        );
      }
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');

      // 冲突处理：无论哪一方胜出，败方内容都保留到 .cibyp-conflicts/（不静默丢数据）
      const hostWins = d.conflicts.filter((c) => c.winner === 'host' && direction !== 'pull');
      if (hostWins.length) {
        const targetMap = new Map<string, string>(
          hostWins.map((c): [string, string] => [c.rel, this.conflictPathFor(c.rel, stamp)]),
        );
        if (!this.dryRun)
          await this.pull(
            hostWins.map((c) => c.rel),
            targetMap,
            vm,
          );
        for (const c of hostWins)
          this.emit('warn', `冲突保留（VM 侧副本）: ${this.conflictPathFor(c.rel, stamp)}`);
      }

      let pushRes = { files: 0, bytes: 0 },
        pullRes = { files: 0, bytes: 0 };
      if (toVm.length && !this.dryRun) pushRes = await this.push(toVm, host, vm);
      if (toHost.length && !this.dryRun) {
        for (const c of d.conflicts) {
          if (c.winner === 'vm' && beforePull.has(c.rel))
            await this.preserveConflict(c.rel, 'host', beforePull.get(c.rel), stamp);
        }
        pullRes = await this.pull(toHost, null, vm, host);
      }
      const deletedVm =
        this.dryRun || direction === 'pull' ? 0 : await this.deleteInVm(d.deletesVm, vm);
      const deletedHost =
        this.dryRun || direction === 'push' ? 0 : await this.deleteInHost(d.deletesHost, host);

      // 重新扫描并落 baseline（只记录"两侧都成功"的文件，失败的下次重试）
      const [hostAfter, vmAfter] = await Promise.all([this.scanHost(), this.scanVm()]);
      // A directional sync must retain the last consensus for changes awaiting
      // the other direction. Dropping it turns the next legitimate edit into a conflict.
      const files: Record<string, BaselineEntry> = Object.assign(
        Object.create(null),
        this.baseline.files,
      );
      const blocked = [...Object.entries(hostAfter), ...Object.entries(vmAfter)]
        .filter(([, entry]) => entry.skipped)
        .map(([rel]) => rel);
      for (const rel of Object.keys(files))
        if (
          !hostAfter[rel] &&
          !vmAfter[rel] &&
          !blocked.some((prefix) => rel === prefix || rel.startsWith(prefix + '/'))
        )
          delete files[rel];
      for (const rel of Object.keys(hostAfter)) {
        if (vmAfter[rel] && WorkspaceSync.sameEntry(hostAfter[rel], vmAfter[rel])) {
          files[rel] = { host: hostAfter[rel], vm: vmAfter[rel] };
        }
      }
      if (!this.dryRun) await this._saveBaseline(files);

      this._stats = {
        ...this._stats,
        lastSyncAt: new Date().toISOString(),
        lastReason: reason,
        pushed: pushRes.files,
        pulled: pullRes.files,
        conflicts: d.conflicts.length,
        deleted: deletedVm + deletedHost,
      };
      const out: SyncSuccessResult = {
        ok: true,
        reason,
        direction,
        pushed: pushRes.files,
        pulled: pullRes.files,
        deleted: deletedVm + deletedHost,
        conflicts: d.conflicts.map((c) => ({ rel: c.rel, winner: c.winner })),
        skipped: this._stats.skipped.slice(-20),
        ms: nowMs() - t0,
        hostFiles: Object.keys(hostAfter).length,
        vmFiles: Object.keys(vmAfter).length,
      };
      this.emit('sync-done', out);
      return out;
    } catch (e) {
      const out: SyncFailureResult = {
        ok: false,
        error: (e as Error).message,
        reason,
        ms: nowMs() - t0,
      };
      this.emit('sync-error', out);
      return out;
    }
  }

  // ---------------------------------------------------------------- SSH 管道

  _execWithStdin(
    inst: VmInstance,
    cmd: string,
    buffer: Buffer,
    timeoutMs: number,
  ): Promise<{ code: number }> {
    return new Promise((resolve, reject) => {
      let channel: VmSshStream | undefined;
      let expired = false;
      const timer = setTimeout(() => {
        expired = true;
        try {
          channel?.close();
          channel?.destroy();
        } catch {
          /* closed */
        }
        reject(new Error('Push timed out'));
      }, timeoutMs);
      inst.ssh
        .execStream(cmd)
        .then(({ stream, done }) => {
          channel = stream;
          if (expired) {
            stream.close();
            stream.destroy();
            done.catch(() => {});
            return;
          }
          let stderr = '';
          stream.on('data', () => {
            /* 消费 stdout，避免背压 */
          });
          stream.stderr.on('data', (d) => {
            stderr += d.toString('utf8');
          });
          done
            .then(({ code }) => {
              clearTimeout(timer);
              if (code === 0) resolve({ code });
              else reject(new Error(`tar 解包失败(${code}): ${stderr.slice(0, 300)}`));
            })
            .catch((e) => {
              clearTimeout(timer);
              reject(e);
            });
          stream.end(buffer);
        })
        .catch((e) => {
          clearTimeout(timer);
          reject(e);
        });
    });
  }

  _execWithStdout(inst: VmInstance, cmd: string, timeoutMs: number): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      let channel: VmSshStream | undefined;
      let expired = false;
      const timer = setTimeout(() => {
        expired = true;
        try {
          channel?.close();
          channel?.destroy();
        } catch {
          /* closed */
        }
        reject(new Error('Pull timed out'));
      }, timeoutMs);
      inst.ssh
        .execStream(cmd)
        .then(({ stream, done }) => {
          channel = stream;
          if (expired) {
            stream.close();
            stream.destroy();
            done.catch(() => {});
            return;
          }
          const chunks: Buffer[] = [];
          let total = 0;
          let stderr = '';
          const CAP = 512 * 1024 * 1024; // 单批 512MB 上限（分批已保证 16MB）
          stream.on('data', (d) => {
            total += d.length;
            if (total > CAP) {
              try {
                stream.close();
              } catch {
                /* ignore */
              }
              clearTimeout(timer);
              reject(new Error('拉取数据超过上限'));
              return;
            }
            chunks.push(d);
          });
          stream.stderr.on('data', (d) => {
            stderr += d.toString('utf8');
          });
          done
            .then(({ code }) => {
              clearTimeout(timer);
              if (code === 0) resolve(Buffer.concat(chunks));
              else reject(new Error(`tar 打包失败(${code}): ${stderr.slice(0, 300)}`));
            })
            .catch((e) => {
              clearTimeout(timer);
              reject(e);
            });
        })
        .catch((e) => {
          clearTimeout(timer);
          reject(e);
        });
    });
  }
}

module.exports = {
  WorkspaceSync,
  DEFAULT_EXCLUDES,
  BATCH_MAX_BYTES,
  BATCH_MAX_FILES,
  CONFLICT_DIR,
};
