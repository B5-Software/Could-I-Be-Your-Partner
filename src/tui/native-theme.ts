/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { EventEmitter } = require('node:events') as typeof import('node:events');
const { execFile } = require('node:child_process') as typeof import('node:child_process');
const { promisify } = require('node:util') as typeof import('node:util');

type RunCommand = (
  file: string,
  args: readonly string[],
  options: { timeout: number; windowsHide: boolean; maxBuffer: number },
) => Promise<{ stdout: string }>;

const execute = promisify(execFile) as unknown as RunCommand;

async function systemDark({
  platform = process.platform,
  run = execute,
}: { platform?: string; run?: RunCommand } = {}): Promise<boolean> {
  const options = { timeout: 2000, windowsHide: true, maxBuffer: 65536 };
  try {
    if (platform === 'win32') {
      const result = await run(
        'reg.exe',
        [
          'query',
          'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
          '/v',
          'AppsUseLightTheme',
        ],
        options,
      );
      return /AppsUseLightTheme\s+REG_DWORD\s+0x0\b/i.test(result.stdout);
    }
    if (platform === 'darwin') {
      const result = await run('/usr/bin/defaults', ['read', '-g', 'AppleInterfaceStyle'], options);
      return result.stdout.trim().toLowerCase() === 'dark';
    }
    if (platform === 'linux') {
      const result = await run(
        'gsettings',
        ['get', 'org.gnome.desktop.interface', 'color-scheme'],
        options,
      );
      if (/prefer-dark/.test(result.stdout)) return true;
      if (/prefer-light/.test(result.stdout)) return false;
      const gtk = await run(
        'gsettings',
        ['get', 'org.gnome.desktop.interface', 'gtk-theme'],
        options,
      );
      return /dark/i.test(gtk.stdout);
    }
  } catch {
    // No desktop preference is available (including macOS' unset light default).
  }
  return false;
}

type NativeTheme = InstanceType<typeof EventEmitter> & {
  themeSource: string;
  readonly shouldUseDarkColors: boolean;
  shouldUseHighContrastColors: boolean;
  getHighContrastColors(): { window: string; text: string };
  refresh(): Promise<void>;
  ready: Promise<void>;
  dispose(): void;
};

function createNativeTheme({ detect = systemDark }: { detect?: () => unknown } = {}): NativeTheme {
  const nativeTheme = new EventEmitter() as NativeTheme;
  let source = 'system',
    dark = false,
    refreshing: Promise<void> | null = null;
  Object.defineProperties(nativeTheme, {
    themeSource: {
      get: () => source,
      set: (value: unknown) => {
        if (typeof value !== 'string' || !['system', 'dark', 'light'].includes(value))
          throw new Error('Invalid theme source');
        if (source !== value) {
          source = value;
          if (source === 'system') void nativeTheme.refresh();
          nativeTheme.emit('updated');
        }
      },
    },
    shouldUseDarkColors: { get: () => source === 'dark' || (source === 'system' && dark) },
  });
  nativeTheme.shouldUseHighContrastColors = false;
  nativeTheme.getHighContrastColors = () => ({ window: '', text: '' });
  nativeTheme.refresh = () => {
    if (refreshing) return refreshing;
    const operation = Promise.resolve()
      .then(detect)
      .then((value) => {
        const changed = dark !== Boolean(value);
        dark = Boolean(value);
        if (changed && source === 'system') nativeTheme.emit('updated');
      })
      .catch(() => {})
      .finally(() => {
        refreshing = null;
      });
    refreshing = operation;
    return operation;
  };
  nativeTheme.ready = nativeTheme.refresh();
  const timer = setInterval(() => {
    if (source === 'system' && nativeTheme.listenerCount('updated')) nativeTheme.refresh();
  }, 30000);
  timer.unref();
  nativeTheme.dispose = () => clearInterval(timer);
  return nativeTheme;
}
export = { systemDark, createNativeTheme };
