/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface DrandBeaconInput {
  round?: number;
  signature?: string;
  randomness?: string;
}

interface Bls12_381 {
  G1: {
    ProjectivePoint: {
      fromHex(hex: Buffer | string): unknown;
      BASE: unknown;
    };
    hashToCurve(message: Uint8Array, options: { DST: string }): unknown;
  };
  G2: {
    ProjectivePoint: {
      fromHex(hex: Buffer | string): unknown;
      BASE: unknown;
    };
  };
  fields: {
    Fp12: {
      eql(left: unknown, right: unknown): boolean;
    };
  };
  pairing(left: unknown, right: unknown): unknown;
}

interface EntropyPool {
  id: string;
  name: string;
  drand: boolean;
  hardware: boolean;
  devices: string[];
}

interface EntropyPoolInput {
  id?: unknown;
  name?: unknown;
  drand?: unknown;
  hardware?: unknown;
  devices?: unknown;
  device?: unknown;
}

interface EntropySettings {
  pools?: unknown;
  activePoolId?: unknown;
  [key: string]: unknown;
}

interface EntropyAppSettings {
  entropy?: EntropySettings;
  [key: string]: unknown;
}

interface HardwareEntropyResult {
  cardIndex: number;
  isReversed?: unknown;
  [key: string]: unknown;
}

interface EntropySource {
  kind: string;
  status: string;
  device?: string;
  round?: unknown;
}

interface EntropyReport {
  id: string;
  time: number;
  sources: EntropySource[];
}

interface DiagnosticsEntry {
  signature: string;
  time: number;
  running: boolean;
  result?: Promise<EntropyReport>;
}

type Fetcher = (
  url: string,
  options: { redirect: 'error'; signal: AbortSignal },
) => Promise<Response>;

interface EntropyPoolsOptions {
  getSettings: () => EntropyAppSettings | null | undefined;
  fetcher?: Fetcher;
  hardware: (settings: unknown) => Promise<HardwareEntropyResult> | HardwareEntropyResult;
  device?: (device: unknown) => Promise<{ bytes: Buffer }>;
}

const { createHash, createHmac, randomBytes } =
  require('node:crypto') as typeof import('node:crypto');
const { execFile } = require('node:child_process') as typeof import('node:child_process');
const { realpath, stat } = require('node:fs/promises') as typeof import('node:fs/promises');
const { promisify } = require('node:util') as typeof import('node:util');
const execute = promisify(execFile) as (
  file: string,
  args: string[],
  options: { encoding: 'buffer'; timeout: number; maxBuffer: number; windowsHide: boolean },
) => Promise<{ stdout: Buffer }>;
const DEVICE_PATH = /^\/dev\/[a-z\d/_-]{1,160}$/i;
const QUICKNET = {
  chain: '52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971',
  key: '83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a',
  genesis: 1692803367,
  period: 3,
};
const sha256 = (value: Buffer | string): Buffer => createHash('sha256').update(value).digest();
const number = (value: number | bigint): Buffer => {
  const output = Buffer.alloc(8);
  output.writeBigUInt64BE(BigInt(value));
  return output;
};

function verifyBeacon(
  value: DrandBeaconInput | null | undefined,
  now: number,
): { bytes: Buffer; round: number } {
  if (
    !Number.isSafeInteger(value?.round) ||
    value!.round! < 1 ||
    !/^[a-f\d]{96}$/i.test(value!.signature || '')
  )
    throw Error('DRAND_INVALID_BEACON');
  const time = QUICKNET.genesis + (value!.round! - 1) * QUICKNET.period;
  if (time > now + 6 || now - time > 120) throw Error('DRAND_STALE_ROUND');
  const signature = Buffer.from(value!.signature!, 'hex');
  const random = sha256(signature);
  if (random.toString('hex') !== value!.randomness) throw Error('DRAND_RANDOMNESS_MISMATCH');
  const { bls12_381: bls } = require('@noble/curves/bls12-381') as { bls12_381: Bls12_381 };
  const signed = bls.G1.ProjectivePoint.fromHex(signature);
  const key = bls.G2.ProjectivePoint.fromHex(QUICKNET.key);
  const message = bls.G1.hashToCurve(sha256(number(value!.round!)), {
    DST: 'BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_',
  });
  if (
    !bls.fields.Fp12.eql(
      bls.pairing(signed, bls.G2.ProjectivePoint.BASE),
      bls.pairing(message, key),
    )
  )
    throw Error('DRAND_SIGNATURE_INVALID');
  return { bytes: random, round: value!.round! };
}

async function fetchBeacon(
  fetcher: Fetcher,
  now: number,
): Promise<{ bytes: Buffer; round: number }> {
  const response = await fetcher('https://api.drand.sh/' + QUICKNET.chain + '/public/latest', {
    redirect: 'error',
    signal: AbortSignal.timeout(2500),
  });
  const reader = response.body?.getReader();
  try {
    if (!response.ok || !reader) throw Error('DRAND_UNAVAILABLE');
    const chunks: Buffer[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4096) throw Error('DRAND_RESPONSE_LIMIT');
      chunks.push(Buffer.from(value));
    }
    return verifyBeacon(JSON.parse(Buffer.concat(chunks).toString('utf8')), now);
  } finally {
    await reader?.cancel().catch(() => {});
  }
}

async function readDevice(device: unknown): Promise<{ bytes: Buffer }> {
  if (process.platform === 'win32') throw Error('POSIX_RNG_DEVICE_UNAVAILABLE');
  if (typeof device !== 'string' || !DEVICE_PATH.test(device)) throw Error('RNG_DEVICE_PATH');
  const resolved = await realpath(device);
  // Only open RNG endpoints. Opening an arbitrary character device (for
  // example a watchdog or a TTY) can itself change system state.
  if (
    !/^\/dev\/(?:random|urandom|hwrng|rng[\w-]*|hwrng[\w-]+)$/.test(resolved) ||
    !(await stat(resolved)).isCharacterDevice()
  )
    throw Error('RNG_DEVICE_NOT_RANDOM');
  const { stdout } = await execute('/usr/bin/head', ['-c', '32', '--', resolved], {
    encoding: 'buffer',
    timeout: 1500,
    maxBuffer: 64,
    windowsHide: true,
  });
  if (stdout.length !== 32) throw Error('RNG_DEVICE_READ');
  return { bytes: stdout };
}

function normalizedPools(input: unknown): EntropyPool[] {
  if (!Array.isArray(input) || input.length > 8) throw Error('INVALID_ENTROPY_POOLS');
  const ids = new Set<string>();
  return (input as unknown[]).map((raw) => {
    const pool = raw as EntropyPoolInput | null | undefined;
    const devices = pool?.devices ?? (pool?.device ? [pool.device] : []);
    if (
      !pool ||
      typeof pool.id !== 'string' ||
      !/^[a-z\d-]{1,40}$/i.test(pool.id) ||
      ids.has(pool.id) ||
      typeof pool.name !== 'string' ||
      !pool.name.trim() ||
      pool.name.length > 60 ||
      !Array.isArray(devices) ||
      devices.length > 6 ||
      devices.some((path) => typeof path !== 'string' || !DEVICE_PATH.test(path)) ||
      new Set(devices).size !== devices.length
    )
      throw Error('INVALID_ENTROPY_POOL');
    ids.add(pool.id);
    return {
      id: pool.id,
      name: pool.name.trim(),
      drand: pool.drand === true,
      hardware: pool.hardware === true,
      devices: [...(devices as string[])],
    };
  });
}

class EntropyPools {
  getSettings: () => EntropyAppSettings | null | undefined;
  fetcher: Fetcher;
  hardware: (settings: unknown) => Promise<HardwareEntropyResult> | HardwareEntropyResult;
  device: (device: unknown) => Promise<{ bytes: Buffer }>;
  samples: Map<string, Array<{ signature: string; report: EntropyReport }>>;
  diagnostics: Map<string, DiagnosticsEntry>;
  beacon: { time: number; response: Promise<{ bytes: Buffer; round: number }> } | null;

  constructor({
    getSettings,
    fetcher = (...args) => global.fetch(...args),
    hardware,
    device = readDevice,
  }: EntropyPoolsOptions) {
    this.getSettings = getSettings;
    this.fetcher = fetcher;
    this.hardware = hardware;
    this.device = device;
    this.samples = new Map();
    this.diagnostics = new Map();
    this.beacon = null;
  }
  selection(id?: unknown): EntropyPool | undefined {
    const settings = this.getSettings()?.entropy || {};
    return normalizedPools(settings.pools || []).find(
      (pool) => pool.id === (id ?? settings.activePoolId),
    );
  }
  report(id?: unknown): EntropyReport | null {
    return this.activity(id).at(-1) || null;
  }
  activity(id?: unknown): EntropyReport[] {
    const pool = this.selection(id);
    if (!pool) return [];
    const signature = JSON.stringify(pool);
    return (this.samples.get(pool.id) || [])
      .filter((sample) => sample.signature === signature)
      .map(({ report }) => report);
  }
  async test(id?: unknown): Promise<EntropyReport> {
    const pool = this.selection(id);
    if (!pool) throw Error('ENTROPY_POOL_UNAVAILABLE');
    const signature = JSON.stringify(pool);
    const recent = this.diagnostics.get(pool.id);
    if (recent?.signature === signature && (recent.running || Date.now() - recent.time < 4500))
      return recent.result!;
    const entry: DiagnosticsEntry = { signature, time: Date.now(), running: true };
    const result = this.use(id, 'diagnostics', () => null)
      .then(({ report }) => report)
      .finally(() => {
        entry.running = false;
      });
    entry.result = result;
    this.diagnostics.delete(pool.id);
    this.diagnostics.set(pool.id, entry);
    if (this.diagnostics.size > 8) this.diagnostics.delete(this.diagnostics.keys().next().value!);
    return result;
  }
  readBeacon(now: number): Promise<{ bytes: Buffer; round: number }> {
    if (!this.beacon || now - this.beacon.time >= 2500) {
      this.beacon = { time: now, response: fetchBeacon(this.fetcher, now / 1000) };
    }
    return this.beacon!.response;
  }
  async mix(id: unknown, context = ''): Promise<{ key: Buffer; report: EntropyReport }> {
    const pool = this.selection(id);
    if (!pool) throw Error('ENTROPY_POOL_UNAVAILABLE');
    const sample = randomBytes(32);
    const now = Date.now();
    const providers: Array<[string, () => unknown, string?]> = [
      ...(pool.drand ? [['drand', () => this.readBeacon(now)] as [string, () => unknown]] : []),
      ...(pool.hardware
        ? [
            [
              'hardware',
              async () => {
                const hardware = await this.hardware(this.getSettings()!.entropy);
                return { bytes: Buffer.from([hardware.cardIndex, Number(hardware.isReversed)]) };
              },
            ] as [string, () => unknown],
          ]
        : []),
      ...pool.devices.map((device): [string, () => unknown, string] => [
        'device',
        () => this.device(device),
        device,
      ]),
    ];
    const results = await Promise.allSettled(
      providers.map(([, read]) => Promise.resolve().then(read)),
    );
    const hash = createHmac('sha256', sample).update('CIBYP entropy pool v1\0');
    sample.fill(0);
    const include = (name: string, bytes: Buffer) =>
      hash.update(name).update('\0').update(number(bytes.length)).update(bytes);
    include('context', Buffer.from(String(context).slice(0, 4096), 'utf8'));
    const sources: EntropySource[] = [{ kind: 'os', status: 'used' }];
    for (const [index, [kind, , device]] of providers.entries()) {
      const result = results[index];
      const source = { kind, ...(device ? { device } : {}) };
      if (result.status === 'fulfilled') {
        const value = result.value as { bytes: Buffer; round?: unknown };
        include(device ? kind + ':' + device : kind, value.bytes);
        sources.push({
          ...source,
          status: 'used',
          ...(value.round ? { round: value.round } : {}),
        });
      } else sources.push({ ...source, status: 'unavailable' });
    }
    const report: EntropyReport = { id: pool.id, time: Date.now(), sources };
    const samples = (this.samples.get(pool.id) || []).slice(-15);
    this.samples.delete(pool.id);
    this.samples.set(pool.id, [...samples, { signature: JSON.stringify(pool), report }]);
    if (this.samples.size > 8) this.samples.delete(this.samples.keys().next().value!);
    // The fresh OS key is always present. Public and device inputs only supplement it.
    return { key: hash.digest(), report };
  }
  async use<T>(
    id: unknown,
    context: string,
    operation: (bytes: (length: number) => Buffer) => T,
  ): Promise<{ result: T; report: EntropyReport }> {
    const { key, report } = await this.mix(id, context);
    let counter = 0;
    const bytes = (length: number): Buffer =>
      createHmac('sha256', key).update(number(counter++)).digest().subarray(0, length);
    try {
      return { result: operation(bytes), report };
    } finally {
      key.fill(0);
    }
  }
}

export { EntropyPools, normalizedPools, verifyBeacon, QUICKNET };
