/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * VM 实例生命周期（P1 核心）：
 *   start()  —— 检查资产 → 建 overlay → 起 cloud-init 服务 → 起 QEMU → 等 SSH → 等 cloud-init → ready
 *   stop()   —— SSH 优雅关机，超时兜底杀进程
 *   reset()  —— 删除 overlay（回到出厂态；shared 模式下工作区数据在宿主，不受影响）
 *   exec/shell/sftp —— 代理到 vm-ssh
 *
 * 状态机：idle → checking → booting → preparing → ready → stopping → idle | failed
 * 事件：'state'（含进度百分比与文本）、'serial'（串口行）、'error'
 *
 * 串口缓冲区常驻内存（环形），供 Splash/设置页的排障面板展示。
 */

'use strict';

const fs = require('fs') as typeof import('node:fs');
const net = require('net') as typeof import('node:net');
const path = require('path') as typeof import('node:path');
const { EventEmitter } = require('events') as typeof import('node:events');
const { spawn } = require('child_process') as typeof import('node:child_process');

interface ExecOptions {
  timeoutMs?: number;
  maxBuffer?: number;
  [key: string]: unknown;
}

interface ShellOptions {
  cols?: number;
  rows?: number;
  term?: string;
  cwd?: string;
  shell?: string;
  args?: string[];
  [key: string]: unknown;
}

interface ExecResult {
  ok: boolean;
  code: number | null;
  signal?: string | null;
  stdout: string;
  stderr: string;
}

interface QemuInfo {
  dir: string;
  exe: string;
  img: string;
  dataDir: string | null;
}

interface AccelInfo {
  backend: string | null | undefined;
  hardware: boolean;
  available?: boolean;
  detail: string;
  probes?: unknown[];
}

interface BuildArgvOptions {
  exe: string;
  dataDir: string | null;
  guestArch: string;
  accel?: string | null;
  smp: number;
  memMB: number;
  overlay: string | null;
  kernel: string | undefined;
  initrd: string | undefined;
  sshPort: number;
  serialPort: number;
  ciPort: number;
  netMode: string;
  name: string;
  cmdline: string;
  qmp: boolean;
  paused?: boolean;
}

interface QemuRuntimeModule {
  VM_SANDBOX_UNAVAILABLE: string;
  guestArchOf(arch: string): string;
  resolveQemuDir(opts: {
    assetsDir?: string;
    resourcesPath?: string;
    appPath?: string | null;
  }): { dir: string; source: string } | null;
  inspectQemuDir(dir: string, guestArch: string): QemuInfo | null;
  qemuVersion(exe: string): string | null;
  detectAccel(opts: {
    exe: string;
    guestArch: string;
    dataDir: string | null;
    allowTcg: boolean;
  }): AccelInfo;
  createOverlay(qemuImg: string, baseImage: string | undefined, overlayPath: string | null): string;
  buildArgv(opts: BuildArgvOptions): string[];
  kernelCmdline(guestArch: string): string;
}

const qemuRuntime = require('./qemu-runtime') as QemuRuntimeModule;

interface ProvisionResult {
  port: number;
  instanceId: string;
  keys: { privateKey: string; publicKey: string };
  close(): void;
  served: Promise<void>;
  [key: string]: unknown;
}

interface ProvisionModule {
  DEFAULT_TIMEZONE: string;
  findFreePort(): Promise<number>;
  provision(opts: { dir: string; timezone: string }): Promise<ProvisionResult>;
}

const provision = require('./vm-provision') as ProvisionModule;

interface VmSshLike {
  connected: boolean;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  waitReady(opts?: { timeoutMs?: number; intervalMs?: number }): Promise<unknown>;
  exec(command: string, opts?: ExecOptions): Promise<ExecResult>;
  shell(opts?: ShellOptions): Promise<unknown>;
  sftp(): Promise<unknown>;
  disconnect(): void;
}

const { VmSsh } = require('./vm-ssh') as {
  VmSsh: new (opts: { port: number; privateKey: string | null | undefined }) => VmSshLike;
};

interface QmpJob {
  type?: string;
  status?: string;
  [key: string]: unknown;
}

interface QmpClientLike {
  command<T = unknown>(
    execute: string,
    args?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<T>;
  snapshot(action: string, tag: string, opts?: { timeoutMs?: number }): Promise<unknown>;
  close(error?: Error): void;
}

const { QmpClient } = require('./qmp-client') as {
  QmpClient: new (
    input: import('node:stream').Readable,
    output: import('node:stream').Writable,
  ) => QmpClientLike;
};

interface SavedStateBase {
  kind: string;
  privateKey: string;
  seedPort: number;
  [key: string]: unknown;
}

interface SavedHibernateState extends SavedStateBase {
  kind: 'hibernate';
  device: string;
  offset: number;
  bootId: string;
}

interface SavedQmpState extends SavedStateBase {
  kind: 'qmp';
}

type SavedState = SavedHibernateState | SavedQmpState;

interface VmSavedStateLike {
  readonly available: boolean;
  clear(): void;
  consume(signature: string | undefined): SavedState | null;
  sealKey(privateKey: string | null | undefined): string;
  publish(
    signature: string | undefined,
    key: string,
    seedPort: number,
    resume: { kind: string; [key: string]: unknown },
  ): void;
}

interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
}

interface SavedStateModule {
  VmSavedState: new (
    instance: VmInstance,
    storage: SafeStorageLike | null | undefined,
  ) => VmSavedStateLike;
  compatibility(instance: VmInstance, qemu: QemuInfo, version: string | null): string;
  discardSnapshot(qemu: QemuInfo, overlay: string | null): Promise<unknown>;
  TAG: string;
}

const { VmSavedState, compatibility, discardSnapshot, TAG } =
  require('./vm-saved-state') as SavedStateModule;

interface HibernateModule {
  prepareHibernate(ssh: VmSshLike): Promise<{ device: string; offset: number; bootId: string }>;
}

const { prepareHibernate } = require('./vm-hibernate') as HibernateModule;

interface SecurityStatus {
  updated: boolean;
  [key: string]: unknown;
}

const { updateGuestTrust } = require('./vm-security') as {
  updateGuestTrust(ssh: VmSshLike): Promise<SecurityStatus>;
};

interface VmConfig {
  smp: number;
  memMB: number;
  netMode: string;
  timezone: string;
  bootTimeoutMs: number;
  cloudInitTimeoutMs: number;
  shutdownOnExit: boolean;
  quickResume: boolean;
  tcg: boolean;
  kernelCmdline?: string;
  [key: string]: unknown;
}

interface VmInstanceOptions {
  assetsDir?: string;
  imagePath?: string;
  kernelPath?: string;
  initrdPath?: string;
  variant?: string;
  version?: string;
  config?: Partial<VmConfig>;
  sshPort?: number;
  appPath?: string;
  instanceName?: string;
  safeStorage?: SafeStorageLike | null;
  [key: string]: unknown;
}

interface InstanceFileInfo {
  pid?: number;
  instanceId?: string | null;
  ports?: { ssh?: number | null; serial?: number | null };
  accel?: string | null;
  guestArch?: string;
  variant?: string | null;
  imageVersion?: string | null;
  imagePath?: string;
  startedAt?: number | null;
  qemuDir?: string;
  [key: string]: unknown;
}

interface VmStatus {
  state: string;
  detail: string | null;
  progress: number;
  accel: string | null | undefined;
  hardwareAccel: boolean | null | undefined;
  accelDetail: string | null | undefined;
  pid: number | undefined | null;
  ports: { ssh: number | null; serial: number | null };
  guestArch: string;
  variant: string | null;
  imageVersion: string | null;
  uptimeMs: number;
  overlay: string | null;
  sshReady: boolean;
  lastError: string | null;
  security: SecurityStatus | null;
  quickResume: {
    enabled: boolean;
    saved: boolean;
    restored: boolean;
    detail: string | null;
  };
  serialTail: string;
}

interface StopOptions {
  timeoutMs?: number;
  force?: boolean;
  quickResume?: boolean;
}

type VmChildHandle = import('node:child_process').ChildProcess | { pid: number };

const SERIAL_RING_BYTES = 64 * 1024;
const STATES = [
  'idle',
  'checking',
  'booting',
  'restoring',
  'preparing',
  'ready',
  'saving',
  'stopping',
  'failed',
];

class VmInstance extends EventEmitter {
  declare opts: VmInstanceOptions;
  declare assetsDir: string | undefined;
  declare config: VmConfig;
  declare state: string;
  declare stateDetail: string | null;
  declare progress: number;
  declare child: VmChildHandle | null;
  declare exit: { code: number | null; signal: NodeJS.Signals | null; at: number } | null;
  declare ssh: VmSshLike | null;
  declare accel: AccelInfo | null;
  declare ciServer: ProvisionResult | null;
  declare serialBuf: string;
  declare serialClient: import('node:net').Socket | null;
  declare startedAt: number | null;
  declare lastError: string | null;
  declare _accelCache: AccelInfo | null;
  declare _starting: Promise<VmStatus> | null | undefined;
  declare ports: { ssh: number | null; serial: number | null };
  declare guestArch: string;
  declare dir: string | null;
  declare overlayPath: string | null;
  declare instanceFile: string | null;
  declare _stopping: Promise<void> | null | undefined;
  declare _restored: boolean | undefined;
  declare _resumeDetail: string | null | undefined;
  declare _qemu: QemuInfo | undefined;
  declare _signature: string | undefined;
  declare _savedState: VmSavedStateLike | undefined;
  declare sshKey: string | null | undefined;
  declare _seedPort: number;
  declare _serialStopped: boolean | undefined;
  declare _serialGeneration: number | undefined;
  declare _logStream: import('node:fs').WriteStream;
  declare qmp: QmpClientLike | null;
  declare security: SecurityStatus | undefined;

  /**
   * @param {object} opts
   * @param {string} opts.assetsDir    资源根目录（QEMU pack / 镜像 / overlay 都在这下面）
   * @param {string} opts.imagePath    基础镜像 qcow2
   * @param {string} opts.kernelPath   内核 vmlinuz
   * @param {string} opts.initrdPath   initrd
   * @param {string} [opts.variant]    镜像变体（base/desktop/full），仅记录用途
   * @param {string} [opts.version]    镜像版本，仅记录用途
   * @param {object} [opts.config]     运行参数：smp/memMB/netMode/shutdownOnExit/timezone
   * @param {number} [opts.sshPort]    固定 SSH 端口（默认自动分配）
   */
  constructor(opts: VmInstanceOptions = {}) {
    super();
    this.opts = opts;
    this.assetsDir = opts.assetsDir;
    this.config = Object.assign(
      {
        smp: 4,
        memMB: 4096,
        netMode: 'nat',
        timezone: provision.DEFAULT_TIMEZONE,
        bootTimeoutMs: 180000,
        cloudInitTimeoutMs: 300000,
        shutdownOnExit: true,
        quickResume: true,
        tcg: false,
      },
      opts.config || {},
    ) as VmConfig;

    this.state = 'idle';
    this.stateDetail = null;
    this.progress = 0;
    this.child = null;
    this.exit = null;
    this.ssh = null;
    this.accel = null;
    this.ciServer = null;
    this.serialBuf = '';
    this.serialClient = null;
    this.startedAt = null;
    this.lastError = null;
    this._accelCache = null;
    this._starting = null;
    this.ports = { ssh: null, serial: null };

    this.guestArch = qemuRuntime.guestArchOf(process.arch);
    this.dir = this.assetsDir
      ? path.join(this.assetsDir, 'instances', this.opts.instanceName || 'default')
      : null;
    this.overlayPath = this.dir ? path.join(this.dir, 'overlay.qcow2') : null;
    this.instanceFile = this.dir ? path.join(this.dir, 'instance.json') : null;
  }

  // ---------------------------------------------------------------- 状态

  _setState(state: string, detail: string | null = null, progress: number | null = null): void {
    if (!STATES.includes(state)) throw new Error('未知状态: ' + state);
    this.state = state;
    this.stateDetail = detail;
    if (progress !== null) this.progress = progress;
    this.emit('state', this.status());
  }

  status(): VmStatus {
    return {
      state: this.state,
      detail: this.stateDetail,
      progress: this.progress,
      accel: this.accel ? this.accel.backend : null,
      hardwareAccel: this.accel ? this.accel.hardware : null,
      accelDetail: this.accel ? this.accel.detail : null,
      pid: this.child ? this.child.pid : null,
      ports: { ...this.ports },
      guestArch: this.guestArch,
      variant: this.opts.variant || null,
      imageVersion: this.opts.version || null,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
      overlay: this.overlayPath,
      sshReady: !!(this.ssh && this.ssh.connected),
      lastError: this.lastError,
      security: this.security || null,
      quickResume: {
        enabled: this.config.quickResume !== false,
        saved: !!this.dir && fs.existsSync(path.join(this.dir, 'saved-state.json')),
        restored: !!this._restored,
        detail: this._resumeDetail || null,
      },
      serialTail: this.serialBuf.slice(-4096),
    };
  }

  // ---------------------------------------------------------------- 资产检查

  /**
   * 检查运行所需资产是否齐备（QEMU pack + 镜像 + 内核 + initrd）。
   * @returns {{ok: boolean, missing: string[], qemu?: object}}
   */
  async ensureAssets(): Promise<{ ok: boolean; missing: string[]; qemu: QemuInfo | null }> {
    const missing: string[] = [];
    const qemuDir = qemuRuntime.resolveQemuDir({
      assetsDir: this.assetsDir,
      resourcesPath: (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
      appPath: this.opts.appPath || null,
    });
    let qemu: QemuInfo | null = null;
    if (!qemuDir) {
      missing.push('qemu');
    } else {
      qemu = qemuRuntime.inspectQemuDir(qemuDir.dir, this.guestArch);
      if (!qemu) missing.push('qemu-binary');
    }
    for (const [key, p] of [
      ['image', this.opts.imagePath],
      ['kernel', this.opts.kernelPath],
      ['initrd', this.opts.initrdPath],
    ] as Array<[string, string | undefined]>) {
      if (!p || !fs.existsSync(p)) missing.push(key);
    }
    return { ok: missing.length === 0, missing, qemu };
  }

  // ---------------------------------------------------------------- 加速

  _detectAccel(qemu: QemuInfo): AccelInfo {
    if (this._accelCache) return this._accelCache;
    const result = qemuRuntime.detectAccel({
      exe: qemu.exe,
      guestArch: this.guestArch,
      dataDir: qemu.dataDir,
      allowTcg: this.config.tcg !== false,
    });
    this._accelCache = result;
    this.accel = result;
    return result;
  }

  // ---------------------------------------------------------------- 启动

  start(): Promise<VmStatus> {
    if (this._stopping) return this._stopping.then(() => this.start());
    if (this.state === 'ready') return Promise.resolve(this.status());
    if (this._starting) return this._starting;
    this._starting = this._start().finally(() => {
      this._starting = null;
    });
    return this._starting;
  }

  async _start(): Promise<VmStatus> {
    this.lastError = null;
    this.exit = null;
    this._serialStopped = false;
    this.serialBuf = '';
    this._restored = false;
    this._resumeDetail = null;
    try {
      // 1) 资产
      this._setState('checking', '检查运行时资源', 2);
      const assets = await this.ensureAssets();
      if (!assets.ok) {
        const err = new Error(`缺少运行时资源: ${assets.missing.join(', ')}`) as Error & {
          code?: string;
        };
        err.code = qemuRuntime.VM_SANDBOX_UNAVAILABLE;
        throw err;
      }
      const qemu = assets.qemu!;
      const ver = qemuRuntime.qemuVersion(qemu.exe);
      this.emit('serial', `[host] ${ver || 'QEMU'} | guest=${this.guestArch}`);

      // 2) 加速器
      this._setState('checking', '探测硬件加速', 6);
      const accel = this._detectAccel(qemu);
      this.emit('serial', `[host] accel=${accel.backend || 'none'} (${accel.detail})`);
      if (!accel.available) {
        const err = new Error(accel.detail) as Error & { code?: string };
        err.code = qemuRuntime.VM_SANDBOX_UNAVAILABLE;
        throw err;
      }

      // 3) overlay
      this._setState('checking', '准备磁盘', 10);
      await this._cleanupStaleInstance();
      fs.mkdirSync(this.dir!, { recursive: true });
      qemuRuntime.createOverlay(qemu.img, this.opts.imagePath, this.overlayPath);
      this._qemu = qemu;
      this._signature = compatibility(this, qemu, ver);
      this._savedState = new VmSavedState(this, this.opts.safeStorage);
      let saved: SavedState | null | undefined;
      if (this.config.quickResume !== false) saved = this._savedState.consume(this._signature);
      else this._savedState.clear();
      if (saved) {
        try {
          await this._restore(qemu, saved);
          return await this._markReady('虚拟机状态已恢复');
        } catch (error) {
          this._resumeDetail = '状态恢复失败，已改为正常启动：' + (error as Error).message;
          this.emit('serial', '[host] ' + this._resumeDetail);
          await this._cleanupAfterFailure();
          this.exit = null;
          this._serialStopped = false;
        }
      }
      // Discard old/consumed snapshots before any cold boot can change the disk.
      await discardSnapshot(qemu, this.overlayPath);

      // 4) cloud-init 服务
      this._setState('booting', '准备首次启动配置', 14);
      const prov = await provision.provision({
        dir: path.join(this.dir!, 'cloud-init'),
        timezone: this.config.timezone,
        // A fresh cloud-init identity rotates the in-memory SSH key on each boot
        // without discarding the persistent instance disk.
      });
      this.ciServer = prov;
      this.sshKey = prov.keys.privateKey;
      this._seedPort = prov.port;

      // 5) 端口 + 启动 QEMU
      const sshPort = this.opts.sshPort || (await provision.findFreePort());
      const serialPort = await provision.findFreePort();
      this.ports = { ssh: sshPort, serial: serialPort };
      const argv = qemuRuntime.buildArgv({
        exe: qemu.exe,
        dataDir: qemu.dataDir,
        guestArch: this.guestArch,
        accel: accel.backend,
        smp: this.config.smp,
        memMB: this.config.memMB,
        overlay: this.overlayPath,
        kernel: this.opts.kernelPath,
        initrd: this.opts.initrdPath,
        sshPort,
        serialPort,
        ciPort: prov.port,
        netMode: this.config.netMode,
        name: 'cibyp-vmos',
        // 内核命令行可覆盖（自产镜像用 root=LABEL=cibyp-root；第三方镜像可传 PARTUUID 等）
        cmdline: this._cmdline(),
        qmp: true,
      });
      this._setState('booting', '启动虚拟机', 18);
      this.emit('serial', `[host] ${qemu.exe} ${argv.join(' ')}`);
      this._spawn(qemu, argv);
      this.startedAt = Date.now();
      this._attachSerial(serialPort);
      this._writeInstanceFile(qemu);

      // 6) 等 SSH
      this.ssh = new VmSsh({ port: sshPort, privateKey: prov.keys.privateKey });
      this.ssh.on('error', (e) => {
        // 连接期错误由 waitReady 重试；这里只记录，不打断启动流程
        this.emit('serial', '[host] SSH 连接尝试失败: ' + (e && e.message ? e.message : String(e)));
      });
      this.ssh.on('close', () => {
        if (this.state === 'ready') this.emit('serial', '[host] SSH 连接断开');
      });
      const bootDeadline = this.config.bootTimeoutMs;
      await this._withProgress('booting', '等待 SSH 就绪', 22, 55, () =>
        this.ssh!.waitReady({ timeoutMs: bootDeadline }),
      );
      this._setState('preparing', '等待首启配置完成', 60);

      // 7) 等 cloud-init
      await this.ssh!.exec('cloud-init status --wait >/dev/null 2>&1 || true', {
        timeoutMs: this.config.cloudInitTimeoutMs,
      });
      this._setState('preparing', '等待工作区就绪', 80);
      const ready = await this._waitWorkspace(60000);
      if (!ready) this.emit('serial', '[host] 警告: /workspace 就绪标记未出现（继续启动）');

      // 8) 就绪
      return await this._markReady('虚拟机就绪');
    } catch (e) {
      this.lastError = (e as Error).message;
      this._setState('failed', (e as Error).message, 0);
      this.emit('error', e);
      await this._cleanupAfterFailure();
      throw e;
    }
  }

  async _markReady(detail: string): Promise<VmStatus> {
    // Runs after both cold boot and snapshot restore, before tools can execute.
    this._setState('preparing', '检查并更新虚拟机证书信任库', 92);
    this.security = await updateGuestTrust(this.ssh!);
    this.emit('serial', '[host] VM certificates: ' + JSON.stringify(this.security));
    if (!this.security.updated) detail += '（证书信任已加固，软件包更新待重试）';
    this._setState('ready', detail, 100);
    this.emit('ready', this.status());
    return this.status();
  }

  _cmdline(hibernate?: { device: string; offset: number } | null): string {
    const base = (this.config.kernelCmdline || qemuRuntime.kernelCmdline(this.guestArch))
      .replace(/\b(?:noresume|resume=\S+|resume_offset=\S+)\s*/g, '')
      .trim();
    return (
      base +
      (hibernate ? ` resume=${hibernate.device} resume_offset=${hibernate.offset}` : ' noresume')
    );
  }

  async _restore(qemu: QemuInfo, saved: SavedState): Promise<void> {
    this._setState('restoring', '恢复虚拟机内存与设备状态', 20);
    const sshPort = this.opts.sshPort || (await provision.findFreePort());
    const serialPort = await provision.findFreePort();
    this.ports = { ssh: sshPort, serial: serialPort };
    this.sshKey = saved.privateKey;
    this._seedPort = saved.seedPort;
    const argv = qemuRuntime.buildArgv({
      exe: qemu.exe,
      dataDir: qemu.dataDir,
      guestArch: this.guestArch,
      accel: this.accel!.backend,
      smp: this.config.smp,
      memMB: this.config.memMB,
      overlay: this.overlayPath,
      kernel: this.opts.kernelPath,
      initrd: this.opts.initrdPath,
      sshPort,
      serialPort,
      ciPort: saved.seedPort,
      netMode: this.config.netMode,
      name: 'cibyp-vmos',
      cmdline: this._cmdline(saved.kind === 'hibernate' ? saved : null),
      qmp: true,
      paused: saved.kind !== 'hibernate',
    });
    this._spawn(qemu, argv);
    this.startedAt = Date.now();
    this._attachSerial(serialPort);
    this._writeInstanceFile(qemu);
    if (saved.kind !== 'hibernate') {
      await this.qmp!.snapshot('load', TAG, { timeoutMs: 60000 });
      await this.qmp!.snapshot('delete', TAG);
      await this.qmp!.command('cont');
    }
    this._setState('restoring', '重新连接虚拟机', 80);
    this.ssh = new VmSsh({ port: sshPort, privateKey: this.sshKey });
    this.ssh.on('error', (error) => this.emit('serial', '[host] Resume SSH: ' + error.message));
    await this.ssh.waitReady({
      timeoutMs: saved.kind === 'hibernate' ? 60000 : 20000,
      intervalMs: 500,
    });
    if (saved.kind === 'hibernate') {
      const identity = await this.ssh.exec('cat /proc/sys/kernel/random/boot_id');
      if (!identity.ok || identity.stdout.trim() !== saved.bootId)
        throw new Error('Guest did not restore its hibernation image');
    }
    // Saved guests may have been asleep for days. Refresh wall clock and NTP.
    const clock = await this.ssh.exec(
      `sudo date -u -s '${new Date().toISOString()}' >/dev/null && (sudo systemctl try-restart systemd-timesyncd >/dev/null 2>&1 || true)`,
      { timeoutMs: 10000 },
    );
    if (!clock.ok)
      this.emit('serial', '[host] Guest clock will be refreshed by network time synchronization');
    this._restored = true;
  }

  /** 把长步骤映射成进度事件（阶段内 0→1 线性） */
  async _withProgress<T>(
    state: string,
    detail: string,
    from: number,
    to: number,
    fn: () => Promise<T>,
  ): Promise<T> {
    this._setState(state, detail, from);
    const timer = setInterval(() => {
      if (this.progress < to - 1)
        this._setState(state, detail, Math.min(to - 1, this.progress + 1));
    }, 1200);
    try {
      return await fn();
    } finally {
      clearInterval(timer);
    }
  }

  _spawn(qemu: QemuInfo, argv: string[]): void {
    const logFile = path.join(this.dir!, 'qemu.log');
    this._logStream = fs.createWriteStream(logFile, { flags: 'w' });
    this._logStream.write(`# ${qemu.exe} ${argv.join(' ')}\n`);
    const child = spawn(qemu.exe, argv, {
      cwd: qemu.dir,
      windowsHide: true,
      detached: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    this.qmp = new QmpClient(child.stdout!, child.stdin!);
    child.stdout!.on('data', (d) => this._logStream.write(d));
    child.stderr!.on('data', (d) => {
      this._logStream.write(d);
      this.emit('serial', '[qemu] ' + d.toString('utf8').trim());
    });
    child.on('exit', (code, signal) => {
      if (this.child !== child) return;
      this.exit = { code, signal, at: Date.now() };
      try {
        this._logStream.end();
      } catch {
        /* ignore */
      }
      if (['ready', 'booting', 'preparing', 'restoring'].includes(this.state)) {
        this._setState('failed', `QEMU 退出（code=${code}）`, this.progress);
        this.emit('exit', { code, signal });
      }
    });
    child.on('error', (e) => {
      this.lastError = e.message;
      this.emit('error', e);
    });
  }

  _attachSerial(port: number): void {
    const generation = (this._serialGeneration = (this._serialGeneration || 0) + 1);
    let attempts = 0;
    const connect = () => {
      if (this.exit || this._serialStopped || this._serialGeneration !== generation) return;
      if (attempts++ > 120) {
        // 最多重试 2 分钟，避免 QEMU 已死时空转
        this.emit('serial', '[host] 串口连接放弃（重试超限）');
        return;
      }
      const sock = net.connect({ host: '127.0.0.1', port });
      this.serialClient = sock;
      // 关键：error 与 close 可能同时触发，必须用一次性闸门，
      // 否则每个失败 socket 会分裂出两个重连 → 指数级增长 → OOM（实测踩坑）
      let retried = false;
      const retry = () => {
        if (retried) return;
        retried = true;
        if (!this.exit && !this._serialStopped && this._serialGeneration === generation)
          setTimeout(connect, 1000);
      };
      sock.on('connect', () => {
        attempts = 0;
        this.emit('serial', `[host] 串口已连接 :${port}`);
      });
      sock.on('data', (d) => {
        const text = d.toString('utf8');
        this.serialBuf = (this.serialBuf + text).slice(-SERIAL_RING_BYTES);
        this.emit('serial', text);
      });
      sock.on('error', retry);
      sock.on('close', retry);
    };
    connect();
  }

  async _waitWorkspace(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        const r = await this.ssh!.exec('test -f /workspace/.cibyp-ready && echo ok', {
          timeoutMs: 15000,
        });
        if (r.ok && r.stdout.includes('ok')) return true;
      } catch {
        /* 继续等 */
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    return false;
  }

  /**
   * 清理上次异常退出（崩溃 / 被强杀）残留的 QEMU 进程。
   * 不做这一步的话，旧进程仍持有 overlay.qcow2 的写锁 → qemu-img create / QEMU 启动都会失败。
   */
  async _cleanupStaleInstance(): Promise<void> {
    const info = this.readInstanceFile();
    if (!info || !info.pid) return;
    let alive = false;
    try {
      process.kill(info.pid, 0);
      alive = true;
    } catch {
      alive = false;
    }
    if (!alive) return;
    this.emit('serial', `[host] 检测到上次残留的虚拟机进程 pid=${info.pid}，先清理再启动`);
    try {
      process.kill(info.pid);
    } catch {
      /* ignore */
    }
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      try {
        process.kill(info.pid, 0);
      } catch {
        return;
      } // 已退出
    }
    try {
      process.kill(info.pid, 'SIGKILL');
    } catch {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, 300));
  }

  _writeInstanceFile(qemu: QemuInfo): void {
    try {
      fs.writeFileSync(
        this.instanceFile!,
        JSON.stringify(
          {
            pid: this.child!.pid,
            instanceId: this.ciServer ? this.ciServer.instanceId : null,
            ports: this.ports,
            accel: this.accel ? this.accel.backend : null,
            guestArch: this.guestArch,
            variant: this.opts.variant || null,
            imageVersion: this.opts.version || null,
            imagePath: this.opts.imagePath,
            startedAt: this.startedAt,
            qemuDir: qemu.dir,
          },
          null,
          2,
        ),
      );
    } catch (e) {
      this.emit('serial', '[host] 写入 instance.json 失败: ' + (e as Error).message);
    }
  }

  readInstanceFile(): InstanceFileInfo | null {
    try {
      if (!this.instanceFile || !fs.existsSync(this.instanceFile)) return null;
      return JSON.parse(fs.readFileSync(this.instanceFile, 'utf8')) as InstanceFileInfo;
    } catch {
      return null;
    }
  }

  /** 复用上次运行留下的实例（仍在跑则直连） */
  async reconnect(): Promise<boolean> {
    const info = this.readInstanceFile();
    if (!info || !info.pid || !info.ports || !info.ports.ssh) return false;
    try {
      process.kill(info.pid, 0); // 只探活
    } catch {
      return false;
    }
    if (!this.sshKey) return false; // 私钥不落盘，无法重连（P2 可加密落盘）
    this.ssh = new VmSsh({ port: info.ports.ssh, privateKey: this.sshKey });
    try {
      await this.ssh.waitReady({ timeoutMs: 8000, intervalMs: 1500 });
      this.child = { pid: info.pid };
      this.accel = {
        backend: info.accel,
        hardware: info.accel !== 'tcg',
        detail: '复用已运行实例',
      };
      this.startedAt = info.startedAt || Date.now();
      await this._markReady('已复用运行中的虚拟机');
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------- 执行通道

  /** 命令执行（要求 ready） */
  async exec(command: string, opts?: ExecOptions): Promise<ExecResult> {
    if (!this.ssh || !this.ssh.connected) throw new Error('虚拟机未就绪');
    return this.ssh.exec(command, opts);
  }

  /** 交互式 PTY */
  async shell(opts?: ShellOptions): Promise<unknown> {
    if (!this.ssh || !this.ssh.connected) throw new Error('虚拟机未就绪');
    return this.ssh.shell(opts);
  }

  async sftp(): Promise<unknown> {
    if (!this.ssh || !this.ssh.connected) throw new Error('虚拟机未就绪');
    return this.ssh.sftp();
  }

  // ---------------------------------------------------------------- 停止 / 重置

  stop(options: StopOptions = {}): Promise<void> {
    if (this._stopping) return this._stopping;
    this._stopping = (async () => {
      if (this._starting) await this._starting.catch(() => {});
      return this._stop(options);
    })().finally(() => {
      this._stopping = null;
    });
    return this._stopping;
  }

  async _stop({
    timeoutMs = 30000,
    force = false,
    quickResume = this.config.quickResume !== false,
  }: StopOptions = {}): Promise<void> {
    if (!this.child) {
      this._setState('idle', null, 0);
      return;
    }
    const canSave =
      !force &&
      quickResume &&
      this.state === 'ready' &&
      this._savedState?.available &&
      this.ssh?.connected;
    let saved = false;
    this._savedState?.clear();
    if (canSave) {
      try {
        // Seal the key first; never freeze a guest if the OS vault is unavailable.
        const key = this._savedState!.sealKey(this.sshKey);
        this._setState('saving', '保存虚拟机内存与设备状态', 10);
        const sync = await this.ssh!.exec('sync', { timeoutMs: 15000 });
        if (!sync.ok) throw new Error('Guest disk flush failed');
        let resume: { kind: string; [key: string]: unknown } = { kind: 'qmp' };
        if (['whpx', 'hvf'].includes(this.accel?.backend as string)) {
          resume = { kind: 'hibernate', ...(await prepareHibernate(this.ssh!)) };
          await this._withProgress('saving', '保存虚拟机休眠状态', 20, 85, async () => {
            await this.ssh!.exec("sudo sh -c 'echo disk > /sys/power/state'", {
              timeoutMs: 90000,
            }).catch(() => {});
            if (!(await this._waitExit(60000)) || this.exit?.code !== 0)
              throw new Error('VM hibernation did not complete');
          });
        } else {
          await this.qmp!.command('stop');
          await this._withProgress('saving', '保存虚拟机内存与设备状态', 20, 85, () =>
            this.qmp!.snapshot('save', TAG, { timeoutMs: 60000 }),
          );
          await this._quitProcess();
        }
        this._savedState!.publish(this._signature, key, this._seedPort, resume);
        saved = true;
      } catch (error) {
        this._savedState!.clear();
        this._resumeDetail = '状态保存失败，已改为正常关机：' + (error as Error).message;
        this.emit('serial', '[host] ' + this._resumeDetail);
        // A running snapshot job can still write the disk; never continue CPUs
        // during it. If it cannot finish, terminate QEMU without publishing state.
        if (this.child && !this.exit) {
          try {
            const jobs = await this.qmp!.command<QmpJob[]>('query-jobs');
            if (jobs.some((job) => job.type?.startsWith('snapshot-') && job.status !== 'concluded'))
              await this._quitProcess();
            else await this.qmp!.command('cont');
          } catch {
            await this._terminateProcess();
          }
        }
      }
    } else if (!force && quickResume && !this._savedState?.available) {
      this._resumeDetail = '系统安全存储不可用，已使用正常关机';
      this.emit('serial', '[host] ' + this._resumeDetail);
    }
    if (!saved) {
      this._setState('stopping', '关闭虚拟机', this.progress);
      if (!force && !this.exit && this.ssh?.connected) {
        try {
          await this.ssh!.exec('sudo systemctl poweroff', { timeoutMs: 10000 });
        } catch {
          /* ignore */
        }
      }
      const deadline = Date.now() + (force ? 0 : timeoutMs);
      while (!this.exit && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 100));
      if (!this.exit) await this._terminateProcess();
      if (this._qemu) {
        await discardSnapshot(this._qemu, this.overlayPath).catch((error) =>
          this.emit('serial', '[host] Saved snapshot cleanup: ' + (error as Error).message),
        );
      }
    }
    this._releaseHandles();
    this._setState('idle', saved ? '虚拟机状态已保存，下次启动时恢复' : null, 0);
  }

  async _waitExit(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (this.child && !this.exit && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 50));
    return !this.child || !!this.exit;
  }

  async _terminateProcess(): Promise<void> {
    if (!this.child || this.exit) return;
    try {
      process.kill(this.child.pid!);
    } catch (error) {
      if ((error as { code?: string }).code !== 'ESRCH') throw error;
    }
    if (await this._waitExit(3000)) return;
    try {
      process.kill(this.child!.pid!, 'SIGKILL');
    } catch (error) {
      if ((error as { code?: string }).code !== 'ESRCH') throw error;
    }
    if (!(await this._waitExit(3000))) throw new Error('QEMU has not released the VM disk');
  }

  async _quitProcess(): Promise<void> {
    // QEMU closes stdio on quit; the final response can race that close.
    await this.qmp!.command('quit').catch(() => {});
    if (!(await this._waitExit(5000))) {
      await this._terminateProcess();
      throw new Error('QEMU did not finish saving the VM state cleanly');
    }
    if (this.exit?.code !== 0) throw new Error('QEMU exited abnormally while saving state');
  }

  _releaseHandles(): void {
    // A normal stop must not leave a PID that can later belong to another app.
    if (this.child?.pid && this.readInstanceFile()?.pid === this.child.pid) {
      try {
        fs.rmSync(this.instanceFile!, { force: true });
      } catch {
        /* ignore */
      }
    }
    this._serialStopped = true;
    if (this.serialClient) {
      this.serialClient.destroy();
      this.serialClient = null;
    }
    if (this.ssh) {
      this.ssh.disconnect();
      this.ssh = null;
    }
    if (this.ciServer) {
      this.ciServer.close();
      this.ciServer = null;
    }
    this.qmp?.close();
    this.qmp = null;
    this.child = null;
    this.exit = null;
    this.startedAt = null;
    this.sshKey = null;
  }

  /** 重置：回出厂态（删除 overlay）。工作区数据在宿主侧不受影响。 */
  async reset(): Promise<{ ok: boolean }> {
    await this.stop({ force: true });
    this._savedState?.clear();
    fs.rmSync(path.join(this.dir!, 'saved-state.json'), { force: true });
    if (this.overlayPath && fs.existsSync(this.overlayPath))
      fs.rmSync(this.overlayPath, { force: true });
    // 清掉上次的实例信息，避免误复用
    try {
      if (this.instanceFile && fs.existsSync(this.instanceFile))
        fs.rmSync(this.instanceFile, { force: true });
    } catch {
      /* ignore */
    }
    this._setState('idle', '已重置为出厂状态', 0);
    return { ok: true };
  }

  async _cleanupAfterFailure(): Promise<void> {
    await this._terminateProcess();
    this._releaseHandles();
  }
}

export = { VmInstance, STATES };
