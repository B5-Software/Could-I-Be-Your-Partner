/* SPDX-License-Identifier: GPL-3.0-or-later */
// Unified frontend capability gating + backend engine switcher for Electron V1/V2 & WebUI.

export interface BackendCapabilitiesState {
  backendEngine: 'node' | 'rust';
  availableEngines: { node: boolean; rust: boolean; rustPath?: string };
  features: Record<string, boolean>;
}

// Exact 1:1 parity with V3 (`native/gui-v3/src/ui/settings.rs:category_gated`)
const GATED_SETTINGS_TABS: Array<{ tab: string; feature: string; fallbackLabel: string }> = [
  { tab: 'decision', feature: 'superAgent', fallbackLabel: 'System One' },
  { tab: 'artifacts', feature: 'office', fallbackLabel: 'Artifacts' },
  { tab: 'image', feature: 'office', fallbackLabel: 'Image Generation' },
  { tab: 'usage', feature: 'quant', fallbackLabel: 'Usage' },
  { tab: 'budget', feature: 'quant', fallbackLabel: 'Budget' },
  { tab: 'wallet', feature: 'wallet', fallbackLabel: 'Wallet' },
  { tab: 'voice', feature: 'voice', fallbackLabel: 'Voice' },
  { tab: 'notifications', feature: 'vm', fallbackLabel: 'Notifications' },
  { tab: 'email', feature: 'email', fallbackLabel: 'Email' },
  { tab: 'fedikitten', feature: 'email', fallbackLabel: 'FediKitten' },
  { tab: 'cibypim', feature: 'email', fallbackLabel: 'CIBYP-IM' },
  { tab: 'playwright', feature: 'browserControl', fallbackLabel: 'Playwright' },
  { tab: 'automation', feature: 'automation', fallbackLabel: 'Automation' },
  { tab: 'plugins', feature: 'dsPlugins', fallbackLabel: 'Plugins' },
  { tab: 'network-privacy', feature: 'browserControl', fallbackLabel: 'Network Privacy' },
  { tab: 'entropy', feature: 'vm', fallbackLabel: 'Entropy' },
  { tab: 'firmware', feature: 'vm', fallbackLabel: 'Micro Firmware' },
  { tab: 'environment', feature: 'vm', fallbackLabel: 'Environment' },
];

// Exact 1:1 parity with V3 (`native/gui-v3/src/ui/mod.rs` Page::SuperAgent/Quant/Automation)
const GATED_PAGES: Array<{
  page: string;
  sectionId: string;
  feature: string;
  fallbackLabel: string;
}> = [
  {
    page: 'superagent',
    sectionId: 'page-superagent',
    feature: 'superAgent',
    fallbackLabel: 'SuperAgent',
  },
  { page: 'quant', sectionId: 'page-quant', feature: 'quant', fallbackLabel: 'Quant' },
  {
    page: 'automation',
    sectionId: 'page-automation',
    feature: 'automation',
    fallbackLabel: 'Automation',
  },
];

// Optional action buttons that do not own a dedicated page/panel
const GATED_ACTION_SELECTORS: Array<{ selector: string; feature: string; label: string }> = [
  { selector: '#btn-cad, [data-tool="cad"]', feature: 'cad', label: 'CAD' },
  { selector: '#btn-pcb, [data-tool="pcb"]', feature: 'pcb', label: 'PCB' },
  { selector: '#btn-games, [data-tool="games"]', feature: 'games', label: 'Games' },
];

function translate(key: string, params?: Record<string, string>): string {
  const fn = (window as unknown as { t?: (k: string, p?: Record<string, string>) => string }).t;
  if (typeof fn === 'function') return fn(key, params);
  return key;
}

function notify(msg: string, level: 'info' | 'warn' | 'error' = 'info'): void {
  const fn = (window as unknown as { showToast?: (m: string, t?: string) => void }).showToast;
  if (typeof fn === 'function') {
    fn(msg, level);
    return;
  }
  console.info('[backend-gating]', msg);
}

export function installBackendGating(): void {
  const win = window as unknown as Record<string, unknown>;
  if (win.__cibypBackendGatingInstalled) return;
  win.__cibypBackendGatingInstalled = true;

  let state: BackendCapabilitiesState = {
    backendEngine: 'node',
    availableEngines: { node: true, rust: false },
    features: {},
  };

  function isSupported(feature: string): boolean {
    if (!feature) return true;
    if (Object.prototype.hasOwnProperty.call(state.features, feature)) {
      return state.features[feature] !== false;
    }
    return true;
  }

  let switchingInFlight = false;

  async function switchEngine(engine: 'node' | 'rust', force = false): Promise<unknown> {
    if (switchingInFlight && !force) {
      return { ok: true, switching: true, alreadySwitching: true, engine };
    }
    const api = (
      window as unknown as {
        api?: { backendRequest?: (m: string, ...a: unknown[]) => Promise<Record<string, unknown>> };
      }
    ).api;
    if (!api?.backendRequest) return { ok: false, error: 'Backend API unavailable' };
    switchingInFlight = true;
    const sel = document.getElementById(
      'setting-runtime-backend-engine',
    ) as HTMLSelectElement | null;
    if (sel) sel.disabled = true;
    notify(translate('backend.engine.switching', { engine: engine.toUpperCase() }), 'info');
    try {
      const res = await api.backendRequest('backend:switchEngine', { engine, force });
      if (res && res.ok === false) {
        if (res.code === 'RESOURCE_BUSY' && !force) {
          const ok = window.confirm(String(res.error || translate('backend.engine.busyPrompt')));
          if (ok) {
            switchingInFlight = false;
            return switchEngine(engine, true);
          }
        } else {
          notify(String(res.error || translate('backend.engine.rustMissing')), 'error');
        }
        switchingInFlight = false;
        if (sel) sel.disabled = false;
        syncSelector();
        return res;
      }
      // Release lock after a safety window in case reconnect event was missed.
      setTimeout(() => {
        switchingInFlight = false;
        if (sel) sel.disabled = false;
      }, 15000);
      return res;
    } catch (err) {
      switchingInFlight = false;
      if (sel) sel.disabled = false;
      notify(String((err as Error)?.message || err), 'error');
      syncSelector();
      return { ok: false, error: String(err) };
    }
  }

  function syncSelector(): void {
    const sel = document.getElementById(
      'setting-runtime-backend-engine',
    ) as HTMLSelectElement | null;
    if (sel) {
      sel.value = state.backendEngine;
      const rustOpt = sel.querySelector('option[value="rust"]') as HTMLOptionElement | null;
      if (rustOpt) {
        rustOpt.disabled = !state.availableEngines.rust && state.backendEngine !== 'rust';
      }
    }
    const badge = document.getElementById('backend-engine-status-badge');
    if (badge) {
      badge.textContent =
        state.backendEngine === 'rust'
          ? translate('backend.engine.rust')
          : translate('backend.engine.node');
      badge.dataset.engine = state.backendEngine;
    }
  }

  function readElementLabel(el: HTMLElement | null, fallback: string): string {
    if (!el) return fallback;
    const span = el.querySelector<HTMLElement>('span:not(.backend-gate-lock)');
    const text = (span?.textContent || el.textContent || '').trim();
    return text || fallback;
  }

  function ensureLockIcon(el: HTMLElement, gated: boolean): void {
    const existing = el.querySelector<HTMLElement>(':scope > .backend-gate-lock');
    if (gated) {
      if (!existing) {
        const lock = document.createElement('i');
        lock.className = 'fa-solid fa-lock backend-gate-lock';
        lock.setAttribute('aria-hidden', 'true');
        el.appendChild(lock);
      }
    } else if (existing) {
      existing.remove();
    }
  }

  function ensureGatedOverlay(container: HTMLElement | null, gated: boolean, label: string): void {
    if (!container) return;
    const existing = container.querySelector<HTMLElement>(':scope > .backend-gated-overlay');
    if (!gated) {
      container.classList.remove('backend-panel-gated');
      existing?.remove();
      return;
    }
    container.classList.add('backend-panel-gated');
    const titleText = translate('backend.engine.unavailableTitle');
    const bodyText = translate('backend.engine.unavailableBody', { feature: label });
    const btnText = translate('backend.engine.switchToNode');

    let overlay = existing;
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.className = 'backend-gated-overlay';
      const card = document.createElement('div');
      card.className = 'backend-gated-card';
      const icon = document.createElement('i');
      icon.className = 'fa-solid fa-shield-halved backend-gated-icon';
      icon.setAttribute('aria-hidden', 'true');
      const title = document.createElement('h3');
      title.className = 'backend-gated-title';
      const body = document.createElement('p');
      body.className = 'backend-gated-body';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-primary backend-gated-switch-btn';
      btn.addEventListener('click', () => {
        void switchEngine('node', false);
      });
      card.append(icon, title, body, btn);
      overlay.appendChild(card);
      container.appendChild(overlay);
    }
    const titleEl = overlay.querySelector<HTMLElement>('.backend-gated-title');
    const bodyEl = overlay.querySelector<HTMLElement>('.backend-gated-body');
    const btnEl = overlay.querySelector<HTMLButtonElement>('.backend-gated-switch-btn');
    if (titleEl) titleEl.textContent = titleText;
    if (bodyEl) bodyEl.textContent = bodyText;
    if (btnEl) {
      btnEl.textContent = btnText;
      btnEl.disabled = switchingInFlight;
    }
  }

  function applyDomGating(): void {
    const isRust = state.backendEngine === 'rust';
    document.documentElement.dataset.backendEngine = state.backendEngine;

    // 1. Settings rail tabs + panels (1:1 parity with V3 settings.rs)
    for (const rule of GATED_SETTINGS_TABS) {
      const gated = isRust && !isSupported(rule.feature);
      const tabBtn = document.querySelector<HTMLElement>(`.settings-tab[data-tab="${rule.tab}"]`);
      const panel = document.querySelector<HTMLElement>(`.settings-panel[data-tab="${rule.tab}"]`);
      const label = readElementLabel(tabBtn, rule.fallbackLabel);
      if (tabBtn) {
        tabBtn.classList.toggle('backend-feature-gated', gated);
        ensureLockIcon(tabBtn, gated);
        if (gated) {
          tabBtn.dataset.gatedFeature = label;
          tabBtn.title = translate('backend.engine.unavailableBody', { feature: label });
        } else {
          tabBtn.removeAttribute('data-gated-feature');
          tabBtn.removeAttribute('title');
        }
      }
      ensureGatedOverlay(panel, gated, label);
    }

    // 2. Top-level sidebar nav items + page sections (1:1 parity with V3 mod.rs)
    for (const rule of GATED_PAGES) {
      const gated = isRust && !isSupported(rule.feature);
      const navBtn = document.querySelector<HTMLElement>(`.nav-item[data-page="${rule.page}"]`);
      const section = document.getElementById(rule.sectionId);
      const label = readElementLabel(navBtn, rule.fallbackLabel);
      if (navBtn) {
        navBtn.classList.toggle('backend-feature-gated', gated);
        ensureLockIcon(navBtn, gated);
        if (gated) {
          navBtn.dataset.gatedFeature = label;
          if (!navBtn.dataset.origTitle) navBtn.dataset.origTitle = navBtn.title || '';
          navBtn.title = translate('backend.engine.unavailableBody', { feature: label });
        } else {
          navBtn.removeAttribute('data-gated-feature');
          if (navBtn.dataset.origTitle !== undefined) {
            navBtn.title = navBtn.dataset.origTitle;
            delete navBtn.dataset.origTitle;
          }
        }
      }
      ensureGatedOverlay(section, gated, label);
    }

    // 3. Standalone action buttons (CAD / PCB / Games) without dedicated pages
    for (const rule of GATED_ACTION_SELECTORS) {
      const gated = isRust && !isSupported(rule.feature);
      document.querySelectorAll<HTMLElement>(rule.selector).forEach((el) => {
        el.classList.toggle('backend-feature-gated', gated);
        el.classList.toggle('backend-action-gated', gated);
        if (gated) {
          el.dataset.gatedFeature = rule.label;
          el.setAttribute('aria-disabled', 'true');
          el.title = translate('backend.engine.unavailableBody', { feature: rule.label });
        } else {
          el.removeAttribute('data-gated-feature');
          el.removeAttribute('aria-disabled');
        }
      });
    }

    syncSelector();
  }

  document.addEventListener(
    'click',
    (ev) => {
      // Only intercept standalone action buttons; tabs and nav items open their
      // page/panel normally and show the V3-style centered upgrade card inline.
      const target = (ev.target as HTMLElement | null)?.closest?.(
        '.backend-action-gated',
      ) as HTMLElement | null;
      if (!target) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      const feat = target.dataset.gatedFeature || 'Feature';
      const msg =
        translate('backend.engine.unavailableTitle') +
        '\n\n' +
        translate('backend.engine.unavailableBody', { feature: feat }) +
        '\n\n' +
        translate('backend.engine.switchToNode') +
        '?';
      if (window.confirm(msg)) {
        void switchEngine('node', false);
      }
    },
    true,
  );

  function bindSelector(): void {
    const sel = document.getElementById(
      'setting-runtime-backend-engine',
    ) as HTMLSelectElement | null;
    if (!sel || sel.dataset.boundEngineSwitcher === '1') return;
    sel.dataset.boundEngineSwitcher = '1';
    sel.addEventListener('change', () => {
      const next = sel.value === 'rust' ? 'rust' : 'node';
      if (next !== state.backendEngine) {
        void switchEngine(next, false);
      }
    });
  }

  async function refresh(): Promise<void> {
    const api = (
      window as unknown as {
        api?: {
          backendRequest?: (m: string, ...a: unknown[]) => Promise<BackendCapabilitiesState>;
        };
      }
    ).api;
    if (!api?.backendRequest) return;
    try {
      const next = await api.backendRequest('backend:capabilities');
      if (next && typeof next === 'object') {
        state = {
          backendEngine: next.backendEngine === 'rust' ? 'rust' : 'node',
          availableEngines: next.availableEngines || { node: true, rust: false },
          features: next.features || {},
        };
        applyDomGating();
      }
    } catch {
      /* ignore transient disconnects during switch */
    }
  }

  win.CibypBackendGating = {
    getState: () => state,
    isSupported,
    switchEngine,
    applyDomGating,
    refresh,
  };

  const boot = () => {
    bindSelector();
    void refresh();
    window.addEventListener('languagechange', () => queueMicrotask(() => applyDomGating()));
    window.addEventListener('cibyp:page-changed', () => {
      applyDomGating();
      queueMicrotask(() => applyDomGating());
    });
    window.addEventListener('cibyp:appearance-changed', () =>
      queueMicrotask(() => applyDomGating()),
    );
    const api = (window as unknown as { api?: { onBackendReconnected?: (cb: () => void) => void } })
      .api;
    api?.onBackendReconnected?.(() => {
      switchingInFlight = false;
      const sel = document.getElementById(
        'setting-runtime-backend-engine',
      ) as HTMLSelectElement | null;
      if (sel) sel.disabled = false;
      void refresh().then(() => {
        window.dispatchEvent(new CustomEvent('cibyp:backend-reconnected', { detail: state }));
        notify(
          translate('backend.engine.switched', { engine: state.backendEngine.toUpperCase() }),
          'info',
        );
      });
    });
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}
