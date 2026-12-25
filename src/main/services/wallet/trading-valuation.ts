/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { analysisFor } = require('./capital');
const { ceilDiv } = require('../quant/decimal');
const { prices } = require('../quant/portfolio-valuation');

interface TradingValuationRecord {
  version: number;
  intentDigest: string;
  principal: string;
  fees: string;
  blockHash: string;
  blockTime: number;
  checkedAt: number;
  [key: string]: unknown;
}
interface TradingIntent {
  chainId?: number;
  config?: { venue?: string; [key: string]: unknown } | null;
  digest?: string;
  feeReserveWei?: string;
  transaction: {
    data?: string;
    to?: string;
    value: string;
    [key: string]: unknown;
  };
  tradingValuation?: TradingValuationRecord | null;
  [key: string]: unknown;
}

const BASE = 8453;
const BASE_SEPOLIA = 84532;
const fail = (): never => {
  throw Error('TRADING_RISK_USD_UNPRICED');
};
const atomString = /^(?:0|[1-9]\d{0,95})$/;
const isTestnet = (intent: TradingIntent): boolean =>
  intent.chainId === BASE_SEPOLIA && intent.config?.venue === 'base-sepolia';

async function captureTradingValuation(
  market: { connect(config: unknown, options: { signal: AbortSignal }): Promise<any> },
  intent: TradingIntent,
  signal?: AbortSignal | null,
) {
  if (intent.chainId !== BASE || intent.config?.venue !== 'base') fail();
  const bounded = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(12000)])
    : AbortSignal.timeout(12000);
  try {
    const { transaction } = intent;
    const analysis = analysisFor(intent);
    const plainTransfer =
      transaction.data === '0x' && /^0x[\da-f]{40}$/i.test(transaction.to as string);
    if (!analysis.classified && !plainTransfer) fail();

    const context = await market.connect(intent.config, { signal: bounded });
    if (context.chain.id !== BASE) fail();
    const blockHash = context.block.hash;
    const blockTime = Number(context.timestamp) * 1000;
    const tag = { blockHash, requireCanonical: true };
    const [quote, recipientCode] = await Promise.all([
      prices(context),
      plainTransfer ? context.rpc('eth_getCode', [transaction.to, tag]) : null,
    ]);
    if (plainTransfer && recipientCode !== '0x') fail();
    if (quote.sequencer.status !== 'up') fail();
    const costs = { eth: BigInt(transaction.value as string), usdc: 0n };
    for (const effect of analysis.effects) {
      const token = effect.token.toLowerCase();
      const key =
        token === context.chain.weth ? 'eth' : token === context.chain.usdc ? 'usdc' : null;
      if (!key) fail();
      costs[key!] += BigInt(effect.amountAtoms);
    }
    const mark = (asset: string, quantity: bigint, digits: number): bigint => {
      if (quantity === 0n) return 0n;
      const price = quote.prices[asset];
      if (price?.status !== 'available') fail();
      return ceilDiv(quantity * BigInt(price.priceAtomic), 10n ** BigInt(digits));
    };
    const principal = mark('eth', costs.eth, 18) + mark('usdc', costs.usdc, 6);
    const fees = mark('eth', BigInt(intent.feeReserveWei as string), 18);
    const block = await context.rpc('eth_getBlockByNumber', [
      '0x' + context.height.toString(16),
      false,
    ]);
    bounded.throwIfAborted();
    const checkedAt = Date.now();
    if (
      block?.hash !== blockHash ||
      checkedAt - blockTime > 120000 ||
      blockTime - checkedAt > 30000
    )
      fail();
    return {
      version: 1,
      intentDigest: intent.digest,
      principal: String(principal),
      fees: String(fees),
      blockHash,
      blockTime,
      checkedAt,
      rounds: Object.fromEntries(
        Object.entries(quote.prices)
          .filter(([, price]: [string, any]) => price.status === 'available')
          .map(([asset, price]: [string, any]): [string, unknown] => [asset, price.roundId]),
      ),
    };
  } catch (error) {
    signal?.throwIfAborted();
    throw Error('TRADING_RISK_USD_UNPRICED', { cause: error });
  }
}

function tradingValuation(intent: TradingIntent, now: number | null = null) {
  if (isTestnet(intent)) return { principal: 0n, fees: 0n };
  const value = intent.tradingValuation;
  if (
    intent.chainId !== BASE ||
    value?.version !== 1 ||
    !/^[a-f\d]{64}$/.test(intent.digest || '') ||
    intent.digest !== value.intentDigest ||
    typeof value.principal !== 'string' ||
    !atomString.test(value.principal) ||
    typeof value.fees !== 'string' ||
    !atomString.test(value.fees) ||
    !/^0x[\da-f]{64}$/i.test(value.blockHash || '') ||
    !Number.isSafeInteger(value.blockTime) ||
    !Number.isSafeInteger(value.checkedAt) ||
    (now !== null &&
      (now < value.checkedAt || now - value.checkedAt > 60000 || now - value.blockTime > 120000))
  )
    return null;
  return { principal: BigInt(value.principal), fees: BigInt(value.fees) };
}

export { captureTradingValuation, tradingValuation, isTestnet };
