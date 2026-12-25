/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
import type { ContextBridge, IpcRenderer } from 'electron';

const { contextBridge, ipcRenderer } = require('electron') as {
  contextBridge: ContextBridge;
  ipcRenderer: IpcRenderer;
};
const { createChannelSubscriptions } = require('./channel-subscriptions') as {
  createChannelSubscriptions(ipcRenderer: IpcRenderer): {
    subscribe(channel: string, callback: (data: unknown) => void): () => void;
  };
};
const { subscribe } = createChannelSubscriptions(ipcRenderer);
contextBridge.exposeInMainWorld('vmFiles', {
  initial: () => ipcRenderer.invoke('vm-files:initial'),
  list: (side: unknown, path: unknown) => ipcRenderer.invoke('vm-files:list', { side, path }),
  mkdir: (side: unknown, path: unknown, name: unknown) =>
    ipcRenderer.invoke('vm-files:mkdir', { side, path, name }),
  transfer: (options: unknown) => ipcRenderer.invoke('vm-files:transfer', options),
  cancel: () => ipcRenderer.invoke('vm-files:cancel'),
  window: (action: unknown) => ipcRenderer.invoke('vm-files:window', { action }),
  onProgress: (callback: (data: unknown) => void) => subscribe('vm-files:progress', callback),
  onTheme: (callback: (data: unknown) => void) => subscribe('theme:apply', callback),
  onSettings: (callback: (data: unknown) => void) => subscribe('settings:changed', callback),
});
