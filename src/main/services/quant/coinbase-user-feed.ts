/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface FeedDispatcher {
  destroy(): Promise<unknown>;
}
interface FeedSocket {
  url: string;
  send(data: string): unknown;
  close(): unknown;
  addEventListener(type: 'open', listener: () => void): unknown;
  addEventListener(type: 'error' | 'close', listener: () => void): unknown;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): unknown;
}
interface FeedAccount {
  key: string;
  secret: string;
  passphrase: string;
  profileId?: string;
  [key: string]: unknown;
}
interface FeedSession {
  products: string[];
  subscribed: boolean;
  dispatcher?: FeedDispatcher;
  socket?: FeedSocket;
  deadline?: NodeJS.Timeout;
}
interface FeedFrame {
  type: string;
  channels?: unknown;
  product_id?: unknown;
  profile_id?: unknown;
  maker_order_id?: unknown;
  taker_order_id?: unknown;
  order_id?: unknown;
  client_oid?: unknown;
  [key: string]: unknown;
}
interface CoinbaseUserFeedOptions {
  env: string;
  account: FeedAccount;
  onStatus: (status: string, error?: unknown) => void;
  onHint: (product: string, orderIds: string[], clientId: string | null) => void;
  socketFactory?: (url: string, options: { dispatcher: FeedDispatcher }) => FeedSocket;
  createDispatcher?: (url: string, options: { maxPayloadSize: number }) => Promise<FeedDispatcher>;
  onPolicyChange?: (listener: () => void) => () => unknown;
  retryDelay?: (attempt: number) => number;
}
const { WebSocket } = require('undici') as {
  WebSocket: new (url: string, options: unknown) => FeedSocket;
};
const network = require('../../net-proxy') as {
  createWebSocketDispatcher: (
    url: string,
    options: { maxPayloadSize?: number },
  ) => Promise<FeedDispatcher>;
  onPolicyChange: (listener: () => void) => () => unknown;
};
const { userSubscription, products, id, environment } =
  require('./coinbase-exchange') as typeof import('./coinbase-exchange');

const urls = Object.freeze({
  sandbox: 'wss://ws-feed-public.sandbox.exchange.coinbase.com',
  live: 'wss://ws-feed.exchange.coinbase.com',
});
const frameLimit = 64 * 1024;
const lifecycleTypes = new Set(['received', 'open', 'match', 'change', 'done', 'activate']);

class CoinbaseUserFeed {
  declare account: FeedAccount | null;
  declare onStatus: (status: string, error?: unknown) => void;
  declare onHint: (product: string, orderIds: string[], clientId: string | null) => void;
  declare socketFactory: (url: string, options: { dispatcher: FeedDispatcher }) => FeedSocket;
  declare createDispatcher: (
    url: string,
    options: { maxPayloadSize: number },
  ) => Promise<FeedDispatcher>;
  declare retryDelay: (attempt: number) => number;
  declare url: string;
  declare products: string[];
  declare attempts: number;
  declare unsubscribe: () => unknown;
  declare closed?: boolean;
  declare retry?: NodeJS.Timeout;
  declare session?: FeedSession | null;
  constructor({
    env,
    account,
    onStatus,
    onHint,
    socketFactory = (url, options) => new WebSocket(url, options),
    createDispatcher = network.createWebSocketDispatcher,
    onPolicyChange = network.onPolicyChange,
    retryDelay = (attempt) => Math.min(30000, 1000 * 2 ** Math.min(attempt, 5)),
  }: CoinbaseUserFeedOptions) {
    Object.assign(this, { account, onStatus, onHint, socketFactory, createDispatcher, retryDelay });
    this.url = urls[environment(env)];
    this.products = [];
    this.attempts = 0;
    this.unsubscribe = onPolicyChange(() => {
      this.detach();
      this.attempts = 0;
      if (this.products.length) void this.connect();
    });
  }
  setProducts(values: string[]): void {
    const next = products.filter((product) => values.includes(product));
    if (next.join(',') === this.products.join(',') || this.closed) return;
    this.products = next;
    this.detach();
    this.attempts = 0;
    if (next.length) void this.connect();
    else this.onStatus('idle');
  }
  detach(): void {
    clearTimeout(this.retry);
    const session = this.session;
    this.session = null;
    if (!session) return;
    clearTimeout(session.deadline);
    try {
      session.socket?.close();
    } catch {
      /* Already closed. */
    }
    if (session.dispatcher) void session.dispatcher.destroy().catch(() => {});
  }
  async connect(): Promise<void> {
    if (this.closed || !this.products.length || this.session) return;
    const session: FeedSession = { products: this.products, subscribed: false };
    this.session = session;
    const fail = (error: string): void => {
      if (this.session !== session) return;
      this.detach();
      this.onStatus('fallback', error);
      this.retry = setTimeout(() => void this.connect(), this.retryDelay(this.attempts++));
      this.retry.unref?.();
    };
    const deadline = (ms: number): void => {
      clearTimeout(session.deadline);
      session.deadline = setTimeout(() => fail('EXCHANGE_WATCH_TIMEOUT'), ms);
      session.deadline.unref?.();
    };
    this.onStatus('connecting');
    deadline(10000);
    try {
      const dispatcher = await this.createDispatcher(this.url, { maxPayloadSize: frameLimit });
      if (this.session !== session) {
        await dispatcher.destroy();
        return;
      }
      session.dispatcher = dispatcher;
      const socket = this.socketFactory(this.url, { dispatcher });
      session.socket = socket;
      socket.addEventListener('open', () => {
        if (this.session !== session) return;
        try {
          if (new URL(socket.url).origin !== new URL(this.url).origin)
            throw Error('EXCHANGE_WATCH_NETWORK');
          deadline(5000);
          socket.send(JSON.stringify(userSubscription(this.account!, session.products)) as string);
        } catch {
          fail('EXCHANGE_WATCH_NETWORK');
        }
      });
      socket.addEventListener('error', () => fail('EXCHANGE_WATCH_NETWORK'));
      socket.addEventListener('close', () => fail('EXCHANGE_WATCH_NETWORK'));
      socket.addEventListener('message', ({ data }) => {
        if (this.session !== session) return;
        let frame: FeedFrame;
        try {
          if (typeof data !== 'string' || Buffer.byteLength(data) > frameLimit)
            throw Error('EXCHANGE_WATCH_FORMAT');
          frame = JSON.parse(data) as FeedFrame;
          if (!frame || typeof frame.type !== 'string') throw Error('EXCHANGE_WATCH_FORMAT');
        } catch {
          fail('EXCHANGE_WATCH_FORMAT');
          return;
        }
        if (frame.type === 'error') return fail('EXCHANGE_WATCH_SUBSCRIPTION');
        if (frame.type === 'subscriptions') {
          const covers = (name: string): boolean =>
            Array.isArray(frame.channels) &&
            frame.channels.some(
              (channel: { name?: unknown; product_ids?: unknown } | null | undefined) =>
                channel?.name === name &&
                Array.isArray(channel.product_ids) &&
                session.products.every((product) =>
                  (channel.product_ids as unknown[]).includes(product),
                ),
            );
          if (!covers('user') || !covers('heartbeat')) return fail('EXCHANGE_WATCH_SUBSCRIPTION');
          if (!session.subscribed) {
            session.subscribed = true;
            this.onStatus('live');
          }
          deadline(15000);
          return;
        }
        if (!session.subscribed || !session.products.includes(frame.product_id as string)) return;
        if (frame.type === 'heartbeat') {
          this.attempts = 0;
          deadline(15000);
          return;
        }
        if (
          !lifecycleTypes.has(frame.type) ||
          (frame.profile_id != null && frame.profile_id !== this.account!.profileId)
        )
          return;
        const references =
          frame.type === 'match' ? [frame.maker_order_id, frame.taker_order_id] : [frame.order_id];
        const orderIds = references.filter(
          (value): value is string => typeof value === 'string' && id.test(value),
        );
        const clientId =
          typeof frame.client_oid === 'string' && id.test(frame.client_oid)
            ? frame.client_oid
            : null;
        if (orderIds.length || clientId)
          this.onHint(frame.product_id as string, orderIds, clientId);
      });
    } catch {
      fail('EXCHANGE_WATCH_NETWORK');
    }
  }
  dispose(): void {
    this.closed = true;
    this.detach();
    this.unsubscribe?.();
    this.account = null;
  }
}

export { CoinbaseUserFeed };
