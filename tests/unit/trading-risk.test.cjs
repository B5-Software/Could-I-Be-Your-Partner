/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { TradingRisk } = require('../../src/main/services/quant/trading-risk');
const { writeAtomic } = require('../../src/main/services/quant');
const { atoms } = require('../../src/main/services/quant/decimal');
const { ExchangeOrders } = require('../../src/main/services/quant/exchange-orders');

test('cross-venue capacity restores its limit and conservatively reads both ledgers', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-risk-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const wallets = new Set(['same-swap']);
  let exchange = 1;
  let available = true;
  const read = () => {
    if (!available) throw Error('fixture ledger unavailable');
    return { wallets, exchange };
  };
  const risk = new TradingRisk(directory, writeAtomic, read);
  assert.equal(risk.status().total, 2);
  assert.equal(risk.status().limit, null);
  assert.throws(() => risk.configure({ limit: 0, revision: 0 }), /TRADING_RISK_INVALID_LIMIT/);
  assert.equal(risk.configure({ limit: 2, revision: 0 }).remaining, 0);
  assert.throws(() => risk.configure({ limit: null, revision: 0 }), /TRADING_RISK_CHANGED/);
  const restarted = new TradingRisk(directory, writeAtomic, read);
  assert.equal(restarted.status().limit, 2);
  assert.throws(() => restarted.assert(), /TRADING_RISK_LIMIT/);
  assert.throws(() => restarted.assert('other-swap'), /TRADING_RISK_LIMIT/);
  assert.doesNotThrow(() => restarted.assert('same-swap'));
  exchange = 0;
  assert.doesNotThrow(() => restarted.assert('other-swap'));
  available = false;
  assert.throws(() => restarted.assert(), /TRADING_RISK_STATE_UNAVAILABLE/);
  available = true;
  const originalWrite = restarted.write;
  restarted.write = () => {
    throw Error('fixture disk unavailable');
  };
  assert.throws(() => restarted.configure({ limit: null, revision: 1 }), /TRADING_RISK_STORE/);
  assert.equal(restarted.status().limit, 2);
  restarted.write = originalWrite;
  fs.writeFileSync(restarted.file, '{}');
  const damaged = new TradingRisk(directory, writeAtomic, read);
  assert.throws(() => damaged.assert(), /TRADING_RISK_STORE/);
});

test('shared USD reservations use exact arithmetic and keep a cancellation path when pricing is incomplete', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-usd-risk-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const wallets = new Set(['swap']);
  const walletAmounts = new Map([['swap', { principal: atoms('20'), fees: atoms('1') }]]);
  const exchangeAmounts = new Map([['order', atoms('50')]]);
  const read = () => ({ wallets, exchange: exchangeAmounts.size, walletAmounts, exchangeAmounts });
  const risk = new TradingRisk(directory, writeAtomic, read);
  assert.throws(
    () => risk.configure({ revision: 0, limit: null, usdLimit: '0' }),
    /INVALID_USD_LIMIT/,
  );
  risk.configure({ revision: 0, limit: 3, usdLimit: '80.00000000' });
  assert.equal(risk.status().usd.remaining, '9');
  assert.throws(() => risk.assert(null, { increase: atoms('9.00000001') }), /USD_LIMIT/);
  assert.doesNotThrow(() => risk.assert(null, { increase: atoms('9') }));
  assert.throws(
    () => risk.assert('swap', { valuation: { principal: atoms('29'), fees: 1n } }),
    /USD_LIMIT/,
  );
  assert.doesNotThrow(() =>
    risk.assert('swap', { valuation: { principal: atoms('27'), fees: atoms('2') } }),
  );
  assert.doesNotThrow(() => risk.assert(null, { replaces: 'order', increase: atoms('59') }));
  assert.throws(() => risk.assert(null, { replaces: 'order', increase: atoms('60') }), /USD_LIMIT/);
  exchangeAmounts.set('unknown', null);
  assert.equal(risk.status().usd.unpriced, 1);
  assert.equal(risk.status().usd.remaining, null);
  assert.throws(
    () => risk.assert('swap', { valuation: { principal: 1n, fees: 1n } }),
    /USD_UNPRICED/,
  );
  assert.doesNotThrow(() => risk.assert(null, { amend: true, increase: 0n }));
  assert.throws(() => risk.assert(null, { amend: true, increase: 1n }), /USD_UNPRICED/);
  const restarted = new TradingRisk(directory, writeAtomic, read);
  assert.equal(restarted.configure({ revision: 1, limit: null }).usdLimit, '80');
  assert.doesNotThrow(() => restarted.assert('base-sepolia', { testnet: true }));
});

test('Coinbase reservations retain the larger possibly working FIX order until its outcome is known', () => {
  const order = {
    clientId: 'old',
    env: 'live',
    status: 'amend-unknown',
    product: 'ETH-USD',
    price: '200',
    size: '2',
    filledSize: '1',
    feeRate: '0.01',
    fix: {
      pending: { price: '300', stopLimitPrice: '400', size: '2', filledSize: '1', feeRate: '0.01' },
    },
  };
  const exchange = Object.assign(Object.create(ExchangeOrders.prototype), { orders: [order] });
  const view = () => exchange.pendingTradingAmounts();
  assert.equal(view().get('old'), atoms('404'));
  order.fix.pending.size = '1.1';
  assert.equal(view().get('old'), atoms('202'));
  order.product = 'ETH-USDC';
  assert.equal(view().get('old'), null);
  order.status = 'canceled';
  assert.equal(view().size, 0);
});
