/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { parseUnits } = require('ethers') as {
  parseUnits(value: string, decimals: number): bigint;
};
const { CHAINS, formatUnits } = require('../quant/market-data') as {
  CHAINS: Record<string, { weth: string; usdc: string; [key: string]: unknown }>;
  formatUnits(value: bigint, places: number): string;
};
const { portfolioCapital, pendingEquityRecipients } = require('./capital') as {
  portfolioCapital(
    snapshot: unknown,
    intents: unknown,
    now?: number,
    plainRecipients?: Set<string>,
  ): {
    members: Array<{
      assets: Array<{
        kind: string;
        address?: string | null;
        decimals: number;
        capital: { complete: boolean; availableAtomic: string; shortfallAtomic: string };
        [key: string]: unknown;
      }>;
      [key: string]: unknown;
    }>;
    [key: string]: unknown;
  };
  pendingEquityRecipients(
    snapshot: unknown,
    intents: unknown,
    tracked: Set<string>,
    now: number,
  ): Set<string>;
};

interface EquityMarket {
  portfolioHoldings(
    config: unknown,
    query: { members: unknown[]; tokens: string[]; valuation: boolean },
    options: { signal: AbortSignal },
  ): Promise<{
    chainId: number;
    complete: boolean;
    blockTimestamp: number;
    blockHash: string;
    block: string;
    valuation?: {
      sequencer: { status: string; [key: string]: unknown };
      prices: Record<string, { status?: string; priceAtomic?: string; [key: string]: unknown }>;
      [key: string]: unknown;
    } | null;
    [key: string]: unknown;
  }>;
  rpc(
    venue: string,
    rpcUrl: string | undefined,
    method: string,
    params: unknown[],
    options: { signal: AbortSignal },
  ): Promise<unknown>;
}

interface EquityGuard {
  id: string;
  revision: number;
  members: unknown[];
  floorUsdAtomic: string;
  [key: string]: unknown;
}

function equityFloor(value: unknown, chainId: number): string | null {
  if (value === null || value === '') return null;
  if (chainId !== 8453 || typeof value !== 'string' || !/^\d{1,16}(?:\.\d{1,8})?$/.test(value))
    throw Error('WALLET_PORTFOLIO_EQUITY_INVALID');
  const floor = parseUnits(value, 8);
  return floor === 0n ? null : String(floor);
}

async function assessEquity(
  market: EquityMarket,
  config: { venue: string; rpcUrl?: string },
  guard: EquityGuard,
  intents: unknown[],
  signal?: AbortSignal,
) {
  const bounded = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(30000)])
    : AbortSignal.timeout(30000);
  try {
    const snapshot = await market.portfolioHoldings(
      config,
      { members: guard.members, tokens: [], valuation: true },
      { signal: bounded },
    );
    const now = Date.now();
    const age = now - snapshot.blockTimestamp * 1000;
    if (
      snapshot.chainId !== 8453 ||
      !snapshot.complete ||
      !Number.isFinite(age) ||
      age > 120000 ||
      age < -120000 ||
      snapshot.valuation?.sequencer.status !== 'up' ||
      !/^0x[\da-f]{64}$/i.test(snapshot.blockHash)
    )
      throw Error('WALLET_PORTFOLIO_EQUITY_UNAVAILABLE');
    const prices = snapshot.valuation!.prices;
    if (['eth', 'usdc'].some((key) => prices[key]?.status !== 'available'))
      throw Error('WALLET_PORTFOLIO_EQUITY_UNAVAILABLE');
    const tokens = new Set([CHAINS.base.weth, CHAINS.base.usdc]);
    const recipients = pendingEquityRecipients(snapshot, intents, tokens, now);
    const rpc = (method: string, params: unknown[]): Promise<unknown> =>
      market.rpc(config.venue, config.rpcUrl, method, params, { signal: bounded });
    if (recipients.size) {
      const tag = { blockHash: snapshot.blockHash, requireCanonical: true };
      const codes = await Promise.all(
        [...recipients].map((address) => rpc('eth_getCode', [address, tag])),
      );
      if (codes.some((code) => code !== '0x')) throw Error('WALLET_PORTFOLIO_EQUITY_UNKNOWN');
      const block = (await rpc('eth_getBlockByNumber', [
        '0x' + BigInt(snapshot.block).toString(16),
        false,
      ])) as { hash?: string } | null | undefined;
      if (block?.hash !== snapshot.blockHash) throw Error('WALLET_PORTFOLIO_EQUITY_UNAVAILABLE');
    }
    const reserved = portfolioCapital(snapshot, intents, now, recipients);
    let available = 0n;
    for (const member of reserved.members) {
      for (const asset of member.assets) {
        const key =
          asset.kind === 'native' || asset.address?.toLowerCase() === CHAINS.base.weth
            ? 'eth'
            : asset.address?.toLowerCase() === CHAINS.base.usdc
              ? 'usdc'
              : null;
        if (!key || !asset.capital.complete || asset.capital.shortfallAtomic !== '0')
          throw Error('WALLET_PORTFOLIO_EQUITY_UNAVAILABLE');
        available +=
          (BigInt(asset.capital.availableAtomic) * BigInt(prices[key].priceAtomic!)) /
          10n ** BigInt(asset.decimals);
      }
    }
    bounded.throwIfAborted();
    const checkedAt = Date.now();
    if (checkedAt - snapshot.blockTimestamp * 1000 > 120000)
      throw Error('WALLET_PORTFOLIO_EQUITY_UNAVAILABLE');
    return {
      portfolioId: guard.id,
      revision: guard.revision,
      floorUsdAtomic: guard.floorUsdAtomic,
      floorUsd: formatUnits(BigInt(guard.floorUsdAtomic), 8),
      availableUsdAtomic: String(available),
      availableUsd: formatUnits(available, 8),
      status: available >= BigInt(guard.floorUsdAtomic) ? 'satisfied' : 'below',
      block: snapshot.block,
      blockHash: snapshot.blockHash,
      checkedAt,
    };
  } catch (error) {
    signal?.throwIfAborted();
    if ((error as { message?: string }).message === 'WALLET_PORTFOLIO_EQUITY_UNKNOWN') throw error;
    throw Error('WALLET_PORTFOLIO_EQUITY_UNAVAILABLE', { cause: error });
  }
}

export { equityFloor, assessEquity };
