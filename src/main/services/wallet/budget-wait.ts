/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface WaitScopeNode {
  chains: number[];
  walletIds: string[];
  [key: string]: unknown;
}
interface WaitScopeContext {
  nodes: WaitScopeNode[];
  [key: string]: unknown;
}
interface WaitSnapshot {
  locallyBlocked?: boolean;
  ready?: boolean;
  reason?: string | null;
  revision: number;
  period?: {
    identity: { id: string };
    originMs: number;
    startMs: number;
    endMs: number;
    clockRollback?: boolean;
    [key: string]: unknown;
  } | null;
  signatureRate?: {
    status?: string;
    nextEligibleAt?: number;
    [key: string]: unknown;
  } | null;
  portfolio: {
    chainId: number;
    expiresAt?: number | null;
    members: Array<{ walletId: string; [key: string]: unknown }>;
    [key: string]: unknown;
  };
  state?: string;
  revoked?: boolean;
  expiresAt?: number | null;
  [key: string]: any;
}
interface WaitPortfolioSnapshot {
  state?: string;
  revision: number;
  portfolio: {
    chainId: number;
    expiresAt?: number | null;
    members: Array<{ walletId: string; [key: string]: unknown }>;
    [key: string]: unknown;
  };
  [key: string]: any;
}
interface WaitWallet {
  disposed: boolean;
  budgetEpoch: number;
  budgetWake: Set<() => void>;
  emergency: { assert(): unknown };
  agentScopes: {
    agentRequest(context: WaitScopeContext, chainId: number, input: unknown): Promise<WaitSnapshot>;
  };
  portfolios: {
    get(id: unknown): Promise<WaitPortfolioSnapshot>;
    fences: Set<string>;
  };
  wallet(id: unknown): { policy: { mode?: string } };
  request(action: string, input: unknown): Promise<WaitSnapshot | null>;
}
interface WaitInput {
  kind?: string;
  maxWaitMs?: number;
  chainId?: number;
  id?: string;
  [key: string]: unknown;
}
// Waiting never signs or starts a plan. The caller rechecks all authority afterwards.
async function waitPeriod(
  wallet: WaitWallet,
  context: WaitScopeContext,
  input: WaitInput,
  signal?: AbortSignal | null,
): Promise<Record<string, unknown>> {
  const { validateContext } = require('./agent-scopes');
  validateContext(context);
  const kind = input.kind ?? 'scope',
    maxWaitMs = input.maxWaitMs ?? 86400000;
  const rate = kind === 'portfolio-rate';
  if (
    !['scope', 'portfolio', 'portfolio-rate', 'wallet'].includes(kind) ||
    !Number.isSafeInteger(maxWaitMs) ||
    maxWaitMs < 1 ||
    maxWaitMs > 86400000
  )
    throw Error('WALLET_PERIOD_INVALID');
  const read = async (): Promise<WaitSnapshot> => {
    if (wallet.disposed) throw Error('WALLET_STOPPED');
    wallet.emergency.assert();
    signal?.throwIfAborted();
    let snapshot: WaitSnapshot;
    if (kind === 'scope') {
      snapshot = await wallet.agentScopes.agentRequest(context, input.chainId as number, {
        action: input.id ? 'get' : 'status',
        scopeId: input.id,
      });
      if (snapshot.locallyBlocked) throw Error('WALLET_AGENT_SCOPE_FENCED');
      if (!snapshot.ready) throw Error(snapshot.reason || 'WALLET_AGENT_SCOPE_PAUSED');
    } else if (kind === 'portfolio' || rate) {
      snapshot = await wallet.portfolios.get(input.id);
      if (
        !context.nodes.every((n) => n.chains.includes(snapshot.portfolio.chainId)) ||
        !snapshot.portfolio.members.some((m) =>
          context.nodes.every((n) => !n.walletIds.length || n.walletIds.includes(m.walletId)),
        )
      )
        throw Error('WALLET_AGENT_SCOPE_FORBIDDEN');
      if (snapshot.portfolio.members.some((m) => wallet.portfolios.fences.has(m.walletId)))
        throw Error('WALLET_AUTHORIZATION_PENDING');
      if (snapshot.state !== 'active') throw Error('WALLET_PORTFOLIO_PAUSED');
      if (snapshot.portfolio.expiresAt && snapshot.portfolio.expiresAt <= Date.now())
        throw Error('WALLET_PORTFOLIO_EXPIRED');
    } else {
      if (
        !context.nodes.every((n) => !n.walletIds.length || n.walletIds.includes(input.id as string))
      )
        throw Error('WALLET_AGENT_SCOPE_FORBIDDEN');
      const w = wallet.wallet(input.id);
      if (w.policy.mode !== 'autonomous') throw Error('WALLET_NATIVE_AUTH_REQUIRED');
      snapshot = (await wallet.request('policy.usage', { id: input.id })) as WaitSnapshot;
      if (!snapshot || snapshot.revoked || (snapshot.expiresAt && snapshot.expiresAt <= Date.now()))
        throw Error('WALLET_NATIVE_AUTH_REQUIRED');
    }
    if (rate) {
      if (snapshot.signatureRate?.status === 'clock-rollback')
        throw Error('WALLET_PORTFOLIO_RATE_CLOCK_ROLLBACK');
    } else {
      if (!snapshot.period) throw Error('WALLET_PERIOD_REQUIRED');
      if (snapshot.period.clockRollback) throw Error('WALLET_PERIOD_CLOCK_ROLLBACK');
    }
    if (wallet.disposed) throw Error('WALLET_STOPPED');
    wallet.emergency.assert();
    signal?.throwIfAborted();
    return snapshot;
  };
  let observed = wallet.budgetEpoch,
    snapshot = await read();
  const original = snapshot.period!,
    revision = snapshot.revision,
    deadline = performance.now() + maxWaitMs;
  if (rate && !snapshot.signatureRate) throw Error('WALLET_PORTFOLIO_RATE_REQUIRED');
  if (rate && snapshot.signatureRate!.status === 'ready')
    return { ready: true, changed: false, signatureRate: snapshot.signatureRate };
  while (performance.now() < deadline) {
    if (wallet.budgetWake.size >= 64) throw Error('WALLET_NATIVE_AUTH_LIMIT');
    await new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const clean = () => {
        clearTimeout(timer);
        wallet.budgetWake.delete(wake);
        signal?.removeEventListener('abort', aborted);
      };
      const wake = () => {
          clean();
          resolve();
        },
        aborted = () => {
          clean();
          reject(signal!.reason || Error('WALLET_OPERATION_CANCELLED'));
        };
      wallet.budgetWake.add(wake);
      signal?.addEventListener('abort', aborted, { once: true });
      timer = setTimeout(
        wake,
        Math.max(
          1,
          Math.min(
            60000,
            deadline - performance.now(),
            (rate ? snapshot.signatureRate!.nextEligibleAt! : snapshot.period!.endMs) -
              Date.now() +
              10,
          ),
        ),
      );
      if (signal?.aborted) aborted();
      else if (wallet.budgetEpoch !== observed) wake();
    });
    observed = wallet.budgetEpoch;
    snapshot = await read();
    if (rate) {
      const signatureRate = snapshot.signatureRate;
      if (snapshot.revision !== revision || !signatureRate)
        return { ready: false, changed: true, signatureRate };
      if (signatureRate.status === 'ready') return { ready: true, changed: false, signatureRate };
      continue;
    }
    const current = snapshot.period!;
    if (
      current.identity.id !== original.identity.id ||
      snapshot.revision !== revision ||
      current.originMs !== original.originMs
    )
      return { reset: false, changed: true, period: current };
    if (current.startMs > original.startMs) return { reset: true, changed: false, period: current };
  }
  return rate
    ? { ready: false, timedOut: true, signatureRate: snapshot.signatureRate }
    : { reset: false, timedOut: true, period: snapshot.period };
}
export { waitPeriod };
