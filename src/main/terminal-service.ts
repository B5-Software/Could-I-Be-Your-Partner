/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * 终端（node-pty）IPC 服务：创建/读写/调整/终止终端会话，以及按会话
 * 定向中止。通过工厂函数注入 mainWindow 与 settings 的访问器。
 */

'use strict';

import * as fs from 'node:fs';
import * as os from 'node:os';

interface IpcMainLike {
  handle<A extends unknown[]>(
    channel: string,
    listener: (event: unknown, ...args: A) => unknown,
  ): void;
}

interface MainWindowLike {
  isDestroyed(): boolean;
  webContents: {
    send(channel: string, payload: unknown): void;
  };
}

interface TerminalSettings {
  terminal?: {
    abortStrategy?: string;
    [key: string]: unknown;
  } | null;
  runtime?: {
    location?: string;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

interface VmServiceLike {
  emergencyHost?: unknown;
  prepareTerminalDirectory(cwd: unknown): Promise<string>;
}

interface SelectShellResult {
  canceled?: boolean;
  filePaths?: string[];
}

interface RegisterTerminalIpcDeps {
  ipcMain: IpcMainLike;
  getMainWindow: () => MainWindowLike | null | undefined;
  getSettings: () => TerminalSettings;
  getVmService?: (() => VmServiceLike | null | undefined) | null;
  selectShellBinary: (location: string) => Promise<SelectShellResult>;
  publishEvent?: ((channel: string, payload: unknown) => void) | null;
  ensureWorkspaceDir?: ((dir: string) => void) | null;
}

interface TerminalExitEvent {
  exitCode: number;
}

interface TerminalLike {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  onData(cb: (data: string) => void): void;
  onExit(cb: (event: TerminalExitEvent) => void): void;
}

interface VmPtyTerminal extends TerminalLike {
  ready(): Promise<unknown>;
}

interface VmPtyAdapterConstructor {
  new (opts: {
    vmService: VmServiceLike;
    cwd: string;
    shell: string;
    args: string[];
  }): VmPtyTerminal;
}

interface TerminalCommandResult {
  ok?: boolean;
  error?: string;
  [key: string]: unknown;
}

interface TerminalCommandTracker {
  append(data: string): void;
  end(error?: string): void;
  interrupt(): void;
  start(command: string): TerminalCommandResult | null;
  wait(timeoutMs?: number): Promise<TerminalCommandResult>;
}

interface TerminalCommandModule {
  TerminalCommand: new (term: TerminalLike, shellName: string) => TerminalCommandTracker;
  cleanTerminalOutput(raw: unknown): string;
}

interface TerminalShellResult {
  file: string;
  args: string[];
  location?: string;
}

interface TerminalShellModule {
  resolveTerminalShell(
    settings: TerminalSettings,
    location: string,
    service?: VmServiceLike | null,
  ): Promise<TerminalShellResult>;
}

interface TerminalPtyCleanupModule {
  releaseExitedPty(terminal: TerminalLike): void;
}

interface LlmRetryModule {
  abortAllRequests(): number;
  abortRequests(filter: { sessionKey?: string }): number;
}

interface SandboxRunnerModule {
  detectBackend(): { backend: string | null; available: boolean; [key: string]: unknown };
  confine(
    argv: string[],
    raw: { mode: string; workspaceRoot: string },
  ): { argv: string[]; confined: boolean; [key: string]: unknown };
}

interface NodePtyModule {
  spawn(
    shell: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string | undefined>;
    },
  ): TerminalLike;
}

interface TerminalEntry {
  term: TerminalLike;
  fullHistory: string;
  cwd: string;
  createdAt: number;
  lastCommand: string;
  shellName: string;
  ownerSessionKey: string | null;
  sandboxMode: string;
  sandboxed: boolean;
  location?: string;
  totalChars?: number;
  commandTracker?: TerminalCommandTracker;
}

interface ExitedTerminal {
  exitCode: number | null | undefined;
  killed: boolean;
  exitedAt: number;
  tail: string;
}

interface MissingTerminalResult {
  ok: false;
  code: string;
  error: string;
  exited?: boolean;
  exitCode?: number | null | undefined;
  lastOutput?: string;
}

interface MakeTerminalOptions {
  sessionKey?: unknown;
  sandboxMode?: string;
  [key: string]: unknown;
}

interface AbortTerminalsResult {
  killedTerminals: number;
  abortStrategy: string;
}

const { abortAllRequests, abortRequests } = require('./llm-retry') as LlmRetryModule;
const { TerminalCommand, cleanTerminalOutput } =
  require('./services/terminal-command') as TerminalCommandModule;
const { resolveTerminalShell } = require('./core/terminal-shell') as TerminalShellModule;
const { releaseExitedPty } = require('./core/terminal-pty-cleanup') as TerminalPtyCleanupModule;

function registerTerminalIpc({
  ipcMain,
  getMainWindow,
  getSettings,
  getVmService,
  selectShellBinary,
  publishEvent,
  ensureWorkspaceDir,
}: RegisterTerminalIpcDeps) {
  const terminals = new Map<number, TerminalEntry>();
  const exitedTerminals = new Map<number, ExitedTerminal>();
  let terminalIdCounter = 0;
  const TERMINAL_HISTORY_MAX = 100000; // 100KB
  const EXITED_HISTORY_MAX = 20;
  const EXITED_TTL_MS = 5 * 60 * 1000;
  const normalizeTerminalId = (id: unknown): number | null => {
    const num = Number(id);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
  };
  const getTerminal = (id: unknown): TerminalEntry | undefined => {
    const num = normalizeTerminalId(id);
    return num ? terminals.get(num) : undefined;
  };
  const rememberExitedTerminal = (
    id: number,
    entry: TerminalEntry | null | undefined,
    exitCode: number | null | undefined,
    killed = false,
  ): void => {
    const tail = cleanTerminalOutput(entry?.fullHistory || '')
      .trim()
      .split('\n')
      .slice(-10)
      .join('\n');
    exitedTerminals.set(id, { exitCode, killed, exitedAt: Date.now(), tail });
    if (exitedTerminals.size > EXITED_HISTORY_MAX) {
      const oldest = exitedTerminals.keys().next().value as number;
      exitedTerminals.delete(oldest);
    }
  };
  const missingTerminal = (id: unknown): MissingTerminalResult => {
    const num = normalizeTerminalId(id);
    const exited = num ? exitedTerminals.get(num) : null;
    if (exited && Date.now() - exited.exitedAt <= EXITED_TTL_MS) {
      return {
        ok: false,
        code: 'TERMINAL_GONE',
        exited: true,
        exitCode: exited.exitCode,
        lastOutput: exited.tail,
        error: `Terminal ${num} already exited (code ${exited.exitCode ?? 'unknown'}). Create a new terminal with makeTerminal if you need an interactive session, or use runShellScriptCode for ordinary commands.`,
      };
    }
    return {
      ok: false,
      code: num ? 'TERMINAL_GONE' : 'TERMINAL_ID_REQUIRED',
      error:
        'Terminal does not exist. Use the terminalId returned by makeTerminal for interactive commands. For one-shot commands use runShellScriptCode.',
    };
  };

  // 特殊按键 → 终端转义序列（用于 TUI/menuconfig 键盘交互）
  // 参考 xterm 与 readline 的标准按键编码
  const TERMINAL_KEY_SEQUENCES: Record<string, string> = {
    Enter: '\r',
    Return: '\r',
    Tab: '\t',
    Escape: '\x1b',
    Esc: '\x1b',
    Backspace: '\x7f',
    Delete: '\x1b[3~',
    Up: '\x1b[A',
    Down: '\x1b[B',
    Right: '\x1b[C',
    Left: '\x1b[D',
    Home: '\x1b[H',
    End: '\x1b[F',
    PageUp: '\x1b[5~',
    PageDown: '\x1b[6~',
    F1: '\x1bOP',
    F2: '\x1bOQ',
    F3: '\x1bOR',
    F4: '\x1bOS',
    F5: '\x1b[15~',
    F6: '\x1b[17~',
    F7: '\x1b[18~',
    F8: '\x1b[19~',
    F9: '\x1b[20~',
    F10: '\x1b[21~',
    F11: '\x1b[23~',
    F12: '\x1b[24~',
    Insert: '\x1b[2~',
    Space: ' ',
    CtrlC: '\x03',
    CtrlD: '\x04',
    CtrlZ: '\x1a',
    CtrlA: '\x01',
    CtrlE: '\x05',
    CtrlW: '\x17',
    CtrlU: '\x15',
    CtrlL: '\x0c',
    CtrlR: '\x12',
    CtrlT: '\x14',
    CtrlG: '\x07',
    CtrlH: '\x08',
    CtrlJ: '\x0a',
    CtrlK: '\x0b',
    CtrlN: '\x0e',
    CtrlP: '\x10',
    CtrlX: '\x18',
    CtrlY: '\x19',
    AltEnter: '\x1b\r',
    AltUp: '\x1b\x1b[A',
    AltDown: '\x1b\x1b[B',
    ShiftTab: '\x1b[Z',
  };

  function _broadcastTerminalEvent(channel: string, payload: unknown): void {
    if (publishEvent) {
      publishEvent(channel, payload);
      return;
    }
    const win = getMainWindow();
    if (!win || win.isDestroyed()) return;
    try {
      win.webContents.send(channel, payload);
    } catch {
      /* ignore */
    }
  }

  function _appendTerminalData(id: number, entry: TerminalEntry, data: string): void {
    entry.commandTracker?.append(data);
    entry.fullHistory += data;
    entry.totalChars = (entry.totalChars || 0) + data.length;
    if (entry.fullHistory.length > TERMINAL_HISTORY_MAX) {
      // 保留尾部一半，丢弃头部
      entry.fullHistory = entry.fullHistory.slice(-TERMINAL_HISTORY_MAX / 2);
    }
    _broadcastTerminalEvent('terminal:data', { id, data, endOffset: entry.totalChars });
  }

  ipcMain.handle('terminal:shellInfo', async (_event: unknown, location: string) => {
    try {
      return {
        ok: true,
        ...(await resolveTerminalShell(getSettings(), location, getVmService?.())),
      };
    } catch (error) {
      return { ok: false, error: (error as { message?: unknown }).message };
    }
  });
  ipcMain.handle('terminal:pickShell', async (_event: unknown, location: string) => {
    if (!['host', 'vm'].includes(location)) return { ok: false, error: 'Invalid Shell location' };
    try {
      const result = await selectShellBinary(location);
      return { ok: true, canceled: result.canceled, file: result.filePaths?.[0] || '', location };
    } catch (error) {
      return { ok: false, error: (error as { message?: unknown }).message };
    }
  });

  ipcMain.handle(
    'terminal:make',
    async (_event: unknown, cwd: unknown, opts: MakeTerminalOptions = {}) => {
      try {
        const id = ++terminalIdCounter;
        // 运行位置=虚拟机：终端直接开在 VM 内（ssh2 真 PTY），与本机终端共用同一套 IPC 与 UI。
        // 工作区内路径映射由 vm-pty 提供；P2 的工作区同步模块会注入真实映射表。
        const rt = (() => {
          try {
            return getSettings().runtime || {};
          } catch {
            return {};
          }
        })();
        const vmSvc = typeof getVmService === 'function' ? getVmService() : null;
        if (rt.location === 'vm' && !vmSvc?.emergencyHost) {
          if (!vmSvc) throw new Error('Virtual machine service is unavailable');
          const { VmPtyAdapter } = require('./vm/vm-pty') as {
            VmPtyAdapter: VmPtyAdapterConstructor;
          };
          const shell = await resolveTerminalShell(getSettings(), 'vm', vmSvc);
          const vmCwd = await vmSvc.prepareTerminalDirectory(cwd);
          const term = new VmPtyAdapter({
            vmService: vmSvc,
            cwd: vmCwd,
            shell: shell.file,
            args: shell.args,
          });
          const entry: TerminalEntry = {
            term,
            fullHistory: '',
            cwd: vmCwd,
            createdAt: Date.now(),
            lastCommand: '',
            shellName: shell.file,
            ownerSessionKey: typeof opts.sessionKey === 'string' ? opts.sessionKey : null,
            sandboxMode: 'vm',
            sandboxed: true,
            location: 'vm',
          };
          entry.commandTracker = new TerminalCommand(term, entry.shellName);
          term.onData((data) => _appendTerminalData(id, entry, data));
          term.onExit(({ exitCode }) => {
            entry.commandTracker!.end();
            rememberExitedTerminal(id, entry, exitCode);
            terminals.delete(id);
            _broadcastTerminalEvent('terminal:exit', { id, exitCode });
          });
          await term.ready();
          terminals.set(id, entry);
          _broadcastTerminalEvent('terminal:created', { id });
          return {
            ok: true,
            terminalId: id,
            cwd: vmCwd,
            createdAt: entry.createdAt,
            location: 'vm',
            shell: shell.file,
            args: shell.args,
          };
        }
        const pty = require('node-pty') as NodePtyModule;
        // Shell 选择：手动选择（设置-终端）优先，否则自动检测
        const shell = await resolveTerminalShell(getSettings(), 'host');
        const shellName = shell.file;
        const shellArgs = shell.args;
        // 优先使用传入的工作目录（Chat 模式工作目录 / Code 模式工作区）；若为惰性未物化目录则先物化，防止误回退到家目录
        if (
          cwd &&
          typeof cwd === 'string' &&
          !fs.existsSync(cwd) &&
          typeof ensureWorkspaceDir === 'function'
        ) {
          try {
            ensureWorkspaceDir(cwd);
          } catch {
            /* ignore */
          }
        }
        const effectiveCwd =
          cwd && typeof cwd === 'string' && fs.existsSync(cwd) ? cwd : os.homedir();
        // macOS 打包后 process.env 可能被精简（从 Finder 启动时 PATH 只有 /usr/bin:/bin），
        // 显式补充关键环境变量，确保 shell 内命令（如 git、node）可正常工作。
        // 注意：posix_spawnp 失败的根因是 spawn-helper 二进制被困在 app.asar 内，
        // 已通过 package.json 的 asarUnpack 配置 node_modules/node-pty/**/* 解决。
        const userInfo = os.userInfo();
        const env: Record<string, string | undefined> = {
          ...process.env,
          TERM: 'xterm-256color',
          HOME: process.env.HOME || userInfo.homedir || os.homedir(),
          USER: process.env.USER || userInfo.username,
          LOGNAME: process.env.LOGNAME || process.env.USER || userInfo.username,
          SHELL: shellName,
          PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
        };
        // 沙箱：受限模式（read-only / workspace-write）用后端包装 pty shell；
        // danger-full-access 或缺省时透传。后端不可用则 fail-closed 抛错。
        let spawnShell = shellName;
        let spawnArgs = shellArgs;
        let confined = false;
        const sandboxMode = (opts && opts.sandboxMode) || 'danger-full-access';
        if (sandboxMode !== 'danger-full-access') {
          const sandboxRunner = require('./sandbox-runner') as SandboxRunnerModule;
          // Windows 受限后端（cibyp-sandbox）无法透传 ConPTY 伪终端（进程属性无法
          // 跨包装器转发，TUI/交互式程序会损坏）—— fail-closed，给出明确提示。
          if (process.platform === 'win32' && sandboxRunner.detectBackend().backend === 'acl') {
            throw new Error(
              'Windows 受限沙箱模式暂不支持终端：ConPTY 伪终端无法穿越沙箱包装器，请在设置中关闭该会话的沙箱或改用完整访问模式',
            );
          }
          const wrapped = sandboxRunner.confine([shellName, ...shellArgs], {
            mode: sandboxMode,
            workspaceRoot: effectiveCwd,
          });
          spawnShell = wrapped.argv[0];
          spawnArgs = wrapped.argv.slice(1);
          confined = wrapped.confined;
        }
        const term = pty.spawn(spawnShell, spawnArgs, {
          name: 'xterm',
          cols: 120,
          rows: 30,
          cwd: effectiveCwd,
          env,
        });
        // fullHistory is bounded raw PTY data for xterm replay.
        const entry: TerminalEntry = {
          term,
          fullHistory: '',
          cwd: effectiveCwd,
          createdAt: Date.now(),
          lastCommand: '',
          shellName,
          ownerSessionKey: typeof opts.sessionKey === 'string' ? opts.sessionKey : null,
          sandboxMode,
          sandboxed: confined,
        };
        entry.commandTracker = new TerminalCommand(term, entry.shellName);
        term.onData((data) => _appendTerminalData(id, entry, data));
        term.onExit(({ exitCode }) => {
          releaseExitedPty(term);
          entry.commandTracker!.end();
          rememberExitedTerminal(id, entry, exitCode);
          terminals.delete(id);
          _broadcastTerminalEvent('terminal:exit', { id, exitCode });
        });
        terminals.set(id, entry);
        _broadcastTerminalEvent('terminal:created', { id });
        return {
          ok: true,
          terminalId: id,
          cwd: effectiveCwd,
          createdAt: entry.createdAt,
          location: 'host',
          shell: shell.file,
          args: shell.args,
        };
      } catch (e) {
        // 捕获详细错误信息，便于诊断
        const err = e as { stack?: string; message?: string };
        const detail = err.stack || err.message;
        console.error('[terminal:make] failed:', detail);
        return { ok: false, error: err.message, detail };
      }
    },
  );

  // 列出所有终端元数据（用于前端标签页展示）
  ipcMain.handle('terminal:list', () => {
    const list: Array<{
      id: number;
      cwd: string;
      createdAt: number;
      lastCommand: string;
      shellName: string;
      exited: boolean;
    }> = [];
    for (const [id, t] of terminals) {
      list.push({
        id,
        cwd: t.cwd,
        createdAt: t.createdAt,
        lastCommand: t.lastCommand,
        shellName: t.shellName,
        exited: false, // onExit 后会从 Map 中删除
      });
    }
    return { ok: true, terminals: list };
  });

  // xterm.js 用户输入回写到 pty
  ipcMain.handle('terminal:write', (_event: unknown, id: unknown, data: unknown) => {
    const t = getTerminal(id);
    if (!t) return missingTerminal(id);
    try {
      // \n → \r：pty 终端只认 \r 作为回车，TUI/menuconfig 交互时按 \n 不会提交
      let payload = String(data);
      if (payload.includes('\n')) payload = payload.replace(/\r\n|\n/g, '\r');
      t.term.write(payload);
      // 简单识别命令行：以 \r 结尾的输入视为命令（用于标签页标题展示）
      if (payload.endsWith('\r')) {
        const cmd = payload.replace(/\r$/, '').trim();
        if (cmd) t.lastCommand = cmd.slice(0, 60);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  // 发送指定文本（不自动回车，用于 TUI/menuconfig 输入框）
  ipcMain.handle('terminal:sendText', (_event: unknown, id: unknown, text: unknown) => {
    const t = getTerminal(id);
    if (!t) return missingTerminal(id);
    try {
      let payload = String(text || '');
      if (payload.includes('\n')) payload = payload.replace(/\r\n|\n/g, '\r');
      t.term.write(payload);
      return { ok: true, sent: payload };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  // 发送特殊按键序列（Enter/Tab/Esc/方向键/功能键/组合键），用于 TUI/menuconfig 键盘导航
  ipcMain.handle('terminal:pressKey', (_event: unknown, id: unknown, keyName: string) => {
    const t = getTerminal(id);
    if (!t) return missingTerminal(id);
    const seq = TERMINAL_KEY_SEQUENCES[keyName];
    if (!seq) return { ok: false, error: `未知按键: ${keyName}` };
    try {
      t.term.write(seq);
      if (keyName === 'CtrlC') t.commandTracker?.interrupt();
      return { ok: true, key: keyName };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  // 读取终端输出：lastLines>0 时只返回末尾 N 行，否则返回全部
  ipcMain.handle('terminal:read', (_event: unknown, id: unknown, lastLines?: number | null) => {
    const t = getTerminal(id);
    if (!t) return missingTerminal(id);
    const cleaned = cleanTerminalOutput(t.fullHistory);
    let text = cleaned;
    if (lastLines && lastLines > 0) {
      const lines = cleaned.split('\n');
      text = lines.slice(-lastLines).join('\n');
    }
    return { ok: true, output: text, full: text === cleaned, length: text.length };
  });

  // xterm.js fit 后调用，调整 pty 尺寸
  ipcMain.handle('terminal:resize', (_event: unknown, id: unknown, cols: number, rows: number) => {
    const t = getTerminal(id);
    if (!t) return missingTerminal(id);
    try {
      t.term.resize(Math.max(1, Math.floor(cols)), Math.max(1, Math.floor(rows)));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  // 获取终端完整历史（用于 xterm.js 后加入时回放）
  ipcMain.handle('terminal:getHistory', (_event: unknown, id: unknown) => {
    const t = getTerminal(id);
    if (!t) return missingTerminal(id);
    return { ok: true, history: t.fullHistory, endOffset: t.totalChars || 0 };
  });

  async function executeTrackedCommand(id: unknown, command: unknown, timeoutMs?: number) {
    const numId = normalizeTerminalId(id);
    const t = numId ? terminals.get(numId) : undefined;
    if (!t) return missingTerminal(id);
    if (command != null && String(command).trim()) {
      const error = t.commandTracker!.start(String(command));
      if (error) return error;
      t.lastCommand = String(command).slice(0, 60);
    }
    return { ...(await t.commandTracker!.wait(timeoutMs)), terminalId: numId };
  }
  ipcMain.handle(
    'terminal:run',
    (_event: unknown, id: unknown, command: unknown, yieldMs: number = 0) =>
      executeTrackedCommand(id, command, yieldMs),
  );
  ipcMain.handle(
    'terminal:await',
    (_event: unknown, id: unknown, command: unknown, timeoutMs?: number) =>
      executeTrackedCommand(id, command, timeoutMs),
  );
  ipcMain.handle('terminal:kill', (_event: unknown, id: unknown) => {
    const numId = normalizeTerminalId(id);
    const t = numId ? terminals.get(numId) : undefined;
    if (t) {
      t.commandTracker!.end();
      rememberExitedTerminal(numId as number, t, 0, true);
      try {
        t.term.kill();
      } catch {
        /* ignore */
      }
      terminals.delete(numId as number);
      _broadcastTerminalEvent('terminal:exit', { id: numId, exitCode: 0, killed: true });
    }
    return { ok: true };
  });

  // ---- 中止 AI 请求与终端 ----
  function abortTerminalsForSession(
    sessionKey: string | null,
    scopeAll = false,
  ): AbortTerminalsResult {
    // Abort 聊天时的终端策略（设置-终端）：
    //   'kill'   - 直接掐断整个运行中的终端（默认）
    //   'clearC' - 传入 Ctrl+C（保留终端，仅中止当前进程）
    //   'none'   - 不管，让终端继续运行
    const strategy =
      (getSettings().terminal &&
        (getSettings().terminal as { abortStrategy?: string }).abortStrategy) ||
      'kill';
    let termCount = 0;
    const termIds = [...terminals.keys()];
    for (const id of termIds) {
      const t = terminals.get(id);
      if (!t || !t.term) continue;
      if (!scopeAll && sessionKey && t.ownerSessionKey !== sessionKey) continue;
      try {
        if (strategy === 'clearC') {
          // 向运行中的进程发送 Ctrl+C（SIGINT 等效），保留终端会话
          t.term.write('\x03');
          t.commandTracker?.interrupt();
          termCount++;
        } else if (strategy === 'none') {
          // 不管：让终端继续运行
        } else {
          // 'kill'（默认）：直接掐断终端
          t.commandTracker?.end();
          rememberExitedTerminal(id, t, 0, true);
          t.term.kill();
          terminals.delete(id);
          _broadcastTerminalEvent('terminal:exit', { id, exitCode: 0, killed: true });
          termCount++;
        }
      } catch {
        /* ignore */
      }
    }
    return { killedTerminals: termCount, abortStrategy: strategy };
  }

  // ---- 瞬间中止所有 AI 请求 + 杀掉所有正在运行的终端（停止按钮） ----
  ipcMain.handle('agent:abortAll', () => {
    const reqCount = abortAllRequests();
    const terminalResult = abortTerminalsForSession(null, true);
    console.log(
      `[Agent] Aborted ${reqCount} LLM request(s); terminal strategy='${terminalResult.abortStrategy}', affected ${terminalResult.killedTerminals} terminal(s)`,
    );
    return {
      ok: true,
      abortedRequests: reqCount,
      killedTerminals: terminalResult.killedTerminals,
      abortStrategy: terminalResult.abortStrategy,
    };
  });

  // ---- 按会话定向中止：只停止指定会话的 LLM 请求和终端 ----
  ipcMain.handle('agent:abort', (_event: unknown, opts: { sessionKey?: unknown } = {}) => {
    const sessionKey = String(opts.sessionKey || '');
    if (!sessionKey) return { ok: false, error: 'missing sessionKey' };
    const reqCount = abortRequests({ sessionKey });
    const terminalResult = abortTerminalsForSession(sessionKey, false);
    return {
      ok: true,
      abortedRequests: reqCount,
      killedTerminals: terminalResult.killedTerminals,
      abortStrategy: terminalResult.abortStrategy,
    };
  });

  return { abortTerminalsForSession };
}

export = registerTerminalIpc;
