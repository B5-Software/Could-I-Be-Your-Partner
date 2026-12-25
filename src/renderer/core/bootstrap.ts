/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */

import { t } from './i18n';
/** Bound optional dependency waits; a failure should be visible and diagnosable. */
export async function waitForDependency(ready: () => boolean, timeoutMs = 5000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (!ready()) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(100, remaining)));
  }
  return true;
}

export function reportBootstrapFailure(error: unknown): void {
  console.error('[renderer] Initialization failed:', error);
  const api = (window as unknown as { api?: { rendererFailed?: (message: string) => void } }).api;
  api?.rendererFailed?.(error instanceof Error ? error.message : String(error));
  const notice = document.createElement('div');
  notice.setAttribute('role', 'alert');
  notice.style.cssText =
    'position:fixed;bottom:16px;left:16px;right:16px;padding:16px;background:#8b2020;color:white;z-index:100000';
  notice.textContent = t('core.bootstrap.e8126491');
  document.body.appendChild(notice);
}

let rendererLoggingInstalled = false;

/** Forwards renderer runtime errors, unhandled rejections, and warn/error console output to backend logs. */
export function installRendererErrorLogging(): void {
  if (rendererLoggingInstalled || typeof window === 'undefined') return;
  rendererLoggingInstalled = true;
  let sending = false;
  const source = /^https?:$/i.test(window.location?.protocol || '') ? 'webui' : 'renderer';

  const forward = (
    level: 'warn' | 'error',
    message: string,
    extra?: { stack?: string; url?: string; line?: number },
  ) => {
    if (sending) return;
    const api = (
      window as unknown as {
        api?: { backendRequest?: (method: string, ...args: unknown[]) => Promise<unknown> };
      }
    ).api;
    if (!api?.backendRequest) return;
    sending = true;
    try {
      void api
        .backendRequest('logs:request', 'write', {
          source,
          level,
          message: String(message || '').slice(0, 4000),
          stack: extra?.stack ? String(extra.stack).slice(0, 4000) : '',
          url: extra?.url || '',
          line: extra?.line || 0,
        })
        .catch(() => {});
    } catch {
      /* ignore */
    } finally {
      sending = false;
    }
  };

  window.addEventListener('error', (event) => {
    const err = event.error;
    forward('error', err instanceof Error ? err.message : event.message || 'Window error', {
      stack: err instanceof Error ? err.stack : '',
      url: event.filename || '',
      line: event.lineno || 0,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg =
      reason instanceof Error
        ? reason.message
        : typeof reason === 'string'
          ? reason
          : 'Unhandled promise rejection';
    forward('error', `UnhandledRejection: ${msg}`, {
      stack: reason instanceof Error ? reason.stack : '',
    });
  });

  const formatArgs = (args: unknown[]) =>
    args
      .map((item) => {
        if (item instanceof Error) return item.stack || `${item.name}: ${item.message}`;
        if (typeof item === 'string') return item;
        try {
          return JSON.stringify(item);
        } catch {
          return String(item);
        }
      })
      .join(' ');

  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  console.error = (...args: unknown[]) => {
    origError(...args);
    forward('error', formatArgs(args));
  };
  console.warn = (...args: unknown[]) => {
    origWarn(...args);
    forward('warn', formatArgs(args));
  };
}
