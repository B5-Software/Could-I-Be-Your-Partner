/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs'),
  path = require('node:path') as typeof import('node:path');
const { randomUUID } = require('node:crypto') as typeof import('node:crypto');
const { parseEther, formatEther } = require('ethers') as {
  parseEther(value: string): bigint;
  formatEther(value: bigint): string;
};
interface ChainSeed {
  id: number;
  name: string;
  rpc: string;
  [key: string]: unknown;
}
interface ProbeContext {
  rpc(method: string, params: unknown[]): Promise<any>;
  block: { baseFeePerGas?: unknown; [key: string]: unknown };
  height: unknown;
}
interface MarketDataLike {
  connect(config: unknown, options: { signal: AbortSignal }): Promise<ProbeContext>;
}
const { MarketData, CHAINS, endpoint } = require('../quant/market-data') as {
  MarketData: new (fetcher: unknown, profile: (key: string) => unknown) => MarketDataLike;
  CHAINS: Record<string, ChainSeed>;
  endpoint(value: unknown): string;
};
const { validEvmChainId: validChainId } = require('../../../shared/wallet-chain') as {
  validEvmChainId(value: unknown): boolean;
};
const fail = (code: string): never => {
  throw Error(code);
};
const copy = <T>(value: T): T => structuredClone(value);
interface NormalizedNetwork {
  key: string;
  id: number;
  name: string;
  rpc: string;
  nativeSymbol: string;
  nativeDecimals: number;
  feeModel: string;
  additionalFeeNative: string;
  builtin: boolean;
  [key: string]: unknown;
}
interface NetworkProfile extends NormalizedNetwork {
  revision: number;
  archived: boolean;
  supportsType2: boolean;
  genesisHash: string | null;
}
interface ProbedNetwork extends NetworkProfile {
  block?: string;
}
interface PublicNetwork extends Omit<NetworkProfile, 'rpc'> {
  rpcOrigin: string;
  capabilities: {
    observe: boolean;
    erc20: boolean;
    signType2: boolean;
    broadcast: boolean;
    autonomous: boolean;
    permit2: boolean;
    swap: boolean;
  };
}
interface NetworkInput {
  id?: number;
  name?: string;
  nativeSymbol?: string;
  rpc?: string;
  additionalFeeNative?: string;
  nativeDecimals?: number;
  [key: string]: unknown;
}
interface NetworkHost {
  directory: string;
  disposed: boolean;
  inFlight: Map<string, { network?: unknown; controller: AbortController; [key: string]: unknown }>;
  emit(): void;
}
interface NetworkChallenge {
  id: string;
  profile: ProbedNetwork;
  expiresAt: number;
}
class WalletNetworks {
  declare wallet: NetworkHost;
  declare write: (file: string, value: unknown) => unknown;
  declare fetcher: unknown;
  declare file: string;
  declare challenges: Map<string, NetworkChallenge>;
  declare profiles: Map<string, NetworkProfile>;
  constructor(
    wallet: NetworkHost,
    write: (file: string, value: unknown) => unknown,
    fetcher: unknown,
  ) {
    this.wallet = wallet;
    this.write = write;
    this.fetcher = fetcher;
    this.file = path.join(wallet.directory, 'networks.json');
    this.challenges = new Map();
    this.profiles = new Map(
      Object.entries(CHAINS).map(([key, chain]): [string, NetworkProfile] => [
        key,
        {
          ...chain,
          key,
          builtin: true,
          revision: 1,
          nativeSymbol: 'ETH',
          nativeDecimals: 18,
          feeModel: 'op-stack',
          additionalFeeNative: '0',
          supportsType2: true,
          genesisHash: null,
          archived: false,
        },
      ]),
    );
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 131072) throw Error();
      const value = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (value.version !== 1 || !Array.isArray(value.profiles) || value.profiles.length > 18)
        throw Error();
      const seen = new Set();
      for (const profile of value.profiles) {
        const normalized = this.normalize(profile);
        if (
          profile.key !== normalized.key ||
          !Number.isSafeInteger(profile.revision) ||
          profile.revision < 1 ||
          profile.revision > 1000000000 ||
          typeof profile.archived !== 'boolean' ||
          typeof profile.supportsType2 !== 'boolean' ||
          !/^0x[\da-f]{64}$/i.test(profile.genesisHash || '') ||
          seen.has(profile.key) ||
          [...this.profiles.values()].some((p) => p.id === profile.id && p.key !== profile.key)
        )
          throw Error();
        seen.add(profile.key);
        this.profiles.set(profile.key, {
          ...normalized,
          revision: profile.revision,
          archived: profile.archived,
          supportsType2: profile.supportsType2,
          genesisHash: profile.genesisHash,
        });
      }
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'ENOENT') fail('WALLET_NETWORK_STORE_CORRUPT');
    }
  }
  normalize(input: NetworkInput | null | undefined): NormalizedNetwork {
    if (
      !input ||
      !validChainId(input.id) ||
      typeof input.name !== 'string' ||
      !input.name.trim() ||
      input.name.length > 80 ||
      /[\x00-\x1f\x7f]/.test(input.name) ||
      typeof input.nativeSymbol !== 'string' ||
      !/^[A-Za-z][A-Za-z\d]{0,11}$/.test(input.nativeSymbol) ||
      typeof input.rpc !== 'string' ||
      input.rpc.length > 2048
    )
      fail('WALLET_NETWORK_INVALID');
    const data = input!;
    let rpc!: string;
    let additionalFeeNative!: string;
    try {
      rpc = endpoint(data.rpc);
      const fee = data.additionalFeeNative ?? '0';
      if (typeof fee !== 'string' || !/^\d{1,16}(?:\.\d{1,18})?$/.test(fee)) throw Error();
      additionalFeeNative = formatEther(parseEther(fee));
    } catch {
      fail('WALLET_NETWORK_INVALID');
    }
    if (data.nativeDecimals !== undefined && data.nativeDecimals !== 18)
      fail('WALLET_NETWORK_DECIMALS');
    const known = Object.entries(CHAINS).find(([, p]) => p.id === data.id);
    if (known && data.nativeSymbol !== 'ETH') fail('WALLET_NETWORK_INVALID');
    return {
      ...(known ? known[1] : {}),
      key: known ? known[0] : 'evm-' + data.id,
      id: data.id as number,
      name: known ? known[1].name : (data.name as string).trim(),
      rpc,
      nativeSymbol: data.nativeSymbol as string,
      nativeDecimals: 18,
      feeModel: known ? 'op-stack' : 'eip1559',
      additionalFeeNative,
      builtin: !!known,
    };
  }
  profile(key: unknown, active = false): NetworkProfile {
    const profile = this.profiles.get(key as string);
    if (!profile || (active && profile.archived)) fail('WALLET_CHAIN_UNAVAILABLE');
    return copy(profile!);
  }
  has(key: unknown): boolean {
    return this.profiles.has(key as string);
  }
  byId(id: unknown, active = false): NetworkProfile {
    if (!validChainId(id)) fail('WALLET_CHAIN_UNAVAILABLE');
    const found = [...this.profiles.values()].find((p) => p.id === id);
    if (!found) fail('WALLET_CHAIN_UNAVAILABLE');
    return this.profile(found!.key, active);
  }
  assert(key: unknown, revision?: unknown): NetworkProfile {
    const profile = this.profile(key, true);
    if (revision !== undefined && profile.revision !== revision) fail('WALLET_NETWORK_CHANGED');
    return profile;
  }
  public(profile: NetworkProfile): PublicNetwork {
    const { rpc, ...safe } = copy(profile);
    return {
      ...safe,
      rpcOrigin: new URL(rpc).origin,
      capabilities: {
        observe: true,
        erc20: true,
        signType2: profile.supportsType2 && !profile.archived,
        broadcast: profile.supportsType2 && !profile.archived,
        autonomous: profile.supportsType2 && !profile.archived,
        permit2: profile.builtin,
        swap: profile.builtin,
      },
    };
  }
  list(): { items: PublicNetwork[] } {
    return { items: [...this.profiles.values()].map((p) => this.public(p)) };
  }
  async probe(
    input: NetworkInput,
    { signal }: { signal?: AbortSignal | null } = {},
  ): Promise<ProbedNetwork> {
    const normalized = this.normalize(input);
    const market = new MarketData(this.fetcher, (key: string) =>
      key === normalized.key ? normalized : null,
    );
    const context = await market.connect(
      { venue: normalized.key },
      {
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
          : AbortSignal.timeout(15000),
      },
    );
    const genesis = await context.rpc('eth_getBlockByNumber', ['0x0', false]);
    if (!/^0x[\da-f]{64}$/i.test(genesis?.hash || '') || !/^0x0$/i.test(genesis?.number || ''))
      fail('WALLET_NETWORK_INVALID');
    const existing = [...this.profiles.values()].find((p) => p.id === normalized.id);
    if (existing?.genesisHash && existing.genesisHash.toLowerCase() !== genesis.hash.toLowerCase())
      fail('WALLET_NETWORK_GENESIS');
    const supportsType2 =
      typeof context.block.baseFeePerGas === 'string' &&
      /^0x[\da-f]{1,64}$/i.test(context.block.baseFeePerGas);
    return {
      ...normalized,
      genesisHash: genesis.hash.toLowerCase(),
      supportsType2,
      archived: false,
      revision: existing?.revision ?? 0,
      block: String(context.height),
    };
  }
  persist(next: Map<string, NetworkProfile>): void {
    this.write(this.file, {
      version: 1,
      profiles: [...next.values()].filter((p) => !p.builtin || p.revision > 1),
    });
    this.profiles = next;
  }
  save(probed: ProbedNetwork): PublicNetwork {
    if (this.wallet.disposed) fail('WALLET_STOPPED');
    const old = this.profiles.get(probed.key);
    if ((old?.revision ?? 0) !== probed.revision) fail('WALLET_NETWORK_CHANGED');
    if ((old?.revision ?? 0) >= 1000000000) fail('WALLET_NETWORK_LIMIT');
    if (!old && this.profiles.size - Object.keys(CHAINS).length >= 16) fail('WALLET_NETWORK_LIMIT');
    const { block: _block, ...profile } = probed;
    profile.revision++;
    const next = new Map(this.profiles);
    next.set(profile.key, profile);
    this.persist(next);
    for (const operation of this.wallet.inFlight.values())
      if (operation.network === profile.key)
        operation.controller.abort(Error('WALLET_NETWORK_CHANGED'));
    this.wallet.emit();
    return this.public(profile);
  }
  async request(action: string, input: NetworkInput = {}): Promise<unknown> {
    if (this.wallet.disposed) fail('WALLET_STOPPED');
    if (action === 'list') return this.list();
    if (action === 'config') {
      const profile = this.profile(input.key);
      return profile;
    }
    if (action === 'probe') return this.public(await this.probe(input));
    if (action === 'challenge') {
      for (const [id, c] of this.challenges)
        if (c.expiresAt <= Date.now()) this.challenges.delete(id);
      if (this.challenges.size >= 50) fail('WALLET_NETWORK_LIMIT');
      const profile = await this.probe(input);
      if (this.wallet.disposed) fail('WALLET_STOPPED');
      const existing = this.profiles.get(profile.key);
      if (input.revision !== undefined && input.revision !== (existing?.revision ?? 0))
        fail('WALLET_NETWORK_CHANGED');
      if (!existing && this.profiles.size - Object.keys(CHAINS).length >= 16)
        fail('WALLET_NETWORK_LIMIT');
      const challenge: NetworkChallenge = {
        id: randomUUID(),
        profile,
        expiresAt: Date.now() + 120000,
      };
      this.challenges.set(challenge.id, challenge);
      return { id: challenge.id, profile: this.public(profile), expiresAt: challenge.expiresAt };
    }
    if (action === 'confirm') {
      const challenge = this.challenges.get(input.challengeId as string);
      this.challenges.delete(input.challengeId as string);
      if (
        !challenge ||
        challenge.expiresAt <= Date.now() ||
        input.confirmed !== true ||
        input.ack !== 'SAVE NETWORK'
      )
        fail('WALLET_CONFIRMATION_REQUIRED');
      return this.save(challenge!.profile);
    }
    if (action === 'archive') {
      const profile = this.profile(input.key);
      if (profile.builtin) fail('WALLET_NETWORK_BUILTIN');
      if (input.revision !== profile.revision) fail('WALLET_NETWORK_CHANGED');
      if (profile.revision >= 1000000000) fail('WALLET_NETWORK_LIMIT');
      const next = new Map(this.profiles);
      next.set(profile.key, { ...profile, archived: true, revision: profile.revision + 1 });
      this.persist(next);
      for (const operation of this.wallet.inFlight.values())
        if (operation.network === profile.key)
          operation.controller.abort(Error('WALLET_NETWORK_CHANGED'));
      this.wallet.emit();
      return this.public(this.profile(profile.key));
    }
    fail('UNKNOWN_WALLET_ACTION');
  }
}
export { WalletNetworks, validChainId };
