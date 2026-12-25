/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

interface ClipboardChildProcess {
  stdin: {
    on(event: 'error', listener: (error: unknown) => void): unknown;
    end(text: string, encoding: string): unknown;
  };
  once(event: 'error', listener: (error: unknown) => void): unknown;
  once(event: 'exit', listener: (code: number | null) => void): unknown;
  kill(): unknown;
}

type SpawnProcess = (
  command: string,
  args: readonly string[],
  options: { stdio: ['pipe', 'ignore', 'ignore']; windowsHide: boolean },
) => ClipboardChildProcess;

const { spawn } = require('node:child_process') as { spawn: SpawnProcess };

interface CopyTextOptions {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  spawnProcess?: SpawnProcess;
}

// Copying frontend text targets the terminal user's clipboard, independently
// of the Agent's VM clipboard tool. Pass text via stdin, never a shell command.
async function copyText(
  text: string,
  { platform = process.platform, env = process.env, spawnProcess = spawn }: CopyTextOptions = {},
): Promise<void> {
  const commands: Array<[string, string[]]> =
    platform === 'win32'
      ? [
          [
            'powershell.exe',
            [
              '-NoProfile',
              '-NonInteractive',
              '-WindowStyle',
              'Hidden',
              '-Command',
              '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false); Set-Clipboard -Value ([Console]::In.ReadToEnd())',
            ],
          ],
        ]
      : platform === 'darwin'
        ? [['pbcopy', []]]
        : env.WAYLAND_DISPLAY
          ? [
              ['wl-copy', []],
              ['xclip', ['-selection', 'clipboard']],
            ]
          : [
              ['xclip', ['-selection', 'clipboard']],
              ['xsel', ['--clipboard', '--input']],
            ];
  for (const [command, args] of commands) {
    try {
      await new Promise<void>((resolve, reject) => {
        const child = spawnProcess(command, args, {
          stdio: ['pipe', 'ignore', 'ignore'],
          windowsHide: true,
        });
        const timer = setTimeout(() => {
          child.kill();
          reject(new Error('Clipboard copy timed out'));
        }, 5000);
        child.once('error', (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          code === 0 ? resolve() : reject(new Error('Clipboard unavailable'));
        });
        child.stdin.on('error', () => {});
        child.stdin.end(text, 'utf8');
      });
      return;
    } catch {
      /* Try the next clipboard provider installed on this desktop. */
    }
  }
  throw new Error('Clipboard unavailable; hold Shift to use terminal selection');
}

export = { copyText };
