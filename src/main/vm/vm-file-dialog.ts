/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
const path: typeof import('node:path') = require('node:path');
const { randomUUID }: typeof import('node:crypto') = require('node:crypto');
const { VmFs } = require('./vm-fs');
const i18n = require('../../shared/i18n.cjs');

type DialogIpcHandler = (...args: never[]) => unknown;
type EventListener = (...args: never[]) => unknown;

interface IpcMainLike {
  handle(channel: string, handler: DialogIpcHandler): unknown;
}

interface DialogHostLike {
  showSaveDialog(parent: unknown, options: unknown): unknown;
  showOpenDialog(parent: unknown, options: unknown): unknown;
}

interface HostWebContentsLike {
  send(channel: string, payload: unknown): unknown;
  on(event: string, listener: EventListener): unknown;
  removeListener(event: string, listener: EventListener): unknown;
}

interface HostWindowLike {
  webContents: HostWebContentsLike;
  isDestroyed(): boolean;
  once(event: string, listener: EventListener): unknown;
  removeListener(event: string, listener: EventListener): unknown;
}

interface VmServiceLike {
  instance: { state: string } | null;
  start(): Promise<unknown>;
  appearanceSync?: { getSystemDark: () => boolean } | null;
}

interface VmFsLike {
  resolveVmPath(
    raw: unknown,
    options?: { forWrite?: boolean },
  ):
    | { ok: true; vm: string; [key: string]: unknown }
    | { ok: false; error: string; [key: string]: unknown };
  listDirectory(dir: string): Promise<Record<string, unknown>>;
  makeDirectory(raw: unknown): Promise<unknown>;
  stat(
    filePath: string,
  ): Promise<{ isDirectory: boolean; isFile?: boolean; [key: string]: unknown } | null>;
  mountRoot(): string;
}

interface VmFileDialogOptions {
  ipcMain: IpcMainLike;
  dialog: DialogHostLike;
  getVmService: () => VmServiceLike;
  getTheme?: () => Record<string, unknown>;
  getMainWindow?: () => HostWindowLike | null | undefined;
  getLanguage?: () => string;
}

interface ShowDialogOptions {
  defaultPath?: string;
  properties?: string[];
  title?: string;
  filters?: unknown[];
  [key: string]: unknown;
}

interface DialogConfig {
  save: boolean;
  directory: boolean;
  initial: string;
  filename: string;
  title: string;
  filters: unknown[];
  theme: Record<string, unknown> & { mode: 'dark' | 'light' };
}

interface DialogRequest {
  host: HostWindowLike;
  io: VmFsLike;
  config: DialogConfig;
  finish: (result?: unknown) => void;
}

function createVmFileDialog({
  ipcMain,
  dialog,
  getVmService,
  getTheme,
  getMainWindow,
  getLanguage,
}: VmFileDialogOptions) {
  const tr = (key: string): string =>
    i18n.translate(getLanguage?.() ?? i18n.getLanguage(), 'ui.vmFileDialog.' + key);
  const requests = new Map<string, DialogRequest>();
  const queues = new WeakMap<HostWindowLike, Promise<unknown>>();
  function context(event: unknown, id: string): DialogRequest {
    const entry = requests.get(id);
    if (!entry || (event as { sender?: unknown }).sender !== entry.host.webContents)
      throw new Error('File picker is closed');
    return entry;
  }
  ipcMain.handle('vmFileDialog:config', (event: unknown, id: string) => context(event, id).config);
  ipcMain.handle('vmFileDialog:browse', async (event: unknown, id: string, raw: unknown) => {
    const entry = context(event, id);
    const target = entry.io.resolveVmPath(raw);
    if (!target.ok) return target;
    const result = await entry.io.listDirectory(target.vm);
    return { ...result, path: target.vm };
  });
  ipcMain.handle('vmFileDialog:mkdir', async (event: unknown, id: string, raw: unknown) =>
    context(event, id).io.makeDirectory(raw),
  );
  ipcMain.handle(
    'vmFileDialog:choose',
    async (event: unknown, id: string, raw: unknown, overwrite: boolean = false) => {
      const entry = context(event, id);
      const target = entry.io.resolveVmPath(raw, { forWrite: entry.config.save });
      if (!target.ok) return target;
      const stat = await entry.io.stat(target.vm).catch(() => null);
      if (entry.config.save) {
        if (stat?.isDirectory) return { ok: false, error: tr('chooseFileName') };
        if (stat && !overwrite)
          return { ok: false, overwrite: true, error: tr('overwriteConfirm') };
        const parent = await entry.io.stat(path.posix.dirname(target.vm));
        if (!parent?.isDirectory) return { ok: false, error: tr('saveDirNotFound') };
      } else if (!stat || !!stat.isDirectory !== entry.config.directory) {
        return { ok: false, error: tr(entry.config.directory ? 'chooseFolder' : 'chooseFile') };
      }
      if (requests.get(id) !== entry) return { ok: false, canceled: true };
      entry.finish(
        entry.config.save
          ? { canceled: false, filePath: target.vm }
          : { canceled: false, filePaths: [target.vm] },
      );
      return { ok: true };
    },
  );
  ipcMain.handle('vmFileDialog:cancel', (event: unknown, id: string) => {
    context(event, id).finish();
    return { ok: true };
  });
  async function show(
    save: boolean,
    parent: HostWindowLike | null | undefined,
    options: ShowDialogOptions = {},
    forceVM = false,
  ): Promise<unknown> {
    if (!forceVM && !require('./tool-location').isVmOperation(getVmService))
      return dialog[save ? 'showSaveDialog' : 'showOpenDialog'](parent, options);
    const host = getMainWindow?.() || parent;
    if (!host || host.isDestroyed()) throw new Error('CIBYP window is unavailable');
    const operation = async () => {
      if (host.isDestroyed()) return save ? { canceled: true } : { canceled: true, filePaths: [] };
      const service = getVmService();
      if (!service.instance || service.instance.state !== 'ready') await service.start();
      const io = new VmFs({ vmService: service, guestPaths: forceVM }) as VmFsLike;
      const rawDefault = String(options.defaultPath || '');
      const mapped = (rawDefault && io.resolveVmPath(rawDefault)) as
        | { ok: true; vm: string; [key: string]: unknown }
        | { ok: false; error: string; [key: string]: unknown }
        | null;
      let directory = mapped?.ok
        ? save
          ? path.posix.dirname(mapped.vm)
          : mapped.vm
        : io.mountRoot();
      if (!save && mapped?.ok) {
        const stat = await io.stat(mapped.vm).catch(() => null);
        if (!stat?.isDirectory) directory = path.posix.dirname(mapped.vm);
      }
      if (host.isDestroyed()) return save ? { canceled: true } : { canceled: true, filePaths: [] };
      const theme = getTheme?.() || {};
      const config: DialogConfig = {
        save,
        directory: (options.properties || []).includes('openDirectory'),
        initial: directory,
        filename: save ? path.posix.basename(rawDefault || 'untitled') : '',
        title: options.title || tr(save ? 'saveFile' : 'openFile'),
        filters: options.filters || [],
        theme: {
          ...theme,
          mode:
            theme.mode === 'dark' ||
            (theme.mode !== 'light' && service.appearanceSync?.getSystemDark())
              ? 'dark'
              : 'light',
        },
      };
      return new Promise<unknown>((resolve) => {
        const id = randomUUID();
        const finish = (
          result: unknown = save ? { canceled: true } : { canceled: true, filePaths: [] },
        ): void => {
          if (!requests.delete(id)) return;
          host.removeListener('closed', onClosed);
          host.webContents.removeListener('did-start-navigation', onNavigate);
          if (!host.isDestroyed()) host.webContents.send('vmFileDialog:close', { id });
          resolve(result);
        };
        const onClosed = (): void => finish();
        const onNavigate = (
          _event: unknown,
          _url: unknown,
          _inPlace: unknown,
          mainFrame: unknown,
        ): void => {
          if (mainFrame) finish();
        };
        requests.set(id, { host, io, config, finish });
        host.once('closed', onClosed);
        host.webContents.on('did-start-navigation', onNavigate);
        host.webContents.send('vmFileDialog:open', { id, config });
      });
    };
    const task = (queues.get(host) || Promise.resolve()).then(operation);
    queues.set(
      host,
      task.catch(() => {}),
    );
    return task;
  }
  return {
    showOpenDialog: (parent: HostWindowLike | null | undefined, options?: ShowDialogOptions) =>
      show(false, parent, options),
    showOpenDialogInVM: (parent: HostWindowLike | null | undefined, options?: ShowDialogOptions) =>
      show(false, parent, options, true),
    showSaveDialog: (parent: HostWindowLike | null | undefined, options?: ShowDialogOptions) =>
      show(true, parent, options),
  };
}
export = { createVmFileDialog };
