/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * VM 沙盒门面（main.js 只依赖这一层）：
 *   - 把 settings.runtime 翻译成 VmInstance 的构造参数
 *   - 资源状态 / manifest / 下载（aria2）/ 变体切换
 *   - 事件向上冒泡：state / progress / serial / ready / error
 *   - 提供 probe()：给设置页与 Splash 展示"这台机器能不能跑 VM"
 *
 * 注意：真正的实例生命周期在 vm-instance.js；本文件不做业务判断，
 * 只做"配置 ↔ 运行时"的翻译与聚合。
 */

'use strict';

interface AppLike {
  getPath(name: string): string;
  getAppPath(): string;
}

interface VmConfigSettings {
  variant?: string;
  imageVersion?: string | null;
  assetsDir?: string | null;
  workspaceRoot?: string | null;
  syncMaxFileMB?: number | null;
  syncGit?: boolean | null;
  workspaceMount?: string | null;
  mirror?: string | null;
  accel?: string | null;
  allowTcg?: boolean | null;
  smp?: number | null;
  memMB?: number | null;
  netMode?: string | null;
  shutdownOnExit?: boolean | null;
  quickResume?: boolean | null;
  kernelCmdline?: string | null;
  [key: string]: unknown;
}

interface ResolvedVmConfig {
  variant: string;
  imageVersion: string | null;
  assetsDir: string;
  mirror: string;
  accel: string;
  allowTcg: boolean;
  smp: number;
  memMB: number;
  netMode: string;
  shutdownOnExit: boolean;
  quickResume: boolean;
  workspaceRoot?: string | null;
  syncMaxFileMB?: number | null;
  syncGit?: boolean | null;
  workspaceMount?: string | null;
  kernelCmdline?: string | null;
  [key: string]: unknown;
}

interface VmSettings {
  runtime?: {
    location?: string;
    workspaceMode?: string;
    vm?: VmConfigSettings;
    [key: string]: unknown;
  };
  theme?: Record<string, unknown>;
  workspace?: { baseDir?: string | null; [key: string]: unknown };
  [key: string]: unknown;
}

interface RuntimeConfig {
  location: 'vm' | 'host';
  workspaceMode: 'isolated' | 'shared';
  vm: ResolvedVmConfig;
}

interface VmServiceOptions {
  app?: AppLike;
  getSettings?: () => VmSettings;
  persistSettings?: () => unknown;
  aria2?: unknown;
  safeStorage?: unknown;
  getSystemDark?: () => boolean;
}

interface VmPathsLike {
  relUnder(root: string, p: string): string | null;
  isUnder(root: string, p: string): boolean;
  shellQuote(value: unknown): string;
  isVmPath(p: string, options?: { mount?: string; vmRoots?: string[] }): boolean;
}

interface VmFsLike {
  mappingRoots(): Array<[string, string]>;
  resolveVmPath(
    raw: unknown,
    options?: { forWrite?: boolean },
  ):
    | { ok: true; vm: string; [key: string]: unknown }
    | { ok: false; error: string; [key: string]: unknown };
  mapHostToVm(raw: unknown): string | null;
  isVmPath(raw: unknown): boolean;
  mountRoot(): string;
  exists(filePath: string): Promise<boolean>;
  readBuffer(filePath: string): Promise<Buffer>;
  writeBuffer(filePath: string, data: Buffer | string): Promise<string>;
  exec(
    command: string,
    timeoutMs?: number,
  ): Promise<{ ok: boolean; stdout?: string; stderr?: string; [key: string]: unknown }>;
}

interface VmFsConstructor {
  new (options: { vmService: unknown; guestPaths?: boolean }): VmFsLike;
}

interface SyncSkippedItem {
  rel: string;
  reason: string;
  [key: string]: unknown;
}

interface SyncResult {
  ok: boolean;
  error?: string;
  skipped?: SyncSkippedItem[];
  [key: string]: unknown;
}

interface WorkspaceSyncOptions {
  direction?: string;
  reason?: string;
  [key: string]: unknown;
}

interface WorkspaceSyncPairOptions {
  maxFileMB?: number;
  syncGit?: boolean;
  excludes?: unknown[];
  [key: string]: unknown;
}

interface WorkspaceSyncLike {
  hostRoot: string;
  vmMount: string;
  maxFileMB?: number;
  syncGit?: boolean;
  excludes?: unknown[];
  _pairOptions?: WorkspaceSyncPairOptions;
  _explicitOptions?: WorkspaceSyncPairOptions;
  _chain?: Promise<unknown> | null;
  stats: unknown;
  sync(options: WorkspaceSyncOptions): Promise<SyncResult>;
  on(event: string, listener: (...args: unknown[]) => unknown): unknown;
}

interface WorkspaceSyncConstructor {
  new (options: Record<string, unknown>): WorkspaceSyncLike;
}

interface VmInstanceConfig {
  smp?: number;
  memMB?: number;
  netMode?: string;
  tcg?: boolean;
  shutdownOnExit?: boolean;
  quickResume?: boolean;
  kernelCmdline?: string | null;
  [key: string]: unknown;
}

interface VmInstanceSshLike {
  connected?: boolean;
  forwardToHost(
    guestPort: number,
    hostPort: number | null,
  ): Promise<{ hostPort: number; close: () => void }>;
}

interface VmInstanceLike {
  dir?: string | null;
  state: string;
  opts: { imagePath: string; [key: string]: unknown };
  assetsDir?: string | null;
  config: VmInstanceConfig;
  ssh?: VmInstanceSshLike | null;
  _savedState?: { available?: boolean } | null;
  _accelCache?: unknown;
  on(event: string, listener: (...args: unknown[]) => unknown): unknown;
  start(): Promise<unknown>;
  stop(options?: Record<string, unknown>): Promise<unknown>;
  reset(): Promise<unknown>;
  exec(
    command: string,
    opts?: unknown,
  ): Promise<{ ok?: boolean; stdout?: string; stderr?: string; [key: string]: unknown }>;
  shell(opts?: unknown): Promise<unknown>;
  status(): Record<string, unknown>;
}

interface VmInstanceConstructor {
  new (options: Record<string, unknown>): VmInstanceLike;
}

interface GraphicsLike {
  vmService: unknown;
  status: unknown;
  _startingPromise?: Promise<unknown>;
  start(options?: unknown): Promise<unknown>;
  stop(): Promise<unknown>;
  startChromium(opts: unknown): Promise<unknown>;
  disconnect(): unknown;
}

interface AppearanceSyncLike {
  sync(options?: { force?: boolean; [key: string]: unknown }): Promise<unknown>;
  getSystemDark?: () => boolean;
}

interface DownloadTask {
  cancelled: boolean;
  current?: string | null;
}

interface DownloadStatus {
  totalLength?: string | number;
  completedLength?: string | number;
  status: string;
  errorMessage?: string;
  files: Array<{ path: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

interface DownloadManagerLike {
  addUri(url: string, options: Record<string, unknown>): Promise<string>;
  cancel(gid: string, force: boolean): Promise<unknown>;
  tellStatus(gid: string): Promise<DownloadStatus>;
}

interface ForwardEntry {
  guestPort: number;
  hostPort: number;
  createdAt: number;
  close: () => void;
}

interface DownloadOptions {
  url?: unknown;
  dir?: string;
  filename?: unknown;
  mirror?: string | null;
  sha256?: string;
  variant?: string;
  version?: string;
  manifest?: unknown;
  task?: DownloadTask;
  [key: string]: unknown;
}

interface DownloadAllOptions {
  variant?: string;
  mirror?: string | null;
  manifest?: unknown;
  task?: DownloadTask;
  forceQemu?: boolean;
  qemuManifest?: unknown;
  [key: string]: unknown;
}

interface DownloadQemuPackOptions {
  mirror?: string | null;
  manifest?: unknown;
  task?: DownloadTask;
  [key: string]: unknown;
}

interface DownloadResult {
  ok: boolean;
  error?: string;
  version?: string;
  variant?: string;
  dir?: string;
  skipped?: boolean;
  [key: string]: unknown;
}

interface QemuPackInfo {
  dir: string;
  exe: string;
  img: string;
  dataDir: string | null;
  source?: string;
  [key: string]: unknown;
}

interface ManifestOptions {
  mirror?: string | null;
  timeoutMs?: number;
  [key: string]: unknown;
}

interface MountExternalOptions {
  refresh?: boolean;
  preserveGit?: boolean;
}

interface MountExternalResult {
  ok: boolean;
  error?: string;
  hostRoot?: string;
  vmRoot?: string;
  reused?: boolean;
  preserved?: string[];
  skipped?: SyncSkippedItem[];
  [key: string]: unknown;
}

interface HostImportMarker {
  identity?: unknown;
  status?: string;
  [key: string]: unknown;
}

interface BaselineFile {
  hostRoot?: unknown;
  vmMount?: unknown;
  files?: unknown;
  [key: string]: unknown;
}

/** 依次尝试多个镜像前缀拉取清单（CN 网络下 GitHub 直连/单一镜像常失败） */
async function fetchWithFallback<T>(
  fetchFn: (mirror: string) => Promise<T>,
  preferred?: string | null,
): Promise<{ data: T; mirror: string }> {
  const order = [
    ...new Set(
      ([preferred, 'cn', 'cn2', 'cn3', 'official'] as Array<string | null | undefined>).filter(
        Boolean,
      ) as string[],
    ),
  ];
  let lastErr: unknown = null;
  for (const mirror of order) {
    try {
      const data = await fetchFn(mirror);
      if (mirror !== preferred) console.log('[vm] Manifest download switched to mirror:', mirror);
      return { data, mirror };
    } catch (e) {
      lastErr = e;
      console.warn('[vm] Manifest download failed (' + mirror + '):', (e as Error).message);
    }
  }
  throw lastErr || new Error('清单拉取失败');
}
const fetchManifestWithFallback = (mirror?: string | null) =>
  fetchWithFallback((m: string) => images.fetchManifest({ mirror: m }), mirror);
const fetchQemuManifestWithFallback = (mirror?: string | null) =>
  fetchWithFallback((m: string) => images.fetchQemuPackManifest({ mirror: m }), mirror);

const fs: typeof import('node:fs') = require('fs');
const path: typeof import('node:path') = require('path');
const { EventEmitter }: typeof import('node:events') = require('events');

const images = require('./vm-images');
const qemuRuntime = require('./qemu-runtime');
const vmpaths = require('./vm-paths') as VmPathsLike;
const { VmInstance } = require('./vm-instance') as { VmInstance: VmInstanceConstructor };
const { downloadFile, DownloadCancelled } = require('./vm-download');
const { WorkspaceSync } = require('./vm-workspace') as { WorkspaceSync: WorkspaceSyncConstructor };
const { VmGraphics } = require('./vm-graphics');
const { VmAppearanceSync } = require('./vm-theme');

class VmService extends EventEmitter {
  declare app: AppLike;
  declare getSettings: () => VmSettings;
  declare persistSettings: () => unknown;
  declare aria2: unknown;
  declare safeStorage: unknown;
  declare instance: VmInstanceLike | null;
  declare appearanceSync: AppearanceSyncLike;
  declare emergencyHost: boolean;
  declare _download: DownloadTask | null | undefined;
  declare extraHostRoots: string[];
  declare sync: WorkspaceSyncLike | null | undefined;
  declare _terminalSyncs: Map<unknown, unknown> | undefined;
  declare _pairSyncs: Map<string, WorkspaceSyncLike> | undefined;
  declare _syncTimer: ReturnType<typeof setInterval> | null | undefined;
  declare _externMounts: Map<string, string> | undefined;
  declare _pendingExternMounts: Set<string> | undefined;
  declare _externMountTasks: Map<string, Promise<MountExternalResult>> | undefined;
  declare _stopping: Promise<{ ok: boolean }> | null | undefined;
  declare _pollingSync: boolean | undefined;
  declare _manualTransfers: unknown;
  declare _graphics: GraphicsLike | undefined;
  declare _guestDownloads: DownloadManagerLike | undefined;
  declare _forwards: Map<number, ForwardEntry> | undefined;

  /**
   * @param {object} opts { app, getSettings, persistSettings, aria2 }
   */
  constructor(opts: VmServiceOptions = {}) {
    super();
    this.app = opts.app as AppLike;
    this.getSettings = opts.getSettings || (() => ({}));
    this.persistSettings = opts.persistSettings || (() => {});
    this.aria2 = opts.aria2 || null;
    this.safeStorage = opts.safeStorage || null;
    this.instance = null;
    this.appearanceSync = new VmAppearanceSync({
      getInstance: () => this.instance,
      getTheme: () => this.getSettings().theme || {},
      getSystemDark: opts.getSystemDark || (() => false),
    });
    this.emergencyHost = false;
    this._download = null; // { cancelled, current }
    this.extraHostRoots = []; // 额外宿主根（如工作区基目录），映射到同一个 VM 挂载点
  }

  /** 登记额外宿主根（App 工作区基目录等），保证宿主路径 → VM 路径映射完整 */
  addHostRoot(p: unknown): void {
    if (!p) return;
    try {
      const abs = path.resolve(String(p));
      if (!this.extraHostRoots.some((x) => path.resolve(x) === abs)) this.extraHostRoots.push(abs);
    } catch {
      /* ignore */
    }
  }

  // ---------------------------------------------------------------- 配置

  get runtime(): RuntimeConfig {
    const s = this.getSettings();
    const r = s.runtime || {};
    return {
      location: r.location === 'vm' ? 'vm' : 'host',
      workspaceMode: r.workspaceMode === 'isolated' ? 'isolated' : 'shared',
      vm: Object.assign(
        {
          variant: 'base',
          imageVersion: null,
          assetsDir: '',
          mirror: 'cn',
          accel: 'auto',
          allowTcg: true,
          smp: 4,
          memMB: 4096,
          netMode: 'nat',
          shutdownOnExit: true,
          quickResume: true,
        },
        r.vm || {},
      ) as ResolvedVmConfig,
    };
  }

  /** 资源根目录（用户可覆盖；默认 userData/vm） */
  get assetsDir(): string {
    const custom = this.runtime.vm.assetsDir;
    if (custom && String(custom).trim()) return path.resolve(String(custom).trim());
    return path.join(this.app.getPath('userData'), 'vm');
  }

  /** 工作区根目录（宿主侧权威副本；默认 文档/Could-I-Be-Your-Partner） */
  get workspaceRoot(): string | null {
    const custom = this.runtime.vm.workspaceRoot;
    if (custom && String(custom).trim()) return path.resolve(String(custom).trim());
    const wsBase = this.getSettings?.()?.workspace?.baseDir;
    if (wsBase && String(wsBase).trim()) return path.resolve(String(wsBase).trim());
    try {
      return path.join(this.app.getPath('documents'), 'Could-I-Be-Your-Partner');
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- 工作区同步

  /** 惰性创建同步器（宿主工作区 ↔ VM /workspace） */
  workspacePair(
    hostRoot: string,
    vmMount: string,
    options: WorkspaceSyncPairOptions = {},
  ): WorkspaceSyncLike {
    const root = path.resolve(hostRoot);
    const opts: WorkspaceSyncPairOptions = {
      maxFileMB: this.runtime.vm.syncMaxFileMB || 64,
      syncGit: !!this.runtime.vm.syncGit,
      ...options,
    };
    if (vmMount === (this.runtime.vm.workspaceMount || '/workspace'))
      opts.excludes = [...(opts.excludes || []), /^_external(?:\/|$)/];
    const childRoots = new (require('./vm-fs') as { VmFs: VmFsConstructor }).VmFs({
      vmService: this,
    })
      .mappingRoots()
      .map(([child]) => vmpaths.relUnder(root, child))
      .filter((relative) => relative) as string[];
    opts.excludes = [
      ...(opts.excludes || []),
      ...childRoots.map(
        (relative) => new RegExp('^' + relative.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:/|$)'),
      ),
    ];
    const identity: string = require('node:crypto')
      .createHash('sha256')
      .update(root + '\0' + vmMount)
      .digest('hex');
    this._pairSyncs ||= new Map();
    let sync = this._pairSyncs.get(identity);
    if (sync) {
      sync.maxFileMB = opts.maxFileMB;
      sync.syncGit = opts.syncGit;
      sync.excludes = opts.excludes;
      sync._pairOptions = opts;
      sync._explicitOptions = options;
      return sync;
    }
    sync = new WorkspaceSync({
      vmService: this,
      hostRoot: root,
      vmMount,
      instanceDir: this.instance?.dir
        ? path.join(this.instance.dir, 'workspace-pairs', identity)
        : null,
      options: opts,
    });
    sync._pairOptions = opts;
    sync._explicitOptions = options;
    for (const [event, forwarded] of [
      ['warn', 'sync-warn'],
      ['progress', 'sync-progress'],
      ['sync-done', 'sync-done'],
    ])
      sync.on(event, (result: unknown) => this.emit(forwarded, result));
    this._pairSyncs.set(identity, sync);
    if (!this._syncTimer) {
      this._syncTimer = setInterval(() => {
        if (
          this._stopping ||
          this._pollingSync ||
          this._manualTransfers ||
          this._externMountTasks?.size ||
          this.instance?.state !== 'ready' ||
          this.runtime.workspaceMode !== 'shared'
        )
          return;
        this._pollingSync = true;
        (async () => {
          for (const pair of this._pairSyncs!.values()) {
            if (this._stopping) break;
            this.workspacePair(pair.hostRoot, pair.vmMount, pair._explicitOptions);
            const result = await pair.sync({ direction: 'both', reason: 'background' });
            if (!result.ok) this.emit('sync-warn', result.error);
          }
        })()
          .catch((error: unknown) => this.emit('sync-warn', (error as Error).message))
          .finally(() => {
            this._pollingSync = false;
          });
      }, 5000);
      this._syncTimer.unref?.();
    }
    return sync;
  }

  _workspaceSync(): WorkspaceSyncLike | null {
    if (!this.workspaceRoot) return null;
    this.sync = this.workspacePair(
      this.workspaceRoot,
      this.runtime.vm.workspaceMount || '/workspace',
      { excludes: [/^_external(?:\/|$)/] },
    );
    return this.sync;
  }

  /**
   * 把宿主任意目录挂载进 VM：<dir> → /workspace/_external/<name>。
   * 用于 Code 模式打开的项目目录：之后所有 fs/终端/工具都按该映射作用于 VM。
   * 跳过生成文件，单文件默认上限 20MB；IDE 导入保留 Git 并持久识别宿主来源。
   */
  async mountExternalDir(
    hostDir: unknown,
    { refresh = false, preserveGit = false }: MountExternalOptions = {},
  ): Promise<MountExternalResult> {
    if (this._stopping) return { ok: false, error: '虚拟机正在保存或关闭，请稍后重试' };
    if (!String(hostDir || '').trim())
      return { ok: false, error: 'Workspace directory is required' };
    const hostRoot = path.resolve(String(hostDir || ''));
    const key = process.platform === 'win32' ? hostRoot.toLowerCase() : hostRoot;
    // GUI and TUI can request the same import while it is still synchronizing.
    // Serialize its provenance check and transfer, including retries after failure.
    this._externMountTasks ||= new Map();
    const task = (this._externMountTasks.get(key) || Promise.resolve())
      .catch(() => {})
      .then(() => this._mountExternalDir(hostRoot, { refresh, preserveGit }));
    this._externMountTasks.set(key, task);
    try {
      return await task;
    } finally {
      if (this._externMountTasks.get(key) === task) this._externMountTasks.delete(key);
    }
  }

  async _mountExternalDir(
    hostRoot: string,
    { refresh, preserveGit }: { refresh: boolean; preserveGit: boolean },
  ): Promise<MountExternalResult> {
    if (process.platform === 'win32') {
      hostRoot =
        [...(this._externMounts?.keys() || [])].find(
          (root) => root.toLowerCase() === hostRoot.toLowerCase(),
        ) || hostRoot;
    }
    const stat = await fs.promises.stat(hostRoot).catch(() => null);
    if (!stat) return { ok: false, error: 'Workspace directory not found' };
    if (!stat.isDirectory()) return { ok: false, error: 'Workspace is not a directory' };
    const identity: string = require('node:crypto')
      .createHash('sha256')
      .update(process.platform === 'win32' ? hostRoot.toLowerCase() : hostRoot)
      .digest('hex');
    const name = path.basename(hostRoot).replace(/[^\w.-]+/g, '_') || 'ws';
    this._externMounts ||= new Map();
    const prefix = `${this.runtime.vm.workspaceMount || '/workspace'}/_external/${name}-`;
    let vmRoot = this._externMounts.get(hostRoot) || prefix + identity.slice(0, 8);
    if (preserveGit) {
      const git = await fs.promises.stat(path.join(hostRoot, '.git')).catch(() => null);
      if (git && !git.isDirectory())
        return {
          ok: false,
          error:
            'Host Git worktree references cannot be imported. Clone the repository in the VM instead.',
        };
    }
    if (
      this._externMounts.has(hostRoot) &&
      !this._pendingExternMounts?.has(hostRoot) &&
      !refresh &&
      this.runtime.workspaceMode !== 'shared'
    )
      return { ok: true, hostRoot, vmRoot, reused: true };
    const { VmFs } = require('./vm-fs') as { VmFs: VmFsConstructor };
    const io = new VmFs({ vmService: this });
    let exists!: boolean;
    let previous: HostImportMarker | null | undefined;
    const preserved: string[] = [];
    for (let attempt = 0; attempt < 100; attempt++) {
      exists = await io.exists(vmRoot);
      previous = null;
      if (!exists) break;
      try {
        previous = JSON.parse(
          (await io.readBuffer(vmRoot + '/.cibyp-host-import')).toString('utf8'),
        );
      } catch (error) {
        // A disconnected SFTP session is not an unknown directory. Propagate
        // transport failures rather than allocating fresh copies on every retry.
        if (
          !(error instanceof SyntaxError) &&
          !(['ENOENT', 2] as unknown[]).includes((error as { code?: unknown }).code)
        )
          throw error;
      }
      if (previous?.identity === identity) break;
      // Older/interrupted imports may have a durable sync baseline but no marker.
      if (!previous?.identity && this.instance?.dir) {
        const pairIdentity: string = require('node:crypto')
          .createHash('sha256')
          .update(hostRoot + '\0' + vmRoot)
          .digest('hex');
        try {
          const baseline = JSON.parse(
            await fs.promises.readFile(
              path.join(this.instance.dir, 'workspace-pairs', pairIdentity, 'sync-baseline.json'),
              'utf8',
            ),
          ) as BaselineFile;
          if (baseline.hostRoot === hostRoot && baseline.vmMount === vmRoot && baseline.files) {
            previous = { identity, status: 'pending' };
            break;
          }
        } catch (error) {
          if (!(error instanceof SyntaxError) && (error as { code?: unknown }).code !== 'ENOENT')
            throw error;
        }
      }
      preserved.push(vmRoot);
      // Never adopt/overwrite unowned guest contents. A deterministic full-hash
      // alternative can be found and reused again after an App restart.
      vmRoot = prefix + identity + (attempt ? '-' + (attempt + 1) : '');
      if (attempt === 99) return { ok: false, error: 'Cannot find a safe VM import directory' };
    }
    if (!exists) {
      const made = await io.exec(
        `mkdir -p -- ${vmpaths.shellQuote(path.posix.dirname(vmRoot))} && mkdir -- ${vmpaths.shellQuote(vmRoot)}`,
        20000,
      );
      if (!made.ok) return { ok: false, error: made.stderr || 'Cannot create VM import directory' };
    }
    const marker = vmRoot + '/.cibyp-host-import';
    const writeMarker = async (status: string): Promise<void> => {
      await io.writeBuffer(
        marker + '.tmp',
        Buffer.from(JSON.stringify({ identity, hostRoot, status }) + '\n'),
      );
      const moved = await io.exec(
        `mv -f -- ${vmpaths.shellQuote(marker + '.tmp')} ${vmpaths.shellQuote(marker)}`,
        20000,
      );
      if (!moved.ok) throw new Error(moved.stderr || 'Cannot save VM import source');
    };
    // Claim before transferring, and remember incomplete transfers across restarts.
    await writeMarker('pending');
    this._externMounts.set(hostRoot, vmRoot);
    const pairIdentity: string = require('node:crypto')
      .createHash('sha256')
      .update(hostRoot + '\0' + vmRoot)
      .digest('hex');
    const existingPair = this._pairSyncs?.has(pairIdentity);
    let completed = false;
    let skipped: SyncSkippedItem[] = [];
    try {
      const sync = this.workspacePair(hostRoot, vmRoot, {
        syncGit: preserveGit || !!this.runtime.vm.syncGit,
      });
      if (
        !exists ||
        refresh ||
        previous?.status === 'pending' ||
        this.runtime.workspaceMode === 'shared'
      ) {
        const result = await sync.sync({
          direction: 'both',
          reason: exists ? 'external-refresh' : 'external-import',
        });
        if (!result.ok) return result;
        skipped = result.skipped || [];
        if (skipped.length)
          this.emit(
            'sync-warn',
            'Some workspace files are unavailable and will be retried: ' +
              skipped.map((item) => item.rel).join(', '),
          );
      }
      const pending = skipped.some((item) => /^unavailable-/.test(item.reason));
      await writeMarker(pending ? 'pending' : 'ready');
      this._pendingExternMounts ||= new Set();
      if (pending) this._pendingExternMounts.add(hostRoot);
      else this._pendingExternMounts.delete(hostRoot);
      completed = true;
      if (preserved.length)
        this.emit(
          'sync-warn',
          'Unverified VM import directories were preserved; using ' +
            vmRoot +
            ': ' +
            preserved.join(', '),
        );
      return { ok: true, hostRoot, vmRoot, reused: exists, preserved, skipped };
    } finally {
      if (!completed) {
        this._externMounts.delete(hostRoot);
        if (!existingPair) this._pairSyncs?.delete(pairIdentity);
      }
    }
  }

  externalPair(raw: string): [string, string] | undefined {
    const entries = [...(this._externMounts || new Map<string, string>()).entries()].sort(
      (a, b) => Math.max(b[0].length, b[1].length) - Math.max(a[0].length, a[1].length),
    );
    return entries.find(
      ([host, vm]) =>
        vmpaths.relUnder(host, raw) !== null || raw === vm || raw.startsWith(vm + '/'),
    );
  }

  async pullExternalDir(
    raw: unknown,
    { force = false }: { force?: boolean } = {},
  ): Promise<SyncResult | { ok: boolean; pulled: number; skipped: string }> {
    if (!this._externMounts?.size) return { ok: true, pulled: 0, skipped: 'no-mounts' };
    if (this.runtime.workspaceMode !== 'shared' && !force)
      return { ok: true, pulled: 0, skipped: 'isolated' };
    const pair = this.externalPair(String(raw || ''));
    if (!pair) return { ok: true, pulled: 0, skipped: 'not-external' };
    const sync =
      [...(this._pairSyncs || new Map<string, WorkspaceSyncLike>()).values()].find(
        (item) => item.hostRoot === pair[0] && item.vmMount === pair[1],
      ) || this.workspacePair(pair[0], pair[1]);
    return sync.sync({ direction: 'pull', reason: force ? 'external-export' : 'external-tool' });
  }

  /** 该路径是否应按"VM 内路径"处理（统一判定，见 vm-paths.js） */
  isVmPath(p: unknown): boolean {
    const s = String(p || '');
    if (!s.startsWith('/')) return false;
    const paths = require('./vm-paths') as VmPathsLike;
    // 1) 命中宿主映射根 → 必为宿主路径（新建文件也算，POSIX 上尤为重要）
    try {
      const hostRoots: string[] = [];
      const wsRoot = this.workspaceRoot;
      if (wsRoot) hostRoots.push(path.resolve(wsRoot));
      for (const extra of this.extraHostRoots || []) if (extra) hostRoots.push(path.resolve(extra));
      if (this._externMounts) for (const [h] of this._externMounts) hostRoots.push(path.resolve(h));
      for (const h of hostRoots) {
        if (paths.isUnder(h, s)) return false;
      }
    } catch {
      /* ignore */
    }
    const mount = (this.runtime.vm && this.runtime.vm.workspaceMount) || '/workspace';
    const vmRoots: string[] = [];
    if (this._externMounts) for (const [, v] of this._externMounts) vmRoots.push(v);
    return paths.isVmPath(s, { mount, vmRoots });
  }

  /** 宿主路径 → VM 路径（未同步/未就绪时退化为 /workspace） */
  toVmPath(hostPath: unknown): string {
    try {
      const raw = String(hostPath || '');
      if (!raw) return raw;
      if (this.isVmPath(raw)) return raw; // 已是 VM 内路径（幂等）
      const paths = require('./vm-paths') as VmPathsLike;
      if (this._externMounts && this._externMounts.size) {
        for (const [hostRoot, vmRoot] of this._externMounts) {
          const rel = paths.relUnder(hostRoot, raw);
          if (rel !== null) return rel ? `${vmRoot}/${rel}` : vmRoot;
        }
      }
      return (
        new (require('./vm-fs') as { VmFs: VmFsConstructor }).VmFs({ vmService: this }).mapHostToVm(
          raw,
        ) || '/workspace'
      );
    } catch {
      return '/workspace';
    }
  }

  /** VM 路径 → 宿主路径 */
  toHostPath(vmPath: unknown): string | null {
    try {
      if (this._externMounts && this._externMounts.size) {
        const p = String(vmPath || '');
        for (const [hostRoot, vmRoot] of this._externMounts) {
          if (p === vmRoot || p.startsWith(vmRoot + '/')) {
            const rel = p.slice(vmRoot.length).replace(/^\/+/, '');
            return rel ? path.join(hostRoot, ...rel.split('/')) : hostRoot;
          }
        }
      }
      const mappings = new (require('./vm-fs') as { VmFs: VmFsConstructor }).VmFs({
        vmService: this,
      })
        .mappingRoots()
        .sort((a, b) => b[1].length - a[1].length);
      const p = path.posix.normalize(String(vmPath || ''));
      for (const [host, vm] of mappings)
        if (p === vm || p.startsWith(vm + '/'))
          return path.join(host, ...p.slice(vm.length).split('/').filter(Boolean));
      return null;
    } catch {
      return null;
    }
  }

  /**
   * 同步工作区（shared 模式）。
   * @param {object} opts { direction: 'both'|'push'|'pull', reason }
   */
  async syncWorkspace(opts: WorkspaceSyncOptions = {}): Promise<SyncResult> {
    if (this._stopping) return { ok: false, error: '虚拟机正在保存或关闭，请稍后重试' };
    if (this.runtime.workspaceMode !== 'shared') {
      return { ok: false, error: '当前为独立工作区模式（不自动同步）', mode: 'isolated' };
    }
    const sync = this._workspaceSync();
    if (!sync) return { ok: false, error: '工作区根目录未就绪' };
    if (!this.instance || this.instance.state !== 'ready')
      return { ok: false, error: '虚拟机未就绪' };
    return sync.sync(opts);
  }

  /** Prepare the actual session directory before an interactive shell is opened. */
  async prepareTerminalDirectory(hostOrVmPath: unknown): Promise<string> {
    if (!this.instance || this.instance.state !== 'ready') await this.start();
    const { VmFs } = require('./vm-fs') as { VmFs: VmFsConstructor };
    const vmFs = new VmFs({ vmService: this });
    const mount = this.runtime.vm.workspaceMount || '/workspace';
    const raw = String(hostOrVmPath || mount);
    const target = vmFs.resolveVmPath(raw);
    if (!target.ok) throw new Error(target.error);
    if (this.runtime.workspaceMode === 'shared') {
      const external = this.externalPair(raw);
      const extra = vmFs
        .mappingRoots()
        .find(([root, mount]) =>
          !vmFs.isVmPath(raw)
            ? vmpaths.isUnder(root, raw)
            : target.vm === mount || target.vm.startsWith(mount + '/'),
        );
      let synced: SyncResult;
      if (external) {
        const sync =
          [...(this._pairSyncs || new Map<string, WorkspaceSyncLike>()).values()].find(
            (item) => item.hostRoot === external[0] && item.vmMount === external[1],
          ) || this.workspacePair(...external);
        synced = await sync.sync({ direction: 'both', reason: 'terminal-open' });
      } else if (extra && path.resolve(extra[0]) !== path.resolve(this.workspaceRoot as string)) {
        const prepared = await this.instance!.exec('mkdir -p -- ' + vmpaths.shellQuote(extra[1]), {
          timeoutMs: 20000,
        });
        if (!prepared.ok) throw new Error(prepared.stderr || 'Cannot prepare VM workspace');
        synced = await this.workspacePair(extra[0], extra[1]).sync({
          direction: 'both',
          reason: 'terminal-open',
        });
      } else synced = await this.syncWorkspace({ direction: 'both', reason: 'terminal-open' });
      if (!synced.ok) throw new Error(synced.error || '工作区同步失败');
    }
    // File synchronization does not transfer empty folders. Create mapped workspace
    // directories explicitly, but do not create arbitrary guest system directories.
    const isWorkspace =
      target.vm === mount || target.vm.startsWith(mount.replace(/\/+$/, '') + '/');
    const quoted = vmpaths.shellQuote(target.vm);
    const command = `${isWorkspace ? `mkdir -p -- ${quoted} && ` : ''}test -d ${quoted} && test -x ${quoted}`;
    const checked = await this.instance!.exec(command, { timeoutMs: 20000 });
    if (!checked.ok)
      throw new Error(
        `无法进入虚拟机工作目录 ${target.vm}: ${checked.stderr || '目录不存在或没有访问权限'}`,
      );
    return target.vm;
  }

  syncStats(): unknown {
    return this.sync ? this.sync.stats : { lastSyncAt: null, baselineFiles: 0 };
  }

  get variant(): string {
    return images.variantById(this.runtime.vm.variant).id;
  }

  /** 当前变体已安装的镜像版本（取最新可用） */
  installedVersion(): string | null {
    const st = images.localStatus(this.assetsDir, { variant: this.variant });
    return st.selected ? st.selected.version : null;
  }

  // ---------------------------------------------------------------- 状态

  /** 资源与加速探测（设置页 / Splash 展示） */
  async probe(): Promise<Record<string, unknown>> {
    const paths = images.assetPaths(this.assetsDir, { variant: this.variant });
    const qemuDir = qemuRuntime.resolveQemuDir({
      assetsDir: this.assetsDir,
      resourcesPath: process.resourcesPath,
      appPath: this.app.getAppPath(),
    });
    const ga = images.guestArch(process.arch);
    const qemu = qemuDir ? qemuRuntime.inspectQemuDir(qemuDir.dir, ga) : null;
    const out: Record<string, unknown> = {
      assetsDir: this.assetsDir,
      qemuDir: qemuDir ? qemuDir.dir : null,
      qemuSource: qemuDir ? qemuDir.source : null,
      qemuVersion: qemu ? qemuRuntime.qemuVersion(qemu.exe) : null,
      guestArch: ga,
      accel: null,
      variants: images.VARIANTS.map((v: Record<string, unknown>) => ({
        ...v,
        status: images.localStatus(this.assetsDir, { variant: v.id }),
      })),
    };
    if (qemu) {
      const allowTcg = this.runtime.vm.allowTcg !== false;
      out.accel = qemuRuntime.detectAccel({
        exe: qemu.exe,
        guestArch: ga,
        dataDir: qemu.dataDir,
        allowTcg,
      });
    }
    return out;
  }

  status(): Record<string, unknown> {
    const inst = this.instance;
    const base = {
      location: this.runtime.location,
      workspaceMode: this.runtime.workspaceMode,
      variant: this.variant,
      assetsDir: this.assetsDir,
      workspaceRoot: this.workspaceRoot,
      sync: this.syncStats(),
      emergencyHost: this.emergencyHost,
      inst: inst ? inst.status() : { state: 'idle', progress: 0, detail: null },
    };
    return base;
  }

  // ---------------------------------------------------------------- 生命周期

  _ensureInstance(): VmInstanceLike {
    if (this.instance && !['idle', 'failed'].includes(this.instance.state)) return this.instance;
    const st = images.localStatus(this.assetsDir, { variant: this.variant });
    const selected = this.runtime.vm.imageVersion
      ? st.versions.find(
          (v: { version?: string; ok?: boolean }) =>
            v.version === this.runtime.vm.imageVersion && v.ok,
        ) || st.selected
      : st.selected;
    if (!selected) {
      const err = new Error(
        'CIBYP-VM-OS 镜像未下载（设置 → 虚拟机沙盒 → 下载）',
      ) as NodeJS.ErrnoException;
      err.code = qemuRuntime.VM_SANDBOX_UNAVAILABLE;
      throw err;
    }
    if (
      this.instance &&
      this.instance.opts.imagePath === selected.image &&
      this.instance.assetsDir === this.assetsDir
    )
      return this.instance;
    // Each image gets a persistent disk. Keep compatible legacy instances, and
    // leave older image disks untouched when installing a new OS version.
    let instanceName =
      'default-' +
      require('crypto')
        .createHash('sha256')
        .update(path.resolve(selected.image))
        .digest('hex')
        .slice(0, 16);
    try {
      const legacy = JSON.parse(
        fs.readFileSync(path.join(this.assetsDir, 'instances', 'default', 'instance.json'), 'utf8'),
      );
      if (legacy.imagePath && path.resolve(legacy.imagePath) === path.resolve(selected.image))
        instanceName = 'default';
    } catch {
      /* No compatible legacy instance. */
    }
    this.sync = null;
    this._terminalSyncs = new Map();
    this._pairSyncs = new Map();
    if (this._syncTimer) clearInterval(this._syncTimer);
    this._syncTimer = null;
    this._externMounts = new Map();
    const inst = new VmInstance({
      assetsDir: this.assetsDir,
      imagePath: selected.image,
      kernelPath: selected.kernel,
      initrdPath: selected.initrd,
      variant: this.variant,
      version: selected.version,
      appPath: this.app.getAppPath(),
      instanceName,
      safeStorage: this.safeStorage,
      config: {
        smp: this.runtime.vm.smp,
        memMB: this.runtime.vm.memMB,
        netMode: this.runtime.vm.netMode,
        tcg: this.runtime.vm.allowTcg !== false,
        shutdownOnExit: this.runtime.vm.shutdownOnExit !== false,
        quickResume: this.runtime.vm.quickResume !== false,
        kernelCmdline: this.runtime.vm.kernelCmdline || null,
      },
    });
    for (const ev of ['state', 'serial', 'ready', 'error', 'exit']) {
      inst.on(ev, (payload: unknown) => this.emit(ev, payload));
    }
    // shared 模式：VM 就绪后做一次全量双向同步（后台执行，不阻塞启动）
    inst.on('ready', () => {
      this.syncAppearance({ force: true }).catch((error: unknown) =>
        console.warn('[vm] Appearance synchronization failed:', (error as Error).message),
      );
      if (this.runtime.workspaceMode !== 'shared') return;
      setTimeout(() => {
        this.syncWorkspace({ direction: 'both', reason: 'boot' }).catch(() => {});
      }, 500);
    });
    this.instance = inst;
    return inst;
  }

  async start(): Promise<unknown> {
    if (this._stopping) await this._stopping;
    const inst = this._ensureInstance();
    if (['idle', 'failed'].includes(inst.state)) {
      Object.assign(inst.config, {
        smp: this.runtime.vm.smp,
        memMB: this.runtime.vm.memMB,
        netMode: this.runtime.vm.netMode,
        tcg: this.runtime.vm.allowTcg !== false,
        kernelCmdline: this.runtime.vm.kernelCmdline || null,
        quickResume: this.runtime.vm.quickResume !== false,
      });
      inst._accelCache = null;
    }
    return inst.start();
  }

  syncAppearance(options?: { force?: boolean; [key: string]: unknown }): Promise<unknown> {
    return this.appearanceSync.sync(options);
  }

  stop(options: { force?: boolean; [key: string]: unknown } = {}): Promise<{ ok: boolean }> {
    if (this._stopping) return this._stopping;
    this._stopping = (async () => {
      if (!this.instance) return { ok: true };
      // Keep the VM desktop processes in saved RAM; only release host tunnels.
      // A normal shutdown still tears down the graphics service as before.
      const quickResume = this.runtime.vm.quickResume !== false && !options.force;
      if (this.instance.config) this.instance.config.quickResume = quickResume;
      await Promise.all([
        ...[...(this._pairSyncs?.values() || [])].map((pair) => pair._chain?.catch(() => {})),
        ...[...(this._externMountTasks?.values() || [])].map((task) => task.catch(() => {})),
      ]);
      if (this._graphics?._startingPromise) await this._graphics._startingPromise.catch(() => {});
      if (quickResume && this.instance._savedState?.available) this._graphics?.disconnect();
      else await this.graphicsStop();
      for (const port of [...(this._forwards || new Map()).keys()]) this.unforwardPort(port);
      await this.instance.stop({ ...options, quickResume });
      return { ok: true };
    })().finally(() => {
      this._stopping = null;
    });
    return this._stopping!;
  }

  async reset(): Promise<{ ok: boolean }> {
    const inst = this._ensureInstance();
    await this.graphicsStop();
    await inst.reset();
    this.sync = null;
    this._terminalSyncs = new Map();
    this._pairSyncs = new Map();
    if (this._syncTimer) clearInterval(this._syncTimer);
    this._syncTimer = null;
    this._externMounts = new Map();
    return { ok: true };
  }

  /** 执行命令（VM 内） */
  async exec(command: string, opts?: unknown): Promise<unknown> {
    const inst = this._ensureInstance();
    return inst.exec(command, opts);
  }

  /** 打开 VM PTY（终端面板用） */
  async shell(opts?: unknown): Promise<unknown> {
    const inst = this._ensureInstance();
    return inst.shell(opts);
  }

  // ---------------------------------------------------------------- 图形环境（P4）

  /** 连接镜像内的 Wayland 桌面；旧镜像保留 X11 兼容路径。 */
  graphicsController(): GraphicsLike {
    if (!this._graphics || this._graphics.vmService !== this) {
      this._graphics = new VmGraphics({ vmService: this });
      this._graphics!.vmService = this;
    }
    return this._graphics!;
  }

  async graphicsStart(opts: Record<string, unknown> = {}): Promise<unknown> {
    const g = this.graphicsController();
    return g.start({ onProgress: (p: unknown) => this.emit('graphics-progress', p) });
  }

  async graphicsStop(): Promise<unknown> {
    if (!this._graphics) return { ok: true };
    return this._graphics.stop();
  }

  graphicsStatus(): unknown {
    return this._graphics ? this._graphics.status : { running: false, chromium: false };
  }

  async graphicsChromium(opts: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.instance || this.instance.state !== 'ready') await this.start();
    const g = this.graphicsController();
    await g.start();
    return g.startChromium(opts);
  }

  // ---------------------------------------------------------------- 虚拟机内下载（aria2 + GitHub 加速镜像）

  /**
   * 把远程文件下载并落到虚拟机里（宿主用 aria2 下载 → 推入 VM）。
   * @param {object} opts { url, dir（VM 内目录，默认 /workspace）、filename、mirror、sha256 }
   */
  downloadsController(): DownloadManagerLike {
    if (!this._guestDownloads)
      this._guestDownloads = new (require('./vm-download-manager').VmDownloadManager)(this);
    return this._guestDownloads!;
  }

  async downloadFileToVm(opts: DownloadOptions = {}): Promise<DownloadResult> {
    const url = String(opts.url || '').trim();
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: '请填写 http(s) 链接' };
    const finalUrl: string = images.applyMirrorToUrl(
      url,
      opts.mirror || this.runtime.vm.mirror || 'official',
    );
    const name = String(
      opts.filename ||
        decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() as string) ||
        `download-${Date.now()}`,
    ).replace(/[\\/]/g, '_');
    const manager = this.downloadsController();
    if (this._download) return { ok: false, error: '已有下载任务进行中' };
    const task: DownloadTask = { cancelled: false };
    this._download = task;
    try {
      const gid = await manager.addUri(finalUrl, {
        dir: opts.dir || '/workspace',
        out: name,
        checksum: opts.sha256 ? 'sha-256=' + opts.sha256 : undefined,
      });
      const deadline = Date.now() + 600000;
      while (Date.now() < deadline) {
        if (task.cancelled) {
          await manager.cancel(gid, true);
          throw new DownloadCancelled();
        }
        const status = await manager.tellStatus(gid);
        this.emit('progress', {
          phase: 'download',
          kind: 'vm-file',
          filename: name,
          percent: Number(status.totalLength)
            ? (Number(status.completedLength) / Number(status.totalLength)) * 100
            : 0,
        });
        if (status.status === 'complete')
          return {
            ok: true,
            location: 'vm',
            path: status.files[0].path,
            size: Number(status.completedLength),
            filename: name,
          };
        if (status.status === 'error' || status.status === 'removed')
          throw new Error(status.errorMessage || status.status);
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
      await manager.cancel(gid, true);
      throw new Error('VM 下载超时');
    } catch (error) {
      return {
        ok: false,
        location: 'vm',
        error: error instanceof DownloadCancelled ? '已取消' : (error as Error).message,
      };
    } finally {
      this._download = null;
    }
  }

  // ---------------------------------------------------------------- 端口预览

  /**
   * 把 VM 内服务端口映射到宿主 loopback（用于在宿主浏览器/内置浏览器预览）。
   * @param {number} guestPort
   * @param {number|null} hostPort
   */
  async forwardPort(
    guestPort: number,
    hostPort: number | null = null,
  ): Promise<{ guestPort: number; hostPort: number; url: string }> {
    const inst = this._ensureInstance();
    if (!inst.ssh || !inst.ssh.connected) throw new Error('虚拟机未就绪');
    const entry = await inst.ssh.forwardToHost(guestPort, hostPort);
    this._forwards = this._forwards || new Map();
    this._forwards.set(entry.hostPort, {
      guestPort,
      hostPort: entry.hostPort,
      createdAt: Date.now(),
      close: entry.close,
    });
    this.emit('forward-added', { guestPort, hostPort: entry.hostPort });
    return { guestPort, hostPort: entry.hostPort, url: `http://127.0.0.1:${entry.hostPort}/` };
  }

  unforwardPort(hostPort: number): { ok: boolean; error?: string } {
    if (!this._forwards || !this._forwards.has(hostPort))
      return { ok: false, error: '该端口未在转发列表中' };
    const e = this._forwards.get(hostPort)!;
    try {
      e.close();
    } catch {
      /* ignore */
    }
    this._forwards.delete(hostPort);
    this.emit('forward-removed', { guestPort: e.guestPort, hostPort });
    return { ok: true };
  }

  listForwards(): Array<Omit<ForwardEntry, 'close'>> {
    if (!this._forwards) return [];
    return [...this._forwards.values()].map(({ close, ...rest }) => rest);
  }

  /** 紧急切回本机（本次运行生效；不写 settings） */
  emergencyHostMode(): { ok: boolean } {
    this.emergencyHost = true;
    this.emit('emergency-host');
    return { ok: true };
  }

  // ---------------------------------------------------------------- 资源

  variants(): Array<Record<string, unknown>> {
    const current = this.variant;
    return images.VARIANTS.map(
      (v: {
        id: string;
        label?: string;
        desc?: string;
        limitMB?: number;
        diskGB?: number;
        default?: unknown;
      }) => ({
        id: v.id,
        label: v.label,
        desc: v.desc,
        limitMB: v.limitMB,
        diskGB: v.diskGB,
        default: !!v.default,
        installed: images.localStatus(this.assetsDir, { variant: v.id }).installed,
      }),
    );
  }

  assetsStatus(variant?: string | null): unknown {
    return images.localStatus(this.assetsDir, { variant: variant || this.variant });
  }

  async manifest(opts: ManifestOptions = {}): Promise<{ ok: boolean; manifest: unknown }> {
    const mirror = opts.mirror || this.runtime.vm.mirror || 'official';
    const manifest = await images.fetchManifest({ mirror, timeoutMs: opts.timeoutMs || 20000 });
    return { ok: true, manifest };
  }

  cancelDownload(): { ok: boolean; error?: string } {
    if (this._download) {
      this._download.cancelled = true;
      return { ok: true };
    }
    return { ok: false, error: '没有进行中的下载' };
  }

  /** 当前平台是否已安装 QEMU 运行时包 */
  qemuPackInstalled(): QemuPackInfo | null {
    const dir = qemuRuntime.resolveQemuDir({
      assetsDir: this.assetsDir,
      resourcesPath: process.resourcesPath,
      appPath: this.app.getAppPath(),
    });
    if (!dir) return null;
    const info = qemuRuntime.inspectQemuDir(dir.dir, images.guestArch(process.arch));
    return info ? { ...info, source: dir.source } : null;
  }

  /**
   * 下载并安装 QEMU 运行时包（裁剪版 zip，含 sha256 校验与解压自检）。
   * @param {object} opts { mirror, manifest }
   */
  async downloadQemuPack(opts: DownloadQemuPackOptions = {}): Promise<DownloadResult> {
    const mirror = opts.mirror || this.runtime.vm.mirror || 'official';
    const task: DownloadTask = opts.task || { cancelled: false };
    const manifest = opts.manifest || (await images.fetchQemuPackManifest({ mirror }));
    const pack = images.pickQemuPack(manifest, { mirror });
    const key = images.platformKey(process.platform, process.arch);
    const zipPath = path.join(
      this.assetsDir,
      'downloads',
      path.basename(new URL(pack.downloadUrl).pathname) || `cibyp-qemu-${key}.zip`,
    );
    this.emit('progress', {
      phase: 'start',
      kind: 'qemu',
      version: pack.qemuVersion,
      variant: 'qemu-pack',
    });
    await downloadFile({
      url: pack.downloadUrl,
      dest: zipPath,
      sha256: pack.sha256,
      aria2: this.aria2,
      isCancelled: () => !!task.cancelled,
      onProgress: (p: Record<string, unknown>) =>
        this.emit('progress', { phase: 'download', kind: 'qemu', version: pack.qemuVersion, ...p }),
    });
    if (task.cancelled) throw new DownloadCancelled();

    // 解压到 <assetsDir>/qemu/<platform-arch>/（先解压到临时目录，成功后再替换，避免半成品）
    this.emit('progress', { phase: 'extract', kind: 'qemu', percent: 100 });
    const targetDir = path.join(this.assetsDir, 'qemu', key);
    const tmpDir = path.join(this.assetsDir, 'qemu', `.tmp-${key}-${Date.now()}`);
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      const AdmZip = require('adm-zip');
      const zip = new AdmZip(zipPath);
      // 第三个参数 keepOriginalPermission：macOS/Linux 必须保留 unix 执行位，否则 qemu 二进制 EACCES
      try {
        zip.extractAllTo(tmpDir, true, true);
      } catch {
        zip.extractAllTo(tmpDir, true);
      }
      if (process.platform !== 'win32') {
        // 兜底：Windows 打的 zip 通常没有 unix 权限位 → 显式给可执行位
        const fixExec = (dir: string): void => {
          for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) {
              fixExec(p);
              continue;
            }
            if (/^(qemu-system-|qemu-img$)/.test(e.name) || e.name === 'qemu-img') {
              try {
                fs.chmodSync(p, 0o755);
              } catch {
                /* ignore */
              }
            }
          }
        };
        fixExec(tmpDir);
        if (process.platform === 'darwin') {
          // Apple Silicon 上未签名的 Mach-O 会被内核拒绝；去 quarantine + ad-hoc 签名（失败不阻断）
          const { execFile } = require('child_process');
          try {
            execFile('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', tmpDir], () => {});
          } catch {
            /* ignore */
          }
          try {
            execFile('/usr/bin/codesign', ['--force', '--sign', '-', tmpDir], () => {});
          } catch {
            /* ignore */
          }
        }
      }
      // 自检：确认二进制可执行且能用
      const info = qemuRuntime.inspectQemuDir(tmpDir, images.guestArch(process.arch));
      if (!info) throw new Error('解压后未找到 qemu-system-* / qemu-img（包结构异常）');
      const ver = qemuRuntime.qemuVersion(info.exe);
      if (!ver) {
        const hint =
          process.platform === 'win32'
            ? '缺少依赖 DLL（Microsoft Visual C++ 运行库）'
            : process.platform === 'darwin'
              ? '二进制不可执行或缺少依赖（已被 Gatekeeper 拦截 / 依赖 dylib 缺失 / 需要 chmod +x）'
              : '二进制不可执行或缺少依赖（需要 chmod +x / glibc 版本或共享库缺失）';
        throw new Error('解压后的 QEMU 无法运行：' + hint);
      }
      fs.rmSync(targetDir, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(targetDir), { recursive: true });
      fs.renameSync(tmpDir, targetDir);
      // rename 后再自检一次（跨设备/权限变化时能尽早发现）
      const finalInfo = qemuRuntime.inspectQemuDir(targetDir, images.guestArch(process.arch));
      if (finalInfo && !qemuRuntime.qemuVersion(finalInfo.exe)) {
        throw new Error('QEMU 安装后无法执行（权限/依赖问题），请查看设置页的自检输出');
      }
      this.emit('progress', { phase: 'done', kind: 'qemu', percent: 100, version: ver });
      return { ok: true, dir: targetDir, version: ver, qemuVersion: ver };
    } catch (e) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      throw e;
    }
  }

  /**
   * 一键准备运行时：QEMU 包（缺则下载）+ 镜像变体（缺则下载）。
   * @param {object} opts { variant, mirror, manifest }
   */
  async downloadAll(opts: DownloadAllOptions = {}): Promise<DownloadResult> {
    if (this._download) return { ok: false, error: '已有下载任务进行中' };
    const task: DownloadTask = opts.task || { cancelled: false, current: null };
    if (!opts.task) this._download = task;
    try {
      const mirror = opts.mirror || this.runtime.vm.mirror || 'official';
      const results: { qemu: DownloadResult | null; image: DownloadResult | null } = {
        qemu: null,
        image: null,
      };
      // 1) QEMU 运行时
      const qemu = this.qemuPackInstalled();
      if (!qemu || opts.forceQemu) {
        task.current = 'qemu';
        const packManifest =
          opts.qemuManifest || (await fetchQemuManifestWithFallback(mirror)).data;
        results.qemu = await this.downloadQemuPack({ mirror, manifest: packManifest, task });
      } else {
        results.qemu = { ok: true, skipped: true, dir: qemu.dir };
        this.emit('progress', { phase: 'done', kind: 'qemu', percent: 100, skipped: true });
      }
      if (task.cancelled) throw new DownloadCancelled();
      // 2) 镜像
      task.current = 'image';
      results.image = await this.download({
        variant: opts.variant,
        mirror,
        manifest: opts.manifest,
        task,
      });
      if (!results.image.ok && !(results.image.error || '').includes('已取消')) {
        return { ok: false, error: results.image.error, results };
      }
      if (task.cancelled) throw new DownloadCancelled();
      return { ok: true, results, version: results.image.version, variant: results.image.variant };
    } catch (e) {
      if (e instanceof DownloadCancelled || (e as { code?: string }).code === 'DOWNLOAD_CANCELLED')
        return { ok: false, error: '已取消' };
      return { ok: false, error: (e as Error).message };
    } finally {
      this._download = null;
    }
  }

  /**
   * 下载指定变体的镜像 + 内核 + initrd（幂等，sha256 校验）。
   * @param {object} opts { variant, version, mirror, manifest }
   */
  async download(opts: DownloadOptions = {}): Promise<DownloadResult> {
    // opts.task：由 downloadAll 传入（共享同一个任务，避免"已有下载任务进行中"误挡）
    if (!opts.task && this._download) return { ok: false, error: '已有下载任务进行中' };
    const variant = images.variantById(opts.variant || this.variant).id;
    const mirror = opts.mirror || this.runtime.vm.mirror || 'official';
    const task: DownloadTask = opts.task || { cancelled: false, current: null };
    this._download = task;
    try {
      const manifest = opts.manifest || (await fetchManifestWithFallback(mirror)).data;
      const picked = images.pickArtifacts(manifest, { variant, mirror });
      const verDir = path.join(this.assetsDir, 'images', variant, picked.version);
      fs.mkdirSync(verDir, { recursive: true });
      const ga = picked.arch;
      const targets = [
        {
          kind: 'image',
          url: picked.image.downloadUrl,
          dest: path.join(verDir, `cibyp-vmos-${picked.version}-${variant}-${ga}.qcow2`),
          sha256: picked.image.sha256,
          size: picked.image.size,
          weight: 0.9,
        },
        {
          kind: 'kernel',
          url: picked.kernel.downloadUrl,
          dest: path.join(verDir, `vmlinuz-${ga}`),
          sha256: picked.kernel.sha256,
          size: picked.kernel.size,
          weight: 0.05,
        },
        {
          kind: 'initrd',
          url: picked.initrd.downloadUrl,
          dest: path.join(verDir, `initrd-${ga}.img`),
          sha256: picked.initrd.sha256,
          size: picked.initrd.size,
          weight: 0.05,
        },
      ];
      for (const t of targets) {
        if (task.cancelled) throw new DownloadCancelled();
        task.current = t.kind;
        this.emit('progress', { phase: 'start', kind: t.kind, version: picked.version, variant });
        await downloadFile({
          url: t.url,
          dest: t.dest,
          sha256: t.sha256,
          size: t.size,
          aria2: this.aria2,
          isCancelled: () => task.cancelled,
          onProgress: (p: Record<string, unknown>) =>
            this.emit('progress', {
              phase: 'download',
              kind: t.kind,
              version: picked.version,
              variant,
              ...p,
            }),
        });
        this.emit('progress', {
          phase: 'done',
          kind: t.kind,
          version: picked.version,
          variant,
          percent: 100,
        });
      }
      // 记录 manifest 快照，便于离线查看版本信息
      try {
        fs.writeFileSync(path.join(verDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
      } catch {
        /* ignore */
      }
      return { ok: true, version: picked.version, variant, dir: verDir };
    } catch (e) {
      if (e instanceof DownloadCancelled || (e as { code?: string }).code === 'DOWNLOAD_CANCELLED')
        return { ok: false, error: '已取消' };
      return { ok: false, error: (e as Error).message };
    } finally {
      if (!opts.task) this._download = null;
    }
  }

  /** 切换镜像变体（需重启 VM 生效；调用方负责提示） */
  setVariant(variant?: string | null): { ok: boolean; variant: string } {
    const v = images.variantById(variant);
    const s = this.getSettings();
    s.runtime = s.runtime || {};
    s.runtime.vm = Object.assign({}, s.runtime.vm, { variant: v.id, imageVersion: null });
    this.persistSettings();
    return { ok: true, variant: v.id };
  }
}

export = { VmService };
