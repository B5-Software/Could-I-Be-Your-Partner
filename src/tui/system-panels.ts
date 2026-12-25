/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { LineEditor } = require('./editor') as typeof import('./editor');
const { t } = require('./text') as typeof import('./text');

type LineEditorInstance = InstanceType<typeof LineEditor>;

interface LogsConfig {
  enabled?: boolean;
  maxTotalSizeMB?: number | string;
  maxFiles?: number | string;
  level?: string;
  autoOverwrite?: boolean;
}

interface LogsStatus {
  config?: LogsConfig;
  effectiveDir?: string;
  totalBytes?: number;
  fileCount?: number;
  pausedByLimit?: boolean;
}

interface LogsTail {
  lines?: unknown;
  file?: string;
}

interface LogsExport {
  canceled?: boolean;
  savedPath?: string;
  content?: unknown;
  filename?: string;
}

interface PendingMigration {
  from?: string;
  to?: string;
}

interface AppDataCategory {
  id: string;
  bytes: number;
  safety?: string;
  cleanable?: boolean;
}

interface AppDataSnapshot {
  categories?: AppDataCategory[];
  totalAgentBytes?: number;
  userDataBytes?: number;
  diskFreeBytes?: number;
  userDataDir?: string;
  workspacesDir?: string;
  defaultUserDataDir?: string;
  defaultWorkspacesDir?: string;
  isCustomLocation?: boolean;
  isCustomWorkspaces?: boolean;
  envOverride?: unknown;
  pendingMigration?: PendingMigration | null;
}

interface CleanResult {
  freedBytes?: number;
  removedFiles?: number;
}

interface PrepareMoveResult {
  pendingMigration?: PendingMigration | null;
}

interface MoveWorkspacesResult {
  to?: string;
  bytesCopied?: number;
  filesCopied?: number;
}

interface SystemModalOption {
  label: string;
  value: string;
}

interface SystemModal {
  kind: string;
  title: string;
  subtitle?: string;
  body?: string;
  selected?: number;
  options?: SystemModalOption[];
  onChoose?: (value: string) => unknown;
  inputMode?: boolean;
  editor?: LineEditorInstance;
  onSubmit?: () => unknown;
}

interface SystemPanelsApp {
  state: {
    modal?: SystemModal | null;
    toast?: { text: string; type: string; expiresAt: number } | null;
    workspace?: string | null;
  };
  clock(): number;
  pushEntry(entry: { kind: string; text: string }): unknown;
  configBrowser: { category: string | null; open(query: string): Promise<unknown> | unknown };
  runtime: {
    api: {
      backendRequest(
        method: string,
        action: string,
        input?: Record<string, unknown>,
      ): Promise<unknown>;
    };
  };
}

function fmt(domain: string, key: string, params?: Record<string, unknown>): string {
  const fullKey = 'panel.' + domain + '.' + key;
  const val = t(fullKey, params);
  return val !== fullKey ? val : key;
}

function formatBytes(bytes: unknown): string {
  if (bytes == null || !Number.isFinite(Number(bytes))) return '—';
  const n = Math.max(0, Number(bytes));
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

class SystemPanels {
  declare app: SystemPanelsApp;

  constructor(app: unknown) {
    this.app = app as SystemPanelsApp;
  }

  _request<T = Record<string, unknown>>(
    domain: string,
    action: string,
    input: Record<string, unknown> = {},
  ): Promise<T> {
    return this.app.runtime.api.backendRequest(domain, action, input) as Promise<T>;
  }

  _toast(text: string, type = 'info'): void {
    this.app.state.toast = { text, type, expiresAt: this.app.clock() + 5000 };
  }

  async openLogs(): Promise<void> {
    const tl = (k: string, p?: Record<string, unknown>) => fmt('logs', k, p);
    const st = await this._request<LogsStatus>('logs:request', 'status');
    const cfg = st.config || {};
    const statusText = !cfg.enabled
      ? tl('statusDisabled')
      : st.pausedByLimit
        ? tl('statusPaused')
        : tl('statusActive');
    const body = [
      `${tl('currentDir')}: ${st.effectiveDir || '—'}`,
      `${tl('totalUsage')}: ${formatBytes(st.totalBytes)} / ${cfg.maxTotalSizeMB} MB  (${st.fileCount} / ${cfg.maxFiles})`,
      `${tl('level')}: ${String(cfg.level || 'info').toUpperCase()}  |  ${tl('autoOverwrite')}: ${cfg.autoOverwrite ? 'ON' : 'OFF'}  |  ${statusText}`,
    ].join('\n');

    this.app.state.modal = {
      kind: 'systemMenu',
      title: tl('title'),
      subtitle: tl('subtitle'),
      body,
      selected: 0,
      options: [
        { label: tl('viewerTitle'), value: 'tail' },
        { label: tl('export'), value: 'export' },
        { label: tl('clear'), value: 'clear' },
        { label: tl('save') + ' (/config logs)', value: 'config' },
        { label: fmt('appData', 'cancel'), value: 'close' },
      ],
      onChoose: async (value: string) => {
        if (value === 'close') return;
        if (value === 'config') {
          this.app.configBrowser.category = 'logs';
          await this.app.configBrowser.open('');
          return;
        }
        if (value === 'tail') {
          await this.openLogViewer();
          return;
        }
        if (value === 'export') {
          await this.exportLogs();
          return;
        }
        if (value === 'clear') {
          const res = await this._request<CleanResult>('logs:request', 'clear');
          this._toast(tl('cleared', { size: formatBytes(res.freedBytes || 0) }));
          await this.openLogs();
        }
      },
    };
  }

  async openLogViewer(): Promise<void> {
    const tl = (k: string, p?: Record<string, unknown>) => fmt('logs', k, p);
    const res = await this._request<LogsTail>('logs:request', 'tail', { lines: 120 });
    const lines: unknown[] = Array.isArray(res.lines) ? res.lines : [];
    this.app.state.modal = {
      kind: 'systemMenu',
      title: `${tl('viewerTitle')} · ${res.file || ''}`,
      subtitle: 'PgUp/PgDn scroll · Enter back',
      body: lines.length ? lines.join('\n') : tl('noLogs'),
      selected: 0,
      options: [
        { label: tl('refresh'), value: 'refresh' },
        { label: fmt('appData', 'cancel'), value: 'back' },
      ],
      onChoose: async (value: string) => {
        if (value === 'refresh') await this.openLogViewer();
        else await this.openLogs();
      },
    };
  }

  async exportLogs(): Promise<void> {
    const tl = (k: string, p?: Record<string, unknown>) => fmt('logs', k, p);
    const res = await this._request<LogsExport>('logs:request', 'export', { mode: 'download' });
    if (res.canceled) return;
    let outPath = res.savedPath || '';
    if (!outPath && typeof res.content === 'string') {
      const targetDir = this.app.state.workspace || process.cwd();
      outPath = path.join(targetDir, res.filename || `cibyp-logs-${Date.now()}.log`);
      fs.writeFileSync(outPath, res.content, 'utf8');
    }
    this._toast(`${tl('exported')}: ${outPath}`);
    this.app.pushEntry({ kind: 'notice', text: `${tl('exported')}: ${outPath}` });
  }

  async openAppData(): Promise<void> {
    const ta = (k: string, p?: Record<string, unknown>) => fmt('appData', k, p);
    const snap = await this._request<AppDataSnapshot>('appdata:request', 'inspect');
    const sorted = [...(snap.categories || [])].sort((a, b) => b.bytes - a.bytes);
    const total = Math.max(1, snap.totalAgentBytes || 0);
    const locTag = snap.envOverride
      ? ta('badgeEnv')
      : snap.isCustomLocation
        ? ta('badgeCustom')
        : ta('badgeDefault');
    const wsLocTag = snap.isCustomWorkspaces ? ta('badgeCustom') : ta('badgeDefault');

    const lines = [
      `${ta('totalUsed')}: ${formatBytes(snap.totalAgentBytes)}  |  ${ta('userDataUsed')}: ${formatBytes(snap.userDataBytes)}  |  ${ta('diskFree')}: ${formatBytes(snap.diskFreeBytes)}`,
      `${ta('currentLocation')} [${locTag}]: ${snap.userDataDir}`,
      `${ta('workspaceLocation')} [${wsLocTag}]: ${snap.workspacesDir}`,
    ];
    if (snap.pendingMigration) {
      lines.push(
        ta('pendingMoveBanner', {
          from: snap.pendingMigration.from,
          to: snap.pendingMigration.to,
        }),
      );
    }
    lines.push('');
    for (const c of sorted) {
      const pct = ((c.bytes / total) * 100).toFixed(1).padStart(5, ' ');
      const bars = '█'
        .repeat(Math.max(c.bytes > 0 ? 1 : 0, Math.round((c.bytes / total) * 16)))
        .padEnd(16, '░');
      const tag =
        c.safety === 'safe'
          ? ta('safetySafe')
          : c.safety === 'caution'
            ? ta('safetyCaution')
            : ta('safetyProtected');
      lines.push(
        `${bars} ${pct}%  ${formatBytes(c.bytes).padStart(9, ' ')}  ${ta('cat_' + c.id)} [${tag}]`,
      );
    }

    const safeIds = sorted
      .filter((c) => c.safety === 'safe' && c.cleanable && c.bytes > 0)
      .map((c) => c.id);
    const options: SystemModalOption[] = [];
    if (safeIds.length) {
      const safeSum = sorted
        .filter((c) => c.safety === 'safe' && c.cleanable)
        .reduce((s, c) => s + c.bytes, 0);
      options.push({ label: `${ta('quickClean')} (${formatBytes(safeSum)})`, value: 'quickClean' });
    }
    for (const c of sorted) {
      if (c.cleanable && c.bytes > 0) {
        options.push({
          label: `${ta('clean')}: ${ta('cat_' + c.id)} (${formatBytes(c.bytes)})`,
          value: 'clean:' + c.id,
        });
      }
    }
    if (!snap.envOverride) {
      options.push({ label: ta('moveLocation'), value: 'move' });
      if (snap.isCustomLocation) options.push({ label: ta('resetLocation'), value: 'reset' });
    }
    options.push({ label: ta('moveWorkspaceLocation'), value: 'moveWorkspaces' });
    if (snap.isCustomWorkspaces) {
      options.push({ label: ta('resetWorkspaceLocation'), value: 'resetWorkspaces' });
    }
    if (snap.pendingMigration) {
      options.push({ label: ta('cancelMove'), value: 'cancelMove' });
    }
    options.push({ label: ta('refresh'), value: 'refresh' });
    options.push({ label: ta('cancel'), value: 'close' });

    this.app.state.modal = {
      kind: 'systemMenu',
      title: ta('title'),
      subtitle: ta('subtitle'),
      body: lines.join('\n'),
      selected: 0,
      options,
      onChoose: async (value: string) => {
        if (value === 'close') return;
        if (value === 'refresh') {
          await this.openAppData();
          return;
        }
        if (value === 'quickClean') {
          const res = await this._request<CleanResult>('appdata:request', 'clean', {
            categories: safeIds,
            confirmCaution: false,
          });
          this._toast(
            ta('cleanedNotice', {
              size: formatBytes(res.freedBytes || 0),
              files: res.removedFiles || 0,
            }),
          );
          await this.openAppData();
          return;
        }
        if (value === 'cancelMove') {
          await this._request('appdata:request', 'cancelPendingMove');
          await this.openAppData();
          return;
        }
        if (value === 'move' || value === 'reset') {
          await this.promptMoveTarget(snap, value === 'reset');
          return;
        }
        if (value === 'moveWorkspaces' || value === 'resetWorkspaces') {
          await this.promptWorkspaceMoveTarget(snap, value === 'resetWorkspaces');
          return;
        }
        if (value.startsWith('clean:')) {
          const id = value.slice(6);
          const cat = sorted.find((c) => c.id === id);
          if (!cat) return;
          this.app.state.modal = {
            kind: 'systemMenu',
            title: ta('confirmCleanTitle', { name: ta('cat_' + id) }),
            body:
              cat.safety === 'caution'
                ? ta('confirmCleanCaution', { name: ta('cat_' + id), size: formatBytes(cat.bytes) })
                : ta('confirmCleanSafe'),
            selected: 1,
            options: [
              { label: ta('confirm'), value: 'yes' },
              { label: ta('cancel'), value: 'no' },
            ],
            onChoose: async (ans: string) => {
              if (ans === 'yes') {
                const res = await this._request<CleanResult>('appdata:request', 'clean', {
                  categories: [id],
                  confirmCaution: cat.safety === 'caution',
                });
                this._toast(
                  ta('cleanedNotice', {
                    size: formatBytes(res.freedBytes || 0),
                    files: res.removedFiles || 0,
                  }),
                );
              }
              await this.openAppData();
            },
          };
        }
      },
    };
  }

  async promptMoveTarget(snap: AppDataSnapshot, resetToDefault: boolean): Promise<void> {
    const ta = (k: string, p?: Record<string, unknown>) => fmt('appData', k, p);
    const editor = new LineEditor();
    if (resetToDefault) editor.setValue(snap.defaultUserDataDir);
    this.app.state.modal = {
      kind: 'systemInput',
      title: resetToDefault ? ta('resetLocation') : ta('moveTitle'),
      subtitle: ta('moveTargetLabel') + ' · Enter confirm · Esc cancel',
      body: ta('moveWarning'),
      inputMode: true,
      editor,
      onSubmit: async () => {
        const targetDir = editor.value.trim();
        if (!targetDir) return;
        this.app.state.modal = null;
        const res = await this._request<PrepareMoveResult>(
          'appdata:request',
          resetToDefault ? 'resetLocation' : 'prepareMove',
          {
            targetDir,
            removeSource: false,
            restartNow: false,
          },
        );
        const msg = ta('moveStagedNotice', { to: res.pendingMigration?.to || targetDir });
        this._toast(msg);
        this.app.pushEntry({ kind: 'notice', text: msg });
      },
    };
  }

  async promptWorkspaceMoveTarget(snap: AppDataSnapshot, resetToDefault: boolean): Promise<void> {
    const ta = (k: string, p?: Record<string, unknown>) => fmt('appData', k, p);
    const editor = new LineEditor();
    if (resetToDefault) editor.setValue(snap.defaultWorkspacesDir || snap.workspacesDir);
    this.app.state.modal = {
      kind: 'systemInput',
      title: resetToDefault ? ta('resetWorkspaceLocation') : ta('moveWorkspaceTitle'),
      subtitle: ta('moveTargetLabel') + ' · Enter confirm · Esc cancel',
      body: ta('moveWorkspaceWarning'),
      inputMode: true,
      editor,
      onSubmit: async () => {
        const targetDir = editor.value.trim();
        if (!targetDir) return;
        this.app.state.modal = null;
        const res = await this._request<MoveWorkspacesResult>(
          'appdata:request',
          resetToDefault ? 'resetWorkspaceLocation' : 'moveWorkspaces',
          {
            targetDir,
            removeSource: false,
          },
        );
        const msg = ta('moveWorkspaceDone', {
          to: res.to || targetDir,
          size: formatBytes(res.bytesCopied || 0),
          files: res.filesCopied || 0,
        });
        this._toast(msg);
        this.app.pushEntry({ kind: 'notice', text: msg });
      },
    };
  }
}

export = { SystemPanels };
