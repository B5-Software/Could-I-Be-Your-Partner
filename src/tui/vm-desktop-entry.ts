/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const { app, BrowserWindow, ipcMain } = require('electron') as typeof import('electron');
const path = require('node:path') as typeof import('node:path');
const { rendererPath, preloadGeneratedPath } = require('../shared/repo-paths') as {
  rendererPath: (...segments: string[]) => string;
  preloadGeneratedPath: (...segments: string[]) => string;
};
const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const { createWindowSecurity } = require('../main/core/window-security') as {
  createWindowSecurity: (options: {
    pagesDirectory: string;
    pageNames: string[];
    preloadDirectory: string;
  }) => {
    validateSender(event: unknown): boolean;
    protectWebContents(contents: unknown): void;
  };
};
const { createVmDesktopWindow } = require('../main/services/vm-desktop-window') as {
  createVmDesktopWindow: (options: {
    BrowserWindow: unknown;
    theme?: unknown;
    systemDark?: unknown;
  }) => DesktopWindow;
};
const { REQUEST_CHANNELS, EVENT_CHANNELS } = require('./vm-desktop') as {
  REQUEST_CHANNELS: Set<string>;
  EVENT_CHANNELS: string[];
};

interface DesktopWindow {
  ready?: Promise<unknown>;
  isDestroyed(): boolean;
  isMinimized(): boolean;
  restore(): void;
  show(): void;
  focus(): void;
  webContents: {
    send(channel: string, ...args: unknown[]): void;
  };
}

interface HostMessage {
  type?: string;
  id?: number;
  channel?: string;
  args?: unknown[];
  error?: string;
  result?: unknown;
  payload?: unknown;
  theme?: unknown;
  systemDark?: unknown;
}

function startDesktopHost({
  onWindow = () => {},
}: {
  onWindow?: (win: DesktopWindow) => void;
} = {}): void {
  if (!process.send) throw new Error('The VM desktop must be opened by the TUI');
  // A companion has its own Chromium cache, and never touches the App profile.
  app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-vm-desktop-')));
  app.setName('CIBYP VM Desktop');
  const security = createWindowSecurity({
    pagesDirectory: rendererPath('pages'),
    pageNames: ['vm-desktop.html'],
    preloadDirectory: preloadGeneratedPath(),
  });
  app.on('web-contents-created', (_event, contents) => security.protectWebContents(contents));
  let win: DesktopWindow | undefined,
    nextId = 0;
  const pending = new Map<
    number,
    { resolve: (value: unknown) => void; reject: (reason?: unknown) => void }
  >();
  for (const channel of REQUEST_CHANNELS)
    ipcMain.handle(channel, (event, ...args) => {
      if (!security.validateSender(event)) throw new Error('Untrusted desktop sender');
      return new Promise<unknown>((resolve, reject) => {
        const id = ++nextId;
        pending.set(id, { resolve, reject });
        process.send!({ type: 'request', id, channel, args }, (error: Error | null) => {
          if (error) {
            pending.delete(id);
            reject(error);
          }
        });
      });
    });
  process.on('message', async (message: unknown) => {
    if (!message || typeof message !== 'object') return;
    const data = message as HostMessage;
    if (data.type === 'response') {
      const request = pending.get(data.id as number);
      if (!request) return;
      pending.delete(data.id as number);
      if (data.error) request.reject(new Error(data.error));
      else request.resolve(data.result);
    } else if (data.type === 'event' && EVENT_CHANNELS.includes(data.channel as string)) {
      if (win && !win.isDestroyed()) win.webContents.send(data.channel as string, data.payload);
    } else if (data.type === 'focus') {
      if (win && !win.isDestroyed()) {
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }
    } else if (data.type === 'shutdown') {
      app.quit();
    } else if (data.type === 'init' && !win) {
      try {
        await app.whenReady();
        const created = createVmDesktopWindow({
          BrowserWindow,
          theme: data.theme,
          systemDark: data.systemDark,
        });
        win = created;
        onWindow(created);
        await created.ready;
        created.show();
        process.send!({ type: 'ready' });
      } catch (error) {
        process.send!({ type: 'failed', error: (error as Error).message });
        app.quit();
      }
    }
  });
  process.once('disconnect', () => app.quit());
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    for (const request of pending.values()) request.reject(new Error('VM desktop window closed'));
    pending.clear();
  });
}

export = { startDesktopHost };
if (require.main === module) startDesktopHost();
