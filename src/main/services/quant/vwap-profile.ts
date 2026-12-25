/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { createHash } = require('node:crypto') as typeof import('node:crypto');
const { setTimeout: delay } = require('node:timers/promises') as {
  setTimeout: (ms: number, value?: undefined, options?: { signal?: AbortSignal }) => Promise<void>;
};
interface VwapInterface {
  getEvent(name: string): { topicHash: string };
  decodeEventLog(
    name: string,
    data: string,
    topics: string[],
  ): { amount0: bigint; amount1: bigint; [key: string]: unknown };
}
const { Interface } = require('ethers') as {
  Interface: new (abi: string[]) => VwapInterface;
};
const { CHAINS } = require('./market-data') as {
  CHAINS: Record<string, ChainInfo>;
};

const periods = 3;
// Six hours at Base's 200 ms cadence, with room for the search boundary.
const scanBlocks = 120000;
const chunkBlocks = 1000;
const maxLogs = 10000;
const rangeErrors = new Set(['MARKET_HTTP_413', 'BASE_RPC_ERROR_-32005']);
const swap = new Interface([
  'event Swap(address indexed sender,address indexed recipient,int256 amount0,int256 amount1,uint160 sqrtPriceX96,uint128 liquidity,int24 tick)',
]);
const topic = swap.getEvent('Swap').topicHash;
const hashPattern = /^0x[0-9a-f]{64}$/i;
const profilePattern = /^[0-9a-f]{64}$/;
const atomsPattern = /^(?:0|[1-9]\d{0,38})$/;
const digest = (value: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(value) as string)
    .digest('hex');
const hex = (number: number): string => '0x' + number.toString(16);

interface ChainInfo {
  id: number;
  weth: string;
  usdc: string;
  [key: string]: unknown;
}
interface MarketConfig {
  venue: string;
  rpcUrl?: string;
  poolFee: number;
  pool?: unknown;
  [key: string]: unknown;
}
type Rpc = (method: string, params: unknown[]) => Promise<unknown>;
interface MarketDataLike {
  rpc(
    venue: string,
    rpcUrl: string | undefined,
    method: string,
    params: unknown[],
    options: { signal: AbortSignal },
  ): Promise<unknown>;
  basePool(
    config: MarketConfig,
    chain: ChainInfo,
    call: (to: string, data: string) => Promise<unknown>,
  ): Promise<{ pool: string; token0: string }>;
}
interface Header {
  number: number;
  hash: string;
  time: number;
  baseFeePerGas?: unknown;
  gasLimit?: unknown;
}
interface LogEntry {
  log: { data: string; topics: string[]; transactionHash?: unknown };
  logIndex: number;
}
interface ScanBlockInternal {
  number: number;
  hash: string;
  time: number | undefined;
  logs: LogEntry[];
}
interface ScanBlock {
  number: number;
  hash: string;
  time: number;
  logs: LogEntry[];
}
interface SwapLog {
  amount0: bigint;
  amount1: bigint;
  logIndex: number;
  transactionHash: unknown;
}

async function blockAtOrAfter(
  header: (tag: string) => Promise<Header>,
  low: Header,
  high: Header,
  time: number,
): Promise<Header | null> {
  if (low.time >= time) return low;
  if (high.time < time) return null;
  while (high.number - low.number > 1) {
    const middle = await header(hex(Math.floor((low.number + high.number) / 2)));
    if (middle.time < low.time || middle.time > high.time) throw Error('EXECUTION_PROFILE_HISTORY');
    if (middle.time < time) low = middle;
    else high = middle;
  }
  return high;
}
function quantity(value: unknown): number {
  if (typeof value !== 'string' || !/^0x(?:0|[1-9a-f][\da-f]{0,13})$/i.test(value))
    throw Error('EXECUTION_PROFILE_HISTORY');
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw Error('EXECUTION_PROFILE_HISTORY');
  return parsed;
}
function hash(value: unknown): string {
  if (typeof value !== 'string' || !hashPattern.test(value))
    throw Error('EXECUTION_PROFILE_HISTORY');
  return value.toLowerCase();
}
function shape(slices: number, intervalMs: number): void {
  if (
    !Number.isInteger(slices) ||
    slices < 2 ||
    slices > 96 ||
    !Number.isInteger(intervalMs) ||
    intervalMs < 1000 ||
    intervalMs % 1000 !== 0 ||
    slices * intervalMs > 7200000
  )
    throw Error('EXECUTION_PROFILE_INVALID');
}

async function historySource(
  market: MarketDataLike,
  config: MarketConfig,
  externalSignal?: AbortSignal,
): Promise<{
  chain: ChainInfo;
  rpc: Rpc;
  header: (tag: string, includeFees?: boolean) => Promise<Header>;
  finalized: Header;
}> {
  const chain = CHAINS[config.venue];
  const timeout = AbortSignal.timeout(45000);
  const signal = externalSignal ? AbortSignal.any([timeout, externalSignal]) : timeout;
  async function rpc(method: string, params: unknown[]): Promise<unknown> {
    for (const backoff of [400, 1200]) {
      try {
        return await market.rpc(config.venue, config.rpcUrl, method, params, { signal });
      } catch (error) {
        if ((error as { message?: string }).message !== 'MARKET_HTTP_429') throw error;
        await delay(backoff, undefined, { signal });
      }
    }
    try {
      return await market.rpc(config.venue, config.rpcUrl, method, params, { signal });
    } catch (error) {
      if ((error as { message?: string }).message === 'MARKET_HTTP_429')
        throw Error('EXECUTION_PROFILE_RATE_LIMIT');
      throw error;
    }
  }
  if (quantity(await rpc('eth_chainId', [])) !== chain.id) throw Error('CHAIN_ID_MISMATCH');

  async function header(tag: string, includeFees = false): Promise<Header> {
    const block = (await rpc('eth_getBlockByNumber', [tag, false])) as {
      number?: unknown;
      hash?: unknown;
      timestamp?: unknown;
      baseFeePerGas?: unknown;
      gasLimit?: unknown;
    } | null;
    const number = quantity(block?.number);
    if (tag !== 'finalized' && hex(number) !== tag) throw Error('EXECUTION_PROFILE_HISTORY');
    return {
      number,
      hash: hash(block!.hash),
      time: quantity(block!.timestamp),
      ...(includeFees && { baseFeePerGas: block!.baseFeePerGas, gasLimit: block!.gasLimit }),
    };
  }
  const finalized = await header('finalized');
  return { chain, rpc, header, finalized };
}

async function capture(
  market: MarketDataLike,
  config: MarketConfig,
  owner: string,
  slices: number,
  intervalMs: number,
  externalSignal?: AbortSignal,
) {
  shape(slices, intervalMs);
  const {
    chain,
    rpc,
    header,
    finalized: end,
  } = await historySource(market, config, externalSignal);
  const now = Math.floor(Date.now() / 1000);
  if (end.time > now + 120 || end.time < now - 7200) throw Error('EXECUTION_PROFILE_HISTORY');
  const call = (to: string, data: string): Promise<unknown> =>
    rpc('eth_call', [{ to, data }, hex(end.number)]);
  const { pool, token0 } = await market.basePool(config, chain, call);
  const interval = intervalMs / 1000;
  const duration = slices * interval;
  const startTime = end.time + 1 - periods * duration;
  const low = await header(hex(Math.max(0, end.number - scanBlocks + 1)));
  if (low.time > startTime || (low.time === startTime && low.number !== 0))
    throw Error('EXECUTION_PROFILE_HISTORY');
  const first = await blockAtOrAfter(header, low, end, startTime);

  const volumes = Array(slices).fill(0n) as bigint[];
  let swapCount = 0;
  let total = 0n;
  await scanSwaps(rpc, header, pool, first!, end, (block, log) => {
    const slot = Math.floor(((block.time - startTime) % duration) / interval);
    const weth = token0 === chain.weth ? log.amount0 : log.amount1;
    if (weth === 0n) return;
    const amount = weth < 0n ? -weth : weth;
    volumes[slot] += amount;
    total += amount;
    swapCount++;
  });
  if (total === 0n) throw Error('EXECUTION_PROFILE_EMPTY');
  if (total >= 2n ** 128n) throw Error('EXECUTION_PROFILE_LIMIT');
  return {
    version: 1,
    owner,
    configHash: digest(config),
    chainId: chain.id,
    fee: config.poolFee,
    pool,
    slices,
    intervalMs,
    periods,
    startTime,
    endTime: end.time + 1,
    firstBlock: first!.number,
    firstBlockHash: first!.hash,
    finalizedBlock: end.number,
    finalizedBlockHash: end.hash,
    swapCount,
    wethVolumeAtoms: volumes.map(String),
  };
}

async function scanSwaps(
  rpc: Rpc,
  header: (tag: string, includeFees?: boolean) => Promise<Header>,
  pool: string,
  first: Header,
  end: Header,
  consume: (block: ScanBlock, log: SwapLog) => void,
): Promise<void> {
  if (end.number < first.number || end.number - first.number >= scanBlocks)
    throw Error('EXECUTION_PROFILE_LIMIT');
  let logCount = 0;
  let previousTime = first.time;
  let chunk = chunkBlocks;
  let requests = 0;
  for (let from = first.number; from <= end.number;) {
    if (++requests > 256) throw Error('EXECUTION_PROFILE_LIMIT');
    const to = Math.min(end.number, from + chunk - 1);
    let logs: unknown;
    try {
      logs = await rpc('eth_getLogs', [
        { address: pool, fromBlock: hex(from), toBlock: hex(to), topics: [topic] },
      ]);
    } catch (error) {
      if (from === to || !rangeErrors.has((error as { message?: unknown }).message as string))
        throw error;
      chunk = Math.floor((to - from + 1) / 2);
      continue;
    }
    if (!Array.isArray(logs)) throw Error('EXECUTION_PROFILE_HISTORY');
    logCount += logs.length;
    if (logCount > maxLogs) throw Error('EXECUTION_PROFILE_LIMIT');
    const groups = new Map<number, ScanBlockInternal>();
    const positions = new Set<string>();
    for (const log of logs) {
      const number = quantity(log?.blockNumber);
      const logIndex = quantity(log.logIndex);
      const position = number + ':' + logIndex;
      if (
        log.removed ||
        typeof log.address !== 'string' ||
        log.address.toLowerCase() !== pool ||
        !Array.isArray(log.topics) ||
        log.topics.length !== 3 ||
        !log.topics.every(
          (value: unknown) => typeof value === 'string' && hashPattern.test(value),
        ) ||
        log.topics[0].toLowerCase() !== topic ||
        typeof log.data !== 'string' ||
        !/^0x[\da-f]{320}$/i.test(log.data) ||
        number < from ||
        number > to ||
        positions.has(position)
      )
        throw Error('EXECUTION_PROFILE_HISTORY');
      positions.add(position);
      const blockHash = hash(log.blockHash);
      const time = log.blockTimestamp === undefined ? undefined : quantity(log.blockTimestamp);
      const group = groups.get(number);
      if (group) {
        if (
          group.hash !== blockHash ||
          (time !== undefined && group.time !== undefined && time !== group.time)
        )
          throw Error('EXECUTION_PROFILE_CHANGED');
        group.time ??= time;
        group.logs.push({ log, logIndex });
      } else {
        groups.set(number, { number, hash: blockHash, time, logs: [{ log, logIndex }] });
      }
    }
    const blocks = [...groups.values()].sort((a, b) => a.number - b.number);
    // Check the populated edges of each response, and look up headers for logs
    // from providers that omit Base's blockTimestamp extension.
    const verify = blocks.filter(
      (block, index) => block.time === undefined || index === 0 || index === blocks.length - 1,
    );
    for (let offset = 0; offset < verify.length; offset += 4) {
      await Promise.all(
        verify.slice(offset, offset + 4).map(async (block) => {
          const canonical = await header(hex(block.number));
          if (
            canonical.hash !== block.hash ||
            (block.time !== undefined && block.time !== canonical.time)
          )
            throw Error('EXECUTION_PROFILE_CHANGED');
          block.time = canonical.time;
        }),
      );
    }
    for (const block of blocks) {
      if (block.time! < previousTime || block.time! > end.time)
        throw Error('EXECUTION_PROFILE_HISTORY');
      previousTime = block.time!;
      block.logs.sort((a, b) => a.logIndex - b.logIndex);
      for (const { log, logIndex } of block.logs) {
        const { amount0, amount1 } = swap.decodeEventLog('Swap', log.data, log.topics);
        consume(block as ScanBlock, {
          amount0,
          amount1,
          logIndex,
          transactionHash: log.transactionHash,
        });
      }
    }
    from = to + 1;
  }
  if ((await header(hex(end.number))).hash !== end.hash) throw Error('EXECUTION_PROFILE_CHANGED');
}

const file = (directory: string, id: string): string =>
  path.join(directory, 'execution-profiles', id + '.json');
function archive<T extends object>(
  directory: string,
  profile: T,
  writeAtomic: (file: string, value: unknown) => void,
): T & { id: string } {
  const id = digest(profile);
  writeAtomic(file(directory, id), profile);
  return { id, ...profile };
}
function load(
  directory: string,
  id: unknown,
  owner: unknown,
): { id: string; [key: string]: unknown } {
  if (typeof id !== 'string' || !profilePattern.test(id)) throw Error('EXECUTION_PROFILE_REQUIRED');
  const source = file(directory, id);
  let profile: Record<string, unknown> | undefined;
  try {
    const stat = fs.lstatSync(source);
    if (!stat.isFile() || stat.size > 16384) throw Error();
    profile = JSON.parse(fs.readFileSync(source, 'utf8'));
  } catch {
    throw Error('EXECUTION_PROFILE_REQUIRED');
  }
  if (!profile || profile.owner !== owner || profile.version !== 1 || digest(profile) !== id)
    throw Error('EXECUTION_PROFILE_REQUIRED');
  return { id, ...profile };
}
interface AllocationPlan {
  slices: number;
  total_input_atoms: string;
  vwap?: { profile_id?: string; weth_volume_atoms?: unknown } | null;
  [key: string]: unknown;
}
interface AllocationCommand {
  ordinal: number;
  input_atoms: string;
  [key: string]: unknown;
}
function assertAllocation(plan: AllocationPlan, command: AllocationCommand): void {
  const volumes = plan.vwap?.weth_volume_atoms;
  if (
    !profilePattern.test(plan.vwap?.profile_id || '') ||
    !Array.isArray(volumes) ||
    volumes.length !== plan.slices ||
    !volumes.every((v: unknown) => typeof v === 'string' && atomsPattern.test(v)) ||
    !atomsPattern.test(plan.total_input_atoms) ||
    !atomsPattern.test(command.input_atoms)
  )
    throw Error('EXECUTION_PROFILE_INVALID');
  let sum = 0n;
  let through = 0n;
  for (const [slot, text] of volumes.entries()) {
    const weight = BigInt(text);
    sum += weight;
    if (slot < command.ordinal) through += weight;
  }
  if (sum === 0n || sum >= 2n ** 128n) throw Error('EXECUTION_PROFILE_INVALID');
  const total = BigInt(plan.total_input_atoms);
  const before = through - BigInt(volumes[command.ordinal - 1]);
  const input = (total * through) / sum - (total * before) / sum;
  if (input <= 0n || command.input_atoms !== String(input))
    throw Error('EXECUTION_PROFILE_INVALID');
}
export = {
  capture,
  archive,
  load,
  assertAllocation,
  historySource,
  scanSwaps,
  blockAtOrAfter,
  scanBlocks,
};
