/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const pages = require('../shared/browser-pages') as typeof import('../shared/browser-pages');

type Publish = (channel: string, payload?: unknown) => void;
interface SurfacePayload {
  id?: string;
  readonly?: unknown;
  aiCount?: string | number;
  category?: string;
  action?: string;
  [key: string]: unknown;
}

function createBrowserSurfaces(publish: Publish) {
  const surfaces = new Map<string, HTMLDialogElement>();
  const surfaceType = Object.keys(pages).find((key) =>
    window.location.pathname.endsWith('/' + pages[key] + '.html'),
  );
  function close(id: string) {
    const dialog = surfaces.get(id);
    if (!dialog) return;
    dialog.close();
    dialog.remove();
    surfaces.delete(id);
  }
  window.addEventListener('message', (event) => {
    if (event.origin !== window.location.origin || event.data?.type !== 'cibyp:close-surface')
      return;
    for (const [id, dialog] of surfaces)
      if (dialog.querySelector<HTMLIFrameElement>('iframe')!.contentWindow === event.source)
        close(id);
  });
  function open(type: string, payload: unknown) {
    if (!pages[type]) return null;
    close(type);
    const query = new URLSearchParams();
    const options = payload as SurfacePayload | null | undefined;
    if (options?.id) query.set('id', options.id);
    if (options?.readonly) query.set('readonly', '1');
    if (typeof payload === 'number') query.set('aiCount', String(payload));
    if (options?.aiCount) query.set('aiCount', String(options.aiCount));
    if (options?.category) query.set('category', options.category);
    const dialog = document.createElement('dialog');
    dialog.className = 'cibyp-browser-surface';
    dialog.style.cssText =
      'padding:0;border:1px solid var(--border-color,#80808044);border-radius:16px;width:min(1280px,calc(100vw - 32px));max-width:none;height:calc(100dvh - 32px);max-height:none;background:var(--bg-primary,#fff);box-shadow:0 24px 80px #0004;overflow:hidden';
    const frame = document.createElement('iframe');
    frame.title = type;
    frame.src = '/src/renderer/pages/' + pages[type] + '.html?' + query;
    frame.style.cssText = 'width:100%;height:100%;border:0;display:block';
    dialog.append(frame);
    document.body.append(dialog);
    surfaces.set(type, dialog);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      frame.contentWindow?.postMessage(
        { type: 'cibyp:request-close', surface: type },
        window.location.origin,
      );
    });
    dialog.showModal();
    return { ok: true };
  }
  window.addEventListener('message', (event) => {
    if (
      event.origin !== window.location.origin ||
      event.source !== window.parent ||
      event.data?.type !== 'cibyp:request-close'
    )
      return;
    if (surfaceType === 'cipypcad' || surfaceType === 'pcbeda')
      publish(surfaceType + ':close-requested');
    else {
      const button = document.querySelector<HTMLElement>(
        '#btn-close, #btn-close-window, [data-action="close"]',
      );
      if (button) button.click();
      else window.parent.postMessage({ type: 'cibyp:close-surface' }, window.location.origin);
    }
  });
  return {
    handles(channel: string) {
      return (
        !!(channel.endsWith(':open') && pages[channel.slice(0, -5)]) ||
        /^(skill-editor|automation-editor|sanguosha|flyingflower|undercover|idiom|guesscharacter|cipypcad|pcbeda):(close|confirmClose|minimize|maximizeToggle|isMaximized)$/.test(
          channel,
        ) ||
        channel === 'vm-files:window'
      );
    },
    invoke(channel: string, payload: unknown) {
      const type = channel.split(':')[0],
        action = channel.split(':')[1];
      if (action === 'open') return open(type, payload);
      if (action === 'isMaximized') return { ok: true, maximized: true };
      if (action === 'minimize' || action === 'maximizeToggle') return { ok: true };
      const closeAction =
        channel === 'vm-files:window'
          ? (payload as SurfacePayload | null | undefined)?.action === 'close'
          : action !== 'confirmClose' || payload === 'close';
      if (closeAction) {
        if (window.parent !== window)
          window.parent.postMessage({ type: 'cibyp:close-surface' }, window.location.origin);
        else close(type);
      }
      return { ok: true };
    },
  };
}

export = { createBrowserSurfaces };
