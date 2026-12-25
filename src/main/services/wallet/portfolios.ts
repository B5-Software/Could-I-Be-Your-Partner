/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs'),
  path = require('node:path') as typeof import('node:path');
const { randomUUID } = require('node:crypto') as typeof import('node:crypto');
const { parseEther } = require('ethers') as {
  parseEther(value: string): bigint;
};

interface PolicyTokenLike {
  chainId: number;
  [key: string]: unknown;
}

interface PolicyLimitsLike {
  tokens: PolicyTokenLike[];
  period?: { tokens: PolicyTokenLike[]; [key: string]: unknown };
  [key: string]: unknown;
}

interface NativeTokenLimit {
  chainId: number;
  address: string;
  symbol: string;
  decimals: number;
  maxAmountAtoms: string;
  maxSignedAtoms: string;
  maxApprovalAtoms: string;
  allowApprovals: boolean;
  recipients: string[];
  spenders: string[];
  [key: string]: unknown;
}

interface NativePeriodLimit {
  seconds: number;
  maxTotalValueWei: string;
  maxTotalFeeWei: string;
  maxTransactions: number;
  tokens: NativeTokenLimit[];
}

interface NativeLimits {
  maxValueWei: string;
  maxTotalValueWei: string;
  maxTotalFeeWei: string;
  maxTransactions: number;
  targets: string[];
  selectors: string[];
  allowCalldata?: boolean;
  allowReplacement?: boolean;
  tokens: NativeTokenLimit[];
  period?: NativePeriodLimit;
  [key: string]: unknown;
}

interface WalletIntent {
  id: string;
  block: number;
  hash?: unknown;
  executionReceipt?: unknown;
  [key: string]: unknown;
}

interface FeeQuote {
  blockHash: string;
  blockNumber: number;
  [key: string]: unknown;
}

interface FeeEvidence {
  txHash: string;
  blockHash: string;
  feeQuote?: FeeQuote;
  [key: string]: unknown;
}

interface PortfolioRecord {
  id: string;
  name: string;
  chainId: number;
  members: Array<{ walletId: string; address?: string; [key: string]: unknown }>;
  limits: NativeLimits;
  maxFeeWei: string;
  expiresAt: number;
  equityFloorUsdAtomic?: string;
  signatureRate?: { windowSeconds: number; maxSignatures: number };
  allowanceCeiling?: unknown;
  [key: string]: unknown;
}

interface PortfolioResult {
  portfolio: PortfolioRecord;
  state: string;
  revision: number;
  [key: string]: unknown;
}

interface PortfolioCommandInput {
  id?: string;
  portfolio?: PortfolioRecord;
  expectedRevision?: number;
  kind?: string;
  [key: string]: unknown;
}

interface PortfolioCommand {
  action: string;
  input: PortfolioCommandInput;
}

interface PortfolioChallenge {
  command: PortfolioCommand;
  ids: string[];
  network?: { key: string; revision: number };
  expiresAt: number;
}

interface PortfolioRequestInput {
  id: string;
  offset?: number;
  revision?: number;
  operation?: string;
  name?: unknown;
  walletIds?: string[];
  chainId?: number;
  limits?: unknown;
  hours?: number;
  maxFeeEth?: string;
  equityFloorUsd?: unknown;
  signatureRate?: unknown;
  ceiling?: { reportId: string; [key: string]: unknown } | null;
  challengeId?: string;
  ack?: string;
  confirmed?: unknown;
  valuation?: unknown;
  limit?: number;
  [key: string]: unknown;
}

interface PortfolioHostState {
  wallets: Array<{ id: string; name?: string; address?: string; [key: string]: unknown }>;
  intents: WalletIntent[];
  audit: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

interface PortfolioHost {
  directory: string;
  state: PortfolioHostState;
  emit(): void;
  signingWallet(id: string): { id: string; address: string; [key: string]: unknown };
  wallet(id: string): { id: string; address: string; [key: string]: unknown };
  abortWallet(id: string, reason: string): void;
  mutate<T>(fn: (state: PortfolioHostState) => T | Promise<T>, guard?: () => void): Promise<T>;
  signer<T = unknown>(action: string, payload: unknown): Promise<T>;
  networks: {
    byId(
      id: number,
      active?: boolean,
    ): { key: string; revision: number; supportsType2?: boolean; [key: string]: unknown };
    profile(key: string, active?: boolean): { revision: number; [key: string]: unknown };
    assert(key: string, revision: number): void;
  };
  emergency: { assert(generation?: string): string };
  market: {
    portfolioHoldings(
      config: { venue: string },
      query: { members: unknown[]; tokens: string[]; valuation: boolean },
      options: { signal?: AbortSignal },
    ): Promise<Record<string, unknown>>;
    baseFeeQuote(
      config: { venue: string },
      block: number,
      blockHash: string,
      signal: AbortSignal,
    ): Promise<FeeQuote>;
  };
}

interface AllowanceService {
  load(id: string, reportId: unknown): unknown;
  run(
    initial: unknown,
    input: unknown,
    signal: AbortSignal,
    checkpoint?: unknown,
  ): Promise<unknown>;
  request(
    action: string,
    input: PortfolioRequestInput,
    context: { signal?: AbortSignal },
  ): Promise<unknown>;
  view(report: unknown, input: unknown): unknown;
}

interface AllowanceMonitorService {
  request(action: string, input: PortfolioRequestInput): Promise<unknown>;
  tick(): Promise<unknown> | null | undefined;
  checkpointFor(id: string, baselineReportId: string): unknown;
}

const rules = require('./policy') as {
  limits(input: unknown): PolicyLimitsLike;
  nativeLimits(input: PolicyLimitsLike): NativeLimits;
};
const { portfolioCapital, fingerprint } = require('./capital') as {
  portfolioCapital(
    snapshot: unknown,
    intents: unknown,
    now?: number,
    plainRecipients?: Set<string>,
  ): Record<string, unknown>;
  fingerprint(intents: unknown[], members: unknown[], chainId: number): string;
};
const { equityFloor, assessEquity } = require('./portfolio-equity') as {
  equityFloor(value: unknown, chainId: number): string | null;
  assessEquity(
    market: unknown,
    config: { venue: string },
    guard: { id: string; revision: number; members: unknown[]; floorUsdAtomic: string },
    intents: unknown[],
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>>;
};
const { PortfolioAllowances } = require('./portfolio-allowances') as {
  PortfolioAllowances: new (portfolios: unknown) => AllowanceService;
};
const { PortfolioAllowanceMonitor } = require('./portfolio-allowance-monitor') as {
  PortfolioAllowanceMonitor: new (portfolios: unknown) => AllowanceMonitorService;
};
const { ceilingFromSnapshot } = require('./portfolio-allowance-ceiling') as {
  ceilingFromSnapshot(input: unknown, snapshot: unknown, current: unknown): unknown;
};
const { portfolioPerformance, performanceRecords, feeEvidence, feeQuote } =
  require('./portfolio-performance') as {
    portfolioPerformance(
      portfolio: unknown,
      revision: number,
      intents: unknown[],
      input: unknown,
    ): unknown;
    performanceRecords(
      portfolio: unknown,
      intents: unknown[],
      input: unknown,
    ): Map<string, { records: WalletIntent[] }>;
    feeEvidence(intent: WalletIntent): FeeEvidence | null;
    feeQuote(intent: WalletIntent): FeeQuote | null;
  };
const { page } = require('../quant/event-files') as {
  page<T>(
    items: T[],
    input?: { offset?: number; limit?: number },
  ): { items: T[]; total: number; next: number | null };
};

const fail: (code: string) => never = (code) => {
  throw Error(code);
};
function signatureRate(input: unknown): { windowSeconds: number; maxSignatures: number } | null {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) fail('WALLET_PORTFOLIO_RATE_INVALID');
  const { windowSeconds, maxSignatures } = input as {
    windowSeconds: number;
    maxSignatures: number;
  };
  if (
    !Number.isInteger(windowSeconds) ||
    windowSeconds < 1 ||
    windowSeconds > 300 ||
    !Number.isInteger(maxSignatures) ||
    maxSignatures < 1 ||
    maxSignatures > 1000
  )
    fail('WALLET_PORTFOLIO_RATE_INVALID');
  return { windowSeconds, maxSignatures };
}
class WalletPortfolios {
  wallet: PortfolioHost;
  allowances: AllowanceService;
  allowanceMonitor: AllowanceMonitorService;
  pricingFees: boolean;
  write: (file: string, value: unknown) => void;
  file: string;
  fences: Map<string, string>;
  epochs: Map<string, string>;
  challenges: Map<string, PortfolioChallenge>;
  members: Map<string, string[]>;

  constructor(wallet: PortfolioHost, writeAtomic: (file: string, value: unknown) => void) {
    this.wallet = wallet;
    this.allowances = new PortfolioAllowances(this);
    this.allowanceMonitor = new PortfolioAllowanceMonitor(this);
    this.pricingFees = false;
    this.write = writeAtomic;
    this.file = path.join(wallet.directory, 'portfolio-fences.json');
    this.fences = new Map();
    this.epochs = new Map();
    this.challenges = new Map();
    this.members = new Map();
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) throw Error();
      const value = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (
        value.version !== 1 ||
        !value.fences ||
        typeof value.fences !== 'object' ||
        Array.isArray(value.fences) ||
        Object.keys(value.fences).length > 1000
      )
        throw Error();
      for (const [id, epoch] of Object.entries(value.fences)) {
        if (
          !wallet.state.wallets.some((w) => w.id === id) ||
          typeof epoch !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(epoch)
        )
          throw Error();
        this.fences.set(id, epoch);
        this.epochs.set(id, epoch);
      }
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') fail('WALLET_PORTFOLIO_STORE_CORRUPT');
    }
  }
  assert(id: string, epoch?: string | null): void {
    if (this.fences.has(id)) fail('WALLET_PORTFOLIO_FENCED');
    if (epoch !== undefined && (this.epochs.get(id) ?? null) !== epoch)
      fail('WALLET_PORTFOLIO_CHANGED');
  }
  persist(fences: Map<string, string> = this.fences): void {
    this.write(this.file, { version: 1, fences: Object.fromEntries(fences) });
  }
  async change(ids: string[], action: string, input: unknown): Promise<PortfolioResult> {
    const epoch = randomUUID();
    const previousFences = new Map(this.fences);
    let awaitingNative = false;
    for (const id of ids) {
      this.wallet.signingWallet(id);
      this.fences.set(id, epoch);
      this.epochs.set(id, epoch);
      this.wallet.abortWallet(id, 'WALLET_PORTFOLIO_CHANGED');
    }
    this.wallet.emit();
    try {
      this.persist();
      awaitingNative = true;
      const result: PortfolioResult =
        action === 'portfolio.recover'
          ? await this.wallet.signer('portfolio.list', { id: 'portfolios', offset: 0 }).then(
              () =>
                ({
                  portfolio: { id: 'local-recovery', members: ids.map((id) => ({ walletId: id })) },
                  state: 'recovered',
                  revision: 0,
                }) as PortfolioResult,
            )
          : await this.wallet.signer<PortfolioResult>(action, input);
      awaitingNative = false;
      const remaining = new Map(this.fences);
      for (const id of ids) if (this.epochs.get(id) === epoch) remaining.delete(id);
      this.persist(remaining);
      this.fences = remaining;
      this.members.set(
        result.portfolio.id,
        result.portfolio.members.map((m) => m.walletId),
      );
      await this.wallet.mutate((state) => {
        state.audit.push({
          time: Date.now(),
          type: action,
          id: result.portfolio.id,
          state: result.state,
          revision: result.revision,
        });
      });
      this.wallet.emit();
      return result;
    } catch (error) {
      // These create rejections occur before native writes. Restore only this
      // attempt's temporary fence, never an older unknown operation's fence.
      if (
        awaitingNative &&
        ['portfolio.create', 'portfolio.update'].includes(action) &&
        [
          'WALLET_PORTFOLIO_INVALID',
          'WALLET_PORTFOLIO_EQUITY_INVALID',
          'WALLET_PORTFOLIO_RATE_INVALID',
          'WALLET_PORTFOLIO_MEMBER_BUSY',
          'WALLET_NATIVE_AUTH_INVALID',
          'WALLET_NATIVE_AUTH_LIMIT',
          'WALLET_PERIOD_INVALID',
          'WALLET_PERIOD_SCHEDULE_CHANGED',
          'WALLET_BUDGET_ASSETS_FIXED',
          'WALLET_PORTFOLIO_MEMBER_CHANGED',
          'WALLET_PORTFOLIO_CHANGED',
        ].includes((error as { message?: string }).message as string)
      ) {
        const remaining = new Map(this.fences);
        for (const id of ids)
          if (this.epochs.get(id) === epoch) {
            if (previousFences.has(id)) remaining.set(id, previousFences.get(id)!);
            else remaining.delete(id);
          }
        this.persist(remaining);
        this.fences = remaining;
      }
      this.wallet.emit();
      throw error;
    }
  }
  async get(id: unknown): Promise<PortfolioResult> {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id))
      fail('WALLET_PORTFOLIO_INVALID');
    const value = await this.wallet.signer<PortfolioResult>('portfolio.get', { id });
    this.members.set(
      id,
      value.portfolio.members.map((m) => m.walletId),
    );
    return value;
  }
  async request(
    action: string,
    input: PortfolioRequestInput,
    context: { signal?: AbortSignal } = {},
  ): Promise<unknown> {
    if (action.startsWith('allowanceMonitor.'))
      return this.allowanceMonitor.request(action.slice('allowanceMonitor.'.length), input);
    if (action.startsWith('allowances.'))
      return this.allowances.request(action.slice(11), input, context);
    if (action === 'list') {
      const offset = input.offset ?? 0;
      if (!Number.isInteger(offset) || offset < 0 || offset > 1000)
        fail('WALLET_PORTFOLIO_INVALID');
      const result = await this.wallet.signer<{
        items: Array<{ id: string; members: Array<{ walletId: string }>; [key: string]: unknown }>;
      }>('portfolio.list', { id: 'portfolios', offset });
      for (const p of result.items)
        this.members.set(
          p.id,
          p.members.map((m) => m.walletId),
        );
      return result;
    }
    if (action === 'get') return this.get(input.id);
    if (action === 'performance') {
      context.signal?.throwIfAborted();
      const { portfolio, revision } = await this.get(input.id);
      context.signal?.throwIfAborted();
      return portfolioPerformance(portfolio, revision, this.wallet.state.intents, input);
    }
    if (action === 'performance.priceFees') return this.pricePerformanceFees(input, context.signal);
    if (action === 'equity') {
      context.signal?.throwIfAborted();
      const initial = await this.get(input.id),
        p = initial.portfolio;
      const floor = p.equityFloorUsdAtomic;
      if (!floor || initial.state === 'removed') return { status: 'disabled', portfolioId: p.id };
      const network = this.wallet.networks.byId(p.chainId, true);
      const intents = this.wallet.state.intents;
      const version = fingerprint(intents, p.members, p.chainId);
      let result: Record<string, unknown>;
      try {
        result = await assessEquity(
          this.wallet.market,
          { venue: network.key },
          {
            id: p.id,
            revision: initial.revision,
            members: p.members,
            floorUsdAtomic: floor,
          },
          intents,
          context.signal,
        );
      } catch (error) {
        context.signal?.throwIfAborted();
        result = {
          status: 'unavailable',
          portfolioId: p.id,
          floorUsdAtomic: floor,
          error: (error as { message?: string }).message,
        };
      }
      const current = await this.get(p.id);
      context.signal?.throwIfAborted();
      if (current.revision !== initial.revision || current.state !== initial.state)
        fail('WALLET_PORTFOLIO_CHANGED');
      this.wallet.networks.assert(network.key, network.revision);
      if (fingerprint(this.wallet.state.intents, p.members, p.chainId) !== version)
        fail('WALLET_CAPITAL_CHANGED');
      return { ...result, portfolioState: current.state };
    }
    if (action === 'holdings') {
      context.signal?.throwIfAborted();
      const initial = await this.get(input.id),
        p = initial.portfolio;
      const network = this.wallet.networks.byId(p.chainId),
        venue = network.key;
      const tokens = [
        ...new Set(
          [...(p.limits.tokens ?? []), ...(p.limits.period?.tokens ?? [])].map(
            (token) => token.address,
          ),
        ),
      ];
      const members = p.members.map((member) => ({
        ...member,
        name:
          this.wallet.state.wallets.find((w) => w.id === member.walletId)?.name ?? member.walletId,
      }));
      const intents = this.wallet.state.intents;
      const capitalVersion = fingerprint(intents, members, p.chainId);
      let holdings: Record<string, unknown>;
      try {
        holdings = await this.wallet.market.portfolioHoldings(
          { venue },
          { members, tokens, valuation: input.valuation === true },
          { signal: context.signal },
        );
      } catch (error) {
        if ((error as { name?: string }).name === 'TimeoutError') fail('WALLET_ASSET_TIMEOUT');
        throw error;
      }
      const current = await this.get(input.id);
      context.signal?.throwIfAborted();
      if (current.revision !== initial.revision || current.state !== initial.state)
        fail('WALLET_PORTFOLIO_CHANGED');
      if (this.wallet.networks.profile(venue).revision !== network.revision)
        fail('WALLET_NETWORK_CHANGED');
      if (fingerprint(this.wallet.state.intents, members, p.chainId) !== capitalVersion)
        fail('WALLET_CAPITAL_CHANGED');
      return {
        ...portfolioCapital(holdings, intents),
        portfolioId: p.id,
        name: p.name,
        revision: initial.revision,
        state: initial.state,
      };
    }
    if (action === 'revisions' || action === 'revision') {
      await this.get(input.id);
      const offset = input.offset ?? 0;
      if (
        !Number.isInteger(offset) ||
        offset < 0 ||
        offset > 200000 ||
        (action === 'revision' &&
          (!Number.isSafeInteger(input.revision) || (input.revision as number) < 1))
      )
        fail('WALLET_PORTFOLIO_INVALID');
      return this.wallet.signer('portfolio.' + action, {
        id: input.id,
        offset,
        ...(action === 'revision' ? { expectedRevision: input.revision } : {}),
      });
    }
    if (action === 'pause') {
      const ids =
        this.members.get(input.id) ??
        (await this.get(input.id)).portfolio.members.map((m) => m.walletId);
      if (!Number.isSafeInteger(input.revision) || (input.revision as number) < 1)
        fail('WALLET_PORTFOLIO_CHANGED');
      return this.change(ids, 'portfolio.state', {
        id: input.id,
        kind: 'paused',
        expectedRevision: input.revision,
      });
    }
    if (action === 'challenge') {
      this.wallet.emergency.assert();
      let command: PortfolioCommand, ids: string[];
      if (input.operation === 'create') {
        if (
          typeof input.name !== 'string' ||
          !input.name.trim() ||
          input.name.length > 80 ||
          /[\x00-\x1f\x7f]/.test(input.name) ||
          !Array.isArray(input.walletIds) ||
          !input.walletIds.length ||
          input.walletIds.length > 16 ||
          new Set(input.walletIds).size !== input.walletIds.length
        )
          fail('WALLET_PORTFOLIO_INVALID');
        const network = this.wallet.networks.byId(input.chainId as number, true);
        if (!network.supportsType2) fail('WALLET_NETWORK_TYPE');
        const limits = rules.limits(input.limits),
          hours = input.hours ?? 24,
          maxFeeEth = input.maxFeeEth ?? '0.01';
        if (
          !Number.isInteger(hours) ||
          hours < 0 ||
          hours > 720 ||
          typeof maxFeeEth !== 'string' ||
          !/^\d{1,30}(?:\.\d{1,18})?$/.test(maxFeeEth) ||
          [...limits.tokens, ...(limits.period?.tokens ?? [])].some(
            (t) => t.chainId !== input.chainId,
          )
        )
          fail('WALLET_PORTFOLIO_INVALID');
        ids = input.walletIds.slice();
        const floor = equityFloor(input.equityFloorUsd ?? null, input.chainId as number);
        const rate = signatureRate(input.signatureRate);
        const id = randomUUID(),
          portfolio: PortfolioRecord = {
            id,
            name: input.name.trim(),
            chainId: input.chainId as number,
            members: ids.map((id) => {
              const w = this.wallet.signingWallet(id);
              return { walletId: w.id, address: w.address };
            }),
            limits: rules.nativeLimits(limits),
            maxFeeWei: parseEther(maxFeeEth).toString(),
            expiresAt: hours ? Date.now() + hours * 3600000 : 0,
            ...(floor && { equityFloorUsdAtomic: floor }),
            ...(rate && { signatureRate: rate }),
          };
        command = { action: 'portfolio.create', input: { id, portfolio } };
      } else if (input.operation === 'edit') {
        const current = await this.get(input.id);
        if (current.state === 'removed' || current.revision !== input.revision)
          fail('WALLET_PORTFOLIO_CHANGED');
        const name = input.name ?? current.portfolio.name,
          limits = rules.limits(input.limits),
          maxFeeEth = input.maxFeeEth ?? '0.01',
          hours = input.hours;
        if (
          typeof name !== 'string' ||
          !name.trim() ||
          name.length > 80 ||
          /[\x00-\x1f\x7f]/.test(name) ||
          typeof maxFeeEth !== 'string' ||
          !/^\d{1,30}(?:\.\d{1,18})?$/.test(maxFeeEth) ||
          (hours !== undefined && (!Number.isInteger(hours) || hours < 0 || hours > 720)) ||
          [...limits.tokens, ...(limits.period?.tokens ?? [])].some(
            (t) => t.chainId !== current.portfolio.chainId,
          )
        )
          fail('WALLET_PORTFOLIO_INVALID');
        ids = current.portfolio.members.map((m) => m.walletId);
        const portfolio: PortfolioRecord = {
          ...current.portfolio,
          name: name.trim(),
          limits: rules.nativeLimits(limits),
          maxFeeWei: parseEther(maxFeeEth).toString(),
          expiresAt:
            hours === undefined
              ? current.portfolio.expiresAt
              : hours
                ? Date.now() + hours * 3600000
                : 0,
        };
        if (input.equityFloorUsd !== undefined) {
          const floor = equityFloor(input.equityFloorUsd, portfolio.chainId);
          if (floor) portfolio.equityFloorUsdAtomic = floor;
          else delete portfolio.equityFloorUsdAtomic;
        }
        if (input.signatureRate !== undefined) {
          const rate = signatureRate(input.signatureRate);
          if (rate) portfolio.signatureRate = rate;
          else delete portfolio.signatureRate;
        }
        command = {
          action: 'portfolio.update',
          input: { id: input.id, portfolio, expectedRevision: current.revision },
        };
      } else if (input.operation === 'allowance-ceiling') {
        const current = await this.get(input.id);
        if (current.state === 'removed' || current.revision !== input.revision)
          fail('WALLET_PORTFOLIO_CHANGED');
        const portfolio: PortfolioRecord = { ...current.portfolio };
        ids = portfolio.members.map((m) => m.walletId);
        if (input.ceiling === null) delete portfolio.allowanceCeiling;
        else {
          if (!input.ceiling) fail('WALLET_PORTFOLIO_ALLOWANCE_INVALID');
          const report = this.allowances.load(portfolio.id, input.ceiling.reportId);
          portfolio.allowanceCeiling = ceilingFromSnapshot(input.ceiling, report, current);
        }
        command = {
          action: 'portfolio.update',
          input: { id: input.id, portfolio, expectedRevision: current.revision },
        };
      } else if (input.operation === 'recover') {
        if (
          !Array.isArray(input.walletIds) ||
          !input.walletIds.length ||
          input.walletIds.length > 16 ||
          new Set(input.walletIds).size !== input.walletIds.length
        )
          fail('WALLET_PORTFOLIO_INVALID');
        ids = input.walletIds.slice();
        for (const id of ids) this.wallet.wallet(id);
        command = { action: 'portfolio.recover', input: { id: 'local-recovery' } };
      } else if (['active', 'removed'].includes(input.operation as string)) {
        const current = await this.get(input.id);
        if (current.state === 'removed' || current.revision !== input.revision)
          fail('WALLET_PORTFOLIO_CHANGED');
        ids = current.portfolio.members.map((m) => m.walletId);
        command = {
          action: 'portfolio.state',
          input: { id: input.id, kind: input.operation, expectedRevision: current.revision },
        };
      } else fail('WALLET_PORTFOLIO_INVALID');
      let network: { key: string; revision: number } | undefined;
      if (
        ['portfolio.create', 'portfolio.update'].includes(command.action) ||
        input.operation === 'active'
      ) {
        const chainId =
          command.input.portfolio?.chainId ?? (await this.get(input.id)).portfolio.chainId;
        const profile = this.wallet.networks.byId(chainId, true);
        if (!profile.supportsType2) fail('WALLET_NETWORK_TYPE');
        network = { key: profile.key, revision: profile.revision };
      }
      const id = randomUUID();
      for (const [key, value] of this.challenges)
        if (value.expiresAt <= Date.now()) this.challenges.delete(key);
      if (this.challenges.size >= 64) fail('WALLET_NATIVE_AUTH_LIMIT');
      this.challenges.set(id, { command, ids, network, expiresAt: Date.now() + 120000 });
      return {
        id,
        expiresAt: Date.now() + 120000,
        operation: input.operation,
        portfolio:
          command.input.portfolio ??
          (input.operation === 'recover'
            ? {
                members: ids.map((id) => ({
                  walletId: id,
                  address: this.wallet.wallet(id).address,
                })),
              }
            : (await this.get(input.id)).portfolio),
      };
    }
    if (action === 'confirm') {
      const challenge = this.challenges.get(input.challengeId as string);
      this.challenges.delete(input.challengeId as string);
      if (
        !challenge ||
        challenge.expiresAt <= Date.now() ||
        input.ack !== 'ALLOW PORTFOLIO' ||
        input.confirmed !== true
      )
        fail('WALLET_CONFIRMATION_REQUIRED');
      this.wallet.emergency.assert();
      if (challenge.network)
        this.wallet.networks.assert(challenge.network.key, challenge.network.revision);
      return this.change(challenge.ids, challenge.command.action, challenge.command.input);
    }
    fail('UNKNOWN_WALLET_ACTION');
  }
  async pricePerformanceFees(
    input: PortfolioRequestInput,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    signal?.throwIfAborted();
    if (this.pricingFees) fail('WALLET_FEE_PRICE_BUSY');
    this.pricingFees = true;
    try {
      const { portfolio, revision } = await this.get(input.id);
      if (portfolio.chainId !== 8453) fail('WALLET_PRICE_NETWORK');
      const byWallet = performanceRecords(portfolio, this.wallet.state.intents, input);
      const records = [...byWallet.values()].flatMap(({ records }) => records.filter(feeEvidence));
      const network = this.wallet.networks.byId(8453, true);
      const limit = input.limit ?? 6;
      if (!Number.isInteger(limit) || limit > 8) fail('INVALID_PAGINATION');
      const { items, next, total } = page(records, { offset: input.offset, limit });
      const verifiedBlocks = new Map<string, { value?: FeeQuote; code?: string }>(),
        refreshed = new Map<string, { txHash: string; quote: FeeQuote }>(),
        errors = new Set<string>();
      let unavailable = 0;
      for (const intent of items) {
        signal?.throwIfAborted();
        if (feeQuote(intent)) continue;
        const evidence = feeEvidence(intent)!;
        const key = `${intent.block}:${evidence.blockHash}`;
        if (!verifiedBlocks.has(key)) {
          const timeout = AbortSignal.timeout(5000);
          const quoteSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
          try {
            const value = await this.wallet.market.baseFeeQuote(
              { venue: network.key },
              intent.block,
              evidence.blockHash,
              quoteSignal,
            );
            verifiedBlocks.set(key, { value });
          } catch (error) {
            signal?.throwIfAborted();
            const message = (error as { message?: string } | null | undefined)?.message;
            const code = /^(WALLET_PRICE_[A-Z_]+|BLOCK_REORG|CHAIN_ID_MISMATCH)$/.test(
              message as string,
            )
              ? (message as string)
              : 'WALLET_PRICE_UNAVAILABLE';
            verifiedBlocks.set(key, { code });
          }
        }
        const { code, value } = verifiedBlocks.get(key)!;
        if (code) {
          errors.add(code);
          unavailable++;
        } else refreshed.set(intent.id, { txHash: evidence.txHash, quote: value! });
      }
      const current = await this.get(input.id);
      if (current.revision !== revision || current.portfolio.chainId !== portfolio.chainId)
        fail('WALLET_PORTFOLIO_CHANGED');
      const guard = (): void => {
        signal?.throwIfAborted();
        this.wallet.networks.assert(network.key, network.revision);
      };
      guard();
      const saved = refreshed.size
        ? await this.wallet.mutate((state) => {
            let applied = 0;
            for (const intent of state.intents) {
              const entry = refreshed.get(intent.id);
              if (!entry) continue;
              const evidence = feeEvidence(intent);
              if (
                !evidence ||
                evidence.txHash !== entry.txHash ||
                evidence.blockHash !== entry.quote.blockHash ||
                intent.block !== entry.quote.blockNumber
              )
                continue;
              if (!feeQuote(intent)) {
                evidence.feeQuote = entry.quote;
                applied++;
              }
            }
            return applied;
          }, guard)
        : 0;
      return {
        next,
        total,
        saved,
        unavailable: unavailable + refreshed.size - saved,
        errors: [...errors],
      };
    } finally {
      this.pricingFees = false;
    }
  }
}
export { WalletPortfolios };
