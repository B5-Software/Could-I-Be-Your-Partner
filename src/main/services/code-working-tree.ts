/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const path = require('node:path') as typeof import('node:path');
const fsSync = require('node:fs') as typeof import('node:fs');
const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const { execFile } = require('node:child_process') as typeof import('node:child_process');
const { promisify } = require('node:util') as typeof import('node:util');
const run = promisify(execFile) as (
  file: string,
  args: string[],
  options: {
    cwd: string;
    windowsHide: boolean;
    timeout: number;
    maxBuffer: number;
    env: NodeJS.ProcessEnv;
  },
) => Promise<{ stdout: string; stderr: string }>;

interface WorkingTreeChange {
  id: string;
  source: string;
  path: string;
  status: string;
  summary: string;
}

interface WorkingTreeResult {
  ok: boolean;
  changes?: WorkingTreeChange[];
  diff?: string;
  error?: string;
}

// Read-only working-tree information. Agent checkpoints are managed separately
// by the Code-OSS extension and never invoke Git restore/reset.
async function workingTree(
  directory: string | null | undefined,
  file: string | null = '',
): Promise<WorkingTreeResult> {
  if (!directory || !path.isAbsolute(directory)) return { ok: true, changes: [] };
  let root = path.resolve(directory);
  try {
    root =
      typeof fsSync.realpathSync.native === 'function'
        ? fsSync.realpathSync.native(root)
        : fsSync.realpathSync(root);
  } catch {
    /* keep resolved path if unreadable */
  }
  const git = async (...args: string[]): Promise<string> =>
    (
      await run(
        'git',
        [
          '--no-optional-locks',
          '--literal-pathspecs',
          '-c',
          'core.fsmonitor=false',
          '-c',
          'core.quotePath=false',
          '-c',
          'color.ui=false',
          ...args,
        ],
        {
          cwd: root,
          windowsHide: true,
          timeout: 10000,
          maxBuffer: 4 * 1024 * 1024,
          env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: '' },
        },
      )
    ).stdout;
  try {
    const inside = (p: string): boolean =>
      !!p && !path.isAbsolute(p) && p !== '..' && !p.startsWith('..' + path.sep);
    if (file) {
      const name = path.relative(root, file);
      if (!inside(name)) return { ok: false, error: 'File outside workspace' };
      const args = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames'];
      const head = await git('rev-parse', '--verify', 'HEAD').then(
        () => ['HEAD'],
        () => ['--cached'],
      );
      let diff = await git(...args, ...head, '--', name);
      if (!diff) {
        const tracked = await git('ls-files', '-z', '--', name);
        if (tracked && head[0] === '--cached') diff = await git(...args, '--', name);
        if (!tracked) {
          const info = await fs.lstat(file);
          if (
            info.isFile() &&
            info.size < 512 * 1024 &&
            inside(path.relative(await fs.realpath(root), await fs.realpath(file)))
          ) {
            const contents = await fs.readFile(file, 'utf8');
            if (!contents.includes('\0'))
              diff =
                '--- /dev/null\n+++ ' +
                name +
                '\n' +
                contents
                  .replace(/\r\n/g, '\n')
                  .split('\n')
                  .map((line) => '+' + line)
                  .join('\n');
          }
        }
      }
      return { ok: true, diff };
    }
    const raw = await git(
      'status',
      '--porcelain=v1',
      '-z',
      '--no-renames',
      '--untracked-files=all',
      '--ignore-submodules=all',
      '--',
      '.',
    );
    const changes: WorkingTreeChange[] = [];
    if (raw) {
      const top = (await git('rev-parse', '--show-toplevel')).trimEnd();
      for (const item of raw.split('\0')) {
        if (!item) continue;
        const file = path.resolve(top, item.slice(3));
        const label = path.relative(root, file);
        if (!inside(label)) continue;
        changes.push({
          id: 'git:' + file,
          source: 'git',
          path: file,
          status: item.slice(0, 2).trim(),
          summary: label,
        });
      }
    }
    return { ok: true, changes };
  } catch (e) {
    const err = e as { code?: string; stderr?: string; message?: string };
    if (err.code === 'ENOENT' || /not a git repository/i.test(err.stderr || ''))
      return { ok: true, changes: [] };
    return { ok: false, error: String(err.stderr || err.message).slice(0, 500) };
  }
}

export { workingTree };
