/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { createHash } = require('node:crypto') as typeof import('node:crypto');
const { amount, decimal } = require('./market-stream') as {
  amount(value: unknown, positive?: boolean): bigint;
  decimal(atoms: bigint): string;
};
const { nativeSourceKey, selectNativeSource } = require('./native-markets') as {
  nativeSourceKey(product: string, venue?: string): string;
  selectNativeSource(
    sources: NativeSource[],
    product: string,
    venue?: string,
  ): NativeSource | undefined;
};
interface NativeSource {
  phase?: string;
  instrument?: string;
  product?: string;
  venue?: string;
  [key: string]: unknown;
}
interface PendingOrder {
  orderId: string;
  request: Record<string, unknown>;
  [key: string]: unknown;
}
interface WorkspaceRecord {
  id: string;
  conversationId?: unknown;
  nativePaper?: {
    accountId?: string | null;
    pendingOrder?: PendingOrder | null;
  } | null;
  [key: string]: unknown;
}
interface AccountRecord {
  id?: string;
  [key: string]: unknown;
}
interface PaperOrderRequest {
  account?: unknown;
  strategy?: unknown;
  side?: unknown;
  price?: unknown;
  quantity?: unknown;
  time_in_force?: unknown;
  instrument: string;
  [key: string]: unknown;
}
interface PaperOrder {
  id?: string;
  owner?: unknown;
  request: PaperOrderRequest;
  [key: string]: unknown;
}
interface PaperInput {
  id: string;
  operationId?: string;
  accountId?: string | null;
  product?: string;
  venue?: string;
  side?: string;
  timeInForce?: string;
  price?: unknown;
  quantity?: unknown;
  name?: string;
  maxOpenOrders?: number;
  maxOrderNotional?: unknown;
  maxAssetPosition?: unknown;
  assets?: unknown;
  kind?: string;
  accountOffset?: number;
  offset?: unknown;
  limit?: unknown;
  orderId?: string;
  expectedHalt?: string;
  confirmed?: boolean;
  [key: string]: unknown;
}
interface NativeEngine {
  state: string;
  call(
    method: 'status',
  ): Promise<{ ledger: { faulted?: unknown; [key: string]: unknown }; [key: string]: unknown }>;
  call(
    method: 'portfolio.view',
    params: unknown,
  ): Promise<{ account?: AccountRecord | null; [key: string]: unknown }>;
  call(method: 'account.get', params: unknown): Promise<AccountRecord | null>;
  call(method: 'order.get', params: unknown): Promise<PaperOrder | null>;
  call(method: string, params?: unknown): Promise<Record<string, unknown>>;
}
interface NativePaperService {
  state?: { workspaces?: WorkspaceRecord[]; [key: string]: unknown };
  native: NativeEngine;
  nativeMarkets: { inspect(): { sources: NativeSource[]; [key: string]: unknown } };
  publish(event: Record<string, unknown>): unknown;
  workspace(id: string, state?: unknown): WorkspaceRecord;
  mutate(fn: (state: unknown) => unknown): Promise<unknown>;
}

function fail(code: string): never {
  throw Error(code);
}
const token = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w:-]{1,128}$/.test(value);
const identity = (project: string, operation: unknown): string => {
  if (!token(operation)) fail('NATIVE_OPERATION_ID_REQUIRED');
  return (
    'paper:' +
    createHash('sha256')
      .update(project + '\0' + operation)
      .digest('hex')
  );
};
const page = (input: { offset?: unknown; limit?: unknown }): { offset: number; limit: number } => {
  const offset = input.offset ?? 0,
    limit = input.limit ?? 20;
  if (
    typeof offset !== 'number' ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    typeof limit !== 'number' ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  )
    fail('INVALID_PAGINATION');
  return { offset, limit };
};
const value = (text: unknown, positive = false): string => {
  if (typeof text !== 'string') fail('AMOUNT_STRING_REQUIRED');
  const n = amount(text);
  if (n < 0n || (positive && n === 0n)) fail('INVALID_AMOUNT');
  return decimal(n);
};
const assets = (input: unknown, positive: boolean): Record<string, string> => {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 16)
    fail('INVALID_ASSETS');
  const output: Record<string, string> = Object.create(null);
  for (const [asset, total] of Object.entries(input)) {
    if (!['USD', 'ETH', 'BTC', 'SOL'].includes(asset)) fail('ASSET_UNAVAILABLE');
    output[asset] = value(total, positive);
  }
  return output;
};
class NativePaper {
  declare service: NativePaperService;
  declare queue: Promise<unknown>;

  constructor(service: NativePaperService) {
    this.service = service;
    this.queue = Promise.resolve();
  }
  changed(id: string, safety = false, affectedAccount?: string | null): void {
    try {
      const workspaces = this.service.state?.workspaces || [];
      const account =
        affectedAccount || workspaces.find((w) => w.id === id)?.nativePaper?.accountId;
      const affected = new Set([
        id,
        ...workspaces
          .filter((w) => account && w.nativePaper?.accountId === account)
          .map((w) => w.id),
      ]);
      for (const target of affected) {
        this.service.publish({ type: 'quant-native-paper-changed', id: target });
        if (safety) this.service.publish({ type: 'quant-native-strategies-changed', id: target });
      }
    } catch {
      /* Observers cannot change an acknowledged ledger command. */
    }
  }
  request(action: string, input: PaperInput): Promise<unknown> {
    // A delayed normal request must not keep an emergency stop in its queue.
    if (action === 'halt') return this.execute(action, input);
    if (
      [
        'create',
        'bind',
        'enable',
        'pause',
        'submit',
        'cancel',
        'reconcile',
        'halt',
        'reset-halt',
      ].includes(action)
    ) {
      const task = this.queue.then(() => this.execute(action, input));
      this.queue = task.catch(() => {});
      return task;
    }
    return this.execute(action, input);
  }
  async execute(action: string, input: PaperInput): Promise<unknown> {
    const service = this.service,
      w = service.workspace(input.id),
      id = w.id,
      engine = service.native;
    const clearPending = () =>
      service.mutate((state) => {
        delete service.workspace(id, state).nativePaper!.pendingOrder;
        return { ok: true };
      });
    if (action === 'view' || action === 'status') {
      const offline = () => ({
        connected: false,
        engineState: engine.state,
        accountId: w.nativePaper?.accountId ?? null,
        account: null,
        pendingOrder: w.nativePaper?.pendingOrder ?? null,
        sources: service.nativeMarkets.inspect().sources,
        accountsPage: null,
        historyPage: null,
      });
      if (engine.state !== 'connected') return offline();
      let account: AccountRecord | null | undefined,
        data: { account?: AccountRecord | null; [key: string]: unknown } = {};
      try {
        if (action === 'view') {
          if (!['orders', 'executions'].includes((input.kind ?? 'orders') as string))
            fail('INVALID_HISTORY_KIND');
          const accountOffset = input.accountOffset ?? 0;
          if (
            typeof accountOffset !== 'number' ||
            !Number.isSafeInteger(accountOffset) ||
            accountOffset < 0
          )
            fail('INVALID_PAGINATION');
          data = await engine.call('portfolio.view', {
            account: w.nativePaper?.accountId ?? null,
            strategy: 'workspace:' + id,
            kind: input.kind ?? 'orders',
            ...page(input),
            account_offset: accountOffset,
          });
          account = data.account;
        } else
          account = w.nativePaper?.accountId
            ? await engine.call('account.get', { id: w.nativePaper.accountId })
            : null;
      } catch (error) {
        if (engine.state !== 'connected') return offline();
        throw error;
      }
      return {
        ...data,
        connected: true,
        engineState: engine.state,
        accountId: account?.id ?? null,
        account,
        pendingOrder: w.nativePaper?.pendingOrder ?? null,
        sources: service.nativeMarkets.inspect().sources,
        model: 'conservative-l2-fifo',
        latencyMs: 500,
        liveExecution: false,
      };
    }
    if (engine.state !== 'connected') fail('NATIVE_NOT_RUNNING');
    if (action === 'accounts') return engine.call('accounts', page(input));
    if (action === 'create') {
      if (w.nativePaper?.pendingOrder) fail('NATIVE_RECONCILE_REQUIRED');
      const accountId = identity(id, input.operationId),
        name = String(input.name ?? '').trim();
      if (!name || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name))
        fail('INVALID_ACCOUNT_NAME');
      const max = input.maxOpenOrders ?? 20;
      if (typeof max !== 'number' || !Number.isInteger(max) || max < 1 || max > 10000)
        fail('INVALID_RISK');
      const risk = {
        max_open_orders: max,
        max_order_notional: assets(input.maxOrderNotional, true),
        max_asset_position: assets(input.maxAssetPosition, true),
      };
      await engine.call('account.create', {
        id: accountId,
        name,
        assets: assets(input.assets, false),
        risk,
      });
      await service.mutate((state) => {
        service.workspace(id, state).nativePaper = { accountId };
        return { accountId };
      });
      this.changed(id);
      return engine.call('account.get', { id: accountId });
    }
    if (action === 'bind') {
      if (w.nativePaper?.pendingOrder) fail('NATIVE_RECONCILE_REQUIRED');
      if (!token(input.accountId)) fail('INVALID_ACCOUNT');
      await engine.call('account.get', { id: input.accountId });
      await service.mutate((state) => {
        service.workspace(id, state).nativePaper = { accountId: input.accountId as string };
        return { accountId: input.accountId };
      });
      this.changed(id);
      return this.execute('status', input);
    }
    const account = service.workspace(id).nativePaper?.accountId;
    if (!account) fail('NATIVE_ACCOUNT_REQUIRED');
    const strategy = 'workspace:' + id;
    if (action === 'halt' || action === 'reset-halt') {
      if (input.accountId && input.accountId !== account) fail('ACCOUNT_SCOPE_CHANGED');
      if (action === 'reset-halt' && (input.confirmed !== true || input.accountId !== account))
        fail('HALT_CONFIRMATION_REQUIRED');
      const operation = action === 'halt' ? identity(id, input.operationId) : input.expectedHalt;
      if (!token(operation)) fail('INVALID_HALT_ID');
      const result = await engine.call('account.' + action, { id: account, operation });
      this.changed(id, true, account);
      return result;
    }
    if (action === 'reconcile') {
      const pending = service.workspace(id).nativePaper?.pendingOrder;
      if (!pending) return { state: 'none' };
      if ((await engine.call('status')).ledger.faulted) fail('NATIVE_LEDGER_RECOVERY_REQUIRED');
      let order: PaperOrder | null | undefined;
      try {
        order = await engine.call('order.get', { id: pending.orderId });
      } catch (error) {
        if ((error as { message?: unknown }).message !== 'ORDER_NOT_FOUND') throw error;
      }
      if (order && (order.request.account !== account || order.request.strategy !== strategy))
        fail('ORDER_SCOPE_MISMATCH');
      await clearPending();
      this.changed(id);
      return { state: order ? 'found' : 'absent', order: order ?? null };
    }
    if (action === 'enable' || action === 'pause') {
      const result = await engine.call('account.' + action, { id: account });
      this.changed(id);
      return result;
    }
    if (action === 'orders' || action === 'executions')
      return engine.call(action, { ...page(input), strategy });
    if (action === 'order' || action === 'cancel') {
      if (!token(input.orderId)) fail('INVALID_ORDER');
      const order = (await engine.call('order.get', { id: input.orderId })) as PaperOrder;
      if ((order.owner ?? order.request.strategy) !== strategy) fail('ORDER_SCOPE_MISMATCH');
      if (action === 'order') return order;
      const result = await engine.call('order.cancel', { id: input.orderId });
      this.changed(id);
      return result;
    }
    if (action === 'submit') {
      const orderId = identity(id, input.operationId);
      const venue = input.venue ?? 'coinbase';
      nativeSourceKey(input.product as string, venue);
      if (typeof input.side !== 'string' || !['buy', 'sell'].includes(input.side))
        fail('INVALID_SIDE');
      const timeInForce = input.timeInForce ?? 'gtc';
      if (typeof timeInForce !== 'string' || !['gtc', 'ioc', 'fok'].includes(timeInForce))
        fail('PAPER_TIME_IN_FORCE_INVALID');
      const price = value(input.price, true),
        quantity = value(input.quantity, true);
      let prior: PaperOrder | null | undefined;
      try {
        prior = await engine.call('order.get', { id: orderId });
      } catch (error) {
        if ((error as { message?: unknown }).message !== 'ORDER_NOT_FOUND') throw error;
      }
      if (prior) {
        const r = prior.request;
        if (
          r.account !== account ||
          r.strategy !== strategy ||
          r.side !== input.side ||
          r.price !== price ||
          r.quantity !== quantity ||
          (r.time_in_force ?? 'gtc') !== timeInForce ||
          !r.instrument.startsWith(venue + ':' + (input.product as string) + ':')
        )
          fail('COMMAND_CONFLICT');
        if (service.workspace(id).nativePaper?.pendingOrder?.orderId === orderId)
          await clearPending();
        return { duplicate: true, order: prior };
      }
      if (service.workspace(id).nativePaper?.pendingOrder) fail('NATIVE_RECONCILE_REQUIRED');
      const source = selectNativeSource(
        service.nativeMarkets.inspect().sources,
        input.product as string,
        venue,
      );
      if (!source || source.phase !== 'ready' || !source.instrument) fail('FRESH_BOOK_REQUIRED');
      const request = {
        id: orderId,
        account,
        strategy,
        instrument: source.instrument,
        side: input.side,
        price,
        quantity,
        post_only: timeInForce === 'gtc',
        ...(timeInForce !== 'gtc' ? { time_in_force: timeInForce } : {}),
      };
      await service.mutate((state) => {
        const project = service.workspace(id, state);
        project.nativePaper!.pendingOrder = { orderId, request };
        return { orderId };
      });
      try {
        const result = await engine.call('order.submit', request);
        await clearPending();
        this.changed(id);
        return result;
      } catch (error) {
        let cleared = false;
        if ((error as { definitive?: unknown }).definitive) {
          let healthy = false;
          try {
            healthy = !(await engine.call('status')).ledger.faulted;
          } catch {
            /* Preserve the pending receipt when health cannot be established. */
          }
          if (healthy) {
            await clearPending();
            cleared = true;
          }
        }
        this.changed(id);
        if (
          (error as { definitive?: unknown }).definitive &&
          (error as { code?: unknown }).code === 'POST_ONLY_WOULD_CROSS'
        )
          return {
            ok: false,
            error: (error as { code: unknown }).code,
            orderId,
            reconcileRequired: !cleared,
          };
        (error as { orderId?: string }).orderId = orderId;
        throw error;
      }
    }
    fail('UNKNOWN_NATIVE_PAPER_ACTION');
  }
}

export = { NativePaper };
