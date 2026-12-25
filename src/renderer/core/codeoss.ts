/* SPDX-License-Identifier: GPL-3.0-or-later */
import { t } from './i18n';
import { LiteCodeEditor } from './lite-editor';

type State = {
  state: string;
  error?: string;
  location?: string;
  version?: string;
  installed?: boolean;
  path?: string;
};
type Workspace = {
  ok: boolean;
  path?: string;
  uri?: string;
  location?: string;
  error?: string;
  cancelled?: boolean;
  webUrl?: string;
  mode?: string;
  installed?: boolean;
};
type Bounds = { x: number; y: number; width: number; height: number };
type HoverCard = {
  html: string;
  bounds: Bounds;
  offset: { x: number; y: number };
  size: { width: number; height: number };
  theme: string;
  variables: Record<string, string>;
  font: string;
};
type API = {
  codeOSSOpen(directory?: string | null): Promise<Workspace>;
  codeOSSLayout(layout: {
    visible: boolean;
    bounds: Bounds;
    overlay?: HoverCard | null;
    interactionRevision?: number;
    immersive?: boolean;
  }): Promise<unknown>;
  codeOSSCommand(command: string): Promise<unknown>;
  onCodeOSSState(callback: (state: State) => void): () => void;
  onCodeOSSInteraction(callback: (event: { revision: number }) => void): () => void;
};

export class CodeOSSController {
  private frame = 0;
  private ready = false;
  private opening: Promise<Workspace> | null = null;
  private lastLayout = '';
  private interactionRevision = 0;
  private webFrame: HTMLIFrameElement | null = null;
  private immersive = localStorage.getItem('cibyp-code-immersive') === 'true';
  private liteEditor: LiteCodeEditor;
  private lastWorkspacePath = '';
  constructor(
    private api: API & Record<string, any>,
    private viewport: HTMLElement,
    private status: HTMLElement,
  ) {
    this.liteEditor = new LiteCodeEditor(api as any, viewport, {
      onUpgradeCodeOSS: () => {
        void this.open(this.lastWorkspacePath || null);
      },
    });
    document.getElementById('btn-code-immersive')?.addEventListener('click', () => {
      this.immersive = !this.immersive;
      localStorage.setItem('cibyp-code-immersive', String(this.immersive));
      if (
        this.immersive &&
        document.getElementById('code-agent-panel')?.classList.contains('collapsed')
      )
        document.getElementById('btn-code-agent')?.click();
      this.scheduleLayout();
    });
    api.onCodeOSSInteraction((event) => {
      this.interactionRevision = event.revision;
      document.body.classList.add('codeoss-interacting');
      this.scheduleLayout();
    });
    document.addEventListener(
      'pointermove',
      (event) => {
        const target = event.target;
        if (
          target instanceof Element &&
          target.closest('.session-tab, .context-indicator') &&
          document.body.classList.contains('codeoss-interacting')
        ) {
          document.body.classList.remove('codeoss-interacting');
          this.scheduleLayout();
        }
      },
      true,
    );
    api.onCodeOSSState((state) => {
      if (state.state === 'lite') {
        this.ready = false;
        this.viewport.dataset.state = 'lite';
        this.status.textContent = t('core.codeoss.aabdc5ec', { p0: state.location === 'vm' ? 'VM' : t('core.codeoss.localHost') });
        void this.liteEditor.activate(
          state.path || this.lastWorkspacePath,
          state.location || 'host',
        );
        this.scheduleLayout();
        return;
      }
      if (state.state === 'installed') {
        this.liteEditor.setCodeOSSReady(true);
        return;
      }
      this.ready = state.state === 'ready';
      if (this.ready) {
        this.liteEditor.deactivate();
      }
      this.status.textContent =
        state.error ||
        (this.ready
          ? `${state.location === 'vm' ? 'VM' : t('ui.frontend.host')} · Code-OSS ${state.version || ''}`
          : state.state === 'closed'
            ? t('core.codeoss.0eae4688')
            : t('html.index.27854408'));
      this.viewport.dataset.state = state.state;
      this.scheduleLayout();
    });
    new ResizeObserver(() => this.scheduleLayout()).observe(viewport);
    new MutationObserver(() => this.scheduleLayout()).observe(document.documentElement, {
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'hidden', 'style', 'aria-hidden', 'data-theme'],
      childList: true,
      characterData: true,
    });
    window.addEventListener('resize', () => this.scheduleLayout());
    // CSS :hover tooltips change visibility without a DOM mutation.
    for (const event of ['pointerover', 'pointerout', 'focusin', 'focusout', 'scroll']) {
      document.addEventListener(event, () => this.scheduleLayout(), true);
    }
    document.addEventListener('visibilitychange', () => this.scheduleLayout());
    window.addEventListener('beforeunload', () => {
      void api.codeOSSLayout({ visible: false, bounds: { x: 0, y: 0, width: 0, height: 0 } });
    });
  }
  async open(directory?: string | null): Promise<Workspace> {
    if (this.opening) await this.opening;
    this.status.textContent = t('core.codeoss.bc794723');
    const operation = this.api.codeOSSOpen(directory);
    this.opening = operation;
    try {
      const result = await operation;
      if (result.ok && result.path) {
        this.lastWorkspacePath = result.path;
      }
      if (result.ok && result.mode === 'lite') {
        this.ready = false;
        this.viewport.dataset.state = 'lite';
        this.status.textContent = t('core.codeoss.aabdc5ec', { p0: result.location === 'vm' ? 'VM' : t('core.codeoss.localHost') });
        await this.liteEditor.activate(result.path || '', result.location || 'host');
        return result;
      }
      if (result.ok && result.webUrl) {
        this.liteEditor.deactivate();
        if (!this.webFrame) {
          this.webFrame = document.createElement('iframe');
          this.webFrame.title = 'CIBYP Code-OSS';
          Object.assign(this.webFrame.style, {
            position: 'absolute',
            inset: '0',
            width: '100%',
            height: '100%',
            border: '0',
            zIndex: '1',
          });
          this.viewport.append(this.webFrame);
        }
        this.webFrame.src = result.webUrl;
        this.ready = true;
        this.viewport.dataset.state = 'ready';
      }
      if (!result.ok && !result.cancelled) {
        this.status.textContent = result.error || t('core.codeoss.c695afc5');
        this.viewport.dataset.state = 'error';
      }
      return result;
    } finally {
      if (this.opening === operation) this.opening = null;
      this.scheduleLayout();
    }
  }
  scheduleLayout(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.layout();
    });
  }
  private layout(): void {
    const immersive = this.immersive && this.viewport.getClientRects().length > 0;
    if (document.body.classList.contains('code-immersive') !== immersive)
      document.body.classList.toggle('code-immersive', immersive);
    const button = document.getElementById('btn-code-immersive');
    if (button) {
      const text = immersive ? t('core.codeoss.2a764a25') : t('v3.ui.ac7e64a8');
      if (button.textContent !== text) button.textContent = text;
      if (button.getAttribute('aria-pressed') !== String(immersive))
        button.setAttribute('aria-pressed', String(immersive));
    }
    const bounds = this.viewport.getBoundingClientRect();
    const visibleModal = [
      ...document.querySelectorAll<HTMLElement>(
        '.modal-overlay, .modal, [role="dialog"], .dock-panel, .app-update-notice, .v2-sidebar-backdrop',
      ),
    ].some(
      (element) =>
        !element.classList.contains('hidden') &&
        element.getAttribute('aria-hidden') !== 'true' &&
        element.getClientRects().length > 0,
    );
    const visible =
      this.ready && this.viewport.getClientRects().length > 0 && !document.hidden && !visibleModal;
    const layout = {
      visible,
      bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
      overlay: visible ? this.hoverCard(bounds) : null,
      interactionRevision: this.interactionRevision,
      immersive,
    };
    const key = JSON.stringify(layout);
    if (this.webFrame) {
      this.webFrame.contentWindow?.postMessage(
        { type: 'cibyp-workbench-layout', immersive },
        new URL(this.webFrame.src).origin,
      );
      return;
    }
    if (key === this.lastLayout) return;
    this.lastLayout = key;
    void this.api.codeOSSLayout(layout).catch((error) => {
      if (this.lastLayout === key) this.lastLayout = '';
      console.warn('[Code-OSS layout]', error);
    });
  }
  private hoverCard(viewport: DOMRect): HoverCard | null {
    if (document.body.classList.contains('codeoss-interacting')) return null;
    // Match the exact integer bounds CodeOSSService applies to its native WebContentsView so the
    // overlay and host DOM meet seamlessly with 0px gap and 0px double-composited shadow overlap.
    const viewLeft = Math.round(viewport.x);
    const viewTop = Math.round(viewport.y);
    const viewRight = viewLeft + Math.round(viewport.width);
    const viewBottom = viewTop + Math.round(viewport.height);
    // Include full box-shadow bleed (0 12px 36px) so drop shadows are never sliced at card edges.
    const shadowPad = { left: 56, top: 40, right: 56, bottom: 64 };
    const card = [
      ...document.querySelectorAll<HTMLElement>('.session-tab-popover, .context-tooltip'),
    ].find((element) => {
      if (!element.getClientRects().length) return false;
      const rect = element.getBoundingClientRect();
      return (
        rect.right + shadowPad.right > viewLeft &&
        rect.left - shadowPad.left < viewRight &&
        rect.bottom + shadowPad.bottom > viewTop &&
        rect.top - shadowPad.top < viewBottom
      );
    });
    if (!card) return null;
    const rect = card.getBoundingClientRect();
    // Keep the native overlay strictly inside the IDE rect: covering the hovered tab above would
    // trigger mouseleave, while extending past viewRight would double-composite the drop shadow.
    const x = Math.max(viewLeft, Math.floor(rect.left - shadowPad.left));
    const y = Math.max(viewTop, Math.floor(rect.top - shadowPad.top));
    const right = Math.min(viewRight, Math.ceil(rect.right + shadowPad.right));
    const bottom = Math.min(viewBottom, Math.ceil(rect.bottom + shadowPad.bottom));
    if (right <= x || bottom <= y) return null;
    const root = getComputedStyle(document.documentElement);
    const variables: Record<string, string> = {};
    for (const name of root) {
      if (name.startsWith('--')) variables[name] = root.getPropertyValue(name);
    }
    return {
      html: card.outerHTML,
      bounds: {
        x,
        y,
        width: right - x,
        height: bottom - y,
      },
      offset: { x: rect.left - x, y: rect.top - y },
      size: { width: rect.width, height: rect.height },
      theme: document.documentElement.dataset.theme || 'light',
      variables,
      font: getComputedStyle(document.body).font,
    };
  }
  getLiteEditor(): LiteCodeEditor {
    return this.liteEditor;
  }
  isLiteMode(): boolean {
    return this.liteEditor.isActive();
  }
  async refreshOpenFiles(): Promise<void> {
    if (this.liteEditor.isActive()) {
      await this.liteEditor.refreshOpenTabsFromDisk();
    }
  }
  command(command: string): Promise<unknown> {
    if (this.liteEditor.isActive()) {
      if (command === 'workbench.action.terminal.toggleTerminal') {
        const termBtn = document.getElementById('btn-open-terminal');
        if (termBtn) termBtn.click();
        else if (typeof (window as any).openTerminalModal === 'function')
          (window as any).openTerminalModal();
        return Promise.resolve({ ok: true, handled: 'lite-terminal' });
      }
      if (command === 'workbench.view.scm') {
        (window as any).showToast?.(
          t('core.codeoss.395c0a30'),
          'info',
          3600,
        );
        return Promise.resolve({ ok: true, handled: 'lite-scm-hint' });
      }
      if (command === 'workbench.view.extensions') {
        (window as any).showToast?.(
          t('core.codeoss.b236365f'),
          'info',
          3600,
        );
        return Promise.resolve({ ok: true, handled: 'lite-ext-hint' });
      }
    }
    return this.api.codeOSSCommand(command);
  }
}
