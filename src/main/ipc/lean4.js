/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const { Lean4Service, normalizeLean4Settings } = require('../services/lean4');

module.exports = function registerLean4Ipc({
  ipcMain,
  getSettings,
  updateSettings,
  getUserDataPath,
  getVmService,
  sandboxRunner,
  publishEvent,
  ensureWorkspaceDir,
}) {
  const service = new Lean4Service({
    getSettings,
    getUserDataPath,
    getVmService,
    sandboxRunner,
    publishEvent,
    ensureWorkspaceDir,
  });

  async function handleRequest(action, input = {}) {
    switch (action) {
      case 'status':
        return await service.status();
      case 'check':
        return await service.check(input);
      case 'project':
        return await service.lakeBuild(input);
      case 'install':
        return await service.install(input);
      case 'cancelInstall':
        return service.cancelInstall();
      case 'restart':
        service.restartWorkers();
        return await service.status();
      case 'configure': {
        const next = normalizeLean4Settings({ ...(getSettings()?.lean4 || {}), ...(input || {}) });
        if (typeof updateSettings === 'function') {
          await updateSettings({ lean4: next });
        }
        service.restartWorkers();
        return await service.status();
      }
      default:
        return { ok: false, error: `Unknown lean4 action: ${action}` };
    }
  }

  ipcMain.handle('lean4:request', (_, action, input) => handleRequest(action, input));
  ipcMain.handle('lean4:status', () => service.status());
  ipcMain.handle('lean4:check', (_, params) => service.check(params));
  ipcMain.handle('lean4:project', (_, params) => service.lakeBuild(params));
  ipcMain.handle('lean4:install', (_, params) => service.install(params));

  return { service, handleRequest };
};
