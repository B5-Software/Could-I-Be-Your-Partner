/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

type IpcListener = (...args: never[]) => unknown;

interface IpcMainLike {
  handle(channel: string, listener: IpcListener): unknown;
}

interface MainWindowLike {
  webContents?: {
    send(channel: string, ...args: unknown[]): unknown;
  } | null;
}

interface WebControlServiceLike {
  configure(webSettings: unknown): void;
  start(): Promise<unknown>;
  stop(): Promise<unknown>;
  status(): unknown;
  reconfigure(webSettings: unknown): Promise<unknown>;
  hashPassword(password: string): Promise<string>;
  generateTOTPSecret(): Promise<Record<string, unknown>>;
  verifyTOTP(code: string): boolean;
}

interface WebControlIpcDeps {
  webControlService: WebControlServiceLike;
  ipcMain: IpcMainLike;
  getSettings: () => { webControl?: unknown; [key: string]: unknown };
  getMainWindow: () => MainWindowLike | null | undefined;
  beforeStop?: () => unknown;
}

function registerWebControlIpc({
  webControlService,
  ipcMain,
  getSettings,
  getMainWindow,
  beforeStop = () => {},
}: WebControlIpcDeps) {
  const broadcastWebControlRunning = () =>
    getMainWindow()?.webContents?.send('webControl:running', false);
  ipcMain.handle('webControl:start', async () => {
    try {
      webControlService.configure(getSettings().webControl);
      return await webControlService.start();
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  });
  ipcMain.handle('webControl:stop', async () => {
    await beforeStop();
    return webControlService.stop();
  });
  ipcMain.handle('webControl:getStatus', () => webControlService.status());
  ipcMain.handle('webControl:reconfigure', async () => {
    try {
      return await webControlService.reconfigure(getSettings().webControl);
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
  });
  ipcMain.handle('webControl:hashPassword', async (_, password: string) => ({
    ok: true,
    hash: await webControlService.hashPassword(password),
  }));
  ipcMain.handle('webControl:generateTOTP', async () => ({
    ok: true,
    ...(await webControlService.generateTOTPSecret()),
  }));
  ipcMain.handle('webControl:verifyTOTP', (_, code: string) => {
    webControlService.configure(getSettings().webControl);
    return { ok: true, valid: webControlService.verifyTOTP(code) };
  });
  return { broadcastWebControlRunning };
}
export = registerWebControlIpc;
