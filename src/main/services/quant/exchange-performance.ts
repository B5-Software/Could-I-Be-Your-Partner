/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { parseUnits, formatUnits } = require('ethers') as {
  parseUnits(value: string, decimals?: number): bigint;
  formatUnits(value: bigint, decimals?: number): string;
};

const scale = 10n ** 18n;
const maxFills = 25000;
const displayedGaps = 8;
const plain = (amount: bigint, digits: number): string =>
  formatUnits(amount, digits).replace(/\.0$/, '');
const units = (amount: string): bigint => parseUnits(amount, 18);
const min = (a: bigint, b: bigint): bigint => (a < b ? a : b);

// Allocate against the original size. Splitting a lot across multiple sells
// cannot create or lose a fee atom, including for a signed maker rebate.
const allocated = (fee: bigint, quantity: bigint, total: bigint): bigint =>
  (fee * quantity) / total;

interface PerformanceFill {
  size: string;
  price: string;
  fee: string;
  side?: string;
  settled?: unknown;
  tradeId?: unknown;
  [key: string]: unknown;
}
interface OpenLot {
  size: bigint;
  remaining: bigint;
  price: bigint;
  fee: bigint;
}

function fifo(fills: PerformanceFill[]) {
  const lots: OpenLot[] = [];
  let head = 0;
  let buySize = 0n,
    sellSize = 0n,
    matched = 0n,
    unmatched = 0n;
  let cost = 0n,
    proceeds = 0n,
    matchedFees = 0n,
    fees = 0n;
  let unsettledCount = 0;
  for (const row of fills) {
    const size = units(row.size),
      price = units(row.price),
      fee = units(row.fee);
    fees += fee;
    if (!row.settled) unsettledCount++;
    if (row.side === 'buy') {
      buySize += size;
      lots.push({ size, remaining: size, price, fee });
      continue;
    }
    sellSize += size;
    let remaining = size;
    while (remaining && head < lots.length) {
      const lot = lots[head];
      const quantity = min(lot.remaining, remaining);
      const consumed = lot.size - lot.remaining;
      matchedFees +=
        allocated(lot.fee, consumed + quantity, lot.size) - allocated(lot.fee, consumed, lot.size);
      cost += quantity * lot.price;
      lot.remaining -= quantity;
      remaining -= quantity;
      if (!lot.remaining) head++;
    }
    const liquidated = size - remaining;
    matched += liquidated;
    unmatched += remaining;
    proceeds += liquidated * price;
    matchedFees += allocated(fee, liquidated, size);
  }
  let openSize = 0n,
    openCost = 0n;
  for (let i = head; i < lots.length; i++) {
    const lot = lots[i];
    openSize += lot.remaining;
    const remainingFee = lot.fee - allocated(lot.fee, lot.size - lot.remaining, lot.size);
    openCost += lot.remaining * lot.price + remainingFee * scale;
  }
  return {
    netExecutedSize: plain(buySize - sellSize, 18),
    openSize: plain(openSize, 18),
    openCost: plain(openCost, 36),
    matchedSize: plain(matched, 18),
    unmatchedSellSize: plain(unmatched, 18),
    realizedGross: matched ? plain(proceeds - cost, 36) : null,
    realizedAfterFees: matched ? plain(proceeds - cost - matchedFees * scale, 36) : null,
    matchedFees: matched ? plain(matchedFees, 18) : null,
    totalFees: plain(fees, 18),
    unsettledCount,
  };
}

interface FillBookOrder {
  profileId: string;
  product: string;
  clientId: string;
  side: string;
  [key: string]: unknown;
}
interface FillSnapshotItem {
  tradeId: unknown;
  size: string;
  price: string;
  fee: string;
  settled?: unknown;
  [key: string]: unknown;
}
interface FillSnapshot {
  observedAt: number;
  items: FillSnapshotItem[];
  [key: string]: unknown;
}
interface FillEvidence {
  snapshot?: FillSnapshot;
  reason?: string;
}

async function summarizeFillBook(
  orders: FillBookOrder[],
  evidence: (order: FillBookOrder) => Promise<FillEvidence>,
  signal: AbortSignal,
) {
  const { profileId, product } = orders[0];
  const fills: PerformanceFill[] = [],
    gaps: Array<{ orderId: string; reason?: string }> = [];
  const ids = new Set<unknown>();
  let oldestSnapshotAt: number | null = null,
    coveredOrders = 0,
    gapCount = 0;
  const missing = (order: FillBookOrder, reason?: string) => {
    gapCount++;
    if (gaps.length < displayedGaps) gaps.push({ orderId: order.clientId, reason });
  };
  for (const order of orders) {
    signal.throwIfAborted();
    const { snapshot, reason } = await evidence(order);
    if (reason) {
      missing(order, reason);
      continue;
    }
    if (
      !['buy', 'sell'].includes(order.side) ||
      !Number.isSafeInteger(snapshot!.observedAt) ||
      snapshot!.observedAt <= 0
    ) {
      missing(order, 'invalidFillEvidence');
      continue;
    }
    if (fills.length + snapshot!.items.length > maxFills) {
      missing(order, 'performanceFillLimit');
      continue;
    }
    const unique = new Set(snapshot!.items.map(({ tradeId }) => tradeId));
    if (unique.size !== snapshot!.items.length || [...unique].some((id) => ids.has(id))) {
      missing(order, 'duplicateFillEvidence');
      continue;
    }
    coveredOrders++;
    oldestSnapshotAt = Math.min(oldestSnapshotAt ?? snapshot!.observedAt, snapshot!.observedAt);
    for (const row of snapshot!.items) {
      ids.add(row.tradeId);
      fills.push({ ...row, side: order.side });
    }
  }
  signal.throwIfAborted();
  fills.sort((a, b) => Number(a.tradeId) - Number(b.tradeId));
  return {
    profileId,
    product,
    quoteCurrency: product.split('-')[1],
    oldestSnapshotAt,
    coveredOrders,
    totalOrders: orders.length,
    gapCount,
    gaps,
    fillCount: fills.length,
    performance: gapCount || !fills.length ? null : fifo(fills),
  };
}

export { summarizeFillBook };
