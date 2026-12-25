/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { performance } = require('node:perf_hooks') as typeof import('node:perf_hooks');
const { id } = require('./coinbase-exchange') as typeof import('./coinbase-exchange');

interface WatchAccount {
  credentialId?: string;
  profileId?: string;
  [key: string]: unknown;
}
interface WatchOrder {
  env: string;
  profileId?: string;
  workspaceId?: string;
  product: string;
  clientId: string;
  venueId?: string;
  [key: string]: unknown;
}
interface WatchOwner {
  service: {
    directory: string;
    publish(event: Record<string, unknown>): unknown;
    [key: string]: unknown;
  };
  account(
    env: string,
    flag: boolean,
  ): Promise<WatchAccount | null | undefined> | WatchAccount | null | undefined;
  write(file: string, value: unknown): unknown;
  closed?: boolean;
  accounts: Map<string, WatchAccount>;
  orders: WatchOrder[];
  startupRecovery: Set<unknown>;
  shouldRecover(order: WatchOrder): boolean;
  shouldWatch(order: WatchOrder, now: number): boolean;
  emergencyCancellation: { running: boolean };
  activeWrites: Set<string>;
  verifyWatchedOrder(
    account: WatchAccount,
    order: WatchOrder,
    signal: AbortSignal,
  ): Promise<unknown>;
  [key: string]: unknown;
}
interface OrderFeed {
  setProducts(products: string[]): unknown;
  dispose(): unknown;
}
interface FeedOptions {
  env: string;
  account: WatchAccount;
  onStatus(phase: string, error?: unknown): void;
  onHint(product: string, venueIds: string[], clientId: string): void;
}
interface MonitorEntry {
  order: WatchOrder;
  due: number;
  lastAttempt: number;
  failures: number;
  error?: string | null;
}
interface ExchangeOrderWatchOptions {
  feedFactory?: (options: FeedOptions) => OrderFeed;
  pollMs?: number;
  fallbackMs?: number;
  minimumMs?: number;
  now?: () => number;
  monotonic?: () => number;
}
const environments = ['sandbox', 'live'];
const accountBinding = (account?: WatchAccount | null): string | undefined =>
  account?.credentialId || account?.profileId;
const errorCode = (error: unknown): string => {
  const message = (error as { message?: string } | null | undefined)?.message || '';
  return /^EXCHANGE_[A-Z_]+$/.test(message) ? message : 'EXCHANGE_WATCH_NETWORK';
};

class ExchangeOrderWatch {
  declare owner: WatchOwner;
  declare feedFactory: (options: FeedOptions) => OrderFeed;
  declare pollMs: number;
  declare fallbackMs: number;
  declare minimumMs: number;
  declare now: () => number;
  declare monotonic: () => number;
  declare file: string;
  declare monitors: Map<string, OrderMonitor>;
  declare bindings: Record<string, string | undefined>;
  declare storageError?: string | null;
  static file(directory: string): string {
    return path.join(directory, 'coinbase-order-watch.json');
  }
  constructor(
    owner: WatchOwner,
    {
      feedFactory = (options): OrderFeed =>
        new (
          require('./coinbase-user-feed') as {
            CoinbaseUserFeed: new (options: FeedOptions) => OrderFeed;
          }
        ).CoinbaseUserFeed(options),
      pollMs = 30000,
      fallbackMs = 15000,
      minimumMs = 350,
      now = Date.now,
      monotonic = () => performance.now(),
    }: ExchangeOrderWatchOptions = {},
  ) {
    Object.assign(this, { owner, feedFactory, pollMs, fallbackMs, minimumMs, now, monotonic });
    this.file = ExchangeOrderWatch.file(owner.service.directory);
    this.monitors = new Map();
    this.bindings = {};
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw Error();
      const { version, bindings } = JSON.parse(fs.readFileSync(this.file, 'utf8')) as {
        version?: unknown;
        bindings?: unknown;
      };
      if (
        version !== 1 ||
        !bindings ||
        Array.isArray(bindings) ||
        typeof bindings !== 'object' ||
        Object.entries(bindings).some(
          ([env, key]) => !environments.includes(env) || typeof key !== 'string' || !id.test(key),
        )
      )
        throw Error();
      this.bindings = bindings as Record<string, string | undefined>;
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT')
        this.storageError = 'EXCHANGE_WATCH_STORAGE';
    }
  }
  async resume(): Promise<void> {
    await Promise.all(
      environments.map(async (env) => {
        if (!this.bindings[env] && !this.recoveryOrders(env).length) return;
        try {
          this.accountChanged(env, await this.owner.account(env, false));
        } catch {
          /* The order panel reports an unreadable account vault. */
        }
      }),
    );
  }
  setEnabled(env: string, account: WatchAccount | null | undefined, enabled: unknown) {
    if (typeof enabled !== 'boolean') throw Error('EXCHANGE_WATCH_CONFIG');
    const next = { ...this.bindings };
    if (enabled) next[env] = accountBinding(account);
    else delete next[env];
    try {
      this.owner.write(this.file, { version: 1, bindings: next });
    } catch {
      throw Error('EXCHANGE_WATCH_STORAGE');
    }
    this.storageError = null;
    this.bindings = next;
    this.accountChanged(env, account);
    return this.status(env);
  }
  accountChanged(env: string, account: WatchAccount | null | undefined): void {
    if (this.owner.closed || this.owner.accounts.get(env) !== account) return;
    const enabled = Boolean(this.bindings[env] && this.bindings[env] === accountBinding(account));
    const needsMonitor = enabled || (account && this.recoveryOrders(env, account).length > 0);
    const before = this.monitors.get(env);
    if (!before && !needsMonitor) return;
    if (before && before.account === account && before.enabled === enabled && needsMonitor) return;
    if (before) {
      this.monitors.delete(env);
      before.dispose();
    }
    if (needsMonitor) {
      const monitor = new OrderMonitor(this, env, account!, enabled);
      this.monitors.set(env, monitor);
      monitor.refreshOrders();
    }
    this.emit(env);
  }
  recoveryOrders(env: string, account?: WatchAccount | null, workspaceId?: string): WatchOrder[] {
    if (!this.owner.startupRecovery.size) return [];
    return this.owner.orders.filter(
      (order) =>
        order.env === env &&
        (!account || order.profileId === account.profileId) &&
        (!workspaceId || order.workspaceId === workspaceId) &&
        this.owner.shouldRecover(order),
    );
  }
  status(env: string, workspaceId?: string) {
    const monitor = this.monitors.get(env);
    const status = !workspaceId || monitor?.enabled ? monitor?.status() : undefined;
    return {
      ...(status || { enabled: false, phase: 'off', error: this.storageError || null }),
      recoveryPending: this.recoveryOrders(env, this.owner.accounts.get(env), workspaceId).length,
    };
  }
  ordersChanged(env: string): void {
    this.accountChanged(env, this.owner.accounts.get(env));
    this.monitors.get(env)?.refreshOrders();
    this.emit(env);
  }
  emit(env: string, detail?: Record<string, unknown>): void {
    if (this.owner.closed) return;
    try {
      this.owner.service.publish({ type: 'quant-exchange-changed', env, ...detail });
    } catch {
      /* Durable orders and transport remain authoritative. */
    }
  }
  dispose(): void {
    for (const monitor of this.monitors.values()) monitor.dispose();
    this.monitors.clear();
  }
}

class OrderMonitor {
  declare watch: ExchangeOrderWatch;
  declare env: string;
  declare account: WatchAccount;
  declare enabled: boolean;
  declare entries: Map<string, MonitorEntry>;
  declare phase: string;
  declare controller: AbortController;
  declare feed?: OrderFeed;
  declare lastEventAt?: number;
  declare lastVerifiedAt?: number;
  declare restError?: string | null;
  declare transportError?: unknown;
  declare timer?: NodeJS.Timeout;
  declare reading?: boolean;
  declare nextRead?: number;
  constructor(watch: ExchangeOrderWatch, env: string, account: WatchAccount, enabled: boolean) {
    this.watch = watch;
    this.env = env;
    this.account = account;
    this.enabled = enabled;
    this.entries = new Map();
    this.phase = enabled ? 'idle' : 'off';
    this.controller = new AbortController();
    if (!this.enabled) return;
    this.feed = watch.feedFactory({
      env,
      account,
      onStatus: (phase: string, error?: unknown) => {
        this.phase = phase;
        this.transportError = error;
        if (phase === 'live') for (const entry of this.entries.values()) this.expedite(entry, true);
        this.schedule();
        watch.emit(env);
      },
      onHint: (product: string, venueIds: string[], clientId: string) => {
        let matched = false;
        for (const entry of this.entries.values()) {
          const order = entry.order;
          if (
            order.product === product &&
            (order.clientId === clientId || venueIds.includes(order.venueId!))
          ) {
            this.expedite(entry);
            matched = true;
          }
        }
        if (!matched) return;
        this.lastEventAt = watch.now();
        this.schedule();
      },
    });
  }
  status() {
    return {
      enabled: this.enabled,
      phase: this.phase,
      tracked: this.entries.size,
      lastEventAt: this.lastEventAt || null,
      lastVerifiedAt: this.lastVerifiedAt || null,
      error: this.restError || this.transportError || null,
    };
  }
  refreshOrders(): void {
    if (this.controller.signal.aborted) return;
    const now = this.watch.now();
    const time = this.watch.monotonic();
    const keep = new Set<string>();
    for (const order of this.watch.owner.orders) {
      if (
        order.env !== this.env ||
        order.profileId !== this.account.profileId ||
        !this.shouldTrack(order, now)
      )
        continue;
      keep.add(order.clientId);
      const entry = this.entries.get(order.clientId);
      if (entry) entry.order = order;
      else this.entries.set(order.clientId, { order, due: time, lastAttempt: 0, failures: 0 });
    }
    for (const key of this.entries.keys()) if (!keep.has(key)) this.entries.delete(key);
    this.feed?.setProducts([
      ...new Set([...this.entries.values()].map(({ order }) => order.product)),
    ]);
    this.schedule();
  }
  shouldTrack(order: WatchOrder, now: number): boolean {
    return (
      this.watch.owner.shouldRecover(order) ||
      (this.enabled && this.watch.owner.shouldWatch(order, now))
    );
  }
  expedite(entry: MonitorEntry, recovered = false): void {
    const time = this.watch.monotonic();
    if (!recovered && entry.failures && entry.due > time) return;
    entry.due = Math.min(entry.due, Math.max(time, entry.lastAttempt + this.watch.minimumMs));
  }
  schedule(): void {
    clearTimeout(this.timer);
    if (this.reading || this.controller.signal.aborted || !this.entries.size) return;
    const due = Math.min(...[...this.entries.values()].map((entry) => entry.due));
    const delay = Math.max(0, Math.max(due, this.nextRead || 0) - this.watch.monotonic());
    this.timer = setTimeout(() => void this.read(), delay);
    this.timer.unref?.();
  }
  async read(): Promise<void> {
    const { owner, now, monotonic, minimumMs, pollMs, fallbackMs } = this.watch;
    if (this.controller.signal.aborted || this.reading) return;
    let entry: MonitorEntry | undefined;
    for (const row of this.entries.values()) if (!entry || row.due < entry.due) entry = row;
    const time = monotonic();
    if (!entry || entry.due > time || (this.nextRead || 0) > time) return this.schedule();
    if (!this.shouldTrack(entry.order, now())) return this.refreshOrders();
    if (this.env === 'live' && owner.emergencyCancellation.running) {
      this.nextRead = time + 750;
      return this.schedule();
    }
    if (owner.activeWrites.has(entry.order.clientId)) {
      entry.due = time + 750;
      return this.schedule();
    }
    this.reading = true;
    entry.lastAttempt = time;
    entry.due = time + (this.phase === 'live' ? pollMs : fallbackMs);
    try {
      const verified = await owner.verifyWatchedOrder(
        this.account,
        entry.order,
        this.controller.signal,
      );
      if (verified) {
        entry.failures = 0;
        entry.error = null;
        this.lastVerifiedAt = now();
      }
    } catch (error) {
      if (!this.controller.signal.aborted) {
        entry.error = errorCode(error);
        entry.failures++;
        entry.due = monotonic() + Math.min(180000, fallbackMs * 2 ** Math.min(entry.failures, 4));
      }
    } finally {
      this.reading = false;
      this.nextRead = monotonic() + minimumMs;
      this.restError = [...this.entries.values()].find((row) => row.error)?.error || null;
      if (!this.controller.signal.aborted) {
        this.refreshOrders();
        this.watch.emit(this.env);
      }
    }
  }
  dispose(): void {
    this.controller.abort();
    this.feed?.dispose();
    clearTimeout(this.timer);
  }
}

export { ExchangeOrderWatch };
