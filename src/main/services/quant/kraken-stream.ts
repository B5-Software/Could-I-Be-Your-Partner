/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { crc32 } = require('node:zlib') as typeof import('node:zlib');
interface EngineFeedResult {
  duplicate?: boolean;
  filled_orders?: number;
  [key: string]: unknown;
}
interface KrakenClock {
  offset_ns: string;
  uncertainty_ns: string;
  calibrated_at_ns: string;
}
interface KrakenPing {
  id: number;
  sent: number;
}
interface KrakenBookStamp {
  stamp: bigint;
  providerStamp: bigint | null;
  clock: KrakenClock | null | undefined;
}
interface BookRow {
  digits: string;
  size: string;
}
interface BookChange {
  side: 'bid' | 'ask';
  price: string;
  quantity: string;
}
interface KrakenBookMessage {
  symbol?: string;
  bids?: unknown;
  asks?: unknown;
  checksum?: number;
  timestamp?: string | null;
  [key: string]: unknown;
}
interface KrakenTrade {
  symbol?: string;
  timestamp: string;
  trade_id: unknown;
  side?: string;
  price: string;
  qty: string;
}
interface KrakenSubscribeResult {
  symbol?: string;
  channel?: string;
  depth?: number;
  snapshot?: boolean;
}
interface KrakenFrame {
  method?: string;
  req_id?: number;
  success?: boolean;
  error?: unknown;
  time_in?: unknown;
  time_out?: unknown;
  result?: KrakenSubscribeResult;
  channel?: string;
  type?: string;
  data?: unknown;
  [key: string]: unknown;
}
interface KrakenSession {
  socket: { send(data: string): unknown };
  pingId?: number | null;
  ping?: KrakenPing | null;
  clock?: KrakenClock | null;
  clockRetries?: number;
  bookSubscribed?: boolean;
  tradeSubscribed?: boolean;
  online?: boolean;
  bookStamp?: KrakenBookStamp | null;
  nativePublished?: boolean;
  needsSnapshotSince?: number;
  bids?: Map<bigint, string> | null;
  asks?: Map<bigint, string> | null;
  krakenBids?: Map<bigint, BookRow>;
  krakenAsks?: Map<bigint, BookRow>;
  bidFloor?: bigint | null;
  askCeiling?: bigint | null;
  sourceLagMs?: number | null;
  bookTime: { source_time_ns: string };
  epoch: string;
  tradeSequence: bigint;
  [key: string]: unknown;
}
interface MarketStreamBase {
  product: string;
  instrument: string;
  requiresMovingCoverage?: boolean;
  metrics: {
    latencyHolds: number;
    ignoredPreReadyTrades: number;
    duplicateTrades: number;
    appliedTrades: number;
    filledOrders: number;
    [key: string]: number;
  };
  phase: string;
  lastError: string | null;
  engine: { feed(method: string, params?: Record<string, unknown>): Promise<EngineFeedResult> };
  now(): number;
  emit(force?: boolean): void;
  current(session: KrakenSession): boolean;
  checkLocalClock(session: KrakenSession): void;
  publishSnapshot(
    session: KrakenSession,
    stamp: bigint,
    providerStamp: bigint | null,
    clock: KrakenClock | null | undefined,
  ): Promise<void> | void;
  delta(
    session: KrakenSession,
    changes: BookChange[],
    stamp: bigint,
    providerStamp: bigint | null,
    clock: KrakenClock | null | undefined,
    coverage?: unknown,
  ): Promise<void> | void;
  coverage(session: KrakenSession): unknown;
}
const { MarketStream, amount, decimal, integer, rows, timeNs, projectTime, clockMetadata, fail } =
  require('./market-stream') as {
    MarketStream: new (options: Record<string, unknown>) => MarketStreamBase;
    amount(value: unknown, positive?: boolean): bigint;
    decimal(atoms: bigint): string;
    integer(value: unknown, source?: string): bigint;
    rows<T = unknown>(value: unknown, maximum: number): T[];
    timeNs(value: unknown): bigint;
    projectTime(provider: bigint, clock?: KrakenClock | null): bigint;
    clockMetadata(provider: bigint, clock?: KrakenClock | null): Record<string, unknown>;
    fail(code: string): never;
  };
const URL = 'wss://ws.kraken.com/v2';
const DEPTH = 10;
const NANO = 1000000n;
const MAX_LAG = 750n * NANO;

function parseFrame(text: string): KrakenFrame {
  return JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) => {
    if (key === 'price' || key === 'qty') {
      if (typeof value !== 'number' || !context?.source) fail('SOURCE_AMOUNT_INVALID');
      const match = /^(\d+)(?:\.(\d+))?e-(\d{1,2})$/i.exec(context!.source!);
      if (!match) return context!.source!;
      const [, whole, fraction = '', exponent] = match;
      const point = whole.length - Number(exponent);
      const digits = whole + fraction;
      return point > 0
        ? digits.slice(0, point) + '.' + digits.slice(point)
        : '0.' + '0'.repeat(-point) + digits;
    }
    return key === 'trade_id' ? integer(value, context?.source).toString() : value;
  }) as KrakenFrame;
}

function updateSide(
  previous: Map<bigint, BookRow> | null | undefined,
  levels: unknown,
  snapshot: boolean,
  isBid: boolean,
): Map<bigint, BookRow> {
  const next = new Map(previous);
  for (const { price, qty } of rows<{ price: string; qty: string }>(
    levels,
    snapshot ? DEPTH : 200,
  )) {
    const key = amount(price, true),
      size = amount(qty);
    if (snapshot && (next.has(key) || size === 0n)) fail('SOURCE_BOOK_INVALID');
    if (size)
      next.set(key, {
        digits: price.replace('.', '').replace(/^0+/, '') + qty.replace('.', '').replace(/^0+/, ''),
        size: decimal(size),
      });
    else next.delete(key);
  }
  return new Map(
    [...next].sort(([a], [b]) => (a === b ? 0 : a < b === isBid ? 1 : -1)).slice(0, DEPTH),
  );
}

function checksum(asks: Map<bigint, BookRow>, bids: Map<bigint, BookRow>): number {
  return crc32([...asks.values(), ...bids.values()].map(({ digits }) => digits).join(''));
}

function bookChanges(
  side: 'bid' | 'ask',
  before: Map<bigint, BookRow>,
  after: Map<bigint, BookRow>,
  bound: bigint,
): BookChange[] {
  const changes: BookChange[] = [];
  for (const [price, { size }] of after) {
    if (before.get(price)?.size !== size)
      changes.push({ side, price: decimal(price), quantity: size });
  }
  for (const price of before.keys()) {
    // An unseen level outside the new depth is pruned by coverage, not a zero-size event.
    if (!after.has(price) && (side === 'bid' ? price >= bound : price <= bound))
      changes.push({ side, price: decimal(price), quantity: '0' });
  }
  return changes;
}

class KrakenStream extends MarketStream {
  declare symbol: string;
  constructor(options: { [key: string]: unknown; product: string }) {
    super({ ...options, venue: 'kraken', endpoint: URL, depth: DEPTH });
    this.requiresMovingCoverage = true;
    this.symbol = this.product.replace('-', '/');
  }
  subscriptionMessages() {
    return [
      {
        method: 'subscribe',
        req_id: 1,
        params: { channel: 'book', symbol: [this.symbol], depth: DEPTH, snapshot: true },
      },
      {
        method: 'subscribe',
        req_id: 2,
        params: { channel: 'trade', symbol: [this.symbol], snapshot: false },
      },
    ];
  }
  onOpen(s: KrakenSession): void {
    this.ping(s);
  }
  onWatch(s: KrakenSession, now: number): void {
    if (s.ping && now - s.ping.sent > 5000) fail('SOURCE_CLOCK_TIMEOUT');
    if (!s.ping && s.clock && now - Number(BigInt(s.clock.calibrated_at_ns) / NANO) > 20000)
      this.ping(s);
  }
  ping(s: KrakenSession): void {
    const id = (s.pingId ?? 100) + 1;
    s.pingId = id;
    s.ping = { id, sent: this.now() };
    s.socket.send(JSON.stringify({ method: 'ping', req_id: id }));
  }
  pong(s: KrakenSession, frame: KrakenFrame, received: number): void {
    if (!s.ping || s.ping.id !== frame.req_id || frame.success === false || frame.error)
      fail('SOURCE_CLOCK_SAMPLE_INVALID');
    const inbound = timeNs(frame.time_in),
      outbound = timeNs(frame.time_out);
    if (received < s.ping!.sent || outbound < inbound) fail('SOURCE_CLOCK_SAMPLE_INVALID');
    const lower = outbound - (BigInt(received) + 25n) * NANO;
    const upper = inbound - (BigInt(s.ping!.sent) - 25n) * NANO;
    if (lower < -60000000000n || upper > 60000000000n || lower > upper)
      fail('SOURCE_CLOCK_UNCERTAIN');
    if (upper - lower > 2000000000n) {
      s.clockRetries = (s.clockRetries || 0) + 1;
      if (s.clockRetries >= 3) fail('SOURCE_CLOCK_UNCERTAIN');
      return this.ping(s);
    }
    s.clockRetries = 0;
    s.clock = {
      offset_ns: String(upper),
      uncertainty_ns: String(upper - lower),
      calibrated_at_ns: String(BigInt(received) * NANO),
    };
    s.ping = null;
  }
  async process(s: KrakenSession, text: string, received: number): Promise<void> {
    this.checkLocalClock(s);
    const frame = parseFrame(text);
    if (frame.method === 'pong') this.pong(s, frame, received);
    else if (frame.method === 'subscribe') {
      const { result } = frame;
      if (frame.success !== true || !result || result.symbol !== this.symbol)
        fail('SOURCE_SUBSCRIPTION_ERROR');
      if (
        frame.req_id === 1 &&
        result!.channel === 'book' &&
        result!.depth === DEPTH &&
        result!.snapshot === true
      )
        s.bookSubscribed = true;
      else if (frame.req_id === 2 && result!.channel === 'trade' && result!.snapshot === false)
        s.tradeSubscribed = true;
      else fail('SOURCE_SUBSCRIPTION_ERROR');
    } else if (frame.channel === 'status') {
      if (rows<{ system?: string }>(frame.data, 1)[0]?.system !== 'online')
        fail('SOURCE_MARKET_UNAVAILABLE');
      s.online = true;
    } else if (frame.channel === 'book') {
      const [item] = rows<KrakenBookMessage>(frame.data, 1);
      await this.bookFrame(s, frame.type, item, received);
    } else if (frame.channel === 'trade' && frame.type === 'update') {
      await this.tradeFrame(s, rows<KrakenTrade>(frame.data, 1000));
    } else if (frame.channel !== 'heartbeat') fail('SOURCE_CHANNEL_UNEXPECTED');
    if (
      s.online &&
      s.clock &&
      s.bookSubscribed &&
      s.tradeSubscribed &&
      s.bookStamp &&
      !s.nativePublished
    ) {
      const { stamp, providerStamp, clock } = s.bookStamp;
      if (BigInt(this.now()) * NANO - stamp <= MAX_LAG)
        await this.publishSnapshot(s, stamp, providerStamp, clock);
    }
    this.emit();
  }
  async hold(s: KrakenSession): Promise<void> {
    if (!this.current(s) || !s.nativePublished) return;
    s.nativePublished = false;
    s.needsSnapshotSince = this.now();
    this.metrics.latencyHolds++;
    this.phase = 'delayed';
    this.lastError = 'SOURCE_CATCHING_UP';
    await this.engine.feed('market.invalidate', { id: this.instrument });
    this.emit(true);
  }
  async bookFrame(
    s: KrakenSession,
    type: string | undefined,
    item: KrakenBookMessage | undefined,
    received: number,
  ): Promise<void> {
    if (!item || item.symbol !== this.symbol) fail('SOURCE_PRODUCT_MISMATCH');
    const snapshot = type === 'snapshot';
    if (snapshot && s.bids) fail('SOURCE_REINITIALIZED');
    if (!snapshot && (type !== 'update' || !s.bids)) fail('SOURCE_BOOK_SNAPSHOT_REQUIRED');
    const bids = updateSide(s.krakenBids, item!.bids, snapshot, true);
    const asks = updateSide(s.krakenAsks, item!.asks, snapshot, false);
    if (!bids.size || !asks.size || bids.keys().next().value! >= asks.keys().next().value!)
      fail('SOURCE_BOOK_INVALID');
    if (checksum(asks, bids) !== item!.checksum) fail('SOURCE_CHECKSUM_MISMATCH');
    // Some initial snapshots omit the exchange timestamp. Retain the actual receipt time in that case.
    const clock = item!.timestamp ? s.clock : null;
    const providerStamp = item!.timestamp ? timeNs(item!.timestamp) : null;
    const stamp = clock ? projectTime(providerStamp!, clock) : BigInt(received) * NANO;
    const lag = BigInt(this.now()) * NANO - stamp;
    if (lag < -250n * NANO || lag > 30000n * NANO) fail('SOURCE_TIME_STALE');
    s.sourceLagMs = clock ? Math.max(0, Number(lag / NANO)) : null;
    const bidFloor = [...bids.keys()].at(-1)!,
      askCeiling = [...asks.keys()].at(-1)!;
    const moving = s.bidFloor !== bidFloor || s.askCeiling !== askCeiling;
    const changes = s.nativePublished
      ? [
          ...bookChanges('bid', s.krakenBids!, bids, bidFloor),
          ...bookChanges('ask', s.krakenAsks!, asks, askCeiling),
        ]
      : [];
    s.krakenBids = bids;
    s.krakenAsks = asks;
    s.bids = new Map<bigint, string>(
      [...bids].map(([price, row]) => [price, row.size] as [bigint, string]),
    );
    s.asks = new Map<bigint, string>(
      [...asks].map(([price, row]) => [price, row.size] as [bigint, string]),
    );
    s.bidFloor = bidFloor;
    s.askCeiling = askCeiling;
    s.bookStamp = { stamp, providerStamp, clock };
    if (lag > MAX_LAG || ((!snapshot || providerStamp !== null) && !clock)) {
      s.bookStamp = null;
      return this.hold(s);
    }
    if (s.nativePublished)
      await this.delta(
        s,
        changes,
        stamp,
        providerStamp,
        clock,
        moving ? this.coverage(s) : undefined,
      );
  }
  async tradeFrame(s: KrakenSession, values: KrakenTrade[]): Promise<void> {
    if (values.some((trade) => trade.symbol !== this.symbol)) fail('SOURCE_PRODUCT_MISMATCH');
    if (
      s.nativePublished &&
      BigInt(this.now()) * NANO - BigInt(s.bookTime.source_time_ns) > MAX_LAG
    )
      await this.hold(s);
    if (!s.nativePublished || !this.current(s)) {
      this.metrics.ignoredPreReadyTrades += values.length;
      return;
    }
    const clock = s.clock;
    const ordered = values
      .map((trade) => ({ trade, time: timeNs(trade.timestamp), id: integer(trade.trade_id) }))
      .sort((a, b) =>
        a.time < b.time ? -1 : a.time > b.time ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      );
    for (const { trade, time, id } of ordered) {
      if (!this.current(s)) return;
      const side =
        trade.side === 'buy' ? 'ask' : trade.side === 'sell' ? 'bid' : fail('SOURCE_SIDE_INVALID');
      const stamp = projectTime(time, clock);
      const lag = BigInt(this.now()) * NANO - stamp;
      if (lag < -250n * NANO || lag > 2000n * NANO) fail('SOURCE_TIME_STALE');
      const matched = await this.engine.feed('market.trade', {
        instrument: this.instrument,
        epoch: s.epoch,
        sequence: String(++s.tradeSequence),
        venue: 'kraken-spot',
        event_id: String(id),
        time_ns: String(stamp),
        ...clockMetadata(time, clock),
        maker_side: side,
        price: decimal(amount(trade.price, true)),
        quantity: decimal(amount(trade.qty, true)),
      });
      if (matched.duplicate) this.metrics.duplicateTrades++;
      else this.metrics.appliedTrades++;
      this.metrics.filledOrders += matched.filled_orders || 0;
    }
  }
}
export { KrakenStream, parseFrame };
