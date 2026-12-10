/* SPDX-License-Identifier: GPL-3.0-or-later */
import rawLabels from '../../shared/logs-labels.json';
import { closeIconSvg } from './wizard-dialog';

type Labels = typeof rawLabels.zh;
type Key = keyof Labels;

type LogFileInfo = {
  name: string;
  path: string;
  size: number;
  mtimeMs: number;
  active: boolean;
  kind: string;
};

type LogStatus = {
  ok: boolean;
  config: {
    enabled: boolean;
    level: 'debug' | 'info' | 'warn' | 'error';
    dir: string;
    maxFileSizeMB: number;
    maxTotalSizeMB: number;
    maxFiles: number;
    autoOverwrite: boolean;
    captureRenderer: boolean;
  };
  effectiveDir: string;
  defaultDir: string;
  currentLogFile: string;
  totalBytes: number;
  fileCount: number;
  pausedByLimit: boolean;
  files: LogFileInfo[];
  canChooseDir?: boolean;
  canOpenDir?: boolean;
  canNativeSave?: boolean;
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

function formatBytes(bytes: number): string {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export class LogsPanel {
  private readonly root = document.getElementById('settings-logs');
  private status: LogStatus | null = null;
  private selectedFile = '';
  private filterLevel = 'all';
  private searchQuery = '';
  private tailLines: string[] = [];
  private busy = false;
  private loaded = false;

  constructor(private readonly options: Options) {
    if (!this.root) return;
    this.renderShell();
    window.addEventListener('cibyp:settings-tab', (event) => {
      if ((event as CustomEvent).detail?.tab === 'logs') {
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

  private call<T = Record<string, unknown>>(
    action: string,
    input?: Record<string, unknown>,
  ): Promise<T> {
    return this.options.request(action, input) as Promise<T>;
  }

  private renderShell(): void {
    if (!this.root) return;
    this.root.innerHTML = `<div class="sys-panel-header"><div><h3><i class="fa-solid fa-file-lines"></i> ${esc(this.t('title'))}</h3><p class="setting-hint">${esc(this.t('subtitle'))}</p></div></div><p class="setting-hint">${esc(this.t('loading'))}</p>`;
  }

  async refresh(): Promise<void> {
    if (!this.root || this.busy) return;
    this.busy = true;
    try {
      this.status = await this.call<LogStatus>('status');
      const tail = await this.call<{ lines?: string[] }>('tail', {
        file: this.selectedFile,
        lines: 300,
        level: this.filterLevel,
        search: this.searchQuery,
      });
      this.tailLines = Array.isArray(tail.lines) ? tail.lines : [];
      this.loaded = true;
      this.render();
    } catch (error) {
      this.showError(error);
    } finally {
      this.busy = false;
    }
  }

  private async refreshTailOnly(): Promise<void> {
    if (!this.root) return;
    try {
      const tail = await this.call<{ lines?: string[] }>('tail', {
        file: this.selectedFile,
        lines: 300,
        level: this.filterLevel,
        search: this.searchQuery,
      });
      this.tailLines = Array.isArray(tail.lines) ? tail.lines : [];
      const pre = this.root.querySelector<HTMLElement>('[data-logs-preview]');
      if (pre) {
        pre.textContent = this.tailLines.length ? this.tailLines.join('\n') : this.t('noLogs');
        pre.scrollTop = pre.scrollHeight;
      }
    } catch (error) {
      this.showError(error);
    }
  }

  private showError(error: unknown): void {
    const msg = error instanceof Error ? error.message : String(error);
    this.options.notify?.(msg, 'error');
    const errEl = this.root?.querySelector<HTMLElement>('[data-logs-error]');
    if (errEl) {
      errEl.hidden = false;
      errEl.textContent = msg;
    }
  }

  private render(): void {
    if (!this.root || !this.status) return;
    const st = this.status;
    const cfg = st.config;
    const capBytes = Math.max(1, cfg.maxTotalSizeMB * 1024 * 1024);
    const pct = Math.min(100, Math.round((st.totalBytes / capBytes) * 100));
    const quotaLevel = pct >= 95 ? 'full' : pct >= 75 ? 'warn' : 'ok';
    const badgeClass = !cfg.enabled ? 'is-muted' : st.pausedByLimit ? 'is-warn' : 'is-ok';
    const badgeText = !cfg.enabled
      ? this.t('statusDisabled')
      : st.pausedByLimit
        ? this.t('statusPaused')
        : this.t('statusActive');

    this.root.innerHTML = `
      <div class="sys-panel-header">
        <div>
          <h3><i class="fa-solid fa-file-lines"></i> ${esc(this.t('title'))}</h3>
          <p class="setting-hint">${esc(this.t('subtitle'))}</p>
        </div>
        <div class="sys-header-actions">
          <span class="sys-badge ${badgeClass}">${esc(badgeText)}</span>
          <button type="button" class="btn-secondary" data-logs-action="refresh"><i class="fa-solid fa-rotate"></i> ${esc(this.t('refresh'))}</button>
        </div>
      </div>

      <div class="sys-kpi-grid">
        <div class="sys-kpi-card">
          <span>${esc(this.t('totalUsage'))}</span>
          <strong>${esc(formatBytes(st.totalBytes))} <small>/ ${cfg.maxTotalSizeMB} MB</small></strong>
          <div class="sys-quota-bar" data-level="${quotaLevel}"><span style="width:${pct}%"></span></div>
        </div>
        <div class="sys-kpi-card">
          <span>${esc(this.t('fileCount'))}</span>
          <strong>${st.fileCount} <small>/ ${cfg.maxFiles}</small></strong>
        </div>
        <div class="sys-kpi-card sys-kpi-wide">
          <span>${esc(this.t('currentDir'))}</span>
          <code class="sys-path-code" title="${esc(st.effectiveDir)}">${esc(st.effectiveDir || '—')}</code>
        </div>
      </div>

      <p class="sys-error-banner" data-logs-error role="alert" hidden></p>

      <form class="sys-form-card" data-logs-form>
        <div class="setting-item">
          <div class="sys-label-col">
            <label for="setting-logs-enabled">${esc(this.t('enabled'))}</label>
            <p class="setting-hint">${esc(this.t('enabledHint'))}</p>
          </div>
          <input type="checkbox" id="setting-logs-enabled" name="enabled" role="switch" ${cfg.enabled ? 'checked' : ''}>
        </div>

        <div class="setting-item">
          <div class="sys-label-col">
            <label for="setting-logs-level">${esc(this.t('level'))}</label>
          </div>
          <select id="setting-logs-level" name="level">
            <option value="debug" ${cfg.level === 'debug' ? 'selected' : ''}>${esc(this.t('levelDebug'))}</option>
            <option value="info" ${cfg.level === 'info' ? 'selected' : ''}>${esc(this.t('levelInfo'))}</option>
            <option value="warn" ${cfg.level === 'warn' ? 'selected' : ''}>${esc(this.t('levelWarn'))}</option>
            <option value="error" ${cfg.level === 'error' ? 'selected' : ''}>${esc(this.t('levelError'))}</option>
          </select>
        </div>

        <div class="setting-item sys-item-stack">
          <label for="setting-logs-dir">${esc(this.t('dir'))}</label>
          <div class="sys-path-row">
            <input type="text" id="setting-logs-dir" name="dir" value="${esc(cfg.dir)}" placeholder="${esc(st.defaultDir || this.t('dirPlaceholder'))}" spellcheck="false" autocomplete="off">
            ${st.canChooseDir ? `<button type="button" class="btn-secondary" data-logs-action="browse">${esc(this.t('browse'))}</button>` : ''}
            ${st.canOpenDir ? `<button type="button" class="btn-secondary" data-logs-action="openDir">${esc(this.t('openDir'))}</button>` : ''}
            ${cfg.dir ? `<button type="button" class="btn-secondary" data-logs-action="resetDir">${esc(this.t('resetDir'))}</button>` : ''}
          </div>
          <p class="setting-hint">${esc(this.t('dirHint'))}</p>
        </div>

        <div class="sys-number-grid">
          <div class="setting-item sys-item-stack">
            <label for="setting-logs-max-file">${esc(this.t('maxFileSize'))}</label>
            <input type="number" id="setting-logs-max-file" name="maxFileSizeMB" min="1" max="200" step="1" value="${cfg.maxFileSizeMB}" required>
          </div>
          <div class="setting-item sys-item-stack">
            <label for="setting-logs-max-total">${esc(this.t('maxTotalSize'))}</label>
            <input type="number" id="setting-logs-max-total" name="maxTotalSizeMB" min="10" max="2048" step="1" value="${cfg.maxTotalSizeMB}" required>
          </div>
          <div class="setting-item sys-item-stack">
            <label for="setting-logs-max-files">${esc(this.t('maxFiles'))}</label>
            <input type="number" id="setting-logs-max-files" name="maxFiles" min="1" max="200" step="1" value="${cfg.maxFiles}" required>
          </div>
        </div>

        <div class="setting-item">
          <div class="sys-label-col">
            <label for="setting-logs-auto-overwrite">${esc(this.t('autoOverwrite'))}</label>
            <p class="setting-hint">${esc(this.t('autoOverwriteHint'))}</p>
          </div>
          <input type="checkbox" id="setting-logs-auto-overwrite" name="autoOverwrite" role="switch" ${cfg.autoOverwrite ? 'checked' : ''}>
        </div>

        <div class="setting-item">
          <div class="sys-label-col">
            <label for="setting-logs-capture-renderer">${esc(this.t('captureRenderer'))}</label>
            <p class="setting-hint">${esc(this.t('captureRendererHint'))}</p>
          </div>
          <input type="checkbox" id="setting-logs-capture-renderer" name="captureRenderer" role="switch" ${cfg.captureRenderer ? 'checked' : ''}>
        </div>

        <div class="sys-action-bar">
          <button type="submit" class="btn-primary">${esc(this.t('save'))}</button>
          <button type="button" class="btn-secondary" data-logs-action="export"><i class="fa-solid fa-download"></i> ${esc(this.t('export'))}</button>
          <button type="button" class="btn-secondary sys-btn-danger" data-logs-action="clear"><i class="fa-solid fa-trash-can"></i> ${esc(this.t('clear'))}</button>
        </div>
      </form>

      <div class="sys-viewer-card">
        <div class="sys-viewer-toolbar">
          <strong>${esc(this.t('viewerTitle'))}</strong>
          <div class="sys-viewer-controls">
            <select aria-label="${esc(this.t('activeFile'))}" data-logs-file>
              <option value="">${esc(this.t('allFiles'))}</option>
              ${st.files
                .map(
                  (f) =>
                    `<option value="${esc(f.name)}" ${this.selectedFile === f.name ? 'selected' : ''}>${esc(f.name)} (${esc(formatBytes(f.size))})${f.active ? ' ★' : ''}</option>`,
                )
                .join('')}
            </select>
            <select aria-label="${esc(this.t('filterLevel'))}" data-logs-level-filter>
              <option value="all" ${this.filterLevel === 'all' ? 'selected' : ''}>${esc(this.t('filterAll'))}</option>
              <option value="debug" ${this.filterLevel === 'debug' ? 'selected' : ''}>DEBUG+</option>
              <option value="info" ${this.filterLevel === 'info' ? 'selected' : ''}>INFO+</option>
              <option value="warn" ${this.filterLevel === 'warn' ? 'selected' : ''}>WARN+</option>
              <option value="error" ${this.filterLevel === 'error' ? 'selected' : ''}>ERROR</option>
            </select>
            <input type="search" aria-label="${esc(this.t('searchPlaceholder'))}" data-logs-search value="${esc(this.searchQuery)}" placeholder="${esc(this.t('searchPlaceholder'))}">
          </div>
        </div>
        <pre class="sys-log-viewer" data-logs-preview>${esc(this.tailLines.length ? this.tailLines.join('\n') : this.t('noLogs'))}</pre>
      </div>
    `;

    const pre = this.root.querySelector<HTMLElement>('[data-logs-preview]');
    if (pre) pre.scrollTop = pre.scrollHeight;

    const form = this.root.querySelector<HTMLFormElement>('[data-logs-form]')!;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.saveForm(form);
    });

    this.root.querySelectorAll<HTMLButtonElement>('[data-logs-action]').forEach((btn) => {
      btn.addEventListener(
        'click',
        () => void this.handleAction(btn.dataset.logsAction || '', form),
      );
    });

    const fileSel = this.root.querySelector<HTMLSelectElement>('[data-logs-file]');
    const levelSel = this.root.querySelector<HTMLSelectElement>('[data-logs-level-filter]');
    const searchInput = this.root.querySelector<HTMLInputElement>('[data-logs-search]');
    fileSel?.addEventListener('change', () => {
      this.selectedFile = fileSel.value;
      void this.refreshTailOnly();
    });
    levelSel?.addEventListener('change', () => {
      this.filterLevel = levelSel.value;
      void this.refreshTailOnly();
    });
    let searchTimer: ReturnType<typeof setTimeout> | undefined;
    searchInput?.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => void this.refreshTailOnly(), 180);
    });
  }

  private async saveForm(form: HTMLFormElement): Promise<void> {
    const fd = new FormData(form);
    const payload = {
      enabled: (form.elements.namedItem('enabled') as HTMLInputElement).checked,
      level: String(fd.get('level') || 'info'),
      dir: String(fd.get('dir') || '').trim(),
      maxFileSizeMB: Number(fd.get('maxFileSizeMB') || 10),
      maxTotalSizeMB: Number(fd.get('maxTotalSizeMB') || 100),
      maxFiles: Number(fd.get('maxFiles') || 20),
      autoOverwrite: (form.elements.namedItem('autoOverwrite') as HTMLInputElement).checked,
      captureRenderer: (form.elements.namedItem('captureRenderer') as HTMLInputElement).checked,
    };
    try {
      this.status = await this.call<LogStatus>('configure', payload);
      this.options.notify?.(this.t('saved'), 'success');
      this.render();
      await this.refreshTailOnly();
    } catch (error) {
      this.showError(error);
    }
  }

  private async handleAction(action: string, form: HTMLFormElement): Promise<void> {
    try {
      if (action === 'refresh') {
        await this.refresh();
        return;
      }
      if (action === 'openDir') {
        const res = await this.call<{ ok?: boolean; error?: string }>('openDir');
        if (res.ok === false && res.error) throw new Error(res.error);
        return;
      }
      if (action === 'browse') {
        const res = await this.call<{
          ok?: boolean;
          canceled?: boolean;
          path?: string;
          error?: string;
        }>('chooseDir');
        if (res.ok === false && res.error) throw new Error(res.error);
        if (!res.canceled && res.path) {
          const dirInput = form.elements.namedItem('dir') as HTMLInputElement;
          dirInput.value = res.path;
        }
        return;
      }
      if (action === 'resetDir') {
        const dirInput = form.elements.namedItem('dir') as HTMLInputElement;
        dirInput.value = '';
        await this.saveForm(form);
        return;
      }
      if (action === 'export') {
        const isWeb = /^https?:$/i.test(window.location?.protocol || '');
        const res = await this.call<{
          ok?: boolean;
          canceled?: boolean;
          savedPath?: string;
          filename?: string;
          content?: string;
        }>('export', { file: this.selectedFile, mode: isWeb ? 'download' : 'native' });
        if (res.canceled) return;
        if (res.content !== undefined) {
          const blob = new Blob([res.content], { type: 'text/plain;charset=utf-8' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = res.filename || 'cibyp-logs.log';
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        this.options.notify?.(
          res.savedPath ? `${this.t('exported')}: ${res.savedPath}` : this.t('exported'),
          'success',
        );
        return;
      }
      if (action === 'clear') {
        const confirmed = await this.confirmDialog(this.t('clear'), this.t('clearConfirm'));
        if (!confirmed) return;
        const res = await this.call<{ freedBytes?: number }>('clear');
        this.options.notify?.(
          this.t('cleared', { size: formatBytes(res.freedBytes || 0) }),
          'success',
        );
        await this.refresh();
      }
    } catch (error) {
      this.showError(error);
    }
  }

  private confirmDialog(title: string, message: string): Promise<boolean> {
    return new Promise((resolve) => {
      const d = document.createElement('dialog');
      d.className = 'quant-dialog wallet-dialog';
      d.innerHTML = `<header><h2>${esc(title)}</h2><button type="button" class="quant-close-btn" data-close aria-label="Close">${closeIconSvg}</button></header><p>${esc(message)}</p><footer><button type="button" data-cancel>${esc(this.options.language().startsWith('en') ? 'Cancel' : this.options.language().startsWith('de') ? 'Abbrechen' : '取消')}</button><button type="button" class="quant-danger" data-ok>${esc(title)}</button></footer>`;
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
}
