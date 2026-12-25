// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (c) 2026 B5-Software
// CIBYP-PCB-EDA preload bridge (exposed as window.pcbAPI)
import type { ContextBridge, IpcRenderer } from 'electron';

const { contextBridge, ipcRenderer } = require('electron') as {
  contextBridge: ContextBridge;
  ipcRenderer: IpcRenderer;
};

contextBridge.exposeInMainWorld('pcbAPI', {
  // Settings + theme
  getSettings: () => ipcRenderer.invoke('settings:get'),
  getTheme: () => ipcRenderer.invoke('theme:get'),
  onThemeChanged: (cb: (data: unknown) => void) => {
    const l = (_: unknown, d: unknown) => cb(d);
    ipcRenderer.on('theme:changed', l);
    return () => ipcRenderer.removeListener('theme:changed', l);
  },
  onThemeApply: (cb: (data: unknown) => void) => {
    const l = (_: unknown, d: unknown) => cb(d);
    ipcRenderer.on('theme:apply', l);
    return () => ipcRenderer.removeListener('theme:apply', l);
  },
  onSettingsChanged: (cb: (data: unknown) => void) => {
    const l = (_: unknown, d: unknown) => cb(d);
    ipcRenderer.on('settings:changed', l);
    return () => ipcRenderer.removeListener('settings:changed', l);
  },

  // Dialogs
  saveProjectDialog: () => ipcRenderer.invoke('pcbeda:saveProjectDialog'),
  loadProjectDialog: () => ipcRenderer.invoke('pcbeda:loadProjectDialog'),
  exportDirDialog: (defaultName: unknown) =>
    ipcRenderer.invoke('pcbeda:exportDirDialog', defaultName),
  saveFileDialog: (defaultName: unknown, filterName: unknown) =>
    ipcRenderer.invoke('pcbeda:saveFileDialog', defaultName, filterName),
  importFileDialog: () => ipcRenderer.invoke('pcbeda:importFileDialog'),

  // File operations (data pulled from renderer by main via pcbGetProjectJSON etc.)
  saveProject: (path: unknown, multi: unknown) =>
    ipcRenderer.invoke('pcbeda:saveProject', path, multi),
  loadProject: (path: unknown) => ipcRenderer.invoke('pcbeda:loadProject', path),
  exportFiles: (dir: unknown, files: unknown, zipName: unknown) =>
    ipcRenderer.invoke('pcbeda:exportFiles', dir, files, zipName),
  writeFile: (path: unknown, content: unknown) =>
    ipcRenderer.invoke('pcbeda:writeFile', path, content),
  writeFileBase64: (path: unknown, b64: unknown) =>
    ipcRenderer.invoke('pcbeda:writeFileBase64', path, b64),

  // Window controls
  closeWindow: () => ipcRenderer.invoke('pcbeda:close'),
  confirmClose: (action: unknown) => ipcRenderer.invoke('pcbeda:confirmClose', action),
  minimize: () => ipcRenderer.invoke('pcbeda:minimize'),
  maximizeToggle: () => ipcRenderer.invoke('pcbeda:maximizeToggle'),
  isMaximized: () => ipcRenderer.invoke('pcbeda:isMaximized'),
  onMaximizeChange: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('pcbeda:maximizeChanged', listener);
    return () => ipcRenderer.removeListener('pcbeda:maximizeChanged', listener);
  },
  onCloseRequested: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('pcbeda:close-requested', listener);
    return () => ipcRenderer.removeListener('pcbeda:close-requested', listener);
  },
});
