/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT } = require('../shared/i18n.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const wire = require('../shared/wire-values');

// Desktop-only calls are deliberately absent from the WebUI API. A second
// local client connects only to the owner found in this account's discovery file.
function sharedDesktop(client: any, publish: (channel: string, payload: any) => void) {
  const ws = require('ws');
  const address = new URL(client.url);
  if (
    address.protocol !== 'http:' ||
    address.hostname !== '127.0.0.1' ||
    !/^[a-f0-9]{64}$/.test(client.token)
  )
    throw Error('Invalid local owner');
  const pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (reason?: any) => void }
  >();
  const attachments = new Set<string>();
  let sequence = 0,
    socket: any,
    opening: Promise<void> | undefined,
    closing = false;
  function connect(): Promise<void> {
    if (opening) return opening;
    if (socket?.readyState === 1) return Promise.resolve();
    opening = new Promise<void>((resolve, reject) => {
      const peer = (socket = new ws('ws://' + address.host + '/local/desktop', {
        headers: { Authorization: 'Bearer ' + client.token },
        perMessageDeflate: false,
        handshakeTimeout: 8000,
        maxPayload: 32 * 1024 * 1024,
      }));
      peer.on('error', reject);
      peer.on('close', () => {
        if (socket !== peer) return;
        const error = Error(__i18nT('v3.bridge.ab81935e'));
        reject(error);
        for (const item of pending.values()) item.reject(error);
        pending.clear();
        socket = null;
      });
      peer.on('message', (data: any) => {
        try {
          const value = JSON.parse(data.toString(), wire.reviver);
          if (value.channel === 'window:toolCall') return publish(value.channel, value.payload);
          const item = pending.get(value.id);
          if (!item) return;
          pending.delete(value.id);
          if (value.error) item.reject(Error(value.error));
          else item.resolve(value.result);
        } catch {
          peer.close(1007);
        }
      });
      peer.once('open', async () => {
        try {
          await send('window:toolHost', 'ready');
          for (const key of attachments) await send('window:toolHost', 'attach', key);
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    }).finally(() => {
      opening = undefined;
    });
    return opening;
  }
  function send(channel: string, ...args: any[]): Promise<any> {
    return new Promise<any>((resolve, reject) => {
      const id = ++sequence;
      const data = JSON.stringify({ id, channel, args }, wire.replacer);
      pending.set(id, { resolve, reject });
      try {
        socket.send(data);
      } catch (e) {
        pending.delete(id);
        reject(e);
      }
    });
  }
  return {
    attachments,
    async reconnect() {
      if (closing || !attachments.size) return;
      await connect();
    },
    async request(channel: string, ...args: any[]) {
      if (closing) throw Error('Desktop closed');
      await connect();
      if (channel === 'window:toolHost') {
        if (args[0] === 'ready') attachments.clear();
        if (args[0] === 'attach' && typeof args[1] === 'string' && args[1])
          attachments.add(args[1]);
      }
      return send(channel, ...args);
    },
    event(event: Record<string, any>) {
      if (event?.type === 'session-closed') attachments.delete(event.key);
    },
    close() {
      closing = true;
      socket?.close();
    },
  };
}

function bindHost(shim: any, native: (op: string, payload?: any) => Promise<any>) {
  Object.assign(shim.dialog, {
    showOpenDialog: (...args: any[]) => native('open', args.at(-1)),
    showSaveDialog: (...args: any[]) => native('save', args.at(-1)),
    showMessageBox: (...args: any[]) => native('message', args.at(-1)),
  });
  Object.assign(shim.clipboard, {
    readText: () => native('clipboard-read'),
    writeText: (text: string) => native('clipboard-write', text),
  });
  Object.assign(shim.shell, {
    openExternal: (url: string) => native('external', url),
    openPath: (file: string) => native('path', file),
    showItemInFolder: (file: string) => native('reveal', file).catch(console.error),
  });
  class HostNotification {
    options: Record<string, any>;
    handlers: Map<any, any>;
    constructor(options: Record<string, any> = {}) {
      this.options = options;
      this.handlers = new Map();
    }
    on(name: any, cb: any) {
      this.handlers.set(name, cb);
      return this;
    }
    show() {
      native('notify', this.options).catch(() => {});
    }
    close() {}
    static isSupported() {
      return true;
    }
  }
  shim.Notification = HostNotification;
  Object.assign(shim.globalShortcut, {
    register: (accelerator: string) => {
      native('hotkey:register', { accelerator }).catch(() => {});
      return true;
    },
    unregister: () => {
      native('hotkey:unregister', {}).catch(() => {});
    },
    unregisterAll: () => {
      native('hotkey:unregister', {}).catch(() => {});
    },
  });
  shim.__cibypHost = {
    openSurface: (page: any, opts: Record<string, any> = {}) =>
      native('surface', { page, command: 'open', ...opts }),
    closeSurface: (page: any, opts: Record<string, any> = {}) =>
      native('surface', { page, command: 'close', force: true, ...opts }),
    showMainWindow: () => native('tray:show-window', {}),
  };
}

async function bootInProcessOwner(
  publish: (channel: string, payload: any) => void,
  native: (op: string, payload?: any) => Promise<any>,
) {
  process.env.CIBYP_DISABLE_NATIVE_TRAY = '1';
  const { installElectronShim } = require('../tui/electron-shim');
  const shim = installElectronShim();
  bindHost(shim, native);
  const { bootNodeRuntime, waitForRuntime } = require('../tui/node-entry');
  const main = bootNodeRuntime(['--headless', '--backend-owner']);
  const runtime = await waitForRuntime(main);
  const deadline = Date.now() + 60000;
  while (!main.getBackend()) {
    if (Date.now() > deadline) throw Error(__i18nT('v3.bridge.d3f9d3f5'));
    await delay(40);
  }
  const backend = main.getBackend();
  const unsubscribe = backend.eventBus.addSink((channel: string, payload: any) => {
    if (!channel.startsWith('llm:')) publish(channel, payload);
  });
  const desktop = backend.desktop.connect(publish);
  let closing = false;
  return {
    pid: process.pid,
    backend,
    desktop,
    call: (method: string, ...args: any[]) => backend.dispatch({ method, args }),
    close(opts: Record<string, any> = {}) {
      if (closing) return;
      closing = true;
      unsubscribe();
      desktop.close();
      const finish = () => {
        const fallback = setTimeout(() => process.exit(0), 3000);
        fallback.unref?.();
        shim.app.quit = () => {
          clearTimeout(fallback);
          shim.app.emit('will-quit');
          process.exit(0);
        };
        shim.app.emit('before-quit', { preventDefault() {} });
      };
      if (opts.force) {
        finish();
        return;
      }
      // Completing a window close must not interrupt another client's work.
      const quitWhenIdle = () => {
        if (runtime.listSessions().some((s: any) => s.busy) || backend.clients.size > 0) {
          return setTimeout(quitWhenIdle, 2000);
        }
        finish();
      };
      quitWhenIdle();
    },
  };
}

async function localOwner(
  publish: (channel: string, payload: any) => void,
  native: (op: string, payload?: any) => Promise<any>,
  deps: Record<string, any> = {},
) {
  const { createAppPaths, candidateUserDataDirs } = require('../tui/electron-shim');
  const dir = deps.dir || createAppPaths().userData;
  const alternatives =
    deps.alternatives || (process.env.CIBYP_USER_DATA ? [] : candidateUserDataDirs());
  const { readBackend } = require('../main/core/backend-discovery');
  const connectExisting =
    deps.existingBackend ||
    (async () =>
      [dir, ...alternatives].some((d: any) => d && readBackend(d)) &&
      (await require('../tui/backend-connect').existingBackend(dir, alternatives)));
  const bootFallback = deps.bootInProcessOwner || bootInProcessOwner;
  const retryDelayMs = deps.retryDelayMs ?? 350;

  const existing = await connectExisting();
  if (!existing) return bootFallback(publish, native);

  let closed = false;
  let recovering = false;
  let recoverTimer: ReturnType<typeof setTimeout> | null = null;
  let switchingUntil = 0;
  const initialSnap = await existing.connect({ metadataOnly: true });
  let active: any = {
    pid: initialSnap.pid,
    engine: initialSnap.backendEngine || 'node',
    features: initialSnap.features || null,
    availableEngines: initialSnap.availableEngines || null,
    client: existing,
    desktop: sharedDesktop(existing, publish),
    backend: null,
  };
  active.client.snapshot = null;
  const attachedKeys = new Set<string>();

  function wireExisting(entry: any) {
    const client = entry.client;
    client.onEvent((event: any) => {
      if (closed || active.client !== client) return;
      if (event.channel === 'backend:switching') {
        switchingUntil = Date.now() + 18000;
      }
      if (event.channel === 'agent:session-event') entry.desktop.event(event.payload);
      if (event.type === 'connection' && event.connected) {
        entry.desktop.reconnect().catch(() => {});
      }
      if (event.type === 'snapshot') {
        client.snapshot = null;
        entry.desktop.reconnect().catch(() => {});
      }
      if (event.type === 'connection' && !event.connected) {
        scheduleRecovery();
      }
      forwardEvent(event, publish);
    });
  }

  function scheduleRecovery() {
    if (closed || recovering || recoverTimer || active.backend) return;
    const jitter = deps.retryDelayMs == null ? Math.floor(Math.random() * 250) : 0;
    recoverTimer = setTimeout(() => {
      recoverTimer = null;
      void recoverOwner();
    }, retryDelayMs + jitter);
    recoverTimer.unref?.();
  }

  async function recoverOwner() {
    if (closed || recovering || active.backend) return;
    recovering = true;
    try {
      let nextClient = await connectExisting();
      if (closed) {
        nextClient?.close();
        return;
      }
      if (!nextClient && !closed && deps.promoteOnDisconnect !== false) {
        // Re-check once after a brief pause so a sibling window that started promoting first wins.
        await delay(deps.retryDelayMs == null ? 120 + Math.floor(Math.random() * 180) : 0);
        if (closed) return;
        nextClient = await connectExisting();
      }
      if (closed) {
        nextClient?.close();
        return;
      }
      if (nextClient) {
        if (nextClient.url === active.client.url && nextClient.token === active.client.token) {
          nextClient.close();
          await active.desktop.reconnect().catch(() => {});
          return;
        }
        const nextSnap = await nextClient.connect({ metadataOnly: true });
        const { pid } = nextSnap;
        nextClient.snapshot = null;
        const nextDesktop = sharedDesktop(nextClient, publish);
        const old = active;
        switchingUntil = 0;
        active = {
          pid,
          engine: nextSnap.backendEngine || 'node',
          features: nextSnap.features || null,
          availableEngines: nextSnap.availableEngines || null,
          client: nextClient,
          desktop: nextDesktop,
          backend: null,
        };
        wireExisting(active);
        if (attachedKeys.size) {
          await nextDesktop.request('window:toolHost', 'ready').catch(() => {});
          for (const key of attachedKeys) {
            await nextDesktop.request('window:toolHost', 'attach', key).catch(() => {});
          }
        }
        old.desktop.close();
        old.client.close();
        publish('backend:reconnected', {
          pid,
          backendEngine: active.engine,
          features: active.features,
          availableEngines: active.availableEngines,
        });
        publish('backend:connection', { connected: true });
        return;
      }
      if (!closed && Date.now() < switchingUntil) {
        // An intentional Node <-> Rust backend handoff is in flight; keep polling
        // for the replacement owner instead of spawning a duplicate Node owner.
        scheduleRecovery();
        return;
      }
      if (!closed && deps.promoteOnDisconnect !== false) {
        const promoted = await bootFallback(publish, native);
        if (closed) {
          promoted.close();
          return;
        }
        const old = active;
        active = {
          pid: promoted.pid,
          client: null,
          desktop: promoted.desktop,
          backend: promoted.backend,
          promoted,
        };
        if (attachedKeys.size) {
          await promoted.desktop.request('window:toolHost', 'ready');
          for (const key of attachedKeys) {
            await promoted.desktop.request('window:toolHost', 'attach', key);
          }
        }
        old.desktop.close();
        old.client.close();
        publish('backend:reconnected', { pid: promoted.pid });
        publish('backend:connection', { connected: true });
      }
    } catch {
      if (!closed) scheduleRecovery();
    } finally {
      recovering = false;
    }
  }

  wireExisting(active);
  const desktopFacade = {
    async request(channel: string, ...args: any[]) {
      if (channel === 'window:toolHost') {
        if (args[0] === 'ready') attachedKeys.clear();
        if (args[0] === 'attach' && typeof args[1] === 'string' && args[1])
          attachedKeys.add(args[1]);
      }
      return active.desktop.request(channel, ...args);
    },
    close() {
      active.desktop.close();
    },
  };
  return {
    get pid() {
      return active.pid;
    },
    get client() {
      return active.client;
    },
    get backend() {
      return active.backend;
    },
    desktop: desktopFacade,
    call: (method: string, ...args: any[]) =>
      active.promoted
        ? active.promoted.call(method, ...args)
        : active.client.request(method, ...args),
    close(opts: Record<string, any> = {}) {
      closed = true;
      clearTimeout(recoverTimer as NodeJS.Timeout | undefined);
      recoverTimer = null;
      if (active.promoted) active.promoted.close(opts);
      else {
        active.desktop.close();
        active.client.close();
      }
    },
  };
}

function forwardEvent(event: any, publish: (channel: string, payload: any) => void) {
  if (event.channel) publish(event.channel, event.payload);
  else if (event.type === 'snapshot') publish('backend:reconnected', event.snapshot);
  else if (event.type === 'connection') publish('backend:connection', event);
  else if (event.type === 'authentication-required')
    publish('backend:connection', { connected: false, authenticationRequired: true });
}

// Remote uses the same authentication and event protocol as the Electron client.
// Its token stays here, never in the renderer, user interface or history.
async function remoteClient(
  { url, password, code }: { url: string; password: string; code?: string },
  publish: (channel: string, payload: any) => void,
) {
  const { BackendClient } = require('../shared/backend-client');
  const client = new BackendClient({
    url,
    socketFactory: (address: string, token: string) =>
      new (require('ws'))(address, {
        headers: { Authorization: 'Bearer ' + token },
        followRedirects: false,
        handshakeTimeout: 15000,
        maxPayload: 20 * 1024 * 1024,
        perMessageDeflate: false,
      }),
  });
  try {
    await client.login(password, code);
    const { pid } = await client.connect({ metadataOnly: true });
    client.snapshot = null;
    client.onEvent((event: any) => {
      forwardEvent(event, publish);
      client.snapshot = null;
    });
    return {
      pid,
      client,
      call: (method: string, ...args: any[]) => client.request(method, ...args),
      close: () => client.close(),
    };
  } catch (error) {
    client.close();
    throw error;
  }
}
module.exports = { localOwner, remoteClient, sharedDesktop };
