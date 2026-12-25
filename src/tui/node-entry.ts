/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * TUI 的纯 Node 入口（脱离 Electron）。
 *
 *   node bin/cibyp-tui.js [--mode=chat|babe|code] [--workspace=路径] [--web]
 *
 * 工作方式：
 *   1. 安装 Electron shim（src/tui/electron-shim.js）
 *   2. 载入 src/main/main.js —— 服务装配（settings/LLM/历史/文件/终端/网络/…）
 *      与 Electron 模式共用同一套代码，457 个 IPC handler 照常注册
 *   3. main.js 的 --tui 启动块创建 Agent 运行时并拉起 TUI
 *
 * 为什么必须是纯 Node：Electron 是 GUI 子系统程序，Windows 下它的
 * process.stdin 不是 TTY（setRawMode 都不存在），无法做交互界面；
 * 而原生模块都是 N-API，Node 与 Electron 共用同一份编译产物。
 */

'use strict';

const path = require('node:path') as typeof import('node:path');
const { APP_ROOT } = require('../shared/repo-paths') as { APP_ROOT: string };
try {
  require(path.join(APP_ROOT, 'scripts/ts-backend-resolve.cjs'));
} catch {
  /* packaged runtimes may not include the dev/test resolver bridge */
}
const { installElectronShim } = require('./electron-shim.js') as {
  installElectronShim: () => unknown;
};

const ROOT: string = APP_ROOT;

interface AgentRuntimeLike {
  listSessions(): unknown[];
  [key: string]: unknown;
}

interface MainModule {
  getAgentRuntime?: () => AgentRuntimeLike | null | undefined;
  [key: string]: unknown;
}

/**
 * 启动纯 Node 运行时（不拉起 TUI，便于测试/嵌入）。
 * @param {string[]} argv 额外参数（--mode= --workspace= --web --headless …）
 * @returns {{ getAgentRuntime: Function, getTuiHandle: Function, isHeadless: Function }}
 */
function bootNodeRuntime(argv: string[] = []): MainModule {
  installElectronShim();
  const forwarded = Array.isArray(argv) ? argv.slice() : [];
  // 显式 --headless 时只跑服务（如纯 WebUI）；否则以 TUI 方式启动
  if (!forwarded.includes('--headless') && !forwarded.includes('--tui')) {
    forwarded.unshift('--tui');
  }
  process.argv = [process.argv[0], path.join(ROOT, 'src/main/main.js'), ...forwarded];
  // 入口崩溃要看得见（否则只是静默退出）
  const proc = process as NodeJS.Process & { __cibypNodeEntryErrorHandler?: boolean };
  if (!proc.__cibypNodeEntryErrorHandler) {
    proc.__cibypNodeEntryErrorHandler = true;
    process.on('uncaughtException', (error: unknown) => {
      console.error('[cibyp] uncaught exception:', error);
    });
    process.on('unhandledRejection', (error: unknown) => {
      console.error('[cibyp] unhandled rejection:', error instanceof Error ? error.stack : error);
    });
  }
  return require('../main/main.js');
}

/**
 * 等待 Agent 运行时就绪（main.js 的 whenReady 异步装配）。
 * @param {{getAgentRuntime: Function}} main
 */
async function waitForRuntime(main: MainModule, timeoutMs = 60000): Promise<AgentRuntimeLike> {
  const startedAt = Date.now();
  for (;;) {
    const runtime = main.getAgentRuntime && main.getAgentRuntime();
    if (runtime) return runtime;
    if (Date.now() - startedAt > timeoutMs) throw new Error('agent runtime did not become ready');
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
  }
}

export = { bootNodeRuntime, waitForRuntime, ROOT };

if (require.main === module) {
  const { t } = require('./text.js') as { t: (key: string, params?: unknown) => string };
  const { parseWaitPid, waitForPidExit } = require('../main/core/backend-engine') as {
    parseWaitPid: (argv: readonly unknown[]) => number;
    waitForPidExit: (pid: number, timeoutMs?: number) => Promise<boolean>;
  };
  const args = process.argv.slice(2);
  const waitPid = parseWaitPid(args);
  (async () => {
    if (waitPid > 0) await waitForPidExit(waitPid, 15000);
    const main = bootNodeRuntime(args);
    const runtime = await waitForRuntime(main);
    console.error(t('ui.tui.cli.headlessReady', { count: runtime.listSessions().length }));
  })().catch((error) => {
    console.error(t('ui.tui.cli.bootFailed'), error);
    process.exit(1);
  });
}
