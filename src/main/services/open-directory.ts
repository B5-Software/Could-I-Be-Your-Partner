/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs: typeof import('node:fs').promises = require('node:fs').promises;
const path: typeof import('node:path') = require('node:path');
const { execFile, spawn } = require('node:child_process') as typeof import('node:child_process');
const { promisify } = require('node:util') as typeof import('node:util');
const { hasGraphicalEnvironment } = require('../core/graphical-environment') as {
  hasGraphicalEnvironment: (options?: Record<string, unknown>) => Promise<boolean>;
};

type RunCommand = (
  command: string,
  args: string[],
  options?: { timeout?: number },
) => Promise<unknown>;

interface OpenDirectoryOptions {
  desktop?: () => Promise<boolean>;
  run?: RunCommand;
  spawnProcess?: typeof spawn;
  platform?: string;
}

async function openDirectory(
  directory: string,
  {
    desktop = hasGraphicalEnvironment,
    run = promisify(execFile) as RunCommand,
    spawnProcess = spawn,
    platform = process.platform,
  }: OpenDirectoryOptions = {},
) {
  if (!(await desktop()))
    return { ok: false, code: 'NO_DESKTOP', error: 'No usable graphical desktop is available' };
  const target = path.resolve(directory);
  if (!(await fs.stat(target)).isDirectory())
    return { ok: false, error: 'Current workspace is not a directory' };
  if (platform === 'win32') {
    // Explorer can stay alive indefinitely, or exit nonzero after handing off
    // to an existing process. Wait for launch, not exit, and show its window.
    await new Promise<void>((resolve, reject) => {
      const child = spawnProcess('explorer.exe', [target], {
        windowsHide: false,
        detached: true,
        stdio: 'ignore',
      });
      child.once('error', reject);
      child.once('spawn', () => {
        child.unref();
        resolve();
      });
    });
  } else
    await run(platform === 'darwin' ? '/usr/bin/open' : 'xdg-open', [target], { timeout: 10000 });
  return { ok: true, path: target };
}
export { openDirectory };
