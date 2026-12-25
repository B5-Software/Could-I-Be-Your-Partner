/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { parseUnits, formatUnits } = require('ethers') as {
  parseUnits(value: string, decimals: number): bigint;
  formatUnits(value: bigint, decimals: number): string;
};
const { id } = require('./coinbase-exchange') as { id: RegExp };

const freshness = 15000;
const pageSize = 20;
const maxHoldPages = 10;
const currencyCode = /^[A-Z0-9]{1,16}$/;
function fail(code: string): never {
  throw Error(code);
}
function amount(value: unknown): bigint {
  if (typeof value !== 'string' || !/^\d{1,18}(?:\.\d{1,18})?$/.test(value))
    fail('EXCHANGE_FUNDING_RESPONSE');
  return parseUnits(value, 18);
}
const show = (value: bigint): string => formatUnits(value, 18).replace(/\.0$/, '');

interface AssetView {
  id: string;
  currency: string;
  balance: string;
  available: string;
  hold: string;
  pendingDeposit: string | null;
  difference: string;
  tradingEnabled: boolean;
  [key: string]: unknown;
}

function balances(rows: unknown, profileId: unknown): AssetView[] {
  if (!Array.isArray(rows) || !rows.length || rows.length > 512) fail('EXCHANGE_FUNDING_RESPONSE');
  const ids = new Set<string>(),
    currencies = new Set<string>();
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

interface AssetAttributes {
  currency: string;
  balance: string;
  available: string;
  hold: string;
  pendingDeposit: string | null;
  difference: string;
  tradingEnabled: boolean;
  [key: string]: unknown;
}
function attributes(asset: AssetView): AssetAttributes {
  const { id: _accountId, ...view } = asset;
  return view;
}

interface HoldView {
  id: string;
  type: string;
  reference: string;
  amount: string;
  [key: string]: unknown;
}
interface FundingAccount {
  profileId: string;
  [key: string]: unknown;
}
interface FundingOrder {
  env?: string;
  profileId?: string;
  venueId?: string;
  product: string;
  side?: string;
  workspaceId?: string;
  clientId?: string;
  [key: string]: unknown;
}
interface HoldsResponse {
  items?: unknown;
  after?: string;
}
interface FundingApi {
  holds(
    env: string,
    account: FundingAccount,
    assetId: string,
    after: string | undefined,
    signal: AbortSignal,
  ): Promise<HoldsResponse>;
  accounts(env: string, account: FundingAccount, signal: AbortSignal): Promise<unknown>;
}
interface FundingExchange {
  closed?: boolean;
  accounts: Map<string, FundingAccount>;
  orders: FundingOrder[];
  api: FundingApi;
}
interface SnapshotBase {
  account: FundingAccount;
  checkedAt: number;
}
type FundingSnapshot =
  | (SnapshotBase & {
      assets: AssetView[];
      asset?: undefined;
      status?: undefined;
      holds?: undefined;
    })
  | (SnapshotBase & { asset: AssetView; status: string; assets?: undefined; holds?: undefined })
  | (SnapshotBase & {
      asset: AssetView;
      holds: HoldView[];
      assets?: undefined;
      status?: undefined;
    });

async function queryHolds(
  exchange: FundingExchange,
  env: string,
  account: FundingAccount,
  asset: AssetView,
  signal: AbortSignal,
): Promise<{ holds: HoldView[]; total: bigint } | undefined> {
  const holds: HoldView[] = [],
    cursors = new Set<string>(),
    seen = new Set<string>();
  let after: string | undefined,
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

interface FundingRequestInput {
  offset?: number;
  refresh?: boolean;
  currency?: string;
  [key: string]: unknown;
}
interface FundingRequestOptions {
  workspaceId?: string;
  assets?: string[];
  signal?: AbortSignal;
}
interface ProjectedItem extends HoldView {
  source: string;
  orderId: string | null | undefined;
}

class ExchangeFunding {
  declare exchange: FundingExchange;
  declare cache: Map<string, FundingSnapshot>;
  declare pending: Map<string, AbortController>;
  constructor(exchange: FundingExchange) {
    this.exchange = exchange;
    this.cache = new Map();
    this.pending = new Map();
  }

  ensureAccount(env: string, account: FundingAccount, signal?: AbortSignal): void {
    signal?.throwIfAborted();
    if (this.exchange.closed || this.exchange.accounts.get(env) !== account)
      fail('EXCHANGE_FUNDING_CHANGED');
  }

  async request(
    env: string,
    account: FundingAccount,
    input: FundingRequestInput,
    { workspaceId, assets, signal }: FundingRequestOptions = {},
  ) {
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
    const common = { env, profileId: account.profileId, checkedAt: snapshot!.checkedAt, offset };
    if (!currency) {
      const rows = snapshot!.assets!.filter((row) => !assets || assets.includes(row.currency));
      return {
        ...common,
        assets: rows.slice(offset, offset + pageSize).map(attributes),
        total: rows.length,
        next: offset + pageSize < rows.length ? offset + pageSize : null,
      };
    }
    const asset = attributes(snapshot!.asset!);
    if (!snapshot!.holds)
      return {
        ...common,
        asset,
        status: snapshot!.status,
        items: [],
        total: null,
        next: null,
        totals: null,
      };
    const view = this.projectHolds(env, account, asset.currency, snapshot!.holds, workspaceId);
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

  async fetch(
    env: string,
    account: FundingAccount,
    currency: string | undefined,
    signal: AbortSignal,
  ): Promise<FundingSnapshot> {
    const read = async (): Promise<AssetView[]> =>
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
      if (
        ['EXCHANGE_AUTH', 'EXCHANGE_PROFILE'].includes(
          (error as { message?: string }).message as string,
        )
      )
        throw error;
      return {
        account,
        asset,
        checkedAt: Date.now(),
        status:
          (error as { message?: string }).message === 'EXCHANGE_FUNDING_LIMIT'
            ? 'limited'
            : 'unavailable',
      };
    }
    const latest = (await read()).find((row) => row.currency === currency);
    this.ensureAccount(env, account, signal);
    if (!latest || latest.id !== asset.id) fail('EXCHANGE_FUNDING_CHANGED');
    const stable = ['balance', 'available', 'hold', 'pendingDeposit', 'tradingEnabled'].every(
      (key) => latest[key] === asset[key],
    );
    const checkedAt = Date.now();
    if (!stable || show(sample!.total) !== latest.hold)
      return { account, asset: latest, checkedAt, status: 'unconfirmed' };
    return { account, asset: latest, checkedAt, holds: sample!.holds };
  }

  projectHolds(
    env: string,
    account: FundingAccount,
    currency: string,
    holds: HoldView[],
    workspaceId?: string,
  ): { totals: Record<string, string>; items: ProjectedItem[] } {
    const orders = new Map<string, FundingOrder | null>();
    for (const order of this.exchange.orders) {
      if (
        order.env !== env ||
        order.profileId !== account.profileId ||
        !id.test(order.venueId as string)
      )
        continue;
      const [base, quote] = order.product.split('-');
      if ((order.side === 'buy' ? quote : base) !== currency) continue;
      const key = (order.venueId as string).toLowerCase();
      orders.set(key, orders.has(key) ? null : order);
    }
    const totals = { trackedOrder: 0n, unattributedOrder: 0n, nonOrder: 0n };
    const items: ProjectedItem[] = [];
    for (const hold of holds) {
      const order = hold.type === 'order' ? orders.get(hold.reference.toLowerCase()) : null;
      const tracked = order && (!workspaceId || order.workspaceId === workspaceId);
      const source: 'trackedOrder' | 'unattributedOrder' | 'nonOrder' = tracked
        ? 'trackedOrder'
        : hold.type === 'order'
          ? 'unattributedOrder'
          : 'nonOrder';
      totals[source] += amount(hold.amount);
      // An Agent may see profile aggregates, with identifiers limited to its workspace.
      if (!workspaceId || tracked)
        items.push({ ...hold, source, orderId: tracked ? order!.clientId : null });
    }
    return {
      totals: Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, show(value)])),
      items,
    };
  }

  drop(env: string): void {
    for (const key of this.cache.keys())
      if (key === env || key.startsWith(env + ':')) this.cache.delete(key);
    for (const [key, controller] of this.pending) {
      if (key === env || key.startsWith(env + ':'))
        controller.abort(Error('EXCHANGE_FUNDING_CHANGED'));
    }
  }
}

export = { ExchangeFunding };
