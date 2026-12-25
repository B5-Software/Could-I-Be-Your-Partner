/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { createHash } = require('node:crypto') as typeof import('node:crypto');
const { atoms, decimal } = require('./decimal') as typeof import('./decimal');

interface WalletAmount {
  principal: bigint;
  fees: bigint;
  [key: string]: unknown;
}
interface UsageMaps {
  walletAmounts?: Map<string, WalletAmount | null | undefined>;
  exchangeAmounts?: Map<string, bigint | null>;
}
interface RiskUsage {
  wallets: { size: number; has(value: string): boolean };
  exchange: number;
  walletAmounts?: Map<string, WalletAmount | null | undefined>;
  exchangeAmounts?: Map<string, bigint | null>;
  operations?: RiskOperation[];
  [key: string]: unknown;
}
interface RiskOperation {
  venue?: string;
  valuation?: string;
  createdAt: number;
  id: string;
  [key: string]: unknown;
}
interface RiskPolicy {
  version: number;
  revision: number;
  limit: number | null;
  usdLimit: string | null;
}
interface RiskChange {
  testnet?: boolean;
  preflight?: boolean;
  replaces?: string;
  amend?: boolean;
  increase?: bigint;
  valuation?: { principal: bigint; fees: bigint } | null;
  [key: string]: unknown;
}
interface RiskConfigureInput {
  limit?: unknown;
  revision?: unknown;
  usdLimit?: unknown;
  [key: string]: unknown;
}
interface OperationFilter {
  venue?: unknown;
  unpriced?: unknown;
  offset?: unknown;
  limit?: unknown;
  [key: string]: unknown;
}
type UsageOptions = { operations?: boolean; scope?: unknown; [key: string]: unknown };

const digest = (record: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(record) as string)
    .digest('hex');
const validLimit = (limit: unknown): limit is number | null =>
  limit === null ||
  (typeof limit === 'number' && Number.isSafeInteger(limit) && limit >= 1 && limit <= 8000);
const validUsdLimit = (limit: unknown): limit is string | null =>
  limit === null ||
  (typeof limit === 'string' && /^\d{1,16}(?:\.\d{1,8})?$/.test(limit) && atoms(limit) > 0n);

function amountUsage({ walletAmounts = new Map(), exchangeAmounts = new Map() }: UsageMaps): {
  wallets: bigint;
  exchange: bigint;
  unpriced: number;
  total: bigint;
} {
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
  declare file: string;
  declare write: (file: string, data: unknown) => unknown;
  declare usage: (options?: UsageOptions) => RiskUsage;
  declare policy: RiskPolicy;
  declare damaged?: boolean;

  constructor(
    directory: string,
    write: (file: string, data: unknown) => unknown,
    usage: (options?: UsageOptions) => RiskUsage,
  ) {
    this.file = path.join(directory, 'trading-risk.json');
    this.write = write;
    this.usage = usage;
    this.policy = { version: 1, revision: 0, limit: null, usdLimit: null };
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile() || stat.size > 4096) throw Error();
      const { record, sha256 } = JSON.parse(fs.readFileSync(this.file, 'utf8')) as {
        record?: Record<string, unknown> | null;
        sha256?: unknown;
      };
      if (
        !record ||
        record.version !== 1 ||
        typeof record.revision !== 'number' ||
        !Number.isSafeInteger(record.revision) ||
        record.revision < 1 ||
        !validLimit(record.limit) ||
        !validUsdLimit(record.usdLimit === undefined ? null : record.usdLimit) ||
        sha256 !== digest(record)
      )
        throw Error();
      this.policy = Object.assign({ usdLimit: null }, record) as unknown as RiskPolicy;
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'ENOENT') this.damaged = true;
    }
  }

  checkPolicy(): void {
    if (this.damaged) throw Error('TRADING_RISK_STORE');
  }

  usageSnapshot(options?: UsageOptions): RiskUsage {
    try {
      return this.usage(options);
    } catch {
      throw Error('TRADING_RISK_STATE_UNAVAILABLE');
    }
  }

  snapshot(usage: RiskUsage) {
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

  amountSnapshot(usage: RiskUsage) {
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

  operations(input: OperationFilter | null | undefined = {}, scope?: unknown) {
    this.checkPolicy();
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw Error('TRADING_RISK_OPERATION_FILTER');
    const { venue = 'all', unpriced = false, offset = 0, limit = 20 } = input;
    if (
      typeof venue !== 'string' ||
      !['all', 'wallet', 'coinbase'].includes(venue) ||
      typeof unpriced !== 'boolean' ||
      typeof offset !== 'number' ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      typeof limit !== 'number' ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50
    )
      throw Error('TRADING_RISK_OPERATION_FILTER');
    const usage = this.usageSnapshot({ operations: true, scope });
    const records = usage.operations!.filter(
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

  configure(input: RiskConfigureInput | null | undefined = {}) {
    this.checkPolicy();
    const { limit, revision, usdLimit = this.policy.usdLimit } = input || {};
    if (!validLimit(limit)) throw Error('TRADING_RISK_INVALID_LIMIT');
    if (!validUsdLimit(usdLimit)) throw Error('TRADING_RISK_INVALID_USD_LIMIT');
    if (revision !== this.policy.revision) throw Error('TRADING_RISK_CHANGED');
    const usage = this.usageSnapshot();
    const next: RiskPolicy = {
      version: 1,
      revision: (revision as number) + 1,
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

  needsWalletValuation(): boolean {
    this.checkPolicy();
    return this.policy.usdLimit !== null;
  }

  assert(walletOperation?: string | null, change: RiskChange = {}): void {
    this.checkPolicy();
    const { limit, usdLimit } = this.policy;
    if (limit === null && (usdLimit === null || change.testnet || change.preflight)) return;
    const usage = this.usageSnapshot();
    const replacing = change.replaces ? usage.exchangeAmounts?.get(change.replaces) : undefined;
    if (
      limit !== null &&
      !change.amend &&
      usage.wallets.size + usage.exchange - Number(replacing !== undefined) >= limit &&
      !usage.wallets.has(walletOperation as string)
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

export = { TradingRisk };
