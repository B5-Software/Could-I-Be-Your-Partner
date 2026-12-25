/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const path = require('node:path') as typeof import('node:path');
const { rendererPath } = require('../../shared/repo-paths') as {
  rendererPath: (...segments: string[]) => string;
};
interface OverlayWebContents {
  setWindowOpenHandler(handler: (details: unknown) => { action: string }): void;
  on(
    event: 'will-navigate' | 'will-attach-webview',
    listener: (event: { preventDefault(): void }) => void,
  ): unknown;
  loadFile(file: string): Promise<void>;
  executeJavaScript(code: string): Promise<unknown>;
  isDestroyed(): boolean;
  close(): void;
}
interface OverlayView {
  webContents: OverlayWebContents;
  setBackgroundColor(color: string): void;
  setBounds(bounds: Rect): void;
  setVisible(visible: boolean): void;
}
interface OverlayParent {
  isDestroyed(): boolean;
  contentView: {
    addChildView(view: OverlayView): void;
    removeChildView(view: OverlayView): void;
    children: OverlayView[];
  };
  once(event: 'closed', listener: () => void): unknown;
  removeListener(event: 'closed', listener: () => void): unknown;
  getContentSize(): [number, number];
}
interface Bounds {
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
  [key: string]: unknown;
}
interface ClipBounds {
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
  [key: string]: unknown;
}
interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface OverlaySnapshot {
  html?: unknown;
  bounds?: Bounds;
  offset?: { x?: unknown; y?: unknown };
  [key: string]: unknown;
}
interface OverlayViewConstructor {
  new (options: {
    webPreferences: {
      sandbox: boolean;
      contextIsolation: boolean;
      nodeIntegration: boolean;
      backgroundThrottling: boolean;
      partition: string;
    };
  }): OverlayView;
}
const { WebContentsView } = require('electron') as { WebContentsView: OverlayViewConstructor };

// Host DOM cannot paint above an embedded native view. Mirror only the small,
// non-interactive hover card in a sandboxed view above the live workbench.
class CodeOSSOverlay {
  declare getMainWindow: () => OverlayParent | null | undefined;
  declare revision: number;
  declare view?: OverlayView | null;
  declare parent?: OverlayParent | null;
  declare loading?: Promise<OverlayView> | null;
  declare onParentClosed?: () => void;
  constructor(getMainWindow: () => OverlayParent | null | undefined) {
    this.getMainWindow = getMainWindow;
    this.revision = 0;
  }

  async ensureView(bounds: Rect): Promise<OverlayView> {
    if (this.loading) return this.loading;
    const parent = this.getMainWindow();
    if (!parent || parent.isDestroyed()) throw new Error('CIBYP window is unavailable');
    const view = new WebContentsView({
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        partition: 'cibyp-codeoss-overlay',
      },
    });
    this.view = view;
    this.parent = parent;
    view.setBackgroundColor('#00000000');
    view.setBounds(bounds);
    // Attach the transparent surface before loading. Loading a hidden native
    // view can leave Chromium without a display surface for its first card.
    // A dismissed snapshot hides it immediately, including during loading.
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', (event) => event.preventDefault());
    view.webContents.on('will-attach-webview', (event) => event.preventDefault());
    parent.contentView.addChildView(view);
    parent.once('closed', (this.onParentClosed = () => this.destroy()));
    this.loading = view.webContents
      .loadFile(rendererPath('pages', 'codeoss-overlay.html'))
      .then(() => view);
    return this.loading;
  }

  // Source-compatible signature: update(snapshot, clipBounds = null)
  update(snapshot: OverlaySnapshot | null | undefined, clipBounds: ClipBounds | null = null): void {
    const revision = ++this.revision;
    const parent = this.getMainWindow();
    if (!snapshot || !parent || parent.isDestroyed()) {
      this.view?.setVisible(false);
      return;
    }
    if (typeof snapshot.html !== 'string' || JSON.stringify(snapshot).length > 128 * 1024) {
      this.view?.setVisible(false);
      return;
    }
    const [width, height] = parent.getContentSize();
    const bounds = snapshot.bounds || {};
    const clipLeft = clipBounds ? Math.max(0, Math.round(Number(clipBounds.x) || 0)) : 0;
    const clipTop = clipBounds ? Math.max(0, Math.round(Number(clipBounds.y) || 0)) : 0;
    const clipRight = clipBounds
      ? Math.min(width, clipLeft + Math.max(0, Math.round(Number(clipBounds.width) || 0)))
      : width;
    const clipBottom = clipBounds
      ? Math.min(height, clipTop + Math.max(0, Math.round(Number(clipBounds.height) || 0)))
      : height;
    const rawX = Math.round(Number(bounds.x) || 0);
    const rawY = Math.round(Number(bounds.y) || 0);
    const rawRight = rawX + Math.max(0, Math.round(Number(bounds.width) || 0));
    const rawBottom = rawY + Math.max(0, Math.round(Number(bounds.height) || 0));
    const x = Math.max(clipLeft, Math.min(clipRight, rawX));
    const y = Math.max(clipTop, Math.min(clipBottom, rawY));
    const right = Math.max(x, Math.min(clipRight, rawRight));
    const bottom = Math.max(y, Math.min(clipBottom, rawBottom));
    const rect = {
      x,
      y,
      width: right - x,
      height: bottom - y,
    };
    if (!rect.width || !rect.height) {
      this.view?.setVisible(false);
      return;
    }
    const adjustedSnapshot =
      x === rawX && y === rawY
        ? snapshot
        : {
            ...snapshot,
            offset: {
              x: (Number(snapshot.offset?.x) || 0) + (rawX - x),
              y: (Number(snapshot.offset?.y) || 0) + (rawY - y),
            },
          };
    void this.ensureView(rect)
      .then(async (view) => {
        if (revision !== this.revision || view.webContents.isDestroyed()) return;
        await view.webContents.executeJavaScript(
          `window.renderCodeOSSOverlay(${JSON.stringify(adjustedSnapshot)})`,
        );
        // A pending paint must never resurrect a dismissed card or a closed IDE.
        if (revision !== this.revision || parent.isDestroyed()) return;
        view.setBounds(rect);
        // Reattaching an already topmost view can detach its Chromium surface.
        if (parent.contentView.children.at(-1) !== view) parent.contentView.addChildView(view);
        view.setVisible(true);
      })
      .catch((error) => {
        if (revision !== this.revision) return;
        this.destroy();
        console.warn('[Code-OSS overlay]', (error as { message?: unknown }).message);
      });
  }

  destroy(): void {
    ++this.revision;
    if (this.parent && !this.parent.isDestroyed()) {
      this.parent.removeListener('closed', this.onParentClosed!);
      if (this.view) this.parent.contentView.removeChildView(this.view);
    }
    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close();
    this.view = null;
    this.parent = null;
    this.loading = null;
  }
}

export { CodeOSSOverlay };
