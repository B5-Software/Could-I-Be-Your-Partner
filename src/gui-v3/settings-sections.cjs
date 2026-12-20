/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Pure-Node V3 rich sections and FormDialogs for all 45 Settings tabs.
// Delegates `wallet` to wallet-bridge.cjs; NEVER leaks secrets (apiKey, password,
// token, env, privateKey, mnemonic) in RichSection output.
// Every IPC channel here matches src/shared/ipc-capabilities.json.

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { walletSection, handleWalletAction } = require('./wallet-bridge.cjs');
const { formatTriggerSummary, clearAutoMemories } = require('./panels-bridge.cjs');

const safeStr = (v, max = 240) => String(v ?? '').slice(0, max);
const mib = (bytes) => `${(Number(bytes || 0) / 1048576).toFixed(1)} MiB`;
const btn = (label, action, target = '', opts = {}) => ({
  label,
  action,
  target: String(target),
  primary: !!opts.primary,
  danger: !!opts.danger,
  active: !!opts.active,
  disabled: !!opts.disabled,
});

function qrMatrixRows(text) {
  if (!text) return [];
  try {
    const QR = require('qrcode');
    const mat = QR.create(text, { errorCorrectionLevel: 'M' }).modules;
    const rows = [];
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

function maskSecrets(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) return obj.map(maskSecrets);
  const out = {};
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
const historyRef = row => JSON.stringify([row.mode, row.workspacePath || '', row.id]);
async function resolveHistoryRefs(call, selectedIds, query) {
  if (!Array.isArray(selectedIds) || !selectedIds.length) throw Error('请先选择会话');
  const wanted = new Set(selectedIds);
  if (wanted.size > 200) throw Error('一次最多选择 200 条会话');
  const picked = [];
  let offset = 0;
  do {
    const page = await call('history:manage', 'list', { query, offset });
    for (const row of page.rows || []) {
      if (wanted.delete(historyRef(row))) picked.push({ mode: row.mode, id: row.id, workspacePath: row.workspacePath });
    }
    if (!Number.isInteger(page.next) || page.next <= offset) break;
    offset = page.next;
  } while (wanted.size);
  if (wanted.size) throw Error('所选会话已变化，请刷新后重新选择');
  return picked;
}

async function writeDownloadFile(prefix, ext, text) {
  const dir = path.join(os.homedir(), 'Downloads');
  await fsp.mkdir(dir, { recursive: true }).catch(() => {});
  const outFile = path.join(dir, `${prefix}-${Date.now()}.${ext}`);
  await fsp.writeFile(outFile, String(text || ''), 'utf8');
  return outFile;
}

async function avatarSection(call, desktop, category, title) {
  const presets = desktop?.request ? await desktop.request('window:avatarPresets', category).catch(() => []) : [];
  const frames = await call('ipc:invoke', 'avatar-frames:list').catch(() => []);
  const settings = await call('getSettings').catch(() => ({}));
  const currentFrame =
    category === 'babe' ? settings?.babe?.avatarFrame : category === 'user' ? settings?.userProfile?.avatarFrame : settings?.aiPersona?.avatarFrame;
  const avatars = (Array.isArray(frames?.frames) ? frames.frames : Array.isArray(frames) ? frames : []).slice(0, 12).map((f) => ({
    id: safeStr(f.id || f.name),
    label: safeStr(f.label || f.name || f.id),
    group: safeStr(f.group || ''),
    active: String(f.id || f.name) === String(currentFrame || ''),
    svg: safeStr(f.svg || '', 8000),
  }));
  return {
    category,
    title,
    toolbar: [
      btn('生成头像', 'avatar-generate', category, { primary: true }),
      btn('重置头像框', 'avatar-frame', '', {}),
    ],
    chart: avatars.length ? { kind: 'avatar_grid', title: '头像框', avatars } : undefined,
    rows: (Array.isArray(presets?.presets) ? presets.presets : Array.isArray(presets) ? presets : []).slice(0, 10).map((pr) => ({
      id: safeStr(pr.id || pr.name),
      label: safeStr(pr.label || pr.name || pr.id),
      detail: '预设形象',
    })),
  };
}

async function sectionData(call, category, opts = {}, extra = {}) {
  const ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  const desktop = extra.desktop;
  const tab = String(opts.tab || '');
  const query = String(opts.query || '');
  const sec = (title, body = {}) => ({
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
    case 'ai':
      return avatarSection(call, desktop, 'ai', 'AI 形象与头像');
    case 'babe':
      return avatarSection(call, desktop, 'babe', 'Babe 形象与头像');
    case 'user':
      return avatarSection(call, desktop, 'user', '个人头像与资料');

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
        return sec('OAuth 账号连接', {
          active_tab: 'oauth',
          tabs: [{ id: 'pool', label: '模型池' }, { id: 'oauth', label: 'Claude / ChatGPT OAuth' }],
          rows: [
            {
              id: 'claude',
              label: 'Claude 账号',
              detail: claude?.loggedIn ? `已登录 · ${safeStr(claude.account || '')}` : '未登录',
              badge: claude?.loggedIn ? '已连接' : '未连接',
              tone: claude?.loggedIn ? 'green' : '',
              actions: [btn(claude?.loggedIn ? '退出登录' : '登录 Claude', claude?.loggedIn ? 'claude-logout' : 'claude-login', '')],
            },
            {
              id: 'chatgpt',
              label: 'ChatGPT / Codex 账号',
              detail: chatgpt?.loggedIn ? `已登录 · ${safeStr(chatgpt.account || '')}` : '未登录',
              badge: chatgpt?.loggedIn ? '已连接' : '未连接',
              tone: chatgpt?.loggedIn ? 'green' : '',
              actions: [btn(chatgpt?.loggedIn ? '退出登录' : '登录 ChatGPT', chatgpt?.loggedIn ? 'chatgpt-logout' : 'chatgpt-login', '')],
            },
          ],
        });
      }
      return sec('模型池管理', {
        active_tab: 'pool',
        tabs: [{ id: 'pool', label: '模型池' }, { id: 'oauth', label: 'Claude / ChatGPT OAuth' }],
        toolbar: [
          btn('添加模型', 'llm-add', '', { primary: true }),
          btn('测试当前连接', 'llm-test', activeId || ''),
          btn('拉取 Zen 模型', 'zen-fetch', ''),
        ],
        rows: pool.map((m) => ({
          id: safeStr(m.id),
          label: safeStr(m.label || m.model),
          detail: `${safeStr(m.provider || 'openai-compat')} · ${safeStr(m.model || '')} · 上下文 ${m.contextLength || '默认'}`,
          badge: m.id === activeId ? '默认模型' : m.enabled === false ? '已停用' : '已启用',
          tone: m.id === activeId ? 'accent' : m.enabled === false ? '' : 'green',
          actions: [
            ...(m.id !== activeId && m.enabled !== false ? [btn('设为默认', 'model-default', m.id, { primary: true })] : []),
            btn('编辑', 'llm-edit', m.id),
            btn('删除', 'llm-delete', m.id, { danger: true }),
          ],
        })),
      });
    }

    case 'decision': {
      const d = await ipc('decision:status').catch(() => null);
      return sec('System One 决策模型状态', {
        kpis: [
          { label: '今日调用', value: String(d?.usage?.calls ?? 0) },
          { label: '日期', value: safeStr(d?.usage?.date || '—') },
          { label: '状态', value: d?.enabled ? '启用' : '未启用', tone: d?.enabled ? 'green' : '' },
        ],
      });
    }

    case 'automatic-memory': {
      const res = await ipc('automatic-memory:list', query).catch(() => ({ items: [] }));
      const items = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
      return sec('自动记忆库', {
        searchable: true,
        status: `共 ${items.length} 条自动记忆 · 版本 ${res?.revision ?? 0}`,
        toolbar: [btn('清空自动记忆', 'auto-mem-clear', '', { danger: true })],
        rows: items.slice(0, 40).map((m) => ({
          id: safeStr(m.id),
          label: safeStr(m.category || m.kind || '记忆'),
          detail: safeStr(m.content || m.text || '', 160),
          actions: [btn('删除', 'auto-mem-delete', m.id, { danger: true })],
        })),
      });
    }

    case 'context': {
      const settings = await call('getSettings').catch(() => ({}));
      const maxCtx = Number(settings?.llm?.maxContextLength || 128000);
      const maxOut = Number(settings?.llm?.maxResponseTokens ?? 8192);
      const toolReserve = Number(settings?.toolExposure?.budgetTokens ?? 0);
      return sec('上下文分配概览', {
        chart: {
          kind: 'stacked',
          segments: [
            { label: `输出预留 (${maxOut})`, value: maxOut, color: '#4f8cff' },
            { label: `工具 Schema (${toolReserve})`, value: toolReserve, color: '#f59e0b' },
            { label: '对话与历史', value: Math.max(0, maxCtx - maxOut - toolReserve), color: '#10b981' },
          ],
        },
      });
    }

    case 'artifacts': {
      const res = await call('artifacts:list', { limit: 100, query }).catch(() => ({ items: [] }));
      return sec('对话产物', {
        searchable: true,
        rows: (res?.items || []).map((a) => ({
          id: safeStr(a.id || a.path),
          label: safeStr(a.name || a.filename || a.path),
          detail: `${mib(a.size)} · ${safeStr(a.sessionTitle || a.path || '')}`,
        })),
      });
    }

    case 'history-management': {
      const offset = opts.offset || 0;
      const res = await call('history:manage', 'list', { query, offset });
      return sec('历史记录批量管理与备份', {
        searchable: true,
        multi_select: true,
        status: `${offset + (res.rows.length ? 1 : 0)}–${offset + res.rows.length} / ${res.total}`,
        toolbar: [
          btn('导出 JSON', 'hist-export-json', ''),
          btn('导出 Markdown', 'hist-export-md', ''),
          btn('备份归档', 'hist-backup', '', { primary: true }),
          btn('删除所选', 'hist-delete-selected', '', { danger: true }),
          ...(offset ? [btn('上一页', 'history-page', Math.max(0, offset - 100))] : []),
          ...(res.next != null ? [btn('下一页', 'history-page', res.next)] : []),
        ],
        rows: res.rows.map((h) => ({
          id: historyRef(h),
          label: safeStr(h.title || '未命名会话'),
          detail: `${safeStr(h.mode || 'chat')} · ${h.ts ? new Date(h.ts).toLocaleString() : ''}`,
        })),
      });
    }

    case 'image': {
      const [res, settings] = await Promise.all([ipc('image:providers'), call('getSettings')]);
      const selected = res?.providers?.find(p => p.id === settings?.imageGen?.provider);
      return sec('生图模型提供方', {
        status: safeStr(selected?.label || settings?.imageGen?.provider || '未选择'),
        markdown: safeStr(selected?.hint || selected?.description || ''),
      });
    }

    case 'usage': {
      const [daily, weekly, monthly] = await Promise.all([
        ipc('usage:getRange', 'daily').catch(() => ({})),
        ipc('usage:getRange', 'weekly').catch(() => ({})),
        ipc('usage:getRange', 'monthly').catch(() => ({})),
      ]);
      return sec('Token 与费用统计', {
        kpis: [
          { label: '今日 Token', value: String(daily?.totalTokens ?? 0), sub: `$${Number(daily?.costUSD ?? 0).toFixed(4)}` },
          { label: '本周 Token', value: String(weekly?.totalTokens ?? 0), sub: `$${Number(weekly?.costUSD ?? 0).toFixed(4)}` },
          { label: '本月 Token', value: String(monthly?.totalTokens ?? 0), sub: `$${Number(monthly?.costUSD ?? 0).toFixed(4)}` },
        ],
        chart: {
          kind: 'bars',
          unit: 'tok',
          labels: ['今日', '本周', '本月'],
          values: [Number(daily?.totalTokens || 0), Number(weekly?.totalTokens || 0), Number(monthly?.totalTokens || 0)],
        },
        rows: Object.entries(monthly?.models || {}).map(([name, m]) => ({
          id: safeStr(name),
          label: safeStr(name),
          detail: `${m.total || 0} Token · ${m.count || 0} 次 · $${Number(m.costUSD || 0).toFixed(4)}`,
        })),
      });
    }

    case 'budget': {
      const st = await ipc('budget:getStatus').catch(() => ({}));
      const daily = st?.daily || {};
      const pct = (u, l) => (l > 0 ? Math.min(1, Number(u || 0) / Number(l)) : 0);
      return sec('预算与用量上限', {
        toolbar: [btn('刷新预算', 'budget-refresh', '', { primary: true })],
        chart: {
          kind: 'rings',
          rings: [
            { title: '费用 (USD)', sub: `$${Number(daily.costUSD || 0).toFixed(2)}`, pct: pct(daily.costUSD, daily.limitUSD), tone: 'accent' },
            { title: 'Token', sub: String(daily.tokensUsed || 0), pct: pct(daily.tokensUsed, daily.tokenLimit), tone: 'green' },
            { title: '生图', sub: String(daily.imagesUsed || 0), pct: pct(daily.imagesUsed, daily.imageLimit), tone: 'warn' },
          ],
        },
      });
    }

    case 'voice': {
      const st = await ipc('resources:voiceModels:status').catch(() => ({ models: [] }));
      return sec('语音模型与测试', {
        toolbar: [btn('测试 TTS 播报', 'voice-tts-test', '', { primary: true })],
        rows: (st?.models || []).map((m) => ({
          id: safeStr(m.id),
          label: safeStr(m.label || m.name || m.id),
          detail: m.installed ? '已安装' : m.downloading ? '下载中…' : '未安装',
          badge: m.installed ? '就绪' : '',
          tone: m.installed ? 'green' : '',
        })),
      });
    }

    case 'mcp': {
      const list = await ipc('mcp:listServers').catch(() => []);
      return sec('MCP 服务器管理', {
        toolbar: [btn('新增 MCP 服务器', 'mcp-add', '', { primary: true })],
        rows: (Array.isArray(list) ? list : []).map((m) => ({
          id: safeStr(m.name),
          label: safeStr(m.name),
          detail: `${safeStr(m.status || 'disconnected')} · ${m.toolCount || 0} 个工具`,
          badge: m.status === 'connected' ? '已连接' : '未连接',
          tone: m.status === 'connected' ? 'green' : '',
          actions: [
            btn(m.status === 'connected' ? '断开' : '连接', m.status === 'connected' ? 'mcp-disconnect' : 'mcp-connect', m.name),
            btn('删除', 'mcp-delete', m.name, { danger: true }),
          ],
        })),
      });
    }

    case 'email': {
      const settings = await call('getSettings').catch(() => ({}));
      const em = settings?.email || {};
      return sec('邮箱集成与 2FA', {
        status: em.enabled ? safeStr(em.emailUser || em.imapHost || '已启用') : '未启用',
        toolbar: [btn('测试邮箱连接', 'email-test', '', { primary: true }), btn('立即拉取新邮件', 'email-poll', ''),
          btn(em.totpSecret ? '更换验证器' : '设置验证器', 'totp-setup', '')],
      });
    }

    case 'fedikitten':
    case 'cibypim': {
      const st = await ipc(category === 'fedikitten' ? 'fedikitten:getState' : 'cibypIm:getState');
      if (st?.ok === false) throw Error(st.error);
      const connected = st?.connected || st?.loggedIn;
      return sec(category === 'fedikitten' ? 'FediKitten 社交连接' : 'CIBYP-IM 连接', {
        status: connected ? safeStr(st.displayName || st.username || '已连接') : '未连接',
        toolbar: [connected ? btn('退出登录', 'account-logout', '') : btn('登录', 'account-login', '', { primary: true })],
      });
    }

    case 'webcontrol': {
      const [st, tor, settings] = await Promise.all([
        ipc('webControl:getStatus').catch(() => ({})),
        ipc('remoteTor:status').catch(() => ({})),
        call('getSettings'),
      ]);
      return sec('Web 控制与 Tor 远程入口', {
        status: `WebUI: ${st?.running ? st.url || '运行中' : '已停止'} · Tor: ${tor?.phase || '未启动'}`,
        toolbar: [
          btn(st?.running ? '停止 WebUI' : '启动 WebUI', st?.running ? 'web-stop' : 'web-start', ''),
          btn(settings?.webControl?.totpSecret ? '更换验证器' : '设置验证器', 'totp-setup', ''),
          btn(tor?.phase === 'ready' ? '停止 Tor' : '启动 Tor', tor?.phase === 'ready' ? 'remote-tor-stop' : 'remote-tor-start', ''),
        ],
      });
    }

    case 'devices': {
      const res = await ipc('remote:invoke', 'device.page', { offset: 0, limit: 32 }).catch(() => null);
      return sec('Remote 配对设备', {
        toolbar: [btn('创建配对码', 'device-pair', '', { primary: true })],
        rows: (res?.result?.items || []).map((d) => ({
          id: safeStr(d.id),
          label: safeStr(d.label || d.id),
          detail: d.online ? '在线' : '离线',
          badge: d.online ? '在线' : '离线',
          tone: d.online ? 'green' : '',
          actions: [btn('吊销', 'device-revoke', d.id, { danger: true })],
        })),
      });
    }

    case 'playwright': {
      const res = await ipc('pw:searchBrowsers').catch(() => ({ browsers: [] }));
      return sec('Playwright 浏览器检测', {
        toolbar: [btn('测试启动浏览器', 'playwright-test', '', { primary: true })],
        rows: (res?.browsers || []).map((b, i) => ({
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
      return sec('自动化令牌与任务概览', {
        status: `HTTP 服务端口 ${srv?.serverPort || '未配置'} · 令牌数 ${(srv?.tokens || []).length}`,
        toolbar: [btn('新增 HTTP 令牌', 'auto-token-add', '', { primary: true })],
        rows: tasks.slice(0, 20).map((t) => ({
          id: safeStr(t.id),
          label: safeStr(t.name || t.id),
          detail: formatTriggerSummary(t.trigger),
          badge: t.enabled === false ? '停用' : '启用',
          tone: t.enabled === false ? '' : 'green',
        })),
      });
    }

    case 'plugins': {
      const res = await ipc('plugins:list').catch(() => ({ plugins: [] }));
      return sec('插件管理', {
        toolbar: [btn('安装插件', 'plugin-install', '', { primary: true })],
        rows: (res?.plugins || []).map((p) => ({
          id: safeStr(p.id),
          label: safeStr(p.name || p.id),
          detail: `v${safeStr(p.version || '')} · ${safeStr(p.description || '')}`,
          badge: p.enabled ? '已启用' : '已停用',
          tone: p.enabled ? 'green' : '',
          actions: [
            btn(p.enabled ? '停用' : '启用', p.enabled ? 'plugin-disable' : 'plugin-enable', p.id),
            btn('卸载', 'plugin-uninstall', p.id, { danger: true }),
          ],
        })),
      });
    }

    case 'runtime': {
      const data = await ipc('runtime:getLocation').catch(() => ({}));
      return sec('本机与虚拟机运行环境', {
        kpis: [
          { label: '当前执行位置', value: data?.location === 'vm' ? '虚拟机' : '本机', tone: 'accent' },
          { label: 'VM 状态', value: safeStr(data?.vmState || '未知'), tone: data?.vmReady ? 'green' : '' },
        ],
        toolbar: [
          btn(data?.vmReady ? '停止 VM' : '启动 VM', data?.vmReady ? 'vm-stop' : 'vm-start', '', { primary: !data?.vmReady }),
          btn('切换到本机', 'runtime-host', ''),
          btn('切换到 VM', 'runtime-vm', ''),
        ],
      });
    }

    case 'sandbox': {
      const data = await ipc('sandbox:getStatus').catch(() => ({}));
      return sec('沙箱探针与执行隔离', {
        status: safeStr(data?.status || data?.mode || (data?.available ? '可用' : '已检查')),
        toolbar: [btn('运行沙箱检测', 'sandbox-probe', '', { primary: true })],
      });
    }

    case 'network-privacy': {
      const data = await ipc('privacyTor:status').catch(() => ({}));
      return sec('隐私 Tor 代理', {
        status: `状态: ${safeStr(data?.phase || data?.status || '未启动')}`,
        toolbar: [btn(data?.phase === 'ready' ? '停止 Tor' : '启动 Tor', data?.phase === 'ready' ? 'tor-stop' : 'tor-start', '', { primary: data?.phase !== 'ready' })],
      });
    }

    case 'entropy': {
      const st = await call('entropy:request', 'status', {}).catch(() => ({}));
      return sec('硬件 / 软件熵源观测台', {
        chart: {
          kind: 'observatory',
          source: safeStr(st?.activeSource || 'CSPRNG'),
          bits_ratio: Number(st?.onesRatio ?? 0.5),
          shannon: Number(st?.shannon ?? 7.99),
          seed: Number(st?.seed ?? Date.now()),
        },
        rows: (st?.pools || []).map((pl) => ({
          id: safeStr(pl.id || pl.name),
          label: safeStr(pl.name || pl.id),
          detail: `${safeStr(pl.type || '')} · ${safeStr(pl.status || '')}`,
        })),
      });
    }

    case 'firmware': {
      const data = await call('firmware:request', 'list', {}).catch(() => ({}));
      return sec('Micro 固件与串口设备', {
        status: `固件版本: ${safeStr(data?.firmware?.version || '未知')}`,
        rows: (data?.ports || []).map((p, i) => ({
          id: safeStr(p.path || p.port || i),
          label: safeStr(p.path || p.port || p),
          detail: safeStr(p.manufacturer || '串口设备'),
        })),
      });
    }

    case 'resources': {
      const [vm, comp, lean] = await Promise.all([
        ipc('resources:voiceModels:status').catch(() => ({ models: [] })),
        ipc('resources:components:status').catch(() => ({ components: [] })),
        call('lean4:request', 'status', {}).catch(() => null),
      ]);
      const rows = [
        ...(vm?.models || []).map((m) => ({
          id: `v:${m.id}`,
          label: `[语音] ${safeStr(m.label || m.name || m.id)}`,
          detail: m.downloading ? '下载中…' : m.installed ? '已安装' : '未安装',
          badge: m.installed ? '已安装' : '',
          tone: m.installed ? 'green' : '',
          actions: [btn(m.downloading ? '取消' : m.installed ? '删除' : '下载', m.downloading ? 'voice-cancel' : m.installed ? 'voice-delete' : 'voice-download', m.id)],
        })),
        ...(comp?.components || []).map((c) => ({
          id: `c:${c.id}`,
          label: `[组件] ${safeStr(c.label || c.name || c.id)}`,
          detail: c.downloading ? '下载中…' : c.installed ? '已安装' : '未安装',
          badge: c.installed ? '已安装' : '',
          tone: c.installed ? 'green' : '',
          actions: [btn(c.downloading ? '取消' : c.installed ? '删除' : '下载', c.downloading ? 'component-cancel' : c.installed ? 'component-delete' : 'component-download', c.id)],
        })),
      ];
      if (lean) {
        rows.push({ id: 'lean4', label: '[Lean 4] 定理证明器', detail: lean.installed ? `已安装 ${safeStr(lean.version || '')}` : '未安装' });
      }
      return sec('模型与运行组件下载', { rows });
    }

    case 'environment': {
      const data = await ipc('env:detect').catch(() => ({}));
      const entries = Object.entries(data?.results || data || {}).filter(([, v]) => v && typeof v === 'object' && 'found' in v);
      return sec('开发与运行环境检测', {
        rows: entries.map(([k, v]) => ({
          id: k,
          label: k,
          detail: v.found ? `${safeStr(v.version || '已安装')} · ${safeStr(v.path || v.command || '')}` : '未发现',
          badge: v.found ? '就绪' : '缺失',
          tone: v.found ? 'green' : 'warn',
        })),
      });
    }

    case 'logs': {
      const [st, tail] = await Promise.all([
        call('logs:request', 'status', {}).catch(() => ({})),
        call('logs:request', 'tail', { file: opts.file, level: opts.level || 'all', search: query, lines: 80 }),
      ]);
      const files = (st?.files || []).map((f) => safeStr(f.name || f.file));
      return sec('运行日志与实时查看器', {
        status: `${safeStr(st?.effectiveDir || '')} · 总大小 ${mib(st?.totalBytes)}`,
        toolbar: [btn('清空日志', 'logs-clear', '', { danger: true })],
        viewer: {
          files: ['', ...files],
          selected_file: safeStr(opts.file || ''),
          level: safeStr(opts.level || 'all'),
          search: query,
          lines: (tail?.lines || []).map((l) => ({
            level: safeStr(l.level || String(l).match(/\[(DEBUG|INFO|WARN|ERROR)\]/i)?.[1].toLowerCase() || 'info'),
            text: safeStr(typeof l === 'string' ? l : l.text || l.message || JSON.stringify(l), 240),
          })),
        },
      });
    }

    case 'app-data': {
      const data = await call('appdata:request', 'inspect', {}).catch(() => ({}));
      const cats = Array.isArray(data?.categories) ? data.categories : [];
      const colors = ['#4f8cff', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#06b6d4'];
      return sec('应用数据与磁盘空间', {
        kpis: [
          { label: '数据总占用', value: mib(data?.totalAgentBytes) },
          { label: '磁盘剩余', value: mib(data?.diskFreeBytes), tone: 'green' },
        ],
        chart: cats.length
          ? {
              kind: 'stacked',
              segments: cats.slice(0, 6).map((c, i) => ({
                label: `${c.id} (${mib(c.bytes)})`,
                value: Math.max(1, Number(c.bytes || 0)),
                color: colors[i % colors.length],
              })),
            }
          : undefined,
        rows: cats.map((c) => ({
          id: safeStr(c.id),
          label: safeStr(c.id),
          detail: mib(c.bytes),
        })),
      });
    }

    case 'updates': {
      const data = await ipc('updates:status').catch(() => ({}));
      return sec('软件更新', {
        status: `当前状态: ${safeStr(data?.phase || data?.state || data?.status || '未知')} ${data?.version ? `· 新版本 ${safeStr(data.version)}` : ''}`,
        toolbar: [
          btn('检查更新', 'updates-check', '', { primary: true }),
          btn('下载更新', 'updates-download', ''),
          ...(data?.phase === 'ready' ? [btn('立即重启安装', 'updates-install', '', { primary: true })] : []),
        ],
        markdown: safeStr(data?.releaseNotes || data?.changelog || '', 8000),
      });
    }

    default:
      return sec('', {});
  }
}

function sectionForm(category, action, target = '', current = {}) {
  if (['fedikitten', 'cibypim'].includes(category) && action === 'account-login') {
    const im = category === 'cibypim';
    return {
      category, action, title: im ? 'CIBYP-IM' : 'FediKitten', submit_label: '登录',
      fields: [
        { name: 'url', label: '服务器地址', kind: 'text', placeholder: 'https://', required: true },
        { name: 'username', label: '用户名', kind: 'text', required: true },
        { name: 'password', label: '密码', kind: 'password', secret: true, required: true },
        ...(im ? [{ name: 'takeover', label: '接管其他设备上的会话', kind: 'bool', value: 'false' }] : []),
      ],
    };
  }
  if (category === 'theme' && action === 'custom-css') {
    return {
      category,
      action,
      title: '自定义 CSS',
      submit_label: '保存',
      fields: [
        { name: 'customCssEnabled', label: '启用自定义 CSS', kind: 'bool', value: String(!!current.customCssEnabled) },
        { name: 'customCss', label: 'CSS 代码', kind: 'textarea', value: safeStr(current.customCss || '', 20_000) },
      ],
    };
  }
  if (category === 'knowledge' && (action === 'new' || action === 'edit')) {
    return {
      category,
      action,
      target,
      title: action === 'new' ? '新建知识笔记' : '编辑知识笔记',
      submit_label: '保存',
      fields: [
        { name: 'title', label: '标题', kind: 'text', required: true, value: safeStr(current.title || '') },
        { name: 'content', label: '内容', kind: 'textarea', required: true, value: safeStr(current.content || '', 20_000) },
      ],
    };
  }
  if (category === 'code' && (action === 'new-file' || action === 'new-folder')) {
    return {
      category,
      action,
      target,
      title: action === 'new-file' ? '新建文件' : '新建文件夹',
      submit_label: '创建',
      fields: [{ name: 'name', label: '名称', kind: 'text', required: true, placeholder: action === 'new-file' ? 'index.js' : 'src' }],
    };
  }
  if (category === 'llm' && (action === 'llm-add' || action === 'llm-edit')) {
    return {
      category,
      action,
      target,
      title: action === 'llm-add' ? '添加模型配置' : '编辑模型配置',
      submit_label: '保存',
      fields: [
        { name: 'label', label: '显示名称', kind: 'text', required: true, value: safeStr(current.label || '') },
        {
          name: 'provider',
          label: '协议类型',
          kind: 'select',
          value: safeStr(current.provider || 'openai-compat'),
          options: require('../shared/generated/settings-catalog.json').fields
            .find(f => f.id === 'setting-llm-provider').options.map(({ value, label }) => ({ value, label })),
        },
        { name: 'apiUrl', label: 'API 地址', kind: 'text', value: safeStr(current.apiUrl || '') },
        { name: 'apiKey', label: 'API 密钥（留空保留原密钥）', kind: 'password', secret: true },
        { name: 'model', label: '模型 ID', kind: 'text', required: true, value: safeStr(current.model || '') },
        { name: 'contextLength', label: '上下文长度', kind: 'number', value: String(current.contextLength || 128000) },
        { name: 'enabled', label: '启用模型', kind: 'bool', value: String(current.enabled !== false) },
      ],
    };
  }
  if (category === 'mcp' && action === 'mcp-add') {
    return {
      category,
      action,
      title: '新增 MCP 服务器',
      submit_label: '添加',
      fields: [
        { name: 'name', label: '名称', kind: 'text', required: true },
        { name: 'type', label: '连接方式', kind: 'select', value: 'stdio',
          options: [{ value: 'stdio', label: '本地进程' }, { value: 'http', label: 'HTTP' }] },
        { name: 'url', label: 'HTTP URL', kind: 'text', placeholder: 'https://' },
        { name: 'headers', label: 'HTTP 请求头（JSON）', kind: 'password', secret: true },
        { name: 'command', label: '启动命令', kind: 'text', placeholder: 'npx' },
        { name: 'args', label: '启动参数（每行一个）', kind: 'textarea' },
        { name: 'cwd', label: '工作目录', kind: 'dir' },
        { name: 'env', label: '环境变量（JSON）', kind: 'password', secret: true },
        { name: 'inheritEnv', label: '继承本机环境变量', kind: 'bool', value: 'false' },
        { name: 'autoConnect', label: '自动连接', kind: 'bool', value: 'false' },
      ],
    };
  }
  if (category === 'plugins' && action === 'plugin-install') {
    return {
      category,
      action,
      title: '安装插件',
      submit_label: '安装',
      fields: [{ name: 'spec', label: 'npm 包名、GitHub 仓库、.tgz 或本地目录', kind: 'text', required: true }],
    };
  }
  if (category === 'automation' && action === 'auto-token-add') {
    return {
      category,
      action,
      title: '新增 HTTP 触发令牌',
      submit_label: '创建',
      fields: [{ name: 'label', label: '令牌备注', kind: 'text', required: true }],
    };
  }
  return null;
}

async function handleSectionFormSubmit(call, category, action, target, values = {}) {
  const ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  if (['fedikitten', 'cibypim'].includes(category) && action === 'account-login') {
    const url = String(values.url || '').trim();
    const name = String(values.username || '').trim();
    if (!/^https?:\/\//i.test(url) || !name || !values.password) throw Error('请填写服务器地址、用户名和密码');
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
    return ipc('knowledge:add', { title: String(values.title || '笔记'), content: String(values.content || '') });
  }
  if (category === 'knowledge' && action === 'edit') {
    return ipc('knowledge:update', target, { title: String(values.title || '笔记'), content: String(values.content || '') });
  }
  if (category === 'code' && action === 'new-file') {
    const p = path.join(target, String(values.name || 'new.txt'));
    return ipc('fs:createFile', p, '');
  }
  if (category === 'code' && action === 'new-folder') {
    const p = path.join(target, String(values.name || 'folder'));
    return ipc('fs:makeDirectory', p);
  }
  if (category === 'llm' && (action === 'llm-add' || action === 'llm-edit')) {
    const settings = await call('getSettings');
    const pool = [...(settings.llm?.pool || [])];
    const contextLength = Number(values.contextLength || 128000);
    if (!Number.isSafeInteger(contextLength) || contextLength < 1) throw Error('请输入有效的上下文长度');
    if (action === 'llm-add') {
      const id = 'm-' + Date.now().toString(36);
      pool.push({
        id,
        label: String(values.label || values.model),
        provider: String(values.provider || 'openai-compat'),
        apiUrl: String(values.apiUrl || ''),
        apiKey: String(values.apiKey || ''),
        model: String(values.model || ''),
        contextLength, enabled: values.enabled !== 'false',
      });
    } else {
      const idx = pool.findIndex((m) => m.id === target);
      if (idx < 0) throw Error('模型不存在');
      pool[idx] = {
        ...pool[idx],
        label: String(values.label || pool[idx].label),
        provider: String(values.provider || pool[idx].provider),
        apiUrl: String(values.apiUrl ?? pool[idx].apiUrl),
        model: String(values.model || pool[idx].model),
        contextLength, enabled: values.enabled !== 'false',
        ...(values.apiKey ? { apiKey: String(values.apiKey) } : {}),
      };
    }
    return ipc('settings:set', { llm: { pool } });
  }
  if (category === 'mcp' && action === 'mcp-add') {
    function stringMap(data) {
      if (!data) return {};
      let obj;
      try { obj = JSON.parse(data); } catch { throw Error('请填写有效的 JSON 对象'); }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) || Object.values(obj).some(v => typeof v !== 'string'))
        throw Error('请填写字符串键值对');
      return obj;
    }
    const cfg = { name: String(values.name || '').trim(), autoConnect: values.autoConnect === 'true' };
    if (values.type === 'http' || (!values.type && values.url)) {
      Object.assign(cfg, { type: 'http', url: values.url, headers: stringMap(values.headers) });
    } else {
      Object.assign(cfg, {
        type: 'stdio', command: values.command, args: String(values.args || '').split(/\r?\n/).filter(Boolean),
        cwd: values.cwd || undefined, env: stringMap(values.env), inheritEnv: values.inheritEnv === 'true',
      });
    }
    return ipc('mcp:addServer', cfg);
  }
  if (category === 'plugins' && action === 'plugin-install') {
    const spec = String(values.spec || '').trim();
    if (!spec) throw Error('请输入插件来源');
    if (/\.tgz$/i.test(spec)) return ipc('plugins:installTgz', spec);
    if (fs.existsSync(spec)) return ipc('plugins:installLocal', spec);
    if (/github\.com|^[^/]+\/[^/]+$/.test(spec)) return ipc('plugins:installGithub', spec);
    return ipc('plugins:installNpm', spec);
  }
  if (category === 'automation' && action === 'auto-token-add') {
    const settings = await call('getSettings').catch(() => ({}));
    const cur = settings?.automation || {};
    const tokenVal = await ipc('automation:generateTokenValue').catch(() => '');
    const tokens = [...(cur?.tokens || []), { id: 'tk-' + Date.now().toString(36), label: String(values.label || 'Token'), value: tokenVal }];
    return ipc('automation:updateSettings', { ...cur, tokens });
  }
  throw Error(`不支持的表单提交: ${category}/${action}`);
}

async function handleRichSectionAction(call, category, action, target, selectedIds = [], extra = {}) {
  const ipc = (channel, ...args) => call('ipc:invoke', channel, ...args);
  if (category === 'wallet') return handleWalletAction(call, action, target);
  if (['fedikitten', 'cibypim'].includes(category)) {
    if (action === 'account-login') return { __openForm: sectionForm(category, action) };
    if (action === 'account-logout') return category === 'fedikitten' ? ipc('fedikitten:logout') : ipc('cibypIm:logout');
  }
  if (category === 'webcontrol' && action === 'web-start') return ipc('webControl:start');
  if (category === 'webcontrol' && action === 'web-stop') return ipc('webControl:stop');
  if (['email', 'webcontrol'].includes(category) && action === 'totp-setup') {
    const data = category === 'email' ? await ipc('email:generateTOTP') : await ipc('webControl:generateTOTP');
    if (!data?.secret || !data.uri) throw Error(data?.error || '生成验证密钥失败');
    return { __openForm: {
      category, action, title: '设置验证器', submit_label: '验证并保存',
      fields: [
        { name: 'secret', label: '验证器密钥', kind: 'qr', value: data.secret, qr_rows: qrMatrixRows(data.uri) },
        { name: 'code', label: '六位验证码', kind: 'text', required: true },
      ],
    } };
  }
  if (action === 'avatar-generate') {
    if (extra.desktop?.request) return extra.desktop.request('window:avatarGenerate', target || category);
    return { ok: false, error: '桌面头像生成服务不可用' };
  }
  if (action === 'avatar-frame') {
    const field = category === 'babe' ? { babe: { avatarFrame: target } } : category === 'user' ? { userProfile: { avatarFrame: target } } : { aiPersona: { avatarFrame: target } };
    return ipc('settings:set', field);
  }
  if (action === 'llm-add' || action === 'mcp-add' || action === 'plugin-install' || action === 'auto-token-add' || action === 'custom-css') {
    return { __openForm: sectionForm(category, action, target) };
  }
  if (action === 'llm-edit') {
    const settings = await call('getSettings');
    const cur = (settings.llm?.pool || []).find((m) => m.id === target);
    if (!cur) throw Error('模型不存在');
    return { __openForm: sectionForm(category, action, target, cur) };
  }
  if (action === 'llm-delete') {
    const settings = await call('getSettings');
    const pool = (settings.llm?.pool || []).filter((m) => m.id !== target);
    return ipc('settings:set', { llm: { pool } });
  }
  if (action === 'llm-test') {
    const settings = await call('getSettings').catch(() => ({}));
    const llm = settings?.llm || {};
    const active = (llm.pool || []).find((m) => m.id === (target || llm.activeEntryId)) || llm;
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
    if (!rows.length) throw Error('没有可导出的会话');
    const format = action === 'hist-export-md' ? 'md' : 'json';
    const opName = action === 'hist-backup' ? 'backup' : 'export';
    const res = await call('history:manage', opName, { rows, ...(opName === 'export' ? { format } : {}) });
    if (res?.text) {
      const saved = await writeDownloadFile(`cibyp-${opName}`, opName === 'backup' ? 'json' : format, res.text);
      return { ok: true, message: `已保存至 ${saved}` };
    }
    return res;
  }
  if (action === 'hist-delete-selected') {
    const rows = await resolveHistoryRefs(call, selectedIds, extra.query);
    if (!rows.length) throw Error('请先选择要删除的会话');
    const res = await call('history:manage', 'delete', { rows });
    const failure = res?.deleted?.find(r => !r.ok);
    if (failure) throw Error(failure.error || '部分会话删除失败');
    return res;
  }
  if (action === 'budget-refresh') return ipc('budget:getStatus');
  if (action === 'voice-tts-test') return ipc('voice:tts:speak', '你好，这是原生语音播报测试。');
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
  if (action === 'updates-install') return ipc('updates:install');
  return null;
}

module.exports = { sectionData, sectionForm, handleSectionFormSubmit, handleRichSectionAction, maskSecrets };
