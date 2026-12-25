/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const path: typeof import('node:path') = require('node:path');
const { fileURLToPath } = require('node:url') as { fileURLToPath(url: URL | string): string };

interface WindowSecurityOptions {
  pagesDirectory: string;
  pageNames: readonly string[];
  preloadDirectory: string;
  platform?: string;
}

interface SenderFrameLike {
  url: string;
}

interface SenderLike {
  mainFrame?: unknown;
  isDestroyed(): boolean;
}

interface SenderEventLike {
  senderFrame?: SenderFrameLike | null;
  sender: SenderLike;
}

interface WebPreferencesLike {
  preload?: unknown;
}

interface WebContentsLike {
  getLastWebPreferences(): WebPreferencesLike | null | undefined;
  setWindowOpenHandler(handler: () => { action: string }): unknown;
  on(
    event: 'will-navigate',
    listener: (event: { preventDefault(): unknown }, url: string) => void,
  ): unknown;
  on(
    event: 'will-attach-webview',
    listener: (event: { preventDefault(): unknown }) => void,
  ): unknown;
}

function createWindowSecurity({
  pagesDirectory,
  pageNames,
  preloadDirectory,
  platform = process.platform,
}: WindowSecurityOptions) {
  const normalize = (file: string): string =>
    platform === 'win32' ? path.resolve(file).toLowerCase() : path.resolve(file);
  const trustedPages = new Set(pageNames.map((name) => normalize(path.join(pagesDirectory, name))));
  function isTrustedUrl(value: string): boolean {
    try {
      const url = new URL(value);
      return url.protocol === 'file:' && trustedPages.has(normalize(fileURLToPath(url)));
    } catch {
      return false;
    }
  }
  function validateSender(event: SenderEventLike): boolean {
    try {
      const frame = event.senderFrame;
      return (
        !!frame &&
        !event.sender.isDestroyed() &&
        frame === event.sender.mainFrame &&
        isTrustedUrl(frame.url)
      );
    } catch {
      return false;
    }
  }
  function protectWebContents(contents: WebContentsLike): void {
    const preload = contents.getLastWebPreferences()?.preload;
    if (typeof preload !== 'string' || !preload) return;
    const relative = path.relative(preloadDirectory, preload);
    if (relative.startsWith('..') || path.isAbsolute(relative)) return;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event, url) => {
      if (!isTrustedUrl(url)) event.preventDefault();
    });
    contents.on('will-attach-webview', (event) => event.preventDefault());
  }
  return { isTrustedUrl, validateSender, protectWebContents };
}

export { createWindowSecurity };
