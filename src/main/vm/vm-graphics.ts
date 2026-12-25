/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * VM 图形环境：原生 Wayland Campus 桌面 + wayvnc，宿主用 noVNC 内嵌显示；
 * 同时可把 VM 内的 Chromium 以 CDP 暴露给宿主 Playwright（安全浏览器沙盒）。
 *
 * 设计取舍：
 *   - 桌面由独立 OS 仓库构建进系统镜像；App 只连接、控制与同步外观。
 *   - 旧镜像保留 X11 兼容路径。
 *   - VNC 只监听 guest loopback（-localhost），宿主经 SSH 端口转发访问，不暴露到网络
 *   - 所有长驻进程用 `nohup setsid ... &` 启动，SSH 通道关闭不影响
 *   - base 变体也能用：缺包时按需 apt 安装（约 200MB，需要 guest 能出网）
 */

'use strict';

const DEFAULT_DISPLAY = ':99';
const DEFAULT_GEOMETRY = '1280x800x24';
const VNC_PORT = 5900;
const CDP_PORT = 9222;

const fs = require('fs') as typeof import('node:fs');
const os = require('os') as typeof import('node:os');
const path = require('path') as typeof import('node:path');
const { shellQuote } = require('./vm-paths') as { shellQuote(value: string): string };
const { VncWsBridge } = require('./vm-vnc-ws') as {
  VncWsBridge: new (opts?: { host?: string; log?: (line: string) => void }) => VncWsBridgeLike;
};

interface GraphicsExecResult {
  ok: boolean;
  code?: number | null;
  stdout: string;
  stderr: string;
}

interface GraphicsInstance {
  state: string;
  exec(command: string, opts?: { timeoutMs?: number }): Promise<GraphicsExecResult>;
}

interface GraphicsForward {
  hostPort: number;
}

interface GraphicsVmService {
  instance?: GraphicsInstance | null;
  emit(event: string, ...args: unknown[]): unknown;
  forwardPort(guestPort: number): Promise<GraphicsForward>;
  syncAppearance(): Promise<unknown>;
}

interface GraphicsState {
  x: boolean;
  vnc: boolean;
  chromium: boolean;
  vncForward: GraphicsForward | null;
  cdpForward: GraphicsForward | null;
  vncHostPort: number | null;
  cdpHostPort: number | null;
  vncWsPort: number | null;
}

interface GraphicsProgress {
  phase: string;
  packages?: string[];
  [key: string]: unknown;
}

type ProgressCallback = (progress: GraphicsProgress) => void;

interface GraphicsStartOptions {
  onProgress?: ProgressCallback;
}

interface GraphicsStatus {
  mode: string | null;
  running: boolean;
  chromium: boolean;
  display: string;
  geometry: string;
  vncHostPort: number | null;
  vncWsPort: number | null;
  vncWsUrl: string | null;
  cdpHostPort: number | null;
  log: string[];
}

interface GraphicsStartResult extends GraphicsStatus {
  ok: boolean;
  url: string | null;
  reused?: boolean;
}

interface CaptureOptions {
  workspacePath?: string | null;
  filename?: string;
}

interface CaptureResult {
  path: string;
  vmPath: string;
  width: number;
  height: number;
  tool: string;
}

interface VncWsBridgeLike {
  readonly url: string | null;
  start(targetPort: number): Promise<{ port: number; url: string }>;
  stop(): void;
}

interface VmFsLike {
  mountRoot(): string;
  resolveVmPath(path: string): { ok: true; vm: string } | { ok: false; error: string };
  readBuffer(path: string): Promise<Buffer>;
  writeBuffer(path: string, data: Buffer): Promise<unknown>;
}

interface VmGraphicsOptions {
  vmService?: GraphicsVmService;
  geometry?: string;
  display?: string;
}

class VmGraphics {
  declare vmService: GraphicsVmService | undefined;
  declare display: string;
  declare geometry: string;
  declare state: GraphicsState;
  declare mode: string | null;
  declare runtimeDir: string;
  declare waylandDisplay: string;
  declare guestVncPort: number;
  declare _ydotoold: boolean;
  declare _log: string[];
  declare _ownedProcesses: Array<{ pid: number; start: string }>;
  declare _vncWs: VncWsBridgeLike;
  declare desktopRoot: string | null | undefined;
  declare _startingPromise: Promise<GraphicsStartResult> | null | undefined;
  declare _cibypInputd: boolean | undefined;
  declare _hasYdotool: boolean | undefined;
  declare _hasCibypInput: boolean | undefined;
  declare _cursor: { x: number; y: number } | undefined;

  /**
   * @param {object} opts { vmService, geometry, display }
   */
  constructor(opts: VmGraphicsOptions = {}) {
    this.vmService = opts.vmService;
    this.display = opts.display || DEFAULT_DISPLAY;
    this.geometry = opts.geometry || DEFAULT_GEOMETRY;
    this.state = {
      x: false,
      vnc: false,
      chromium: false,
      vncForward: null,
      cdpForward: null,
      vncHostPort: null,
      cdpHostPort: null,
      vncWsPort: null,
    };
    this.mode = null; // 'wayland' | 'x11'（首次 start 时探测决定）
    this.runtimeDir = '/tmp/cibyp-runtime-0';
    this.waylandDisplay = ''; // 会话 socket 名（wayland-0/1…）
    this.guestVncPort = VNC_PORT;
    this._ydotoold = false;
    this._log = [];
    this._ownedProcesses = [];
    // noVNC 只能连 WebSocket：裸 VNC 端口必须经本机 WS 桥（带 token）
    this._vncWs = new VncWsBridge({ log: (m) => this._logLine(m) });
  }

  get status(): GraphicsStatus {
    return {
      mode: this.mode || (this.state.vnc ? 'wayland' : null),
      running: this.state.vnc,
      chromium: this.state.chromium,
      display: this.display,
      geometry: this.geometry,
      vncHostPort: this.state.vncHostPort,
      vncWsPort: this.state.vncWsPort,
      vncWsUrl: this.vncWsUrl,
      cdpHostPort: this.state.cdpHostPort,
      log: this._log.slice(-30),
    };
  }

  _inst(): GraphicsInstance {
    const inst = this.vmService && this.vmService.instance;
    if (!inst || inst.state !== 'ready') {
      const e = new Error('虚拟机未就绪（图形环境需要运行中的 VM）') as Error & { code?: string };
      e.code = 'VM_NOT_READY';
      throw e;
    }
    return inst;
  }

  _logLine(line: unknown): void {
    const s = String(line || '').trim();
    if (!s) return;
    this._log.push(`${new Date().toISOString().slice(11, 19)} ${s}`);
    this.vmService!.emit('graphics-log', s);
  }

  /** 后台启动一条常驻命令 */
  async _startDetached(
    cmd: string,
    { logFile = '/tmp/cibyp-graphics.log' }: { logFile?: string } = {},
  ): Promise<GraphicsExecResult> {
    const inst = this._inst();
    const record = `import pathlib, signal, subprocess, sys
signal.signal(signal.SIGHUP, signal.SIG_IGN)
with open(sys.argv[2], 'ab') as log:
    child = subprocess.Popen(['bash', '-c', sys.argv[1]], stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, start_new_session=True)
    state = pathlib.Path('/proc')/str(child.pid)/'stat'
    if state.exists(): print('CIBYP_PROCESS='+str(child.pid)+':'+state.read_text().rsplit(') ',1)[1].split()[19])
`;
    const full = `python3 -c ${shellQuote(record)} ${shellQuote(cmd)} ${shellQuote(logFile)}`;
    const r = await inst.exec(full, { timeoutMs: 30000 });
    this._logLine(`$ ${cmd}`);
    if (!r.ok) throw new Error(`启动失败: ${r.stderr || r.stdout || '退出码 ' + r.code}`);
    const match = (r.stdout || '').match(/CIBYP_PROCESS=(\d+):(\d+)/);
    if (match) this._ownedProcesses.push({ pid: Number(match[1]), start: match[2] });
    return r;
  }

  async _has(cmd: string): Promise<boolean> {
    const inst = this._inst();
    const r = await inst.exec(`command -v ${cmd} >/dev/null && echo yes || echo no`, {
      timeoutMs: 20000,
    });
    return r.stdout.trim() === 'yes';
  }

  /** 确保图形环境所需软件包存在（缺则 apt 安装；base 变体也能用）
   *  - 新镜像（CIBYP-VM-OS ≥ 0.2）：Wayland 栈（sway + wayvnc + grim + wl-clipboard + wtype + 自研 cibyp-input）
   *  - 旧镜像：X11 栈（Xvfb + x11vnc + openbox + xdotool/xclip）——保持兼容
   */
  async ensureGuestPackages({ onProgress }: { onProgress?: ProgressCallback } = {}): Promise<{
    ok: boolean;
    installed: boolean;
    packages?: string[];
  }> {
    const need: string[] = [];
    const wayland = await this._has('sway');
    if (wayland) {
      for (const [cmd, pkg] of [
        ['sway', 'sway'],
        ['wayvnc', 'wayvnc'],
        ['grim', 'grim'],
        ['wl-copy', 'wl-clipboard'],
        ['wtype', 'wtype'],
        ['wlr-randr', 'wlr-randr'],
        ['foot', 'foot'],
      ]) {
        if (!(await this._has(cmd))) need.push(pkg);
      }
      // 鼠标注入：自研 cibyp-input（写 /dev/uinput，零第三方依赖）优先；ydotool 仅在 backports，不再安装
      if (!(await this._has('cibyp-input')) && !(await this._has('ydotool'))) {
        this._logLine(
          '提示：镜像内既无 cibyp-input 也无 ydotool，鼠标注入将不可用（键盘 wtype 不受影响）',
        );
      }
    } else {
      if (!(await this._has('Xvfb'))) need.push('xvfb');
      if (!(await this._has('x11vnc'))) need.push('x11vnc');
      if (!(await this._has('openbox'))) need.push('openbox');
      if (!(await this._has('xdotool'))) need.push('xdotool');
      if (!(await this._has('xclip'))) need.push('xclip');
      if (!(await this._has('ffmpeg')) && !(await this._has('import'))) need.push('imagemagick');
    }
    if (!need.length) return { ok: true, installed: false };
    if (onProgress) onProgress({ phase: 'apt', packages: need });
    this._logLine(`安装图形依赖: ${need.join(' ')}`);
    const inst = this._inst();
    const r = await inst.exec(
      `sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq && sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ${need.join(' ')}`,
      { timeoutMs: 900000 },
    );
    this._logLine(r.stdout.slice(-500));
    if (!r.ok) throw new Error('安装图形依赖失败: ' + (r.stderr || '').slice(-300));
    return { ok: true, installed: true, packages: need };
  }

  /** 屏幕几何（去掉色深） */
  screenSize(): { width: number; height: number } {
    const [w, h] = String(this.geometry)
      .split('x')
      .map((n) => parseInt(n, 10) || 0);
    return { width: w || 1280, height: h || 800 };
  }

  /** 选择截图工具：Wayland → grim；X11 → ffmpeg(x11grab) / ImageMagick import */
  async _captureTool(): Promise<string | null> {
    if (this.mode === 'wayland') return (await this._has('grim')) ? 'grim' : null;
    if (await this._has('ffmpeg')) return 'ffmpeg';
    if (await this._has('import')) return 'import';
    return null;
  }

  /** Wayland 环境变量前缀（grim/wayvnc/wtype/wl-copy 都要用） */
  _wlEnv(): string {
    return `XDG_RUNTIME_DIR=${shellQuote(this.runtimeDir)}${this.waylandDisplay ? ` WAYLAND_DISPLAY=${shellQuote(this.waylandDisplay)}` : ''}`;
  }

  /** 解析无头 Wayland 会话的 socket 名（sway 会创建 wayland-0/1…） */
  async _detectWaylandDisplay(): Promise<string> {
    const inst = this._inst();
    if (this.desktopRoot) {
      const inspect = `import json, os, pathlib, sys
runtime = pathlib.Path(sys.argv[1])
try:
    pid = int((runtime/'campus-session.pid').read_text())
    os.kill(pid, 0)
    command = (pathlib.Path('/proc')/str(pid)/'cmdline').read_bytes().split(b'\\0')
    state = json.loads((runtime/'campus-environment.json').read_text())
    display = state['WAYLAND_DISPLAY']
    if (sys.argv[2]+'/session/campus-session.py').encode() in command and (runtime/display).is_socket(): print(display)
except (OSError, ValueError, KeyError): pass
`;
      const result = await inst.exec(
        `python3 -c ${shellQuote(inspect)} ${shellQuote(this.runtimeDir)} ${shellQuote(this.desktopRoot)}`,
        { timeoutMs: 10000 },
      );
      const display = (result.stdout || '').trim();
      this.waylandDisplay = /^wayland-\d+$/.test(display) ? display : '';
      return this.waylandDisplay;
    }
    const r = await inst.exec(
      `find ${shellQuote(this.runtimeDir)} -maxdepth 1 -type s -name 'wayland-*' -print | head -1`,
      { timeoutMs: 10000 },
    );
    const p = (r.stdout || '').trim();
    if (p) this.waylandDisplay = p.split('/').pop()!;
    return this.waylandDisplay;
  }

  /**
   * VM 屏幕截图：Xvfb → PNG。返回 { path(宿主镜像路径), vmPath, width, height }。
   * 有工作区时写入工作区（宿主镜像 + VM 双写），否则落到 <mount>/_uploads 并返回宿主临时镜像。
   */
  async capture({
    workspacePath = '',
    filename = '',
  }: CaptureOptions = {}): Promise<CaptureResult> {
    const inst = this._inst();
    await this.start();
    let tool = await this._captureTool();
    if (!tool) {
      await this.ensureGuestPackages();
      tool = await this._captureTool();
    }
    if (!tool)
      throw new Error(
        '虚拟机内缺少截图工具（Wayland: grim；X11: ffmpeg/imagemagick），无法抓取虚拟机屏幕',
      );
    const ts = Date.now();
    const name = filename || `screenshot-${ts}.png`;
    const vmTmp = `/tmp/cibyp-shot-${ts}.png`;
    const geom = String(this.geometry).split('x').slice(0, 2).join('x');
    const cmd =
      tool === 'grim'
        ? `${this._wlEnv()} grim ${shellQuote(vmTmp)}`
        : tool === 'ffmpeg'
          ? `DISPLAY=${this.display} ffmpeg -hide_banner -loglevel error -y -f x11grab -video_size ${geom} -i ${this.display} -frames:v 1 ${shellQuote(vmTmp)}`
          : `DISPLAY=${this.display} import -display ${this.display} -window root ${shellQuote(vmTmp)}`;
    const r = await inst.exec(cmd, { timeoutMs: 60000 });
    if (!r.ok) throw new Error('虚拟机截图失败: ' + (r.stderr || r.stdout || '').slice(-200));
    const { VmFs } = require('./vm-fs') as {
      VmFs: new (opts: { vmService: GraphicsVmService | undefined }) => VmFsLike;
    };
    const vmFs = new VmFs({ vmService: this.vmService });
    const buf = await vmFs.readBuffer(vmTmp);
    const size = this.screenSize();
    const target: { ok: true; vm: string } | { ok: false; error: string } = workspacePath
      ? vmFs.resolveVmPath(workspacePath)
      : { ok: true, vm: vmFs.mountRoot() + '/_uploads' };
    if (!target.ok) throw new Error(target.error);
    const vmPath = `${target.vm.replace(/\/+$/, '')}/${path.posix.basename(name)}`;
    await vmFs.writeBuffer(vmPath, buf);
    await inst.exec(`rm -f -- ${shellQuote(vmTmp)}`);
    return { path: vmPath, vmPath, width: size.width, height: size.height, tool };
  }

  /** 确保 ydotoold 运行（鼠标注入需要 uinput；socket 0666 便于普通用户使用） */
  async _ensureYdotoold(): Promise<void> {
    if (this._ydotoold) return;
    const inst = this._inst();
    const chk = await inst.exec('pgrep -x ydotoold >/dev/null && echo up || echo down', {
      timeoutMs: 10000,
    });
    if (!chk.stdout.includes('up')) {
      await inst.exec(
        'sudo nohup setsid ydotoold --socket-path=/tmp/.ydotool_socket --socket-perm=0666 >/tmp/ydotoold.log 2>&1 & sleep 0.6; echo started',
        { timeoutMs: 20000 },
      );
      this._logLine('已启动 ydotoold（鼠标注入守护）');
    }
    this._ydotoold = true;
  }

  /** Wayland 鼠标注入（ydotool 客户端，经 0666 socket，无需 sudo） */
  async _ydotool(args: string, timeoutMs = 30000): Promise<string> {
    const inst = this._inst();
    await this._ensureYdotoold();
    const r = await inst.exec(`YDOTOOL_SOCKET=/tmp/.ydotool_socket ydotool ${args}`, { timeoutMs });
    if (!r.ok) throw new Error('虚拟机鼠标注入失败: ' + (r.stderr || r.stdout || '').slice(-200));
    return r.stdout;
  }

  /** 确保常驻鼠标注入守护运行（设备必须常驻，一次性设备的事件会被合成器忽略） */
  async _ensureCibypInputd(): Promise<void> {
    if (this._cibypInputd) return;
    const inst = this._inst();
    const chk = await inst.exec(
      "pgrep -f 'cibyp-input daemon' >/dev/null && echo up || echo down",
      { timeoutMs: 10000 },
    );
    if (!/up/.test(chk.stdout)) {
      await inst.exec(
        `sudo -n setsid env XDG_RUNTIME_DIR=${shellQuote(this.runtimeDir)} nohup /usr/local/bin/cibyp-input daemon >/tmp/cibyp-inputd.log 2>&1 </dev/null & sleep 1`,
        { timeoutMs: 15000 },
      );
      this._logLine('已启动 cibyp-input 守护（鼠标注入）');
    }
    this._cibypInputd = true;
  }

  /** 自研 uinput 鼠标注入器（镜像内无 ydotool 时的回退；零第三方依赖） */
  async _cibypInput(args: string, timeoutMs = 30000): Promise<string> {
    const inst = this._inst();
    await this._ensureCibypInputd();
    const r = await inst.exec(
      `sudo XDG_RUNTIME_DIR=${shellQuote(this.runtimeDir)} cibyp-input ${args}`,
      { timeoutMs },
    );
    if (!r.ok)
      throw new Error(
        '虚拟机鼠标注入失败（cibyp-input）: ' + (r.stderr || r.stdout || '').slice(-200),
      );
    return r.stdout;
  }

  /** 鼠标注入统一入口：优先 ydotool（若镜像带），否则自研 cibyp-input */
  async _mouse(args: string, timeoutMs = 30000): Promise<string> {
    if (this._hasYdotool === undefined) {
      this._hasYdotool = await this._has('ydotool');
      this._hasCibypInput = await this._has('cibyp-input');
    }
    if (this._hasYdotool) return await this._ydotool(args, timeoutMs);
    if (this._hasCibypInput) return await this._cibypInput(args, timeoutMs);
    throw new Error('虚拟机内没有可用的鼠标注入器（ydotool 或 cibyp-input）');
  }

  /** Wayland 键盘/文本注入（wtype，走 wlroots virtual-keyboard） */
  async _wtype(args: string, timeoutMs = 30000): Promise<string> {
    const inst = this._inst();
    const r = await inst.exec(`${this._wlEnv()} wtype ${args}`, { timeoutMs });
    if (!r.ok) throw new Error('虚拟机键盘注入失败: ' + (r.stderr || r.stdout || '').slice(-200));
    return r.stdout;
  }

  /** 在 VM 内执行 xdotool 命令（X11 后端；缺包时自动安装） */
  async _xdotool(args: string, timeoutMs = 30000): Promise<string> {
    const inst = this._inst();
    await this.start();
    if (!(await this._has('xdotool'))) await this.ensureGuestPackages();
    const r = await inst.exec(`DISPLAY=${this.display} xdotool ${args}`, { timeoutMs });
    if (!r.ok) throw new Error('虚拟机输入注入失败: ' + (r.stderr || r.stdout || '').slice(-200));
    return r.stdout;
  }

  async mouseMove(x: unknown, y: unknown): Promise<{ ok: boolean; x: number; y: number }> {
    const px = Math.round(Number(x) || 0);
    const py = Math.round(Number(y) || 0);
    if (this.mode === 'wayland')
      await this._mouse(this._hasYdotool === false ? `move ${px} ${py}` : `mousemove ${px} ${py}`);
    else await this._xdotool(`mousemove --sync ${px} ${py}`);
    this._cursor = { x: px, y: py };
    return { ok: true, x: px, y: py };
  }

  async click(
    button: unknown,
    x: unknown,
    y: unknown,
    doubleClick = false,
  ): Promise<{ ok: boolean }> {
    const b = button === 'right' ? 3 : button === 'middle' ? 2 : 1;
    if (this.mode === 'wayland') {
      const px = x != null ? Math.round(Number(x) || 0) : null;
      const py = y != null ? Math.round(Number(y) || 0) : null;
      if (px != null && py != null) await this._mouse(`move ${px} ${py}`);
      const btnName = b === 3 ? 'right' : b === 2 ? 'middle' : 'left';
      await this._mouse(`click ${btnName}${doubleClick ? ' --repeat 2' : ''}`);
      return { ok: true };
    }
    const move =
      x != null && y != null
        ? `mousemove --sync ${Math.round(Number(x) || 0)} ${Math.round(Number(y) || 0)} `
        : '';
    await this._xdotool(`${move}click ${doubleClick ? '--repeat 2 --delay 80 ' : ''}${b}`);
    return { ok: true };
  }

  async drag(
    startX: unknown,
    startY: unknown,
    endX: unknown,
    endY: unknown,
  ): Promise<{ ok: boolean }> {
    const r = (n: unknown) => Math.round(Number(n) || 0);
    if (this.mode === 'wayland') {
      await this._mouse(`move ${r(startX)} ${r(startY)}`);
      await this._mouse('mousedown left');
      await this._mouse(`move ${r(endX)} ${r(endY)}`);
      await this._mouse('mouseup left');
      return { ok: true };
    }
    await this._xdotool(
      `mousemove --sync ${r(startX)} ${r(startY)} mousedown 1 mousemove --sync ${r(endX)} ${r(endY)} mouseup 1`,
    );
    return { ok: true };
  }

  async typeText(text: unknown): Promise<{ ok: boolean }> {
    const t = String(text == null ? '' : text);
    if (this.mode === 'wayland') {
      await this._wtype(`-- ${shellQuote(t)}`);
      return { ok: true };
    }
    await this._xdotool(`type --delay 15 -- ${shellQuote(t)}`);
    return { ok: true };
  }

  async pressKey(keyStr: unknown): Promise<{ ok: boolean; error?: string }> {
    // 归一化常见写法：Control+c / CTRL+C / ctrl-c → ctrl+c
    const key = String(keyStr || '')
      .split('+')
      .map((k) =>
        k
          .trim()
          .toLowerCase()
          .replace(/^control$/, 'ctrl')
          .replace(/^escape$/, 'Escape')
          .replace(/^enter$/, 'Return'),
      )
      .join('+');
    if (!key) return { ok: false, error: '按键为空' };
    if (this.mode === 'wayland') {
      // wtype 语义：修饰键用 -M/-m，主键用 -k。例如 ctrl+c → -M ctrl -k c -m ctrl
      const parts = key
        .split('+')
        .map((k) => k.trim())
        .filter(Boolean);
      const mods: string[] = [];
      const mapMod = (k: string): string =>
        (
          ({
            ctrl: 'ctrl',
            control: 'ctrl',
            alt: 'alt',
            shift: 'shift',
            super: 'logo',
            win: 'logo',
            meta: 'logo',
          }) as Record<string, string>
        )[k.toLowerCase()] || '';
      while (parts.length > 1) {
        const m = mapMod(parts[0]);
        if (!m) break;
        mods.push(m);
        parts.shift();
      }
      const main = parts.join('+') || '';
      const modArgs = mods.length ? `-M ${mods.join(' ')} ` : '';
      const relArgs = mods.length ? ` -m ${mods.slice().reverse().join(' ')}` : '';
      const keyName = main.length === 1 ? main : main.charAt(0).toUpperCase() + main.slice(1);
      await this._wtype(`${modArgs}-k ${shellQuote(keyName)}${relArgs}`);
      return { ok: true };
    }
    await this._xdotool(`key --clearmodifiers ${shellQuote(key)}`);
    return { ok: true };
  }

  async scroll(
    x: unknown,
    y: unknown,
    direction: unknown,
    amount: string | number = 3,
  ): Promise<{ ok: boolean }> {
    const wheelDir = direction === 'up' ? 'up' : 'down';
    const n = Math.max(1, Math.min(50, parseInt(amount as string, 10) || 3));
    if (this.mode === 'wayland') {
      const px = x != null ? Math.round(Number(x) || 0) : null;
      const py = y != null ? Math.round(Number(y) || 0) : null;
      if (px != null && py != null) await this._mouse(`move ${px} ${py}`);
      await this._mouse(`scroll ${wheelDir} ${n}`);
      return { ok: true };
    }
    const button = direction === 'up' ? 4 : 5;
    await this._xdotool(
      `mousemove --sync ${Math.round(Number(x) || 0)} ${Math.round(Number(y) || 0)} click --repeat ${n} --delay 30 ${button}`,
    );
    return { ok: true };
  }

  async cursorPosition(): Promise<{ ok: boolean; x: number; y: number }> {
    if (this.mode === 'wayland') {
      const c = this._cursor || { x: 0, y: 0 };
      return { ok: true, x: c.x, y: c.y };
    }
    const out = await this._xdotool('getmouselocation --shell');
    const mx = /X=(\d+)/.exec(out);
    const my = /Y=(\d+)/.exec(out);
    return { ok: true, x: mx ? Number(mx[1]) : 0, y: my ? Number(my[1]) : 0 };
  }

  /** VM 剪贴板（Wayland: wl-paste；X11: xclip；不触碰宿主剪贴板） */
  async clipboardGet(): Promise<{ ok: boolean; text: string }> {
    const inst = this._inst();
    await this.start();
    if (this.mode === 'wayland') {
      if (!(await this._has('wl-paste'))) await this.ensureGuestPackages();
      const r = await inst.exec(`${this._wlEnv()} wl-paste --no-newline 2>/dev/null || true`, {
        timeoutMs: 20000,
      });
      return { ok: true, text: r.stdout || '' };
    }
    if (!(await this._has('xclip'))) await this.ensureGuestPackages();
    const r = await inst.exec(
      `DISPLAY=${this.display} xclip -selection clipboard -o 2>/dev/null || true`,
      { timeoutMs: 20000 },
    );
    return { ok: true, text: r.stdout || '' };
  }

  async clipboardSet(text: unknown): Promise<{ ok: boolean }> {
    const inst = this._inst();
    await this.start();
    if (this.mode === 'wayland') {
      if (!(await this._has('wl-copy'))) await this.ensureGuestPackages();
      const payload = Buffer.from(String(text == null ? '' : text), 'utf8').toString('base64');
      const r = await inst.exec(
        `printf %s ${shellQuote(payload)} | base64 -d | ${this._wlEnv()} wl-copy`,
        { timeoutMs: 20000 },
      );
      if (!r.ok) throw new Error('写入虚拟机剪贴板失败: ' + (r.stderr || '').slice(-200));
      return { ok: true };
    }
    if (!(await this._has('xclip'))) await this.ensureGuestPackages();
    const r = await inst.exec(
      `printf %s ${shellQuote(String(text == null ? '' : text))} | DISPLAY=${this.display} xclip -selection clipboard -i`,
      { timeoutMs: 20000 },
    );
    if (!r.ok) throw new Error('写入虚拟机剪贴板失败: ' + (r.stderr || '').slice(-200));
    return { ok: true };
  }

  /** 计算 guest 内可用的 XDG_RUNTIME_DIR */
  async _resolveRuntimeDir(): Promise<string> {
    const inst = this._inst();
    const r = await inst.exec('id -u', { timeoutMs: 10000 });
    const uid = (r.stdout || '0').trim() || '0';
    const candidates = [`/run/user/${uid}`, `/tmp/cibyp-runtime-${uid}`];
    for (const d of candidates) {
      const t = await inst.exec(
        `mkdir -p ${shellQuote(d)} && chmod 700 ${shellQuote(d)} && test -w ${shellQuote(d)} && echo ok || echo no`,
        { timeoutMs: 10000 },
      );
      if (t.stdout.includes('ok')) {
        this.runtimeDir = d;
        return d;
      }
    }
    return this.runtimeDir;
  }

  /** 启动图形会话（Wayland: sway + 自研桌面 + wayvnc；X11: Xvfb + x11vnc）——幂等 */
  start(options: GraphicsStartOptions = {}): Promise<GraphicsStartResult> {
    if (this._startingPromise) return this._startingPromise;
    this._startingPromise = this._start(options).finally(() => {
      this._startingPromise = null;
    });
    return this._startingPromise;
  }

  async _start({ onProgress }: GraphicsStartOptions = {}): Promise<GraphicsStartResult> {
    const inst = this._inst();
    // 已在跑则直接复用（并确保端口转发仍在）
    if (this.state.vnc) {
      await this._ensureForward();
      return { ok: true, reused: true, ...this.status, url: this.vncLocalUrl };
    }
    await this.ensureGuestPackages({ onProgress });
    if (!this.mode) this.mode = (await this._has('sway')) ? 'wayland' : 'x11';
    if (this.mode === 'wayland') return await this._startWayland({ onProgress });
    if (onProgress) onProgress({ phase: 'x' });
    // 1) X 虚拟显示
    await this._startDetached(`Xvfb ${this.display} -screen 0 ${this.geometry} -nolisten tcp`);
    this.state.x = true;
    await new Promise((r) => setTimeout(r, 800));
    // 2) 轻量窗口管理器（可选，失败不致命）
    try {
      await this._startDetached(`env DISPLAY=${this.display} openbox`);
    } catch (e) {
      this._logLine('openbox 启动失败（不影响）: ' + (e as Error).message);
    }
    // 3) x11vnc（仅监听 guest loopback，宿主经 SSH 转发访问）
    if (onProgress) onProgress({ phase: 'vnc' });
    await this._startDetached(
      `x11vnc -display ${this.display} -forever -shared -nopw -localhost -rfbport ${VNC_PORT} -quiet -o /tmp/cibyp-x11vnc.log`,
    );
    this.state.vnc = true;
    // 等 VNC 端口就绪
    const deadline = Date.now() + 15000;
    let ready = false;
    while (Date.now() < deadline) {
      const r = await inst.exec(
        `(exec 3<>/dev/tcp/127.0.0.1/${VNC_PORT}) 2>/dev/null && echo up || echo down`,
        { timeoutMs: 10000 },
      );
      if (r.stdout.includes('up')) {
        ready = true;
        break;
      }
      await new Promise((r2) => setTimeout(r2, 700));
    }
    if (!ready) throw new Error('x11vnc 未在 15s 内就绪（详见 /tmp/cibyp-x11vnc.log）');
    await this._ensureForward();
    if (onProgress) onProgress({ phase: 'ready' });
    return { ok: true, ...this.status, url: this.vncLocalUrl };
  }

  /** Wayland 会话：sway（+自研桌面 cibyp-session）→ wayvnc → 端口转发 */
  async _startWayland({ onProgress }: GraphicsStartOptions = {}): Promise<GraphicsStartResult> {
    const inst = this._inst();
    await this._resolveRuntimeDir();
    const campus = await inst.exec(
      'test -f /usr/local/lib/cibyp-desktop/session/campus-session.py && echo yes || true',
      { timeoutMs: 10000 },
    );
    this.desktopRoot =
      (campus.stdout || '').trim() === 'yes' ? '/usr/local/lib/cibyp-desktop' : null;
    if (this.desktopRoot) {
      this.runtimeDir += '/cibyp-campus';
      const runtime = await inst.exec(
        `mkdir -p -- ${shellQuote(this.runtimeDir)} && chmod 0700 ${shellQuote(this.runtimeDir)}`,
        { timeoutMs: 10000 },
      );
      if (!runtime.ok) throw new Error('无法准备 Campus 桌面运行目录');
      const allocate =
        "import socket; s=socket.socket(); s.bind(('127.0.0.1', 0)); print(s.getsockname()[1]); s.close()";
      const port = await inst.exec(`python3 -c ${shellQuote(allocate)}`, { timeoutMs: 10000 });
      this.guestVncPort = Number((port.stdout || '').trim());
      if (
        !port.ok ||
        !Number.isInteger(this.guestVncPort) ||
        this.guestVncPort < 1024 ||
        this.guestVncPort > 65535
      )
        throw new Error('无法分配桌面连接端口');
    }
    await this.vmService!.syncAppearance();
    const geom = String(this.geometry).split('x').slice(0, 2).join('x');
    // 输入支持取决于 seatd：SSH 会话没有 logind session，libseat 必须走 seatd
    // （没有 seatd 时不能挂 libinput 后端，否则 sway 起不来）
    const hasSeatd = await this._has('seatd');
    const env = [
      `WLR_BACKENDS=${hasSeatd ? 'headless,libinput' : 'headless'}`,
      // 说明：libinput 需要 libseat + seatd（SSH 会话没有 logind session）；
      // 装了 seatd 的镜像自动获得输入设备支持；未装的（旧镜像/WSL）保持纯 headless。
      ...(hasSeatd ? ['LIBSEAT_BACKEND=seatd'] : []),
      'WLR_HEADLESS_OUTPUTS=1',
      'WLR_RENDERER=pixman',
      // 注意：这里绝不能设 WLR_LIBINPUT_NO_DEVICES=1 —— 它会让 sway 忽略所有输入设备，
      // 自研鼠标（uinput）就永远无法生效（实测 get_inputs 为空、点击无效）。
      `XDG_RUNTIME_DIR=${shellQuote(this.runtimeDir)}`,
      `CIBYP_GEOMETRY=${shellQuote(geom)}`,
      'XDG_SESSION_TYPE=wayland',
      'XDG_CURRENT_DESKTOP=CIBYP',
      ...(this.desktopRoot
        ? [
            `CIBYP_DESKTOP_ROOT=${shellQuote(this.desktopRoot)}`,
            `PATH=${shellQuote(this.desktopRoot + '/bin')}:"$PATH"`,
          ]
        : []),
    ].join(' ');
    if (onProgress) onProgress({ phase: 'wayland' });
    const hasSession = await this._has('cibyp-session');
    if (this.desktopRoot || hasSession) {
      const session = this.desktopRoot
        ? shellQuote(this.desktopRoot + '/session/cibyp-session')
        : 'cibyp-session';
      await this._startDetached(`env ${env} ${session}`, { logFile: '/tmp/cibyp-session.log' });
      this._logLine('已启动自研桌面会话（cibyp-session：sway + cibyp-shell + cibyp-desktop）');
    } else {
      await this._startDetached(`env ${env} sway --config /etc/cibyp/sway/config`, {
        logFile: '/tmp/cibyp-sway.log',
      });
      this._logLine('已启动 sway（镜像未包含 cibyp-session，使用合成器自带桌面）');
    }
    this.state.x = true;
    // 等 Wayland socket
    let disp = '';
    const t0 = Date.now();
    while (Date.now() - t0 < 20000) {
      disp = await this._detectWaylandDisplay();
      if (disp) break;
      await new Promise((r) => setTimeout(r, 700));
    }
    if (!disp) throw new Error('Wayland 会话未在 20s 内就绪（见 guest /tmp/cibyp-session.log）');
    this._logLine(`Wayland 显示就绪: ${disp}`);
    // VNC（wayvnc，仅监听 loopback，宿主经 SSH 转发）
    if (onProgress) onProgress({ phase: 'vnc' });
    await this._startDetached(`env ${this._wlEnv()} wayvnc 127.0.0.1 ${this.guestVncPort}`, {
      logFile: '/tmp/cibyp-wayvnc.log',
    });
    this.state.vnc = true;
    const deadline = Date.now() + 20000;
    let ready = false;
    while (Date.now() < deadline) {
      const r = await inst.exec(
        `(exec 3<>/dev/tcp/127.0.0.1/${this.guestVncPort}) 2>/dev/null && echo up || echo down`,
        { timeoutMs: 10000 },
      );
      if (r.stdout.includes('up')) {
        ready = true;
        break;
      }
      await new Promise((r2) => setTimeout(r2, 700));
    }
    if (!ready) throw new Error('wayvnc 未在 20s 内就绪（详见 guest /tmp/cibyp-wayvnc.log）');
    await this._ensureForward();
    if (onProgress) onProgress({ phase: 'ready' });
    return {
      ok: true,
      mode: 'wayland',
      ...(this.status as Omit<GraphicsStatus, 'mode'>),
      url: this.vncLocalUrl,
    };
  }

  async _ensureForward(): Promise<void> {
    if (this.state.vncForward && this.state.vncHostPort) return;
    const f = await this.vmService!.forwardPort(this.guestVncPort);
    this.state.vncForward = f;
    this.state.vncHostPort = f.hostPort;
    // noVNC 只能连 WebSocket：为裸 VNC 端口起本机 WS 桥（带 token，仅 loopback）
    const bridge = await this._vncWs.start(f.hostPort);
    this.state.vncWsPort = bridge.port;
    this._logLine(`VNC 已映射到宿主 127.0.0.1:${f.hostPort}；noVNC WS 桥 ${bridge.url}`);
  }

  get vncLocalUrl(): string | null {
    return this.state.vncHostPort ? `http://127.0.0.1:${this.state.vncHostPort}/` : null;
  }

  get vncWsUrl(): string | null {
    // noVNC 必须连 WebSocket：返回本机 WS 桥地址（带随机 token），而不是裸 VNC 端口
    return this.state.vncWsPort ? this._vncWs.url : null;
  }

  /** 在 VM 内启动 Chromium（CDP 暴露给宿主 Playwright），用于浏览器沙盒 */
  async startChromium({
    url = 'about:blank',
    extraArgs = [],
  }: { url?: string; extraArgs?: string[] } = {}): Promise<{
    ok: boolean;
    cdpUrl: string;
    wsHint: string;
  }> {
    const wlArgs = this.mode === 'wayland' ? ['--ozone-platform=wayland', '--disable-gpu'] : [];
    const inst = this._inst();
    if (!(await this._has('chromium')) && !(await this._has('chromium-browser'))) {
      this._logLine('安装 chromium（约 150MB）…');
      const r = await inst.exec(
        'sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq chromium',
        { timeoutMs: 900000 },
      );
      if (!r.ok) throw new Error('安装 chromium 失败: ' + (r.stderr || '').slice(-300));
    }
    const bin = (await this._has('chromium')) ? 'chromium' : 'chromium-browser';
    const args = [
      ...wlArgs,
      // Wayland 会话下不再需要 --display（X11 后端保留兼容）
      ...(this.mode === 'wayland' ? [] : [`--display=${this.display}`]),
      '--no-sandbox',
      '--disable-dev-shm-usage',
      `--remote-debugging-address=127.0.0.1`,
      `--remote-debugging-port=${CDP_PORT}`,
      '--user-data-dir=/tmp/cibyp-chrome',
      '--window-size=1280,800',
      ...extraArgs,
      url,
    ]
      .map(shellQuote)
      .join(' ');
    await this._startDetached(
      this.mode === 'wayland'
        ? `env ${this._wlEnv()} ${bin} ${args}`
        : `env DISPLAY=${this.display} ${bin} ${args}`,
    );
    this.state.chromium = true;
    // 等 CDP 就绪并映射到宿主
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const r = await inst.exec(
        `curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:${CDP_PORT}/json/version || true`,
        { timeoutMs: 15000 },
      );
      if ((r.stdout || '').includes('200')) break;
      await new Promise((r2) => setTimeout(r2, 800));
    }
    if (!this.state.cdpForward) {
      const f = await this.vmService!.forwardPort(CDP_PORT);
      this.state.cdpForward = f;
      this.state.cdpHostPort = f.hostPort;
    }
    return {
      ok: true,
      cdpUrl: `http://127.0.0.1:${this.state.cdpHostPort}`,
      wsHint: 'Playwright: chromium.connectOverCDP(cdpUrl)',
    };
  }

  /** 停止图形环境（保留 VM 运行） */
  disconnect(): void {
    this.state = {
      x: false,
      vnc: false,
      chromium: false,
      vncForward: null,
      cdpForward: null,
      vncHostPort: null,
      cdpHostPort: null,
      vncWsPort: null,
    };
    try {
      this._vncWs && this._vncWs.stop();
    } catch {
      /* ignore */
    }
  }

  async stop(): Promise<{ ok: boolean }> {
    const inst = this.vmService && this.vmService.instance;
    this.disconnect();
    if (!inst || inst.state !== 'ready') return { ok: true };
    const owned = this._ownedProcesses.splice(0);
    const data = Buffer.from(
      JSON.stringify({ owned, root: this.desktopRoot || '', runtime: this.runtimeDir }),
    ).toString('base64');
    // Start ticks protect against PID reuse. A recovered versioned supervisor
    // is identified by its runtime marker and actual command, then owns cleanup.
    const cleanup = `import base64, json, os, pathlib, signal, sys, time
state = json.loads(base64.b64decode(sys.argv[1]))
owned = state['owned']
def ticks(pid):
    return (pathlib.Path('/proc')/str(pid)/'stat').read_text().rsplit(') ',1)[1].split()[19]
if state['root']:
    try:
        pid = int((pathlib.Path(state['runtime'])/'campus-session.pid').read_text())
        command = (pathlib.Path('/proc')/str(pid)/'cmdline').read_bytes().split(b'\\0')
        if (state['root']+'/session/campus-session.py').encode() in command:
            owned.append({'pid': pid, 'start': ticks(pid)})
    except (OSError, ValueError, IndexError): pass
for item in owned:
    try:
        pid = item['pid']
        if pid > 1 and ticks(pid) == item['start'] and os.getpgid(pid) == pid:
            os.killpg(pid, signal.SIGTERM)
    except (OSError, ValueError, IndexError): pass
deadline = time.monotonic()+15
while time.monotonic() < deadline:
    alive = []
    for item in owned:
        try:
            if ticks(item['pid']) == item['start']: alive.append(item)
        except (OSError, ValueError, IndexError): pass
    if not alive: break
    time.sleep(.2)
`;
    try {
      await inst.exec(`python3 -c ${shellQuote(cleanup)} ${shellQuote(data)}`, {
        timeoutMs: 20000,
      });
    } catch (error) {
      this._logLine('图形会话清理: ' + (error as Error).message);
    }
    this._logLine('图形环境已停止');
    return { ok: true };
  }
}

export = { VmGraphics, VNC_PORT, CDP_PORT, DEFAULT_DISPLAY, DEFAULT_GEOMETRY };
