/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { CoinbaseFixSession } = require('./coinbase-fix-session') as {
  CoinbaseFixSession: new (options: FixSessionOptions) => FixSession;
};
const { MAX_SEQUENCE } = require('./coinbase-fix-wire') as { MAX_SEQUENCE: number };

interface ExchangeAccount {
  credentialId?: string | null;
  profileId?: string;
  [key: string]: unknown;
}
interface FixSessionStatus {
  phase: string;
  lastSequence: number | null;
  error: string | null;
}
interface FixSession {
  status(): FixSessionStatus;
  connectionId(): string | undefined;
  close(): void;
}
interface FixSessionOptions {
  env: string;
  account: ExchangeAccount;
  cursor: number;
  previousSession: boolean;
  checkpoint: (next: number) => void;
  change: () => void;
  venueUpdate: (fields: Map<number, string>) => void;
}
interface FixSessionsOptions {
  create?: (options: FixSessionOptions) => FixSession;
}
interface FixOwner {
  closed?: boolean;
  accounts: Map<string, ExchangeAccount>;
  service: { directory: string };
  watch: { emit(env: string, detail: Record<string, unknown>): unknown };
  write(file: string, value: unknown): unknown;
  applyTpslUpdate(env: string, account: ExchangeAccount, fields: Map<number, string>): unknown;
}
interface StoredFixRecord {
  version?: unknown;
  binding?: unknown;
  cursor?: unknown;
}

class ExchangeFixSessions {
  declare owner: FixOwner;
  declare create: (options: FixSessionOptions) => FixSession;
  declare sessions: Map<string, FixSession>;

  constructor(
    owner: FixOwner,
    { create = (options) => new CoinbaseFixSession(options) }: FixSessionsOptions = {},
  ) {
    this.owner = owner;
    this.create = create;
    this.sessions = new Map();
  }

  status(env: string): FixSessionStatus {
    return this.sessions.get(env)?.status() || { phase: 'idle', lastSequence: null, error: null };
  }

  writer(env: string, account: ExchangeAccount, expected?: string | null) {
    const session = this.sessions.get(env);
    const connectionId = session?.connectionId();
    if (
      this.owner.closed ||
      this.owner.accounts.get(env) !== account ||
      !connectionId ||
      (expected && connectionId !== expected)
    )
      throw Error(expected ? 'EXCHANGE_FIX_SAME_CONNECTION' : 'EXCHANGE_FIX_NOT_READY');
    return { session, connectionId };
  }

  connectionId(env: string): string | undefined {
    return this.sessions.get(env)?.connectionId();
  }

  session(env: string, account: ExchangeAccount): FixSession {
    if (this.owner.closed || this.owner.accounts.get(env) !== account)
      throw Error('EXCHANGE_FIX_CLOSED');
    const existing = this.sessions.get(env);
    if (existing) return existing;
    const file = path.join(this.owner.service.directory, `coinbase-fix-${env}.json`);
    const binding = account.credentialId || account.profileId;
    let cursor = 2;
    let stored = false;
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024) throw Error('invalid');
      const record = JSON.parse(fs.readFileSync(file, 'utf8')) as StoredFixRecord;
      if (
        record.version !== 1 ||
        typeof record.binding !== 'string' ||
        typeof record.cursor !== 'number' ||
        !Number.isInteger(record.cursor) ||
        record.cursor < 2 ||
        record.cursor >= MAX_SEQUENCE
      )
        throw Error('invalid');
      if (record.binding === binding) {
        cursor = record.cursor;
        stored = true;
      }
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'ENOENT') throw Error('EXCHANGE_FIX_STORE');
    }
    const session = this.create({
      env,
      account,
      cursor,
      previousSession: stored,
      checkpoint: (next) => {
        if (stored && next === cursor) return;
        try {
          this.owner.write(file, { version: 1, binding, cursor: next });
        } catch {
          throw Error('EXCHANGE_FIX_STORE');
        }
        cursor = next;
        stored = true;
      },
      change: () => this.owner.watch.emit(env, { fix: this.status(env) }),
      venueUpdate: (fields) => this.owner.applyTpslUpdate(env, account, fields),
    });
    this.sessions.set(env, session);
    return session;
  }

  drop(env: string): FixSessionStatus {
    const session = this.sessions.get(env);
    this.sessions.delete(env);
    session?.close();
    return this.status(env);
  }

  dispose(): void {
    for (const env of this.sessions.keys()) this.drop(env);
  }
}

export = { ExchangeFixSessions };
