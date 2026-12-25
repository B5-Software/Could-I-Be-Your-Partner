/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { createHash } = require('node:crypto') as typeof import('node:crypto');
const { SubscriptionPacer } = require('./subscription-pacer') as {
  SubscriptionPacer: new () => {
    run(send: () => unknown): Promise<unknown>;
  };
};
interface StreamSource {
  instrument?: string;
  desired?: boolean;
  phase?: string;
  start(): Promise<Record<string, unknown>>;
  stop(): Promise<unknown>;
  inspect(): { phase?: string; desired?: boolean; [key: string]: unknown };
}
type StreamConstructor = new (options: Record<string, unknown>) => StreamSource;
const { CoinbaseStream, PRODUCTS, amount, decimal, calibrateClock } =
  require('./coinbase-stream') as {
    CoinbaseStream: StreamConstructor;
    PRODUCTS: string[];
    amount(value: unknown, positive?: boolean): bigint;
    decimal(atoms: bigint): string;
    calibrateClock(read: () => Promise<unknown>): unknown;
  };
const { KrakenStream } = require('./kraken-stream') as { KrakenStream: StreamConstructor };
interface VenueInfo {
  id: string;
  label: string;
  [key: string]: unknown;
}
const { venues } = require('../../../shared/quant-native-venues.json') as {
  venues: VenueInfo[];
};
const fail = (code: string): never => {
  throw Object.assign(Error(code), { code });
};
function nativeSourceKey(product: string, venue: string = 'coinbase'): string {
  if (!venues.some((item) => item.id === venue) || !PRODUCTS.includes(product))
    fail('SOURCE_MARKET_INVALID');
  return venue === 'coinbase' ? product : venue + ':' + product;
}
interface NativeSourceOption {
  product?: string;
  venue?: string;
  instrument?: string;
  phase?: string;
  [key: string]: unknown;
}
function selectNativeSource(
  sources: NativeSourceOption[],
  product: string,
  venue: string = 'coinbase',
): NativeSourceOption | undefined {
  nativeSourceKey(product, venue);
  return sources.find(
    (source) => source.product === product && (source.venue || 'coinbase') === venue,
  );
}
interface KrakenMetadata {
  wsname: string;
  altname: string;
  aclass_base: string;
  aclass_quote: string;
  status: string;
  lot_decimals: number;
  lot_multiplier: number;
  tick_size: string;
  costmin: string;
  ordermin: string;
  [key: string]: unknown;
}
interface CoinbaseMetadata {
  product_id: string;
  product_type: string;
  base_currency_id: string;
  quote_currency_id: string;
  is_disabled: boolean;
  trading_disabled: boolean;
  cancel_only: boolean;
  auction_mode: boolean;
  price_increment: string;
  base_increment: string;
  quote_min_size: string;
  [key: string]: unknown;
}
interface NativeMarket {
  krakenProduct(product: string): Promise<KrakenMetadata>;
  publicProduct(product: string): Promise<CoinbaseMetadata>;
  publicTime(): Promise<unknown>;
}
interface MarketRules {
  base: string;
  quote: string;
  tick: string;
  lot: string;
  min_notional: string;
  min_quantity?: string;
  [key: string]: unknown;
}
async function marketRules(
  market: NativeMarket,
  product: string,
  venue: string,
): Promise<MarketRules> {
  const [base, quote] = product.split('-');
  if (venue === 'kraken') {
    const metadata = await market.krakenProduct(product);
    const legacyBase = base === 'BTC' ? 'XBT' : base;
    if (
      metadata.wsname !== legacyBase + '/' + quote ||
      metadata.altname !== legacyBase + quote ||
      metadata.aclass_base !== 'currency' ||
      metadata.aclass_quote !== 'currency'
    )
      fail('SOURCE_PRODUCT_MISMATCH');
    if (metadata.status !== 'online') fail('SOURCE_MARKET_UNAVAILABLE');
    if (
      !Number.isInteger(metadata.lot_decimals) ||
      metadata.lot_decimals < 0 ||
      metadata.lot_decimals > 18 ||
      metadata.lot_multiplier !== 1
    )
      fail('SOURCE_MARKET_RULES_INVALID');
    return {
      base,
      quote,
      tick: decimal(amount(metadata.tick_size, true)),
      lot: decimal(10n ** BigInt(18 - metadata.lot_decimals)),
      min_notional: decimal(amount(metadata.costmin, true)),
      min_quantity: decimal(amount(metadata.ordermin, true)),
    };
  }
  const metadata = await market.publicProduct(product);
  if (
    metadata.product_id !== product ||
    metadata.product_type !== 'SPOT' ||
    metadata.base_currency_id !== base ||
    metadata.quote_currency_id !== quote
  )
    fail('SOURCE_PRODUCT_MISMATCH');
  if (
    metadata.is_disabled ||
    metadata.trading_disabled ||
    metadata.cancel_only ||
    metadata.auction_mode
  )
    fail('SOURCE_MARKET_UNAVAILABLE');
  return {
    base,
    quote,
    tick: decimal(amount(metadata.price_increment, true)),
    lot: decimal(amount(metadata.base_increment, true)),
    min_notional: decimal(amount(metadata.quote_min_size, true)),
  };
}
interface NativeEngine {
  state: string;
  call(method: string, params?: unknown): Promise<Record<string, unknown>>;
}
interface SourceAssumptions {
  feeBps: number;
  feeKind: string;
  tick: string;
  lot: string;
  minNotional: string;
  venue: string;
  quoteCurrency: string;
  minQuantity?: string;
  execution: string;
  baseAmm: boolean;
  [key: string]: unknown;
}
interface SourceEntry {
  source: StreamSource;
  assumptions: SourceAssumptions;
  instrument: { id: string; [key: string]: unknown };
}
interface PendingSource {
  product: string;
  venue: string;
  phase: string;
  desired: boolean;
  lastError: string | null;
}
interface NativeMarketsOptions {
  engine: NativeEngine;
  market: NativeMarket;
  publish?: (event: Record<string, unknown>) => unknown;
  sourceOptions?: Record<string, unknown>;
}
class NativeMarkets {
  declare engine: NativeEngine;
  declare market: NativeMarket;
  declare publish: (event: Record<string, unknown>) => unknown;
  declare sourceOptions: Record<string, unknown>;
  declare sources: Map<string, SourceEntry>;
  declare starting: Map<string, { task: Promise<unknown>; feeBps: number }>;
  declare revisions: Map<string, number>;
  declare pending: Map<string, PendingSource>;
  declare disposed: boolean;
  declare subscriptions: { run(send: () => unknown): Promise<unknown> };
  constructor({ engine, market, publish = () => {}, sourceOptions = {} }: NativeMarketsOptions) {
    Object.assign(this, { engine, market, publish, sourceOptions });
    this.sources = new Map();
    this.starting = new Map();
    this.revisions = new Map();
    this.pending = new Map();
    this.disposed = false;
    this.subscriptions = new SubscriptionPacer();
  }
  inspect() {
    return {
      venue: 'coinbase',
      products: PRODUCTS,
      venues: venues.map((venue) => ({ ...venue, products: PRODUCTS })),
      sources: [...new Set([...this.sources.keys(), ...this.pending.keys()])].map(
        (product) =>
          this.pending.get(product) || {
            ...this.sources.get(product)!.source.inspect(),
            assumptions: this.sources.get(product)!.assumptions,
          },
      ),
    };
  }
  changed(): void {
    try {
      this.publish({ type: 'quant-market-sources-changed', ...this.inspect() });
    } catch {}
  }
  async start({
    product,
    venue = 'coinbase',
    feeBps = 10,
  }: { product?: string; venue?: string; feeBps?: number } = {}) {
    const key = nativeSourceKey(product as string, venue);
    if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > 1000) fail('SOURCE_FEE_INVALID');
    const pending = this.starting.get(key);
    if (pending) {
      if (pending.feeBps !== feeBps) fail('SOURCE_STOP_BEFORE_FEE_CHANGE');
      return pending.task;
    }
    const task = this.begin(key, product as string, venue, feeBps).finally(() =>
      this.starting.delete(key),
    );
    this.starting.set(key, { task, feeBps });
    return task;
  }
  async begin(key: string, product: string, venue: string, feeBps: number) {
    if (this.disposed) fail('QUANT_STOPPED');
    if (this.engine.state !== 'connected') fail('NATIVE_NOT_RUNNING');
    const previous = this.sources.get(key);
    if (previous?.source.desired) {
      if (previous.assumptions.feeBps !== feeBps) fail('SOURCE_STOP_BEFORE_FEE_CHANGE');
      return { ...previous.source.inspect(), assumptions: previous.assumptions };
    }
    const revision = (this.revisions.get(key) || 0) + 1;
    this.revisions.set(key, revision);
    this.pending.set(key, {
      product,
      venue,
      phase: 'resolving',
      desired: true,
      lastError: null,
    });
    this.changed();
    try {
      const rules = await marketRules(this.market, product, venue);
      if (this.disposed || this.revisions.get(key) !== revision)
        return { product, venue, phase: 'stopped', desired: false };
      const config = { ...rules, fee_bps: feeBps };
      const hash = createHash('sha256')
        .update(JSON.stringify(config) as string)
        .digest('hex')
        .slice(0, 16);
      const instrument = { id: venue + ':' + product + ':' + hash, ...config };
      await this.engine.call('instrument.register', instrument);
      if (this.disposed || this.revisions.get(key) !== revision)
        return { product, venue, phase: 'stopped', desired: false };
      if (previous) await previous.source.stop();
      if (this.disposed || this.revisions.get(key) !== revision)
        return { product, venue, phase: 'stopped', desired: false };
      const assumptions: SourceAssumptions = {
        feeBps,
        feeKind: 'assumed-maker',
        tick: config.tick,
        lot: config.lot,
        minNotional: config.min_notional,
        venue,
        quoteCurrency: config.quote,
        ...(config.min_quantity && { minQuantity: config.min_quantity }),
        execution: 'paper-only',
        baseAmm: false,
      };
      const Stream: StreamConstructor = venue === 'kraken' ? KrakenStream : CoinbaseStream;
      const source = new Stream({
        engine: this.engine,
        product,
        instrument: instrument.id,
        publish: this.publish,
        ...(venue === 'coinbase' && {
          calibrate: () => calibrateClock(() => this.market.publicTime()),
        }),
        subscribe: (send: () => unknown) => this.subscriptions.run(send),
        ...this.sourceOptions,
      });
      this.sources.set(key, { source, assumptions, instrument });
      this.pending.delete(key);
      const state = await source.start();
      this.changed();
      return { ...state, assumptions };
    } catch (error) {
      if (this.revisions.get(key) === revision && !this.disposed) {
        const failure = error as { code?: string; message?: string };
        const code = /^[A-Z][A-Z_0-9]{1,80}$/.test(failure.code || failure.message || '')
          ? (failure.code || failure.message)!
          : 'SOURCE_METADATA_FAILED';
        this.pending.set(key, {
          product,
          venue,
          phase: 'failed',
          desired: false,
          lastError: code,
        });
        this.changed();
        throw Error(code);
      }
      return { product, venue, phase: 'stopped', desired: false };
    }
  }
  async stop(product: string, venue: string) {
    const key = nativeSourceKey(product, venue);
    this.revisions.set(key, (this.revisions.get(key) || 0) + 1);
    this.pending.delete(key);
    await this.sources.get(key)?.source.stop();
    this.changed();
    return this.inspect();
  }
  async stopAll(): Promise<void> {
    for (const key of [...this.sources.keys(), ...this.starting.keys()])
      this.revisions.set(key, (this.revisions.get(key) || 0) + 1);
    this.pending.clear();
    await Promise.all([...this.sources.values()].map(({ source }) => source.stop()));
    this.changed();
  }
  async book(product: string, venue: string) {
    const key = nativeSourceKey(product, venue);
    const entry = this.sources.get(key);
    if (!entry) fail('SOURCE_NOT_STARTED');
    const inactive = (reason: string) => ({
      valid: false,
      eligible: false,
      reason,
      bids: [],
      asks: [],
      source: entry!.source.inspect(),
      assumptions: entry!.assumptions,
    });
    if (this.engine.state !== 'connected') return inactive('NATIVE_NOT_RUNNING');
    let book: Record<string, unknown> & { eligible?: boolean };
    try {
      book = await this.engine.call('book', { id: entry!.source.instrument });
    } catch (error) {
      if (this.engine.state !== 'connected') return inactive('NATIVE_NOT_RUNNING');
      if ((error as { code?: unknown }).code === 'BOOK_SNAPSHOT_REQUIRED')
        return inactive('SOURCE_NOT_READY');
      throw error;
    }
    const source = entry!.source.inspect();
    return {
      ...book,
      eligible: source.phase === 'ready' && book.eligible,
      source,
      assumptions: entry!.assumptions,
    };
  }
  nativeChanged(event: { type?: string; native?: { state?: unknown } | null }): void {
    if (
      event.type === 'quant-native-changed' &&
      !['connected', 'starting'].includes(event.native?.state as string)
    )
      void this.stopAll().catch(() => {});
  }
  dispose(): void {
    this.disposed = true;
    void this.stopAll().catch(() => {});
  }
}

export { NativeMarkets, nativeSourceKey, selectNativeSource };
