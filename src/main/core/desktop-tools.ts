/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface ToolCallPayload {
  id: number;
  key: string;
  group: string;
  method: string;
  args: unknown[];
}
type SendToolCall = (call: ToolCallPayload) => void;
interface DesktopEndpoint {
  send: SendToolCall;
  closed: boolean;
  request(action: string, id?: unknown, value?: unknown): void;
  close(): void;
}
interface PendingCall {
  key: string;
  endpoint: DesktopEndpoint;
  finish(result: unknown): void;
}
interface IpcWebContents {
  mainFrame: unknown;
  send(channel: string, ...args: unknown[]): void;
  once(event: 'destroyed' | 'render-process-gone', listener: (...args: never[]) => void): unknown;
  on(event: 'did-start-navigation', listener: (...args: never[]) => void): unknown;
  off(event: 'destroyed' | 'render-process-gone', listener: (...args: never[]) => void): unknown;
  off(event: 'did-start-navigation', listener: (...args: never[]) => void): unknown;
}
interface IpcWindow {
  isDestroyed(): boolean;
  webContents: IpcWebContents;
}
interface IpcEvent {
  sender: IpcWebContents;
  senderFrame: unknown;
}
interface IpcMainLike {
  handle(
    channel: string,
    listener: (event: IpcEvent, action: string, id?: unknown, value?: unknown) => unknown,
  ): unknown;
}
interface GuiHost {
  canvas: Record<string, (...args: unknown[]) => unknown>;
  spreadsheet: Record<string, (...args: unknown[]) => unknown>;
  showGameInvitation: (game: unknown, message: unknown, count: unknown) => unknown;
  describeAppearance: () => unknown;
}
interface AgentLike {
  host: { gui: GuiHost };
}
interface SessionLike {
  profile?: string;
  key: string;
}
interface SessionEvent {
  type?: string;
  key?: string;
  status?: string;
}

// Electron and Rust windows can share one backend. Each connection owns only
// the sessions it attached and may answer only calls addressed to that window.
function desktopTools(ipcMain: IpcMainLike, getWindow: () => IpcWindow | null | undefined) {
  const owners = new Map<string, Set<DesktopEndpoint>>();
  const pending = new Map<unknown, PendingCall>();
  let electron: DesktopEndpoint | undefined | null;
  let sequence = 0;

  function cancel(key: string | null | undefined, endpoint?: DesktopEndpoint): void {
    for (const call of pending.values()) {
      if ((!key || key === call.key) && (!endpoint || endpoint === call.endpoint))
        call.finish({ ok: false, error: '桌面工具请求已取消' });
    }
  }
  function connect(send: SendToolCall): DesktopEndpoint {
    const endpoint: DesktopEndpoint = {
      send,
      closed: false,
      request(action, id, value) {
        if (endpoint.closed) throw Error('Desktop connection closed');
        if (action === 'attach' && typeof id === 'string' && id && id.length <= 512) {
          const windows = owners.get(id) || new Set<DesktopEndpoint>();
          windows.add(endpoint);
          owners.set(id, windows);
        } else if (action === 'result') {
          const call = pending.get(id);
          if (call?.endpoint === endpoint) call.finish(value);
        }
      },
      close() {
        endpoint.closed = true;
        for (const [key, windows] of owners) {
          windows.delete(endpoint);
          if (!windows.size) owners.delete(key);
        }
        cancel(null, endpoint);
      },
    };
    return endpoint;
  }
  ipcMain.handle('window:toolHost', (event, action, id, value) => {
    const win = getWindow();
    if (
      !win ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw Error('Desktop window required');
    if (action === 'ready') {
      electron?.close();
      const current = event.sender;
      const endpoint = connect((call) => current.send('window:toolCall', call));
      electron = endpoint;
      const clear = () => {
        current.off('destroyed', clear);
        current.off('render-process-gone', clear);
        current.off('did-start-navigation', navigate);
        endpoint.close();
        if (endpoint === electron) electron = null;
      };
      const navigate = (_event: unknown, _url: unknown, inPlace: unknown, mainFrame: unknown) => {
        if (mainFrame && !inPlace) clear();
      };
      current.once('destroyed', clear);
      current.once('render-process-gone', clear);
      current.on('did-start-navigation', navigate);
    } else electron?.request(action, id, value);
  });

  function invoke(
    key: string,
    group: string,
    method: string,
    args: unknown[],
  ): Promise<unknown> | { ok: false; error: string } {
    const windows = owners.get(key);
    const endpoint = windows ? [...windows].at(-1) : undefined;
    if (!endpoint || endpoint.closed) return { ok: false, error: '此会话未连接桌面窗口' };
    return new Promise<unknown>((resolve) => {
      const id = ++sequence;
      const finish = (result: unknown): void => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(result);
      };
      const timer = setTimeout(
        () => finish({ ok: false, error: '等待桌面操作超时' }),
        group === 'game' ? 600000 : 120000,
      );
      timer.unref();
      pending.set(id, { key, endpoint, finish });
      try {
        endpoint.send({ id, key, group, method, args });
      } catch (error) {
        finish({ ok: false, error: (error as { message: unknown }).message });
      }
    });
  }
  return {
    connect,
    decorate(agent: AgentLike, session: SessionLike): void {
      if (session.profile !== 'default') return;
      const key = session.key;
      const gui = agent.host.gui;
      Object.defineProperty(agent, '_fromWeb', {
        configurable: true,
        get: () => !owners.has(key),
      });
      for (const group of ['canvas', 'spreadsheet'] as const) {
        for (const method of Object.keys(gui[group])) {
          const fallback = gui[group][method];
          gui[group][method] = (...args) =>
            owners.has(key) ? invoke(key, group, method, args) : fallback(...args);
        }
      }
      gui.showGameInvitation = (game, message, count) =>
        invoke(key, 'game', 'invite', [game, message, count]);
      gui.describeAppearance = () => invoke(key, 'appearance', 'describe', []);
    },
    event(event: SessionEvent): void {
      if (event.type === 'session-closed' && typeof event.key === 'string')
        owners.delete(event.key);
      if (
        event.type === 'session-closed' ||
        (event.type === 'status' && event.status === 'interrupted')
      )
        cancel(event.key);
    },
  };
}

export = desktopTools;
