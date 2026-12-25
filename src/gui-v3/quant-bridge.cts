/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT } = require('../shared/i18n.cjs');

// Pure-Node V3 bridge for the complete Quant Workbench:
// Project detail, Candles/Volumes, Paper trading, Backtests/Walk-forward/AMM,
// Orders, Research docs, Audit, Orderbook, Quant AI chat, and all 6 sub-workbenches
// verified against src/main/services/quant/index.js.
// Zero Electron imports; zero secret leakage.

const safeStr = (v: unknown, max = 300): string => String(v ?? '').slice(0, max);

type QuantCall = (method: string, ...args: any[]) => Promise<any>;

function buildQuantDetailFrame(
  id: any,
  current: any,
  risk: any,
  book: any,
  hist: any,
  docs: any,
  chatState: any,
) {
  const volumes = (current?.candles || [])
    .slice(-180)
    .map((c: any) => Number(c.volume ?? 0))
    .filter(Number.isFinite);
  const runs = (current?.runs || current?.experiments || [])
    .slice(-20)
    .reverse()
    .map((r: any) => ({
      id: safeStr(r.id),
      strategy: safeStr(r.strategy || r.kind || 'sma-cross'),
      return_pct:
        r.metrics?.returnPct != null
          ? `${Number(r.metrics.returnPct).toFixed(2)}%`
          : safeStr(r.returnPct || '—'),
      sharpe:
        r.metrics?.sharpe != null ? Number(r.metrics.sharpe).toFixed(2) : safeStr(r.sharpe || '—'),
      drawdown:
        r.metrics?.maxDrawdownPct != null
          ? `${Number(r.metrics.maxDrawdownPct).toFixed(2)}%`
          : safeStr(r.drawdown || '—'),
      trades: Number(r.metrics?.trades ?? r.trades ?? 0),
      created_at: safeStr(r.createdAt || ''),
      equity: Array.isArray(r.equityCurve)
        ? r.equityCurve.slice(-60).map(Number).filter(Number.isFinite)
        : [],
    }));
  const orders = (hist?.orders || current?.paper?.orders || []).slice(0, 40).map((o: any) => ({
    id: safeStr(o.id),
    title: `${safeStr(o.side)} ${safeStr(o.type || 'market')} ${safeStr(o.qty ?? o.size)}`,
    detail: `@ ${safeStr(o.price ?? 'market')}`,
    ts: safeStr(o.createdAt || o.ts || ''),
    status: safeStr(o.status || ''),
    cancellable: ['open', 'pending', 'new'].includes(String(o.status || '').toLowerCase()),
  }));
  const research = (
    Array.isArray(docs?.items)
      ? docs.items
      : Array.isArray(docs?.results)
        ? docs.results
        : Array.isArray(docs)
          ? docs
          : []
  )
    .slice(0, 40)
    .map((d: any) => ({
      id: safeStr(d.id || d.name || d.path),
      title: safeStr(d.title || d.name || __i18nT('v3.bridge.5e990c93')),
      detail: safeStr(d.summary || ''),
      ts: safeStr(d.updatedAt || d.createdAt || ''),
      status: '',
      cancellable: false,
    }));
  const audit = (hist?.audit || current?.audit || [])
    .slice(-40)
    .reverse()
    .map((a: any) => ({
      id: safeStr(a.id),
      title: safeStr(a.action || a.type || 'event'),
      detail: safeStr(a.detail || a.message || '', 120),
      ts: safeStr(a.ts || a.createdAt || ''),
      status: '',
      cancellable: false,
    }));
  const mapBook = (side: any) =>
    (Array.isArray(side) ? side : []).slice(0, 12).map((row: any) => ({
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
    chatMessages: (chatState?.messages || []).slice(-20).map((m: any) => ({
      role: safeStr(m.role || 'assistant'),
      text: safeStr(
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content || ''),
        4000,
      ),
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

async function quantSubSection(call: QuantCall, sub: string, id: string) {
  const sec = (title: string, extra: Record<string, any> = {}) => ({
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
  const btn = (
    label: unknown,
    action: string,
    target: unknown = '',
    opts: Record<string, any> = {},
  ) => ({
    label,
    action,
    target: String(target),
    primary: !!opts.primary,
    danger: !!opts.danger,
  });

  switch (sub) {
    case 'risk': {
      const [ws, caps]: any[] = await Promise.all([
        id ? call('quant:request', 'workspace.get', { id }).catch(() => ({})) : Promise.resolve({}),
        call('quant:request', 'capabilities', {}).catch(() => ({})),
      ]);
      const r = ws?.risk || caps?.risk || {};
      return sec(__i18nT('v3.ui.5077c9b9'), {
        kpis: [
          {
            label: __i18nT('v3.bridge.ebd859eb'),
            value: String(r?.maxOrderUsd ?? r?.maxOrder ?? '—'),
          },
          {
            label: __i18nT('v3.bridge.10fdfa44'),
            value: String(r?.maxExposureUsd ?? r?.maxExposure ?? '—'),
          },
          {
            label: __i18nT('panel.quantNativePaper.npPositionLimit'),
            value: String(r?.maxPosition ?? '—'),
          },
          {
            label: __i18nT('v3.bridge.e97d9b21'),
            value: String((caps?.venues || []).length || '—'),
            tone: 'accent',
          },
        ],
        toolbar: [btn(__i18nT('v3.bridge.7cc7f07a'), 'refresh', id)],
        rows: (ws?.audit || [])
          .slice(-20)
          .reverse()
          .map((item: any, i: number) => ({
            id: String(i),
            label: safeStr(item.action || item.type || __i18nT('v3.bridge.736d2d9b')),
            detail: safeStr(item.detail || item.message || ''),
            badge: safeStr(item.status || ''),
          })),
      });
    }
    case 'native-paper': {
      const [eng, st, orders]: any[] = await Promise.all([
        call('quant:request', 'native.status', {}).catch(() => ({})),
        call('quant:request', 'native.paper.status', { id }).catch(() => ({})),
        call('quant:request', 'native.paper.orders', { id }).catch(() => ({})),
      ]);
      const running = !!(eng?.running || st?.running);
      return sec(__i18nT('v3.ui.85b2dc3a'), {
        status: st?.halted
          ? __i18nT('v3.bridge.2d07ae5c')
          : running
            ? __i18nT('v3.bridge.4ec49ea2')
            : __i18nT('panel.superAgent.stopped'),
        toolbar: [
          btn(
            running ? __i18nT('v3.bridge.f83e27f9') : __i18nT('v3.bridge.193b25d8'),
            running ? 'native-stop' : 'native-start',
            id,
            { primary: !running },
          ),
          btn(__i18nT('v3.ui.510219ce'), 'native-paper-pause', id),
          btn(__i18nT('v3.bridge.2585eda3'), 'native-paper-enable', id),
          btn(
            st?.halted ? __i18nT('v3.bridge.f3c53bed') : __i18nT('v3.bridge.b642b32b'),
            st?.halted ? 'native-paper-reset-halt' : 'native-paper-halt',
            id,
            { danger: !st?.halted },
          ),
          btn(__i18nT('ui.vmFiles.refresh'), 'refresh', id),
        ],
        kpis: [
          {
            label: __i18nT('v3.bridge.fbb8ddd5'),
            value: running ? __i18nT('v3.ui.0c3acd44') : __i18nT('ui.chat.stop'),
            tone: running ? 'green' : '',
          },
          {
            label: __i18nT('v3.bridge.5528e21d'),
            value: String((orders?.orders || orders?.items || []).length),
          },
          { label: __i18nT('v3.ui.724084b5'), value: String(st?.position ?? 0) },
          {
            label: __i18nT('v3.bridge.ffd887a4'),
            value: String(eng?.latencyUs ?? st?.latencyUs ?? '—'),
          },
        ],
      });
    }
    case 'strategies': {
      const res = await call('quant:request', 'native.strategy.list', { id }).catch(() => ({}));
      const list: any[] = Array.isArray(res?.strategies)
        ? res.strategies
        : Array.isArray(res?.items)
          ? res.items
          : Array.isArray(res)
            ? res
            : [];
      return sec(__i18nT('v3.ui.34a45885'), {
        toolbar: [btn(__i18nT('ui.vmFiles.refresh'), 'refresh', id)],
        rows: list.map((s: any) => ({
          id: safeStr(s.id || s.name),
          label: safeStr(s.name || s.id),
          detail: safeStr(s.description || s.summary || ''),
          badge:
            s.running || s.enabled
              ? __i18nT('ui.tui.running')
              : __i18nT('panel.superAgent.stopped'),
          tone: s.running || s.enabled ? 'green' : '',
          actions: [
            btn(
              s.running || s.enabled
                ? __i18nT('ui.chat.stop')
                : __i18nT('ui.settings.labels.start'),
              s.running || s.enabled ? 'strat-stop' : 'strat-start',
              s.id || s.name,
            ),
          ],
        })),
      });
    }
    case 'events': {
      const [recs, reps]: any[] = await Promise.all([
        call('quant:request', 'recording.list', { id }).catch(() => ({})),
        call('quant:request', 'replay.list', { id }).catch(() => ({})),
      ]);
      const recList: any[] = Array.isArray(recs?.recordings)
        ? recs.recordings
        : Array.isArray(recs?.items)
          ? recs.items
          : [];
      const repList: any[] = Array.isArray(reps?.replays)
        ? reps.replays
        : Array.isArray(reps?.items)
          ? reps.items
          : [];
      return sec(__i18nT('v3.ui.9162bc21'), {
        toolbar: [
          btn(__i18nT('panel.quantEvent.qeRecord'), 'recording-start', id, { primary: true }),
          btn(__i18nT('ui.vmFiles.refresh'), 'refresh', id),
        ],
        rows: [
          ...recList.map((ev: any) => ({
            id: safeStr(ev.id),
            label: __i18nT('v3.bridgeFmt.78988e98', { p0: safeStr(ev.name || ev.id) }),
            detail: __i18nT('v3.bridgeFmt.37c88e63', {
              p0: Number(ev.count || ev.eventCount || 0),
              p1: safeStr(ev.createdAt || ''),
            }),
            actions: [btn(__i18nT('v3.bridge.05d3dfd1'), 'replay-plan', ev.id)],
          })),
          ...repList.map((rp: any) => ({
            id: safeStr(rp.id),
            label: __i18nT('v3.bridgeFmt.16c15f86', { p0: safeStr(rp.name || rp.id) }),
            detail: __i18nT('v3.bridgeFmt.0a5d8479', { p0: safeStr(rp.status || '') }),
          })),
        ],
      });
    }
    case 'exchange': {
      const [orders, fills, perf]: any[] = await Promise.all([
        call('quant:request', 'exchange.list', { id }).catch(() => ({})),
        call('quant:request', 'exchange.fills', { id }).catch(() => ({})),
        call('quant:request', 'exchange.performance', { id }).catch(() => ({})),
      ]);
      const list: any[] = Array.isArray(orders?.orders)
        ? orders.orders
        : Array.isArray(orders?.items)
          ? orders.items
          : [];
      return sec(__i18nT('v3.ui.f2266cf3'), {
        status: orders?.connected
          ? __i18nT('v3.bridgeFmt.88881395', { p0: orders.mode || 'sandbox' })
          : __i18nT('v3.bridge.1d6f5353'),
        kpis: [
          { label: __i18nT('v3.bridge.5528e21d'), value: String(list.length) },
          {
            label: __i18nT('v3.bridge.8235c8e8'),
            value: String((fills?.fills || fills?.items || []).length),
          },
          {
            label: __i18nT('v3.bridge.e00136ae'),
            value: safeStr(perf?.returnPct ?? perf?.pnl ?? '—'),
          },
        ],
        toolbar: [
          btn(__i18nT('v3.bridge.79fad859'), 'exchange-connect', id, { primary: true }),
          btn(__i18nT('panel.walletApp.appsRevoke'), 'exchange-disconnect', id),
          btn(__i18nT('v3.bridge.f450e27e'), 'refresh', id),
        ],
        rows: list.slice(0, 20).map((o: any) => ({
          id: safeStr(o.id),
          label: `${safeStr(o.side)} ${safeStr(o.product || o.symbol || '')}`,
          detail: `${safeStr(o.size || o.qty)} @ ${safeStr(o.price || 'market')}`,
          badge: safeStr(o.status || ''),
        })),
      });
    }
    case 'execution': {
      const st = await call('quant:request', 'execution.list', { id }).catch(() => ({}));
      const list: any[] = Array.isArray(st?.plans)
        ? st.plans
        : Array.isArray(st?.items)
          ? st.items
          : [];
      return sec(__i18nT('v3.ui.1398d8d9'), {
        toolbar: [
          btn(__i18nT('v3.bridge.f806d461'), 'execution-reconcile', id),
          btn(__i18nT('v3.bridge.7270d08c'), 'refresh', id),
        ],
        rows: list.map((pl: any) => ({
          id: safeStr(pl.id),
          label: safeStr(pl.summary || pl.id),
          detail: __i18nT('v3.bridgeFmt.0a5d8479', { p0: safeStr(pl.status || 'draft') }),
          badge: safeStr(pl.status || ''),
          actions: [
            btn(
              pl.status === 'running'
                ? __i18nT('ui.chat.stop')
                : __i18nT('ui.settings.labels.start'),
              pl.status === 'running' ? 'execution-stop' : 'execution-start',
              pl.id,
            ),
          ],
        })),
      });
    }
    default:
      return sec(__i18nT('v3.ui.9c2d807f'), {
        error: __i18nT('v3.bridgeFmt.210319d4', { p0: sub }),
      });
  }
}

async function handleQuantOp(op: string, msg: Record<string, any>, ctx: Record<string, any>) {
  const call: QuantCall = ctx.call;
  const write: (value: Record<string, any>) => void = ctx.write;
  const id = String(msg.id || '');

  async function emitDetail(wsId: string) {
    if (!wsId) return;
    const current = await call('quant:request', 'workspace.get', { id: wsId }).catch(() => null);
    if (!current) return;
    const [book, hist, docs]: any[] = await Promise.all([
      current.product
        ? call('quant:request', 'native.source.book', {
            product: current.product,
            venue: current.venue,
          }).catch(() => null)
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
      else if (act === 'native-stop')
        await call('quant:request', 'native.stop', {}).catch(() => {});
      else if (act === 'native-paper-pause')
        await call('quant:request', 'native.paper.pause', { id }).catch(() => {});
      else if (act === 'native-paper-enable')
        await call('quant:request', 'native.paper.enable', { id }).catch(() => {});
      else if (act === 'native-paper-halt')
        await call('quant:request', 'native.paper.halt', { id }).catch(() => {});
      else if (act === 'native-paper-reset-halt')
        await call('quant:request', 'native.paper.reset-halt', { id }).catch(() => {});
      else if (act === 'strat-start')
        await call('quant:request', 'native.strategy.start', { id: msg.target }).catch(() => {});
      else if (act === 'strat-stop')
        await call('quant:request', 'native.strategy.stop', { id: msg.target }).catch(() => {});
      else if (act === 'recording-start')
        await call('quant:request', 'recording.start', { id }).catch(() => {});
      else if (act === 'replay-plan')
        await call('quant:request', 'replay.plan', { recordingId: msg.target }).catch(() => {});
      else if (act === 'exchange-connect')
        await call('quant:request', 'exchange.connect', { id }).catch(() => {});
      else if (act === 'exchange-disconnect')
        await call('quant:request', 'exchange.disconnect', { id }).catch(() => {});
      else if (act === 'execution-start')
        await call('quant:request', 'execution.start', { id: msg.target }).catch(() => {});
      else if (act === 'execution-stop')
        await call('quant:request', 'execution.stop', { id: msg.target }).catch(() => {});
      else if (act === 'execution-reconcile')
        await call('quant:request', 'execution.reconcile', { id }).catch(() => {});
      const section = await quantSubSection(call, sub, id);
      write({ type: 'rich_section', section });
      return true;
    }
    case 'quant_paper': {
      await call('quant:request', msg.action === 'pause' ? 'paper.pause' : 'paper.start', {
        id,
      }).catch((e) => write({ type: 'error', text: safeStr(e.message) }));
      await emitDetail(id);
      return true;
    }
    case 'quant_backtest': {
      const kind =
        msg.strategy === 'walk-forward'
          ? 'run.walk-forward'
          : msg.strategy === 'amm'
            ? 'run.amm'
            : 'run.backtest';
      const res = await call('quant:request', kind, {
        id,
        fast: Number(msg.fast || 9),
        slow: Number(msg.slow || 21),
        feeBps: Number(msg.feeBps || 10),
        slippageBps: Number(msg.slippageBps || 5),
      }).catch((e) => ({ ok: false, error: e.message }));
      if (res?.ok === false)
        write({ type: 'error', text: safeStr(res.error || __i18nT('v3.bridge.a8133660')) });
      else write({ type: 'note', text: __i18nT('v3.bridge.5a7b0613') });
      await emitDetail(id);
      return true;
    }
    case 'quant_export_run': {
      const res = await call('quant:request', 'run.get', { id, runId: msg.runId }).catch(
        () => null,
      );
      if (res) write({ type: 'note', text: __i18nT('v3.bridgeFmt.c3540cb9', { p0: msg.runId }) });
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
      if (res?.ok === false)
        write({ type: 'error', text: safeStr(res.error || __i18nT('v3.bridge.c9aacbda')) });
      else write({ type: 'note', text: __i18nT('v3.bridge.06627d1b') });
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
      write({ type: 'note', text: __i18nT('v3.bridge.6a7786b1') });
      await emitDetail(id);
      return true;
    case 'quant_import_dataset':
      await call('quant:request', 'dataset.import', { id, path: String(msg.path || '') }).catch(
        (e) => write({ type: 'error', text: safeStr(e.message) }),
      );
      await emitDetail(id);
      return true;
    case 'quant_research_open': {
      const doc = await call('quant:request', 'research.read', { id, docId: msg.docId }).catch(
        () => null,
      );
      if (doc) {
        write({
          type: 'form_open',
          form: {
            category: 'quant',
            action: 'noop',
            title: safeStr(doc.title || __i18nT('v3.ui.27e295f3')),
            submit_label: __i18nT('v3.effort.off'),
            fields: [
              {
                name: 'content',
                label: __i18nT('ui.modal.content'),
                kind: 'info',
                value: safeStr(doc.content || doc.text || '', 20_000),
              },
            ],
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
