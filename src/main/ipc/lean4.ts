/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const { Lean4Service, normalizeLean4Settings } = require('../services/lean4') as {
  Lean4Service: new (options: {
    getSettings: () => { lean4?: Record<string, unknown>; [key: string]: unknown };
    getUserDataPath: () => string;
    getVmService: () => unknown;
    sandboxRunner: unknown;
    publishEvent: (channel: string, payload: unknown) => unknown;
    ensureWorkspaceDir?: ((dirPath: string) => unknown) | null;
  }) => Lean4ServiceLike;
  normalizeLean4Settings: (raw?: Record<string, unknown>) => Record<string, unknown>;
};

type IpcListener = (...args: never[]) => unknown;

interface IpcMainLike {
  handle(channel: string, listener: IpcListener): unknown;
}

interface Lean4ServiceLike {
  status(): Promise<unknown>;
  check(params?: Record<string, unknown>): Promise<unknown>;
  lakeBuild(params?: Record<string, unknown>): Promise<unknown>;
  install(params?: Record<string, unknown>): Promise<unknown>;
  cancelInstall(): unknown;
  restartWorkers(): void;
  dispose(): void;
}

interface Lean4IpcDeps {
  ipcMain: IpcMainLike;
  getSettings: () => { lean4?: Record<string, unknown>; [key: string]: unknown };
  updateSettings?: (patch: { lean4: Record<string, unknown> }) => unknown;
  getUserDataPath: () => string;
  getVmService: () => unknown;
  sandboxRunner: unknown;
  publishEvent: (channel: string, payload: unknown) => unknown;
  ensureWorkspaceDir?: ((dirPath: string) => unknown) | null;
}

function registerLean4Ipc({
  ipcMain,
  getSettings,
  updateSettings,
  getUserDataPath,
  getVmService,
  sandboxRunner,
  publishEvent,
  ensureWorkspaceDir,
}: Lean4IpcDeps) {
  const service = new Lean4Service({
    getSettings,
    getUserDataPath,
    getVmService,
    sandboxRunner,
    publishEvent,
    ensureWorkspaceDir,
  });

  async function handleRequest(
    action: string,
    input: Record<string, unknown> = {},
  ): Promise<unknown> {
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

  ipcMain.handle('lean4:request', (_, action: string, input?: Record<string, unknown>) =>
    handleRequest(action, input),
  );
  ipcMain.handle('lean4:status', () => service.status());
  ipcMain.handle('lean4:check', (_, params?: Record<string, unknown>) => service.check(params));
  ipcMain.handle('lean4:project', (_, params?: Record<string, unknown>) =>
    service.lakeBuild(params),
  );
  ipcMain.handle('lean4:install', (_, params?: Record<string, unknown>) => service.install(params));

  return { service, handleRequest };
}
export = registerLean4Ipc;
