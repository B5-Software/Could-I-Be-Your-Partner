/* SPDX-License-Identifier: GPL-3.0-or-later */
// Unified frontend capability gating + backend engine switcher for Electron V1/V2 & WebUI.

export interface BackendCapabilitiesState {
  backendEngine: 'node' | 'rust';
  availableEngines: { node: boolean; rust: boolean; rustPath?: string };
  features: Record<string, boolean>;
}

const GATED_SELECTORS: Array<{ selector: string; feature: string; label: string }> = [
  { selector: '[data-tab="vm"], [data-settings-tab="vm"]', feature: 'vm', label: 'VM' },
  {
    selector: '[data-tab="playwright"], [data-settings-tab="playwright"]',
    feature: 'browserControl',
    label: 'Playwright',
  },
  {
    selector: '[data-tab="ds-plugins"], [data-tab="plugins"], [data-settings-tab="plugins"]',
    feature: 'dsPlugins',
    label: 'Plugins',
  },
  { selector: '[data-tab="voice"], [data-settings-tab="voice"]', feature: 'voice', label: 'Voice' },
  {
    selector:
      '[data-tab="email"], [data-settings-tab="email"], [data-tab="fedikitten"], [data-settings-tab="fedikitten"], [data-tab="cibypim"], [data-settings-tab="cibypim"]',
    feature: 'email',
    label: 'Email / IM',
  },
  {
    selector: '[data-tab="automation"], [data-settings-tab="automation"]',
    feature: 'automation',
    label: 'Automation',
  },
  {
    selector: '[data-tab="decision"], [data-settings-tab="decision"]',
    feature: 'superAgent',
    label: 'System One',
  },
  {
    selector:
      '[data-tab="artifacts"], [data-settings-tab="artifacts"], [data-tab="image"], [data-settings-tab="image"]',
    feature: 'office',
    label: 'Artifacts / Image',
  },
  {
    selector:
      '[data-tab="usage"], [data-settings-tab="usage"], [data-tab="budget"], [data-settings-tab="budget"]',
    feature: 'quant',
    label: 'Usage / Budget',
  },
  {
    selector: '[data-tab="network-privacy"], [data-settings-tab="network-privacy"]',
    feature: 'browserControl',
    label: 'Tor Network Privacy',
  },
  {
    selector:
      '[data-tab="entropy"], [data-settings-tab="entropy"], [data-tab="firmware"], [data-settings-tab="firmware"], [data-tab="environment"], [data-settings-tab="environment"], [data-tab="notifications"], [data-settings-tab="notifications"]',
    feature: 'vm',
    label: 'Node Desktop Subsystem',
  },
  {
    selector: '#btn-super-agent, [data-mode="super-agent"]',
    feature: 'superAgent',
    label: 'SuperAgent',
  },
  { selector: '#btn-quant, [data-panel="quant"]', feature: 'quant', label: 'Quant' },
  {
    selector:
      '#btn-wallet, [data-panel="wallet"], [data-tab="wallet"], [data-settings-tab="wallet"]',
    feature: 'wallet',
    label: 'Wallet',
  },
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

  function applyDomGating(): void {
    document.documentElement.dataset.backendEngine = state.backendEngine;
    for (const rule of GATED_SELECTORS) {
      const supported = isSupported(rule.feature);
      document.querySelectorAll<HTMLElement>(rule.selector).forEach((el) => {
        if (supported) {
          el.classList.remove('backend-feature-gated');
          el.removeAttribute('data-gated-feature');
          el.removeAttribute('aria-disabled');
        } else {
          el.classList.add('backend-feature-gated');
          el.dataset.gatedFeature = rule.label;
          el.setAttribute('aria-disabled', 'true');
          el.title = translate('backend.engine.unavailableBody', { feature: rule.label });
        }
      });
    }
    syncSelector();
  }

  document.addEventListener(
    'click',
    (ev) => {
      const target = (ev.target as HTMLElement | null)?.closest?.(
        '.backend-feature-gated',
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
