/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Electron and Rust windows can share one backend. Each connection owns only
// the sessions it attached and may answer only calls addressed to that window.
module.exports = function desktopTools(ipcMain, getWindow) {
  const owners = new Map();
  const pending = new Map();
  let electron;
  let sequence = 0;

  function cancel(key, endpoint) {
    for (const call of pending.values()) {
      if ((!key || key === call.key) && (!endpoint || endpoint === call.endpoint))
        call.finish({ ok: false, error: '桌面工具请求已取消' });
    }
  }
  function connect(send) {
    const endpoint = {
      send,
      closed: false,
      request(action, id, value) {
        if (endpoint.closed) throw Error('Desktop connection closed');
        if (action === 'attach' && typeof id === 'string' && id && id.length <= 512) {
          const windows = owners.get(id) || new Set();
          windows.add(endpoint);
          owners.set(id, windows);
        } else if (action === 'result' && pending.get(id)?.endpoint === endpoint) {
          pending.get(id).finish(value);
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
      const navigate = (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) clear();
      };
      current.once('destroyed', clear);
      current.once('render-process-gone', clear);
      current.on('did-start-navigation', navigate);
    } else electron?.request(action, id, value);
  });

  function invoke(key, group, method, args) {
    const endpoint = owners.has(key) && [...owners.get(key)].at(-1);
    if (!endpoint || endpoint.closed)
      return { ok: false, error: '此会话未连接桌面窗口' };
    return new Promise((resolve) => {
      const id = ++sequence;
      const finish = (result) => {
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
        finish({ ok: false, error: error.message });
      }
    });
  }
  return {
    connect,
    decorate(agent, session) {
      if (session.profile !== 'default') return;
      const key = session.key;
      const gui = agent.host.gui;
      Object.defineProperty(agent, '_fromWeb', {
        configurable: true,
        get: () => !owners.has(key),
      });
      for (const group of ['canvas', 'spreadsheet']) {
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
    event(event) {
      if (event.type === 'session-closed') owners.delete(event.key);
      if (
        event.type === 'session-closed' ||
        (event.type === 'status' && event.status === 'interrupted')
      )
        cancel(event.key);
    },
  };
};
