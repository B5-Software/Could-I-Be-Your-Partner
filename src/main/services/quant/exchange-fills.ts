/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const path = require('node:path') as typeof import('node:path');
const { createHash } = require('node:crypto') as typeof import('node:crypto');
const { parseUnits, formatUnits } = require('ethers') as {
  parseUnits(value: string, decimals?: number): bigint;
  formatUnits(value: bigint, decimals?: number): string;
};
const { id } = require('./coinbase-exchange') as { id: RegExp };
const { summarizeFillBook } = require('./exchange-performance') as {
  summarizeFillBook(
    orders: OrderRecord[],
    evidence: (order: OrderRecord) => Promise<unknown>,
    signal: AbortSignal,
  ): Promise<unknown>;
};

const pageSize = 20;
const upstreamPageSize = 100;
const maxPages = 25;
const maxBytes = 1024 * 1024;
const scale = 10n ** 18n;
interface OrderIdentity {
  env: string;
  profileId: string;
  venueId?: string | null;
  product: string;
  side: string;
}
interface OrderRecord extends OrderIdentity {
  clientId: string;
  status: string;
  filledSize: string | null;
  fillFees?: string | null;
  executedValue?: string | null;
  settled?: boolean | null;
  [key: string]: unknown;
}
interface FillItem {
  tradeId: string;
  time: string;
  price: string;
  size: string;
  fee: string;
  settled: boolean;
  liquidity: string;
  fundingCurrency: string | null;
}
interface StoredSnapshot {
  order: ReturnType<typeof identity>;
  observedAt: number;
  size: string;
  reportedFees: string | null;
  reportedValue: string | null;
  executedValue: string;
  orderSettled: boolean;
  unsettled: number;
  items: FillItem[];
  [key: string]: unknown;
}
interface ExchangeAccount {
  profileId?: string;
  [key: string]: unknown;
}
interface FillBatch {
  items?: unknown;
  after?: unknown;
}
interface ExchangeLike {
  service: { directory: string };
  orders: OrderRecord[];
  accounts: Map<string, ExchangeAccount>;
  closed?: boolean;
  account(env: string): Promise<ExchangeAccount>;
  api: {
    fills(
      env: string,
      account: ExchangeAccount,
      order: OrderRecord,
      after: string | undefined,
      signal: AbortSignal,
    ): Promise<FillBatch>;
  };
  write(file: string, value: unknown): void;
}

const digest = (value: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(value) as string)
    .digest('hex');
function fail(code: string): never {
  throw new Error(code);
}

function decimal(value: unknown, signed = false): bigint {
  if (
    typeof value !== 'string' ||
    !/^-?\d{1,18}(?:\.\d{1,18})?$/.test(value) ||
    (!signed && value.startsWith('-'))
  )
    fail('EXCHANGE_FILLS_RESPONSE');
  return parseUnits(value, 18);
}

const text = (value: bigint): string => formatUnits(value, 18).replace(/\.0$/, '');
const identity = ({ env, profileId, venueId, product, side }: OrderIdentity) => ({
  env,
  profileId,
  venueId,
  product,
  side,
});

function normalize(row: Record<string, unknown> | null | undefined, order: OrderRecord): FillItem {
  if (
    !row ||
    row.order_id !== order.venueId ||
    row.profile_id !== order.profileId ||
    row.product_id !== order.product ||
    row.side !== order.side ||
    (row.market_type != null && row.market_type !== 'spot') ||
    typeof row.trade_id !== 'number' ||
    !Number.isSafeInteger(row.trade_id) ||
    row.trade_id <= 0 ||
    typeof row.settled !== 'boolean' ||
    typeof row.liquidity !== 'string' ||
    !['M', 'T', 'O'].includes(row.liquidity) ||
    typeof row.created_at !== 'string' ||
    row.created_at.length > 48 ||
    !Number.isFinite(Date.parse(row.created_at)) ||
    (row.funding_currency != null &&
      (typeof row.funding_currency !== 'string' || !/^[A-Z0-9]{1,16}$/.test(row.funding_currency)))
  )
    fail('EXCHANGE_FILLS_RESPONSE');
  const price = decimal(row.price);
  const size = decimal(row.size);
  if (price <= 0n || size <= 0n) fail('EXCHANGE_FILLS_RESPONSE');
  return {
    tradeId: String(row.trade_id),
    time: row.created_at,
    price: text(price),
    size: text(size),
    fee: text(decimal(row.fee, true)),
    settled: row.settled,
    liquidity: row.liquidity,
    fundingCurrency: (row.funding_currency as string | null | undefined) ?? null,
  };
}

async function read(file: string, order: OrderRecord): Promise<StoredSnapshot | null> {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > maxBytes) fail('EXCHANGE_FILLS_STORE');
    const { version, sha256, ...value } = JSON.parse(
      await fs.readFile(file, 'utf8'),
    ) as StoredSnapshot & { version?: unknown; sha256?: unknown };
    if (
      version !== 1 ||
      sha256 !== digest(value) ||
      digest(value.order) !== digest(identity(order)) ||
      !Array.isArray(value.items) ||
      value.items.length > maxPages * upstreamPageSize
    )
      fail('EXCHANGE_FILLS_STORE');
    return value;
  } catch (error) {
    if ((error as { code?: unknown }).code === 'ENOENT') return null;
    fail('EXCHANGE_FILLS_STORE');
  }
}

const stale = (snapshot: StoredSnapshot, order: OrderRecord | null | undefined): boolean =>
  snapshot.size !== order?.filledSize ||
  snapshot.reportedFees !== (order?.fillFees ?? null) ||
  snapshot.reportedValue !== (order?.executedValue ?? null) ||
  snapshot.orderSettled !== (order?.settled === true);

class ExchangeFills {
  declare exchange: ExchangeLike;
  declare running: Map<string, AbortController>;
  declare performanceRead?: AbortController | null;

  constructor(exchange: ExchangeLike) {
    this.exchange = exchange;
    this.running = new Map();
  }

  file(order: OrderRecord): string {
    if (!id.test(order.clientId)) fail('EXCHANGE_ORDER_ID');
    return path.join(this.exchange.service.directory, 'coinbase-fills', order.clientId + '.json');
  }

  async performance(
    scoped: (order: OrderRecord) => boolean,
    offset = 0,
    unknownStatuses: Set<string>,
    callerSignal?: AbortSignal,
  ) {
    if (!Number.isSafeInteger(offset) || offset < 0) fail('EXCHANGE_PAGE');
    if (this.performanceRead) fail('EXCHANGE_PERFORMANCE_BUSY');
    const controller = new AbortController();
    this.performanceRead = controller;
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(15000),
      ...(callerSignal ? [callerSignal] : []),
    ]);
    try {
      const orders = this.exchange.orders.filter(scoped);
      const groups = new Map<string, OrderRecord[]>();
      for (const order of orders) {
        if (
          !unknownStatuses.has(order.status) &&
          (order.filledSize === '0' || (order.status === 'rejected' && order.filledSize == null))
        )
          continue;
        const key = `${order.product}:${order.profileId}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(order);
      }
      const books: unknown[] = [];
      for (const key of [...groups.keys()].sort().slice(offset, offset + 4)) {
        books.push(
          await summarizeFillBook(
            groups.get(key)!,
            async (order) => {
              if (unknownStatuses.has(order.status)) return { reason: 'orderUnknown' };
              try {
                const snapshot = await read(this.file(order), order);
                if (!snapshot) return { reason: 'noFillEvidence' };
                if (stale(snapshot, order)) return { reason: 'staleFillEvidence' };
                return { snapshot };
              } catch {
                return { reason: 'invalidFillEvidence' };
              }
            },
            signal,
          ),
        );
      }
      signal.throwIfAborted();
      const current = this.exchange.orders.filter(scoped);
      if (current.length !== orders.length || current.some((row, index) => row !== orders[index]))
        fail('EXCHANGE_PERFORMANCE_CHANGED');
      return {
        books,
        total: groups.size,
        offset,
        next: offset + 4 < groups.size ? offset + 4 : null,
      };
    } finally {
      this.performanceRead = null;
    }
  }

  async request(
    order: OrderRecord,
    { offset = 0, refresh = false }: { offset?: number; refresh?: boolean } = {},
    signal?: AbortSignal | null,
  ) {
    if (!id.test(order.clientId) || !id.test(order.venueId as string)) fail('EXCHANGE_ORDER_ID');
    if (
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof refresh !== 'boolean'
    )
      fail('EXCHANGE_PAGE');
    const file = this.file(order);
    if (refresh) {
      if (this.running.has(order.clientId) || this.running.size >= 2) fail('EXCHANGE_FILLS_BUSY');
      const controller = new AbortController();
      this.running.set(order.clientId, controller);
      try {
        await this.refresh(
          order,
          file,
          AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(40000),
            ...(signal ? [signal] : []),
          ]),
        );
      } finally {
        this.running.delete(order.clientId);
      }
    }
    const snapshot = await read(file, order);
    const current = this.exchange.orders.find((row) => row.clientId === order.clientId);
    const total = snapshot?.items.length || 0;
    return {
      orderId: order.clientId,
      product: order.product,
      side: order.side,
      env: order.env,
      observedAt: snapshot?.observedAt ?? null,
      stale: Boolean(snapshot && stale(snapshot, current)),
      fillSize: snapshot?.size ?? null,
      expectedSize: current?.filledSize ?? null,
      reportedFees: snapshot?.reportedFees ?? null,
      executedValue: snapshot?.executedValue ?? null,
      unsettled: snapshot?.unsettled ?? null,
      total,
      offset,
      next: offset + pageSize < total ? offset + pageSize : null,
      items: snapshot?.items.slice(offset, offset + pageSize) || [],
    };
  }

  async refresh(order: OrderRecord, file: string, signal: AbortSignal): Promise<void> {
    const exchange = this.exchange;
    const account = await exchange.account(order.env);
    if (account.profileId !== order.profileId) fail('EXCHANGE_PROFILE');
    if (order.filledSize == null) fail('EXCHANGE_FILLS_MISMATCH');
    const expected = decimal(order.filledSize);
    const prior = await read(file, order);
    let after: string | undefined;
    const seen = new Set<string>();
    const items: FillItem[] = [];
    let lastId = Infinity,
      size = 0n,
      quote = 0n,
      fees = 0n,
      unsettled = 0;
    for (let page = 0; page <= maxPages; page++) {
      signal.throwIfAborted();
      const batch = await exchange.api.fills(order.env, account, order, after, signal);
      if (!Array.isArray(batch.items) || batch.items.length > upstreamPageSize)
        fail('EXCHANGE_FILLS_RESPONSE');
      if (page === maxPages && batch.items.length) fail('EXCHANGE_FILLS_LIMIT');
      for (const rawRow of batch.items as Array<Record<string, unknown>>) {
        const fill = normalize(rawRow, order);
        const tradeId = rawRow.trade_id as number;
        if (tradeId >= lastId) fail('EXCHANGE_FILLS_RESPONSE');
        lastId = tradeId;
        const quantity = decimal(fill.size);
        size += quantity;
        quote += decimal(fill.price) * quantity;
        fees += decimal(fill.fee, true);
        if (!fill.settled) unsettled++;
        items.push(fill);
      }
      if (!batch.items.length || !batch.after) break;
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(batch.after as string) || seen.has(batch.after as string))
        fail('EXCHANGE_FILLS_RESPONSE');
      seen.add(batch.after as string);
      after = batch.after as string;
    }
    signal.throwIfAborted();
    const current = exchange.orders.find((row) => row.clientId === order.clientId);
    if (
      exchange.closed ||
      exchange.accounts.get(order.env) !== account ||
      !current ||
      digest(identity(current)) !== digest(identity(order)) ||
      current.filledSize !== order.filledSize ||
      current.fillFees !== order.fillFees ||
      current.executedValue !== order.executedValue ||
      current.settled !== order.settled ||
      size !== expected ||
      (order.fillFees != null && fees !== decimal(order.fillFees, true)) ||
      (order.executedValue != null && quote !== decimal(order.executedValue) * scale) ||
      (order.settled === true && unsettled) ||
      (prior && size < decimal(prior.size))
    )
      fail('EXCHANGE_FILLS_MISMATCH');
    if (prior) {
      const currentByTrade = new Map(items.map((row): [string, FillItem] => [row.tradeId, row]));
      for (const stored of prior.items) {
        const row = currentByTrade.get(stored.tradeId);
        if (
          !row ||
          (stored.settled && !row.settled) ||
          digest({ ...row, settled: stored.settled }) !== digest(stored)
        )
          fail('EXCHANGE_FILLS_MISMATCH');
      }
    }
    const value = {
      order: identity(order),
      observedAt: Date.now(),
      size: text(size),
      reportedFees: order.fillFees ?? null,
      reportedValue: order.executedValue ?? null,
      executedValue: formatUnits(quote, 36).replace(/\.0$/, ''),
      orderSettled: order.settled === true,
      unsettled,
      items,
    };
    try {
      exchange.write(file, { version: 1, ...value, sha256: digest(value) });
    } catch {
      fail('EXCHANGE_FILLS_STORE');
    }
  }

  dispose(): void {
    for (const controller of this.running.values()) controller.abort(Error('QUANT_STOPPED'));
    this.performanceRead?.abort(Error('QUANT_STOPPED'));
  }
}

export = { ExchangeFills };
