/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Thin, disposable Electron frontend client attached to the shared pure-Node backend.
// Closing the window exits Electron completely; the backend + native tray own persistence.
const { app, BrowserWindow, ipcMain, dialog } = require('electron') as typeof import('electron');
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { rendererPath, preloadGeneratedPath, preloadPath } = require('../shared/repo-paths') as {
  rendererPath(...segments: string[]): string;
  preloadGeneratedPath(...segments: string[]): string;
  preloadPath(...segments: string[]): string;
};
import type {
  BrowserWindow as ElectronWindow,
  IpcMainEvent,
  IpcMainInvokeEvent,
  OpenDialogOptions,
  WebContents,
} from 'electron';

interface FrontendOptions {
  frontend?: string;
  [key: string]: unknown;
}

interface BackendAddress {
  url: string;
  token: string;
  pid: number;
  native?: boolean;
  boot?: { ready?: boolean; [key: string]: unknown };
  [key: string]: unknown;
}

interface BackendSnapshot {
  pid?: number;
  boot?: { ready?: boolean; [key: string]: unknown };
  [key: string]: unknown;
}

interface BackendEvent {
  type?: string;
  channel?: string;
  payload?: unknown;
  snapshot?: unknown;
  [key: string]: unknown;
}

interface ThemeLike {
  mode?: string;
  accentColor?: string;
  backgroundColor?: string;
  [key: string]: unknown;
}

interface SettingsLike {
  theme?: ThemeLike;
  language?: string;
  closeToTray?: string;
  trayEnabled?: boolean;
  [key: string]: unknown;
}

interface BackendClientLike {
  url: string;
  connect(options?: { metadataOnly?: boolean }): Promise<BackendSnapshot>;
  request<T = unknown>(method: string, ...args: unknown[]): Promise<T>;
  onEvent(listener: (event: BackendEvent) => void): unknown;
  onError: (error: unknown) => void;
  close(): void;
}

interface LocalDesktopEndpoint {
  request(channel: string, ...args: unknown[]): unknown;
  close(): void;
}

interface ClientFilePickerLike {
  handles(channel: string): boolean;
  invoke(channel: string, ...args: unknown[]): unknown;
  close(): void;
}

type FrontendIpcEvent = IpcMainEvent | IpcMainInvokeEvent;

interface RemoteBackendLike {
  has(sender: { id?: unknown } | null | undefined): boolean;
  connect(sender: WebContents, options: unknown): unknown;
  disconnect(sender: WebContents): unknown;
  status(sender: WebContents): unknown;
  route(
    channel: string,
    handler: (event: FrontendIpcEvent, ...args: unknown[]) => unknown,
    options?: { send?: boolean },
  ): (event: FrontendIpcEvent, ...args: unknown[]) => unknown;
  close(): unknown;
}

interface WindowSecurityLike {
  validateSender(event: unknown): boolean;
  protectWebContents(contents: WebContents): void;
}

interface DialogFileOptions {
  title?: string;
  defaultPath?: string;
  filters?: OpenDialogOptions['filters'];
  properties?: OpenDialogOptions['properties'];
}

async function startFrontend(
  address: BackendAddress,
  options: FrontendOptions = {},
): Promise<ElectronWindow | undefined> {
  // Legacy Electron TUI owners used Chromium's --headless switch. Attach a
  // window in a separate client profile instead of asking that process to show
  // an invisible native window. Agent services and VM still belong to the owner.
  const ownerUserData = app.getPath('userData');
  if (address.native) {
    const profile = path.join(ownerUserData, 'desktop-client');
    fs.mkdirSync(profile, { recursive: true });
    app.setPath('userData', profile);
  }
  const { parseExplicitFrontend } = require('./core/app-launcher') as {
    parseExplicitFrontend: (argv?: string[]) => string;
  };
  let requestedFrontend =
    (options.frontend === 'v1' || options.frontend === 'v2' ? options.frontend : '') ||
    parseExplicitFrontend(process.argv) ||
    (process.env.CIBYP_FRONTEND === 'v1' || process.env.CIBYP_FRONTEND === 'v2'
      ? process.env.CIBYP_FRONTEND
      : '');
  if (!app.requestSingleInstanceLock({ frontend: requestedFrontend })) {
    app.quit();
    return;
  }
  const { clientFor } = require('../tui/backend-connect') as {
    clientFor: (address: BackendAddress) => BackendClientLike;
  };
  let currentAddress: BackendAddress = address;
  let client = clientFor(currentAddress);
  const snapshot = await client.connect({ metadataOnly: true });
  if (snapshot.pid !== currentAddress.pid)
    throw new Error('The shared backend changed; restart the client');
  const version = (require('../../package.json') as { version: string }).version;
  let currentSettings = await client.request<SettingsLike>('getSettings');
  await app.whenReady();

  const pages = rendererPath('pages');
  const preloads = preloadGeneratedPath();
  const { createWindowSecurity } = require('./core/window-security') as {
    createWindowSecurity: (options: {
      pagesDirectory: string;
      pageNames: string[];
      preloadDirectory: string;
    }) => WindowSecurityLike;
  };
  const security = createWindowSecurity({
    pagesDirectory: pages,
    pageNames: ['index.html', 'splash.html'],
    preloadDirectory: preloads,
  });
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    frame: false,
    show: false,
    paintWhenInitiallyHidden: true,
    webPreferences: {
      preload: path.join(preloads, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  security.protectWebContents(window.webContents);
  let splash: ElectronWindow | null | undefined;
  let rendererReady = false,
    bootReady = snapshot.boot?.ready !== false;
  let appQuitting = false;
  let closingAction: string | null = null;
  let startupTimer: ReturnType<typeof setTimeout> | undefined;
  app.on('before-quit', () => {
    appQuitting = true;
  });

  const reportStartupFailure = (message: string): void => {
    if (!rendererReady && splash && !splash.isDestroyed())
      splash.webContents.send('app:startup-failed', { message });
  };
  const armStartupTimer = (): void => {
    clearTimeout(startupTimer);
    startupTimer = setTimeout(
      () =>
        reportStartupFailure(
          'The application did not finish loading. Retry initialization or close the window.',
        ),
      30000,
    );
  };
  function showWhenReady(): void {
    if (!rendererReady || !bootReady || window.isDestroyed()) return;
    clearTimeout(startupTimer);
    if (splash && !splash.isDestroyed()) splash.destroy();
    splash = null;
    window.show();
  }
  {
    splash = new BrowserWindow({
      width: 420,
      height: 420,
      frame: false,
      show: false,
      resizable: false,
      transparent: true,
      webPreferences: {
        preload: path.join(preloads, 'splash-preload.js'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    security.protectWebContents(splash.webContents);
    splash.once('ready-to-show', () => {
      if (splash && !splash.isDestroyed()) splash.show();
    });
  }
  const send = (channel: string, payload?: unknown): void => {
    if (!window.isDestroyed()) window.webContents.send(channel, payload);
    if (splash && !splash.isDestroyed()) splash.webContents.send(channel, payload);
  };
  const createDesktopEndpointFor = (addr: BackendAddress): LocalDesktopEndpoint => {
    if (addr.engine === 'rust') {
      const { nativeImage } = require('electron') as typeof import('electron');
      const { createAvatarPresets } = require('./services/avatar-presets') as {
        createAvatarPresets: (
          dataDir: string,
          getSettings: () => SettingsLike,
          nativeImage: unknown,
        ) => { request(action: unknown, args: unknown): Promise<unknown> };
      };
      const presets = createAvatarPresets(
        path.join(ownerUserData, 'data'),
        () => currentSettings,
        nativeImage,
      );
      return {
        request(channel: string, ...args: unknown[]) {
          if (channel === 'window:toolHost') return undefined;
          if (channel === 'window:avatarPresets') return presets.request(args[0], args[1]);
          if (channel === 'window:avatarGenerate') {
            return {
              ok: false,
              code: 'REQUIRES_NODE_BACKEND',
              error: 'AI avatar generation requires the full Node backend.',
            };
          }
          return undefined;
        },
        close() {},
      };
    }
    return (
      require('../gui-v3/owner.cjs') as {
        sharedDesktop: (
          client: BackendAddress,
          publish: (channel: string, payload: unknown) => void,
        ) => LocalDesktopEndpoint;
      }
    ).sharedDesktop(addr, send);
  };
  let desktopEndpoint: LocalDesktopEndpoint = createDesktopEndpointFor(currentAddress);
  const attachedToolKeys = new Set<string>();
  let switchingUntil = 0;
  let recovering: Promise<boolean> | null = null;
  let windowClosed = false;

  const isTransientConnectionError = (error: unknown): boolean => {
    const code = String((error as { code?: unknown } | null | undefined)?.code || '');
    const msg = String((error as { message?: unknown } | null | undefined)?.message || error || '');
    return (
      ['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET'].includes(code) ||
      /ECONNREFUSED|ECONNRESET|EPIPE|fetch failed|Unexpected server response|Desktop closed|socket hang up|Backend closed/i.test(
        msg,
      )
    );
  };

  const discoverBackendAddress = (): BackendAddress | null => {
    const discovery = require('./core/backend-discovery') as {
      readBackend(dir: string): BackendAddress | null;
    };
    const dirs = [ownerUserData];
    if (!process.env.CIBYP_USER_DATA) {
      try {
        const extra = (
          require('../tui/electron-shim') as { candidateUserDataDirs(): string[] }
        ).candidateUserDataDirs();
        for (const d of extra) {
          if (d && !dirs.includes(d)) dirs.push(d);
        }
      } catch {
        /* ignore */
      }
    }
    for (const dir of dirs) {
      const hit = discovery.readBackend(dir);
      if (hit) return hit;
    }
    return null;
  };

  const refreshSettings = () =>
    client
      .request<SettingsLike>('getSettings')
      .then((s) => {
        if (s) currentSettings = s;
      })
      .catch(() => {});

  const ensureReconnected = (waitForNewPid = false): Promise<boolean> => {
    if (windowClosed || appQuitting) return Promise.resolve(false);
    if (recovering) return recovering;
    const oldPid = currentAddress.pid;
    const oldUrl = currentAddress.url;
    const oldToken = currentAddress.token;
    const deadline = Date.now() + (waitForNewPid || Date.now() < switchingUntil ? 25000 : 8000);
    recovering = (async () => {
      while (!windowClosed && !appQuitting && Date.now() < deadline) {
        const nextAddr = discoverBackendAddress();
        if (nextAddr) {
          const isSame =
            nextAddr.pid === oldPid && nextAddr.url === oldUrl && nextAddr.token === oldToken;
          if (!isSame || (!waitForNewPid && Date.now() >= switchingUntil)) {
            const candidate = clientFor(nextAddr);
            try {
              const nextSnap = await candidate.connect({ metadataOnly: true });
              if (nextSnap.pid === nextAddr.pid) {
                if (isSame) {
                  candidate.close();
                  return true;
                }
                const oldClient = client;
                const oldDesktop = desktopEndpoint;
                currentAddress = nextAddr;
                client = candidate;
                desktopEndpoint = createDesktopEndpointFor(nextAddr);
                switchingUntil = 0;
                wireClient(candidate);
                if (nextAddr.engine !== 'rust' && attachedToolKeys.size > 0) {
                  await Promise.resolve(desktopEndpoint.request('window:toolHost', 'ready')).catch(
                    () => {},
                  );
                  for (const key of attachedToolKeys) {
                    await Promise.resolve(
                      desktopEndpoint.request('window:toolHost', 'attach', key),
                    ).catch(() => {});
                  }
                }
                try {
                  oldDesktop.close();
                } catch {
                  /* ignore */
                }
                try {
                  oldClient.close();
                } catch {
                  /* ignore */
                }
                void refreshSettings();
                send('backend:reconnected', nextSnap);
                send('backend:connection', { connected: true });
                return true;
              }
              candidate.close();
            } catch {
              try {
                candidate.close();
              } catch {
                /* ignore */
              }
            }
          }
        }
        await new Promise<void>((resolve) => setTimeout(resolve, 150));
      }
      return false;
    })().finally(() => {
      recovering = null;
    });
    return recovering;
  };

  async function requestBackend<T = unknown>(method: string, ...args: unknown[]): Promise<T> {
    if (recovering) {
      await recovering;
    }
    try {
      return await client.request<T>(method, ...args);
    } catch (error) {
      if (!windowClosed && !appQuitting && isTransientConnectionError(error)) {
        const recovered = await ensureReconnected(Date.now() < switchingUntil);
        if (recovered) {
          return client.request<T>(method, ...args);
        }
      }
      throw error;
    }
  }

  async function requestDesktop(channel: string, ...args: unknown[]): Promise<unknown> {
    if (channel === 'window:toolHost') {
      if (args[0] === 'ready') attachedToolKeys.clear();
      if (args[0] === 'attach' && typeof args[1] === 'string' && args[1]) {
        attachedToolKeys.add(args[1]);
      }
    }
    if (recovering) {
      await recovering;
    }
    try {
      return await desktopEndpoint.request(channel, ...args);
    } catch (error) {
      if (!windowClosed && !appQuitting && isTransientConnectionError(error)) {
        const recovered = await ensureReconnected(Date.now() < switchingUntil);
        if (recovered) {
          return await desktopEndpoint.request(channel, ...args);
        }
      }
      throw error;
    }
  }

  const { createClientFilePicker } = require('../shared/client-file-picker') as {
    createClientFilePicker: (
      request: (channel: string, ...args: unknown[]) => Promise<unknown>,
      publish: (channel: string, payload: unknown) => void,
    ) => ClientFilePickerLike;
  };
  const picker = createClientFilePicker(
    (channel, ...args) => requestBackend('ipc:invoke', channel, ...args),
    send,
  );
  const remote = require('./core/remote-backend').createRemoteBackend() as RemoteBackendLike;

  function wireClient(targetClient: BackendClientLike): void {
    targetClient.onEvent((event) => {
      if (client !== targetClient) return;
      if (remote.has(window.webContents)) return;
      if (event.channel === 'backend:switching') {
        switchingUntil = Date.now() + 25000;
        send(event.channel, event.payload);
        void ensureReconnected(true);
        return;
      }
      if (event.channel === 'backend:shutting-down') {
        const reason = (event.payload as { reason?: string } | null | undefined)?.reason;
        if (reason === 'engine-switch' || Date.now() < switchingUntil) {
          switchingUntil = Math.max(switchingUntil, Date.now() + 25000);
          void ensureReconnected(true);
          return;
        }
        appQuitting = true;
        if (!window.isDestroyed()) window.destroy();
        return;
      }
      if (event.channel === 'settings:changed') void refreshSettings();
      if (event.channel) send(event.channel, event.payload);
      else if (event.type === 'snapshot') send('backend:reconnected', event.snapshot);
      else if (event.type === 'connection') {
        if ((event as { connected?: boolean }).connected === false) {
          void ensureReconnected(Date.now() < switchingUntil);
        }
        send('backend:connection', event);
      }
    });
  }
  wireClient(client);

  const bootTimer = setInterval(() => {
    if (bootReady) {
      clearInterval(bootTimer);
      return;
    }
    requestBackend<{ ready?: unknown }>('boot:state')
      .then((state) => {
        bootReady = !!state.ready;
        showWhenReady();
      })
      .catch(client.onError);
  }, 400);
  bootTimer.unref();

  const readPreloadChannelsSource = (file: string): string => {
    const candidates = [
      path.join(__dirname, '../preload', file),
      preloadPath(file.replace(/\.js$/, '.ts')),
      preloadPath(file),
      preloadGeneratedPath(file === 'api-facade.js' ? 'preload.js' : file),
    ];
    for (const candidate of candidates) {
      try {
        if (!fs.existsSync(candidate)) continue;
        const text = fs.readFileSync(candidate, 'utf8');
        if (/ipcRenderer\.(?:invoke|send)\(['"][^'"]+['"]/.test(text)) return text;
      } catch {
        /* Try next preload candidate. */
      }
    }
    throw new Error(`Failed to resolve preload IPC channels for ${file}`);
  };
  const source = ['api-facade.js', 'splash-preload.js'].map(readPreloadChannelsSource).join('\n');
  const channels = new Set(
    [...source.matchAll(/ipcRenderer\.(?:invoke|send)\(['"]([^'"]+)['"]/g)].map(
      (m) => m[1] as string,
    ),
  );
  channels.add('window:openRust');
  channels.add('window:diagnostics');
  channels.add('window:toolHost');
  channels.add('window:avatarPresets');
  channels.add('window:avatarGenerate');
  const invokeChannels = new Set(
    [...source.matchAll(/ipcRenderer\.invoke\(['"]([^'"]+)['"]/g)].map((m) => m[1] as string),
  );

  async function local(
    event: FrontendIpcEvent,
    channel: string,
    args: unknown[],
  ): Promise<unknown> {
    if (channel === 'window:openRust') {
      if (event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame)
        throw Error('Desktop window required');
      const [key, rawOptions] = args;
      const options = rawOptions as { closeElectron?: boolean } | null | undefined;
      const rustApp = {
        isPackaged: app.isPackaged,
        resourcesPath: (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || '',
        getPath: (name: string) =>
          name === 'userData'
            ? ownerUserData
            : app.getPath(name as Parameters<typeof app.getPath>[0]),
      };
      const result = await (
        require('./core/rust-launcher') as {
          openRustWindow: (app: unknown, key?: unknown) => Promise<unknown>;
        }
      ).openRustWindow(rustApp, key);
      if (options?.closeElectron) {
        closingAction = 'background';
        setImmediate(() => {
          if (!window.isDestroyed()) window.destroy();
        });
      }
      return result;
    }
    if (channel === 'window:diagnostics') {
      if (event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame)
        throw Error('Desktop window required');
      if (args[0] === 'devtools') {
        window.webContents.openDevTools({ mode: 'detach', activate: true });
        return true;
      }
      if (args[0] === 'metrics') {
        const metrics = app.getAppMetrics();
        const usePrivate =
          metrics.length > 0 && metrics.every((m) => Number.isFinite(m.memory.privateBytes));
        const mainRenderer = event.sender.getOSProcessId();
        const processes = metrics.map(({ pid, type, name, cpu, memory }) => ({
          pid,
          type: pid === mainRenderer ? 'MainWindow' : type,
          name: name || '',
          cpu: Math.max(0, cpu.percentCPUUsage || 0),
          memory: usePrivate ? (memory.privateBytes as number) : memory.workingSetSize,
          peak: memory.peakWorkingSetSize,
        }));
        try {
          const backendMetric = await Promise.race([
            requestBackend<{
              pid?: number;
              type?: string;
              name?: string;
              cpu?: number;
              memory?: number;
              peak?: number;
            }>('backend:metrics').catch(() => null),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 400)),
          ]);
          if (
            backendMetric &&
            typeof backendMetric.pid === 'number' &&
            backendMetric.pid > 0 &&
            !processes.some((p) => p.pid === backendMetric.pid)
          ) {
            processes.push({
              pid: backendMetric.pid,
              type: backendMetric.type || 'Backend',
              name:
                backendMetric.name ||
                (currentAddress.engine === 'rust' ? 'Rust Backend' : 'Node Backend'),
              cpu: Math.max(0, Number(backendMetric.cpu) || 0),
              memory: Math.max(0, Number(backendMetric.memory) || 0),
              peak: Math.max(0, Number(backendMetric.peak) || Number(backendMetric.memory) || 0),
            });
          }
        } catch {
          /* best effort */
        }
        return {
          privateMemory: usePrivate,
          processes,
        };
      }
      return { ok: true, pid: process.pid, ownerPid: currentAddress.pid };
    }
    if (
      channel === 'window:toolHost' ||
      channel === 'window:avatarPresets' ||
      channel === 'window:avatarGenerate'
    ) {
      return requestDesktop(channel, ...args);
    }
    if (channel === 'window:minimize') return window.minimize();
    if (channel === 'window:maximize')
      return window.isMaximized() ? window.unmaximize() : window.maximize();
    if (channel === 'window:close') return window.close();
    if (channel === 'window:isMaximized') return window.isMaximized();
    if (channel === 'app:renderer-ready') {
      rendererReady = true;
      showWhenReady();
      return null;
    }
    if (channel === 'app:renderer-failed') {
      reportStartupFailure(String(args[0]).slice(0, 4000));
      return null;
    }
    if (channel === 'app:startup-retry') {
      rendererReady = false;
      armStartupTimer();
      window.reload();
      return { ok: true };
    }
    if (channel === 'app:startup-close') {
      closingAction = 'background';
      window.destroy();
      return { ok: true };
    }
    if (channel === 'app:getVersion') return version;
    if (channel === 'tray:set-enabled') {
      const enabled = !!args[0];
      currentSettings = { ...currentSettings, trayEnabled: enabled };
      await requestBackend('ipc:invoke', 'settings:set', { trayEnabled: enabled });
      return { ok: true, settings: await requestBackend<SettingsLike>('getSettings') };
    }
    if (channel === 'tray:set-close-to-tray') {
      const mode = args[0] as string;
      if (!['ask', 'always', 'never', 'once'].includes(mode))
        return { ok: false, error: 'Invalid mode' };
      currentSettings = { ...currentSettings, closeToTray: mode };
      await requestBackend('ipc:invoke', 'settings:set', { closeToTray: mode });
      return { ok: true, settings: await requestBackend<SettingsLike>('getSettings') };
    }
    if (channel === 'tray:respond-close-decision') {
      const decision = args[0];
      if (decision === 'always') {
        currentSettings = { ...currentSettings, closeToTray: 'always' };
        await requestBackend('ipc:invoke', 'settings:set', { closeToTray: 'always' }).catch(
          () => {},
        );
        closingAction = 'background';
        if (!window.isDestroyed()) window.close();
      } else if (decision === 'once') {
        currentSettings = { ...currentSettings, closeToTray: 'once' };
        closingAction = 'background';
        if (!window.isDestroyed()) window.close();
      } else if (decision === 'never') {
        currentSettings = { ...currentSettings, closeToTray: 'never' };
        await requestBackend('ipc:invoke', 'settings:set', { closeToTray: 'never' }).catch(
          () => {},
        );
        closingAction = 'quit-all';
        await requestBackend('backend:shutdown').catch(() => {});
        if (!window.isDestroyed()) window.destroy();
      }
      return null;
    }
    if (channel === 'tray:hide-to-tray') {
      closingAction = 'background';
      if (!window.isDestroyed()) window.close();
      return { ok: true };
    }
    if (channel === 'tray:show-window') {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      return { ok: true };
    }
    if (channel === 'dialog:openFile' || channel === 'dialog:saveFile') {
      const loc = await requestBackend<{ location?: string } | null>(
        'ipc:invoke',
        'runtime:getLocation',
      ).catch(() => null);
      if (loc?.location !== 'vm') {
        if (channel === 'dialog:openFile') {
          const opts = (args[0] || {}) as DialogFileOptions;
          const res = await dialog.showOpenDialog(window, {
            title: opts.title,
            defaultPath: opts.defaultPath,
            filters: opts.filters,
            properties: opts.properties || ['openFile'],
          });
          return { ok: !res.canceled, canceled: res.canceled, paths: res.filePaths || [] };
        }
        const opts = (args[0] || {}) as DialogFileOptions;
        const res = await dialog.showSaveDialog(window, {
          title: opts.title,
          defaultPath: opts.defaultPath,
          filters: opts.filters,
        });
        return { ok: !res.canceled, canceled: res.canceled, path: res.filePath || '' };
      }
    }
    if (channel === 'backend:remote-status') return remote.status(event.sender);
    if (channel === 'backend:remote-connect') return remote.connect(event.sender, args[0]);
    if (channel === 'backend:remote-disconnect') return remote.disconnect(event.sender);
    if (channel === 'codeoss:layout') return null;
    if (picker.handles(channel)) return picker.invoke(channel, ...args);
    if (channel === 'codeoss:open') {
      const result = await requestBackend<{ webUrl?: unknown; [key: string]: unknown }>(
        'ipc:invoke',
        'codeoss:open-web',
        ...args,
      );
      return {
        ...result,
        webUrl: result.webUrl ? new URL(result.webUrl as string, client.url).href : undefined,
      };
    }
    if (channel === 'backend:request') {
      const res = await requestBackend(...(args as [string, ...unknown[]]));
      if (
        args[0] === 'backend:switchEngine' &&
        res &&
        typeof res === 'object' &&
        (res as { ok?: unknown; switching?: unknown }).ok !== false &&
        (res as { switching?: unknown }).switching
      ) {
        switchingUntil = Math.max(switchingUntil, Date.now() + 25000);
        void ensureReconnected(true);
      }
      return res;
    }
    return requestBackend(
      invokeChannels.has(channel) ? 'ipc:invoke' : 'ipc:send',
      channel,
      ...args,
    );
  }

  for (const channel of channels) {
    const handler = remote.route(channel, (event, ...args) => local(event, channel, args), {
      send: !invokeChannels.has(channel),
    });
    const valid = (event: FrontendIpcEvent): boolean =>
      security.validateSender(event) &&
      (event.sender === window.webContents || event.sender === splash?.webContents);
    ipcMain.handle(channel, (event, ...args) => {
      if (!valid(event)) throw Error('Unknown frontend');
      return handler(event, ...args);
    });
    ipcMain.on(channel, (event, ...args) => {
      if (valid(event)) Promise.resolve(handler(event, ...args)).catch(client.onError);
    });
  }

  window.on('close', (event) => {
    if (appQuitting || closingAction) return;
    const mode = currentSettings?.closeToTray || 'ask';
    if (mode === 'always' || mode === 'once') {
      // Exit Electron completely; the pure-Node backend + native tray stay running.
      closingAction = 'background';
      return;
    }
    if (mode === 'never') {
      event.preventDefault();
      closingAction = 'quit-all';
      client
        .request('backend:shutdown')
        .catch(() => {})
        .finally(() => {
          if (!window.isDestroyed()) window.destroy();
        });
      return;
    }
    event.preventDefault();
    send('tray:ask-close-decision');
  });

  window.once('closed', () => {
    windowClosed = true;
    clearInterval(bootTimer);
    clearTimeout(startupTimer);
    splash?.destroy();
    desktopEndpoint.close();
    picker.close();
    remote.close();
    client.close();
    app.quit();
  });

  app.on('second-instance', (_event, argv, _cwd, additionalData) => {
    const extra = additionalData as { frontend?: string } | null | undefined;
    const nextFrontend =
      (extra?.frontend === 'v1' || extra?.frontend === 'v2' ? extra.frontend : '') ||
      parseExplicitFrontend(argv || []);
    if (nextFrontend === 'v1' || nextFrontend === 'v2') {
      requestedFrontend = nextFrontend;
      if (rendererReady) send('theme:frontend-override', nextFrontend);
    }
    if (rendererReady && bootReady) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    } else {
      splash?.show();
      splash?.focus();
    }
  });

  if (splash) {
    const theme = currentSettings.theme || {};
    const dark =
      theme.mode === 'dark' ||
      (theme.mode !== 'light' && require('electron').nativeTheme.shouldUseDarkColors);
    const accent: string = /^#[\da-f]{6}$/i.test(theme.accentColor || '')
      ? (theme.accentColor as string)
      : '#4f8cff';
    const bg: string = /^#[\da-f]{6}$/i.test(theme.backgroundColor || '')
      ? (theme.backgroundColor as string)
      : dark
        ? '#17181d'
        : '#f5f7fa';
    await splash.loadFile(path.join(pages, 'splash.html'), {
      query: {
        dark: dark ? '1' : '0',
        accent: accent.slice(1),
        bg: bg.slice(1),
        language: currentSettings.language || 'zh',
        version,
      },
    });
    splash.webContents.send('vm:init', { vmMode: !bootReady });
  }
  window.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) reportStartupFailure(description);
  });
  window.webContents.on('render-process-gone', (_event, detail) =>
    reportStartupFailure(detail.reason),
  );
  armStartupTimer();
  const loadOpts =
    requestedFrontend === 'v1' || requestedFrontend === 'v2'
      ? { query: { frontend: requestedFrontend } }
      : undefined;
  await window.loadFile(path.join(pages, 'index.html'), loadOpts);
  return window;
}

export { startFrontend };
