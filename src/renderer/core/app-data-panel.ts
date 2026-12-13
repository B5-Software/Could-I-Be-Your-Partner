/* SPDX-License-Identifier: GPL-3.0-or-later */
import rawLabels from '../../shared/app-data-labels.json';
import { attachFormWizard, closeIconSvg, wizardText } from './wizard-dialog';

type Labels = typeof rawLabels.zh;
type Key = keyof Labels;

type StorageCategory = {
  id: string;
  color: string;
  safety: 'safe' | 'caution' | 'protected';
  cleanable: boolean;
  bytes: number;
  files: number;
  external: boolean;
  openTarget: string;
};

type AppDataSnapshot = {
  ok: boolean;
  userDataDir: string;
  defaultUserDataDir: string;
  workspacesDir: string;
  defaultWorkspacesDir?: string;
  isCustomWorkspaces?: boolean;
  workspacesBytes?: number;
  workspacesFiles?: number;
  workspacesDiskFreeBytes?: number | null;
  lastWorkspaceMigration?: {
    ok: boolean;
    from: string;
    to: string;
    bytesCopied?: number;
    filesCopied?: number;
    completedAt: number;
  } | null;
  envOverride: boolean;
  isCustomLocation: boolean;
  pendingMigration: { from: string; to: string; removeSource: boolean; requestedAt: number } | null;
  lastMigration: {
    ok: boolean;
    from: string;
    to: string;
    bytesCopied?: number;
    filesCopied?: number;
    error?: string;
    completedAt: number;
  } | null;
  userDataBytes: number;
  totalAgentBytes: number;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  canOpenDir: boolean;
  canChooseDir: boolean;
  canRelaunch: boolean;
  categories: StorageCategory[];
};

type Options = {
  request: (action: string, input?: Record<string, unknown>) => Promise<unknown>;
  language: () => string;
  notify?: (message: string, type?: string) => void;
};

const esc = (v: unknown) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—';
  const n = Math.max(0, Number(bytes));
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export class AppDataPanel {
  private readonly root = document.getElementById('settings-app-data');
  private snapshot: AppDataSnapshot | null = null;
  private busy = false;
  private loaded = false;

  constructor(private readonly options: Options) {
    if (!this.root) return;
    this.renderShell();
    window.addEventListener('cibyp:settings-tab', (event) => {
      if ((event as CustomEvent).detail?.tab === 'app-data') {
        void this.refresh();
      }
    });
    window.addEventListener('languagechange', () => {
      if (this.loaded) this.render();
      else this.renderShell();
    });
  }

  private t(key: Key, params?: Record<string, string | number>): string {
    const lang = this.options.language();
    const dict = lang.startsWith('de')
      ? rawLabels.de
      : lang.startsWith('en')
        ? rawLabels.en
        : rawLabels.zh;
    let out = dict[key] || rawLabels.zh[key];
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        out = out.replaceAll(`{${k}}`, String(v));
      }
    }
    return out;
  }

  private catName(id: string): string {
    const key = `cat_${id}` as Key;
    return this.t(key);
  }

  private catDesc(id: string): string {
    const key = `cat_${id}_desc` as Key;
    return this.t(key);
  }

  private call<T = Record<string, unknown>>(
    action: string,
    input?: Record<string, unknown>,
  ): Promise<T> {
    return this.options.request(action, input) as Promise<T>;
  }

  private renderShell(): void {
    if (!this.root) return;
    this.root.innerHTML = `<div class="sys-panel-header"><div><h3><i class="fa-solid fa-hard-drive"></i> ${esc(this.t('title'))}</h3><p class="setting-hint">${esc(this.t('subtitle'))}</p></div></div><p class="setting-hint">${esc(this.t('scanning'))}</p>`;
  }

  async refresh(): Promise<void> {
    if (!this.root || this.busy) return;
    this.busy = true;
    const refreshBtn = this.root.querySelector<HTMLButtonElement>('[data-ad-action="refresh"]');
    if (refreshBtn) refreshBtn.disabled = true;
    try {
      this.snapshot = await this.call<AppDataSnapshot>('inspect');
      this.loaded = true;
      this.render();
    } catch (error) {
      this.showError(error);
    } finally {
      this.busy = false;
    }
  }

  private showError(error: unknown): void {
    const msg = error instanceof Error ? error.message : String(error);
    this.options.notify?.(msg, 'error');
    const errEl = this.root?.querySelector<HTMLElement>('[data-ad-error]');
    if (errEl) {
      errEl.hidden = false;
      errEl.textContent = msg;
    }
  }

  private render(): void {
    if (!this.root || !this.snapshot) return;
    const snap = this.snapshot;
    const total = Math.max(1, snap.totalAgentBytes);
    const sorted = [...snap.categories].sort((a, b) => b.bytes - a.bytes);
    const safeCleanBytes = snap.categories
      .filter((c) => c.safety === 'safe' && c.cleanable)
      .reduce((sum, c) => sum + c.bytes, 0);

    const locBadge = snap.envOverride
      ? `<span class="sys-badge is-warn">${esc(this.t('badgeEnv'))}</span>`
      : snap.isCustomLocation
        ? `<span class="sys-badge is-ok">${esc(this.t('badgeCustom'))}</span>`
        : `<span class="sys-badge is-muted">${esc(this.t('badgeDefault'))}</span>`;

    const wsLocBadge = snap.isCustomWorkspaces
      ? `<span class="sys-badge is-ok">${esc(this.t('badgeCustom'))}</span>`
      : `<span class="sys-badge is-muted">${esc(this.t('badgeDefault'))}</span>`;

    const pendingBanner = snap.pendingMigration
      ? `<div class="sys-notice-banner is-warn"><span>${esc(
          this.t('pendingMoveBanner', {
            from: snap.pendingMigration.from,
            to: snap.pendingMigration.to,
          }),
        )}</span><button type="button" class="btn-secondary" data-ad-action="cancelMove">${esc(this.t('cancelMove'))}</button></div>`
      : '';

    const lastMoveBanner =
      !snap.pendingMigration && snap.lastMigration
        ? `<div class="sys-notice-banner ${snap.lastMigration.ok ? 'is-ok' : 'is-danger'}"><span>${esc(
            snap.lastMigration.ok
              ? this.t('lastMoveOk', {
                  to: snap.lastMigration.to,
                  size: formatBytes(snap.lastMigration.bytesCopied || 0),
                  files: snap.lastMigration.filesCopied || 0,
                })
              : this.t('lastMoveFail', { error: snap.lastMigration.error || 'Unknown error' }),
          )}</span></div>`
        : '';

    this.root.innerHTML = `
      <div class="sys-panel-header">
        <div>
          <h3><i class="fa-solid fa-hard-drive"></i> ${esc(this.t('title'))}</h3>
          <p class="setting-hint">${esc(this.t('subtitle'))}</p>
        </div>
        <div class="sys-header-actions">
          <button type="button" class="btn-secondary" data-ad-action="refresh"><i class="fa-solid fa-rotate"></i> ${esc(this.t('refresh'))}</button>
        </div>
      </div>

      ${pendingBanner}
      ${lastMoveBanner}
      <p class="sys-error-banner" data-ad-error role="alert" hidden></p>

      <div class="sys-kpi-grid">
        <div class="sys-kpi-card">
          <span>${esc(this.t('totalUsed'))}</span>
          <strong>${esc(formatBytes(snap.totalAgentBytes))}</strong>
        </div>
        <div class="sys-kpi-card">
          <span>${esc(this.t('userDataUsed'))}</span>
          <strong>${esc(formatBytes(snap.userDataBytes))}</strong>
        </div>
        <div class="sys-kpi-card">
          <span>${esc(this.t('diskFree'))}</span>
          <strong>${esc(formatBytes(snap.diskFreeBytes))}</strong>
        </div>
      </div>

      <div class="sys-storage-overview">
        <div class="sys-storage-bar" role="img" aria-label="${esc(this.t('breakdownTitle'))}">
          ${sorted
            .filter((c) => c.bytes > 0)
            .map((c) => {
              const pct = Math.max(0.6, (c.bytes / total) * 100);
              return `<span style="width:${pct.toFixed(2)}%;background:${c.color}" title="${esc(this.catName(c.id))}: ${esc(formatBytes(c.bytes))}"></span>`;
            })
            .join('')}
        </div>
        <div class="sys-storage-legend">
          ${sorted
            .filter((c) => c.bytes > 0)
            .slice(0, 8)
            .map(
              (c) =>
                `<span><i style="background:${c.color}"></i>${esc(this.catName(c.id))} <b>${esc(formatBytes(c.bytes))}</b></span>`,
            )
            .join('')}
        </div>
      </div>

      <div class="sys-location-card">
        <div class="sys-location-head">
          <div>
            <span class="sys-location-label">${esc(this.t('currentLocation'))}</span>
            ${locBadge}
          </div>
        </div>
        <code class="sys-path-code" title="${esc(snap.userDataDir)}">${esc(snap.userDataDir)}</code>
        <div class="sys-action-bar">
          ${snap.canOpenDir ? `<button type="button" class="btn-secondary" data-ad-action="openRoot"><i class="fa-solid fa-folder-open"></i> ${esc(this.t('openDir'))}</button>` : ''}
          <button type="button" class="btn-primary" data-ad-action="quickClean" ${safeCleanBytes <= 0 ? 'disabled' : ''}><i class="fa-solid fa-broom"></i> ${esc(this.t('quickClean'))}${safeCleanBytes > 0 ? ` (${esc(formatBytes(safeCleanBytes))})` : ''}</button>
          <button type="button" class="btn-secondary" data-ad-action="move" ${snap.envOverride ? 'disabled title="' + esc(this.t('envMoveBlocked')) + '"' : ''}><i class="fa-solid fa-folder-tree"></i> ${esc(this.t('moveLocation'))}</button>
          ${snap.isCustomLocation && !snap.envOverride ? `<button type="button" class="btn-secondary" data-ad-action="resetLocation">${esc(this.t('resetLocation'))}</button>` : ''}
        </div>
      </div>

      <div class="sys-location-card">
        <div class="sys-location-head">
          <div>
            <span class="sys-location-label">${esc(this.t('workspaceLocation'))}</span>
            ${wsLocBadge}
          </div>
          <span class="setting-hint">${esc(formatBytes(snap.workspacesBytes || 0))} · ${esc(this.t('filesCount', { count: snap.workspacesFiles || 0 }))}</span>
        </div>
        <code class="sys-path-code" title="${esc(snap.workspacesDir)}">${esc(snap.workspacesDir)}</code>
        <div class="sys-action-bar">
          ${snap.canOpenDir ? `<button type="button" class="btn-secondary" data-ad-open="workspaces"><i class="fa-solid fa-folder-open"></i> ${esc(this.t('openDir'))}</button>` : ''}
          <button type="button" class="btn-secondary" data-ad-action="moveWorkspaces"><i class="fa-solid fa-folder-tree"></i> ${esc(this.t('moveWorkspaceLocation'))}</button>
          ${snap.isCustomWorkspaces ? `<button type="button" class="btn-secondary" data-ad-action="resetWorkspaces">${esc(this.t('resetWorkspaceLocation'))}</button>` : ''}
        </div>
      </div>

      <div class="sys-category-section">
        <h4>${esc(this.t('breakdownTitle'))}</h4>
        <div class="sys-category-list">
          ${sorted
            .map((cat) => {
              const pct =
                snap.totalAgentBytes > 0
                  ? ((cat.bytes / snap.totalAgentBytes) * 100).toFixed(1)
                  : '0.0';
              const safetyLabel =
                cat.safety === 'safe'
                  ? this.t('safetySafe')
                  : cat.safety === 'caution'
                    ? this.t('safetyCaution')
                    : this.t('safetyProtected');
              const safetyClass =
                cat.safety === 'safe'
                  ? 'is-ok'
                  : cat.safety === 'caution'
                    ? 'is-warn'
                    : 'is-locked';
              return `<article class="sys-category-row">
                <div class="sys-cat-main">
                  <div class="sys-cat-title-row">
                    <i class="sys-cat-dot" style="background:${cat.color}"></i>
                    <strong>${esc(this.catName(cat.id))}</strong>
                    <span class="sys-badge ${safetyClass}">${esc(safetyLabel)}</span>
                    ${cat.external ? `<span class="sys-badge is-muted">${esc(this.t('externalTag'))}</span>` : ''}
                  </div>
                  <p class="setting-hint">${esc(this.catDesc(cat.id))}</p>
                </div>
                <div class="sys-cat-metrics">
                  <strong>${esc(formatBytes(cat.bytes))}</strong>
                  <small>${pct}% · ${esc(this.t('filesCount', { count: cat.files }))}</small>
                </div>
                <div class="sys-cat-actions">
                  ${snap.canOpenDir ? `<button type="button" class="btn-secondary" data-ad-open="${esc(cat.id)}">${esc(this.t('open'))}</button>` : ''}
                  ${
                    cat.cleanable
                      ? `<button type="button" class="btn-secondary ${cat.safety === 'caution' ? 'sys-btn-danger' : ''}" data-ad-clean="${esc(cat.id)}" ${cat.bytes <= 0 ? 'disabled' : ''}>${esc(this.t('clean'))}</button>`
                      : cat.id === 'workspaces'
                        ? `<button type="button" class="btn-secondary" data-ad-action="moveWorkspaces"><i class="fa-solid fa-folder-tree"></i> ${esc(this.t('moveActionShort'))}</button>`
                        : `<button type="button" class="btn-secondary" disabled><i class="fa-solid fa-lock"></i> ${esc(this.t('locked'))}</button>`
                  }
                </div>
              </article>`;
            })
            .join('')}
        </div>
      </div>
    `;

    this.root.querySelectorAll<HTMLButtonElement>('[data-ad-action]').forEach((btn) => {
      btn.addEventListener('click', () => void this.handleAction(btn.dataset.adAction || ''));
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-ad-open]').forEach((btn) => {
      btn.addEventListener('click', () => void this.openCategory(btn.dataset.adOpen || ''));
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-ad-clean]').forEach((btn) => {
      btn.addEventListener('click', () => void this.cleanCategory(btn.dataset.adClean || ''));
    });
  }

  private async openCategory(id: string): Promise<void> {
    try {
      const res = await this.call<{ ok?: boolean; error?: string }>('openDir', { category: id });
      if (res.ok === false && res.error) throw new Error(res.error);
    } catch (error) {
      this.showError(error);
    }
  }

  private async cleanCategory(id: string): Promise<void> {
    const cat = this.snapshot?.categories.find((c) => c.id === id);
    if (!cat || !cat.cleanable) return;
    const confirmed = await this.confirmClean(cat);
    if (!confirmed) return;
    try {
      const res = await this.call<{
        freedBytes?: number;
        removedFiles?: number;
        snapshot?: AppDataSnapshot;
      }>('clean', { categories: [id], confirmCaution: cat.safety === 'caution' });
      if (res.snapshot) this.snapshot = res.snapshot;
      this.options.notify?.(
        this.t('cleanedNotice', {
          size: formatBytes(res.freedBytes || 0),
          files: res.removedFiles || 0,
        }),
        'success',
      );
      this.render();
    } catch (error) {
      this.showError(error);
    }
  }

  private async handleAction(action: string): Promise<void> {
    if (!this.snapshot) return;
    try {
      if (action === 'refresh') {
        await this.refresh();
        return;
      }
      if (action === 'openRoot') {
        const res = await this.call<{ ok?: boolean; error?: string }>('openDir');
        if (res.ok === false && res.error) throw new Error(res.error);
        return;
      }
      if (action === 'quickClean') {
        const safeIds = this.snapshot.categories
          .filter((c) => c.safety === 'safe' && c.cleanable && c.bytes > 0)
          .map((c) => c.id);
        if (!safeIds.length) {
          this.options.notify?.(this.t('nothingToClean'), 'info');
          return;
        }
        const res = await this.call<{
          freedBytes?: number;
          removedFiles?: number;
          snapshot?: AppDataSnapshot;
        }>('clean', { categories: safeIds, confirmCaution: false });
        if (res.snapshot) this.snapshot = res.snapshot;
        this.options.notify?.(
          this.t('cleanedNotice', {
            size: formatBytes(res.freedBytes || 0),
            files: res.removedFiles || 0,
          }),
          'success',
        );
        this.render();
        return;
      }
      if (action === 'cancelMove') {
        const res = await this.call<{ snapshot?: AppDataSnapshot }>('cancelPendingMove');
        if (res.snapshot) this.snapshot = res.snapshot;
        this.render();
        return;
      }
      if (action === 'move') {
        this.openMoveWizard(false);
        return;
      }
      if (action === 'resetLocation') {
        this.openMoveWizard(true);
        return;
      }
      if (action === 'moveWorkspaces') {
        this.openWorkspaceMoveWizard(false);
        return;
      }
      if (action === 'resetWorkspaces') {
        this.openWorkspaceMoveWizard(true);
      }
    } catch (error) {
      this.showError(error);
    }
  }

  private confirmClean(cat: StorageCategory): Promise<boolean> {
    return new Promise((resolve) => {
      const name = this.catName(cat.id);
      const body =
        cat.safety === 'caution'
          ? this.t('confirmCleanCaution', { name, size: formatBytes(cat.bytes) })
          : this.t('confirmCleanSafe');
      const d = document.createElement('dialog');
      d.className = 'quant-dialog wallet-dialog';
      d.innerHTML = `<header><h2>${esc(this.t('confirmCleanTitle', { name }))}</h2><button type="button" class="quant-close-btn" data-close aria-label="Close">${closeIconSvg}</button></header>
        <p class="${cat.safety === 'caution' ? 'wallet-warning' : ''}">${esc(body)}</p>
        <footer><button type="button" data-cancel>${esc(this.t('cancel'))}</button><button type="button" class="${cat.safety === 'caution' ? 'quant-danger' : 'quant-primary'}" data-ok>${esc(this.t('confirm'))}</button></footer>`;
      let settled = false;
      const done = (val: boolean) => {
        if (settled) return;
        settled = true;
        if (d.open) d.close();
        d.remove();
        resolve(val);
      };
      d.querySelector('[data-close]')?.addEventListener('click', () => done(false));
      d.querySelector('[data-cancel]')?.addEventListener('click', () => done(false));
      d.querySelector('[data-ok]')?.addEventListener('click', () => done(true));
      d.addEventListener('close', () => done(false), { once: true });
      document.body.append(d);
      d.showModal();
    });
  }

  private openMoveWizard(resetToDefault: boolean): void {
    const snap = this.snapshot;
    if (!snap) return;
    const lang = this.options.language();
    const d = document.createElement('dialog');
    d.className = 'quant-dialog wallet-dialog wallet-wizard-dialog';
    d.innerHTML = `<header><h2>${esc(resetToDefault ? this.t('resetLocation') : this.t('moveTitle'))}</h2><button type="button" class="quant-close-btn" data-close aria-label="Close">${closeIconSvg}</button></header>
      <form class="qw-form">
        <div data-wizard-stepper></div>
        <section class="qw-step" data-wizard-step="0">
          <p class="wallet-warning">${esc(this.t('moveWarning'))}</p>
          <label>${esc(this.t('moveTargetLabel'))}
            <div class="sys-path-row">
              <input type="text" name="targetDir" value="${esc(resetToDefault ? snap.defaultUserDataDir : '')}" placeholder="${esc(this.t('moveTargetPlaceholder'))}" ${resetToDefault ? 'readonly' : ''} required spellcheck="false" autocomplete="off">
              ${!resetToDefault && snap.canChooseDir ? `<button type="button" data-move-browse>${esc(this.t('moveBrowse'))}</button>` : ''}
            </div>
          </label>
          <p class="quant-hint" data-move-free hidden></p>
        </section>
        <section class="qw-step" data-wizard-step="1" hidden>
          <div class="qw-review-card" data-move-review></div>
          <label class="qw-check-row"><input type="checkbox" name="removeSource"><span>${esc(this.t('moveRemoveSource'))}</span></label>
        </section>
        <p data-move-error role="alert" hidden></p>
        <footer class="qw-footer">
          <span class="qw-progress" data-wizard-progress></span>
          <div class="qw-footer-actions">
            <button type="button" data-close>${esc(this.t('cancel'))}</button>
            <button type="button" data-wizard-prev hidden>${esc(wizardText(lang, 'prev'))}</button>
            <button type="button" class="quant-primary" data-wizard-next>${esc(wizardText(lang, 'next'))}</button>
            <button type="submit" class="quant-primary" data-wizard-submit hidden>${esc(snap.canRelaunch ? this.t('moveConfirm') : this.t('moveConfirmStageOnly'))}</button>
          </div>
        </footer>
      </form>`;
    document.body.append(d);
    d.showModal();

    const form = d.querySelector('form')!;
    const targetInput = form.elements.namedItem('targetDir') as HTMLInputElement;
    const freeEl = form.querySelector<HTMLElement>('[data-move-free]')!;
    const reviewEl = form.querySelector<HTMLElement>('[data-move-review]')!;
    const errEl = form.querySelector<HTMLElement>('[data-move-error]')!;

    const updateReview = () => {
      reviewEl.innerHTML = `<strong>${esc(wizardText(lang, 'reviewTitle'))}</strong><dl class="qw-review-grid">
        <div><dt>${esc(this.t('currentLocation'))}</dt><dd>${esc(snap.userDataDir)}</dd></div>
        <div><dt>${esc(this.t('moveTargetLabel'))}</dt><dd>${esc(targetInput.value.trim())}</dd></div>
        <div><dt>${esc(this.t('userDataUsed'))}</dt><dd>${esc(formatBytes(snap.userDataBytes))}</dd></div>
      </dl>`;
    };

    attachFormWizard({
      form,
      language: lang,
      steps: [this.t('moveStep1'), this.t('moveStep2')],
      errorElement: errEl,
      onStepChange: (step) => {
        if (step === 1) updateReview();
      },
    });

    form.querySelector('[data-move-browse]')?.addEventListener('click', () => {
      void this.call<{
        canceled?: boolean;
        path?: string;
        valid?: boolean;
        error?: string;
        freeBytes?: number | null;
      }>('chooseMoveTarget')
        .then((res) => {
          if (res.canceled || !res.path) return;
          targetInput.value = res.path;
          if (res.freeBytes != null) {
            freeEl.hidden = false;
            freeEl.textContent = this.t('moveFreeInfo', { size: formatBytes(res.freeBytes) });
          }
          if (res.valid === false && res.error) {
            errEl.hidden = false;
            errEl.textContent = res.error;
          } else {
            errEl.hidden = true;
          }
        })
        .catch((err) => {
          errEl.hidden = false;
          errEl.textContent = err instanceof Error ? err.message : String(err);
        });
    });

    d.querySelectorAll('[data-close]').forEach((btn) =>
      btn.addEventListener('click', () => d.close()),
    );
    d.addEventListener('close', () => d.remove(), { once: true });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const submitBtn = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
      submitBtn.disabled = true;
      errEl.hidden = true;
      const removeSource = (form.elements.namedItem('removeSource') as HTMLInputElement).checked;
      void this.call<{ restarting?: boolean; pendingMigration?: { to: string } }>(
        resetToDefault ? 'resetLocation' : 'prepareMove',
        { targetDir: targetInput.value.trim(), removeSource, restartNow: snap.canRelaunch },
      )
        .then(async (res) => {
          d.close();
          if (!res.restarting) {
            this.options.notify?.(
              this.t('moveStagedNotice', {
                to: res.pendingMigration?.to || targetInput.value.trim(),
              }),
              'success',
            );
            await this.refresh();
          }
        })
        .catch((err) => {
          errEl.hidden = false;
          errEl.textContent = err instanceof Error ? err.message : String(err);
        })
        .finally(() => {
          submitBtn.disabled = false;
        });
    });
  }

  private openWorkspaceMoveWizard(resetToDefault: boolean): void {
    const snap = this.snapshot;
    if (!snap) return;
    const lang = this.options.language();
    const defaultWs = snap.defaultWorkspacesDir || snap.workspacesDir;
    const d = document.createElement('dialog');
    d.className = 'quant-dialog wallet-dialog wallet-wizard-dialog';
    d.innerHTML = `<header><h2>${esc(resetToDefault ? this.t('resetWorkspaceLocation') : this.t('moveWorkspaceTitle'))}</h2><button type="button" class="quant-close-btn" data-close aria-label="Close">${closeIconSvg}</button></header>
      <form class="qw-form">
        <div data-wizard-stepper></div>
        <section class="qw-step" data-wizard-step="0">
          <p class="wallet-warning">${esc(this.t('moveWorkspaceWarning'))}</p>
          <label>${esc(this.t('moveTargetLabel'))}
            <div class="sys-path-row">
              <input type="text" name="targetDir" value="${esc(resetToDefault ? defaultWs : '')}" placeholder="${esc(this.t('moveWorkspaceTargetPlaceholder'))}" ${resetToDefault ? 'readonly' : ''} required spellcheck="false" autocomplete="off">
              ${!resetToDefault && snap.canChooseDir ? `<button type="button" data-move-browse>${esc(this.t('moveBrowse'))}</button>` : ''}
            </div>
          </label>
          <p class="quant-hint" data-move-free hidden></p>
        </section>
        <section class="qw-step" data-wizard-step="1" hidden>
          <div class="qw-review-card" data-move-review></div>
          <label class="qw-check-row"><input type="checkbox" name="removeSource"><span>${esc(this.t('moveRemoveSource'))}</span></label>
        </section>
        <p data-move-error role="alert" hidden></p>
        <footer class="qw-footer">
          <span class="qw-progress" data-wizard-progress></span>
          <div class="qw-footer-actions">
            <button type="button" data-close>${esc(this.t('cancel'))}</button>
            <button type="button" data-wizard-prev hidden>${esc(wizardText(lang, 'prev'))}</button>
            <button type="button" class="quant-primary" data-wizard-next>${esc(wizardText(lang, 'next'))}</button>
            <button type="submit" class="quant-primary" data-wizard-submit hidden>${esc(this.t('moveWorkspaceConfirm'))}</button>
          </div>
        </footer>
      </form>`;
    document.body.append(d);
    d.showModal();

    const form = d.querySelector('form')!;
    const targetInput = form.elements.namedItem('targetDir') as HTMLInputElement;
    const freeEl = form.querySelector<HTMLElement>('[data-move-free]')!;
    const reviewEl = form.querySelector<HTMLElement>('[data-move-review]')!;
    const errEl = form.querySelector<HTMLElement>('[data-move-error]')!;

    const updateReview = () => {
      reviewEl.innerHTML = `<strong>${esc(wizardText(lang, 'reviewTitle'))}</strong><dl class="qw-review-grid">
        <div><dt>${esc(this.t('workspaceLocation'))}</dt><dd>${esc(snap.workspacesDir)}</dd></div>
        <div><dt>${esc(this.t('moveTargetLabel'))}</dt><dd>${esc(targetInput.value.trim())}</dd></div>
        <div><dt>${esc(this.t('workspacesUsed'))}</dt><dd>${esc(formatBytes(snap.workspacesBytes || 0))} · ${esc(this.t('filesCount', { count: snap.workspacesFiles || 0 }))}</dd></div>
      </dl>`;
    };

    attachFormWizard({
      form,
      language: lang,
      steps: [this.t('moveWorkspaceStep1'), this.t('moveWorkspaceStep2')],
      errorElement: errEl,
      onStepChange: (step) => {
        if (step === 1) updateReview();
      },
    });

    form.querySelector('[data-move-browse]')?.addEventListener('click', () => {
      void this.call<{
        canceled?: boolean;
        path?: string;
        valid?: boolean;
        error?: string;
        freeBytes?: number | null;
      }>('chooseWorkspaceMoveTarget')
        .then((res) => {
          if (res.canceled || !res.path) return;
          targetInput.value = res.path;
          if (res.freeBytes != null) {
            freeEl.hidden = false;
            freeEl.textContent = this.t('moveFreeInfo', { size: formatBytes(res.freeBytes) });
          }
          if (res.valid === false && res.error) {
            errEl.hidden = false;
            errEl.textContent = res.error;
          } else {
            errEl.hidden = true;
          }
        })
        .catch((err) => {
          errEl.hidden = false;
          errEl.textContent = err instanceof Error ? err.message : String(err);
        });
    });

    d.querySelectorAll('[data-close]').forEach((btn) =>
      btn.addEventListener('click', () => d.close()),
    );
    d.addEventListener('close', () => d.remove(), { once: true });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const submitBtn = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
      const prevLabel = submitBtn.textContent;
      submitBtn.disabled = true;
      submitBtn.textContent = this.t('moveWorkspaceMoving');
      errEl.hidden = true;
      const removeSource = (form.elements.namedItem('removeSource') as HTMLInputElement).checked;
      void this.call<{
        to?: string;
        bytesCopied?: number;
        filesCopied?: number;
        snapshot?: AppDataSnapshot;
      }>(resetToDefault ? 'resetWorkspaceLocation' : 'moveWorkspaces', {
        targetDir: targetInput.value.trim(),
        removeSource,
      })
        .then((res) => {
          d.close();
          if (res.snapshot) this.snapshot = res.snapshot;
          this.options.notify?.(
            this.t('moveWorkspaceDone', {
              to: res.to || targetInput.value.trim(),
              size: formatBytes(res.bytesCopied || 0),
              files: res.filesCopied || 0,
            }),
            'success',
          );
          this.render();
        })
        .catch((err) => {
          errEl.hidden = false;
          errEl.textContent = err instanceof Error ? err.message : String(err);
        })
        .finally(() => {
          submitBtn.disabled = false;
          submitBtn.textContent = prevLabel;
        });
    });
  }
}
