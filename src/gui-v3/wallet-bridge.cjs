/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Pure-Node V3 Wallet suite covering all 9 wallet sub-tabs and write-only FormDialogs
// verified against src/main/services/wallet/index.js and its sub-modules.
// NEVER echoes passwords, private keys, or mnemonics into section state, logs, or rows.

const safeStr = (v, max = 200) => String(v ?? '').slice(0, max);

const WALLET_TABS = [
  { id: 'accounts', label: '账户与急停' },
  { id: 'assets', label: '资产与授权' },
  { id: 'tx', label: '转账与意图' },
  { id: 'policy', label: '策略与周期' },
  { id: 'portfolios', label: '组合与监控' },
  { id: 'scopes', label: 'Agent 作用域' },
  { id: 'networks', label: '网络' },
  { id: 'dapps', label: 'dApp 与浏览器' },
  { id: 'sign', label: '签名消息' },
];

const btn = (label, action, target = '', opts = {}) => ({
  label,
  action,
  target: String(target),
  primary: !!opts.primary,
  danger: !!opts.danger,
});

function maskAddr(addr) {
  const s = String(addr || '');
  return s.length > 16 ? `${s.slice(0, 8)}…${s.slice(-6)}` : s;
}

async function walletSection(call, tab = 'accounts') {
  const active = WALLET_TABS.some((t) => t.id === tab) ? tab : 'accounts';
  const base = {
    category: 'wallet',
    title: '加密钱包与签名管理',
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
        const unlockedCount = wallets.filter((w) => w.unlocked).length;
        const halted = !!halt?.halted;
        return {
          ...base,
          status: halted ? '紧急急停已激活：所有签名已被阻断' : '钱包服务正常',
          kpis: [
            { label: '钱包总数', value: String(wallets.length) },
            { label: '已解锁', value: String(unlockedCount), tone: unlockedCount > 0 ? 'green' : '' },
            { label: '急停状态', value: halted ? '已急停' : '正常', tone: halted ? 'danger' : 'green' },
          ],
          toolbar: [
            btn('新建钱包', 'wallet-create', '', { primary: true }),
            btn('导入私钥/助记词', 'wallet-import', ''),
            btn('添加观察地址', 'wallet-watch', ''),
            btn(halted ? '解除急停' : '紧急急停', halted ? 'wallet-halt-reset' : 'wallet-halt', '', { danger: !halted }),
          ],
          rows: wallets.map((w) => ({
            id: safeStr(w.id),
            label: safeStr(w.name || w.label || w.id),
            detail: `${safeStr(w.chain || 'evm')} · ${maskAddr(w.address)} · ${w.watchOnly ? '观察' : w.unlocked ? '已解锁' : '已锁定'}`,
            badge: w.unlocked ? '已解锁' : '已锁定',
            tone: w.unlocked ? 'green' : '',
            actions: w.watchOnly
              ? [btn('删除', 'wallet-watch-remove', w.id, { danger: true })]
              : [
                  btn(w.unlocked ? '锁定' : '解锁', w.unlocked ? 'wallet-lock' : 'wallet-unlock', w.id),
                  btn('改密', 'wallet-password', w.id),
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
            btn('发现资产', 'wallet-discover-assets', '', { primary: true }),
            btn('查询授权', 'wallet-allowances', ''),
          ],
          rows: assets.map((a, i) => ({
            id: safeStr(a.id || a.symbol || i),
            label: `${safeStr(a.symbol || a.name)} (${safeStr(a.chain || '')})`,
            detail: `余额: ${safeStr(a.balance ?? '0')}`,
          })),
        };
      }
      case 'tx': {
        const hist = await call('wallet:request', 'history', {}).catch(() => ({ items: [] }));
        const list = Array.isArray(hist?.items) ? hist.items : Array.isArray(hist?.intents) ? hist.intents : Array.isArray(hist) ? hist : [];
        return {
          ...base,
          toolbar: [btn('准备转账', 'wallet-tx-prepare', '', { primary: true })],
          rows: list.slice(0, 30).map((it) => ({
            id: safeStr(it.id || it.hash),
            label: `${safeStr(it.kind || 'tx')} · ${maskAddr(it.to || it.summary || '')}`,
            detail: `${safeStr(it.value || it.amount || '')} · ${safeStr(it.status || '')}`,
            badge: safeStr(it.status || ''),
            actions: it.status === 'pending' ? [
              btn('批准', 'wallet-intent-approve', it.id, { primary: true }),
              btn('拒绝', 'wallet-intent-deny', it.id, { danger: true }),
            ] : [],
          })),
        };
      }
      case 'policy': {
        const [usage, periods] = await Promise.all([
          call('wallet:request', 'policy.usage', {}).catch(() => ({})),
          call('wallet:request', 'period.history', {}).catch(() => ({ items: [] })),
        ]);
        const list = Array.isArray(periods?.items) ? periods.items : Array.isArray(periods) ? periods : [];
        return {
          ...base,
          toolbar: [btn('撤销当前策略', 'wallet-policy-revoke', '', { danger: true })],
          kpis: [
            { label: '已用额度', value: safeStr(usage?.spent ?? usage?.total ?? '0') },
            { label: '单笔上限', value: safeStr(usage?.perTxLimit ?? '—') },
            { label: '周期上限', value: safeStr(usage?.periodLimit ?? '—') },
          ],
          rows: list.slice(0, 20).map((p, i) => ({
            id: safeStr(p.id || i),
            label: safeStr(p.period || p.label || `周期 ${i + 1}`),
            detail: `消耗: ${safeStr(p.spent ?? p.total ?? 0)}`,
          })),
        };
      }
      case 'portfolios': {
        const res = await call('wallet:request', 'portfolio.list', {}).catch(() => ({ items: [] }));
        const list = Array.isArray(res?.portfolios) ? res.portfolios : Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
        return {
          ...base,
          toolbar: [btn('刷新组合', 'refresh', '')],
          rows: list.map((p) => ({
            id: safeStr(p.id),
            label: safeStr(p.name || p.id),
            detail: `${(p.wallets || []).length} 个钱包 · ${safeStr(p.status || '')}`,
          })),
        };
      }
      case 'scopes': {
        const res = await call('wallet:request', 'scope.list', {}).catch(() => ({ items: [] }));
        const list = Array.isArray(res?.scopes) ? res.scopes : Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
        return {
          ...base,
          rows: list.map((sc) => ({
            id: safeStr(sc.id),
            label: safeStr(sc.name || sc.agent || sc.id),
            detail: safeStr(sc.summary || (sc.chains || []).join(', ')),
            actions: [btn('暂停', 'wallet-scope-pause', sc.id, { danger: true })],
          })),
        };
      }
      case 'networks': {
        const res = await call('wallet:request', 'network.list', {}).catch(() => ({ networks: [] }));
        const list = Array.isArray(res?.networks) ? res.networks : Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
        return {
          ...base,
          rows: list.map((n) => ({
            id: safeStr(n.id || n.chainId),
            label: safeStr(n.name || n.id),
            detail: `Chain ID ${safeStr(n.chainId)} · ${safeStr(n.rpcUrl || '')}`,
            badge: n.enabled === false ? '停用' : '启用',
            actions: [btn('探测', 'wallet-network-probe', n.id || n.chainId)],
          })),
        };
      }
      case 'dapps': {
        const [apps, br] = await Promise.all([
          call('wallet:request', 'app.list', {}).catch(() => ({ items: [] })),
          call('wallet:request', 'browser.status', {}).catch(() => ({})),
        ]);
        const list = Array.isArray(apps?.apps) ? apps.apps : Array.isArray(apps?.items) ? apps.items : Array.isArray(apps) ? apps : [];
        return {
          ...base,
          status: `浏览器连接器: ${br?.running ? '运行中' : '已停止'}`,
          toolbar: [btn(br?.running ? '停止连接器' : '启动连接器', br?.running ? 'wallet-browser-stop' : 'wallet-browser-start', '', { primary: !br?.running })],
          rows: list.map((d) => ({
            id: safeStr(d.origin || d.id),
            label: safeStr(d.name || d.origin || d.id),
            detail: safeStr(d.origin || ''),
            actions: [btn('撤销授权', 'wallet-app-revoke', d.origin || d.id, { danger: true })],
          })),
        };
      }
      case 'sign': {
        const res = await call('wallet:request', 'message.list', {}).catch(() => ({ items: [] }));
        const list = Array.isArray(res?.messages) ? res.messages : Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
        return {
          ...base,
          rows: list.slice(0, 20).map((s, i) => ({
            id: safeStr(s.id || i),
            label: safeStr(s.wallet || s.origin || '待签消息'),
            detail: safeStr(s.preview || s.ts || ''),
            badge: safeStr(s.status || ''),
            actions: s.status === 'pending' ? [
              btn('批准', 'wallet-msg-approve', s.id, { primary: true }),
              btn('拒绝', 'wallet-msg-deny', s.id, { danger: true }),
            ] : [],
          })),
        };
      }
      default:
        return base;
    }
  } catch (e) {
    return { ...base, error: safeStr(e.message) };
  }
}

function walletForm(action, target = '') {
  switch (action) {
    case 'wallet-create':
      return {
        category: 'wallet',
        action,
        title: '新建加密钱包',
        submit_label: '创建',
        fields: [
          { name: 'name', label: '钱包名称', kind: 'text', required: true, placeholder: '主钱包' },
          { name: 'chain', label: '链类型', kind: 'select', value: 'evm', options: [{ value: 'evm', label: 'EVM (ETH/Base)' }, { value: 'solana', label: 'Solana' }] },
          { name: 'password', label: '加密密码', kind: 'password', required: true, secret: true },
        ],
      };
    case 'wallet-import':
      return {
        category: 'wallet',
        action,
        title: '导入钱包',
        submit_label: '导入',
        fields: [
          { name: 'name', label: '名称', kind: 'text', required: true },
          { name: 'secret', label: '私钥或助记词', kind: 'password', required: true, secret: true },
          { name: 'password', label: '加密密码', kind: 'password', required: true, secret: true },
        ],
      };
    case 'wallet-watch':
      return {
        category: 'wallet',
        action,
        title: '添加观察地址',
        submit_label: '添加',
        fields: [
          { name: 'name', label: '备注名称', kind: 'text', required: true },
          { name: 'address', label: '钱包地址', kind: 'text', required: true },
        ],
      };
    case 'wallet-unlock':
      return {
        category: 'wallet',
        action,
        target,
        title: '解锁钱包',
        submit_label: '解锁',
        fields: [{ name: 'password', label: '钱包密码', kind: 'password', required: true, secret: true }],
      };
    case 'wallet-password':
      return {
        category: 'wallet',
        action,
        target,
        title: '修改钱包密码',
        submit_label: '保存',
        fields: [
          { name: 'oldPassword', label: '原密码', kind: 'password', required: true, secret: true },
          { name: 'newPassword', label: '新密码', kind: 'password', required: true, secret: true },
        ],
      };
    case 'wallet-halt-reset':
      return {
        category: 'wallet',
        action,
        title: '解除紧急急停',
        danger: true,
        submit_label: '确认解除',
        fields: [
          { name: 'info', label: '', kind: 'info', value: '请输入 RESET LIVE 以确认恢复实盘签名能力。' },
          { name: 'confirm', label: '确认短语', kind: 'text', required: true, placeholder: 'RESET LIVE' },
        ],
      };
    case 'wallet-tx-prepare':
      return {
        category: 'wallet',
        action,
        title: '准备转账交易',
        submit_label: '生成交易意图',
        fields: [
          { name: 'walletId', label: '源钱包 ID', kind: 'text', required: true },
          { name: 'to', label: '目标地址', kind: 'text', required: true },
          { name: 'amount', label: '金额', kind: 'text', required: true },
          { name: 'asset', label: '资产符号', kind: 'text', value: 'ETH' },
        ],
      };
    default:
      return null;
  }
}

async function handleWalletAction(call, action, target, values = null) {
  if (!values) {
    if (action === 'wallet-lock') return call('wallet:request', 'lock', { id: target });
    if (action === 'wallet-watch-remove') return call('wallet:request', 'watch.remove', { id: target });
    if (action === 'wallet-halt') return call('wallet:request', 'emergency.halt', { reason: 'manual-v3' });
    if (action === 'wallet-discover-assets') return call('wallet:request', 'asset.discover', {});
    if (action === 'wallet-allowances') return call('wallet:request', 'allowance.discover', {});
    if (action === 'wallet-intent-approve') return call('wallet:request', 'intent.approve', { id: target });
    if (action === 'wallet-intent-deny') return call('wallet:request', 'intent.deny', { id: target });
    if (action === 'wallet-policy-revoke') return call('wallet:request', 'policy.revoke', { id: target });
    if (action === 'wallet-scope-pause') return call('wallet:request', 'scope.pause', { id: target });
    if (action === 'wallet-network-probe') return call('wallet:request', 'network.probe', { id: target });
    if (action === 'wallet-app-revoke') return call('wallet:request', 'app.revoke', { origin: target });
    if (action === 'wallet-browser-start') return call('wallet:request', 'browser.start', {});
    if (action === 'wallet-browser-stop') return call('wallet:request', 'browser.stop', {});
    if (action === 'wallet-msg-approve') return call('wallet:request', 'message.approve', { id: target });
    if (action === 'wallet-msg-deny') return call('wallet:request', 'message.deny', { id: target });
    const form = walletForm(action, target);
    if (form) return { __openForm: form };
    return { ok: true };
  }
  switch (action) {
    case 'wallet-create':
      return call('wallet:request', 'create', { name: values.name, chain: values.chain, password: values.password });
    case 'wallet-import':
      return call('wallet:request', 'import', { name: values.name, secret: values.secret, password: values.password });
    case 'wallet-watch':
      return call('wallet:request', 'watch.add', { name: values.name, address: values.address });
    case 'wallet-unlock':
      return call('wallet:request', 'unlock', { id: target, password: values.password });
    case 'wallet-password':
      return call('wallet:request', 'password.change', { id: target, oldPassword: values.oldPassword, newPassword: values.newPassword });
    case 'wallet-halt-reset':
      if (values.confirm !== 'RESET LIVE') throw Error('请输入精确的 RESET LIVE');
      return call('wallet:request', 'emergency.reset', { confirm: values.confirm });
    case 'wallet-tx-prepare':
      return call('wallet:request', 'transaction.prepare', { walletId: values.walletId, to: values.to, amount: values.amount, asset: values.asset });
    default:
      throw Error(`不支持的钱包操作: ${action}`);
  }
}

module.exports = { walletSection, walletForm, handleWalletAction };
