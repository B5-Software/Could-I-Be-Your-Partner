import type { ContextBridge, IpcRenderer } from 'electron';

const { contextBridge, ipcRenderer } = require('electron') as {
  contextBridge: ContextBridge;
  ipcRenderer: IpcRenderer;
};

contextBridge.exposeInMainWorld('cadAPI', {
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

  // File dialogs (return chosen file path or null)
  saveProjectDialog: () => ipcRenderer.invoke('cipypcad:saveProjectDialog'),
  loadProjectDialog: () => ipcRenderer.invoke('cipypcad:loadProjectDialog'),
  saveImageDialog: (defaultName: unknown, filter: unknown) =>
    ipcRenderer.invoke('cipypcad:saveImageDialog', defaultName, filter),

  // File operations
  saveProject: (path: unknown) => ipcRenderer.invoke('cipypcad:saveProject', path),
  loadProject: (path: unknown) => ipcRenderer.invoke('cipypcad:loadProject', path),
  exportDxf: (path: unknown) => ipcRenderer.invoke('cipypcad:exportDxf', path),
  importDxfDialog: () => ipcRenderer.invoke('cipypcad:importDxfDialog'),
  getHatchPatterns: () => ipcRenderer.invoke('cipypcad:getHatchPatterns'),
  exportImage: (path: unknown, format: unknown) =>
    ipcRenderer.invoke('cipypcad:exportImage', path, format),

  // Close window (triggers save prompt via close-requested)
  closeWindow: () => ipcRenderer.invoke('cipypcad:close'),
  // Confirm close after save prompt: action = 'close'
  confirmClose: (action: unknown) => ipcRenderer.invoke('cipypcad:confirmClose', action),

  // Window controls (custom titlebar buttons)
  minimize: () => ipcRenderer.invoke('cipypcad:minimize'),
  maximizeToggle: () => ipcRenderer.invoke('cipypcad:maximizeToggle'),
  isMaximized: () => ipcRenderer.invoke('cipypcad:isMaximized'),
  onMaximizeChange: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('cipypcad:maximizeChanged', listener);
    return () => ipcRenderer.removeListener('cipypcad:maximizeChanged', listener);
  },

  // Receive close-requested event from main process (user clicked window X button)
  onCloseRequested: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('cipypcad:close-requested', listener);
    return () => ipcRenderer.removeListener('cipypcad:close-requested', listener);
  },

  // Receive a single command from main process (push model for interactive tools)
  onCommand: (cb: (cmd: unknown) => void) => {
    const listener = (_: unknown, cmd: unknown) => cb(cmd);
    ipcRenderer.on('cipypcad:command', listener);
    return () => ipcRenderer.removeListener('cipypcad:command', listener);
  },
});
