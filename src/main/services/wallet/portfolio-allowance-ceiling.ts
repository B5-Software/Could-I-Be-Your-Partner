/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { Interface, MaxUint256, ZeroAddress, getAddress } = require('ethers') as {
  Interface: new (abi: string[]) => {
    decodeFunctionData(name: string, data: string): unknown[];
    encodeFunctionData(name: string, args: unknown[]): string;
  };
  MaxUint256: bigint;
  ZeroAddress: string;
  getAddress(value: string): string;
};
const { boundedRpc, formatUnits } = require('../quant/market-data') as {
  boundedRpc(rpc: Rpc): Rpc;
  formatUnits(value: bigint, places: number): string;
};
const { PERMIT2 } = require('../quant/permit2') as { PERMIT2: string };

type Rpc = (method: string, params: unknown[]) => Promise<unknown>;

interface ApprovalTransaction {
  data?: string;
  value?: string;
  to?: string;
  nonce?: number;
  [key: string]: unknown;
}

interface ApprovalEffect {
  token: string;
  spender: string;
  amount: bigint;
}

interface CeilingInput {
  token?: string;
  amount?: unknown;
  [key: string]: unknown;
}

interface CeilingSnapshotTotal {
  token: string;
  decimals: number;
  [key: string]: unknown;
}

interface CeilingSnapshot {
  portfolioRevision: number;
  coverage: {
    mode: string;
    window?: { toBlock?: string; [key: string]: unknown } | null;
    scanIncomplete?: boolean;
    unreadablePairs?: boolean;
    unknownBalances?: boolean;
    tokens: string[];
    memberIds: string[];
    [key: string]: unknown;
  };
  block: string;
  blockHash: string;
  totals: CeilingSnapshotTotal[];
  reportId: string;
  [key: string]: unknown;
}

interface CeilingCurrent {
  revision: number;
  portfolio: { chainId: number; [key: string]: unknown };
  [key: string]: unknown;
}

interface CeilingConfiguredToken {
  address: string;
  spenders?: string[];
  [key: string]: unknown;
}

interface CeilingConnection {
  rpc: Rpc;
  height: bigint;
  timestamp: bigint;
  block: { hash: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface CeilingGuard {
  id: string;
  revision: number;
  rule: { token: string; atoms: string; decimals: number; [key: string]: unknown };
  members: Array<{ walletId: string; address: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

interface CeilingAnchor {
  coverage: { tokens: string[]; memberIds: string[]; [key: string]: unknown };
  block: string;
  blockHash: string;
  rows: Array<{
    token: string;
    protocol: string;
    walletId: string;
    spender: string;
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

interface CeilingIntent {
  id: string;
  chainId: number;
  walletId: string;
  address: string;
  transaction?: ApprovalTransaction | null;
  nativeSignatureAbsent?: boolean;
  status?: string;
  nativeSigning?: boolean;
  submissionMayHaveOccurred?: boolean;
  [key: string]: unknown;
}

interface CeilingWallet {
  market: {
    connect(config: unknown, options: { signal: AbortSignal }): Promise<CeilingConnection>;
    discoverTokenApprovals(
      config: unknown,
      query: Record<string, unknown>,
      options: { signal: AbortSignal; connection: unknown },
    ): Promise<{
      nextOffset: number | null;
      items: Array<{ spender: string; [key: string]: unknown }>;
      [key: string]: unknown;
    }>;
    tokenAllowance(
      config: unknown,
      query: Record<string, unknown>,
      options: { signal: AbortSignal; connection: unknown },
    ): Promise<{ amountAtomic: string; [key: string]: unknown }>;
  };
  portfolios: {
    get(id: string): Promise<{
      revision: number;
      portfolio: {
        limits: {
          tokens?: CeilingConfiguredToken[];
          period?: { tokens?: CeilingConfiguredToken[]; [key: string]: unknown };
          [key: string]: unknown;
        };
        [key: string]: unknown;
      };
      [key: string]: unknown;
    }>;
  };
}

interface PairEntry {
  walletId: string;
  spender: string;
  outstanding: bigint;
}

const abi = new Interface(['function approve(address spender,uint256 amount) returns(bool)']);
const pending = new Set([
  'signing',
  'signing-unknown',
  'submit-unknown',
  'submitted',
  'included',
  'safe',
  'reorged',
]);
const max = (a: bigint, b: bigint): bigint => (a > b ? a : b);
const capped = (amount: bigint): bigint => (amount > MaxUint256 ? MaxUint256 : amount);
const fail: (kind: string) => never = (kind) => {
  throw Error('WALLET_PORTFOLIO_ALLOWANCE_' + kind);
};

function approval(transaction: ApprovalTransaction | null | undefined): ApprovalEffect | null {
  if (
    !transaction?.data?.startsWith('0x095ea7b3') ||
    transaction.data!.length !== 138 ||
    BigInt(transaction.value as string) !== 0n
  )
    return null;
  try {
    const [spender, amount] = abi.decodeFunctionData('approve', transaction.data!) as [
      string,
      bigint,
    ];
    if (abi.encodeFunctionData('approve', [spender, amount]) !== transaction.data!.toLowerCase())
      return null;
    return { token: getAddress(transaction.to as string), spender, amount };
  } catch {
    return null;
  }
}

function ceilingFromSnapshot(
  input: unknown,
  snapshot: CeilingSnapshot,
  current: CeilingCurrent,
): { token: string; atoms: string; decimals: number; baselineReportId: string } | null {
  if (input === null) return null;
  const value = input as CeilingInput | null | undefined;
  if (
    !value ||
    ![8453, 84532].includes(current.portfolio.chainId) ||
    snapshot.portfolioRevision !== current.revision ||
    snapshot.coverage.mode !== 'recent' ||
    snapshot.coverage.window?.toBlock !== snapshot.block ||
    snapshot.coverage.scanIncomplete ||
    snapshot.coverage.unreadablePairs ||
    snapshot.coverage.unknownBalances
  )
    fail('BASELINE');
  let token: string;
  try {
    token = getAddress(value.token as string);
  } catch {
    fail('INVALID');
  }
  const asset = snapshot.totals.find((row) => row.token === token);
  const amount = value.amount;
  if (
    token === ZeroAddress ||
    !asset ||
    !Number.isInteger(asset.decimals) ||
    typeof amount !== 'string' ||
    !/^\d{1,78}(?:\.\d{1,255})?$/.test(amount)
  )
    fail('INVALID');
  const [whole, fraction = ''] = (amount as string).split('.');
  const precise = fraction.replace(/0+$/, '');
  if (precise.length > asset!.decimals) fail('INVALID');
  const atoms = BigInt(whole + precise.padEnd(asset!.decimals, '0'));
  if (atoms >= MaxUint256) fail('INVALID');
  return {
    token,
    atoms: String(atoms),
    decimals: asset!.decimals,
    baselineReportId: snapshot.reportId,
  };
}

async function assessCeiling(
  wallet: CeilingWallet,
  config: unknown,
  guard: CeilingGuard,
  anchor: CeilingAnchor,
  intent: CeilingIntent,
  change: { spender: string; amount: bigint; [key: string]: unknown },
  intents: CeilingIntent[],
  requestSignal: AbortSignal,
) {
  const { rule, members } = guard;
  const token = getAddress(rule.token);
  const memberIds = members.map(({ walletId }) => walletId).sort();
  if (
    !anchor.coverage.tokens.includes(token) ||
    JSON.stringify(anchor.coverage.memberIds) !== JSON.stringify(memberIds)
  )
    fail('BASELINE');
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(30000)]);
  const connected = await wallet.market.connect(config, { signal });
  const rpc = boundedRpc(connected.rpc);
  const connection: CeilingConnection = { ...connected, rpc };
  const anchorHeight = BigInt(anchor.block);
  const remaining = connection.height - anchorHeight;
  const recent = (): boolean =>
    Math.abs(Date.now() - Number(connection.timestamp) * 1000) <= 120000;
  if (!recent()) fail('UNAVAILABLE');
  if (remaining < 0n || remaining > 2000n) fail('STALE');
  const canonical = async (height: bigint, hash: string): Promise<void> => {
    const block = (await rpc('eth_getBlockByNumber', ['0x' + height.toString(16), false])) as
      { hash?: string } | null | undefined;
    if (block?.hash !== hash) fail('UNAVAILABLE');
  };
  await canonical(anchorHeight, anchor.blockHash);
  const addresses = new Map<string, string>(
    members.map(({ walletId, address }): [string, string] => [walletId, getAddress(address)]),
  );
  if (addresses.get(intent.walletId) !== getAddress(intent.address)) fail('UNAVAILABLE');
  const pairs = new Map<string, PairEntry>();
  const put = (walletId: string, value: string): PairEntry => {
    const spender = getAddress(value);
    if (spender === ZeroAddress || !addresses.has(walletId)) fail('UNAVAILABLE');
    const key = `${walletId}:${spender}`;
    const previous = pairs.get(key);
    if (previous) return previous;
    if (pairs.size >= 256) fail('UNAVAILABLE');
    const entry = { walletId, spender, outstanding: 0n };
    pairs.set(key, entry);
    return entry;
  };
  for (const row of anchor.rows)
    if (row.token === token && row.protocol === 'erc20') put(row.walletId, row.spender);
  const current = await wallet.portfolios.get(guard.id);
  if (current.revision !== guard.revision) fail('UNAVAILABLE');
  const configured = [
    ...(current.portfolio.limits.tokens ?? []),
    ...(current.portfolio.limits.period?.tokens ?? []),
  ];
  for (const { walletId } of members) {
    put(walletId, PERMIT2);
    for (const entry of configured)
      if (getAddress(entry.address) === token)
        for (const spender of entry.spenders ?? []) put(walletId, spender);
  }
  if (remaining) {
    const found = await Promise.all(
      members.map(({ walletId, address }) =>
        wallet.market
          .discoverTokenApprovals(
            config,
            {
              address,
              token,
              blocks: Number(remaining),
              endBlock: String(connection.height),
              anchorHash: connection.block.hash,
              limit: 50,
            },
            { signal, connection },
          )
          .then((result) => ({ walletId, result })),
      ),
    );
    for (const { walletId, result } of found) {
      if (result.nextOffset !== null) fail('UNAVAILABLE');
      for (const row of result.items) put(walletId, row.spender);
    }
  }
  const unresolved = intents.flatMap((other) => {
    if (
      other.id === intent.id ||
      other.chainId !== intent.chainId ||
      !addresses.has(other.walletId) ||
      other.nativeSignatureAbsent === true ||
      (!pending.has(other.status as string) &&
        !(other.nativeSigning && other.submissionMayHaveOccurred !== false))
    )
      return [];
    const effect = approval(other.transaction);
    return effect?.token === token && effect.amount ? [{ other, effect }] : [];
  });
  const tag = { blockHash: connection.block.hash, requireCanonical: true };
  const nonces = new Map<string, bigint>(
    await Promise.all(
      [...new Set(unresolved.map(({ other }) => other.walletId))].map(async (walletId) => {
        const nonce = (await rpc('eth_getTransactionCount', [
          addresses.get(walletId),
          tag,
        ])) as string;
        if (!/^0x[\da-f]+$/i.test(nonce || '')) fail('UNAVAILABLE');
        return [walletId, BigInt(nonce)] as [string, bigint];
      }),
    ),
  );
  for (const { other, effect } of unresolved) {
    if (!Number.isSafeInteger(other.transaction!.nonce) || (other.transaction!.nonce as number) < 0)
      fail('UNAVAILABLE');
    if (BigInt(other.transaction!.nonce as number) < nonces.get(other.walletId)!) continue;
    const row = put(other.walletId, effect.spender);
    row.outstanding = max(row.outstanding, effect.amount);
  }
  const target = put(intent.walletId, change.spender);
  const positions = await Promise.all(
    [...pairs.values()].map(async (row) => {
      const read = await wallet.market.tokenAllowance(
        config,
        { token, spender: row.spender, address: addresses.get(row.walletId) },
        { signal, connection },
      );
      return { row, granted: BigInt(read.amountAtomic) };
    }),
  );
  await canonical(anchorHeight, anchor.blockHash);
  await canonical(connection.height, connection.block.hash);
  signal.throwIfAborted();
  if (!recent()) fail('UNAVAILABLE');
  let previousPairAtoms = 0n,
    before = 0n,
    projected = 0n;
  for (const { row, granted } of positions) {
    before += max(granted, row.outstanding);
    projected += max(row === target ? change.amount : granted, row.outstanding);
    if (row === target) previousPairAtoms = granted;
  }
  const allowed = change.amount <= previousPairAtoms || projected <= BigInt(rule.atoms);
  return {
    portfolioId: guard.id,
    revision: guard.revision,
    token,
    status: allowed ? 'satisfied' : 'exceeded',
    checkedAt: Date.now(),
    block: String(connection.height),
    blockHash: connection.block.hash,
    previousPairAtoms: String(previousPairAtoms),
    projectedAtoms: String(capped(projected)),
    before: formatUnits(capped(before), rule.decimals),
    projected: formatUnits(capped(projected), rule.decimals),
    ceiling: formatUnits(BigInt(rule.atoms), rule.decimals),
  };
}

export { approval, ceilingFromSnapshot, assessCeiling };
