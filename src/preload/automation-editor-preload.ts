/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 */

import type { ContextBridge, IpcRenderer } from 'electron';

const { contextBridge, ipcRenderer } = require('electron') as {
  contextBridge: ContextBridge;
  ipcRenderer: IpcRenderer;
};

function subscribe(channel: string, cb: (data: unknown) => void): () => void {
  const listener = (_: unknown, data: unknown) => cb(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('automationEditorAPI', {
  getTheme: () => ipcRenderer.invoke('theme:get'),
  onThemeApply: (cb: (data: unknown) => void) => subscribe('theme:apply', cb),
  onThemeChanged: (cb: (data: unknown) => void) => subscribe('theme:changed', cb),
  onOpenRequest: (cb: (data: unknown) => void) => subscribe('automation-editor:open-request', cb),
  closeWindow: () => ipcRenderer.invoke('automation-editor:close'),

  getTask: (id: unknown) => ipcRenderer.invoke('automation:get', id),
  saveTask: (task: unknown) => ipcRenderer.invoke('automation:save', task),
  runTask: (id: unknown, params: unknown) => ipcRenderer.invoke('automation:run', id, params),
  testTask: (task: unknown, params: unknown) => ipcRenderer.invoke('automation:test', task, params),
  getGuide: (topic: unknown) => ipcRenderer.invoke('automation:guide', topic),
});
