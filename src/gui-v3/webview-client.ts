/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const wire = require('../shared/wire-values') as {
  replacer: (key: string, value: unknown) => unknown;
  reviver: (key: string, value: unknown) => unknown;
};
const TITLEBAR_SELECTOR =
  '.se-titlebar, .ae-titlebar, #cad-titlebar, #pcb-titlebar, header.titlebar, #bar, .sg-titlebar, .ff-titlebar, .uc-titlebar, .idiom-titlebar, .gc-titlebar';
const INTERACTIVE_SELECTOR =
  'button, input, select, textarea, a, .connection-switcher, [role=button], .titlebar-title, .no-drag';

interface WebviewHost {
  postMessage(message: unknown): void;
  addEventListener(type: string, listener: (event: MessageEvent) => void): void;
  removeEventListener(type: string, listener: (event: MessageEvent) => void): void;
}
interface CibypHostWindow extends Window {
  cibypSurface?: string;
  chrome: { webview: WebviewHost };
}
interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
}

// Each Rust window has its own WebView2 document. The host stamps child
// requests with their originating window before they reach the private pipe.
function createClient() {
  const page = (window as unknown as CibypHostWindow).cibypSurface;
  const pending = new Map<string, PendingRequest>();
  const subscribers = new Set<(data: unknown) => void>();
  const webview = (window as unknown as CibypHostWindow).chrome.webview;
  const send = webview.postMessage.bind(webview);
  const generation = crypto.randomUUID();
  let sequence = 0;
  function receive(event: MessageEvent) {
    const data = JSON.parse(event.data, wire.reviver) as {
      id?: string;
      error?: string;
      result?: unknown;
      type?: string;
    };
    if (data.id) {
      const item = pending.get(data.id);
      if (!item) return;
      pending.delete(data.id);
      if (data.error) item.reject(new Error(data.error));
      else item.resolve(data.result);
    } else if (data.type === 'closed') {
      for (const item of pending.values()) item.reject(Error(data.error || 'Connection closed'));
      pending.clear();
      for (const subscriber of subscribers) subscriber({ type: 'connection', connected: false });
    } else {
      for (const subscriber of subscribers) {
        try {
          subscriber(data);
        } catch (error) {
          console.error(error);
        }
      }
    }
  }
  webview.addEventListener('message', receive);
  window.addEventListener(
    'pagehide',
    () => {
      webview.removeEventListener('message', receive);
      for (const item of pending.values()) item.reject(new Error('Window closed'));
      pending.clear();
      subscribers.clear();
    },
    { once: true },
  );
  const client = {
    request(method: string, ...args: unknown[]) {
      const channel = method === 'ipc:invoke' || method === 'ipc:send' ? args[0] : '';
      const native =
        !page &&
        /^window:(?:minimize|maximize|close|isMaximized|diagnostics|drag)$/.test(channel as string);
      const id = generation + '.' + ++sequence;
      return new Promise<unknown>((resolve, reject) => {
        try {
          const data = JSON.stringify({ id, method, args }, wire.replacer);
          pending.set(id, { resolve, reject });
          send(native ? '!' + data : data);
        } catch (error) {
          pending.delete(id);
          reject(error);
        }
      });
    },
    connect() {
      return this.request('desktop:connect');
    },
    onEvent(fn: (data: unknown) => void) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    close() {
      subscribers.clear();
    },
  };
  if (page) {
    const errors: string[] = [];
    window.addEventListener(
      'error',
      (e) => {
        if (errors.length < 12)
          errors.push(String(e.message || (e.target as Element | null)?.tagName || 'load'));
      },
      true,
    );
    window.addEventListener('unhandledrejection', (e) => {
      if (errors.length < 12) errors.push(String(e.reason?.message || e.reason || 'rejection'));
    });
    window.addEventListener(
      'load',
      () => client.request('desktop:loaded', { title: document.title, errors }).catch(() => {}),
      { once: true },
    );
    if (page === 'vm-desktop') window.close = () => client.request('desktop:surface', 'vm:close');
  }
  document.addEventListener('mousedown', (event) => {
    if (event.button || (event.target as Element).closest(INTERACTIVE_SELECTOR)) return;
    if (page) {
      if (!(event.target as Element).closest(TITLEBAR_SELECTOR)) return;
      event.preventDefault();
      if (event.detail === 2 && page !== 'voice-bar' && page !== 'voice-capture') {
        client.request('desktop:surface', 'surface:maximizeToggle').catch(() => {});
      } else {
        client.request('desktop:surface', 'surface:drag').catch(() => {});
      }
      return;
    }
    if (!(event.target as Element).closest('#titlebar')) return;
    event.preventDefault();
    client
      .request('ipc:invoke', event.detail === 2 ? 'window:maximize' : 'window:drag')
      .catch(() => {});
  });
  return client;
}

export = { createClient };
