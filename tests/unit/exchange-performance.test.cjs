/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { summarizeFillBook } = require('../../src/main/services/quant/exchange-performance');

const order = (side, orderId) => ({
  profileId: 'fixture-profile',
  product: 'ETH-USD',
  side,
  clientId: orderId,
});
const fill = (tradeId, size, price, fee, settled = true) => ({
  tradeId: String(tradeId),
  size,
  price,
  fee,
  settled,
});
const readBook = (rows, orderEvidence) =>
  summarizeFillBook(
    rows,
    async ({ clientId }) => {
      const items = orderEvidence[clientId];
      return Array.isArray(items) ? { snapshot: { observedAt: 42, items } } : { reason: items };
    },
    new AbortController().signal,
  );

test('Coinbase FIFO keeps unmatched sales separate and allocates signed fees across partial lots', async () => {
  const book = await readBook(
    [order('sell', 'later'), order('buy', 'buy'), order('sell', 'early')],
    {
      early: [fill(4, '0.01', '1800', '0.01')],
      buy: [fill(9, '0.03', '2000', '0.12')],
      later: [fill(20, '0.01', '2200', '-0.01', false), fill(11, '0.01', '2100', '0.02')],
    },
  );
  assert.equal(book.coveredOrders, 3);
  assert.equal(book.gapCount, 0);
  assert.deepEqual(book.performance, {
    netExecutedSize: '0',
    openSize: '0.01',
    openCost: '20.04',
    matchedSize: '0.02',
    unmatchedSellSize: '0.01',
    realizedGross: '3',
    realizedAfterFees: '2.91',
    matchedFees: '0.09',
    totalFees: '0.14',
    unsettledCount: 1,
  });
});

test('Coinbase FIFO fee allocation is exact when the residual rounds to one atom', async () => {
  const book = await readBook([order('buy', 'lot'), order('sell', 'sale')], {
    lot: [fill(1, '3', '1', '-0.000000000000000001')],
    sale: [fill(4, '1', '1', '0'), fill(2, '1', '1', '0'), fill(3, '1', '1', '0')],
  });
  assert.equal(book.performance.openSize, '0');
  assert.equal(book.performance.matchedFees, '-0.000000000000000001');
  assert.equal(book.performance.realizedAfterFees, '0.000000000000000001');
});

test('Coinbase execution gaps and duplicate trades withhold group totals', async () => {
  const book = await readBook(
    [order('sell', 'missing'), order('buy', 'first'), order('sell', 'duplicate')],
    {
      missing: 'orderUnknown',
      first: [fill(10, '1', '2', '0')],
      duplicate: [fill(10, '1', '3', '0')],
    },
  );
  assert.equal(book.performance, null);
  assert.equal(book.coveredOrders, 1);
  assert.equal(book.gapCount, 2);
  assert.deepEqual(book.gaps, [
    { orderId: 'missing', reason: 'orderUnknown' },
    { orderId: 'duplicate', reason: 'duplicateFillEvidence' },
  ]);
});
