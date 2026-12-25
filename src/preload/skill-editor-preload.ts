/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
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

contextBridge.exposeInMainWorld('skillEditorAPI', {
  getSettings: () => ipcRenderer.invoke('settings:get'),
  getTheme: () => ipcRenderer.invoke('theme:get'),
  onThemeApply: (cb: (data: unknown) => void) => subscribe('theme:apply', cb),
  onThemeChanged: (cb: (data: unknown) => void) => subscribe('theme:changed', cb),
  onSettingsChanged: (cb: (data: unknown) => void) => subscribe('settings:changed', cb),
  onOpenRequest: (cb: (data: unknown) => void) => subscribe('skill-editor:open-request', cb),

  closeWindow: () => ipcRenderer.invoke('skill-editor:close'),

  listSkills: () => ipcRenderer.invoke('skills:list'),
  getSkill: (id: unknown) => ipcRenderer.invoke('skill-editor:getSkill', id),
  createSkill: (skill: unknown) => ipcRenderer.invoke('skills:create', skill),
  updateSkill: (id: unknown, data: unknown) => ipcRenderer.invoke('skills:update', id, data),
  deleteSkill: (id: unknown) => ipcRenderer.invoke('skills:delete', id),

  runJS: (code: unknown) => ipcRenderer.invoke('code:runJS', code),
  runNodeJS: (code: unknown) => ipcRenderer.invoke('code:runNodeJS', code),
  runShell: (script: unknown, options: unknown) =>
    ipcRenderer.invoke('code:runShell', script, undefined, undefined, options),
  runPython: (code: unknown) => ipcRenderer.invoke('code:runPython', code),

  readFile: (p: unknown, encoding: unknown) => ipcRenderer.invoke('fs:readFile', p, encoding),
  writeFile: (p: unknown, content: unknown, opts: unknown) =>
    ipcRenderer.invoke('fs:writeFile', p, content, opts),
  listDirectory: (p: unknown) => ipcRenderer.invoke('fs:listDirectory', p),
  openFileDialog: (options: unknown) => ipcRenderer.invoke('dialog:openFile', options),
  saveFileDialog: (options: unknown) => ipcRenderer.invoke('dialog:saveFile', options),
  confirmSensitive: (message: unknown) => ipcRenderer.invoke('dialog:confirm', message),
});
