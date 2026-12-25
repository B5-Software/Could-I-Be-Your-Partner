/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
import type { ContextBridge, IpcRenderer } from 'electron';

interface PreloadIpcRenderer extends IpcRenderer {
  isRust?: boolean;
}

interface ToolCall {
  id: unknown;
  [key: string]: unknown;
}

type ToolCallback = (call: ToolCall) => unknown;

const { contextBridge, ipcRenderer } = require('electron') as {
  contextBridge: ContextBridge;
  ipcRenderer: PreloadIpcRenderer;
};
const { createApiFacade } = require('./api-facade') as {
  createApiFacade(ipcRenderer: PreloadIpcRenderer): {
    api: unknown;
    dispose: () => void;
  };
};
const { api, dispose } = createApiFacade(ipcRenderer);
window.addEventListener('pagehide', dispose, { once: true });
contextBridge.exposeInMainWorld('api', api);
const rust = ipcRenderer.isRust === true;
if (window.location.protocol === 'file:' && process.platform === 'win32') {
  contextBridge.exposeInMainWorld('openRustDesktop', (key: unknown, options: unknown) =>
    ipcRenderer.invoke('window:openRust', key, options),
  );
}
if (
  window.location.protocol === 'file:' ||
  (rust && window === window.top && !(window as Window & { cibypSurface?: unknown }).cibypSurface)
) {
  contextBridge.exposeInMainWorld('avatarStudio', {
    request: (action: unknown, args: unknown) =>
      ipcRenderer.invoke('window:avatarPresets', action, args),
    generate: (prompt: unknown) => ipcRenderer.invoke('window:avatarGenerate', prompt),
  });
  // Only the desktop window gets diagnostics, never the shared WebUI/agent API.
  contextBridge.exposeInMainWorld('desktopDiagnostics', {
    openDevTools: () => ipcRenderer.invoke('window:diagnostics', 'devtools'),
    sample: () => ipcRenderer.invoke('window:diagnostics', 'metrics'),
  });
  contextBridge.exposeInMainWorld('desktopToolHost', {
    attach: (key: unknown) => ipcRenderer.invoke('window:toolHost', 'attach', key),
    listen(callback: ToolCallback) {
      const handle = async (_event: unknown, call: ToolCall): Promise<void> => {
        let result: unknown;
        try {
          result = await callback(call);
        } catch (error) {
          result = { ok: false, error: (error as { message?: unknown }).message };
        }
        await ipcRenderer.invoke('window:toolHost', 'result', call.id, result);
      };
      ipcRenderer.on('window:toolCall', handle);
      window.addEventListener(
        'pagehide',
        () => ipcRenderer.removeListener('window:toolCall', handle),
        { once: true },
      );
      return ipcRenderer.invoke('window:toolHost', 'ready');
    },
  });
}
