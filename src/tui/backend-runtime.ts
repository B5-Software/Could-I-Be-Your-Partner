/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { loadPreloadApi } = require('../agent/preload-api') as typeof import('../agent/preload-api');
const { loadI18n } = require('../agent/i18n-loader') as typeof import('../agent/i18n-loader');
const i18n = loadI18n();
require('./text').setGlobalTranslator((...args: Parameters<typeof i18n.t>) => {
  i18n.i18nSetLanguage(require('./text').getLanguage());
  return i18n.t(...args);
});

interface RuntimeEvent {
  type?: string;
  channel?: string;
  sequence?: number;
  payload?: any;
  [key: string]: any;
}

interface SessionLike {
  key: string;
  status?: string;
  busy?: boolean;
  title?: string;
  [key: string]: any;
}

interface ViewStats {
  usage?: unknown;
  context?: unknown;
  compaction?: unknown;
  costUSD?: unknown;
  subscriptionUsage?: unknown;
  relationship?: unknown;
  affection?: number | null;
  [key: string]: unknown;
}

interface ViewState {
  stats?: ViewStats;
  displayMessages?: unknown[];
  messages?: unknown[];
  pendingInteraction?: unknown;
  [key: string]: any;
}

interface RuntimeFeatures {
  [key: string]: boolean | undefined;
}

interface AvailableEngines {
  node: boolean;
  rust: boolean;
  [key: string]: unknown;
}

interface BootState {
  ready?: boolean;
  [key: string]: unknown;
}

interface Snapshot {
  sessions: SessionLike[];
  views: Record<string, ViewState>;
  sequence: number;
  boot?: BootState;
  backendEngine?: string;
  availableEngines?: AvailableEngines;
  features?: RuntimeFeatures | null;
  [key: string]: unknown;
}

interface SessionEvent {
  type?: string;
  key: string;
  session?: SessionLike;
  status?: string;
  title?: string;
  sequence?: number;
}

interface RefreshFlight {
  events: RuntimeEvent[];
  promise?: Promise<void>;
}

interface BackendClientLike {
  connect(): Promise<Record<string, unknown>>;
  request(method: string, ...args: unknown[]): Promise<unknown>;
  onEvent(listener: (event: RuntimeEvent) => void): () => boolean;
  close(): void;
  onError: (error: unknown) => void;
}

type ChannelListener = (...args: unknown[]) => void;

interface BackendRuntime {
  api: Record<string, any>;
  boot?: BootState;
  backendEngine: string;
  availableEngines: AvailableEngines;
  features: RuntimeFeatures | null;
  isFeatureSupported(feature: string): boolean;
  switchBackendEngine(engine: string, opts?: { force?: unknown }): Promise<unknown>;
  getSettingsCatalog(): Promise<unknown>;
  onEvent(fn: (event: RuntimeEvent) => void): () => boolean;
  listSessions(): SessionLike[];
  refresh: () => Promise<void>;
  getSession(key: string): SessionLike | undefined;
  getStats(key: string): ViewStats | undefined;
  getView(key: string): Promise<unknown>;
  getSessionDetails(key: string): {
    messages: unknown[];
    pendingInteraction: unknown;
    compaction: unknown;
  } | null;
  createSession(options?: unknown): Promise<SessionLike>;
  dispose(): void;
  [key: string]: unknown;
}

async function createBackendRuntime(client: BackendClientLike): Promise<BackendRuntime> {
  const snapshot = (await client.connect()) as unknown as Snapshot;
  let sessions: Map<string, SessionLike> = new Map(
    snapshot.sessions.map((session) => [session.key, session]),
  );
  let views: Map<string, ViewState> = new Map(Object.entries(snapshot.views));
  let snapshotSequence = snapshot.sequence;
  const listeners = new Set<(event: RuntimeEvent) => void>();
  const channels = new Map<string, Set<ChannelListener>>();
  const api = loadPreloadApi({
    invoke: (channel, ...args) =>
      client.request(
        (channel === 'backend:request' ? args.shift() : 'ipc:invoke') as string,
        ...(channel === 'backend:request' ? args : [channel, ...args]),
      ),
    send: (channel, ...args) => client.request('ipc:send', channel, ...args).catch(client.onError),
    on: (channel, listener: ChannelListener) => {
      if (!channels.has(channel)) channels.set(channel, new Set());
      channels.get(channel)!.add(listener);
    },
    off: (channel, listener: ChannelListener) => channels.get(channel)?.delete(listener),
  }) as Record<string, any>;
  let refreshing: RefreshFlight | null = null;
  const applySessionEvent = (event: SessionEvent) => {
    const session = sessions.get(event.key);
    if (event.type === 'session-created') sessions.set(event.key, { ...event.session! });
    else if (event.type === 'session-closed') {
      sessions.delete(event.key);
      views.delete(event.key);
    } else if (event.type === 'status' && session) {
      session.status = event.status;
      session.busy = event.status === 'running' || event.status === 'working';
    } else if (event.type === 'title' && session) session.title = event.title;
  };
  const setSnapshot = (value: Snapshot) => {
    runtime.boot = value.boot;
    runtime.backendEngine = value.backendEngine === 'rust' ? 'rust' : 'node';
    runtime.availableEngines = value.availableEngines || { node: true, rust: false };
    runtime.features = value.features || null;
    snapshotSequence = value.sequence;
    sessions = new Map(value.sessions.map((s) => [s.key, s]));
    views = new Map(Object.entries(value.views));
  };
  const refresh = (): Promise<void> => {
    if (refreshing) return refreshing.promise!;
    const flight: RefreshFlight = { events: [] };
    refreshing = flight;
    const promise = client
      .request('snapshot')
      .then((value) => {
        if (refreshing !== flight) return;
        const previous = sessions;
        setSnapshot(value as Snapshot);
        // The snapshot could have been collected before a terminal event arrived.
        for (const event of flight.events) {
          if (event.sequence! > snapshotSequence) applySessionEvent(event.payload);
        }
        // HTTP can see the end of a run before the event socket catches up.
        for (const session of sessions.values()) {
          const before = previous.get(session.key);
          if (before?.status === session.status) continue;
          const status = {
            type: 'status',
            key: session.key,
            status: session.status,
          };
          for (const fn of listeners) fn(status);
        }
      })
      .finally(() => {
        if (refreshing === flight) refreshing = null;
      });
    flight.promise = promise;
    return promise;
  };
  const runtime: BackendRuntime = {
    api,
    boot: snapshot.boot,
    backendEngine: snapshot.backendEngine === 'rust' ? 'rust' : 'node',
    availableEngines: snapshot.availableEngines || { node: true, rust: false },
    features: snapshot.features || null,
    isFeatureSupported(feature: string) {
      if (!feature) return true;
      if (runtime.features && Object.prototype.hasOwnProperty.call(runtime.features, feature)) {
        return runtime.features[feature] !== false;
      }
      return true;
    },
    switchBackendEngine: (engine, opts = {}) =>
      client.request('backend:switchEngine', { engine, force: Boolean(opts.force) }),
    getSettingsCatalog: () => client.request('settings:catalog'),
    onEvent(fn: (event: RuntimeEvent) => void) {
      listeners.add(fn);
      api
        .updatesStatus()
        .then((state: { phase?: string } | null | undefined) => {
          if (listeners.has(fn) && state?.phase === 'ready') fn({ type: 'update', state });
        })
        .catch(client.onError);
      return () => listeners.delete(fn);
    },
    listSessions: () => [...sessions.values()],
    refresh,
    getSession: (key) => sessions.get(key),
    getStats: (key) => views.get(key)?.stats,
    getView: (key) => client.request('getView', key, { includeDisplay: false }),
    getSessionDetails: (key) => {
      const view = views.get(key);
      return view
        ? {
            messages: view.displayMessages || view.messages || [],
            pendingInteraction: view.pendingInteraction,
            compaction: view.stats?.compaction || null,
          }
        : null;
    },
    async createSession(options) {
      const session = (await client.request('createSession', options)) as SessionLike;
      sessions.set(session.key, session);
      await refresh();
      return session;
    },
    dispose: () => {
      clearInterval(bootTimer);
      client.close();
    },
  };
  for (const method of [
    'getSettings',
    'goalCommand',
    'saveSettings',
    'getSystemTheme',
    'getLanguage',
    'setLanguage',
    'getTodos',
    'toggleTodo',
    'openCurrentDirectory',
    'openVmDesktop',
    'getSubscriptionUsage',
    'setTitle',
    'sendMessage',
    'agentAction',
    'inject',
    'stop',
    'undo',
    'deleteTurn',
    'getMessageEditPlan',
    'editMessages',
    'close',
    'respond',
    'answerQuestions',
    'setMinimalMode',
    'setWorkspace',
    'prepareWorkspace',
    'syncWorkspace',
    'listLocalWorkspaceDirectories',
    'getSessionModels',
    'selectSessionModel',
    'setSessionReasoning',
    'setSessionApproval',
    'listHistory',
    'getHistory',
    'deleteHistory',
    'renameHistory',
    'openHistory',
  ])
    runtime[method] = async (...args: unknown[]) => {
      const value = await client.request(method, ...args);
      if (
        ![
          'getSettings',
          'getSystemTheme',
          'setLanguage',
          'getSessionModels',
          'listHistory',
          'getHistory',
        ].includes(method)
      )
        await refresh();
      return value;
    };
  const bootTimer = setInterval(() => {
    if (runtime.boot?.ready) {
      clearInterval(bootTimer);
      return;
    }
    client
      .request('boot:state')
      .then((value) => {
        runtime.boot = value as BootState;
      })
      .catch(client.onError);
  }, 400);
  bootTimer.unref();
  client.onEvent(async (event) => {
    if (event.type === 'snapshot') {
      refreshing = null;
      setSnapshot(event.snapshot as Snapshot);
      for (const fn of listeners) fn({ type: 'reconnected' });
      return;
    }
    for (const listener of channels.get(event.channel as string) || []) listener({}, event.payload);
    if (event.channel === 'backend:switching') {
      for (const listener of listeners) listener({ type: 'backend-switching', ...event.payload });
      return;
    }
    if (event.channel === 'updates:state') {
      for (const listener of listeners) listener({ type: 'update', state: event.payload });
      return;
    }
    if (event.channel !== 'agent:session-event') return;
    const data = event.payload;
    if (['session-created', 'session-closed', 'status', 'title'].includes(data.type)) {
      const coveredBySnapshot = event.sequence! <= snapshotSequence;
      if (!coveredBySnapshot) {
        applySessionEvent(data);
        refreshing?.events.push(event);
      } else if (data.type === 'status') return;
    }
    if (data.type === 'messages-deleted') {
      try {
        await refresh();
      } catch (error) {
        client.onError(error);
      }
    }
    if (['usage', 'view-changed', 'stream-end'].includes(data.type))
      refresh().catch(client.onError);
    for (const listener of listeners) listener(data);
  });
  return runtime;
}
export = { createBackendRuntime };
