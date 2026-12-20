/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Pure-Node V3 bridge for the complete Quant Workbench:
// Project detail, Candles/Volumes, Paper trading, Backtests/Walk-forward/AMM,
// Orders, Research docs, Audit, Orderbook, Quant AI chat, and all 6 sub-workbenches
// verified against src/main/services/quant/index.js.
// Zero Electron imports; zero secret leakage.

const safeStr = (v, max = 300) => String(v ?? '').slice(0, max);

function buildQuantDetailFrame(id, current, risk, book, hist, docs, chatState) {
  const volumes = (current?.candles || [])
    .slice(-180)
    .map((c) => Number(c.volume ?? 0))
    .filter(Number.isFinite);
  const runs = (current?.runs || current?.experiments || []).slice(-20).reverse().map((r) => ({
    id: safeStr(r.id),
    strategy: safeStr(r.strategy || r.kind || 'sma-cross'),
    return_pct: r.metrics?.returnPct != null ? `${Number(r.metrics.returnPct).toFixed(2)}%` : safeStr(r.returnPct || '—'),
    sharpe: r.metrics?.sharpe != null ? Number(r.metrics.sharpe).toFixed(2) : safeStr(r.sharpe || '—'),
    drawdown: r.metrics?.maxDrawdownPct != null ? `${Number(r.metrics.maxDrawdownPct).toFixed(2)}%` : safeStr(r.drawdown || '—'),
    trades: Number(r.metrics?.trades ?? r.trades ?? 0),
    created_at: safeStr(r.createdAt || ''),
    equity: Array.isArray(r.equityCurve) ? r.equityCurve.slice(-60).map(Number).filter(Number.isFinite) : [],
  }));
  const orders = (hist?.orders || current?.paper?.orders || []).slice(0, 40).map((o) => ({
    id: safeStr(o.id),
    title: `${safeStr(o.side)} ${safeStr(o.type || 'market')} ${safeStr(o.qty ?? o.size)}`,
    detail: `@ ${safeStr(o.price ?? 'market')}`,
    ts: safeStr(o.createdAt || o.ts || ''),
    status: safeStr(o.status || ''),
    cancellable: ['open', 'pending', 'new'].includes(String(o.status || '').toLowerCase()),
  }));
  const research = (Array.isArray(docs?.items) ? docs.items : Array.isArray(docs?.results) ? docs.results : Array.isArray(docs) ? docs : []).slice(0, 40).map((d) => ({
    id: safeStr(d.id || d.name || d.path),
    title: safeStr(d.title || d.name || '研究报告'),
    detail: safeStr(d.summary || ''),
    ts: safeStr(d.updatedAt || d.createdAt || ''),
    status: '',
    cancellable: false,
  }));
  const audit = (hist?.audit || current?.audit || []).slice(-40).reverse().map((a) => ({
    id: safeStr(a.id),
    title: safeStr(a.action || a.type || 'event'),
    detail: safeStr(a.detail || a.message || '', 120),
    ts: safeStr(a.ts || a.createdAt || ''),
    status: '',
    cancellable: false,
  }));
  const mapBook = (side) =>
    (Array.isArray(side) ? side : []).slice(0, 12).map((row) => ({
      price: safeStr(Array.isArray(row) ? row[0] : row?.price),
      size: safeStr(Array.isArray(row) ? row[1] : row?.size),
    }));

  return {
    type: 'quant_detail',
    id,
    equity: safeStr(current?.paper?.equity ?? current?.paper?.cash ?? ''),
    paperRunning: current?.paper?.status === 'running' || !!current?.paper?.running,
    health: safeStr(current?.market?.health || current?.health || ''),
    updatedAt: safeStr(current?.updatedAt || ''),
    product: safeStr(current?.product || ''),
    venue: safeStr(current?.venue || ''),
    interval: Number(current?.interval || 300),
    volumes,
    runs,
    orders,
    research,
    audit,
    bids: mapBook(book?.bids),
    asks: mapBook(book?.asks),
    chatMessages: (chatState?.messages || []).slice(-20).map((m) => ({
      role: safeStr(m.role || 'assistant'),
      text: safeStr(typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''), 4000),
    })),
    chatBusy: !!chatState?.busy,
    risk: {
      maxOrder: safeStr(risk?.maxOrderUsd ?? risk?.maxOrder ?? ''),
      maxExposure: safeStr(risk?.maxExposureUsd ?? risk?.maxExposure ?? ''),
      maxPosition: safeStr(risk?.maxPosition ?? ''),
      feeBps: safeStr(current?.paper?.feeBps ?? risk?.feeBps ?? '10'),
      slippageBps: safeStr(current?.paper?.slippageBps ?? risk?.slippageBps ?? '5'),
    },
  };
}

async function quantSubSection(call, sub, id) {
  const sec = (title, extra = {}) => ({
    category: `quant:${sub}`,
    title,
    status: '',
    error: '',
    loading: false,
    kpis: [],
    toolbar: [],
    rows: [],
    tabs: [],
    active_tab: '',
    ...extra,
  });
  const btn = (label, action, target = '', opts = {}) => ({
    label,
    action,
    target: String(target),
    primary: !!opts.primary,
    danger: !!opts.danger,
  });

  switch (sub) {
    case 'risk': {
      const [ws, caps] = await Promise.all([
        id ? call('quant:request', 'workspace.get', { id }).catch(() => ({})) : Promise.resolve({}),
        call('quant:request', 'capabilities', {}).catch(() => ({})),
      ]);
      const r = ws?.risk || caps?.risk || {};
      return sec('全局交易风控预算', {
        kpis: [
          { label: '单笔限额 (USD)', value: String(r?.maxOrderUsd ?? r?.maxOrder ?? '—') },
          { label: '总敞口限额 (USD)', value: String(r?.maxExposureUsd ?? r?.maxExposure ?? '—') },
          { label: '最大持仓', value: String(r?.maxPosition ?? '—') },
          { label: '可用场所', value: String((caps?.venues || []).length || '—'), tone: 'accent' },
        ],
        toolbar: [btn('刷新状态', 'refresh', id)],
        rows: (ws?.audit || []).slice(-20).reverse().map((item, i) => ({
          id: String(i),
          label: safeStr(item.action || item.type || '风控记录'),
          detail: safeStr(item.detail || item.message || ''),
          badge: safeStr(item.status || ''),
        })),
      });
    }
    case 'native-paper': {
      const [eng, st, orders] = await Promise.all([
        call('quant:request', 'native.status', {}).catch(() => ({})),
        call('quant:request', 'native.paper.status', { id }).catch(() => ({})),
        call('quant:request', 'native.paper.orders', { id }).catch(() => ({})),
      ]);
      const running = !!(eng?.running || st?.running);
      return sec('原生 Rust 模拟引擎', {
        status: st?.halted ? '引擎处于急停状态' : running ? '引擎运行中' : '已停止',
        toolbar: [
          btn(running ? '停止引擎' : '启动引擎', running ? 'native-stop' : 'native-start', id, { primary: !running }),
          btn('暂停模拟', 'native-paper-pause', id),
          btn('启用模拟', 'native-paper-enable', id),
          btn(st?.halted ? '解除急停' : '急停', st?.halted ? 'native-paper-reset-halt' : 'native-paper-halt', id, { danger: !st?.halted }),
          btn('刷新', 'refresh', id),
        ],
        kpis: [
          { label: '引擎状态', value: running ? '运行' : '停止', tone: running ? 'green' : '' },
          { label: '挂单数', value: String((orders?.orders || orders?.items || []).length) },
          { label: '当前持仓', value: String(st?.position ?? 0) },
          { label: '延迟 (μs)', value: String(eng?.latencyUs ?? st?.latencyUs ?? '—') },
        ],
      });
    }
    case 'strategies': {
      const res = await call('quant:request', 'native.strategy.list', { id }).catch(() => ({}));
      const list = Array.isArray(res?.strategies) ? res.strategies : Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
      return sec('原生 Rust 做市策略', {
        toolbar: [btn('刷新', 'refresh', id)],
        rows: list.map((s) => ({
          id: safeStr(s.id || s.name),
          label: safeStr(s.name || s.id),
          detail: safeStr(s.description || s.summary || ''),
          badge: s.running || s.enabled ? '运行中' : '已停止',
          tone: s.running || s.enabled ? 'green' : '',
          actions: [
            btn(s.running || s.enabled ? '停止' : '启动', s.running || s.enabled ? 'strat-stop' : 'strat-start', s.id || s.name),
          ],
        })),
      });
    }
    case 'events': {
      const [recs, reps] = await Promise.all([
        call('quant:request', 'recording.list', { id }).catch(() => ({})),
        call('quant:request', 'replay.list', { id }).catch(() => ({})),
      ]);
      const recList = Array.isArray(recs?.recordings) ? recs.recordings : Array.isArray(recs?.items) ? recs.items : [];
      const repList = Array.isArray(reps?.replays) ? reps.replays : Array.isArray(reps?.items) ? reps.items : [];
      return sec('市场事件录制与确定性回放', {
        toolbar: [
          btn('开始录制', 'recording-start', id, { primary: true }),
          btn('刷新', 'refresh', id),
        ],
        rows: [
          ...recList.map((ev) => ({
            id: safeStr(ev.id),
            label: `[录制] ${safeStr(ev.name || ev.id)}`,
            detail: `${Number(ev.count || ev.eventCount || 0)} 条事件 · ${safeStr(ev.createdAt || '')}`,
            actions: [btn('规划回放', 'replay-plan', ev.id)],
          })),
          ...repList.map((rp) => ({
            id: safeStr(rp.id),
            label: `[回放] ${safeStr(rp.name || rp.id)}`,
            detail: `状态: ${safeStr(rp.status || '')}`,
          })),
        ],
      });
    }
    case 'exchange': {
      const [orders, fills, perf] = await Promise.all([
        call('quant:request', 'exchange.list', { id }).catch(() => ({})),
        call('quant:request', 'exchange.fills', { id }).catch(() => ({})),
        call('quant:request', 'exchange.performance', { id }).catch(() => ({})),
      ]);
      const list = Array.isArray(orders?.orders) ? orders.orders : Array.isArray(orders?.items) ? orders.items : [];
      return sec('Coinbase 实盘 / 沙盒执行', {
        status: orders?.connected ? `已连接 (${orders.mode || 'sandbox'})` : '未连接或未配置密钥',
        kpis: [
          { label: '挂单数', value: String(list.length) },
          { label: '成交笔数', value: String((fills?.fills || fills?.items || []).length) },
          { label: '收益', value: safeStr(perf?.returnPct ?? perf?.pnl ?? '—') },
        ],
        toolbar: [
          btn('连接交易所', 'exchange-connect', id, { primary: true }),
          btn('断开连接', 'exchange-disconnect', id),
          btn('刷新账户', 'refresh', id),
        ],
        rows: list.slice(0, 20).map((o) => ({
          id: safeStr(o.id),
          label: `${safeStr(o.side)} ${safeStr(o.product || o.symbol || '')}`,
          detail: `${safeStr(o.size || o.qty)} @ ${safeStr(o.price || 'market')}`,
          badge: safeStr(o.status || ''),
        })),
      });
    }
    case 'execution': {
      const st = await call('quant:request', 'execution.list', { id }).catch(() => ({}));
      const list = Array.isArray(st?.plans) ? st.plans : Array.isArray(st?.items) ? st.items : [];
      return sec('Base DEX 实盘执行计划', {
        toolbar: [btn('对账', 'execution-reconcile', id), btn('刷新计划', 'refresh', id)],
        rows: list.map((pl) => ({
          id: safeStr(pl.id),
          label: safeStr(pl.summary || pl.id),
          detail: `状态: ${safeStr(pl.status || 'draft')}`,
          badge: safeStr(pl.status || ''),
          actions: [
            btn(pl.status === 'running' ? '停止' : '启动', pl.status === 'running' ? 'execution-stop' : 'execution-start', pl.id),
          ],
        })),
      });
    }
    default:
      return sec('量化子工作台', { error: `未知子工作台: ${sub}` });
  }
}

async function handleQuantOp(op, msg, ctx) {
  const { call, write } = ctx;
  const id = String(msg.id || '');

  async function emitDetail(wsId) {
    if (!wsId) return;
    const current = await call('quant:request', 'workspace.get', { id: wsId }).catch(() => null);
    if (!current) return;
    const [book, hist, docs] = await Promise.all([
      current.product
        ? call('quant:request', 'native.source.book', { product: current.product, venue: current.venue }).catch(() => null)
        : Promise.resolve(null),
      call('quant:request', 'history.list', { id: wsId }).catch(() => null),
      call('quant:request', 'research.search', { id: wsId, query: '' }).catch(() => null),
    ]);
    write(buildQuantDetailFrame(wsId, current, current.risk || {}, book, hist, docs, current.chat));
  }

  switch (op) {
    case 'quant_detail':
      await emitDetail(id);
      return true;
    case 'quant_sub_load': {
      const section = await quantSubSection(call, String(msg.sub || ''), id);
      write({ type: 'rich_section', section });
      return true;
    }
    case 'quant_sub_action': {
      const sub = String(msg.sub || '');
      const act = String(msg.action || '');
      if (act === 'native-start') await call('quant:request', 'native.start', {}).catch(() => {});
      else if (act === 'native-stop') await call('quant:request', 'native.stop', {}).catch(() => {});
      else if (act === 'native-paper-pause') await call('quant:request', 'native.paper.pause', { id }).catch(() => {});
      else if (act === 'native-paper-enable') await call('quant:request', 'native.paper.enable', { id }).catch(() => {});
      else if (act === 'native-paper-halt') await call('quant:request', 'native.paper.halt', { id }).catch(() => {});
      else if (act === 'native-paper-reset-halt') await call('quant:request', 'native.paper.reset-halt', { id }).catch(() => {});
      else if (act === 'strat-start') await call('quant:request', 'native.strategy.start', { id: msg.target }).catch(() => {});
      else if (act === 'strat-stop') await call('quant:request', 'native.strategy.stop', { id: msg.target }).catch(() => {});
      else if (act === 'recording-start') await call('quant:request', 'recording.start', { id }).catch(() => {});
      else if (act === 'replay-plan') await call('quant:request', 'replay.plan', { recordingId: msg.target }).catch(() => {});
      else if (act === 'exchange-connect') await call('quant:request', 'exchange.connect', { id }).catch(() => {});
      else if (act === 'exchange-disconnect') await call('quant:request', 'exchange.disconnect', { id }).catch(() => {});
      else if (act === 'execution-start') await call('quant:request', 'execution.start', { id: msg.target }).catch(() => {});
      else if (act === 'execution-stop') await call('quant:request', 'execution.stop', { id: msg.target }).catch(() => {});
      else if (act === 'execution-reconcile') await call('quant:request', 'execution.reconcile', { id }).catch(() => {});
      const section = await quantSubSection(call, sub, id);
      write({ type: 'rich_section', section });
      return true;
    }
    case 'quant_paper': {
      await call('quant:request', msg.action === 'pause' ? 'paper.pause' : 'paper.start', { id }).catch((e) =>
        write({ type: 'error', text: safeStr(e.message) }),
      );
      await emitDetail(id);
      return true;
    }
    case 'quant_backtest': {
      const kind = msg.strategy === 'walk-forward' ? 'run.walk-forward' : msg.strategy === 'amm' ? 'run.amm' : 'run.backtest';
      const res = await call('quant:request', kind, {
        id,
        fast: Number(msg.fast || 9),
        slow: Number(msg.slow || 21),
        feeBps: Number(msg.feeBps || 10),
        slippageBps: Number(msg.slippageBps || 5),
      }).catch((e) => ({ ok: false, error: e.message }));
      if (res?.ok === false) write({ type: 'error', text: safeStr(res.error || '回测失败') });
      else write({ type: 'note', text: '回测已完成' });
      await emitDetail(id);
      return true;
    }
    case 'quant_export_run': {
      const res = await call('quant:request', 'run.get', { id, runId: msg.runId }).catch(() => null);
      if (res) write({ type: 'note', text: `已读取实验 ${msg.runId}` });
      return true;
    }
    case 'quant_order': {
      const res = await call('quant:request', 'paper.order', {
        id,
        side: msg.side || 'buy',
        type: msg.orderType || 'market',
        qty: Number(msg.qty || 0),
        ...(msg.orderType === 'limit' ? { price: Number(msg.price || 0) } : {}),
      }).catch((e) => ({ ok: false, error: e.message }));
      if (res?.ok === false) write({ type: 'error', text: safeStr(res.error || '下单失败') });
      else write({ type: 'note', text: '模拟订单已提交' });
      await emitDetail(id);
      return true;
    }
    case 'quant_cancel':
      await call('quant:request', 'paper.cancel', { id, orderId: msg.orderId }).catch(() => {});
      await emitDetail(id);
      return true;
    case 'quant_cancel_all':
      await call('quant:request', 'paper.cancelAll', { id }).catch(() => {});
      await emitDetail(id);
      return true;
    case 'quant_risk_save':
      await call('quant:request', 'workspace.update', {
        id,
        risk: {
          maxOrderUsd: Number(msg.maxOrder || 0) || undefined,
          maxExposureUsd: Number(msg.maxExposure || 0) || undefined,
          maxPosition: Number(msg.maxPosition || 0) || undefined,
          feeBps: Number(msg.feeBps || 10),
          slippageBps: Number(msg.slippageBps || 5),
        },
      }).catch((e) => write({ type: 'error', text: safeStr(e.message) }));
      write({ type: 'note', text: '风控参数已保存' });
      await emitDetail(id);
      return true;
    case 'quant_import_dataset':
      await call('quant:request', 'dataset.import', { id, path: String(msg.path || '') }).catch((e) =>
        write({ type: 'error', text: safeStr(e.message) }),
      );
      await emitDetail(id);
      return true;
    case 'quant_research_open': {
      const doc = await call('quant:request', 'research.read', { id, docId: msg.docId }).catch(() => null);
      if (doc) {
        write({
          type: 'form_open',
          form: {
            category: 'quant',
            action: 'noop',
            title: safeStr(doc.title || '研究文档'),
            submit_label: '关闭',
            fields: [{ name: 'content', label: '内容', kind: 'info', value: safeStr(doc.content || doc.text || '', 20_000) }],
          },
        });
      }
      return true;
    }
    case 'quant_chat_send':
      await call('quant:request', 'chat.send', {
        id,
        text: String(msg.text || ''),
        autonomous: !!msg.autonomous,
      }).catch((e) => write({ type: 'error', text: safeStr(e.message) }));
      await emitDetail(id);
      return true;
    case 'quant_chat_stop':
      await call('quant:request', 'chat.stop', { id }).catch(() => {});
      await emitDetail(id);
      return true;
    default:
      return false;
  }
}

module.exports = { buildQuantDetailFrame, quantSubSection, handleQuantOp };
