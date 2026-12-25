/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT } = require('../shared/i18n.cjs') as {
  t: (key: string, second?: unknown, third?: unknown) => string;
};

// Pure-Node V3 Wallet suite covering all 9 wallet sub-tabs and write-only FormDialogs
// verified against src/main/services/wallet/index.js and its sub-modules.
// NEVER echoes passwords, private keys, or mnemonics into section state, logs, or rows.

type Call = (method: string, ...args: unknown[]) => Promise<any>;
interface BtnOptions {
  primary?: boolean;
  danger?: boolean;
}
interface WalletTab {
  id: string;
  label: string;
}
interface WalletRecord {
  id?: string;
  name?: string;
  label?: string;
  chain?: string;
  address?: string;
  watchOnly?: boolean;
  unlocked?: boolean;
}
interface AssetRecord {
  id?: string;
  symbol?: string;
  name?: string;
  chain?: string;
  balance?: unknown;
}
interface TxRecord {
  id?: string;
  hash?: string;
  kind?: string;
  to?: string;
  summary?: string;
  value?: unknown;
  amount?: unknown;
  status?: string;
}
interface PeriodRecord {
  id?: string;
  period?: string;
  label?: string;
  spent?: unknown;
  total?: unknown;
}
interface PortfolioRecord {
  id?: string;
  name?: string;
  wallets?: unknown[];
  status?: string;
}
interface ScopeRecord {
  id?: string;
  name?: string;
  agent?: string;
  summary?: string;
  chains?: unknown[];
}
interface NetworkRecord {
  id?: string;
  chainId?: string | number;
  name?: string;
  rpcUrl?: string;
  enabled?: boolean;
}
interface AppRecord {
  id?: string;
  origin?: string;
  name?: string;
}
interface SignRecord {
  id?: string;
  wallet?: string;
  origin?: string;
  preview?: string;
  ts?: string | number;
  status?: string;
}

const safeStr = (v: unknown, max = 200) => String(v ?? '').slice(0, max);

const WALLET_TABS: WalletTab[] = [
  { id: 'accounts', label: __i18nT('v3.bridge.56822687') },
  { id: 'assets', label: __i18nT('v3.bridge.785d1c38') },
  { id: 'tx', label: __i18nT('v3.bridge.021e08bd') },
  { id: 'policy', label: __i18nT('v3.bridge.f4375090') },
  { id: 'portfolios', label: __i18nT('v3.bridge.13fa80de') },
  { id: 'scopes', label: __i18nT('v3.bridge.9325ecc5') },
  { id: 'networks', label: __i18nT('v3.cat.network') },
  { id: 'dapps', label: __i18nT('v3.bridge.a4b6ad94') },
  { id: 'sign', label: __i18nT('v3.bridge.746210d2') },
];

const btn = (label: string, action: string, target: unknown = '', opts: BtnOptions = {}) => ({
  label,
  action,
  target: String(target),
  primary: !!opts.primary,
  danger: !!opts.danger,
});

function maskAddr(addr: unknown) {
  const s = String(addr || '');
  return s.length > 16 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s;
}

async function walletSection(call: Call, tab = 'accounts') {
  const active = WALLET_TABS.some((t) => t.id === tab) ? tab : 'accounts';
  const base = {
    category: 'wallet',
    title: __i18nT('v3.bridge.e9eda212'),
    tabs: WALLET_TABS,
    active_tab: active,
    status: '',
    error: '',
    loading: false,
    kpis: [],
    toolbar: [],
    rows: [],
  };

  try {
    switch (active) {
      case 'accounts': {
        const [list, halt] = await Promise.all([
          call('wallet:request', 'list', {}).catch(() => ({ wallets: [] })),
          call('wallet:request', 'emergency.status', {}).catch(() => null),
        ]);
        const wallets = Array.isArray(list?.wallets) ? list.wallets : [];
        const unlockedCount = wallets.filter((w: WalletRecord) => w.unlocked).length;
        const halted = !!halt?.halted;
        return {
          ...base,
          status: halted ? __i18nT('v3.bridge.e4179fba') : __i18nT('v3.bridge.5eb58a71'),
          kpis: [
            { label: __i18nT('v3.bridge.97bad9e6'), value: String(wallets.length) },
            {
              label: __i18nT('v3.bridge.59c3eda1'),
              value: String(unlockedCount),
              tone: unlockedCount > 0 ? 'green' : '',
            },
            {
              label: __i18nT('v3.bridge.ac144b1b'),
              value: halted ? __i18nT('v3.bridge.9cbf1f64') : __i18nT('v3.bridge.f78d037a'),
              tone: halted ? 'danger' : 'green',
            },
          ],
          toolbar: [
            btn(__i18nT('v3.bridge.0822bc43'), 'wallet-create', '', { primary: true }),
            btn(__i18nT('v3.bridge.fb27003d'), 'wallet-import', ''),
            btn(__i18nT('v3.bridge.867ce937'), 'wallet-watch', ''),
            btn(
              halted ? __i18nT('v3.bridge.f3c53bed') : __i18nT('v3.bridge.0b49f798'),
              halted ? 'wallet-halt-reset' : 'wallet-halt',
              '',
              { danger: !halted },
            ),
          ],
          rows: wallets.map((w: WalletRecord) => ({
            id: safeStr(w.id),
            label: safeStr(w.name || w.label || w.id),
            detail: `${safeStr(w.chain || 'evm')} · ${maskAddr(w.address)} · ${w.watchOnly ? __i18nT('v3.bridge.e3d8a56f') : w.unlocked ? __i18nT('v3.bridge.59c3eda1') : __i18nT('v3.bridge.3cc7a5af')}`,
            badge: w.unlocked ? __i18nT('v3.bridge.59c3eda1') : __i18nT('v3.bridge.3cc7a5af'),
            tone: w.unlocked ? 'green' : '',
            actions: w.watchOnly
              ? [btn(__i18nT('ui.mcp.remove'), 'wallet-watch-remove', w.id, { danger: true })]
              : [
                  btn(
                    w.unlocked ? __i18nT('cad.layer.locked') : __i18nT('v3.bridge.eb7cf7b7'),
                    w.unlocked ? 'wallet-lock' : 'wallet-unlock',
                    w.id,
                  ),
                  btn(__i18nT('v3.bridge.bb974d30'), 'wallet-password', w.id),
                ],
          })),
        };
      }
      case 'assets': {
        const res = await call('wallet:request', 'assets', {}).catch(() => ({ assets: [] }));
        const assets = Array.isArray(res?.assets) ? res.assets : Array.isArray(res) ? res : [];
        return {
          ...base,
          toolbar: [
            btn(__i18nT('v3.bridge.22e94ff9'), 'wallet-discover-assets', '', { primary: true }),
            btn(__i18nT('panel.walletAllowance.allowanceRead'), 'wallet-allowances', ''),
          ],
          rows: assets.map((a: AssetRecord, i: number) => ({
            id: safeStr(a.id || a.symbol || i),
            label: `${safeStr(a.symbol || a.name)} (${safeStr(a.chain || '')})`,
            detail: __i18nT('v3.bridgeFmt.de7c2ee8', { p0: safeStr(a.balance ?? '0') }),
          })),
        };
      }
      case 'tx': {
        const hist = await call('wallet:request', 'history', {}).catch(() => ({ items: [] }));
        const list = Array.isArray(hist?.items)
          ? hist.items
          : Array.isArray(hist?.intents)
            ? hist.intents
            : Array.isArray(hist)
              ? hist
              : [];
        return {
          ...base,
          toolbar: [btn(__i18nT('v3.bridge.06091f4a'), 'wallet-tx-prepare', '', { primary: true })],
          rows: list.slice(0, 30).map((it: TxRecord) => ({
            id: safeStr(it.id || it.hash),
            label: `${safeStr(it.kind || 'tx')} · ${maskAddr(it.to || it.summary || '')}`,
            detail: `${safeStr(it.value || it.amount || '')} · ${safeStr(it.status || '')}`,
            badge: safeStr(it.status || ''),
            actions:
              it.status === 'pending'
                ? [
                    btn(__i18nT('v3.bridge.62e26d21'), 'wallet-intent-approve', it.id, {
                      primary: true,
                    }),
                    btn(__i18nT('ui.tui.deny'), 'wallet-intent-deny', it.id, { danger: true }),
                  ]
                : [],
          })),
        };
      }
      case 'policy': {
        const [usage, periods] = await Promise.all([
          call('wallet:request', 'policy.usage', {}).catch(() => ({})),
          call('wallet:request', 'period.history', {}).catch(() => ({ items: [] })),
        ]);
        const list = Array.isArray(periods?.items)
          ? periods.items
          : Array.isArray(periods)
            ? periods
            : [];
        return {
          ...base,
          toolbar: [
            btn(__i18nT('v3.bridge.9ff89c77'), 'wallet-policy-revoke', '', { danger: true }),
          ],
          kpis: [
            {
              label: __i18nT('v3.bridge.c5d7bd13'),
              value: safeStr(usage?.spent ?? usage?.total ?? '0'),
            },
            { label: __i18nT('v3.ui.9f365c36'), value: safeStr(usage?.perTxLimit ?? '—') },
            { label: __i18nT('v3.bridge.7569e6c5'), value: safeStr(usage?.periodLimit ?? '—') },
          ],
          rows: list.slice(0, 20).map((p: PeriodRecord, i: number) => ({
            id: safeStr(p.id || i),
            label: safeStr(p.period || p.label || __i18nT('v3.bridgeFmt.2156cd90', { p0: i + 1 })),
            detail: __i18nT('v3.bridgeFmt.d924fe99', { p0: safeStr(p.spent ?? p.total ?? 0) }),
          })),
        };
      }
      case 'portfolios': {
        const res = await call('wallet:request', 'portfolio.list', {}).catch(() => ({ items: [] }));
        const list = Array.isArray(res?.portfolios)
          ? res.portfolios
          : Array.isArray(res?.items)
            ? res.items
            : Array.isArray(res)
              ? res
              : [];
        return {
          ...base,
          toolbar: [btn(__i18nT('v3.bridge.98ac7915'), 'refresh', '')],
          rows: list.map((p: PortfolioRecord) => ({
            id: safeStr(p.id),
            label: safeStr(p.name || p.id),
            detail: __i18nT('v3.bridgeFmt.9b13d0a0', {
              p0: (p.wallets || []).length,
              p1: safeStr(p.status || ''),
            }),
          })),
        };
      }
      case 'scopes': {
        const res = await call('wallet:request', 'scope.list', {}).catch(() => ({ items: [] }));
        const list = Array.isArray(res?.scopes)
          ? res.scopes
          : Array.isArray(res?.items)
            ? res.items
            : Array.isArray(res)
              ? res
              : [];
        return {
          ...base,
          rows: list.map((sc: ScopeRecord) => ({
            id: safeStr(sc.id),
            label: safeStr(sc.name || sc.agent || sc.id),
            detail: safeStr(sc.summary || (sc.chains || []).join(', ')),
            actions: [
              btn(__i18nT('v3.bridge.130448bc'), 'wallet-scope-pause', sc.id, { danger: true }),
            ],
          })),
        };
      }
      case 'networks': {
        const res = await call('wallet:request', 'network.list', {}).catch(() => ({
          networks: [],
        }));
        const list = Array.isArray(res?.networks)
          ? res.networks
          : Array.isArray(res?.items)
            ? res.items
            : Array.isArray(res)
              ? res
              : [];
        return {
          ...base,
          rows: list.map((n: NetworkRecord) => ({
            id: safeStr(n.id || n.chainId),
            label: safeStr(n.name || n.id),
            detail: `Chain ID ${safeStr(n.chainId)} · ${safeStr(n.rpcUrl || '')}`,
            badge:
              n.enabled === false ? __i18nT('v3.bridge.d989e551') : __i18nT('v3.bridge.d4e9ca3d'),
            actions: [
              btn(__i18nT('v3.bridge.b5ef40a2'), 'wallet-network-probe', n.id || n.chainId),
            ],
          })),
        };
      }
      case 'dapps': {
        const [apps, br] = await Promise.all([
          call('wallet:request', 'app.list', {}).catch(() => ({ items: [] })),
          call('wallet:request', 'browser.status', {}).catch(() => ({})),
        ]);
        const list = Array.isArray(apps?.apps)
          ? apps.apps
          : Array.isArray(apps?.items)
            ? apps.items
            : Array.isArray(apps)
              ? apps
              : [];
        return {
          ...base,
          status: __i18nT('v3.bridgeFmt.938cca63', {
            p0: br?.running ? __i18nT('v3.bridge.running') : __i18nT('v3.bridge.stopped'),
          }),
          toolbar: [
            btn(
              br?.running ? __i18nT('v3.bridge.88bd2441') : __i18nT('v3.bridge.adb7042d'),
              br?.running ? 'wallet-browser-stop' : 'wallet-browser-start',
              '',
              { primary: !br?.running },
            ),
          ],
          rows: list.map((d: AppRecord) => ({
            id: safeStr(d.origin || d.id),
            label: safeStr(d.name || d.origin || d.id),
            detail: safeStr(d.origin || ''),
            actions: [
              btn(__i18nT('v3.ui.b31883bd'), 'wallet-app-revoke', d.origin || d.id, {
                danger: true,
              }),
            ],
          })),
        };
      }
      case 'sign': {
        const res = await call('wallet:request', 'message.list', {}).catch(() => ({ items: [] }));
        const list = Array.isArray(res?.messages)
          ? res.messages
          : Array.isArray(res?.items)
            ? res.items
            : Array.isArray(res)
              ? res
              : [];
        return {
          ...base,
          rows: list.slice(0, 20).map((s: SignRecord, i: number) => ({
            id: safeStr(s.id || i),
            label: safeStr(s.wallet || s.origin || __i18nT('v3.bridge.a3cd2668')),
            detail: safeStr(s.preview || s.ts || ''),
            badge: safeStr(s.status || ''),
            actions:
              s.status === 'pending'
                ? [
                    btn(__i18nT('v3.bridge.62e26d21'), 'wallet-msg-approve', s.id, {
                      primary: true,
                    }),
                    btn(__i18nT('ui.tui.deny'), 'wallet-msg-deny', s.id, { danger: true }),
                  ]
                : [],
          })),
        };
      }
      default:
        return base;
    }
  } catch (e) {
    return { ...base, error: safeStr((e as { message?: unknown }).message) };
  }
}

function walletForm(action: string, target = '') {
  switch (action) {
    case 'wallet-create':
      return {
        category: 'wallet',
        action,
        title: __i18nT('v3.bridge.40754f87'),
        submit_label: __i18nT('ui.vmFiles.create'),
        fields: [
          {
            name: 'name',
            label: __i18nT('v3.bridge.00c46e02'),
            kind: 'text',
            required: true,
            placeholder: __i18nT('v3.bridge.9a0017f7'),
          },
          {
            name: 'chain',
            label: __i18nT('v3.bridge.9a768762'),
            kind: 'select',
            value: 'evm',
            options: [
              { value: 'evm', label: 'EVM (ETH/Base)' },
              { value: 'solana', label: 'Solana' },
            ],
          },
          {
            name: 'password',
            label: __i18nT('v3.bridge.da6ffbf4'),
            kind: 'password',
            required: true,
            secret: true,
          },
        ],
      };
    case 'wallet-import':
      return {
        category: 'wallet',
        action,
        title: __i18nT('v3.bridge.d6ae891b'),
        submit_label: __i18nT('cad.imported'),
        fields: [
          { name: 'name', label: __i18nT('ui.entropy.name'), kind: 'text', required: true },
          {
            name: 'secret',
            label: __i18nT('v3.bridge.d787437d'),
            kind: 'password',
            required: true,
            secret: true,
          },
          {
            name: 'password',
            label: __i18nT('v3.bridge.da6ffbf4'),
            kind: 'password',
            required: true,
            secret: true,
          },
        ],
      };
    case 'wallet-watch':
      return {
        category: 'wallet',
        action,
        title: __i18nT('v3.bridge.867ce937'),
        submit_label: __i18nT('v3.bridge.94191ce2'),
        fields: [
          { name: 'name', label: __i18nT('v3.bridge.90f8a65c'), kind: 'text', required: true },
          {
            name: 'address',
            label: __i18nT('panel.walletAssets.walletAddress'),
            kind: 'text',
            required: true,
          },
        ],
      };
    case 'wallet-unlock':
      return {
        category: 'wallet',
        action,
        target,
        title: __i18nT('v3.bridge.3f391b01'),
        submit_label: __i18nT('v3.bridge.eb7cf7b7'),
        fields: [
          {
            name: 'password',
            label: __i18nT('v3.bridge.bbc0278f'),
            kind: 'password',
            required: true,
            secret: true,
          },
        ],
      };
    case 'wallet-password':
      return {
        category: 'wallet',
        action,
        target,
        title: __i18nT('v3.bridge.93b5d097'),
        submit_label: __i18nT('ui.modal.save'),
        fields: [
          {
            name: 'oldPassword',
            label: __i18nT('v3.bridge.2bd80322'),
            kind: 'password',
            required: true,
            secret: true,
          },
          {
            name: 'newPassword',
            label: __i18nT('v3.bridge.d22c9c00'),
            kind: 'password',
            required: true,
            secret: true,
          },
        ],
      };
    case 'wallet-halt-reset':
      return {
        category: 'wallet',
        action,
        title: __i18nT('v3.bridge.b0fd4996'),
        danger: true,
        submit_label: __i18nT('v3.bridge.5213088e'),
        fields: [
          { name: 'info', label: '', kind: 'info', value: __i18nT('v3.bridge.e36fb59b') },
          {
            name: 'confirm',
            label: __i18nT('v3.bridge.8c3afd3c'),
            kind: 'text',
            required: true,
            placeholder: 'RESET LIVE',
          },
        ],
      };
    case 'wallet-tx-prepare':
      return {
        category: 'wallet',
        action,
        title: __i18nT('v3.bridge.c919b8e3'),
        submit_label: __i18nT('v3.bridge.62622410'),
        fields: [
          { name: 'walletId', label: __i18nT('v3.bridge.b95663db'), kind: 'text', required: true },
          { name: 'to', label: __i18nT('v3.bridge.a339fefd'), kind: 'text', required: true },
          { name: 'amount', label: __i18nT('v3.bridge.34943c40'), kind: 'text', required: true },
          { name: 'asset', label: __i18nT('v3.bridge.21266bd5'), kind: 'text', value: 'ETH' },
        ],
      };
    default:
      return null;
  }
}

async function handleWalletAction(
  call: Call,
  action: string,
  target: string,
  values: Record<string, unknown> | null = null,
) {
  if (!values) {
    if (action === 'wallet-lock') return call('wallet:request', 'lock', { id: target });
    if (action === 'wallet-watch-remove')
      return call('wallet:request', 'watch.remove', { id: target });
    if (action === 'wallet-halt')
      return call('wallet:request', 'emergency.halt', { reason: 'manual-v3' });
    if (action === 'wallet-discover-assets') return call('wallet:request', 'asset.discover', {});
    if (action === 'wallet-allowances') return call('wallet:request', 'allowance.discover', {});
    if (action === 'wallet-intent-approve')
      return call('wallet:request', 'intent.approve', { id: target });
    if (action === 'wallet-intent-deny')
      return call('wallet:request', 'intent.deny', { id: target });
    if (action === 'wallet-policy-revoke')
      return call('wallet:request', 'policy.revoke', { id: target });
    if (action === 'wallet-scope-pause')
      return call('wallet:request', 'scope.pause', { id: target });
    if (action === 'wallet-network-probe')
      return call('wallet:request', 'network.probe', { id: target });
    if (action === 'wallet-app-revoke')
      return call('wallet:request', 'app.revoke', { origin: target });
    if (action === 'wallet-browser-start') return call('wallet:request', 'browser.start', {});
    if (action === 'wallet-browser-stop') return call('wallet:request', 'browser.stop', {});
    if (action === 'wallet-msg-approve')
      return call('wallet:request', 'message.approve', { id: target });
    if (action === 'wallet-msg-deny') return call('wallet:request', 'message.deny', { id: target });
    const form = walletForm(action, target);
    if (form) return { __openForm: form };
    return { ok: true };
  }
  switch (action) {
    case 'wallet-create':
      return call('wallet:request', 'create', {
        name: values.name,
        chain: values.chain,
        password: values.password,
      });
    case 'wallet-import':
      return call('wallet:request', 'import', {
        name: values.name,
        secret: values.secret,
        password: values.password,
      });
    case 'wallet-watch':
      return call('wallet:request', 'watch.add', { name: values.name, address: values.address });
    case 'wallet-unlock':
      return call('wallet:request', 'unlock', { id: target, password: values.password });
    case 'wallet-password':
      return call('wallet:request', 'password.change', {
        id: target,
        oldPassword: values.oldPassword,
        newPassword: values.newPassword,
      });
    case 'wallet-halt-reset':
      if (values.confirm !== 'RESET LIVE') throw Error(__i18nT('v3.bridge.146d1fad'));
      return call('wallet:request', 'emergency.reset', { confirm: values.confirm });
    case 'wallet-tx-prepare':
      return call('wallet:request', 'transaction.prepare', {
        walletId: values.walletId,
        to: values.to,
        amount: values.amount,
        asset: values.asset,
      });
    default:
      throw Error(__i18nT('v3.bridgeFmt.059aeb6d', { p0: action }));
  }
}

module.exports = { walletSection, walletForm, handleWalletAction };
