/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { parseUnits, formatUnits } = require('ethers');
const { id } = require('./coinbase-exchange');

const freshness = 15000;
const pageSize = 20;
const maxHoldPages = 10;
const currencyCode = /^[A-Z0-9]{1,16}$/;
function fail(code) {
  throw Error(code);
}
function amount(value) {
  if (typeof value !== 'string' || !/^\d{1,18}(?:\.\d{1,18})?$/.test(value))
    fail('EXCHANGE_FUNDING_RESPONSE');
  return parseUnits(value, 18);
}
const show = (value) => formatUnits(value, 18).replace(/\.0$/, '');

function balances(rows, profileId) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 512) fail('EXCHANGE_FUNDING_RESPONSE');
  const ids = new Set(),
    currencies = new Set();
  const assets = rows.map((row) => {
    if (row?.profile_id !== profileId) fail('EXCHANGE_PROFILE');
    if (
      !id.test(row.id) ||
      typeof row.currency !== 'string' ||
      !currencyCode.test(row.currency) ||
      typeof row.trading_enabled !== 'boolean' ||
      ids.has(row.id.toLowerCase()) ||
      currencies.has(row.currency)
    )
      fail('EXCHANGE_FUNDING_RESPONSE');
    ids.add(row.id.toLowerCase());
    currencies.add(row.currency);
    const balance = amount(row.balance),
      available = amount(row.available),
      hold = amount(row.hold);
    return {
      id: row.id,
      currency: row.currency,
      balance: show(balance),
      available: show(available),
      hold: show(hold),
      pendingDeposit: row.pending_deposit == null ? null : show(amount(row.pending_deposit)),
      difference: show(balance - available - hold),
      tradingEnabled: row.trading_enabled,
    };
  });
  return assets.sort((a, b) => a.currency.localeCompare(b.currency));
}

function attributes(asset) {
  const { id: _accountId, ...view } = asset;
  return view;
}

async function queryHolds(exchange, env, account, asset, signal) {
  const holds = [],
    cursors = new Set(),
    seen = new Set();
  let after,
    total = 0n;
  for (let page = 0; page <= maxHoldPages; page++) {
    signal.throwIfAborted();
    const next = await exchange.api.holds(env, account, asset.id, after, signal);
    if (!Array.isArray(next.items) || next.items.length > 100) fail('EXCHANGE_FUNDING_RESPONSE');
    if (page === maxHoldPages && next.items.length) fail('EXCHANGE_FUNDING_LIMIT');
    for (const row of next.items) {
      if (
        !row ||
        !id.test(row.id) ||
        seen.has(row.id.toLowerCase()) ||
        typeof row.type !== 'string' ||
        !/^[a-z_]{1,40}$/.test(row.type) ||
        typeof row.ref !== 'string' ||
        row.ref.length > 128 ||
        (row.type === 'order' && !id.test(row.ref))
      )
        fail('EXCHANGE_FUNDING_RESPONSE');
      const value = amount(row.amount);
      if (value <= 0n) fail('EXCHANGE_FUNDING_RESPONSE');
      seen.add(row.id.toLowerCase());
      total += value;
      holds.push({ id: row.id, type: row.type, reference: row.ref, amount: show(value) });
    }
    if (!next.items.length || !next.after) return { holds, total };
    if (!/^[a-z\d:_+.\-=/]{1,256}$/i.test(next.after) || cursors.has(next.after))
      fail('EXCHANGE_FUNDING_RESPONSE');
    after = next.after;
    cursors.add(after);
  }
}

class ExchangeFunding {
  constructor(exchange) {
    this.exchange = exchange;
    this.cache = new Map();
    this.pending = new Map();
  }

  ensureAccount(env, account, signal) {
    signal?.throwIfAborted();
    if (this.exchange.closed || this.exchange.accounts.get(env) !== account)
      fail('EXCHANGE_FUNDING_CHANGED');
  }

  async request(env, account, input, { workspaceId, assets, signal } = {}) {
    const { offset = 0, refresh = false, currency } = input;
    if (!Number.isSafeInteger(offset) || offset < 0 || typeof refresh !== 'boolean')
      fail('EXCHANGE_PAGE');
    if (
      currency !== undefined &&
      (typeof currency !== 'string' ||
        !currencyCode.test(currency) ||
        (assets && !assets.includes(currency)))
    )
      fail('EXCHANGE_FUNDING_ASSET');
    this.ensureAccount(env, account, signal);
    const key = currency ? `${env}:${currency}` : env;
    let snapshot = this.cache.get(key);
    const now = Date.now();
    if (
      refresh ||
      snapshot?.account !== account ||
      now < snapshot.checkedAt ||
      now - snapshot.checkedAt > freshness
    ) {
      if (this.pending.size >= 2 || this.pending.has(key)) fail('EXCHANGE_FUNDING_BUSY');
      const controller = new AbortController();
      const bounded = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(18000),
        ...(signal ? [signal] : []),
      ]);
      this.pending.set(key, controller);
      try {
        snapshot = await this.fetch(env, account, currency, bounded);
        this.ensureAccount(env, account, bounded);
        this.cache.set(key, snapshot);
        for (const [cachedKey, cached] of this.cache) {
          if (Date.now() - cached.checkedAt > freshness || this.cache.size > 12)
            this.cache.delete(cachedKey);
        }
      } finally {
        this.pending.delete(key);
      }
    }
    this.ensureAccount(env, account, signal);
    const common = { env, profileId: account.profileId, checkedAt: snapshot.checkedAt, offset };
    if (!currency) {
      const rows = snapshot.assets.filter((row) => !assets || assets.includes(row.currency));
      return {
        ...common,
        assets: rows.slice(offset, offset + pageSize).map(attributes),
        total: rows.length,
        next: offset + pageSize < rows.length ? offset + pageSize : null,
      };
    }
    const asset = attributes(snapshot.asset);
    if (!snapshot.holds)
      return {
        ...common,
        asset,
        status: snapshot.status,
        items: [],
        total: null,
        next: null,
        totals: null,
      };
    const view = this.projectHolds(env, account, asset.currency, snapshot.holds, workspaceId);
    return {
      ...common,
      asset,
      status: 'verified',
      totals: view.totals,
      total: view.items.length,
      next: offset + pageSize < view.items.length ? offset + pageSize : null,
      items: view.items.slice(offset, offset + pageSize),
    };
  }

  async fetch(env, account, currency, signal) {
    const read = async () =>
      balances(await this.exchange.api.accounts(env, account, signal), account.profileId);
    const assets = await read();
    this.ensureAccount(env, account, signal);
    if (!currency) return { account, assets, checkedAt: Date.now() };
    const asset = assets.find((row) => row.currency === currency);
    if (!asset) fail('EXCHANGE_FUNDING_ASSET');
    let sample;
    try {
      sample = await queryHolds(this.exchange, env, account, asset, signal);
    } catch (error) {
      this.ensureAccount(env, account, signal);
      if (['EXCHANGE_AUTH', 'EXCHANGE_PROFILE'].includes(error.message)) throw error;
      return {
        account,
        asset,
        checkedAt: Date.now(),
        status: error.message === 'EXCHANGE_FUNDING_LIMIT' ? 'limited' : 'unavailable',
      };
    }
    const latest = (await read()).find((row) => row.currency === currency);
    this.ensureAccount(env, account, signal);
    if (!latest || latest.id !== asset.id) fail('EXCHANGE_FUNDING_CHANGED');
    const stable = ['balance', 'available', 'hold', 'pendingDeposit', 'tradingEnabled'].every(
      (key) => latest[key] === asset[key],
    );
    const checkedAt = Date.now();
    if (!stable || show(sample.total) !== latest.hold)
      return { account, asset: latest, checkedAt, status: 'unconfirmed' };
    return { account, asset: latest, checkedAt, holds: sample.holds };
  }

  projectHolds(env, account, currency, holds, workspaceId) {
    const orders = new Map();
    for (const order of this.exchange.orders) {
      if (order.env !== env || order.profileId !== account.profileId || !id.test(order.venueId))
        continue;
      const [base, quote] = order.product.split('-');
      if ((order.side === 'buy' ? quote : base) !== currency) continue;
      const key = order.venueId.toLowerCase();
      orders.set(key, orders.has(key) ? null : order);
    }
    const totals = { trackedOrder: 0n, unattributedOrder: 0n, nonOrder: 0n };
    const items = [];
    for (const hold of holds) {
      const order = hold.type === 'order' ? orders.get(hold.reference.toLowerCase()) : null;
      const tracked = order && (!workspaceId || order.workspaceId === workspaceId);
      const source = tracked
        ? 'trackedOrder'
        : hold.type === 'order'
          ? 'unattributedOrder'
          : 'nonOrder';
      totals[source] += amount(hold.amount);
      // An Agent may see profile aggregates, with identifiers limited to its workspace.
      if (!workspaceId || tracked)
        items.push({ ...hold, source, orderId: tracked ? order.clientId : null });
    }
    return {
      totals: Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, show(value)])),
      items,
    };
  }

  drop(env) {
    for (const key of this.cache.keys())
      if (key === env || key.startsWith(env + ':')) this.cache.delete(key);
    for (const [key, controller] of this.pending) {
      if (key === env || key.startsWith(env + ':'))
        controller.abort(Error('EXCHANGE_FUNDING_CHANGED'));
    }
  }
}

module.exports = { ExchangeFunding };
