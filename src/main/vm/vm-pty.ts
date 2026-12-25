/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * VM PTY 适配器：让"终端跑在虚拟机里"对上层（terminal-service / xterm）完全透明。
 *
 * 与 node-pty 的接口对齐（terminal-service 只用到这几个）：
 *   pid / onData(cb) / onExit(cb) / write(data) / resize(cols, rows) / kill()
 *
 * 实现要点：
 *   - 后端起 ssh2 shell 通道（真 PTY，支持窗口大小变更）
 *   - 通道就绪前的写入先入队（终端创建后立刻可能收到 write/resize/run）
 *   - 路径映射：宿主工作区路径 → VM 内 /workspace/...（工作区同步见 P2）
 */

'use strict';

const path = require('path') as typeof import('node:path');
const { StringDecoder } = require('node:string_decoder') as typeof import('node:string_decoder');

interface MapHostPathOptions {
  hostRoot?: string | null;
  vmMount?: string;
}

/** 宿主路径 → VM 内路径（默认映射到 /workspace 下） */
function mapHostPathToVm(
  hostPath: unknown,
  { hostRoot, vmMount = '/workspace' }: MapHostPathOptions = {},
): string {
  if (!hostPath || typeof hostPath !== 'string') return vmMount;
  if (!hostRoot) return vmMount;
  try {
    const rel = path.relative(path.resolve(hostRoot), path.resolve(hostPath));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return vmMount;
    return path.posix.join(vmMount, rel.split(path.sep).join('/'));
  } catch {
    return vmMount;
  }
}

/** POSIX 单引号转义（用于 cd 到含空格/特殊字符的目录） */
function shellQuote(s: unknown): string {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

interface VmPtyChannel {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  close(): void;
  onData(cb: (data: string | Buffer) => void): void;
  onClose(cb: () => void): void;
}

interface VmPtyInstance {
  state: string;
  shell(opts: {
    cols: number;
    rows: number;
    term: string;
    cwd: string;
    shell?: string;
    args?: string[];
  }): Promise<VmPtyChannel>;
}

interface VmPtyService {
  instance?: VmPtyInstance | null;
  start(): Promise<unknown>;
}

interface VmPtyOptions {
  vmService?: VmPtyService | null;
  cols?: number;
  rows?: number;
  cwd?: string;
  term?: string;
  shell?: string;
  args?: string[];
}

interface VmPtyExitEvent {
  exitCode: number;
}

class VmPtyAdapter {
  declare vmService: VmPtyService | null | undefined;
  declare cols: number;
  declare rows: number;
  declare term: string;
  declare cwd: string;
  declare shell: string | undefined;
  declare args: string[] | undefined;
  declare pid: number;
  declare closed: boolean;
  declare channel: VmPtyChannel | null;
  declare _dataCbs: Array<(data: string) => void>;
  declare _exitCbs: Array<(event: VmPtyExitEvent) => void>;
  declare _pendingWrites: string[];
  declare _pendingResize: { cols: number; rows: number } | null;
  declare _ready: Promise<void>;

  /**
   * @param {object} opts { vmService, cols, rows, cwd（VM 内路径）, term }
   */
  constructor(opts: VmPtyOptions = {}) {
    this.vmService = opts.vmService;
    this.cols = opts.cols || 120;
    this.rows = opts.rows || 30;
    this.term = opts.term || 'xterm-256color';
    this.cwd = opts.cwd || '/workspace';
    this.shell = opts.shell;
    this.args = opts.args;
    this.pid = 0; // 无本地 pid；VM 内进程由 ssh 通道管理
    this.closed = false;
    this.channel = null;
    this._dataCbs = [];
    this._exitCbs = [];
    this._pendingWrites = [];
    this._pendingResize = null;
    this._ready = this._open().catch((e) => {
      const msg = `\r\n\x1b[31m[虚拟机终端不可用] ${(e as Error).message}\x1b[0m\r\n`;
      this._emitData(msg);
      this._emitExit(1);
      throw e;
    });
    // 避免未处理的 rejection 噪音（_open 内部已把错误送到终端）
    this._ready.catch(() => {});
  }

  async _open(): Promise<void> {
    const svc = this.vmService;
    if (!svc) throw new Error('虚拟机服务不可用');
    if (!svc.instance || svc.instance.state !== 'ready') await svc.start();
    const inst = svc.instance;
    if (!inst || inst.state !== 'ready') throw new Error('虚拟机未就绪');
    const channel = await inst.shell({
      cols: this.cols,
      rows: this.rows,
      term: this.term,
      cwd: this.cwd,
      shell: this.shell,
      args: this.args,
    });
    if (this.closed) {
      try {
        channel.close();
      } catch {
        /* ignore */
      }
      return;
    }
    this.channel = channel;
    const decoder = new StringDecoder('utf8');
    channel.onData((d) => this._emitData(typeof d === 'string' ? d : decoder.write(d)));
    channel.onClose(() => {
      this._emitData(decoder.end());
      this._emitExit(0);
    });
    // 冲刷就绪前的写入
    for (const w of this._pendingWrites) channel.write(w);
    this._pendingWrites = [];
    if (this._pendingResize) {
      const { cols, rows } = this._pendingResize;
      this._pendingResize = null;
      try {
        channel.resize(cols, rows);
      } catch {
        /* ignore */
      }
    }
  }

  ready(): Promise<void> {
    return this._ready;
  }

  _emitData(s: string): void {
    if (!s) return;
    for (const cb of this._dataCbs) {
      try {
        cb(s);
      } catch {
        /* ignore */
      }
    }
  }

  _emitExit(code: number): void {
    if (this.closed) return;
    this.closed = true;
    for (const cb of this._exitCbs) {
      try {
        cb({ exitCode: code });
      } catch {
        /* ignore */
      }
    }
  }

  onData(cb: (data: string) => void): void {
    if (typeof cb === 'function') this._dataCbs.push(cb);
  }
  onExit(cb: (event: VmPtyExitEvent) => void): void {
    if (typeof cb === 'function') this._exitCbs.push(cb);
  }

  write(data: string): void {
    if (this.closed) return;
    if (this.channel) {
      try {
        this.channel.write(data);
      } catch {
        /* ignore */
      }
    } else this._pendingWrites.push(data);
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    if (this.channel) {
      try {
        this.channel.resize(cols, rows);
      } catch {
        /* ignore */
      }
    } else this._pendingResize = { cols, rows };
  }

  kill(): void {
    try {
      if (this.channel) this.channel.close();
    } catch {
      /* ignore */
    }
    this._emitExit(0);
  }
}

export = { VmPtyAdapter, mapHostPathToVm, shellQuote };
