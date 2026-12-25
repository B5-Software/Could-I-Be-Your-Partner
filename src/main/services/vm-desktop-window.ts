/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const path = require('node:path') as typeof import('node:path');
const { assetsPath, preloadGeneratedPath, rendererPath } = require('../../shared/repo-paths') as {
  assetsPath: (...segments: string[]) => string;
  preloadGeneratedPath: (...segments: string[]) => string;
  rendererPath: (...segments: string[]) => string;
};

interface VmTheme {
  mode?: string;
  accentColor?: string;
  backgroundColor?: string;
  [key: string]: unknown;
}
interface VmDesktopWindow {
  ready?: Promise<unknown>;
  loadFile(file: string, options?: { query: Record<string, string> }): Promise<unknown>;
  once(event: 'ready-to-show', listener: () => void): unknown;
  isDestroyed(): boolean;
  show(): void;
}
interface VmDesktopWindowOptions {
  BrowserWindow: new (options: {
    width: number;
    height: number;
    minWidth: number;
    minHeight: number;
    title: string;
    icon: string;
    backgroundColor: string;
    show: boolean;
    frame: boolean;
    webPreferences: {
      preload: string;
      contextIsolation: boolean;
      nodeIntegration: boolean;
      sandbox: boolean;
    };
  }) => VmDesktopWindow;
  theme?: VmTheme;
  systemDark?: boolean;
}

/** The same sandboxed noVNC window in the GUI and the TUI companion process. */
function createVmDesktopWindow({
  BrowserWindow,
  theme = {},
  systemDark = true,
}: VmDesktopWindowOptions): VmDesktopWindow {
  const dark = theme.mode === 'dark' || (theme.mode !== 'light' && systemDark);
  const accent = /^#[0-9a-f]{6}$/i.test(theme.accentColor || '')
    ? (theme.accentColor as string)
    : '#4f8cff';
  const background = /^#[0-9a-f]{6}$/i.test(theme.backgroundColor || '')
    ? (theme.backgroundColor as string)
    : dark
      ? '#17181d'
      : '#f5f7fa';
  const win = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 820,
    minHeight: 560,
    title: 'VM Desktop | CIBYP',
    icon: assetsPath('icons', 'icon.png'),
    backgroundColor: background,
    show: false,
    frame: false,
    webPreferences: {
      preload: preloadGeneratedPath('vm-desktop-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.ready = win.loadFile(rendererPath('pages', 'vm-desktop.html'), {
    query: { dark: dark ? '1' : '0', accent: accent.slice(1), bg: background.slice(1) },
  });
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) win.show();
  });
  return win;
}

export { createVmDesktopWindow };
