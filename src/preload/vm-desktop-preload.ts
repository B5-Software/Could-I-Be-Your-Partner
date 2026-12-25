/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * VM 桌面窗口 preload：只暴露图形环境控制 + 日志，窄接口。
 */

'use strict';
import type { ContextBridge, IpcRenderer } from 'electron';

const { contextBridge, ipcRenderer } = require('electron') as {
  contextBridge: ContextBridge;
  ipcRenderer: IpcRenderer;
};

contextBridge.exposeInMainWorld('vmDesktop', {
  getTheme: () => ipcRenderer.invoke('theme:get'),
  onThemeApply: (callback: (data: unknown) => void) => {
    const listener = (_event: unknown, data: unknown) => callback(data);
    ipcRenderer.on('theme:apply', listener);
    return () => ipcRenderer.removeListener('theme:apply', listener);
  },
  getStatus: () => ipcRenderer.invoke('vm:graphicsStatus'),
  start: async (opts: unknown) => {
    const r = await ipcRenderer.invoke('vm:graphicsStart', opts || {});
    if (r && !r.ok && r.detail) console.warn('[vm-desktop] 启动失败详情:', r.detail);
    return r;
  },
  stop: () => ipcRenderer.invoke('vm:graphicsStop'),
  startChromium: (opts: unknown) => ipcRenderer.invoke('vm:graphicsChromium', opts || {}),
  openExternal: (url: unknown) => ipcRenderer.invoke('vm:openExternal', url),
  onLog: (cb: (data: unknown) => void) => {
    const listener = (_: unknown, data: unknown) => cb(data);
    ipcRenderer.on('vm:graphics-log', listener);
    return () => ipcRenderer.removeListener('vm:graphics-log', listener);
  },
  onProgress: (cb: (data: unknown) => void) => {
    const listener = (_: unknown, data: unknown) => cb(data);
    ipcRenderer.on('vm:graphics-progress', listener);
    return () => ipcRenderer.removeListener('vm:graphics-progress', listener);
  },
});
