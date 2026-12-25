/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * Splash 专用 preload：只暴露"虚拟机启动进度 + 紧急回退"这一条通路。
 * 刻意不暴露主应用 API —— Splash 的职责只有等待与回退，越窄越安全。
 */

'use strict';
import type { ContextBridge, IpcRenderer } from 'electron';

const { contextBridge, ipcRenderer } = require('electron') as {
  contextBridge: ContextBridge;
  ipcRenderer: IpcRenderer;
};

const CHANNELS = [
  'vm:init',
  'vm:state',
  'vm:progress',
  'vm:serial',
  'vm:boot-begin',
  'vm:boot-ready',
  'vm:boot-failed',
  'vm:error',
  'app:startup-ready',
  'app:startup-failed',
];

contextBridge.exposeInMainWorld('vmSplash', {
  /** 订阅 VM 启动相关事件；返回取消订阅函数 */
  onEvent: (cb: (event: { channel: string; data: unknown }) => void) => {
    const listeners = CHANNELS.map((ch): [string, (event: unknown, data: unknown) => void] => {
      const fn = (_e: unknown, data: unknown) => cb({ channel: ch, data });
      ipcRenderer.on(ch, fn);
      return [ch, fn];
    });
    return () => listeners.forEach(([ch, fn]) => ipcRenderer.removeListener(ch, fn));
  },
  /** 紧急切回本机（本次运行生效） */
  emergencyHostMode: () => ipcRenderer.invoke('vm:emergencyHostMode'),
  cancelWebStartup: () => ipcRenderer.invoke('vm:splashCancelWeb'),
  retryStartup: () => ipcRenderer.invoke('app:startup-retry'),
  closeStartup: () => ipcRenderer.invoke('app:startup-close'),
  /** 恢复默认 CSS（清空并关闭自定义全局 CSS，立即生效） */
  resetCustomCss: () => ipcRenderer.invoke('app:reset-custom-css'),
  /** 鼠标悬停/聚焦恢复按钮时暂停自动关闭 Splash */
  holdSplash: (hold: unknown) => ipcRenderer.send('app:splash-hold', !!hold),
  /** 读取当前运行位置与 VM 状态 */
  getRuntime: () => ipcRenderer.invoke('runtime:getLocation'),
  getTheme: () => ipcRenderer.invoke('theme:get'),
  onThemeApply: (callback: (data: unknown) => void) => {
    const listener = (_event: unknown, data: unknown) => callback(data);
    ipcRenderer.on('theme:apply', listener);
    return () => ipcRenderer.removeListener('theme:apply', listener);
  },
});
