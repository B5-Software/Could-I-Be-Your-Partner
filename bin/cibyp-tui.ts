#!/usr/bin/env node
/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * cibyp-tui —— 纯 Node 的 CIBYP 终端界面（脱离 Electron）。
 *
 *   cibyp-tui                          Chat 模式
 *   cibyp-tui --mode=babe              Babe 模式
 *   cibyp-tui --mode=code --workspace=/path
 *   cibyp-tui --web                    同时提供 WebUI
 *   cibyp-tui --headless --web         只跑服务（不开终端界面）
 */
'use strict';
(() => {
  const args = process.argv.slice(2);
  if (args[0] === 'alias') {
    require('../tui/launcher')
      .launch('tui', args)
      .catch((error: { message?: string }) => {
        console.error('[cibyp-tui]', error.message);
        process.exitCode = 1;
      });
    return;
  }
  if (args.includes('--version') || args.includes('-v')) {
    console.log(require('../../package.json').version.split('+')[0]);
    return;
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`CIBYP terminal interface

  cibyp-tui                         Chat
  cibyp-tui --mode=babe             Babe
  cibyp-tui --mode=code --workspace=/path
  cibyp-tui --engine=rust|node      Prefer Rust or Node backend engine
  cibyp-tui --lite | --full         Use lightweight Rust TUI or full Node TUI
  cibyp-tui --headless --web        Web service

Use /help for interactive commands, /backend node|rust to switch engines.
GUI, TUI and WebUI connect to one shared backend.`);
    return;
  }

  const fs = require('node:fs');
  const path = require('node:path');
  const { spawn } = require('node:child_process');

  function findRustTuiBinary(): string | null {
    const exe = process.platform === 'win32' ? 'cibyp-tui-rs.exe' : 'cibyp-tui-rs';
    const root = (require('../shared/repo-paths') as { APP_ROOT: string }).APP_ROOT;
    for (const cand of [
      process.env.CIBYP_RUST_TUI_BIN,
      path.join(root, 'dist', 'rust-core', exe),
      path.join(root, 'native', 'baby', 'target', 'release', exe),
      path.join(root, 'native', 'baby', 'target', 'debug', exe),
    ].filter(Boolean)) {
      if (fs.existsSync(cand)) return cand;
    }
    return null;
  }

  const wantsHeadless = args.includes('--headless') || args.includes('--web');
  const wantsFull = args.includes('--full');
  const wantsLite = args.includes('--lite') || args.includes('--rust-tui');
  const { createAppPaths } = require('../tui/electron-shim');
  const engineKit = require('../main/core/backend-engine');
  const userData = createAppPaths().userData;
  const preferredEngine = engineKit.readPreferredEngine(userData, args, process.env);
  const rustTuiBin =
    !wantsHeadless && !wantsFull && (wantsLite || preferredEngine === 'rust')
      ? findRustTuiBinary()
      : null;

  if (rustTuiBin) {
    require('../tui/backend-connect')
      .ensureBackend(args)
      .then((client: { close(): void }) => {
        client.close();
        const child = spawn(
          rustTuiBin,
          ['--user-data', userData, ...args.filter((a) => a.startsWith('--mode'))],
          {
            stdio: 'inherit',
            env: { ...process.env, CIBYP_USER_DATA: userData },
          },
        );
        child.once('exit', (code: number | null) => {
          process.exitCode = code || 0;
        });
      })
      .catch((error: { message?: string }) => {
        console.error('[cibyp-tui]', error.message);
        process.exitCode = 1;
      });
    return;
  }

  require('../tui/backend-connect')
    .launchClient(args)
    .catch((error: { message?: string }) => {
      console.error('[cibyp-tui]', error.message);
      process.exitCode = 1;
    });
})();
