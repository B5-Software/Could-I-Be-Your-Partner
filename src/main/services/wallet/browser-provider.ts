/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
/* global window, document, CustomEvent */
interface ProviderWindow {
  top: unknown;
  __cibypWalletProviderV1?: unknown;
  ethereum?: unknown;
  dispatchEvent(event: unknown): boolean;
  addEventListener(type: string, listener: (...args: unknown[]) => unknown): void;
}
declare const window: ProviderWindow;
declare const document: { hidden: boolean };
declare const CustomEvent: new (type: string, init: { detail: unknown }) => unknown;

interface ProviderSnapshot {
  chainId: number | null;
  accounts: string[];
}
interface ProviderResponse {
  ok: boolean;
  value?: unknown;
  snapshot?: ProviderSnapshot | null;
  error: { code: number; message: string };
}
interface ProviderRequest {
  method?: unknown;
  params?: unknown;
}
interface TransportInput {
  id?: string;
  method: string;
  params: unknown;
}
type Transport = (input: TransportInput) => Promise<ProviderResponse>;
interface CibypProvider {
  readonly isCibyp: true;
  isConnected(): boolean;
  request(input: ProviderRequest | null | undefined): Promise<unknown>;
  on(event: string, listener: unknown): CibypProvider;
  removeListener(event: string, listener: unknown): CibypProvider;
}

// This function is serialized by Playwright and executes before site scripts.
function installProvider(injectedTransport: unknown): void {
  if (window.top !== window) return;
  const transport: Transport =
    typeof injectedTransport === 'function'
      ? (injectedTransport as Transport)
      : (window.__cibypWalletProviderV1 as Transport | undefined)!;
  if (typeof transport !== 'function') return;
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  let accounts: string[] = [],
    chainId: number | null = null,
    connected = false,
    syncing = false;
  const emit = (name: string, value: unknown): void => {
    for (const listener of [...(listeners.get(name) || [])])
      try {
        listener(value);
      } catch {
        /* Site handlers cannot affect wallet state. */
      }
  };
  const sync = (snapshot: ProviderSnapshot | null | undefined): void => {
    if (!snapshot) return;
    const previous = connected;
    connected = true;
    if (!previous) emit('connect', { chainId: snapshot.chainId });
    if (chainId !== snapshot.chainId) {
      chainId = snapshot.chainId;
      emit('chainChanged', chainId);
    }
    if (JSON.stringify(accounts) !== JSON.stringify(snapshot.accounts)) {
      accounts = snapshot.accounts.slice();
      emit('accountsChanged', accounts.slice());
    }
  };
  const provider: CibypProvider = Object.freeze({
    isCibyp: true,
    isConnected: () => connected,
    async request(input: ProviderRequest | null | undefined) {
      if (!input || typeof input.method !== 'string')
        throw Object.assign(Error('Invalid request'), { code: -32602 });
      const response = await transport({
        id: crypto.randomUUID(),
        method: input.method,
        params: input.params ?? [],
      });
      sync(response.snapshot);
      if (!response.ok)
        throw Object.assign(Error(response.error.message), { code: response.error.code });
      return response.value;
    },
    on(event: string, listener: unknown) {
      if (typeof listener !== 'function') throw TypeError('Expected an event listener');
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(listener as (value: unknown) => void);
      return provider;
    },
    removeListener(event: string, listener: unknown) {
      listeners.get(event)?.delete(listener as (value: unknown) => void);
      return provider;
    },
  });
  const info = Object.freeze({
    uuid: crypto.randomUUID(),
    name: 'Could I Be Your Partner',
    rdns: 'software.b5.cibyp',
    icon:
      'data:image/svg+xml,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="24" fill="#222633"/><path d="M65 30a25 25 0 1 0 0 36" fill="none" stroke="#fff" stroke-width="10" stroke-linecap="round"/></svg>',
      ),
  });
  const announce = (): boolean =>
    window.dispatchEvent(
      new CustomEvent('eip6963:announceProvider', { detail: Object.freeze({ info, provider }) }),
    );
  window.addEventListener('eip6963:requestProvider', announce);
  if (!window.ethereum)
    Object.defineProperty(window, 'ethereum', {
      value: provider,
      configurable: false,
      writable: false,
    });
  announce();
  setInterval(async () => {
    if (document.hidden || syncing || (!connected && !listeners.size)) return;
    syncing = true;
    try {
      const response = await transport({ method: '__cibyp_snapshot', params: [] });
      if (response.ok) sync(response.snapshot);
      else if (connected) {
        connected = false;
        accounts = [];
        emit('accountsChanged', []);
        emit(
          'disconnect',
          Object.assign(Error(response.error.message), { code: response.error.code }),
        );
      }
    } catch {
      /* Reconnection is checked by the next explicit request. */
    } finally {
      syncing = false;
    }
  }, 2000);
}

interface FrameLike {
  url(): string;
}
interface PageLike {
  mainFrame(): FrameLike;
  isClosed(): boolean;
  on(event: string, listener: (...args: any[]) => void): unknown;
}
interface BindingSource {
  frame: FrameLike;
  page: PageLike;
}
interface WalletSessionLike {
  close(): void;
  request(input: unknown): Promise<unknown>;
  snapshot(): ProviderSnapshot;
}
interface WalletAppHostLike {
  apps: {
    createSession(options: { url: string; valid: () => boolean }): WalletSessionLike;
  };
}
interface WalletProviderContext {
  exposeBinding(name: string, callback: (source: BindingSource, input: any) => unknown): unknown;
  addInitScript(script: unknown): unknown;
}
interface PageState {
  epoch: number;
  session: WalletSessionLike | null;
  opening: Promise<WalletSessionLike> | null;
}

async function attachWalletProvider(
  context: WalletProviderContext,
  {
    getWallet,
    enabled,
  }: {
    getWallet: () => WalletAppHostLike | Promise<WalletAppHostLike>;
    enabled: () => boolean;
  },
): Promise<void> {
  const pages = new WeakMap<PageLike, PageState>();
  await context.exposeBinding('__cibypWalletProviderV1', async (source, input) => {
    let activeState: PageState | undefined, activeSession: WalletSessionLike | undefined;
    try {
      if (!enabled() || source.frame !== source.page.mainFrame())
        throw Object.assign(Error('Host wallet is unavailable for this frame'), { code: 4100 });
      let state = pages.get(source.page);
      if (!state) {
        const created: PageState = { epoch: 0, session: null, opening: null };
        state = created;
        pages.set(source.page, state);
        const close = () => {
          created.epoch++;
          created.session?.close();
          created.session = null;
          created.opening = null;
        };
        source.page.on('close', close);
        source.page.on('framenavigated', (frame: FrameLike) => {
          if (frame === source.page.mainFrame()) close();
        });
      }
      activeState = state;
      const pageState = state;
      if (!pageState.session) {
        const epoch = pageState.epoch,
          url = source.frame.url();
        pageState.opening ||= (async () => {
          const wallet = await getWallet();
          if (pageState.epoch !== epoch || source.page.isClosed() || source.frame.url() !== url)
            throw Object.assign(Error('Requesting document changed'), { code: 4900 });
          return wallet.apps.createSession({
            url,
            valid: () =>
              enabled() &&
              pageState.epoch === epoch &&
              !source.page.isClosed() &&
              source.frame.url() === url,
          });
        })();
        const opening = pageState.opening;
        try {
          const session = await opening;
          if (pageState.epoch !== epoch || source.page.isClosed()) {
            session.close();
            throw Object.assign(Error('Requesting document changed'), { code: 4900 });
          }
          pageState.session = session;
        } finally {
          if (pageState.opening === opening) pageState.opening = null;
        }
      }
      activeSession = pageState.session!;
      const value =
        input?.method === '__cibyp_snapshot' ? null : await activeSession.request(input);
      return { ok: true, value, snapshot: activeSession.snapshot() };
    } catch (error) {
      const failure = error as { code?: unknown; message?: unknown };
      if (failure.code === 4900 && activeSession) {
        activeSession.close();
        if (activeState!.session === activeSession) activeState!.session = null;
      }
      return {
        ok: false,
        error: {
          code: Number.isInteger(failure.code) ? (failure.code as number) : -32000,
          message: Number.isInteger(failure.code)
            ? (failure.message as string)
            : 'Wallet request failed; inspect the wallet for details',
        },
      };
    }
  });
  await context.addInitScript(installProvider);
}
export { installProvider, attachWalletProvider };
