/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { atoms, decimal, SCALE, notional, fee } = require('./decimal') as typeof import('./decimal');

interface RawCandle {
  time?: unknown;
  open?: unknown;
  high?: unknown;
  low?: unknown;
  close?: unknown;
  volume?: unknown;
  [key: string]: unknown;
}
interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  [key: string]: unknown;
}
interface BacktestConfig {
  strategy: string;
  fast: number;
  slow: number;
  initialCash: string;
  feeBps: number;
  slippageBps: number;
  allocationBps: number;
  [key: string]: unknown;
}
interface BacktestTrade {
  time: number;
  signalTime: number;
  side: 'buy' | 'sell';
  price: string;
  quantity: string;
  fee: string;
  [key: string]: unknown;
}
interface EquityPoint {
  time: number;
  value: number;
  [key: string]: unknown;
}
interface BacktestMetrics {
  finalEquity: number;
  cash: string;
  position: string;
  returnPct: number;
  maxDrawdownPct: number;
  fees: string;
  fills: number;
  bars: number;
  [key: string]: unknown;
}
interface SimulateAccount {
  cash?: bigint;
  position?: bigint;
  [key: string]: unknown;
}
interface SimulateOptions {
  start?: number;
  account?: SimulateAccount;
  trace?: boolean;
}
interface SimulateResult {
  account: { cash: bigint; position: bigint };
  mark: bigint;
  worstDrawdown: bigint;
  totalFees: bigint;
  trades: BacktestTrade[];
  equity: EquityPoint[];
  metrics: BacktestMetrics;
}

function validateCandles(input: unknown): Candle[] {
  if (!Array.isArray(input) || !input.length || input.length > 10000)
    throw new Error('CANDLES_LIMIT');
  let previous = -1;
  return (input as RawCandle[]).map((bar) => {
    const time = Number(bar.time);
    if (!Number.isSafeInteger(time) || time <= previous || time < 0 || time > 4102444800)
      throw new Error('CANDLES_TIME_ORDER');
    previous = time;
    const result = { time } as Candle;
    for (const key of ['open', 'high', 'low', 'close'] as const) {
      const value = Number(bar[key]);
      if (!Number.isFinite(value) || value <= 0 || value > 1e12) throw new Error('CANDLES_PRICE');
      result[key] = value;
    }
    if (
      result.high < Math.max(result.open, result.close, result.low) ||
      result.low > Math.min(result.open, result.close)
    )
      throw new Error('CANDLES_RANGE');
    result.volume = Number(bar.volume ?? 0);
    if (!Number.isFinite(result.volume) || result.volume < 0) throw new Error('CANDLES_VOLUME');
    return result;
  });
}

function parameters(input: Record<string, unknown> = {}): BacktestConfig {
  const strategy = input.strategy || 'sma-cross';
  if (!['sma-cross', 'buy-hold'].includes(strategy as string))
    throw new Error('STRATEGY_UNAVAILABLE');
  const integer = (value: unknown, fallback: number, min: number, max: number): number => {
    const number = value ?? fallback;
    if (typeof number !== 'number' || !Number.isInteger(number) || number < min || number > max)
      throw new Error('INVALID_PARAMETERS');
    return number;
  };
  const fast = integer(input.fast, 9, 2, 200);
  const slow = integer(input.slow, 21, 3, 500);
  if (fast >= slow) throw new Error('FAST_MUST_BE_LESS_THAN_SLOW');
  return {
    strategy: strategy as string,
    fast,
    slow,
    initialCash: decimal(atoms(input.initialCash ?? '10000', true)),
    feeBps: integer(input.feeBps, 10, 0, 1000),
    slippageBps: integer(input.slippageBps, 5, 0, 1000),
    allocationBps: integer(input.allocationBps, 2500, 1, 9500),
  };
}

function simulate(
  candles: Candle[],
  config: BacktestConfig,
  { start = 0, account, trace = true }: SimulateOptions = {},
): SimulateResult {
  const firstClose = start ? atoms(candles[start - 1].close.toFixed(8), true) : 0n;
  let cash = account?.cash ?? atoms(config.initialCash),
    position = account?.position ?? 0n,
    totalFees = 0n;
  let pending: 'buy' | 'sell' | null = null,
    fastSum = 0,
    slowSum = 0,
    lastSignal = position > 0n;
  const openingEquity = cash + (position * firstClose) / SCALE;
  let peak = openingEquity,
    mark = openingEquity,
    worstDrawdown = 0n,
    fills = 0;
  const trades: BacktestTrade[] = [],
    equity: EquityPoint[] = [];
  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i];
    // A signal observed at the previous close can first execute at THIS open.
    if (pending) {
      const buying = pending === 'buy';
      const price = atoms(
        (bar.open * (1 + ((buying ? 1 : -1) * config.slippageBps) / 10000)).toFixed(8),
        true,
      );
      const budget = (cash * BigInt(config.allocationBps)) / 10000n;
      let quantity = buying
        ? (budget * SCALE * 10000n) / (price * BigInt(10000 + config.feeBps))
        : position;
      if (quantity > 0n) {
        const value = notional(price, quantity),
          costs = fee(value, config.feeBps);
        if (buying && value + costs > cash) quantity = 0n;
        if (quantity) {
          cash += buying ? -value - costs : value - costs;
          position += buying ? quantity : -quantity;
          totalFees += costs;
          fills++;
          if (trace)
            trades.push({
              time: bar.time,
              signalTime: candles[i - 1].time,
              side: pending,
              price: decimal(price),
              quantity: decimal(quantity),
              fee: decimal(costs),
            });
        }
      }
      pending = null;
    }
    if (i >= start) {
      const close = atoms(bar.close.toFixed(8), true);
      mark = cash + (position * close) / SCALE;
      if (mark > peak) peak = mark;
      const drawdown = ((peak - mark) * 1000000n) / peak;
      if (drawdown > worstDrawdown) worstDrawdown = drawdown;
      if (trace) equity.push({ time: bar.time, value: Number(decimal(mark)) });
    }
    fastSum += bar.close;
    slowSum += bar.close;
    if (i >= config.fast) fastSum -= candles[i - config.fast].close;
    if (i >= config.slow) slowSum -= candles[i - config.slow].close;
    if (config.strategy === 'buy-hold' && i === 0) pending = 'buy';
    if (config.strategy === 'sma-cross' && i >= Math.max(start - 1, config.slow - 1)) {
      const signal = fastSum / config.fast > slowSum / config.slow;
      if (signal && !lastSignal && position === 0n) pending = 'buy';
      if (!signal && lastSignal && position > 0n) pending = 'sell';
      lastSignal = signal;
    }
  }
  const finalEquity = Number(decimal(mark));
  return {
    account: { cash, position },
    mark,
    worstDrawdown,
    totalFees,
    trades,
    equity,
    metrics: {
      finalEquity,
      cash: decimal(cash),
      position: decimal(position),
      returnPct: (finalEquity / Number(decimal(openingEquity)) - 1) * 100,
      maxDrawdownPct: Number(worstDrawdown) / 10000,
      fees: decimal(totalFees),
      fills,
      bars: candles.length - start,
    },
  };
}

const assumptions = [
  'candle-next-open',
  'spot-long-only',
  'no-orderbook-or-queue',
  'fixed-fee-and-slippage',
  'unrealized-inventory-marked-at-last-close',
  'not-a-high-frequency-execution-validation',
];

function runBacktest(raw: unknown, input: Record<string, unknown> = {}) {
  const candles = validateCandles(raw),
    config = parameters(input);
  if (candles.length < (config.strategy === 'sma-cross' ? config.slow + 2 : 3))
    throw new Error('MORE_CANDLES_REQUIRED');
  const { trades, equity, metrics } = simulate(candles, config);
  return { config, trades, equity, metrics, assumptions };
}
export = { validateCandles, parameters, runBacktest, simulate, assumptions };
