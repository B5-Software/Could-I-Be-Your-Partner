/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { atoms, decimal } = require('./decimal');

const digest = (record) => createHash('sha256').update(JSON.stringify(record)).digest('hex');
const validLimit = (limit) =>
  limit === null || (Number.isSafeInteger(limit) && limit >= 1 && limit <= 8000);
const validUsdLimit = (limit) =>
  limit === null ||
  (typeof limit === 'string' && /^\d{1,16}(?:\.\d{1,8})?$/.test(limit) && atoms(limit) > 0n);

function amountUsage({ walletAmounts = new Map(), exchangeAmounts = new Map() }) {
  let wallets = 0n,
    exchange = 0n,
    unpriced = 0;
  for (const row of walletAmounts.values()) {
    if (row) wallets += row.principal + row.fees;
    else unpriced++;
  }
  for (const amount of exchangeAmounts.values()) {
    if (amount === null) unpriced++;
    else exchange += amount;
  }
  return { wallets, exchange, unpriced, total: wallets + exchange };
}

class TradingRisk {
  constructor(directory, write, usage) {
    this.file = path.join(directory, 'trading-risk.json');
    this.write = write;
    this.usage = usage;
    this.policy = { version: 1, revision: 0, limit: null, usdLimit: null };
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile() || stat.size > 4096) throw Error();
      const { record, sha256 } = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (
        record?.version !== 1 ||
        !Number.isSafeInteger(record.revision) ||
        record.revision < 1 ||
        !validLimit(record.limit) ||
        !validUsdLimit(record.usdLimit === undefined ? null : record.usdLimit) ||
        sha256 !== digest(record)
      )
        throw Error();
      this.policy = { usdLimit: null, ...record };
    } catch (error) {
      if (error.code !== 'ENOENT') this.damaged = true;
    }
  }

  checkPolicy() {
    if (this.damaged) throw Error('TRADING_RISK_STORE');
  }

  usageSnapshot(options) {
    try {
      return this.usage(options);
    } catch {
      throw Error('TRADING_RISK_STATE_UNAVAILABLE');
    }
  }

  snapshot(usage) {
    const { wallets, exchange } = usage;
    const { revision, limit, usdLimit } = this.policy;
    const total = wallets.size + exchange;
    return {
      revision,
      limit,
      total,
      wallets: wallets.size,
      exchange,
      remaining: limit === null ? null : Math.max(0, limit - total),
      usdLimit,
      usd: this.amountSnapshot(usage),
    };
  }

  amountSnapshot(usage) {
    const { usdLimit } = this.policy;
    const { wallets, exchange, unpriced, total } = amountUsage(usage);
    const remaining = usdLimit === null ? null : atoms(usdLimit) - total;
    return {
      wallets: decimal(wallets),
      exchange: decimal(exchange),
      knownTotal: decimal(total),
      unpriced,
      remaining: unpriced || remaining === null ? null : decimal(remaining < 0n ? 0n : remaining),
    };
  }

  status() {
    this.checkPolicy();
    return this.snapshot(this.usageSnapshot());
  }

  operations(input = {}, scope) {
    this.checkPolicy();
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw Error('TRADING_RISK_OPERATION_FILTER');
    const { venue = 'all', unpriced = false, offset = 0, limit = 20 } = input;
    if (
      !['all', 'wallet', 'coinbase'].includes(venue) ||
      typeof unpriced !== 'boolean' ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    )
      throw Error('TRADING_RISK_OPERATION_FILTER');
    const usage = this.usageSnapshot({ operations: true, scope });
    const records = usage.operations.filter(
      (row) =>
        (venue === 'all' || row.venue === venue) && (!unpriced || row.valuation === 'unpriced'),
    );
    records.sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
    const start =
      offset < records.length
        ? offset
        : Math.max(0, Math.floor((records.length - 1) / limit) * limit);
    return {
      total: records.length,
      offset: start,
      next: start + limit < records.length ? start + limit : null,
      items: records.slice(start, start + limit),
      snapshot: this.snapshot(usage),
    };
  }

  configure(input = {}) {
    this.checkPolicy();
    const { limit, revision, usdLimit = this.policy.usdLimit } = input || {};
    if (!validLimit(limit)) throw Error('TRADING_RISK_INVALID_LIMIT');
    if (!validUsdLimit(usdLimit)) throw Error('TRADING_RISK_INVALID_USD_LIMIT');
    if (revision !== this.policy.revision) throw Error('TRADING_RISK_CHANGED');
    const usage = this.usageSnapshot();
    const next = {
      version: 1,
      revision: revision + 1,
      limit,
      usdLimit: usdLimit === null ? null : decimal(atoms(usdLimit)),
    };
    if (!Number.isSafeInteger(next.revision)) throw Error('TRADING_RISK_STORE');
    try {
      this.write(this.file, { record: next, sha256: digest(next) });
    } catch {
      throw Error('TRADING_RISK_STORE');
    }
    this.policy = next;
    return this.snapshot(usage);
  }

  needsWalletValuation() {
    this.checkPolicy();
    return this.policy.usdLimit !== null;
  }

  assert(walletOperation, change = {}) {
    this.checkPolicy();
    const { limit, usdLimit } = this.policy;
    if (limit === null && (usdLimit === null || change.testnet || change.preflight)) return;
    const usage = this.usageSnapshot();
    const replacing = change.replaces ? usage.exchangeAmounts?.get(change.replaces) : undefined;
    if (
      limit !== null &&
      !change.amend &&
      usage.wallets.size + usage.exchange - Number(replacing !== undefined) >= limit &&
      !usage.wallets.has(walletOperation)
    )
      throw Error('TRADING_RISK_LIMIT');
    if (
      usdLimit === null ||
      change.testnet ||
      change.preflight ||
      (change.amend && change.increase === 0n)
    )
      return;
    let increase = change.increase;
    if (walletOperation && change.valuation) {
      const previous = usage.walletAmounts?.get(walletOperation);
      const { principal, fees } = change.valuation;
      increase =
        fees +
        (previous
          ? principal > previous.principal
            ? principal - previous.principal
            : 0n
          : principal);
    }
    const amounts = amountUsage(usage);
    if (
      amounts.unpriced > Number(replacing === null) ||
      typeof increase !== 'bigint' ||
      increase < 0n
    )
      throw Error('TRADING_RISK_USD_UNPRICED');
    if (amounts.total - (replacing ?? 0n) + increase > atoms(usdLimit))
      throw Error('TRADING_RISK_USD_LIMIT');
  }
}

module.exports = { TradingRisk };
