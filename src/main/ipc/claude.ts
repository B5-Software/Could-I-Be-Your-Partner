/* SPDX-License-Identifier: GPL-3.0-or-later */
const path = require('node:path');

type IpcListener = (...args: never[]) => unknown;

interface IpcMainLike {
  handle(channel: string, listener: IpcListener): unknown;
}

interface ClaudeAccountsLike {
  init(): Promise<void>;
  dispose(): Promise<void>;
  status(): Promise<unknown>;
  login(id?: unknown): Promise<unknown>;
  cancel(): unknown;
  switchAccount(id: unknown): Promise<unknown>;
  logout(id: unknown): Promise<unknown>;
  models(): Promise<unknown>;
  submitCode(code: unknown): unknown;
  limits(): unknown;
}

interface ClaudeIpcDeps {
  ipcMain: IpcMainLike;
  dataDir: string;
  publishEvent: (channel: string, payload: unknown) => unknown;
}

function registerClaude({ ipcMain, dataDir, publishEvent }: ClaudeIpcDeps) {
  const accounts = new (
    require('../services/claude-accounts').ClaudeAccounts as new (options: {
      root: string;
      publish: (channel: string, payload: unknown) => unknown;
    }) => ClaudeAccountsLike
  )({
    root: path.join(dataDir, 'claude-accounts'),
    publish: publishEvent,
  });
  const handlers: Record<string, (arg?: unknown) => unknown> = {
    status: () => accounts.status(),
    login: (id) => accounts.login(id),
    cancel: () => accounts.cancel(),
    switch: (id) => accounts.switchAccount(id),
    logout: (id) => accounts.logout(id),
    models: () => accounts.models(),
    code: (code) => accounts.submitCode(code),
  };
  for (const [name, handler] of Object.entries(handlers))
    ipcMain.handle('claude:' + name, async (_event, arg: unknown) => {
      try {
        return await handler(arg);
      } catch (error) {
        return { ok: false, error: (error as Error).message };
      }
    });
  return accounts;
}
export = registerClaude;
