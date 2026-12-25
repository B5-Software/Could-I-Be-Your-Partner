/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Thin, disposable Electron frontend client attached to the shared pure-Node backend.
// Closing the window exits Electron completely; the backend + native tray own persistence.
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { rendererPath, preloadGeneratedPath, preloadPath } = require('../shared/repo-paths');

async function startFrontend(address, options = {}) {
  // Legacy Electron TUI owners used Chromium's --headless switch. Attach a
  // window in a separate client profile instead of asking that process to show
  // an invisible native window. Agent services and VM still belong to the owner.
  if (address.native) {
    const profile = path.join(app.getPath('userData'), 'desktop-client');
    fs.mkdirSync(profile, { recursive: true });
    app.setPath('userData', profile);
  }
  const { parseExplicitFrontend } = require('./core/app-launcher');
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
  const client = require('../tui/backend-connect').clientFor(address);
  const snapshot = await client.connect({ metadataOnly: true });
  if (snapshot.pid !== address.pid)
    throw new Error('The shared backend changed; restart the client');
  const version = require('../../package.json').version;
  let currentSettings = await client.request('getSettings');
  await app.whenReady();

  const pages = rendererPath('pages');
  const preloads = preloadGeneratedPath();
  const security = require('./core/window-security').createWindowSecurity({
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
  let splash,
    rendererReady = false,
    bootReady = snapshot.boot?.ready !== false;
  let appQuitting = false;
  let closingAction = null;
  let startupTimer;
  app.on('before-quit', () => {
    appQuitting = true;
  });

  const reportStartupFailure = (message) => {
    if (!rendererReady && splash && !splash.isDestroyed())
      splash.webContents.send('app:startup-failed', { message });
  };
  const armStartupTimer = () => {
    clearTimeout(startupTimer);
    startupTimer = setTimeout(
      () =>
        reportStartupFailure(
          'The application did not finish loading. Retry initialization or close the window.',
        ),
      30000,
    );
  };
  function showWhenReady() {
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
  const send = (channel, payload) => {
    if (!window.isDestroyed()) window.webContents.send(channel, payload);
    if (splash && !splash.isDestroyed()) splash.webContents.send(channel, payload);
  };
  const desktopEndpoint = require('../gui-v3/owner.cjs').sharedDesktop(address, send);
  const picker = require('../shared/client-file-picker').createClientFilePicker(
    (channel, ...args) => client.request('ipc:invoke', channel, ...args),
    send,
  );
  const remote = require('./core/remote-backend').createRemoteBackend();

  const refreshSettings = () =>
    client
      .request('getSettings')
      .then((s) => {
        if (s) currentSettings = s;
      })
      .catch(() => {});

  client.onEvent((event) => {
    if (remote.has(window.webContents)) return;
    if (event.channel === 'backend:shutting-down') {
      appQuitting = true;
      if (!window.isDestroyed()) window.destroy();
      return;
    }
    if (event.channel === 'settings:changed') void refreshSettings();
    if (event.channel) send(event.channel, event.payload);
    else if (event.type === 'snapshot') send('backend:reconnected', event.snapshot);
    else if (event.type === 'connection') send('backend:connection', event);
  });

  const bootTimer = setInterval(() => {
    if (bootReady) {
      clearInterval(bootTimer);
      return;
    }
    client
      .request('boot:state')
      .then((state) => {
        bootReady = !!state.ready;
        showWhenReady();
      })
      .catch(client.onError);
  }, 400);
  bootTimer.unref();

  const source = ['api-facade.js', 'splash-preload.js']
    .map((file) => fs.readFileSync(preloadPath(file), 'utf8'))
    .join('\n');
  const channels = new Set(
    [...source.matchAll(/ipcRenderer\.(?:invoke|send)\(['"]([^'"]+)['"]/g)].map((m) => m[1]),
  );
  channels.add('window:openRust');
  channels.add('window:diagnostics');
  channels.add('window:toolHost');
  channels.add('window:avatarPresets');
  channels.add('window:avatarGenerate');
  const invokeChannels = new Set(
    [...source.matchAll(/ipcRenderer\.invoke\(['"]([^'"]+)['"]/g)].map((m) => m[1]),
  );

  async function local(event, channel, args) {
    if (channel === 'window:openRust') {
      if (event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame)
        throw Error('Desktop window required');
      const [key, options] = args;
      const result = await require('./core/rust-launcher').openRustWindow(app, key);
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
        window.webContents.openDevTools({ mode: 'detach' });
        return { ok: true };
      }
      return { ok: true, pid: process.pid, ownerPid: address.pid };
    }
    if (
      channel === 'window:toolHost' ||
      channel === 'window:avatarPresets' ||
      channel === 'window:avatarGenerate'
    ) {
      return desktopEndpoint.request(channel, ...args);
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
      await client.request('ipc:invoke', 'settings:set', { trayEnabled: enabled });
      return { ok: true, settings: await client.request('getSettings') };
    }
    if (channel === 'tray:set-close-to-tray') {
      const mode = args[0];
      if (!['ask', 'always', 'never', 'once'].includes(mode))
        return { ok: false, error: 'Invalid mode' };
      currentSettings = { ...currentSettings, closeToTray: mode };
      await client.request('ipc:invoke', 'settings:set', { closeToTray: mode });
      return { ok: true, settings: await client.request('getSettings') };
    }
    if (channel === 'tray:respond-close-decision') {
      const decision = args[0];
      if (decision === 'always') {
        currentSettings = { ...currentSettings, closeToTray: 'always' };
        await client.request('ipc:invoke', 'settings:set', { closeToTray: 'always' }).catch(() => {});
        closingAction = 'background';
        if (!window.isDestroyed()) window.close();
      } else if (decision === 'once') {
        currentSettings = { ...currentSettings, closeToTray: 'once' };
        closingAction = 'background';
        if (!window.isDestroyed()) window.close();
      } else if (decision === 'never') {
        currentSettings = { ...currentSettings, closeToTray: 'never' };
        await client.request('ipc:invoke', 'settings:set', { closeToTray: 'never' }).catch(() => {});
        closingAction = 'quit-all';
        await client.request('backend:shutdown').catch(() => {});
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
      const loc = await client.request('ipc:invoke', 'runtime:getLocation').catch(() => null);
      if (loc?.location !== 'vm') {
        if (channel === 'dialog:openFile') {
          const opts = args[0] || {};
          const res = await dialog.showOpenDialog(window, {
            title: opts.title,
            defaultPath: opts.defaultPath,
            filters: opts.filters,
            properties: opts.properties || ['openFile'],
          });
          return { ok: !res.canceled, canceled: res.canceled, paths: res.filePaths || [] };
        }
        const opts = args[0] || {};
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
      const result = await client.request('ipc:invoke', 'codeoss:open-web', ...args);
      return {
        ...result,
        webUrl: result.webUrl ? new URL(result.webUrl, client.url).href : undefined,
      };
    }
    if (channel === 'backend:request') return client.request(...args);
    return client.request(
      invokeChannels.has(channel) ? 'ipc:invoke' : 'ipc:send',
      channel,
      ...args,
    );
  }

  for (const channel of channels) {
    const handler = remote.route(channel, (event, ...args) => local(event, channel, args), {
      send: !invokeChannels.has(channel),
    });
    const valid = (event) =>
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
    const nextFrontend =
      (additionalData?.frontend === 'v1' || additionalData?.frontend === 'v2'
        ? additionalData.frontend
        : '') || parseExplicitFrontend(argv || []);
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
    const accent = /^#[\da-f]{6}$/i.test(theme.accentColor || '') ? theme.accentColor : '#4f8cff';
    const bg = /^#[\da-f]{6}$/i.test(theme.backgroundColor || '')
      ? theme.backgroundColor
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

module.exports = { startFrontend };
