/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const { createApiFacade } = require('./api-facade');
const { api, dispose } = createApiFacade(ipcRenderer);
window.addEventListener('pagehide', dispose, { once: true });
contextBridge.exposeInMainWorld('api', api);
const rust = ipcRenderer.isRust === true;
if (window.location.protocol === 'file:' && process.platform === 'win32') {
  contextBridge.exposeInMainWorld('openRustDesktop', (key, options) => ipcRenderer.invoke('window:openRust', key, options));
}
if (window.location.protocol === 'file:' || (rust && window === window.top && !window.cibypSurface)) {
  contextBridge.exposeInMainWorld('avatarStudio', {
    request: (action, args) => ipcRenderer.invoke('window:avatarPresets', action, args),
    generate: (prompt) => ipcRenderer.invoke('window:avatarGenerate', prompt),
  });
  // Only the desktop window gets diagnostics, never the shared WebUI/agent API.
  contextBridge.exposeInMainWorld('desktopDiagnostics', {
    openDevTools: () => ipcRenderer.invoke('window:diagnostics', 'devtools'),
    sample: () => ipcRenderer.invoke('window:diagnostics', 'metrics'),
  });
  contextBridge.exposeInMainWorld('desktopToolHost', {
    attach: (key) => ipcRenderer.invoke('window:toolHost', 'attach', key),
    listen(callback) {
      const handle = async (_event, call) => {
        let result;
        try {
          result = await callback(call);
        } catch (error) {
          result = { ok: false, error: error.message };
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
