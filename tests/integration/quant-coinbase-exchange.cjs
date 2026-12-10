/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Shared backend and OS vault with isolated, signed HTTP fixtures. No real credentials or orders.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash, createHmac } = require('node:crypto');
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-coinbase-fixture-'));
const entry = process.argv.includes('--bundled')
  ? path.resolve('dist/node-core/core.cjs')
  : require.resolve('../../src/agent/node-host');
const profiles = {
  sandbox: '11111111-2222-3333-4444-555555555555',
  live: '22222222-2222-3333-4444-555555555555',
};
const secret = Buffer.alloc(64, 17).toString('base64');
const auth = (env) => ({ key: 'fixture-' + env, secret, passphrase: 'test-passphrase-' + env });
const respond = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const venueId = '44111111-2222-3333-4444-555555555555';
const usdAccount = '70000000-1111-2222-3333-444444444444';
const externalOrder = '70000000-2222-2222-3333-444444444444';
const holdCursor = '2026-11-28T04:00:00.001Z';
const holdRequests = [];
let fundingMode = 'normal',
  accountReads = 0;
let host,
  savedOrder,
  remote404 = true,
  submits = 0,
  cancels = 0,
  estimated = '0.006',
  sandboxTransport,
  sandboxAccepted = false,
  sandboxAborted = false,
  liveTransport,
  liveAborted = false,
  liveReceipts = 0,
  lateClientId,
  waitForSecondCancel;
const liveOrders = new Map();
const liveCancellations = [];
const liveLookups = [];
const sandboxClientLookups = [];
const fillRequests = [];
let fillFixture = 'valid';
let performanceWorkspaceId;
const performanceVenueOrders = new Map();
let installAttempts = 0;
const secondVenueId = '20000000-1111-2222-3333-444444444444';
const fixtureFetch = async (input, options = {}) => {
  const target = new URL(input);
  const env = {
    'api-public.sandbox.exchange.coinbase.com': 'sandbox',
    'api.exchange.coinbase.com': 'live',
  }[target.hostname];
  assert.ok(env, 'Only fixture hosts are permitted');
  const method = options.method,
    route = target.pathname,
    payload = options.body || '';
  assert.equal(options.redirect, 'error');
  if (route.startsWith('/products/')) {
    assert.equal(options.headers['CB-ACCESS-KEY'], undefined);
    return respond({
      id: 'ETH-USD',
      base_currency: 'ETH',
      quote_currency: 'USD',
      status: 'online',
      cancel_only: false,
      auction_mode: false,
      quote_increment: '0.01',
      base_increment: '0.00000001',
      min_market_funds: '10',
    });
  }
  assert.equal(options.headers['CB-ACCESS-KEY'], auth(env).key);
  assert.equal(options.headers['CB-ACCESS-PASSPHRASE'], auth(env).passphrase);
  const timestamp = options.headers['CB-ACCESS-TIMESTAMP'];
  assert.ok(Math.abs(Date.now() / 1000 - Number(timestamp)) < 30);
  assert.equal(
    options.headers['CB-ACCESS-SIGN'],
    createHmac('sha256', Buffer.from(secret, 'base64'))
      .update(timestamp + method + route + payload)
      .digest('base64'),
  );
  if (route === '/accounts') {
    accountReads++;
    const moved = fundingMode === 'moved' && accountReads % 2 === 0;
    return respond([
      {
        id: usdAccount,
        currency: 'USD',
        balance: '1200',
        available: moved ? '999' : '1000',
        hold: moved ? '201' : '200',
        pending_deposit: '5',
        trading_enabled: true,
        profile_id: profiles[env],
      },
      {
        id: '70000000-1111-2222-3333-444444444445',
        currency: 'ETH',
        balance: '0.5',
        available: '0.5',
        hold: '0',
        trading_enabled: true,
        profile_id: profiles[env],
      },
      {
        id: '70000000-1111-2222-3333-444444444446',
        currency: 'BTC',
        balance: '0.123',
        available: '0.123',
        hold: '0',
        trading_enabled: false,
        profile_id: profiles[env],
      },
    ]);
  }
  if (route === '/accounts/' + usdAccount + '/holds') {
    assert.equal(method, 'GET');
    assert.equal(env, 'sandbox');
    assert.equal(target.searchParams.get('limit'), '100');
    const after = target.searchParams.get('after');
    holdRequests.push(after);
    if (after === holdCursor)
      return respond([
        {
          id: '71000000-1111-2222-3333-444444444446',
          type: 'transfer',
          ref: 'fixture-private-transfer',
          amount: fundingMode === 'mismatch' ? '24' : '25',
        },
      ]);
    assert.equal(after, null);
    return new Response(
      JSON.stringify([
        {
          id: '71000000-1111-2222-3333-444444444444',
          type: 'order',
          ref: venueId,
          amount: '150.9',
        },
        {
          id: '71000000-1111-2222-3333-444444444445',
          type: 'order',
          ref: externalOrder,
          amount: '24.1',
        },
      ]),
      { headers: { 'CB-AFTER': holdCursor } },
    );
  }
  if (route === '/fees') return respond({ maker_fee_rate: '0.004', taker_fee_rate: estimated });
  if (method === 'GET' && route === '/fills') {
    assert.equal(env, 'sandbox');
    const tracked = performanceVenueOrders.get(target.searchParams.get('order_id'));
    if (tracked) {
      assert.equal(target.searchParams.get('market_type'), 'spot');
      return respond([
        {
          order_id: tracked.id,
          profile_id: profiles.sandbox,
          product_id: tracked.product_id,
          side: tracked.side,
          trade_id: tracked.side === 'buy' ? 100 : 101,
          price: tracked.price,
          size: tracked.filled_size,
          fee: tracked.fill_fees,
          liquidity: 'M',
          created_at: '2026-11-28T04:00:00.000Z',
          settled: true,
          funding_currency: 'USD',
        },
      ]);
    }
    assert.equal(target.searchParams.get('order_id'), venueId);
    assert.equal(target.searchParams.get('market_type'), 'spot');
    assert.equal(target.searchParams.get('limit'), '100');
    const after = target.searchParams.get('after');
    fillRequests.push(after);
    const fills = Array.from({ length: 21 }, (_, index) => ({
      order_id: venueId,
      profile_id: fillFixture === 'profile' ? profiles.live : profiles.sandbox,
      product_id: 'ETH-USD',
      side: 'buy',
      trade_id: 41 - index,
      created_at: '2026-11-27T12:00:00.001Z',
      liquidity: index ? 'M' : 'T',
      settled: fillFixture === 'settled' || index > 1,
      price: fillFixture === 'value' ? '1999' : '2000',
      size: index ? '0.001' : '0.005',
      fee: index ? '0.008' : fillFixture === 'fees' ? '0.041' : '0.04',
      funding_currency: 'USD',
    }));
    if (after === '31') return respond(fills.slice(11));
    assert.equal(after, null);
    return new Response(JSON.stringify(fills.slice(0, 11)), { headers: { 'CB-AFTER': '31' } });
  }
  if (method === 'POST' && route === '/orders') {
    if (env === 'live') {
      const request = JSON.parse(payload);
      if (liveReceipts > 0) {
        const venue = liveReceipts === 1 ? secondVenueId : '10000000-1111-2222-3333-444444444444';
        liveReceipts--;
        const order = {
          ...request,
          id: venue,
          profile_id: profiles.live,
          status: 'open',
          filled_size: '0.025',
          executed_value: '50',
          fill_fees: '0.2',
          settled: false,
        };
        liveOrders.set(venue, order);
        return respond(order);
      }
      assert.ok(liveTransport, 'Production submission must remain blocked');
      lateClientId = request.client_oid;
      return new Promise((_, reject) => {
        options.signal.addEventListener(
          'abort',
          () => {
            liveAborted = true;
            reject(options.signal.reason);
          },
          { once: true },
        );
        liveTransport();
      });
    }
    const request = JSON.parse(payload);
    const durable = host.runtime.quantService.exchangeOrders.orders.find(
      (entry) => entry.clientId === request.client_oid,
    );
    assert.equal(durable.status, 'submitting');
    if (durable.workspaceId === performanceWorkspaceId) {
      const buy = request.side === 'buy';
      const receipt = {
        ...request,
        id: request.client_oid,
        profile_id: profiles.sandbox,
        status: 'done',
        done_reason: 'filled',
        filled_size: request.size,
        executed_value: buy ? '60' : '22',
        fill_fees: buy ? '0.12' : '-0.01',
        settled: true,
      };
      performanceVenueOrders.set(receipt.id, receipt);
      return respond(receipt);
    }
    submits++;
    assert.deepEqual(request, {
      type: 'limit',
      time_in_force: 'GTC',
      product_id: 'ETH-USD',
      side: durable.side,
      size: durable.size,
      price: durable.price,
      post_only: durable.postOnly,
      client_oid: durable.clientId,
    });
    assert.ok(
      fs
        .readFileSync(host.runtime.quantService.exchangeOrders.file, 'utf8')
        .includes(request.client_oid),
    );
    savedOrder = {
      ...request,
      id: venueId,
      profile_id: profiles.sandbox,
      status: 'open',
      filled_size: '0.025',
      executed_value: '50',
      fill_fees: '0.2',
      settled: false,
    };
    if (sandboxTransport)
      return new Promise((_, reject) => {
        options.signal.addEventListener(
          'abort',
          () => {
            sandboxAborted = true;
            reject(options.signal.reason);
          },
          { once: true },
        );
        sandboxTransport();
      });
    if (sandboxAccepted) return respond(savedOrder);
    throw new Error('fixture dropped an accepted response');
  }
  if (env === 'live' && route.startsWith('/orders/')) {
    const reference = route.slice('/orders/'.length);
    if (method === 'GET') {
      liveLookups.push(reference);
      const known = liveOrders.get(reference);
      return known ? respond(known) : respond({}, 404);
    }
    assert.equal(method, 'DELETE');
    assert.equal(target.searchParams.get('product_id'), 'ETH-USD');
    const inFlightTarget = reference === 'client:' + lateClientId;
    const saved = liveOrders.get(reference);
    assert.ok(inFlightTarget || saved, 'Only exact tracked order identifiers can be canceled');
    const journal = JSON.parse(
      fs.readFileSync(host.runtime.quantService.exchangeOrders.file, 'utf8'),
    );
    const clientId = saved?.client_oid || lateClientId;
    assert.ok(journal.cancelBatch.targets.includes(clientId));
    assert.equal(journal.orders.find((order) => order.clientId === clientId).status, 'canceling');
    liveCancellations.push(reference);
    if (reference === secondVenueId) {
      if (waitForSecondCancel)
        return new Promise((_, reject) => {
          options.signal.addEventListener('abort', () => reject(options.signal.reason), {
            once: true,
          });
          waitForSecondCancel();
        });
      return respond({}, 503);
    }
    if (saved) Object.assign(saved, { status: 'done', done_reason: 'canceled' });
    return respond(saved ? reference : lateClientId);
  }
  assert.equal(env, 'sandbox');
  if (method === 'GET' && route === '/orders/client:' + savedOrder?.client_oid) {
    sandboxClientLookups.push(savedOrder.client_oid);
    return remote404 ? respond({}, 404) : respond(savedOrder);
  }
  if (method === 'GET' && route === '/orders/' + venueId) return respond(savedOrder);
  if (method === 'DELETE' && route === '/orders/' + venueId) {
    assert.equal(target.searchParams.get('product_id'), 'ETH-USD');
    cancels++;
    if (cancels === 2) {
      const { orders } = JSON.parse(fs.readFileSync(host.runtime.quantService.exchangeOrders.file));
      const row = orders.find((entry) => entry.clientId === savedOrder.client_oid);
      assert.equal(row.status, 'canceling');
      assert.equal(row.cancellations[0].transport, 'rest');
      assert.equal(row.cancellations[0].outcome, undefined);
      Object.assign(savedOrder, { status: 'done', done_reason: 'canceled' });
    }
    return respond(venueId);
  }
  throw Error('Unexpected fixture route ' + method + ' ' + route);
};
globalThis.fetch = fixtureFetch;
require('undici').fetch = fixtureFetch;

const rpc = (action, input = {}) =>
  host.dispatch({ method: 'quant:request', args: [action, input] });
const open = async () => {
  host = await require(entry).createNodeRuntime({
    dataDir: directory,
    workspaceRoot: path.join(directory, 'workspaces'),
    settings: {
      onboardingCompleted: true,
      language: 'en',
      runtime: { location: 'host' },
      automaticMemory: { enabled: false },
    },
    updateAdapter: {
      install: async () => {
        installAttempts++;
        return { ok: false, error: 'fixture does not launch an installer' };
      },
    },
  });
  // The bundled host has its own Undici copy and installs a proxy wrapper at boot.
  globalThis.fetch = fixtureFetch;
};
async function main() {
  await open();
  const project = await rpc('workspace.create', {
    venue: 'coinbase',
    product: 'ETH-USD',
    name: 'Exchange protocol fixture',
  });
  const context = require('../../src/main/services/wallet/agent-scopes').rootContext(project.id);
  const exchange = (action, input = {}, env = 'sandbox') =>
    rpc('exchange.' + action, { id: project.id, env, ...input });
  assert.equal((await exchange('list')).configured, false);
  assert.deepEqual(await exchange('connect', auth('sandbox')), { configured: true });
  assert.deepEqual(await exchange('connect', auth('live'), 'live'), { configured: true });
  const file = path.join(host.runtime.quantService.directory, 'coinbase-sandbox.vault.json');
  const vault = fs.readFileSync(file, 'utf8');
  assert.equal(JSON.parse(vault).protection, 'dpapi');
  assert.ok(!vault.includes(secret) && !vault.includes(auth('sandbox').passphrase));
  await assert.rejects(
    host.runtime.quantService.request(
      'exchange.connect',
      { id: project.id, env: 'sandbox', ...auth('sandbox') },
      { agentContext: context },
    ),
    /EXCHANGE_HUMAN_REQUIRED/,
  );
  const order = { price: '2000', size: '0.1', side: 'buy', postOnly: true };
  await assert.rejects(
    exchange('preview', { ...order, price: '2000.001', operationId: 'bad-price' }),
    /EXCHANGE_ORDER_INCREMENT/,
  );
  const draft = await exchange('preview', { ...order, operationId: 'first' });
  assert.equal(draft.notional, '200');
  assert.equal(draft.estimatedFee, '1.2');
  assert.equal((await exchange('list')).drafts[0].reviewId, draft.reviewId);
  const confirmation = { reviewId: draft.reviewId, specHash: draft.specHash, ack: 'PLACE ORDER' };
  await assert.rejects(
    exchange('confirm', { ...confirmation, ack: 'yes' }),
    /EXCHANGE_REVIEW_CHANGED/,
  );
  estimated = '0.007';
  await assert.rejects(exchange('confirm', confirmation), /EXCHANGE_REVIEW_CHANGED/);
  assert.equal(submits, 0);
  estimated = '0.006';
  const result = await exchange('confirm', confirmation);
  assert.equal(result.status, 'submit-unknown');
  assert.equal((await exchange('confirm', confirmation)).clientId, result.clientId);
  assert.equal(submits, 1);
  const ledger = host.runtime.quantService.exchangeOrders.file;
  await host.close();
  const { orders } = JSON.parse(fs.readFileSync(ledger, 'utf8'));
  fs.writeFileSync(
    ledger,
    JSON.stringify({
      version: 1,
      orders,
      sha256: createHash('sha256').update(JSON.stringify(orders)).digest('hex'),
    }),
  );
  const lookupsBeforeBoot = sandboxClientLookups.length;
  await open();
  for (let i = 0; i < 200 && sandboxClientLookups.length === lookupsBeforeBoot; i++)
    await require('node:timers/promises').setTimeout(25);
  assert.equal(sandboxClientLookups[lookupsBeforeBoot], result.clientId);
  assert.equal(submits, 1, 'Boot-time recovery must not resend the order');
  const recovery = await exchange('list');
  assert.equal(recovery.items[0].status, 'submit-unknown');
  assert.equal(recovery.watch.enabled, false);
  assert.equal(recovery.watch.recoveryPending, 1);
  const next = await exchange('preview', { ...order, operationId: 'second' });
  await assert.rejects(
    exchange('confirm', { reviewId: next.reviewId, specHash: next.specHash, ack: 'PLACE ORDER' }),
    /EXCHANGE_RECONCILE_FIRST/,
  );
  assert.equal(
    (await exchange('reconcile', { orderId: result.clientId })).status,
    'submit-unknown',
  );
  remote404 = false;
  const verified = await exchange('reconcile', { orderId: result.clientId });
  assert.equal(verified.status, 'partially-filled');
  assert.equal(verified.filledSize, '0.025');
  assert.equal(verified.venueId, venueId);
  assert.equal((await exchange('list')).watch.recoveryPending, 0);
  const funds = await exchange('funding');
  assert.deepEqual(
    funds.assets.map(({ currency }) => currency),
    ['BTC', 'ETH', 'USD'],
  );
  assert.deepEqual(funds.assets[2], {
    currency: 'USD',
    balance: '1200',
    available: '1000',
    hold: '200',
    pendingDeposit: '5',
    difference: '0',
    tradingEnabled: true,
  });
  assert.ok(!JSON.stringify(funds).includes(usdAccount));
  const heldFunds = await exchange('funding', { currency: 'USD' });
  assert.deepEqual(holdRequests, [null, holdCursor]);
  assert.equal(heldFunds.status, 'verified');
  assert.deepEqual(heldFunds.totals, {
    trackedOrder: '150.9',
    unattributedOrder: '24.1',
    nonOrder: '25',
  });
  assert.equal(heldFunds.items[0].orderId, result.clientId);
  const asAgent = (extra = {}, agentContext = context) =>
    host.runtime.quantService.request(
      'exchange.funding',
      { id: project.id, env: 'sandbox', ...extra },
      { agentContext },
    );
  const fundingPair = await asAgent();
  assert.deepEqual(
    fundingPair.assets.map(({ currency }) => currency),
    ['ETH', 'USD'],
  );
  const agentHolds = await asAgent({ currency: 'USD' });
  assert.deepEqual(
    agentHolds.items.map(({ orderId }) => orderId),
    [result.clientId],
  );
  assert.ok(!JSON.stringify(agentHolds).includes(externalOrder));
  assert.ok(!JSON.stringify(agentHolds).includes('fixture-private-transfer'));
  assert.deepEqual(holdRequests, [null, holdCursor]);
  await assert.rejects(asAgent({ currency: 'BTC' }), /EXCHANGE_FUNDING_ASSET/);
  await assert.rejects(
    asAgent({}, { ...context, nodes: [...context.nodes, { subject: 'child' }] }),
    /EXCHANGE_FUNDING_SCOPE/,
  );
  for (const mode of ['mismatch', 'moved']) {
    fundingMode = mode;
    accountReads = 0;
    const invalid = await exchange('funding', { currency: 'USD', refresh: true });
    assert.equal(invalid.status, 'unconfirmed');
    assert.equal(invalid.totals, null);
    assert.deepEqual(invalid.items, []);
    assert.equal(invalid.asset.available, mode === 'moved' ? '999' : '1000');
  }
  fundingMode = 'normal';
  assert.equal((await exchange('funding', { currency: 'USD', refresh: true })).status, 'verified');
  const selection = { orderId: result.clientId };
  assert.equal((await exchange('fills', selection)).observedAt, null);
  assert.equal((await exchange('performance')).books[0].gaps[0].reason, 'noFillEvidence');
  assert.deepEqual(fillRequests, []);
  const fillPage = await exchange('fills', { ...selection, refresh: true });
  assert.deepEqual(fillRequests, [null, '31']);
  assert.equal(fillPage.total, 21);
  assert.equal(fillPage.items.length, 20);
  assert.equal(fillPage.next, 20);
  assert.equal(fillPage.stale, false);
  assert.equal(fillPage.fillSize, '0.025');
  assert.equal(fillPage.reportedFees, '0.2');
  assert.equal(fillPage.unsettled, 2);
  assert.deepEqual(fillPage.items[0], {
    tradeId: '41',
    time: '2026-11-27T12:00:00.001Z',
    price: '2000',
    size: '0.005',
    fee: '0.04',
    settled: false,
    liquidity: 'T',
    fundingCurrency: 'USD',
  });
  assert.equal((await exchange('fills', { ...selection, offset: 20 })).items[0].tradeId, '21');
  assert.deepEqual(fillRequests, [null, '31']);
  for (const [mode, error] of [
    ['fees', /EXCHANGE_FILLS_MISMATCH/],
    ['value', /EXCHANGE_FILLS_MISMATCH/],
    ['profile', /EXCHANGE_FILLS_RESPONSE/],
  ]) {
    fillFixture = mode;
    await assert.rejects(exchange('fills', { ...selection, refresh: true }), error);
    assert.deepEqual(await exchange('fills', selection), fillPage);
  }
  fillFixture = 'valid';
  await assert.rejects(exchange('fills', selection, 'live'), /EXCHANGE_ORDER_ID/);
  await assert.rejects(
    exchange('cancel', { orderId: result.clientId, ack: 'no' }),
    /EXCHANGE_CANCEL_REVIEW/,
  );
  const canceled = await exchange('cancel', { orderId: result.clientId, ack: 'CANCEL ORDER' });
  assert.equal(canceled.status, 'canceled');
  assert.equal(canceled.filledSize, '0.025');
  await assert.rejects(exchange('reconcile', { orderId: result.clientId }), /EXCHANGE_RESPONSE/);
  assert.equal((await exchange('list')).items[0].status, 'canceled');
  assert.equal(submits, 1);
  assert.equal(cancels, 1);
  Object.assign(savedOrder, { status: 'done', done_reason: 'canceled', settled: true });
  assert.equal((await exchange('reconcile', selection)).settled, true);
  assert.equal((await exchange('fills', selection)).stale, true);
  assert.equal((await exchange('performance')).books[0].gaps[0].reason, 'staleFillEvidence');
  fillFixture = 'settled';
  const settledFills = await exchange('fills', { ...selection, refresh: true });
  assert.equal(settledFills.stale, false);
  assert.equal(settledFills.unsettled, 0);
  assert.equal(settledFills.executedValue, '50');
  assert.equal(settledFills.items[0].settled, true);

  const performanceProject = await rpc('workspace.create', {
    venue: 'coinbase',
    product: 'ETH-USD',
    name: 'FIFO fixture',
  });
  performanceWorkspaceId = performanceProject.id;
  const fifo = (action, input = {}, env = 'sandbox') =>
    rpc('exchange.' + action, {
      id: performanceWorkspaceId,
      env,
      ...input,
    });
  const placeFifoOrder = async (side, price, size) => {
    const review = await fifo('preview', {
      side,
      price,
      size,
      postOnly: true,
      operationId: 'fifo-' + side,
    });
    return fifo('confirm', {
      reviewId: review.reviewId,
      specHash: review.specHash,
      ack: 'PLACE ORDER',
    });
  };
  const entry = await placeFifoOrder('buy', '2000', '0.03');
  const exit = await placeFifoOrder('sell', '2200', '0.01');
  assert.equal(exit.fillFees, '-0.01');
  assert.equal((await fifo('performance')).books[0].performance, null);
  await fifo('fills', { orderId: entry.clientId, refresh: true });
  assert.equal((await fifo('performance')).books[0].coveredOrders, 1);
  await fifo('fills', { orderId: exit.clientId, refresh: true });
  const resultBook = (await fifo('performance')).books[0];
  assert.equal(resultBook.profileId, profiles.sandbox);
  assert.deepEqual(resultBook.performance, {
    netExecutedSize: '0.02',
    openSize: '0.02',
    openCost: '40.08',
    matchedSize: '0.01',
    unmatchedSellSize: '0',
    realizedGross: '2',
    realizedAfterFees: '1.97',
    matchedFees: '0.03',
    totalFees: '0.11',
    unsettledCount: 0,
  });
  assert.equal((await fifo('performance', {}, 'live')).total, 0);

  const callAs = (action, input, agentContext = context, env = 'sandbox') =>
    host.runtime.quantService.request(
      'exchange.' + action,
      { id: project.id, env, ...input },
      { agentContext },
    );
  assert.equal((await callAs('fills', selection)).total, 21);
  await assert.rejects(
    callAs('fills', selection, { ...context, workspaceId: 'another' }),
    /EXCHANGE_HUMAN_REQUIRED/,
  );
  const grantTerms = {
    side: 'buy',
    postOnly: true,
    perOrder: '202',
    total: '402',
    maxOrders: 3,
    minutes: 60,
  };
  const grantAck = 'ALLOW EXCHANGE AGENT';
  await assert.rejects(
    exchange('prepareAuthority', { ...grantTerms, allowStopLimit: true }),
    /EXCHANGE_AUTHORITY_LIMITS/,
  );
  const requestOrder = { ...order, operationId: 'auto-1', grantId: 'no-grant' };
  await assert.rejects(callAs('submitAuthorized', requestOrder), /EXCHANGE_AUTHORITY_REQUIRED/);
  await assert.rejects(exchange('submitAuthorized', requestOrder), /EXCHANGE_AGENT_REQUIRED/);
  await assert.rejects(callAs('prepareAuthority', grantTerms), /EXCHANGE_HUMAN_REQUIRED/);
  const openGrant = async (terms, env = 'sandbox') => {
    const review = await exchange('prepareAuthority', terms, env);
    assert.equal(Object.hasOwn(review, 'credentialId'), false);
    const confirmation = { grantId: review.grantId, specHash: review.specHash, ack: grantAck };
    await assert.rejects(
      exchange('confirmAuthority', { ...confirmation, ack: 'yes' }, env),
      /EXCHANGE_AUTHORITY_REVIEW/,
    );
    await assert.rejects(
      exchange('confirmAuthority', { ...confirmation, specHash: 'wrong' }, env),
      /EXCHANGE_AUTHORITY_REVIEW/,
    );
    return exchange('confirmAuthority', confirmation, env);
  };
  const grant = await openGrant({ ...grantTerms, maxCancels: 1 });
  requestOrder.grantId = grant.grantId;
  const child = require('../../src/main/services/wallet/agent-scopes').deriveChild(
    context,
    'subagent:fixture',
  );
  await assert.rejects(callAs('submitAuthorized', requestOrder, child), /EXCHANGE_HUMAN_REQUIRED/);
  await assert.rejects(
    callAs('revokeAuthority', { grantId: grant.grantId }),
    /EXCHANGE_HUMAN_REQUIRED/,
  );
  await assert.rejects(
    callAs('submitAuthorized', requestOrder, context, 'live'),
    /EXCHANGE_AUTHORITY_REQUIRED/,
  );
  await assert.rejects(
    callAs('submitAuthorized', { ...requestOrder, postOnly: false }),
    /EXCHANGE_AUTHORITY_SCOPE/,
  );
  await assert.rejects(
    callAs('submitAuthorized', { ...requestOrder, price: '2020' }),
    /EXCHANGE_AUTHORITY_BUDGET/,
  );
  assert.equal(submits, 1);

  sandboxAccepted = true;
  const researchSession = (await rpc('chat.open', { id: project.id })).session.key;
  host.runtime.sessions
    .get(researchSession)
    .agent.contextManager.addUserMessage('Place the planned sandbox order.');
  const agentOrder = () =>
    host.runtime.sessions
      .get(researchSession)
      .agent.executeTool(
        'quant_exchange',
        { ...requestOrder, env: 'sandbox', action: 'submit_authorized' },
        { callId: 'fixture-auto' },
      );
  const auto = await agentOrder();
  assert.equal(auto.status, 'partially-filled');
  assert.equal(auto.grantId, grant.grantId);
  assert.equal(auto.authorizedDebit, '201.2');
  assert.equal((await agentOrder()).clientId, auto.clientId);
  assert.equal(submits, 2);
  const unapprovedStop = await host.runtime.sessions.get(researchSession).agent.executeTool(
    'quant_exchange',
    {
      ...requestOrder,
      operationId: 'fixture-stop-forbidden',
      env: 'sandbox',
      action: 'submit_authorized',
      stopPrice: '1900',
      triggerDirection: 'down',
    },
    { callId: 'fixture-stop' },
  );
  assert.equal(unapprovedStop.error, 'EXCHANGE_AUTHORITY_SCOPE');
  assert.equal(submits, 2);
  const amendThroughAgent = (extra) =>
    host.runtime.sessions.get(researchSession).agent.executeTool(
      'quant_exchange',
      {
        action: 'amend_authorized',
        env: 'sandbox',
        orderId: auto.clientId,
        grantId: grant.grantId,
        price: '2000',
        size: '0.11',
        ...extra,
      },
      { callId: 'fixture-amend' },
    );
  assert.equal((await amendThroughAgent({})).error, 'LIVE_OPERATION_ID_REQUIRED');
  assert.equal(
    (await amendThroughAgent({ operationId: 'fixture-native-amend' })).error,
    'EXCHANGE_AUTHORITY_SCOPE',
  );
  const capacity = () => exchange('list').then((r) => r.grants.find((g) => g.side === 'buy'));
  assert.equal((await capacity()).remaining, '200.8');
  await host.close();
  await open();
  assert.equal((await capacity()).ordersRemaining, 2);
  assert.equal((await capacity()).remaining, '200.8');
  const fillCallsBeforeRecovery = fillRequests.length;
  const recoveredFills = await exchange('fills', selection);
  assert.equal(recoveredFills.total, 21);
  assert.deepEqual(recoveredFills.items, settledFills.items);
  assert.equal(fillRequests.length, fillCallsBeforeRecovery);
  await rpc('chat.open', { id: project.id });
  const agentFills = await host.runtime.sessions
    .get(researchSession)
    .agent.executeTool(
      'quant_exchange',
      { action: 'fills', env: 'sandbox', ...selection, offset: 20 },
      { callId: 'fixture-read-fills' },
    );
  assert.equal(agentFills.items[0].tradeId, '21');
  assert.equal((await agentOrder()).clientId, auto.clientId);
  await rpc('workspace.update', { id: project.id, market: { interval: 900 } });
  assert.equal((await capacity()).status, 'authorityActive');
  await assert.rejects(callAs('submitAuthorized', requestOrder), /EXCHANGE_AUTHORITY_BUDGET/);
  assert.equal(submits, 2);
  const cancelThroughAgent = (orderId = auto.clientId) =>
    host.runtime.sessions.get(researchSession).agent.executeTool(
      'quant_exchange',
      {
        action: 'cancel_authorized',
        env: 'sandbox',
        orderId,
        grantId: grant.grantId,
        operationId: 'cancel-fixture',
      },
      { callId: 'fixture-cancel' },
    );
  assert.equal((await cancelThroughAgent(result.clientId)).error, 'EXCHANGE_AUTHORITY_SCOPE');
  const autoCanceled = await cancelThroughAgent();
  assert.equal(autoCanceled.cancellation.outcome, 'canceled');
  assert.equal(autoCanceled.filledSize, '0.025');
  assert.equal((await capacity()).cancelsRemaining, 0);
  assert.equal((await capacity()).remaining, '200.8');
  await exchange('revokeAuthority', { grantId: grant.grantId });
  assert.equal((await capacity()).status, 'authorityRevoked');
  await assert.rejects(callAs('submitAuthorized', requestOrder), /EXCHANGE_AUTHORITY_INACTIVE/);
  await host.close();
  await open();
  await rpc('chat.open', { id: project.id });
  assert.equal(
    (await cancelThroughAgent()).cancellation.clientId,
    autoCanceled.cancellation.clientId,
  );
  assert.equal(cancels, 2);

  const sell = await openGrant({
    ...grantTerms,
    side: 'sell',
    perOrder: '0.1',
    total: '0.4',
    maxOrders: 1,
  });
  const sellOrder = { ...requestOrder, side: 'sell', grantId: sell.grantId, operationId: 'sell' };
  await assert.rejects(
    callAs('submitAuthorized', { ...sellOrder, size: '0.2' }),
    /EXCHANGE_AUTHORITY_BUDGET/,
  );
  const openedSell = await callAs('submitAuthorized', sellOrder);
  assert.equal(openedSell.authorizedDebit, '0.1');
  await assert.rejects(
    callAs('cancelAuthorized', {
      orderId: openedSell.clientId,
      grantId: sell.grantId,
      operationId: 'legacy-cancel',
    }),
    /EXCHANGE_AUTHORITY_SCOPE/,
  );
  await assert.rejects(
    callAs('submitAuthorized', { ...sellOrder, operationId: 'count' }),
    /EXCHANGE_AUTHORITY_BUDGET/,
  );

  const newGrant = await openGrant(grantTerms);
  const realNow = Date.now;
  try {
    Date.now = () => newGrant.expiresAt;
    await assert.rejects(
      callAs('submitAuthorized', { ...requestOrder, grantId: newGrant.grantId }),
      /EXCHANGE_AUTHORITY_INACTIVE/,
    );
  } finally {
    Date.now = realNow;
  }
  await exchange('connect', auth('sandbox'));
  assert.equal((await capacity()).status, 'authorityScopeChanged');
  const replacing = await openGrant(grantTerms);
  const enteredSandbox = Promise.withResolvers();
  sandboxTransport = enteredSandbox.resolve;
  const hanging = callAs('submitAuthorized', { ...requestOrder, grantId: replacing.grantId });
  await enteredSandbox.promise;
  assert.equal((await capacity()).remaining, '200.8');
  await exchange('revokeAuthority', { grantId: replacing.grantId });
  assert.equal(sandboxAborted, true);
  const unknownAuto = await hanging;
  assert.equal(unknownAuto.status, 'submit-unknown');
  assert.equal(unknownAuto.error, 'EXCHANGE_AUTHORITY_INACTIVE');
  assert.equal((await capacity()).remaining, '200.8');
  remote404 = true;
  await host.close();
  await open();
  const recovered = await exchange('list');
  assert.equal(
    recovered.items.find((row) => row.clientId === unknownAuto.clientId).status,
    'submit-unknown',
  );
  assert.equal((await capacity()).status, 'authorityRevoked');
  assert.equal((await capacity()).remaining, '200.8');
  const newer = await openGrant(grantTerms);
  await assert.rejects(
    callAs('submitAuthorized', {
      ...requestOrder,
      operationId: 'replacement',
      grantId: newer.grantId,
    }),
    /EXCHANGE_RECONCILE_FIRST/,
  );
  const controller = host.runtime.quantService.exchangeOrders;
  const writer = controller.write;
  try {
    controller.write = () => {
      throw Error('fixture storage failure');
    };
    await assert.rejects(
      exchange('revokeAuthority', { grantId: newer.grantId }),
      /EXCHANGE_AUTHORITY_STORAGE/,
    );
    assert.equal((await capacity()).status, 'authorityRevocationPending');
    await assert.rejects(
      callAs('submitAuthorized', {
        ...requestOrder,
        operationId: 'blocked-by-fence',
        grantId: newer.grantId,
      }),
      /EXCHANGE_AUTHORITY_INACTIVE/,
    );
  } finally {
    controller.write = writer;
  }
  await exchange('revokeAuthority', { grantId: newer.grantId });
  assert.equal((await capacity()).status, 'authorityRevoked');

  const live = await exchange('preview', { ...order, operationId: 'live-gated' }, 'live');
  const liveGrant = await openGrant(grantTerms, 'live');
  const emergency = host.runtime.walletService.emergency.status();
  await host.dispatch({
    method: 'wallet:request',
    args: ['emergency.halt', { expectedGeneration: emergency.generation }],
  });
  await assert.rejects(
    exchange(
      'confirm',
      { reviewId: live.reviewId, specHash: live.specHash, ack: 'PLACE ORDER' },
      'live',
    ),
    /WALLET_EMERGENCY_STOPPED/,
  );
  assert.equal((await exchange('list', {}, 'live')).items.length, 0);
  await assert.rejects(
    callAs('submitAuthorized', { ...requestOrder, grantId: liveGrant.grantId }, context, 'live'),
    /WALLET_EMERGENCY_STOPPED/,
  );
  const reset = await host.dispatch({ method: 'wallet:request', args: ['emergency.challenge'] });
  await host.dispatch({
    method: 'wallet:request',
    args: ['emergency.reset', { challengeId: reset.id, ack: 'RESET LIVE', confirmed: true }],
  });
  await assert.rejects(
    callAs('submitAuthorized', { ...requestOrder, grantId: liveGrant.grantId }, context, 'live'),
    /WALLET_EMERGENCY_CHANGED/,
  );
  liveReceipts = 2;
  const existingLive = [];
  const riskBefore = await rpc('risk.status');
  await rpc('risk.configure', { limit: 1, usdLimit: '250', revision: riskBefore.revision });
  const walletService = host.runtime.walletService;
  const fixtureIntent = 'cross-venue-risk-fixture';
  for (const operationId of ['open-live-one', 'open-live-two']) {
    const preview = await exchange('preview', { ...order, operationId }, 'live');
    const reviewed = { reviewId: preview.reviewId, specHash: preview.specHash, ack: 'PLACE ORDER' };
    if (!existingLive.length) {
      const release = host.dispatch.reserveTradingRestart();
      try {
        await assert.rejects(exchange('confirm', reviewed, 'live'), /TRADING_RESTART_RESERVED/);
        assert.equal(liveReceipts, 2);
        assert.equal((await exchange('list', {}, 'live')).items.length, 0);
      } finally {
        release();
      }
      await walletService.mutate((state) => {
        state.intents.push({
          id: fixtureIntent,
          status: 'submit-unknown',
          chainId: 8453,
          workspaceId: 'unrelated-project',
        });
      });
      try {
        const budget = await rpc('risk.status');
        assert.equal(budget.wallets, 1);
        assert.equal(budget.remaining, 0);
        await assert.rejects(exchange('confirm', reviewed, 'live'), /TRADING_RISK_LIMIT/);
        assert.equal(liveReceipts, 2);
        const pricedOnly = await rpc('risk.configure', { limit: null, revision: budget.revision });
        assert.equal(pricedOnly.usd.unpriced, 1);
        const details = await rpc('risk.operations', { venue: 'wallet', unpriced: true });
        assert.equal(details.total, 1);
        assert.equal(details.items[0].entries[0].id, fixtureIntent);
        assert.equal(details.items[0].entries[0].valuationIssue, 'missingEvidence');
        assert.equal(details.items[0].entries[0].canReconcile, false);
        assert.equal(details.snapshot.usd.unpriced, 1);
        assert.equal(
          host.runtime.quantService.tradingRiskOperations({}, { workspaceId: project.id }).total,
          0,
        );
        await assert.rejects(
          rpc('risk.reconcile', { venue: 'wallet', id: fixtureIntent }),
          /TRADING_RISK_OPERATION_UNAVAILABLE/,
        );
        await assert.rejects(exchange('confirm', reviewed, 'live'), /TRADING_RISK_USD_UNPRICED/);
        await walletService.mutate((state) => {
          const record = state.intents.find(({ id }) => id === fixtureIntent);
          record.digest = 'b'.repeat(64);
          record.tradingValuation = {
            version: 1,
            intentDigest: record.digest,
            principal: '7490000000',
            fees: '10000000',
            blockHash: '0x' + 'c'.repeat(64),
            blockTime: Date.now(),
            checkedAt: Date.now(),
          };
        });
        assert.equal((await rpc('risk.status')).usd.wallets, '75');
        await assert.rejects(exchange('confirm', reviewed, 'live'), /TRADING_RISK_USD_LIMIT/);
        assert.equal(liveReceipts, 2);
        await rpc('risk.configure', { limit: 1, revision: pricedOnly.revision });
      } finally {
        await walletService.mutate((state) => {
          state.intents = state.intents.filter(({ id }) => id !== fixtureIntent);
        });
      }
    } else {
      const budget = await rpc('risk.status');
      assert.equal(budget.exchange, 1);
      assert.equal(budget.remaining, 0);
      assert.equal(budget.usd.exchange, '150.9');
      await assert.rejects(exchange('confirm', reviewed, 'live'), /TRADING_RISK_LIMIT/);
      assert.equal(liveReceipts, 1);
      const usdOnly = await rpc('risk.configure', { limit: null, revision: budget.revision });
      await assert.rejects(exchange('confirm', reviewed, 'live'), /TRADING_RISK_USD_LIMIT/);
      assert.equal(liveReceipts, 1);
      await rpc('risk.configure', { limit: null, usdLimit: null, revision: usdOnly.revision });
    }
    const submitted = await exchange('confirm', reviewed, 'live');
    assert.equal(submitted.status, 'partially-filled');
    existingLive.push(submitted);
  }
  const records = await rpc('risk.operations', { venue: 'coinbase', limit: 1 });
  assert.equal(records.total, 2);
  assert.equal(records.next, 1);
  assert.equal(records.snapshot.usd.exchange, '301.8');
  assert.equal(records.items[0].usd, '150.9');
  const secondRecord = await rpc('risk.operations', {
    venue: 'coinbase',
    limit: 1,
    offset: records.next,
  });
  assert.notEqual(secondRecord.items[0].id, records.items[0].id);
  assert.equal(secondRecord.next, null);
  assert.equal((await rpc('risk.operations', { unpriced: true })).total, 0);
  await assert.rejects(rpc('risk.operations', { offset: -1 }), /TRADING_RISK_OPERATION_FILTER/);
  const checked = await rpc('risk.reconcile', { venue: 'coinbase', id: existingLive[0].clientId });
  assert.deepEqual(checked, { status: 'partially-filled', closed: false, error: null });
  assert.equal(liveLookups.at(-1), existingLive[0].venueId);
  const scope = { workspaceId: project.id, subject: null };
  assert.equal(host.runtime.quantService.tradingRiskOperations({}, scope).total, 2);
  assert.equal(
    host.runtime.quantService.tradingRiskOperations({}, { ...scope, subject: 'child' }).total,
    0,
  );
  await assert.rejects(
    callAs('riskReconcile', { orderId: existingLive[0].clientId }, context, 'live'),
    /EXCHANGE_HUMAN_REQUIRED/,
  );
  assert.equal((await host.api.updatesInstall()).restartIssue, 'UPDATE_TRADING_EXCHANGE_PENDING');
  assert.equal(installAttempts, 0);
  const inFlight = await exchange('preview', { ...order, operationId: 'live-transport' }, 'live');
  const entered = new Promise((resolve) => {
    liveTransport = resolve;
  });
  const pending = exchange(
    'confirm',
    { reviewId: inFlight.reviewId, specHash: inFlight.specHash, ack: 'PLACE ORDER' },
    'live',
  );
  let timer;
  try {
    await Promise.race([
      entered,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Live fixture did not reach transport')), 3000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
  const stop = await host.dispatch({
    method: 'wallet:request',
    args: [
      'emergency.halt',
      {
        expectedGeneration: host.runtime.walletService.emergency.generation,
        cancelExchangeOrders: true,
      },
    ],
  });
  assert.equal(stop.exchangeCancel.phase, 'running');
  assert.equal(stop.exchangeCancel.targeted, 3);
  assert.equal(liveAborted, true);
  const held = await pending;
  assert.equal(held.status, 'submit-unknown');
  assert.equal(held.error, 'WALLET_EMERGENCY_STOPPED');
  const wallet = (action, input) =>
    host.dispatch({ method: 'wallet:request', args: [action, input] });
  const waitForPhase = async (phase) => {
    for (let i = 0; i < 200; i++) {
      const current = (await wallet('emergency.status')).exchangeCancel;
      if (current?.phase === phase) return current;
      await require('node:timers/promises').setTimeout(25);
    }
    throw Error('Timed out waiting for cancellation phase ' + phase);
  };
  const partial = await waitForPhase('attention');
  assert.deepEqual(partial, {
    phase: 'attention',
    targeted: 3,
    canceled: 2,
    remaining: 1,
    error: 'EXCHANGE_HTTP',
  });
  assert.ok(liveCancellations.includes('client:' + held.clientId));
  assert.equal(cancels, 2, 'Emergency stop must leave the sandbox untouched');
  assert.equal(
    (await exchange('list', {}, 'live')).items.find(
      (row) => row.clientId === existingLive[0].clientId,
    ).filledSize,
    '0.025',
  );
  assert.equal(
    (
      await wallet('emergency.halt', {
        expectedGeneration: stop.generation,
        cancelExchangeOrders: true,
      })
    ).exchangeCancel.phase,
    'attention',
  );
  assert.equal(liveCancellations.length, 3);

  const lastRisk = await rpc('risk.status');
  assert.equal(lastRisk.exchange, 1);
  assert.equal(
    (await rpc('risk.configure', { limit: 1, revision: lastRisk.revision })).remaining,
    0,
  );

  const secondCancel = Promise.withResolvers();
  waitForSecondCancel = secondCancel.resolve;
  const retry = await wallet('emergency.cancelExchange', { expectedGeneration: stop.generation });
  assert.equal(retry.exchangeCancel.phase, 'running');
  await assert.rejects(wallet('emergency.challenge'), /EXCHANGE_EMERGENCY_RUNNING/);
  await secondCancel.promise;
  await host.close();
  const alreadySent = liveCancellations.length;
  const firstLookups = liveLookups.length;
  const filledByVenue = liveOrders.get(secondVenueId);
  Object.assign(filledByVenue, {
    status: 'done',
    done_reason: 'filled',
    filled_size: '0.1',
    executed_value: '200',
    fill_fees: '0.8',
    settled: true,
  });
  await open();
  const final = await waitForPhase('complete');
  assert.deepEqual(final, {
    phase: 'complete',
    targeted: 3,
    canceled: 2,
    remaining: 0,
    error: null,
  });
  assert.deepEqual(liveLookups.slice(firstLookups), [secondVenueId]);
  assert.equal(
    liveCancellations.length,
    alreadySent,
    'Recovery reads final fills instead of re-canceling',
  );
  assert.equal(
    (await exchange('list', {}, 'live')).items.find((row) => row.venueId === secondVenueId).status,
    'filled',
  );
  assert.equal((await wallet('emergency.status')).generation, stop.generation);
  const recoveredRisk = await rpc('risk.status');
  assert.equal(recoveredRisk.limit, 1);
  assert.equal(recoveredRisk.exchange, 0);
  assert.equal(recoveredRisk.remaining, 1);
  assert.equal((await rpc('risk.operations', { venue: 'coinbase', offset: 3, limit: 1 })).total, 0);

  await host.close();
  await open();
  assert.deepEqual((await fifo('performance')).books[0], resultBook);
  await rpc('chat.open', { id: performanceWorkspaceId });
  const agentBook = await host.runtime.sessions
    .get('quant:' + performanceWorkspaceId)
    .agent.executeTool(
      'quant_exchange',
      { action: 'performance', env: 'sandbox' },
      { callId: 'read-fifo' },
    );
  assert.deepEqual(agentBook.books[0], resultBook);
  console.log(
    '[exchange] PASS: authenticated orders, fill evidence and FIFO P&L, durable Agent authority, global stop, partial live cancellation, and interrupted batch recovery',
  );
}
if (process.platform === 'win32') {
  // The venue pacing timers are unref'ed. Pending assertions must keep the
  // process alive even when no request currently owns a referenced handle.
  const deadline = setTimeout(() => {
    console.error('[exchange] fixture timed out before completing');
    process.exit(1);
  }, 120000);
  main()
    .catch((error) => {
      console.error(error.stack);
      process.exitCode = 1;
    })
    .finally(async () => {
      await host?.close();
      assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
      assert.ok(path.basename(directory).startsWith('cibyp-coinbase-fixture-'));
      fs.rmSync(directory, { recursive: true, force: true });
      clearTimeout(deadline);
    });
} else {
  fs.rmdirSync(directory);
  console.log('[exchange] SKIP: this fixture uses Windows DPAPI');
}
