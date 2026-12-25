/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs'),
  path = require('node:path') as typeof import('node:path');
const { randomUUID, createHash } = require('node:crypto') as typeof import('node:crypto');
const fail: (code: string) => never = (code) => {
  throw Error(code);
};
const hash = (value: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(value) as string)
    .digest('hex');
const uuid = (value: unknown): boolean =>
  typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);

interface EmergencyHalt {
  id: string;
  at: number;
  before: string;
  cancelExchangeOrders?: boolean;
  [key: string]: unknown;
}

interface EmergencyRecord {
  version: number;
  generation: string;
  halt: EmergencyHalt | null;
  [key: string]: unknown;
}

interface WalletPolicyLike {
  mode?: string;
  emergencyGeneration?: string | null;
  [key: string]: unknown;
}

class EmergencyStop {
  file: string;
  write: (file: string, value: unknown) => void;
  record: EmergencyRecord;
  storageError: boolean;

  constructor(directory: string, write: (file: string, value: unknown) => void) {
    this.file = path.join(directory, 'live-emergency-stop.json');
    this.write = write;
    this.record = { version: 1, generation: 'initial', halt: null };
    this.storageError = false;
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw Error();
      const { record, sha256 } = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (
        !record ||
        sha256 !== hash(record) ||
        record.version !== 1 ||
        !(record.generation === 'initial' || uuid(record.generation)) ||
        (record.halt !== null &&
          (!record.halt ||
            !uuid(record.halt.id) ||
            record.halt.id !== record.generation ||
            !Number.isSafeInteger(record.halt.at) ||
            record.halt.at < 0 ||
            (record.halt.cancelExchangeOrders !== undefined &&
              typeof record.halt.cancelExchangeOrders !== 'boolean') ||
            !(record.halt.before === 'initial' || uuid(record.halt.before))))
      )
        throw Error();
      this.record = record;
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT') fail('WALLET_EMERGENCY_STORE_CORRUPT');
    }
  }
  get halted(): boolean {
    return this.record.halt !== null;
  }
  get generation(): string {
    return this.record.generation;
  }
  blocked(wallet: { policy?: WalletPolicyLike | null; [key: string]: unknown }): boolean {
    return (
      this.halted ||
      this.storageError ||
      (wallet.policy?.mode === 'autonomous' &&
        (wallet.policy!.emergencyGeneration || 'initial') !== this.generation)
    );
  }
  assert(generation?: string): string {
    if (this.halted || this.storageError) fail('WALLET_EMERGENCY_STOPPED');
    if (generation !== undefined && generation !== this.generation)
      fail('WALLET_EMERGENCY_CHANGED');
    return this.generation;
  }
  save(): void {
    try {
      this.write(this.file, { record: this.record, sha256: hash(this.record) });
      this.storageError = false;
    } catch {
      this.storageError = true;
      fail('WALLET_EMERGENCY_STORAGE_FAILED');
    }
  }
  halt(expected: string, cancelExchangeOrders = false): void {
    if (expected !== this.generation && !(this.halted && this.record.halt!.before === expected))
      fail('WALLET_EMERGENCY_CHANGED');
    if (this.halted) {
      if (cancelExchangeOrders && !this.record.halt!.cancelExchangeOrders) {
        this.record = {
          ...this.record,
          halt: { ...this.record.halt!, cancelExchangeOrders: true },
        };
        this.save();
      }
      if (this.storageError) this.save();
      return;
    }
    const id = randomUUID();
    this.record = {
      version: 1,
      generation: id,
      halt: {
        id,
        at: Date.now(),
        before: expected,
        ...(cancelExchangeOrders && { cancelExchangeOrders: true }),
      },
    };
    // Install the in-memory barrier before I/O. A storage failure never re-enables signing.
    this.save();
  }
  reset(latch: string): void {
    if (!this.halted || latch !== this.record.halt!.id || this.storageError)
      fail('WALLET_EMERGENCY_CHANGED');
    const before = this.record;
    this.record = { ...before, generation: randomUUID(), halt: null };
    try {
      this.save();
    } catch (error) {
      this.record = before;
      throw error;
    }
  }
  status() {
    return {
      halted: this.halted,
      generation: this.generation,
      latchId: this.record.halt?.id || null,
      stoppedAt: this.record.halt?.at || null,
      cancelExchangeOrders: this.record.halt?.cancelExchangeOrders === true,
      storageError: this.storageError ? 'WALLET_EMERGENCY_STORAGE_FAILED' : null,
    };
  }
}
export { EmergencyStop };
