/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT } = require('../shared/i18n.cjs') as {
  t: (key: string, second?: unknown, third?: unknown) => string;
};

// Pure-Node V3 rich sections and FormDialogs for all 45 Settings tabs.
// Delegates `wallet` to wallet-bridge.cjs; NEVER leaks secrets (apiKey, password,
// token, env, privateKey, mnemonic) in RichSection output.
// Every IPC channel here matches src/shared/ipc-capabilities.json.

const fs = require('node:fs') as typeof import('node:fs');
const fsp = require('node:fs/promises') as typeof import('node:fs/promises');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { walletSection, handleWalletAction } = require('./wallet-bridge.cjs') as {
  walletSection: (call: Call, tab?: string) => Promise<Record<string, unknown>>;
  handleWalletAction: (
    call: Call,
    action: string,
    target: string,
    values?: Record<string, unknown> | null,
  ) => Promise<unknown>;
};
const TokenPolicy = require('../shared/token-policy') as {
  resolve: (settings: Record<string, unknown>, override?: Record<string, unknown>) => TokenLimits;
};
const { formatTriggerSummary, clearAutoMemories } = require('./panels-bridge.cjs') as {
  formatTriggerSummary: (t: unknown) => string;
  clearAutoMemories: (
    ipc: (channel: string, ...args: unknown[]) => Promise<unknown>,
  ) => Promise<unknown>;
};

type Call = (method: string, ...args: unknown[]) => Promise<any>;
interface TokenLimits {
  source: string;
  contextTokens: number;
  outputTokens: number;
  requestedOutput: number;
  inputTokens: number;
  toolTokens: number;
}
interface SectionOptions {
  tab?: string;
  query?: string;
  offset?: number;
  file?: string;
  level?: string;
  [key: string]: unknown;
}
interface UpdateReleaseInfo {
  version?: string;
  body?: string;
  [key: string]: unknown;
}
interface UpdateCheckResult {
  ok?: boolean;
  error?: string;
  latest?: UpdateReleaseInfo | null;
  updateAvailable?: boolean;
  current?: string;
  [key: string]: unknown;
}
interface SectionExtra {
  language?: string;
  remote?: boolean;
  snapshot?: unknown;
  checkResult?: UpdateCheckResult | null;
  override?: Record<string, unknown>;
  desktop?: unknown;
  panelsState?: { componentProgress?: Map<string, any> };
  translate?: unknown;
  query?: string;
  [key: string]: unknown;
}
interface UiBtn {
  label: string;
  action: string;
  target: string;
  primary: boolean;
  danger: boolean;
  active: boolean;
  disabled: boolean;
}
interface SectionRow {
  id: string;
  label: string;
  detail?: string;
  badge?: string;
  tone?: string;
  value?: string;
  actions?: UiBtn[];
  [key: string]: unknown;
}
interface SystemSettingsModule {
  storage: (
    call: Call,
    extra: SectionExtra,
    snapshot?: unknown,
  ) => Promise<Record<string, unknown>>;
  storageAction: (
    call: Call,
    action: string,
    target: string,
    extra: SectionExtra,
  ) => Promise<Record<string, unknown>>;
  moveStorage: (
    call: Call,
    action: string,
    target: string,
    values: Record<string, unknown>,
    extra: SectionExtra,
  ) => Promise<Record<string, unknown>>;
}
interface EnvironmentRow {
  kind: string;
  label: string;
  icon: string;
  hint: string;
  found: boolean;
  text: string | null;
  path: string | null;
  choices: string[] | null;
  optional: boolean;
}
interface LlmPoolItem {
  id?: string;
  label?: string;
  model?: string;
  provider?: string;
  apiUrl?: string;
  apiKey?: string;
  contextLength?: number;
  enabled?: boolean;
  [key: string]: unknown;
}
interface MemoryItem {
  id?: string;
  category?: string;
  kind?: string;
  content?: string;
  text?: string;
}
interface ArtifactItem {
  id?: string;
  path?: string;
  name?: string;
  filename?: string;
  size?: number;
  sessionTitle?: string;
}
interface HistoryRow {
  id?: string;
  mode?: string;
  workspacePath?: string;
  title?: string;
  ts?: string | number;
  [key: string]: unknown;
}
interface HistoryRef {
  mode: string | undefined;
  id: string | undefined;
  workspacePath: string | undefined;
}
interface ImageProviderRow {
  id?: string;
  label?: string;
  hint?: string;
  description?: string;
}
interface UsagePoint {
  hour?: string | number;
  date?: string;
  total?: unknown;
  costUSD: number;
}
interface UsageModel {
  total: number;
  count?: number;
  costUSD: number;
}
interface VoiceModel {
  id?: string;
  label?: string;
  name?: string;
  installed?: boolean;
  downloading?: boolean;
}
interface McpServer {
  name?: string;
  status?: string;
  toolCount?: number;
}
interface DeviceItem {
  id?: string;
  label?: string;
  online?: boolean;
}
interface BrowserInfo {
  name?: string;
  path?: string;
}
interface AutomationTask {
  id?: string;
  name?: string;
  trigger?: unknown;
  enabled?: boolean;
}
interface PluginInfo {
  id?: string;
  name?: string;
  version?: string;
  description?: string;
  enabled?: boolean;
}
interface EntropyPool {
  id?: string;
  name?: string;
  type?: string;
  status?: string;
}
interface FirmwarePort {
  path?: string;
  port?: string | number;
  manufacturer?: string;
}
interface ComponentInfo {
  id?: string;
  label?: string;
  name?: string;
  installed?: boolean;
  downloading?: boolean;
}
interface LogFile {
  name?: string;
  file?: string;
}
interface LogLine {
  level?: string;
  text?: string;
  message?: string;
}
interface CatalogField {
  id?: string;
  options: Array<{ value: string; label: string }>;
}
interface SettingsCatalogModule {
  readSettingsCatalog: () => { fields: CatalogField[] };
}

const safeStr = (v: unknown, max = 240) => String(v ?? '').slice(0, max);
const mib = (bytes: unknown) => `${(Number(bytes || 0) / 1048576).toFixed(1)} MiB`;
const btn = (
  label: string,
  action: string,
  target: unknown = '',
  opts: { primary?: boolean; danger?: boolean; active?: boolean; disabled?: boolean } = {},
): UiBtn => ({
  label,
  action,
  target: String(target),
  primary: !!opts.primary,
  danger: !!opts.danger,
  active: !!opts.active,
  disabled: !!opts.disabled,
});

function qrMatrixRows(text: string): string[] {
  if (!text) return [];
  try {
    const QR = require('qrcode') as {
      create: (
        text: string,
        options: { errorCorrectionLevel: string },
      ) => {
        modules: { size: number; get: (x: number, y: number) => unknown };
      };
    };
    const mat = QR.create(text, { errorCorrectionLevel: 'M' }).modules;
    const rows: string[] = [];
    for (let y = 0; y < mat.size; y++) {
      let line = '';
      for (let x = 0; x < mat.size; x++) line += mat.get(x, y) ? '1' : '0';
      rows.push(line);
    }
    return rows;
  } catch {
    return [];
  }
}

function maskSecrets(obj: unknown): unknown {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(maskSecrets);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (/apiKey|password|secret|token|mnemonic|privateKey/i.test(k) && typeof v === 'string') {
      out[k] = v ? '••••••' : '';
    } else if (k === 'env' && v && typeof v === 'object') {
      out[k] = `{${Object.keys(v).length} env vars}`;
    } else {
      out[k] = maskSecrets(v);
    }
  }
  return out;
}

// IDs can be shared across chat modes and code workspaces. Only operate on
// explicitly checked rows that still exist in the filtered listing.
const historyRef = (row: HistoryRow) => JSON.stringify([row.mode, row.workspacePath || '', row.id]);
async function resolveHistoryRefs(call: Call, selectedIds: unknown, query: string | undefined) {
  if (!Array.isArray(selectedIds) || !selectedIds.length) throw Error(__i18nT('v3.ui.059c9424'));
  const wanted = new Set(selectedIds);
  if (wanted.size > 200) throw Error(__i18nT('v3.bridge.de2d24f9'));
  const picked: HistoryRef[] = [];
  let offset = 0;
  do {
    const page = await call('history:manage', 'list', { query, offset });
    for (const row of (page.rows || []) as HistoryRow[]) {
      if (wanted.delete(historyRef(row)))
        picked.push({ mode: row.mode, id: row.id, workspacePath: row.workspacePath });
    }
    if (!Number.isInteger(page.next) || page.next <= offset) break;
    offset = page.next;
  } while (wanted.size);
  if (wanted.size) throw Error(__i18nT('v3.bridge.fdffed43'));
  return picked;
}

async function writeDownloadFile(prefix: string, ext: string, text: unknown) {
  const dir = path.join(os.homedir(), 'Downloads');
  await fsp.mkdir(dir, { recursive: true }).catch(() => {});
  const outFile = path.join(dir, `${prefix}-${Date.now()}.${ext}`);
  await fsp.writeFile(outFile, String(text || ''), 'utf8');
  return outFile;
}

async function sectionData(
  call: Call,
  category: string,
  opts: SectionOptions = {},
  extra: SectionExtra = {},
) {
  const ipc = (channel: string, ...args: unknown[]) => call('ipc:invoke', channel, ...args);
  const tab = String(opts.tab || '');
  const query = String(opts.query || '');
  const sec = (title: string, body: Record<string, unknown> = {}) => ({
    category,
    title,
    active_tab: tab,
    tabs: [],
    status: '',
    error: '',
    loading: false,
    searchable: false,
    query,
    kpis: [],
    toolbar: [],
    rows: [],
    markdown: '',
    ...body,
  });

  if (category === 'wallet') return walletSection(call, tab || 'accounts');

  switch (category) {
    case 'llm': {
      const [settings, claude, chatgpt] = await Promise.all([
        call('getSettings').catch(() => ({})),
        ipc('claude:status').catch(() => null),
        ipc('chatgpt:status').catch(() => null),
      ]);
      const pool = Array.isArray(settings?.llm?.pool) ? settings.llm.pool : [];
      const activeId = settings?.llm?.activeEntryId;
      const curTab = tab || 'pool';
      if (curTab === 'oauth') {
        return sec(__i18nT('v3.bridge.4939c097'), {
          active_tab: 'oauth',
          tabs: [
            { id: 'pool', label: __i18nT('v3.ui.a756aef0') },
            { id: 'oauth', label: 'Claude / ChatGPT OAuth' },
          ],
          rows: [
            {
              id: 'claude',
              label: __i18nT('v3.bridge.27fdd28f'),
              detail: claude?.loggedIn
                ? __i18nT('v3.bridgeFmt.c43f25b2', { p0: safeStr(claude.account || '') })
                : __i18nT('v3.bridge.e8041a8c'),
              badge: claude?.loggedIn
                ? __i18nT('ui.mcp.connected')
                : __i18nT('ui.mcp.disconnected'),
              tone: claude?.loggedIn ? 'green' : '',
              actions: [
                btn(
                  claude?.loggedIn ? __i18nT('v3.bridge.094774b4') : __i18nT('v3.bridge.1bea7d0c'),
                  claude?.loggedIn ? 'claude-logout' : 'claude-login',
                  '',
                ),
              ],
            },
            {
              id: 'chatgpt',
              label: __i18nT('v3.bridge.090aa03a'),
              detail: chatgpt?.loggedIn
                ? __i18nT('v3.bridgeFmt.c43f25b2', { p0: safeStr(chatgpt.account || '') })
                : __i18nT('v3.bridge.e8041a8c'),
              badge: chatgpt?.loggedIn
                ? __i18nT('ui.mcp.connected')
                : __i18nT('ui.mcp.disconnected'),
              tone: chatgpt?.loggedIn ? 'green' : '',
              actions: [
                btn(
                  chatgpt?.loggedIn ? __i18nT('v3.bridge.094774b4') : __i18nT('v3.bridge.027cbd99'),
                  chatgpt?.loggedIn ? 'chatgpt-logout' : 'chatgpt-login',
                  '',
                ),
              ],
            },
          ],
        });
      }
      return sec(__i18nT('v3.bridge.79b59956'), {
        active_tab: 'pool',
        tabs: [
          { id: 'pool', label: __i18nT('v3.ui.a756aef0') },
          { id: 'oauth', label: 'Claude / ChatGPT OAuth' },
        ],
        toolbar: [
          btn(__i18nT('v3.bridge.532a64e1'), 'llm-add', '', { primary: true }),
          btn(__i18nT('v3.bridge.0ef80c42'), 'llm-test', activeId || ''),
          btn(__i18nT('v3.bridge.5f3625f1'), 'zen-fetch', ''),
        ],
        rows: pool.map((m: LlmPoolItem) => ({
          id: safeStr(m.id),
          label: safeStr(m.label || m.model),
          detail: __i18nT('v3.bridgeFmt.8bb12c8b', {
            p0: safeStr(m.provider || 'openai-compat'),
            p1: safeStr(m.model || ''),
            p2: m.contextLength || __i18nT('v3.bridge.defaultWord'),
          }),
          badge:
            m.id === activeId
              ? __i18nT('v3.ui.b5bff31c')
              : m.enabled === false
                ? __i18nT('panel.walletNetwork.networkStopped')
                : __i18nT('v3.bridge.25d28431'),
          tone: m.id === activeId ? 'accent' : m.enabled === false ? '' : 'green',
          actions: [
            ...(m.id !== activeId && m.enabled !== false
              ? [btn(__i18nT('v3.bridge.536a009a'), 'model-default', m.id, { primary: true })]
              : []),
            btn(__i18nT('v3.bridge.a7f814c0'), 'llm-edit', m.id),
            btn(__i18nT('ui.mcp.remove'), 'llm-delete', m.id, { danger: true }),
          ],
        })),
      });
    }

    case 'decision': {
      const d = await ipc('decision:status').catch(() => null);
      return sec(__i18nT('v3.bridge.3e60882e'), {
        kpis: [
          {
            label: __i18nT('v3.bridge.e1e216f9'),
            value: String(d?.callsToday ?? d?.usage?.calls ?? '—'),
          },
          {
            label: __i18nT('panel.quantExecution.leStage'),
            value: d?.enabled ? __i18nT('v3.bridge.d4e9ca3d') : __i18nT('v3.bridge.8bb38ef0'),
            tone: d?.enabled ? 'green' : '',
          },
        ],
      });
    }

    case 'automatic-memory': {
      const res = await ipc('automatic-memory:list', query).catch(() => ({ items: [] }));
      const items = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
      return sec(__i18nT('v3.bridge.76aa2c6c'), {
        searchable: true,
        status: __i18nT('v3.bridgeFmt.50aa61b3', { p0: items.length, p1: res?.revision ?? 0 }),
        toolbar: [btn(__i18nT('v3.ui.7c55fdc6'), 'auto-mem-clear', '', { danger: true })],
        rows: items.slice(0, 40).map((m: MemoryItem) => ({
          id: safeStr(m.id),
          label: safeStr(m.category || m.kind || __i18nT('v3.cat.memory')),
          detail: safeStr(m.content || m.text || '', 160),
          actions: [btn(__i18nT('ui.mcp.remove'), 'auto-mem-delete', m.id, { danger: true })],
        })),
      });
    }

    case 'context': {
      const settings = await call('getSettings');
      const limits = TokenPolicy.resolve(settings, extra.override);
      const fmt = new Intl.NumberFormat(
        ['de', 'en'].includes(settings.language) ? settings.language : 'zh-CN',
      );
      const source: Record<string, string> = {
        pool: __i18nT('v3.bridge.c17e45c4'),
        session: __i18nT('v3.bridge.7cfec783'),
        default: __i18nT('v3.bridge.7002cbcf'),
      };
      return sec(__i18nT('v3.bridge.a978d96c'), {
        status: source[limits.source],
        kpis: [
          { label: __i18nT('v3.bridge.956e8e2c'), value: fmt.format(limits.contextTokens) },
          {
            label: __i18nT('v3.bridge.39d0c325'),
            value: fmt.format(limits.outputTokens),
            sub: limits.outputTokens < limits.requestedOutput ? __i18nT('v3.bridge.c695a0ad') : '',
          },
          { label: __i18nT('v3.bridge.060e0d66'), value: fmt.format(limits.inputTokens) },
          {
            label: __i18nT('v3.bridge.0c5ced2a'),
            value:
              settings.toolExposure?.mode === 'all'
                ? __i18nT('v3.bridge.e6bc5b93')
                : fmt.format(limits.toolTokens),
          },
        ],
      });
    }

    case 'artifacts': {
      const res = await call('artifacts:list', { limit: 100, query }).catch(() => ({ items: [] }));
      return sec(__i18nT('v3.bridge.a036b566'), {
        searchable: true,
        rows: (res?.items || []).map((a: ArtifactItem) => ({
          id: safeStr(a.id || a.path),
          label: safeStr(a.name || a.filename || a.path),
          detail: `${mib(a.size)} · ${safeStr(a.sessionTitle || a.path || '')}`,
        })),
      });
    }

    case 'history-management': {
      const offset = opts.offset || 0;
      const res = await call('history:manage', 'list', { query, offset });
      return sec(__i18nT('v3.bridge.d8174f0e'), {
        searchable: true,
        multi_select: true,
        status: `${offset + (res.rows.length ? 1 : 0)}–${offset + res.rows.length} / ${res.total}`,
        toolbar: [
          btn(__i18nT('v3.bridge.3b9ec1c4'), 'hist-export-json', ''),
          btn(__i18nT('v3.bridge.2ece443b'), 'hist-export-md', ''),
          btn(__i18nT('v3.bridge.8e3124f5'), 'hist-backup', '', { primary: true }),
          btn(__i18nT('v3.bridge.5d071a7a'), 'hist-delete-selected', '', { danger: true }),
          ...(offset
            ? [btn(__i18nT('panel.quantRisk.previous'), 'history-page', Math.max(0, offset - 100))]
            : []),
          ...(res.next != null
            ? [btn(__i18nT('panel.quantRisk.next'), 'history-page', res.next)]
            : []),
        ],
        rows: res.rows.map((h: HistoryRow) => ({
          id: historyRef(h),
          label: safeStr(h.title || __i18nT('v3.ui.16abc199')),
          detail: `${safeStr(h.mode || 'chat')} · ${h.ts ? new Date(h.ts).toLocaleString() : ''}`,
        })),
      });
    }

    case 'image': {
      const [res, settings] = await Promise.all([ipc('image:providers'), call('getSettings')]);
      const selected = res?.providers?.find(
        (p: ImageProviderRow) => p.id === settings?.imageGen?.provider,
      );
      return sec(__i18nT('v3.bridge.0148c4e9'), {
        status: safeStr(
          selected?.label || settings?.imageGen?.provider || __i18nT('v3.ui.53e2db70'),
        ),
        markdown: safeStr(selected?.hint || selected?.description || ''),
      });
    }

    case 'usage': {
      const period = ['weekly', 'monthly'].includes(tab) ? tab : 'daily';
      const data = await ipc('usage:getRange', period);
      if (!data || data.ok === false) throw Error(data?.error || __i18nT('v3.bridge.f6b7a41e'));
      const fmt = (value: unknown) => Number(value || 0).toLocaleString(extra.language || 'zh-CN');
      const usd = (value: unknown) => '$' + Number(value || 0).toFixed(4);
      const points = (data.isHourly ? data.hours : data.days) || [];
      const kpis: Array<{ label: string; value: string; tone?: string }> = [
        { label: __i18nT('v3.bridge.2d5ae336'), value: fmt(data.totalTokens), tone: 'accent' },
        { label: __i18nT('v3.bridge.3ba12c2b'), value: fmt(data.promptTokens) },
        { label: __i18nT('v3.bridge.7e037d43'), value: fmt(data.completionTokens) },
        { label: __i18nT('v3.bridge.8e71b474'), value: fmt(data.requestCount) },
      ];
      if (data.costUSD > 0 || data.inputCost > 0 || data.outputCost > 0) {
        kpis.push(
          { label: __i18nT('v3.bridge.c442dd32'), value: usd(data.costUSD), tone: 'green' },
          { label: __i18nT('v3.bridge.73ee33ae'), value: usd(data.inputCost), tone: 'cost' },
          { label: __i18nT('v3.bridge.bf3dec58'), value: usd(data.outputCost), tone: 'cost' },
        );
        if (data.cacheReadCost > 0)
          kpis.push({
            label: __i18nT('v3.bridge.4e35ee62'),
            value: usd(data.cacheReadCost),
            tone: 'cost',
          });
        if (data.cacheWriteCost > 0)
          kpis.push({
            label: __i18nT('v3.bridge.8112b4b6'),
            value: usd(data.cacheWriteCost),
            tone: 'cost',
          });
      }
      return sec(__i18nT('v3.settings.tab.usage'), {
        active_tab: period,
        kpis,
        tabs: [
          { id: 'daily', label: __i18nT('v3.bridge.574cd4fb') },
          { id: 'weekly', label: __i18nT('v3.bridge.29d0f104') },
          { id: 'monthly', label: __i18nT('v3.bridge.ac118513') },
        ],
        chart: {
          kind: 'bars',
          title: data.isHourly ? __i18nT('v3.bridge.b476dbec') : __i18nT('v3.bridge.ffb8802b'),
          labels: points.map((d: UsagePoint) =>
            data.isHourly ? d.hour + 'h' : String(d.date).slice(5),
          ),
          values: points.map((d: UsagePoint) => Number(d.total || 0)),
          hints: points.map(
            (d: UsagePoint) =>
              (data.isHourly ? d.hour + ':00' : d.date) +
              ' · ' +
              fmt(d.total) +
              ' tokens' +
              (d.costUSD > 0 ? ' · ' + usd(d.costUSD) : ''),
          ),
        },
        rows: (Object.entries(data.models || {}) as Array<[string, UsageModel]>)
          .sort((a, b) => b[1].total - a[1].total)
          .map(([name, m]) => ({
            id: safeStr(name),
            label: safeStr(name),
            value: fmt(m.total),
            detail: fmt(m.count),
            badge: m.costUSD > 0 ? usd(m.costUSD) : '',
          })),
      });
    }

    case 'budget': {
      const [st, decision, settings, pricingInfo] = await Promise.all([
        ipc('budget:getStatus'),
        ipc('decision:status').catch(() => null),
        call('getSettings').catch(() => ({})),
        ipc('llm:pricing', '', '', false).catch(() => null),
      ]);
      const daily = st?.daily || {};
      const weekly = st?.weekly || {};
      const monthly = st?.monthly || {};
      const usage = (used: unknown, limit: number) =>
        used == null ? '—' : String(used) + (limit > 0 ? ' / ' + limit : '');
      const pct = (u: unknown, l: number) => (l > 0 ? Math.min(1, Number(u || 0) / Number(l)) : 0);
      const spendSub = (u: unknown, l: number) =>
        l > 0
          ? `$${Number(u || 0).toFixed(2)} / $${Number(l).toFixed(2)}`
          : `$${Number(u || 0).toFixed(4)}`;
      const fetchedAt = pricingInfo?.fetchedAt;
      const pricingStatus = fetchedAt
        ? __i18nT('v3.budget.autoStatus', {
            count: String(pricingInfo?.source === 'models.dev' ? 'models.dev' : 'models.dev'),
          })
        : __i18nT('v3.budget.autoStatusEmpty');
      const manualMap: Record<string, any> =
        settings?.budget?.models && typeof settings.budget.models === 'object'
          ? settings.budget.models
          : {};
      const activeModel = String(settings?.llm?.model || '');
      const rows: SectionRow[] = [];
      if (
        activeModel &&
        !manualMap[activeModel] &&
        pricingInfo?.source === 'models.dev' &&
        pricingInfo?.price
      ) {
        const p = pricingInfo.price;
        const inp = Number(p.inputPerM || 0);
        const outp = Number(p.outputPerM || 0);
        const cr = Number(p.cacheReadPerM ?? inp);
        rows.push({
          id: activeModel,
          label: activeModel,
          detail: `In $${inp.toFixed(3)}/M · Out $${outp.toFixed(3)}/M · Cache $${cr.toFixed(3)}/M`,
          badge: 'models.dev',
          tone: 'green',
          actions: [btn(__i18nT('v3.budget.editPrice'), 'budget-price-edit', activeModel)],
        });
      }
      for (const modelName of Object.keys(manualMap).sort()) {
        const p = manualMap[modelName] || {};
        const inp = Number(p.inputPerM || 0);
        const outp = Number(p.outputPerM || 0);
        const cr = Number(p.cacheReadPerM ?? inp);
        const cwPart = p.hasCacheWrite
          ? ` · CW $${Number(p.cacheWritePerM || inp * 1.25).toFixed(3)}/M`
          : '';
        rows.push({
          id: modelName,
          label: modelName,
          detail: `In $${inp.toFixed(3)}/M · Out $${outp.toFixed(3)}/M · Cache $${cr.toFixed(3)}/M${cwPart}`,
          badge: __i18nT('v3.budget.customBadge'),
          tone: 'accent',
          actions: [
            btn(__i18nT('v3.bridge.a7f814c0'), 'budget-price-edit', modelName),
            btn(__i18nT('ui.mcp.remove'), 'budget-price-delete', modelName, { danger: true }),
          ],
        });
      }
      return sec(__i18nT('v3.bridge.7df6964b'), {
        status: pricingStatus,
        toolbar: [
          btn(__i18nT('v3.budget.refreshPricing'), 'budget-refresh-pricing', '', { primary: true }),
          btn(__i18nT('v3.budget.addPrice'), 'budget-price-add', ''),
          btn(__i18nT('v3.budget.importCurrent'), 'budget-import-current', ''),
          btn(__i18nT('v3.budget.importUsage'), 'budget-import-usage', ''),
          btn(__i18nT('v3.budget.resetUsage'), 'budget-reset-usage', '', { danger: true }),
        ],
        kpis: [
          {
            label: __i18nT('v3.budget.dailySpend'),
            value: `$${Number(daily.costUSD || 0).toFixed(4)}`,
            sub: spendSub(daily.costUSD, Number(daily.limitUSD || 0)),
            progress:
              Number(daily.limitUSD || 0) > 0
                ? pct(daily.costUSD, Number(daily.limitUSD || 0))
                : undefined,
            tone:
              Number(daily.limitUSD || 0) > 0 &&
              Number(daily.costUSD || 0) >= Number(daily.limitUSD || 0)
                ? 'danger'
                : 'accent',
          },
          {
            label: __i18nT('v3.budget.weeklySpend'),
            value: `$${Number(weekly.costUSD || 0).toFixed(4)}`,
            sub: spendSub(weekly.costUSD, Number(weekly.limitUSD || 0)),
            progress:
              Number(weekly.limitUSD || 0) > 0
                ? pct(weekly.costUSD, Number(weekly.limitUSD || 0))
                : undefined,
            tone:
              Number(weekly.limitUSD || 0) > 0 &&
              Number(weekly.costUSD || 0) >= Number(weekly.limitUSD || 0)
                ? 'danger'
                : 'warn',
          },
          {
            label: __i18nT('v3.budget.monthlySpend'),
            value: `$${Number(monthly.costUSD || 0).toFixed(4)}`,
            sub: spendSub(monthly.costUSD, Number(monthly.limitUSD || 0)),
            progress:
              Number(monthly.limitUSD || 0) > 0
                ? pct(monthly.costUSD, Number(monthly.limitUSD || 0))
                : undefined,
            tone:
              Number(monthly.limitUSD || 0) > 0 &&
              Number(monthly.costUSD || 0) >= Number(monthly.limitUSD || 0)
                ? 'danger'
                : 'green',
          },
          {
            label: 'Token',
            value: String(Number(daily.tokensUsed || 0)),
            sub: usage(daily.tokensUsed, Number(daily.tokenLimit || 0)),
            progress:
              Number(daily.tokenLimit || 0) > 0
                ? pct(daily.tokensUsed, Number(daily.tokenLimit || 0))
                : undefined,
            tone: 'green',
          },
        ],
        chart: {
          kind: 'rings',
          rings: [
            {
              title: __i18nT('v3.bridge.515f0bac'),
              sub: `$${Number(daily.costUSD || 0).toFixed(2)}`,
              pct: pct(daily.costUSD, daily.limitUSD),
              tone: 'accent',
            },
            {
              title: 'Token',
              sub: usage(daily.tokensUsed, daily.tokenLimit),
              pct: pct(daily.tokensUsed, daily.tokenLimit),
              tone: 'green',
            },
            {
              title: __i18nT('v3.settings.tab.image'),
              sub: usage(daily.imagesUsed, daily.imageLimit),
              pct: pct(daily.imagesUsed, daily.imageLimit),
              tone: 'warn',
            },
            {
              title: 'System One',
              sub: usage(decision?.callsToday, decision?.dailyMaxCalls),
              pct: pct(decision?.callsToday, decision?.dailyMaxCalls),
              tone: 'accent',
            },
          ],
        },
        rows,
      });
    }

    case 'voice': {
      const st = await ipc('resources:voiceModels:status').catch(() => ({ models: [] }));
      return sec(__i18nT('v3.bridge.91f935cf'), {
        toolbar: [btn(__i18nT('v3.bridge.b46f7d3f'), 'voice-tts-test', '', { primary: true })],
        rows: (st?.models || []).map((m: VoiceModel) => ({
          id: safeStr(m.id),
          label: safeStr(m.label || m.name || m.id),
          detail: m.installed
            ? __i18nT('panel.environment.installed')
            : m.downloading
              ? __i18nT('v3.bridge.65188d08')
              : __i18nT('v3.bridge.6f7dc945'),
          badge: m.installed ? __i18nT('v3.splash.vmReady') : '',
          tone: m.installed ? 'green' : '',
        })),
      });
    }

    case 'mcp': {
      const list = await ipc('mcp:listServers').catch(() => []);
      return sec(__i18nT('v3.bridge.7aa65b3b'), {
        toolbar: [btn(__i18nT('v3.bridge.0daa275f'), 'mcp-add', '', { primary: true })],
        rows: (Array.isArray(list) ? list : []).map((m: McpServer) => ({
          id: safeStr(m.name),
          label: safeStr(m.name),
          detail: __i18nT('v3.bridgeFmt.237ebec2', {
            p0: safeStr(m.status || 'disconnected'),
            p1: m.toolCount || 0,
          }),
          badge:
            m.status === 'connected' ? __i18nT('ui.mcp.connected') : __i18nT('ui.mcp.disconnected'),
          tone: m.status === 'connected' ? 'green' : '',
          actions: [
            btn(
              m.status === 'connected' ? __i18nT('ui.mcp.disconnect') : __i18nT('ui.mcp.connect'),
              m.status === 'connected' ? 'mcp-disconnect' : 'mcp-connect',
              m.name,
            ),
            btn(__i18nT('ui.mcp.remove'), 'mcp-delete', m.name, { danger: true }),
          ],
        })),
      });
    }

    case 'email': {
      const settings = await call('getSettings').catch(() => ({}));
      const em = settings?.email || {};
      return sec(__i18nT('v3.bridge.5cee4ac0'), {
        status: em.enabled
          ? safeStr(em.emailUser || em.imapHost || __i18nT('v3.bridge.25d28431'))
          : __i18nT('v3.bridge.8bb38ef0'),
        toolbar: [
          btn(__i18nT('v3.bridge.40a06e78'), 'email-test', '', { primary: true }),
          btn(__i18nT('v3.bridge.7a096b35'), 'email-poll', ''),
          btn(
            em.totpSecret ? __i18nT('v3.bridge.13b9889b') : __i18nT('v3.bridge.f5a8f871'),
            'totp-setup',
            '',
          ),
        ],
      });
    }

    case 'fedikitten':
    case 'cibypim': {
      const st = await ipc(category === 'fedikitten' ? 'fedikitten:getState' : 'cibypIm:getState');
      if (st?.ok === false) throw Error(st.error);
      const connected = st?.connected || st?.loggedIn;
      return sec(
        category === 'fedikitten' ? __i18nT('v3.bridge.0877d26f') : __i18nT('v3.bridge.48417479'),
        {
          status: connected
            ? safeStr(st.displayName || st.username || __i18nT('ui.mcp.connected'))
            : __i18nT('ui.mcp.disconnected'),
          toolbar: [
            connected
              ? btn(__i18nT('v3.bridge.094774b4'), 'account-logout', '')
              : btn(__i18nT('v3.bridge.21f1e882'), 'account-login', '', { primary: true }),
          ],
        },
      );
    }

    case 'webcontrol': {
      const [st, tor, settings] = await Promise.all([
        ipc('webControl:getStatus').catch(() => ({})),
        ipc('remoteTor:status').catch(() => ({})),
        call('getSettings'),
      ]);
      return sec(__i18nT('v3.bridge.7d9daa69'), {
        status: `WebUI: ${st?.running ? st.url || __i18nT('ui.tui.running') : __i18nT('panel.superAgent.stopped')} · Tor: ${tor?.phase || __i18nT('panel.quantBaseHistory.ammRecordIdle')}`,
        toolbar: [
          btn(
            st?.running ? __i18nT('ui.webui.stop') : __i18nT('ui.webui.start'),
            st?.running ? 'web-stop' : 'web-start',
            '',
          ),
          btn(
            settings?.webControl?.totpSecret
              ? __i18nT('v3.bridge.13b9889b')
              : __i18nT('v3.bridge.f5a8f871'),
            'totp-setup',
            '',
          ),
          btn(
            tor?.phase === 'ready' ? __i18nT('ui.tor.stop') : __i18nT('v3.bridge.eb095b7c'),
            tor?.phase === 'ready' ? 'remote-tor-stop' : 'remote-tor-start',
            '',
          ),
        ],
      });
    }

    case 'devices': {
      const res = await ipc('remote:invoke', 'device.page', { offset: 0, limit: 32 }).catch(
        () => null,
      );
      return sec(__i18nT('v3.bridge.7432002d'), {
        toolbar: [btn(__i18nT('v3.bridge.d31d74f4'), 'device-pair', '', { primary: true })],
        rows: (res?.result?.items || []).map((d: DeviceItem) => ({
          id: safeStr(d.id),
          label: safeStr(d.label || d.id),
          detail: d.online
            ? __i18nT('ui.remoteDevices.online')
            : __i18nT('ui.remoteDevices.offline'),
          badge: d.online
            ? __i18nT('ui.remoteDevices.online')
            : __i18nT('ui.remoteDevices.offline'),
          tone: d.online ? 'green' : '',
          actions: [btn(__i18nT('v3.bridge.8e3a7bd9'), 'device-revoke', d.id, { danger: true })],
        })),
      });
    }

    case 'playwright': {
      const res = await ipc('pw:searchBrowsers').catch(() => ({ browsers: [] }));
      return sec(__i18nT('v3.bridge.4bc73e85'), {
        toolbar: [btn(__i18nT('v3.bridge.44083b64'), 'playwright-test', '', { primary: true })],
        rows: (res?.browsers || []).map((b: BrowserInfo, i: number) => ({
          id: String(i),
          label: safeStr(b.name),
          detail: safeStr(b.path),
        })),
      });
    }

    case 'automation': {
      const [list, settings] = await Promise.all([
        ipc('automation:list').catch(() => []),
        call('getSettings').catch(() => ({})),
      ]);
      const srv = settings?.automation || {};
      const tasks = Array.isArray(list?.tasks) ? list.tasks : Array.isArray(list) ? list : [];
      return sec(__i18nT('v3.bridge.3305094e'), {
        status: __i18nT('v3.bridgeFmt.d2fca459', {
          p0: srv?.serverPort || __i18nT('v3.bridge.unconfigured'),
          p1: (srv?.tokens || []).length,
        }),
        toolbar: [btn(__i18nT('v3.bridge.82c0c606'), 'auto-token-add', '', { primary: true })],
        rows: tasks.slice(0, 20).map((t: AutomationTask) => ({
          id: safeStr(t.id),
          label: safeStr(t.name || t.id),
          detail: formatTriggerSummary(t.trigger),
          badge:
            t.enabled === false ? __i18nT('v3.bridge.d989e551') : __i18nT('v3.bridge.d4e9ca3d'),
          tone: t.enabled === false ? '' : 'green',
        })),
      });
    }

    case 'plugins': {
      const res = await ipc('plugins:list').catch(() => ({ plugins: [] }));
      return sec(__i18nT('v3.bridge.44c33a7a'), {
        toolbar: [btn(__i18nT('v3.bridge.76a38f0a'), 'plugin-install', '', { primary: true })],
        rows: (res?.plugins || []).map((p: PluginInfo) => ({
          id: safeStr(p.id),
          label: safeStr(p.name || p.id),
          detail: `v${safeStr(p.version || '')} · ${safeStr(p.description || '')}`,
          badge: p.enabled
            ? __i18nT('v3.bridge.25d28431')
            : __i18nT('panel.walletNetwork.networkStopped'),
          tone: p.enabled ? 'green' : '',
          actions: [
            btn(
              p.enabled ? __i18nT('v3.bridge.d989e551') : __i18nT('v3.bridge.d4e9ca3d'),
              p.enabled ? 'plugin-disable' : 'plugin-enable',
              p.id,
            ),
            btn(__i18nT('v3.bridge.200cf155'), 'plugin-uninstall', p.id, { danger: true }),
          ],
        })),
      });
    }

    case 'runtime': {
      const data = await ipc('runtime:getLocation').catch(() => ({}));
      return sec(__i18nT('v3.bridge.b1292b07'), {
        kpis: [
          {
            label: __i18nT('v3.bridge.6ff6d74a'),
            value:
              data?.location === 'vm' ? __i18nT('ui.frontend.vm') : __i18nT('ui.frontend.host'),
            tone: 'accent',
          },
          {
            label: __i18nT('v3.bridge.3d3bdaeb'),
            value: safeStr(data?.vmState || __i18nT('v3.perms.unknown')),
            tone: data?.vmReady ? 'green' : '',
          },
        ],
        toolbar: [
          btn(
            data?.vmReady ? __i18nT('v3.bridge.ac9e2bf0') : __i18nT('v3.bridge.76c09624'),
            data?.vmReady ? 'vm-stop' : 'vm-start',
            '',
            { primary: !data?.vmReady },
          ),
          btn(__i18nT('v3.bridge.c9c2c187'), 'runtime-host', ''),
          btn(__i18nT('v3.bridge.6be59915'), 'runtime-vm', ''),
        ],
      });
    }

    case 'sandbox': {
      const data = await ipc('sandbox:getStatus').catch(() => ({}));
      return sec(__i18nT('v3.bridge.9b673caf'), {
        status: safeStr(
          data?.status ||
            data?.mode ||
            (data?.available
              ? __i18nT('panel.quantNativePaper.npAvailable')
              : __i18nT('v3.bridge.87b66da6')),
        ),
        toolbar: [btn(__i18nT('v3.bridge.588dc2d2'), 'sandbox-probe', '', { primary: true })],
      });
    }

    case 'network-privacy': {
      const data = await ipc('privacyTor:status').catch(() => ({}));
      return sec(__i18nT('v3.bridge.9c34d243'), {
        status: __i18nT('v3.bridgeFmt.0a5d8479', {
          p0: safeStr(data?.phase || data?.status || __i18nT('v3.bridge.notStarted')),
        }),
        toolbar: [
          btn(
            data?.phase === 'ready' ? __i18nT('ui.tor.stop') : __i18nT('v3.bridge.eb095b7c'),
            data?.phase === 'ready' ? 'tor-stop' : 'tor-start',
            '',
            { primary: data?.phase !== 'ready' },
          ),
        ],
      });
    }

    case 'entropy': {
      const st = await call('entropy:request', 'status', {}).catch(() => ({}));
      return sec(__i18nT('v3.bridge.562566f3'), {
        chart: {
          kind: 'observatory',
          source: safeStr(st?.activeSource || 'CSPRNG'),
          bits_ratio: Number(st?.onesRatio ?? 0.5),
          shannon: Number(st?.shannon ?? 7.99),
          seed: Number(st?.seed ?? Date.now()),
        },
        rows: (st?.pools || []).map((pl: EntropyPool) => ({
          id: safeStr(pl.id || pl.name),
          label: safeStr(pl.name || pl.id),
          detail: `${safeStr(pl.type || '')} · ${safeStr(pl.status || '')}`,
        })),
      });
    }

    case 'firmware': {
      const data = await call('firmware:request', 'list', {}).catch(() => ({}));
      return sec(__i18nT('v3.bridge.63f0142f'), {
        status: __i18nT('v3.bridgeFmt.909ff628', {
          p0: safeStr(data?.firmware?.version || __i18nT('v3.perms.unknown')),
        }),
        rows: (data?.ports || []).map((p: FirmwarePort, i: number) => ({
          id: safeStr(p.path || p.port || i),
          label: safeStr(p.path || p.port || p),
          detail: safeStr(p.manufacturer || __i18nT('v3.bridge.db93c217')),
        })),
      });
    }

    case 'resources': {
      const [vm, comp, lean] = await Promise.all([
        ipc('resources:voiceModels:status').catch(() => ({ models: [] })),
        ipc('resources:components:status').catch(() => ({ components: [] })),
        call('lean4:request', 'status', {}).catch(() => null),
      ]);
      const rows: SectionRow[] = [
        ...(vm?.models || []).map((m: VoiceModel) => ({
          id: `v:${m.id}`,
          label: __i18nT('v3.bridgeFmt.d22b0721', { p0: safeStr(m.label || m.name || m.id) }),
          detail: m.downloading
            ? __i18nT('v3.bridge.65188d08')
            : m.installed
              ? __i18nT('panel.environment.installed')
              : __i18nT('v3.bridge.6f7dc945'),
          badge: m.installed ? __i18nT('panel.environment.installed') : '',
          tone: m.installed ? 'green' : '',
          actions: [
            btn(
              m.downloading
                ? __i18nT('ui.tui.cancel')
                : m.installed
                  ? __i18nT('ui.mcp.remove')
                  : __i18nT('v3.bridge.2b9d0131'),
              m.downloading ? 'voice-cancel' : m.installed ? 'voice-delete' : 'voice-download',
              m.id,
            ),
          ],
        })),
        ...(comp?.components || []).map((c: ComponentInfo) => {
          const live = c.id ? extra.panelsState?.componentProgress?.get?.(c.id) : undefined;
          const downloading = Boolean(c.downloading || live);
          const rawPct =
            typeof live?.percent === 'number'
              ? live.percent / 100
              : typeof live?.progress === 'number'
                ? live.progress > 1
                  ? live.progress / 100
                  : live.progress
                : undefined;
          const pctLabel =
            downloading && typeof rawPct === 'number'
              ? `${Math.max(1, Math.min(99, Math.round(rawPct * 100)))}%`
              : '';
          const liveDetail = live?.detail ? String(live.detail) : '';
          return {
            id: `c:${c.id}`,
            label: __i18nT('v3.bridgeFmt.bea8b8d0', { p0: safeStr(c.label || c.name || c.id) }),
            detail: downloading
              ? liveDetail || __i18nT('v3.bridge.65188d08')
              : c.installed
                ? __i18nT('panel.environment.installed')
                : __i18nT('v3.bridge.6f7dc945'),
            badge: downloading
              ? pctLabel || __i18nT('v3.bridge.65188d08')
              : c.installed
                ? __i18nT('panel.environment.installed')
                : '',
            tone: downloading ? 'accent' : c.installed ? 'green' : '',
            ...(downloading ? { progress: Math.max(0.02, Math.min(1, rawPct ?? 0.05)) } : {}),
            actions: [
              btn(
                downloading
                  ? __i18nT('ui.tui.cancel')
                  : c.installed
                    ? __i18nT('ui.mcp.remove')
                    : __i18nT('v3.bridge.2b9d0131'),
                downloading
                  ? 'component-cancel'
                  : c.installed
                    ? 'component-delete'
                    : 'component-download',
                c.id,
              ),
            ],
          };
        }),
      ];
      if (lean) {
        rows.push({
          id: 'lean4',
          label: __i18nT('v3.bridge.d5577601'),
          detail: lean.installed
            ? __i18nT('v3.bridgeFmt.a1a76712', { p0: safeStr(lean.version || '') })
            : __i18nT('v3.bridge.6f7dc945'),
        });
      }
      return sec(__i18nT('v3.bridge.a0582e2e'), { rows });
    }

    case 'environment': {
      const { buildEnvironmentRows } = require('../shared/environment-panel') as {
        buildEnvironmentRows: (data: Record<string, unknown>) => EnvironmentRow[];
      };
      const data = await ipc('env:detect');
      if (!data?.ok) throw Error(data?.error || __i18nT('v3.bridge.92d705e9'));
      const items = buildEnvironmentRows(data.results || {});
      const missing = items
        .filter((item) => !item.found && !item.optional)
        .map((item) => item.kind);
      const platform =
        ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' } as Record<string, string>)[
          data.platform
        ] || data.platform;
      return sec(__i18nT('v3.bridge.79dac426'), {
        status: safeStr(platform),
        toolbar:
          !extra.remote && missing.length
            ? [btn(__i18nT('v3.bridge.f506d03f'), 'env-install', missing.join(','))]
            : [],
        rows: items.map((item) => ({
          id: item.kind,
          label: item.label,
          detail: item.hint,
          value: safeStr(item.path, 2048),
          badge: item.found
            ? safeStr(item.text || __i18nT('panel.environment.installed'))
            : item.optional
              ? __i18nT('v3.bridge.ca168139')
              : __i18nT('v3.bridge.6b23a287'),
          tone: item.found ? 'green' : 'warn',
          actions: item.found
            ? []
            : item.optional
              ? [btn(__i18nT('v3.bridge.ae132e79'), 'env-lean4')]
              : (item.choices || [item.kind]).map((k) =>
                  btn(
                    k === 'node'
                      ? __i18nT('v3.bridge.4dbe6edb')
                      : k === 'bun'
                        ? __i18nT('v3.bridge.031baac4')
                        : __i18nT('v3.bridge.3c769205'),
                    'env-install',
                    k,
                    { disabled: !!extra.remote },
                  ),
                ),
        })),
      });
    }

    case 'logs': {
      const [st, tail] = await Promise.all([
        call('logs:request', 'status', {}).catch(() => ({})),
        call('logs:request', 'tail', {
          file: opts.file,
          level: opts.level || 'all',
          search: query,
          lines: 80,
        }),
      ]);
      const files = (st?.files || []).map((f: LogFile) => safeStr(f.name || f.file));
      return sec(__i18nT('v3.bridge.6d05c5de'), {
        status: __i18nT('v3.bridgeFmt.bc7599f9', {
          p0: safeStr(st?.effectiveDir || ''),
          p1: mib(st?.totalBytes),
        }),
        toolbar: [btn(__i18nT('v3.bridge.1ef9339d'), 'logs-clear', '', { danger: true })],
        viewer: {
          files: ['', ...files],
          selected_file: safeStr(opts.file || ''),
          level: safeStr(opts.level || 'all'),
          search: query,
          lines: (tail?.lines || []).map((l: LogLine | string) => ({
            level: safeStr(
              (l as LogLine).level ||
                String(l)
                  .match(/\[(DEBUG|INFO|WARN|ERROR)\]/i)?.[1]
                  .toLowerCase() ||
                'info',
            ),
            text: safeStr(
              typeof l === 'string' ? l : l.text || l.message || JSON.stringify(l),
              240,
            ),
          })),
        },
      });
    }

    case 'app-data':
      return (require('./system-settings.cjs') as SystemSettingsModule).storage(
        call,
        extra,
        extra.snapshot,
      );

    case 'updates': {
      const [data, settings] = await Promise.all([
        ipc('updates:status').catch(() => ({})),
        call('getSettings').catch(() => ({})),
      ]);
      const upd = settings?.updates || {};
      const last = upd.lastResult || null;
      const check = extra.checkResult || null;
      const phase = safeStr(data?.phase || data?.state || data?.status || 'idle');
      const source = safeStr(data?.installation?.source || '');
      const phaseLabels: Record<string, string> = {
        idle: __i18nT('v3.bridge.0399892b'),
        checking: __i18nT('ui.update.checking'),
        downloading: __i18nT('ui.update.downloading'),
        ready: __i18nT('ui.update.newReady'),
        installing: __i18nT('ui.update.installing'),
        current: __i18nT('ui.update.current'),
        error: __i18nT('v3.bridge.8f8818f0'),
      };
      const sourceLabels: Record<string, string> = {
        launcher: __i18nT('ui.update.sourceLauncher'),
        release: __i18nT('ui.update.sourceRelease'),
        development: __i18nT('ui.update.sourceDev'),
      };
      const rawErr = safeStr(check?.error || (phase === 'error' ? data?.error : '') || '').trim();
      const noReleases = /^no releases found$/i.test(rawErr);
      const latestObj = check?.ok ? check.latest : last;
      const updateAvailable = check?.ok ? !!check.updateAvailable : last?.updateAvailable === true;
      const curVersion = safeStr(check?.current || data?.currentVersion || '').replace(/^v/i, '');
      const latestVersion = safeStr(latestObj?.version || data?.version || '').replace(/^v/i, '');
      const checkedDate = upd.lastCheckedAt ? new Date(upd.lastCheckedAt) : null;
      const checkedText =
        checkedDate && !Number.isNaN(checkedDate.getTime())
          ? checkedDate.toLocaleString()
          : __i18nT('v3.bridge.0399892b');
      const channelLabel =
        upd.channel === 'all' ? __i18nT('v3.bridge.bd5994b6') : __i18nT('v3.bridge.66a09c3a');
      const statusText = noReleases
        ? __i18nT('v3.bridge.36d3c7d1')
        : check?.ok
          ? updateAvailable
            ? __i18nT('ui.update.available')
            : __i18nT('ui.update.current')
          : phase === 'current' && updateAvailable
            ? __i18nT('ui.update.available')
            : phaseLabels[phase] || phase || __i18nT('v3.bridge.0399892b');
      const hint =
        source === 'launcher'
          ? __i18nT('ui.update.managedHint')
          : source === 'development'
            ? __i18nT('ui.update.devHint')
            : __i18nT('ui.update.directHint');
      const markdown = safeStr(
        latestObj?.body || data?.releaseNotes || data?.changelog || '',
        8000,
      );
      return sec(__i18nT('v3.bridge.7e5ce811'), {
        status: statusText,
        error: rawErr && !noReleases ? __i18nT('v3.bridgeFmt.3fe01fe5', { p0: rawErr }) : '',
        kpis: [
          {
            label: __i18nT('v3.bridge.46e66f63'),
            value: curVersion ? `v${curVersion}` : '—',
            sub: sourceLabels[source] || '',
          },
          {
            label: __i18nT('v3.bridge.be6ba1bd'),
            value: latestVersion ? `v${latestVersion}` : '—',
            sub: statusText,
            tone: updateAvailable ? 'accent' : '',
          },
          {
            label: __i18nT('v3.bridge.6e85a940'),
            value: checkedText,
            sub: channelLabel,
          },
        ],
        toolbar: [
          btn(__i18nT('v3.bridge.72523c64'), 'updates-check', '', { primary: true }),
          ...(source !== 'development' && phase !== 'ready'
            ? [btn(__i18nT('v3.bridge.c1f18f4e'), 'updates-download', '')]
            : []),
          ...(phase === 'ready'
            ? [btn(__i18nT('ui.update.install'), 'updates-install', '', { primary: true })]
            : []),
          btn(__i18nT('v3.bridge.95e2264f'), 'updates-open-release', ''),
        ],
        rows: markdown
          ? []
          : [
              {
                id: 'updates-info',
                label: sourceLabels[source] || __i18nT('v3.bridge.85e7ced5'),
                detail: noReleases ? __i18nT('v3.bridge.36d3c7d1') : hint,
                badge: channelLabel,
              },
            ],
        markdown,
      });
    }

    default:
      return sec('', {});
  }
}

function sectionForm(
  category: string,
  action: string,
  target = '',
  current: Record<string, unknown> = {},
) {
  if (['fedikitten', 'cibypim'].includes(category) && action === 'account-login') {
    const im = category === 'cibypim';
    return {
      category,
      action,
      title: im ? 'CIBYP-IM' : 'FediKitten',
      submit_label: __i18nT('v3.bridge.21f1e882'),
      fields: [
        {
          name: 'url',
          label: __i18nT('v3.bridge.2eb291f6'),
          kind: 'text',
          placeholder: 'https://',
          required: true,
        },
        { name: 'username', label: __i18nT('v3.bridge.a1aaf352'), kind: 'text', required: true },
        {
          name: 'password',
          label: __i18nT('v3.bridge.c839a8ff'),
          kind: 'password',
          secret: true,
          required: true,
        },
        ...(im
          ? [
              {
                name: 'takeover',
                label: __i18nT('v3.bridge.c4559579'),
                kind: 'bool',
                value: 'false',
              },
            ]
          : []),
      ],
    };
  }
  if (category === 'theme' && action === 'custom-css') {
    return {
      category,
      action,
      title: __i18nT('v3.bridge.e2574efd'),
      submit_label: __i18nT('ui.modal.save'),
      fields: [
        {
          name: 'customCssEnabled',
          label: __i18nT('v3.bridge.39577fef'),
          kind: 'bool',
          value: String(!!current.customCssEnabled),
        },
        {
          name: 'customCss',
          label: __i18nT('v3.bridge.ad907cfa'),
          kind: 'textarea',
          value: safeStr(current.customCss || '', 20_000),
        },
      ],
    };
  }
  if (category === 'knowledge' && (action === 'new' || action === 'edit')) {
    return {
      category,
      action,
      target,
      title: action === 'new' ? __i18nT('v3.bridge.29585b49') : __i18nT('v3.bridge.c46045b4'),
      submit_label: __i18nT('ui.modal.save'),
      fields: [
        {
          name: 'title',
          label: __i18nT('v3.ui.748d7dc7'),
          kind: 'text',
          required: true,
          value: safeStr(current.title || ''),
        },
        {
          name: 'content',
          label: __i18nT('ui.modal.content'),
          kind: 'textarea',
          required: true,
          value: safeStr(current.content || '', 20_000),
        },
      ],
    };
  }
  if (category === 'code' && ['new-file', 'new-folder', 'rename'].includes(action)) {
    return {
      category,
      action,
      target,
      title:
        action === 'rename'
          ? __i18nT('v3.code.rename')
          : action === 'new-file'
            ? __i18nT('v3.bridge.d4526eb9')
            : __i18nT('ui.vmFiles.newFolder'),
      submit_label: __i18nT(action === 'rename' ? 'v3.code.rename' : 'ui.vmFiles.create'),
      fields: [
        {
          name: 'name',
          label: __i18nT('ui.entropy.name'),
          kind: 'text',
          required: true,
          value:
            action === 'rename'
              ? (
                  require('./code-panel.cjs') as {
                    pathFor: (p: string) => { basename: (p: string) => string };
                  }
                )
                  .pathFor(target)
                  .basename(target)
              : '',
          placeholder: action === 'new-file' ? 'index.js' : 'src',
        },
      ],
    };
  }
  if (category === 'budget' && (action === 'budget-price-add' || action === 'budget-price-edit')) {
    const edit = action === 'budget-price-edit';
    return {
      category,
      action,
      target,
      title: __i18nT(edit ? 'v3.budget.editPrice' : 'v3.budget.addPrice'),
      submit_label: __i18nT('ui.modal.save'),
      fields: [
        {
          name: 'model',
          label: __i18nT('v3.ui.2b7c96b2'),
          kind: 'text',
          required: true,
          value: safeStr(target || current.model || ''),
          placeholder: 'deepseek-chat',
        },
        {
          name: 'inputPerM',
          label: __i18nT('v3.budget.inputPerM'),
          kind: 'text',
          required: true,
          value: String(current.inputPerM ?? 0),
        },
        {
          name: 'outputPerM',
          label: __i18nT('v3.budget.outputPerM'),
          kind: 'text',
          required: true,
          value: String(current.outputPerM ?? 0),
        },
        {
          name: 'cacheReadPerM',
          label: __i18nT('v3.budget.cacheReadPerM'),
          kind: 'text',
          value: String(current.cacheReadPerM ?? 0),
        },
        {
          name: 'cacheWritePerM',
          label: __i18nT('v3.budget.cacheWritePerM'),
          kind: 'text',
          value: String(current.cacheWritePerM ?? 0),
        },
        {
          name: 'hasCacheWrite',
          label: __i18nT('v3.budget.hasCacheWrite'),
          kind: 'bool',
          value: String(current.hasCacheWrite === true),
        },
      ],
    };
  }
  if (category === 'llm' && (action === 'llm-add' || action === 'llm-edit')) {
    return {
      category,
      action,
      target,
      title: action === 'llm-add' ? __i18nT('v3.bridge.2e0da094') : __i18nT('v3.bridge.157f6dc1'),
      submit_label: __i18nT('ui.modal.save'),
      fields: [
        {
          name: 'label',
          label: __i18nT('v3.bridge.75ae6a8a'),
          kind: 'text',
          required: true,
          value: safeStr(current.label || ''),
        },
        {
          name: 'provider',
          label: __i18nT('v3.bridge.993df7d0'),
          kind: 'select',
          value: safeStr(current.provider || 'openai-compat'),
          options: (require('../main/core/settings-catalog') as SettingsCatalogModule)
            .readSettingsCatalog()
            .fields.find((f) => f.id === 'setting-llm-provider')!
            .options.map(({ value, label }) => ({ value, label })),
        },
        {
          name: 'apiUrl',
          label: __i18nT('v3.ui.acd8a504'),
          kind: 'text',
          value: safeStr(current.apiUrl || ''),
        },
        { name: 'apiKey', label: __i18nT('v3.bridge.3e0fd321'), kind: 'password', secret: true },
        {
          name: 'model',
          label: __i18nT('v3.ui.2b7c96b2'),
          kind: 'text',
          required: true,
          value: safeStr(current.model || ''),
        },
        {
          name: 'contextLength',
          label: __i18nT('v3.bridge.f163cfa1'),
          kind: 'number',
          value: String(current.contextLength || 128000),
        },
        {
          name: 'enabled',
          label: __i18nT('v3.bridge.2f38fc90'),
          kind: 'bool',
          value: String(current.enabled !== false),
        },
      ],
    };
  }
  if (category === 'mcp' && action === 'mcp-add') {
    return {
      category,
      action,
      title: __i18nT('v3.bridge.0daa275f'),
      submit_label: __i18nT('v3.bridge.94191ce2'),
      fields: [
        { name: 'name', label: __i18nT('ui.entropy.name'), kind: 'text', required: true },
        {
          name: 'type',
          label: __i18nT('ui.mcp.transport'),
          kind: 'select',
          value: 'stdio',
          options: [
            { value: 'stdio', label: __i18nT('v3.bridge.42540fd5') },
            { value: 'http', label: 'HTTP' },
          ],
        },
        { name: 'url', label: 'HTTP URL', kind: 'text', placeholder: 'https://' },
        { name: 'headers', label: __i18nT('v3.bridge.467c19b9'), kind: 'password', secret: true },
        { name: 'command', label: __i18nT('v3.bridge.1ea645dd'), kind: 'text', placeholder: 'npx' },
        { name: 'args', label: __i18nT('v3.bridge.ed4fd998'), kind: 'textarea' },
        { name: 'cwd', label: __i18nT('ui.frontend.workspace'), kind: 'dir' },
        { name: 'env', label: __i18nT('v3.bridge.c3c890ee'), kind: 'password', secret: true },
        { name: 'inheritEnv', label: __i18nT('v3.bridge.5ace1589'), kind: 'bool', value: 'false' },
        { name: 'autoConnect', label: __i18nT('v3.bridge.a034ebdf'), kind: 'bool', value: 'false' },
      ],
    };
  }
  if (category === 'plugins' && action === 'plugin-install') {
    return {
      category,
      action,
      title: __i18nT('v3.bridge.76a38f0a'),
      submit_label: __i18nT('v3.bridge.087db63a'),
      fields: [
        { name: 'spec', label: __i18nT('v3.bridge.9b30d91e'), kind: 'text', required: true },
      ],
    };
  }
  if (category === 'automation' && action === 'auto-token-add') {
    return {
      category,
      action,
      title: __i18nT('v3.bridge.4f428e9e'),
      submit_label: __i18nT('ui.vmFiles.create'),
      fields: [
        { name: 'label', label: __i18nT('v3.bridge.e1016751'), kind: 'text', required: true },
      ],
    };
  }
  return null;
}

async function handleSectionFormSubmit(
  call: Call,
  category: string,
  action: string,
  target: string,
  values: Record<string, unknown> = {},
  extra: SectionExtra = {},
) {
  if (category === 'app-data')
    return (require('./system-settings.cjs') as SystemSettingsModule).moveStorage(
      call,
      action,
      target,
      values,
      extra,
    );
  const ipc = (channel: string, ...args: unknown[]) => call('ipc:invoke', channel, ...args);
  if (['fedikitten', 'cibypim'].includes(category) && action === 'account-login') {
    const url = String(values.url || '').trim();
    const name = String(values.username || '').trim();
    if (!/^https?:\/\//i.test(url) || !name || !values.password)
      throw Error(__i18nT('v3.bridge.9678ea86'));
    return category === 'fedikitten'
      ? ipc('fedikitten:login', url, name, values.password)
      : ipc('cibypIm:login', url, name, values.password, values.takeover === 'true');
  }
  if (category === 'wallet') return handleWalletAction(call, action, target, values);
  if (category === 'theme' && action === 'custom-css') {
    return ipc('settings:set', {
      theme: {
        customCssEnabled: values.customCssEnabled === 'true',
        customCss: String(values.customCss || ''),
      },
    });
  }
  if (category === 'knowledge' && action === 'new') {
    return ipc('knowledge:add', {
      title: String(values.title || __i18nT('v3.note.defaultTitle')),
      content: String(values.content || ''),
    });
  }
  if (category === 'knowledge' && action === 'edit') {
    return ipc('knowledge:update', target, {
      title: String(values.title || __i18nT('v3.note.defaultTitle')),
      content: String(values.content || ''),
    });
  }
  if (category === 'code' && ['new-file', 'new-folder', 'rename'].includes(action)) {
    return (
      require('./code-panel.cjs') as {
        changeFile: (
          ipc: (channel: string, ...args: unknown[]) => Promise<any>,
          action: string,
          target: string,
          name: unknown,
        ) => Promise<any>;
      }
    ).changeFile(ipc, action, target, values.name);
  }
  if (category === 'llm' && (action === 'llm-add' || action === 'llm-edit')) {
    const settings = await call('getSettings');
    const pool: LlmPoolItem[] = [...(settings.llm?.pool || [])];
    const contextLength = Number(values.contextLength || 128000);
    if (!Number.isSafeInteger(contextLength) || contextLength < 1)
      throw Error(__i18nT('v3.bridge.b3681c39'));
    if (action === 'llm-add') {
      const id = 'm-' + Date.now().toString(36);
      pool.push({
        id,
        label: String(values.label || values.model),
        provider: String(values.provider || 'openai-compat'),
        apiUrl: String(values.apiUrl || ''),
        apiKey: String(values.apiKey || ''),
        model: String(values.model || ''),
        contextLength,
        enabled: values.enabled !== 'false',
      });
    } else {
      const idx = pool.findIndex((m) => m.id === target);
      if (idx < 0) throw Error(__i18nT('v3.bridge.1ffa987e'));
      pool[idx] = {
        ...pool[idx],
        label: String(values.label || pool[idx].label),
        provider: String(values.provider || pool[idx].provider),
        apiUrl: String(values.apiUrl ?? pool[idx].apiUrl),
        model: String(values.model || pool[idx].model),
        contextLength,
        enabled: values.enabled !== 'false',
        ...(values.apiKey ? { apiKey: String(values.apiKey) } : {}),
      };
    }
    return ipc('settings:set', { llm: { pool } });
  }
  if (category === 'mcp' && action === 'mcp-add') {
    function stringMap(data: unknown): Record<string, string> {
      if (!data) return {};
      let obj: unknown;
      try {
        obj = JSON.parse(data as string);
      } catch {
        throw Error(__i18nT('v3.bridge.6f002ef3'));
      }
      if (
        !obj ||
        typeof obj !== 'object' ||
        Array.isArray(obj) ||
        Object.values(obj as Record<string, unknown>).some((v) => typeof v !== 'string')
      )
        throw Error(__i18nT('v3.bridge.a7191eed'));
      return obj as Record<string, string>;
    }
    const cfg: Record<string, unknown> = {
      name: String(values.name || '').trim(),
      autoConnect: values.autoConnect === 'true',
    };
    if (values.type === 'http' || (!values.type && values.url)) {
      Object.assign(cfg, { type: 'http', url: values.url, headers: stringMap(values.headers) });
    } else {
      Object.assign(cfg, {
        type: 'stdio',
        command: values.command,
        args: String(values.args || '')
          .split(/\r?\n/)
          .filter(Boolean),
        cwd: values.cwd || undefined,
        env: stringMap(values.env),
        inheritEnv: values.inheritEnv === 'true',
      });
    }
    return ipc('mcp:addServer', cfg);
  }
  if (category === 'plugins' && action === 'plugin-install') {
    const spec = String(values.spec || '').trim();
    if (!spec) throw Error(__i18nT('v3.bridge.fb73b1b3'));
    if (/\.tgz$/i.test(spec)) return ipc('plugins:installTgz', spec);
    if (fs.existsSync(spec)) return ipc('plugins:installLocal', spec);
    if (/github\.com|^[^/]+\/[^/]+$/.test(spec)) return ipc('plugins:installGithub', spec);
    return ipc('plugins:installNpm', spec);
  }
  if (category === 'budget' && (action === 'budget-price-add' || action === 'budget-price-edit')) {
    const model = String(values.model || '').trim();
    if (!model) throw Error(__i18nT('v3.ui.2b7c96b2'));
    const parseF = (v: unknown) => {
      const n = Number(String(v ?? '').trim());
      return Number.isFinite(n) && n >= 0 ? n : 0;
    };
    const settings = await call('getSettings').catch(() => ({}));
    const models = { ...(settings?.budget?.models || {}) };
    if (action === 'budget-price-edit' && target && target !== model) delete models[target];
    models[model] = {
      inputPerM: parseF(values.inputPerM),
      outputPerM: parseF(values.outputPerM),
      cacheReadPerM: parseF(values.cacheReadPerM),
      cacheWritePerM: parseF(values.cacheWritePerM),
      hasCacheWrite: values.hasCacheWrite === true || String(values.hasCacheWrite) === 'true',
    };
    return ipc('settings:set', { budget: { models } });
  }
  if (category === 'automation' && action === 'auto-token-add') {
    const settings = await call('getSettings').catch(() => ({}));
    const cur = settings?.automation || {};
    const tokenVal = await ipc('automation:generateTokenValue').catch(() => '');
    const tokens = [
      ...(cur?.tokens || []),
      {
        id: 'tk-' + Date.now().toString(36),
        label: String(values.label || 'Token'),
        value: tokenVal,
      },
    ];
    return ipc('automation:updateSettings', { ...cur, tokens });
  }
  throw Error(__i18nT('v3.bridgeFmt.a21aa133', { p0: category, p1: action }));
}

async function handleRichSectionAction(
  call: Call,
  category: string,
  action: string,
  target: string,
  selectedIds: unknown[] = [],
  extra: SectionExtra = {},
) {
  if (category === 'app-data')
    return (require('./system-settings.cjs') as SystemSettingsModule).storageAction(
      call,
      action,
      target,
      extra,
    );
  const ipc = (channel: string, ...args: unknown[]) => call('ipc:invoke', channel, ...args);
  if (category === 'budget') {
    if (action === 'budget-refresh-pricing') return ipc('llm:pricing', '', '', true);
    if (action === 'budget-price-add')
      return { __openForm: sectionForm('budget', 'budget-price-add', '') };
    if (action === 'budget-price-edit') {
      const settings = await call('getSettings').catch(() => ({}));
      const existing = settings?.budget?.models?.[target];
      const resolved = existing
        ? existing
        : (await ipc('llm:pricing', target, '', false).catch(() => null))?.price || {};
      return { __openForm: sectionForm('budget', 'budget-price-edit', target, resolved) };
    }
    if (action === 'budget-price-delete') {
      const settings = await call('getSettings').catch(() => ({}));
      const models = { ...(settings?.budget?.models || {}) };
      delete models[target];
      return ipc('settings:set', { budget: { models } });
    }
    if (action === 'budget-import-current') {
      const settings = await call('getSettings').catch(() => ({}));
      const model = String(settings?.llm?.model || '').trim();
      if (!model) return { ok: true };
      const res = await ipc('llm:pricing', model, settings?.llm?.provider || '', false).catch(
        () => null,
      );
      const p = res?.price || {};
      const models = {
        ...(settings?.budget?.models || {}),
        [model]: {
          inputPerM: Number(p.inputPerM || 0),
          outputPerM: Number(p.outputPerM || 0),
          cacheReadPerM: Number(p.cacheReadPerM ?? p.inputPerM ?? 0),
          cacheWritePerM: Number(p.cacheWritePerM || 0),
          hasCacheWrite: p.hasCacheWrite === true,
        },
      };
      return ipc('settings:set', { budget: { models } });
    }
    if (action === 'budget-import-usage') {
      const settings = await call('getSettings').catch(() => ({}));
      const models = { ...(settings?.budget?.models || {}) };
      const hist = settings?.llm?.usageHistory || {};
      const seen = new Set<string>();
      for (const day of Object.values(hist) as any[]) {
        for (const mk of Object.keys(day?.models || {})) {
          if (mk && mk !== 'unknown') seen.add(mk);
        }
      }
      for (const mk of seen) {
        if (models[mk]) continue;
        const res = await ipc('llm:pricing', mk, '', false).catch(() => null);
        const p = res?.price || {};
        models[mk] = {
          inputPerM: Number(p.inputPerM || 0),
          outputPerM: Number(p.outputPerM || 0),
          cacheReadPerM: Number(p.cacheReadPerM ?? p.inputPerM ?? 0),
          cacheWritePerM: Number(p.cacheWritePerM || 0),
          hasCacheWrite: p.hasCacheWrite === true,
        };
      }
      return ipc('settings:set', { budget: { models } });
    }
    if (action === 'budget-reset-usage') {
      const settings = await call('getSettings').catch(() => ({}));
      const today = String(settings?.llm?.dailyTokenDate || new Date().toISOString().slice(0, 10));
      return ipc('settings:set', {
        llm: {
          dailyTokenDate: today,
          dailyTokensUsed: 0,
          usageHistory: {
            [today]: {
              totalTokens: 0,
              promptTokens: 0,
              completionTokens: 0,
              requestCount: 0,
              models: {},
              hours: {},
              cachedTokens: 0,
              cacheCreationTokens: 0,
              costUSD: 0,
              inputCost: 0,
              cacheReadCost: 0,
              outputCost: 0,
              cacheWriteCost: 0,
            },
          },
        },
      });
    }
  }
  if (category === 'wallet') return handleWalletAction(call, action, target);
  if (['fedikitten', 'cibypim'].includes(category)) {
    if (action === 'account-login') return { __openForm: sectionForm(category, action) };
    if (action === 'account-logout')
      return category === 'fedikitten' ? ipc('fedikitten:logout') : ipc('cibypIm:logout');
  }
  if (category === 'webcontrol' && action === 'web-start') return ipc('webControl:start');
  if (category === 'webcontrol' && action === 'web-stop') return ipc('webControl:stop');
  if (['email', 'webcontrol'].includes(category) && action === 'totp-setup') {
    const data =
      category === 'email' ? await ipc('email:generateTOTP') : await ipc('webControl:generateTOTP');
    if (!data?.secret || !data.uri) throw Error(data?.error || __i18nT('v3.bridge.b8aaa566'));
    return {
      __openForm: {
        category,
        action,
        title: __i18nT('v3.bridge.f5a8f871'),
        submit_label: __i18nT('v3.bridge.ce11cd80'),
        fields: [
          {
            name: 'secret',
            label: __i18nT('v3.bridge.6bfb6995'),
            kind: 'qr',
            value: data.secret,
            qr_rows: qrMatrixRows(data.uri),
          },
          { name: 'code', label: __i18nT('v3.bridge.1c5b5a4b'), kind: 'text', required: true },
        ],
      },
    };
  }
  if (
    action === 'llm-add' ||
    action === 'mcp-add' ||
    action === 'plugin-install' ||
    action === 'auto-token-add' ||
    action === 'custom-css'
  ) {
    return { __openForm: sectionForm(category, action, target) };
  }
  if (action === 'llm-edit') {
    const settings = await call('getSettings');
    const cur = (settings.llm?.pool || []).find((m: LlmPoolItem) => m.id === target);
    if (!cur) throw Error(__i18nT('v3.bridge.1ffa987e'));
    return { __openForm: sectionForm(category, action, target, cur) };
  }
  if (action === 'llm-delete') {
    const settings = await call('getSettings');
    const pool = (settings.llm?.pool || []).filter((m: LlmPoolItem) => m.id !== target);
    return ipc('settings:set', { llm: { pool } });
  }
  if (action === 'llm-test') {
    const settings = await call('getSettings').catch(() => ({}));
    const llm = settings?.llm || {};
    const active =
      (llm.pool || []).find((m: LlmPoolItem) => m.id === (target || llm.activeEntryId)) || llm;
    return ipc('llm:probe', {
      provider: active.provider,
      apiUrl: active.apiUrl,
      apiKey: active.apiKey,
      model: active.model,
    });
  }
  if (action === 'zen-fetch') return ipc('zen:fetchModels');
  if (action === 'claude-login') return ipc('claude:login');
  if (action === 'claude-logout') return ipc('claude:logout');
  if (action === 'chatgpt-login') return ipc('chatgpt:login');
  if (action === 'chatgpt-logout') return ipc('chatgpt:logout');
  if (action === 'auto-mem-clear') return clearAutoMemories(ipc);
  if (action === 'auto-mem-delete') {
    const snap = await ipc('automatic-memory:list', '').catch(() => ({ revision: 0 }));
    return ipc('automatic-memory:remove', { id: target, revision: Number(snap?.revision || 0) });
  }
  if (action === 'hist-export-json' || action === 'hist-export-md' || action === 'hist-backup') {
    const rows = await resolveHistoryRefs(call, selectedIds, extra.query);
    if (!rows.length) throw Error(__i18nT('v3.bridge.646d15d8'));
    const format = action === 'hist-export-md' ? 'md' : 'json';
    const opName = action === 'hist-backup' ? 'backup' : 'export';
    const res = await call('history:manage', opName, {
      rows,
      ...(opName === 'export' ? { format } : {}),
    });
    if (res?.text) {
      const saved = await writeDownloadFile(
        `cibyp-${opName}`,
        opName === 'backup' ? 'json' : format,
        res.text,
      );
      return { ok: true, message: __i18nT('v3.bridgeFmt.7405fbc8', { p0: saved }) };
    }
    return res;
  }
  if (action === 'hist-delete-selected') {
    const rows = await resolveHistoryRefs(call, selectedIds, extra.query);
    if (!rows.length) throw Error(__i18nT('v3.bridge.47c6756b'));
    const res = await call('history:manage', 'delete', { rows });
    const failure = res?.deleted?.find((r: { ok?: boolean; error?: string }) => !r.ok);
    if (failure) throw Error(failure.error || __i18nT('v3.bridge.789ccb01'));
    return res;
  }
  if (action === 'budget-refresh') return ipc('budget:getStatus');
  if (action === 'voice-tts-test') return ipc('voice:tts:speak', __i18nT('v3.bridge.972a3d1b'));
  if (action === 'mcp-delete') return ipc('mcp:removeServer', target);
  if (action === 'email-test') return ipc('email:connect');
  if (action === 'email-poll') return ipc('email:fetchNew');
  if (action === 'remote-tor-start') return ipc('remoteTor:start');
  if (action === 'remote-tor-stop') return ipc('remoteTor:stop');
  if (action === 'device-pair') return ipc('remote:invoke', 'device.createPairCode', {});
  if (action === 'device-revoke') return ipc('remote:invoke', 'device.revoke', { id: target });
  if (action === 'plugin-uninstall') return ipc('plugins:uninstall', target);
  if (action === 'runtime-host') return ipc('runtime:setLocation', 'host');
  if (action === 'runtime-vm') return ipc('runtime:setLocation', 'vm');
  if (action === 'voice-delete') return ipc('resources:voiceModels:delete', target);
  if (action === 'component-delete') return ipc('resources:components:delete', target);
  if (action === 'logs-clear') return call('logs:request', 'clear', {});
  if (action === 'updates-check') {
    const res = await ipc('updates:check');
    return { ok: true, __checkResult: res };
  }
  if (action === 'updates-open-release') {
    const settings = await call('getSettings').catch(() => ({}));
    const url = settings?.updates?.lastResult?.htmlUrl;
    return ipc(
      'updates:openRelease',
      url || 'https://github.com/B5-Software/Could-I-Be-Your-Partner/releases',
    );
  }
  if (action === 'updates-install') return ipc('updates:install');
  return null;
}

module.exports = {
  sectionData,
  sectionForm,
  handleSectionFormSubmit,
  handleRichSectionAction,
  maskSecrets,
};
