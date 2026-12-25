/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { id } = require('./coinbase-exchange') as { id: RegExp };

const terminal = new Set(['filled', 'canceled', 'rejected']);
const isOpenOrder = (order: EmergencyOrder | null | undefined): order is EmergencyOrder =>
  order?.env === 'live' && !terminal.has(order.status as string);

interface EmergencyOrder {
  id?: string;
  clientId?: string;
  env?: string;
  status?: string;
  profileId?: string;
  [key: string]: unknown;
}
interface CancelBatch {
  latchId?: string;
  targets?: string[];
  phase?: string;
  error?: unknown;
  [key: string]: unknown;
}
interface EmergencyLatch {
  latchId?: string;
  cancelExchangeOrders?: unknown;
  storageError?: unknown;
  [key: string]: unknown;
}
interface EmergencyExchange {
  closed?: boolean;
  orders: EmergencyOrder[];
  cancelBatch?: CancelBatch | null;
  grants?: unknown;
  queue: Promise<unknown>;
  service: {
    getWallet(): {
      emit(): void;
      emergency: { status(): EmergencyLatch };
    };
  };
  persist(orders: EmergencyOrder[], grants: unknown, batch: CancelBatch): void;
  emergencyHalt(): void;
  account(env: string): Promise<{ profileId?: string; [key: string]: unknown }>;
  cancelForEmergency(
    account: { profileId?: string; [key: string]: unknown },
    order: EmergencyOrder,
    guard: () => void,
    signal: AbortSignal,
  ): Promise<unknown>;
}

class ExchangeEmergencyCancellation {
  declare exchange: EmergencyExchange;
  declare running: { controller: AbortController; latchId: string } | null | undefined;
  declare storageFailure: string | null | undefined;

  constructor(exchange: EmergencyExchange) {
    this.exchange = exchange;
  }
  static valid(batch: CancelBatch | null | undefined, orders: EmergencyOrder[]): boolean {
    if (batch === null) return true;
    if (
      !batch ||
      !id.test(batch.latchId as string) ||
      !Array.isArray(batch.targets) ||
      batch.targets.length > orders.length ||
      new Set(batch.targets).size !== batch.targets.length ||
      !['running', 'complete', 'attention'].includes(batch.phase as string)
    )
      return false;
    const liveIds = new Set<unknown>(
      orders.filter((order) => order.env === 'live').map((order) => order.clientId),
    );
    return batch.targets.every((target) => liveIds.has(target));
  }
  status(latchId: string) {
    const { cancelBatch: batch, orders } = this.exchange;
    if (!batch || batch.latchId !== latchId) return null;
    const ids = new Set<unknown>(batch.targets);
    const targeted = orders.filter((o) => ids.has(o.clientId));
    const canceled = targeted.filter((o) => o.status === 'canceled').length;
    const remaining = targeted.filter(isOpenOrder).length;
    const error = remaining ? this.storageFailure || batch.error : null;
    return {
      phase: this.running ? 'running' : remaining ? 'attention' : 'complete',
      targeted: ids.size,
      canceled,
      remaining,
      error,
    };
  }
  notify(): void {
    this.exchange.service.getWallet().emit();
  }
  start(latchId: string, { retry = false }: { retry?: boolean } = {}): void {
    const owner = this.exchange;
    const assertLatch = (): void => {
      const latch = owner.service.getWallet().emergency.status();
      if (
        owner.closed ||
        latch.latchId !== latchId ||
        !latch.cancelExchangeOrders ||
        latch.storageError
      )
        throw Error('WALLET_EMERGENCY_CHANGED');
    };
    assertLatch();
    owner.emergencyHalt();
    const old = owner.cancelBatch?.latchId === latchId ? owner.cancelBatch : null;
    if (this.running || (old && old.phase !== 'running' && !retry)) return;
    if (old?.phase === 'complete') return;
    const targets: string[] =
      old?.targets || owner.orders.filter(isOpenOrder).map((order) => order.clientId as string);
    const persist = (batch: CancelBatch): void => owner.persist(owner.orders, owner.grants, batch);
    const controller = new AbortController();
    const running = { controller, latchId };
    this.storageFailure = null;
    persist({ latchId, targets, phase: targets.length ? 'running' : 'complete', error: null });
    if (!targets.length) return;
    this.running = running;
    const operation = owner.queue
      .then(async () => {
        const guard = (): void => {
          controller.signal.throwIfAborted();
          assertLatch();
        };
        let error: unknown = null;
        try {
          guard();
          await this.cancelTargets(targets, controller, guard);
        } catch (failure) {
          error = publicError(controller.signal.reason || failure);
        }
        if (owner.closed) return;
        const remaining = this.status(latchId)!.remaining;
        persist({
          latchId,
          targets,
          phase: remaining ? 'attention' : 'complete',
          error: remaining ? error : null,
        });
      })
      .catch(() => {
        this.storageFailure = 'EXCHANGE_EMERGENCY_STORAGE';
      })
      .finally(() => {
        if (this.running === running) this.running = null;
        if (!owner.closed) this.notify();
      });
    owner.queue = operation.catch(() => {});
  }
  async cancelTargets(
    targets: string[],
    controller: AbortController,
    guard: () => void,
  ): Promise<void> {
    const owner = this.exchange;
    const byId = new Map(owner.orders.map((order) => [order.clientId, order]));
    const pending = targets.map((key) => byId.get(key)).filter(isOpenOrder);
    if (!pending.length) return;
    const account = await owner.account('live');
    const timer = setTimeout(() => controller.abort(Error('EXCHANGE_EMERGENCY_TIMEOUT')), 45000);
    timer.unref?.();
    let cursor = 0;
    const worker = async (): Promise<unknown> => {
      let failure: unknown = null;
      while (cursor < pending.length) {
        guard();
        const order = pending[cursor++];
        try {
          if (order.profileId !== account.profileId) throw Error('EXCHANGE_PROFILE');
          await owner.cancelForEmergency(account, order, guard, controller.signal);
        } catch (error) {
          const message = (error as { message?: unknown }).message;
          if (
            [
              'EXCHANGE_AUTH',
              'EXCHANGE_RATE_LIMIT',
              'EXCHANGE_STORE',
              'EXCHANGE_STORE_LIMIT',
            ].includes(message as string)
          )
            controller.abort(error);
          failure ||= error;
        } finally {
          if (!owner.closed) this.notify();
        }
      }
      return failure;
    };
    try {
      const workers = await Promise.allSettled(
        Array.from({ length: Math.min(4, pending.length) }, worker),
      );
      const error =
        controller.signal.reason ||
        workers
          .map((outcome) => (outcome.status === 'rejected' ? outcome.reason : outcome.value))
          .find(Boolean);
      if (error) throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  dispose(): void {
    this.running?.controller.abort(Error('QUANT_STOPPED'));
  }
}

function publicError(error: unknown): string {
  return /^(EXCHANGE|WALLET_EMERGENCY)_[A-Z_]+$/.test(
    ((error as { message?: string } | null | undefined)?.message || '') as string,
  )
    ? (error as { message: string }).message
    : 'EXCHANGE_NETWORK';
}

export = { ExchangeEmergencyCancellation, isOpenOrder };
