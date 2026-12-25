import type { ContextBridge, IpcRenderer } from 'electron';

const { contextBridge, ipcRenderer } = require('electron') as {
  contextBridge: ContextBridge;
  ipcRenderer: IpcRenderer;
};
const { createChannelSubscriptions } = require('./channel-subscriptions') as {
  createChannelSubscriptions(ipcRenderer: IpcRenderer): {
    subscribe(channel: string, callback: (data: unknown) => void): () => void;
    dispose(): void;
  };
};
const events = createChannelSubscriptions(ipcRenderer);
window.addEventListener('unload', () => events.dispose());

contextBridge.exposeInMainWorld('crashReportAPI', {
  getInfo: () => ipcRenderer.invoke('crash:info'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  getTheme: () => ipcRenderer.invoke('theme:get'),
  onThemeApply: (cb: (data: unknown) => void) => events.subscribe('theme:apply', cb),
  onThemeChanged: (cb: (data: unknown) => void) => events.subscribe('theme:changed', cb),
  onSettingsChanged: (cb: (data: unknown) => void) => events.subscribe('settings:changed', cb),
  copyReport: () => ipcRenderer.invoke('crash:copy'),
  openLogsDir: () => ipcRenderer.invoke('crash:openLogsDir'),
  exportBundle: () => ipcRenderer.invoke('crash:exportBundle'),
  heapSnapshot: () => ipcRenderer.invoke('crash:heapSnapshot'),
  openDumpsDir: () => ipcRenderer.invoke('crash:openDumpsDir'),
  dismiss: () => ipcRenderer.invoke('crash:dismiss'),
  close: () => ipcRenderer.invoke('crash:close'),
});
