/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const path = require('node:path') as typeof import('node:path');
const { APP_ROOT } = require('../shared/repo-paths') as { APP_ROOT: string };
const { spawn } = require('node:child_process') as typeof import('node:child_process');
const { hasGraphicalEnvironment } = require('../main/core/graphical-environment') as {
  hasGraphicalEnvironment: () => Promise<boolean>;
};

interface AliasCommandOptions {
  node: string;
  entries: Record<string, string>;
  arguments: Record<string, string[]>;
}

interface LaunchOptions {
  resources?: string;
  executable?: string;
  graphical?: () => boolean | Promise<boolean>;
  spawnProcess?: typeof spawn;
  startTui?: (args: string[], root: string) => void;
}

function startTerminal(args: string[], root: string): void {
  process.argv = [process.execPath, path.join(root, 'bin/cibyp-tui.js'), ...args];
  require(path.join(root, 'bin/cibyp-tui.js'));
}

async function launch(
  mode: string,
  args: string[],
  {
    resources,
    executable,
    graphical = hasGraphicalEnvironment,
    spawnProcess = spawn,
    startTui = startTerminal,
  }: LaunchOptions = {},
): Promise<void> {
  const root = APP_ROOT;
  if (args[0] === 'alias') {
    const { aliasCommand } = require(
      resources
        ? path.join(resources, 'cli/aliases.cjs')
        : path.join(root, 'packages/npm/lib/aliases.cjs'),
    ) as { aliasCommand: (args: string[], options: AliasCommandOptions) => Promise<void> | void };
    const nativeEntry = resources && path.join(resources, 'cli/launch.cjs');
    await aliasCommand(args.slice(1), {
      node: process.execPath,
      entries: Object.fromEntries(
        ['gui', 'code', 'tui', 'webui'].map((kind) => [
          kind,
          nativeEntry ||
            path.join(root, 'bin', kind === 'gui' ? 'cibyp.js' : 'cibyp-' + kind + '.js'),
        ]),
      ),
      arguments: nativeEntry
        ? { gui: ['gui'], code: ['code'], tui: ['tui'], webui: ['webui'] }
        : {},
    });
    return;
  }
  if (mode === 'code') {
    args = ['--mode=code', '--workspace=' + process.cwd(), '--workspace-local', ...args];
    mode = 'tui';
  }
  if (resources) {
    process.env.CIBYP_PACKAGED_RESOURCES = resources;
    process.env.CIBYP_ELECTRON_EXECUTABLE = executable;
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath = resources;
  }
  if (args.includes('--version') || args.includes('-v')) {
    console.log(require('../../package.json').version.split('+')[0]);
    return;
  }
  if (args.includes('--help') || args.includes('-h')) {
    console.log(`CIBYP

  cibyp               Start the graphical App; use TUI when no desktop is available
  cibyp-tui           Start the terminal interface
  cibyp-code          Start Code TUI in the current terminal directory
  cibyp alias add <name> / remove <name> / list
  cibyp-tui --mode=code --workspace=/path

GUI, TUI and WebUI connect to one shared backend.
Use /help, /sessions and /workspace inside TUI.`);
    return;
  }
  if (mode === 'webui') {
    await require('./backend-connect').launchClient(args, true);
    return;
  }
  if (
    mode === 'tui' ||
    args.includes('--tui') ||
    args.includes('--headless') ||
    !(await graphical())
  ) {
    startTui(args, root);
    return;
  }
  if (!process.env.APPIMAGE) {
    await require('../main/core/app-launcher').startApp(args, {
      resources,
      executable,
      spawnProcess,
    });
    return;
  }
  const target = executable || (require('electron') as string);
  await new Promise<void>((resolve, reject) => {
    const keepMounted = !!process.env.APPIMAGE;
    const child = spawnProcess(target, resources ? args : [root, ...args], {
      detached: !keepMounted,
      stdio: keepMounted ? 'inherit' : 'ignore',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: undefined },
    });
    child.once('error', reject);
    if (keepMounted)
      child.once('exit', (code) => {
        process.exitCode = code || 0;
        resolve();
      });
    else
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
  });
}

export = { launch };
