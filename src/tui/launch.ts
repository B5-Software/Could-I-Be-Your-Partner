/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * TUI 终端接线：把 TuiApp 接到真实终端。
 *
 *   - alt-screen 进出、光标隐藏、鼠标跟踪（滚轮滚动聊天）、窗口尺寸与 resize
 *   - **日志隔离**：console.* 与 stdout/stderr 写入一律改道日志文件
 *     （只有界面自身的渲染写入放行），网络/LLM/VM 日志不再撕裂 TUI 画面
 *   - stdin raw mode → 按键解码 → TuiApp
 *   - 渲染循环：事件/按键后立即渲染 + 动画时钟（spinner 120ms）
 *   - VM 模式：VM 启动完成后再进界面，期间渲染加载进度条
 *   - 退出时恢复终端（raw mode / 鼠标 / alt-screen / 光标）
 */

'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { TuiApp } = require('./app.js') as {
  TuiApp: new (options: TuiAppOptions) => TuiAppInstance;
};
const { createKeyDecoder } = require('./keys.js') as {
  createKeyDecoder: () => KeyDecoder;
};
const { themeFromEnv } = require('./theme.js') as {
  themeFromEnv: () => Theme;
};
const { CSI, CH, RESET, colorCode, stripAnsi, truncate } = require('./ansi.js') as {
  CSI: string;
  CH: string;
  RESET: string;
  colorCode: (value: unknown, bg?: boolean) => string;
  stripAnsi: (text: string, preserveNewlines?: boolean) => string;
  truncate: (text: string, width: number, ellipsis?: string) => string;
};

type Theme = Record<string, unknown>;

interface FrameLike {
  lines: string[];
  title?: string;
  palette?: { foreground?: string; background?: string };
  cursor?: { row: number; col: number };
  hideCursor?: boolean;
  mouseEnabled?: boolean;
  [key: string]: unknown;
}

interface TuiAppOptions {
  runtime: unknown;
  theme?: Theme;
  width?: number;
  height?: number;
  onQuit?: () => void;
  onCopy?: (text: string) => unknown;
  preferences?: unknown;
}

interface BootState {
  required?: boolean;
  ready?: boolean;
  failed?: boolean;
  timeout?: boolean;
  progress?: number;
  detail?: string;
  phase?: string;
  reason?: string;
  [key: string]: unknown;
}

interface TuiAppInstance {
  start(options?: {
    mode?: string;
    workspacePath?: string;
    workspaceLocal?: boolean;
  }): Promise<unknown>;
  setBootStatus(boot: { progress?: number; detail?: string } | null): void;
  resize(width: number, height: number): void;
  tick(): void;
  frame(): FrameLike;
  handleKey(key: unknown): Promise<boolean>;
  pushEntry(entry: { kind: string; text?: string; [key: string]: unknown }): void;
  dispose(): void;
}

interface KeyDecoder {
  pending?: unknown;
  push(chunk: unknown): unknown[];
  flush(): unknown[];
}

interface TerminalScreen {
  width: number;
  height: number;
  guarded: boolean;
  entered?: boolean;
  mouseEnabled?: boolean;
  title?: string;
  lastFrame?: string | null;
  _write(text: string): void;
  enter(): void;
  exit(): void;
  setTitle(title: string): void;
  render(frame: FrameLike): void;
}

interface OnStdinHandler {
  (chunk: unknown): void;
  flushTimer?: ReturnType<typeof setTimeout>;
}

interface ShutdownHandler {
  (): Promise<void>;
  done?: boolean;
}

interface StartTuiOptions {
  runtime: unknown;
  stdout?: NodeJS.WriteStream;
  stdin?: NodeJS.ReadStream;
  argv?: string[];
  onExit?: (code: number) => unknown;
  getBootState?: () => BootState | null | undefined;
  logFile?: string;
  copyText?: (text: string) => unknown;
  preferences?: unknown;
}

interface StartTuiResult {
  app: TuiAppInstance;
  screen: TerminalScreen;
  render?: () => void;
  boot: Promise<void>;
  shutdown: ShutdownHandler;
  logFile: string;
  readonly quitRequested?: boolean;
}

const ALT_ENTER = CSI + '?1049h' + CSI + '2J' + CSI + 'H';
const ALT_EXIT = CSI + '?1049l';
const HIDE_CURSOR = CSI + '?25l';
const SHOW_CURSOR = CSI + '?25h';
const CLEAR_LINE = CSI + '2K';
const CLEAR_REST = CSI + 'J';
// 鼠标跟踪：普通点击 + SGR 坐标（滚轮滚动聊天记录；选中文本请按住 Shift 拖动）
const MOUSE_ON = CSI + '?1000h' + CSI + '?1002h' + CSI + '?1006h';
const MOUSE_OFF = CSI + '?1006l' + CSI + '?1002l' + CSI + '?1000l';

/** 日志文件位置：<userData>/logs/tui-YYYYMMDD.log（取不到 userData 时用系统临时目录） */
function resolveLogFile(): string {
  let dir: string | null = null;
  try {
    dir = require('electron').app.getPath('userData');
  } catch {
    dir = null;
  }
  const logs = dir ? path.join(dir, 'logs') : path.join(os.tmpdir(), 'cibyp-tui-logs');
  try {
    fs.mkdirSync(logs, { recursive: true });
  } catch {
    /* 只读环境忽略 */
  }
  const day = new Date().toISOString().slice(0, 10);
  return path.join(logs, `tui-${day}.log`);
}

/**
 * 日志隔离：TUI 占用整个终端，任何日志输出都会撕裂画面。
 * console.* 与 process.stdout/stderr.write 一律写入日志文件；
 * 只有屏幕自身的渲染写入（screen.guarded 期间）放行到真实终端。
 */
function installLogIsolation(logPath: string, screen: TerminalScreen) {
  const stream = fs.createWriteStream(logPath, { flags: 'a' });
  let logFailed = false;
  stream.on('error', () => {
    logFailed = true;
  });
  const format = (value: unknown): string | undefined => {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return value.stack || value.message;
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  };
  const write = (level: string, args: unknown[]) => {
    try {
      if (!logFailed)
        stream.write(`[${new Date().toISOString()}] ${level} ${args.map(format).join(' ')}\n`);
    } catch {
      /* 日志失败不影响界面 */
    }
  };

  const original = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug,
  };
  console.log = (...args: unknown[]) => write('info', args);
  console.info = (...args: unknown[]) => write('info', args);
  console.warn = (...args: unknown[]) => write('warn', args);
  console.error = (...args: unknown[]) => write('error', args);
  console.debug = (...args: unknown[]) => write('debug', args);

  type StreamWrite = (chunk: unknown, ...rest: unknown[]) => boolean;
  const realStdout: StreamWrite = process.stdout.write.bind(
    process.stdout,
  ) as unknown as StreamWrite;
  const realStderr: StreamWrite = process.stderr.write.bind(
    process.stderr,
  ) as unknown as StreamWrite;
  const routeWrite = (
    real: StreamWrite,
    level: string,
    chunk: unknown,
    rest: unknown[],
  ): boolean => {
    if (screen.guarded) return real(chunk, ...rest);
    write(level, [String(chunk)]);
    const callback = rest.find((value) => typeof value === 'function') as (() => void) | undefined;
    if (callback) queueMicrotask(callback);
    return true;
  };
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]) =>
    routeWrite(realStdout, 'stdout', chunk, rest)) as unknown as typeof process.stdout.write;
  process.stderr.write = ((chunk: unknown, ...rest: unknown[]) =>
    routeWrite(realStderr, 'stderr', chunk, rest)) as unknown as typeof process.stderr.write;

  return {
    logPath,
    restore() {
      Object.assign(console, original);
      process.stdout.write = realStdout as unknown as typeof process.stdout.write;
      process.stderr.write = realStderr as unknown as typeof process.stderr.write;
      try {
        stream.end();
      } catch {
        /* ignore */
      }
    },
  };
}

/** 终端屏幕：整帧重绘（免差分，简单可靠）；guarded 期间的日志写入放行 */
function createTerminalScreen(stdout: NodeJS.WriteStream): TerminalScreen {
  const screen: TerminalScreen = {
    width: (stdout.columns && Number(stdout.columns)) || 100,
    height: (stdout.rows && Number(stdout.rows)) || 30,
    guarded: false,
    _write(text) {
      screen.guarded = true;
      try {
        stdout.write(text);
      } finally {
        screen.guarded = false;
      }
    },
    enter() {
      screen.entered = true;
      screen.mouseEnabled = true;
      screen._write(CSI + '22;0t' + ALT_ENTER + HIDE_CURSOR + MOUSE_ON + CSI + '?2004h');
      screen.setTitle('');
    },
    exit() {
      screen.entered = false;
      screen._write(
        RESET +
          CSI +
          '?2004l' +
          MOUSE_OFF +
          SHOW_CURSOR +
          CLEAR_REST +
          '\n' +
          ALT_EXIT +
          CSI +
          '23;0t',
      );
    },
    setTitle(title) {
      const label =
        'CIBYP | ' +
        (truncate(
          stripAnsi(title)
            .replace(/[\r\n\t]/g, ' ')
            .trim(),
          200,
        ) || 'New');
      if (label === screen.title) return;
      screen.title = label;
      screen._write(CH + ']0;' + label + '\u0007');
    },
    render(frame) {
      const mouseEnabled = frame.mouseEnabled !== false;
      if (screen.entered && screen.mouseEnabled !== mouseEnabled) {
        screen._write(mouseEnabled ? MOUSE_ON : MOUSE_OFF);
        screen.mouseEnabled = mouseEnabled;
      }
      screen.setTitle(frame.title || '');
      const lines = (frame.lines || []).slice(0, screen.height);
      const base =
        colorCode(frame.palette?.foreground) + colorCode(frame.palette?.background, true);
      let out = '';
      for (let i = 0; i < lines.length; i += 1) {
        // ConPTY keeps the cursor in the final cell after an exact-width write.
        // Erasing after that write removes the last character (including the
        // version suffix). Clear first and address each row explicitly so a
        // full bottom row cannot wrap or scroll the screen.
        out +=
          CSI +
          (i + 1) +
          ';1H' +
          CSI +
          '0m' +
          base +
          CLEAR_LINE +
          truncate(
            stripAnsi(lines[i], true).replace(/\n/g, ' ').replace(/\t/g, '    '),
            screen.width,
            '',
          )
            .split(RESET)
            .join(RESET + base) +
          CSI +
          '0m';
      }
      if (lines.length < screen.height)
        out += CSI + (lines.length + 1) + ';1H' + RESET + base + CLEAR_REST;
      const cursor = frame.cursor || { row: 1, col: 1 };
      out +=
        CSI +
        Math.max(1, Math.min(screen.height, cursor.row)) +
        ';' +
        Math.max(1, Math.min(screen.width, cursor.col)) +
        'H';
      out += frame.hideCursor ? HIDE_CURSOR : SHOW_CURSOR;
      if (out === screen.lastFrame) return;
      screen.lastFrame = out;
      screen._write(out);
    },
  };
  return screen;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** VM 启动等待上限（10 分钟），超时则带着 timeout 标记进主界面 */
const BOOT_TIMEOUT_MS = 10 * 60 * 1000;

/**
 * 启动 TUI。
 * @param {{
 *   runtime: object, stdout?: NodeJS.WriteStream, stdin?: NodeJS.ReadStream, argv?: string[],
 *   onExit?: Function, getBootState?: () => object, logFile?: string,
 * }} options
 */
function startTui(options: StartTuiOptions): StartTuiResult {
  const stdout = options.stdout || process.stdout;
  const stdin = options.stdin || process.stdin;
  const argv = options.argv || process.argv;
  const theme = themeFromEnv();
  const screen = createTerminalScreen(stdout);
  let quitRequested = false;

  // 交互性 = 能设原始模式（要收逐键输入）。
  // 注意：Windows 下 Electron 主进程的 stdin 不是 TTY（setRawMode 不存在），
  // 那种情况无法做交互界面 —— 渲染预览帧并提示改用纯 Node 入口（bin/cibyp-tui.js）。
  const interactive = Boolean(
    stdin.isTTY && stdout.isTTY && typeof stdin.setRawMode === 'function',
  );
  const looksLikeTerminal = Boolean(stdin.isTTY) || Boolean(stdout.isTTY);
  if (!interactive && looksLikeTerminal) {
    // 提示要在安装日志隔离之前输出（隔离后 stderr 也进文件）
    console.error(require('./text.js').t('ui.tui.cli.nonInteractive'));
    console.error(require('./text.js').t('ui.tui.cli.runNodeEntry'));
  }

  // 日志隔离：界面期间任何日志都改道文件（含网络/LLM/VM 日志）
  const logFile = options.logFile || resolveLogFile();
  const logIsolation = installLogIsolation(logFile, screen);

  const app = new TuiApp({
    runtime: options.runtime,
    theme,
    width: screen.width,
    height: screen.height,
    onQuit: () => {
      quitRequested = true;
      shutdown();
    },
    onCopy: options.copyText || require('./clipboard').copyText,
    preferences: options.preferences,
  });

  const decoder = createKeyDecoder();
  let rendering = false;
  let enteredScreen = false;

  function render() {
    if (rendering || quitRequested || !enteredScreen) return;
    rendering = true;
    try {
      screen.render(app.frame());
    } catch (error) {
      try {
        console.error('[tui] render failed:', error);
      } catch {
        /* ignore */
      }
    } finally {
      rendering = false;
    }
  }

  function enqueueKey(key: unknown) {
    Promise.resolve(app.handleKey(key))
      .catch((error: unknown) => {
        try {
          console.error('[tui] key handling failed:', error);
        } catch {
          /* ignore */
        }
        app.pushEntry({
          kind: 'system',
          text: (error as { message?: string }).message || String(error),
        });
      })
      .then(render);
  }

  const onStdin: OnStdinHandler = (chunk: unknown) => {
    for (const key of decoder.push(chunk)) enqueueKey(key);
    if (decoder.pending) {
      clearTimeout(onStdin.flushTimer);
      onStdin.flushTimer = setTimeout(() => {
        for (const key of decoder.flush()) enqueueKey(key);
      }, 30);
    }
  };

  let animTimer: ReturnType<typeof setInterval> | null = null;
  const onSigint = () => enqueueKey({ name: 'char', char: 'c', ctrl: true });
  const onSigterm = () => shutdown();
  const detachSignals = () => {
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
  };
  const onResize = () => {
    screen.width = stdout.columns || screen.width;
    screen.height = stdout.rows || screen.height;
    screen.lastFrame = null;
    app.resize(screen.width, screen.height);
    render();
  };
  const shutdown: ShutdownHandler = async () => {
    if (shutdown.done) return;
    shutdown.done = true;
    quitRequested = true;
    detachSignals();
    clearInterval(animTimer as ReturnType<typeof setInterval>);
    clearTimeout(onStdin.flushTimer);
    stdout.removeListener?.('resize', onResize);
    try {
      stdin.removeListener('data', onStdin);
      if (typeof stdin.setRawMode === 'function') stdin.setRawMode(false);
      stdin.pause();
    } catch {
      /* ignore */
    }
    try {
      if (enteredScreen) screen.exit();
      else stdout.write('\n');
    } catch {
      /* ignore */
    }
    try {
      app.dispose();
    } catch {
      /* ignore */
    }
    logIsolation.restore();
    // 同步退出：不留竞态窗口（否则控制台可能再把排队的 Ctrl+C 当信号杀掉进程）
    let code: unknown = 0;
    try {
      if (typeof options.onExit === 'function') code = await options.onExit(0);
    } catch (error) {
      console.error('[tui] shutdown failed:', error);
      code = 1;
    }
    process.exit(typeof code === 'number' ? code : 0);
  };

  // 启动流程（单渲染路径，防闪烁/防残留）：
  //   1. 先 screen.enter() 进 alt-screen（一次）
  //   2. VM 需要启动 → state.boot 置进度，动画时钟统一渲染进度屏
  //   3. VM 就绪 → state.boot 清掉，建会话，进主界面
  // 进度与主界面走同一块画布：不存在"两帧交替"，退出时 exit() 恢复干净主屏。
  const bootStartedAt = Date.now();
  const boot = (async () => {
    const getBootState = options.getBootState;
    let bootState: BootState | null | undefined =
      typeof getBootState === 'function' ? getBootState() : null;
    if (bootState && bootState.required && !bootState.ready && !bootState.failed) {
      for (;;) {
        bootState = getBootState!();
        if (quitRequested || !bootState) return;
        app.setBootStatus({
          progress: Number(bootState.progress) || 0,
          detail: bootState.detail || bootState.phase || '',
        });
        render();
        if (!bootState || !bootState.required || bootState.ready || bootState.failed) break;
        if (Date.now() - bootStartedAt > BOOT_TIMEOUT_MS) {
          bootState = Object.assign({}, bootState, { timeout: true });
          break;
        }
        await sleep(200);
      }
      app.setBootStatus(null);
    }
    if (bootState && bootState.failed) {
      try {
        console.error(
          require('./text.js').t('ui.tui.cli.vmBootFailed'),
          bootState.detail || bootState.reason || '',
        );
      } catch {
        /* ignore */
      }
    }
    const modeArg = argv.find((a) => a.startsWith('--mode='));
    const workspaceArg = argv.find((a) => a.startsWith('--workspace='));
    if (quitRequested) return;
    await app.start({
      mode: modeArg ? modeArg.slice('--mode='.length) : 'chat',
      workspacePath: workspaceArg ? workspaceArg.slice('--workspace='.length) : undefined,
      workspaceLocal: argv.includes('--workspace-local'),
    });
    if (bootState?.failed || bootState?.timeout)
      app.pushEntry({ kind: 'system', text: bootState.detail || 'VM startup failed' });
  })()
    .catch((error: unknown) => {
      app.setBootStatus(null);
      app.pushEntry({
        kind: 'system',
        text: (error as { message?: string }).message || String(error),
      });
      try {
        console.error('[tui] boot failed:', error);
      } catch {
        /* ignore */
      }
    })
    .then(() => {
      render();
    });

  if (interactive) {
    screen.enter();
    enteredScreen = true;
    try {
      stdin.setRawMode!(true);
      stdin.resume();
      if (typeof stdin.setEncoding === 'function') stdin.setEncoding('utf8');
      stdin.on('data', onStdin);
      stdout.on?.('resize', onResize);
    } catch (error) {
      console.error('[tui] terminal initialization failed:', error);
      shutdown();
      return { app, screen, boot, shutdown, logFile };
    }
  } else {
    // 非 TTY（管道/自动化，或 Windows 下的 Electron 主进程）：渲染一帧后退出，
    // 便于脚本直接读取界面文本（长驻无界面请用 --headless --web）。
    boot
      .then(() => {
        screen._write(
          app
            .frame()
            .lines.map((line) => stripAnsi(line))
            .join('\n') + '\n',
        );
        shutdown();
      })
      .catch(() => shutdown());
  }

  // 动画时钟：spinner / 闪烁 / 计时
  animTimer = setInterval(() => {
    app.tick();
    render();
  }, 120);
  if (typeof animTimer.unref === 'function') animTimer.unref();

  // 控制台信号也当作 Ctrl+C 键处理：
  //   - raw 模式下 Ctrl+C 本就是数据（0x03），走按键路径；
  //   - 非 raw（或窗口期）时控制台会发 CTRL_C_EVENT → Node 暴露为 SIGINT，
  //     若不处理会被默认行为直接杀掉（Windows 退出码 0xC000013A）。
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);

  return {
    app,
    screen,
    render,
    boot,
    shutdown,
    logFile,
    get quitRequested() {
      return quitRequested;
    },
  };
}

export = {
  startTui,
  createTerminalScreen,
  installLogIsolation,
  BOOT_TIMEOUT_MS,
  ALT_ENTER,
  ALT_EXIT,
  CH,
  CSI,
};
