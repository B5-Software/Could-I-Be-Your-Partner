/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface IpcMainLike {
  invokeLocal?: (...args: unknown[]) => unknown;
  emitLocal?: (...args: unknown[]) => unknown;
}

interface IpcDispatchLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send(channel: string, ...args: unknown[]): unknown;
}

interface EventBusLike {
  publish(channel: string, payload: unknown): unknown;
  subscribe(channel: string, listener: (payload: unknown) => void): () => void;
}

interface DesktopDialogsLike {
  chooseDirectory?: (...args: unknown[]) => unknown;
  saveFileDialog?: (...args: unknown[]) => unknown;
  openPath?: (...args: unknown[]) => unknown;
  relaunchApp?: (...args: unknown[]) => unknown;
}

interface ProfileSettings {
  name?: string;
  avatar?: string;
  avatarFrame?: string;
  [key: string]: unknown;
}

interface EntropySettings {
  source?: unknown;
  pools?: unknown;
  activePoolId?: unknown;
  [key: string]: unknown;
}

interface SettingsLike {
  entropy?: EntropySettings;
  userProfile?: ProfileSettings;
  aiPersona?: ProfileSettings;
  babe?: ProfileSettings;
  theme?: unknown;
  animations?: unknown;
  [key: string]: unknown;
}

interface SessionSummaryLike {
  key?: unknown;
  busy?: unknown;
  [key: string]: unknown;
}

interface ExchangeOrdersLike {
  pendingTradingOrderRecords(): unknown[];
  pendingTradingAmounts(orders: unknown[]): Map<unknown, unknown>;
  tradingRiskOperations(
    orders: unknown[],
    amounts: Map<unknown, unknown>,
    scope: unknown,
  ): unknown[];
  emergencyHalt(): unknown;
  emergencyCancellation: {
    start(latchId: unknown, options: unknown): unknown;
    status(latchId: unknown): unknown;
  };
  hasPendingOrders?(): unknown;
  request(action: string, input?: unknown, options?: { signal?: AbortSignal }): unknown;
}

interface WalletServiceLike {
  pendingTradingIntents(): unknown[];
  pendingTradingAmounts(intents: unknown[]): Map<unknown, unknown>;
  pendingTradingOperations(intents: unknown[]): Set<unknown>;
  tradingRiskOperations(
    intents: unknown[],
    walletAmounts: Map<unknown, unknown>,
    scope: unknown,
  ): unknown[];
  emergency: { status(): { cancelExchangeOrders?: unknown } };
  startExchangeCancellation(): unknown;
  browser: { start(force?: boolean): Promise<unknown> };
  reconcileTradingOperation(id: string, signal: AbortSignal): unknown;
  request(action: unknown, input: unknown): unknown;
  hasPendingBroadcast?(): unknown;
}

interface QuantServiceLike {
  exchange(): ExchangeOrdersLike;
  request(action: unknown, input: unknown): unknown;
  exchangeOrders?: ExchangeOrdersLike | null;
  liveExecution?: {
    emergencyHalt(): unknown;
    hasRunningPlans(): unknown;
  } | null;
}

interface SuperAgentServiceLike {
  request(action: unknown, input: unknown): unknown;
  event(event: unknown): unknown;
  fail(error: unknown): unknown;
  dispose: () => unknown;
}

interface FirmwareServiceLike {
  request(action: unknown, input: unknown): unknown;
}

interface EntropyPoolsLike {
  report(id: unknown): unknown;
  activity(id: unknown): unknown;
  test(id: unknown): unknown;
}

interface TradingRiskLike {
  assert(walletOperation?: unknown, change?: unknown): void;
  status(): unknown;
  operations(input?: unknown, scope?: unknown): unknown;
  needsWalletValuation(): unknown;
  configure(input?: unknown): unknown;
}

interface LogManagerLike {
  request(action: unknown, input?: unknown): unknown;
}

interface AppDataManagerLike {
  request(action: unknown, input?: unknown): unknown;
}

interface RuntimeLike {
  walletService?: WalletServiceLike | null;
  quantService?: QuantServiceLike | null;
  superAgentService?: SuperAgentServiceLike | null;
  superAgentError?: string;
  firmwareService?: FirmwareServiceLike | null;
  entropyPools?: EntropyPoolsLike | null;
  getSettings(): SettingsLike | Promise<SettingsLike>;
  saveSettings(patch: unknown): SettingsLike | Promise<SettingsLike>;
  listSessions(): SessionSummaryLike[];
  getView(key: unknown): unknown;
  listArtifacts(input: unknown): unknown;
  manageHistory(action: unknown, input: unknown): unknown;
  createSession(input: unknown): { key: unknown };
  getSession(key: unknown): unknown;
  [key: string]: unknown;
}

interface AvailableEngines {
  node: boolean;
  rust: boolean;
  rustPath: string;
}

interface BackendDispatchOptions {
  runtime: RuntimeLike;
  ipcMain?: IpcMainLike;
  bridge?: IpcDispatchLike;
  eventBus: EventBusLike;
  desktop?: () => unknown;
  shutdown?: () => unknown;
  bootState?: () => unknown;
  storageDir?: string | null;
  defaultStorageDir?: string;
  workspacesBaseDir?: string;
  getWorkspacesBaseDir?: (...args: unknown[]) => unknown;
  defaultWorkspacesBaseDir?: string;
  onWorkspacesRelocated?: (...args: unknown[]) => unknown;
  desktopDialogs?: DesktopDialogsLike;
  lean4Handler?: (action: unknown, input: unknown) => unknown;
  product?: unknown;
  getTrayManaged?: () => unknown;
  backendEngine?: unknown;
  getAvailableEngines?: () => AvailableEngines;
  switchEngine?: (options: { targetEngine: unknown; force: boolean }) => unknown;
}

interface BackendDispatchFunction {
  (request?: { method?: string; args?: unknown[] }): Promise<unknown>;
  reserveTradingRestart: () => () => void;
  remote: unknown;
}

const { createIpcDispatch } = require('./ipc-dispatch') as {
  createIpcDispatch: (deps: {
    ipcMain?: IpcMainLike;
    publishEvent: (channel: string, payload: unknown) => void;
    subscribe: (channel: string, listener: (payload: unknown) => void) => () => void;
  }) => IpcDispatchLike;
};
const { existsSync, lstatSync } = require('node:fs') as typeof import('node:fs');
const { join } = require('node:path') as typeof import('node:path');
const { featuresForEngine, normalizeEngine } = require('../../shared/backend-capabilities') as {
  featuresForEngine: (engine: unknown) => Record<string, boolean>;
  normalizeEngine: (value: unknown, fallback?: string) => string;
};
const { availableEngines } = require('./backend-engine') as {
  availableEngines: (options?: Record<string, unknown>) => AvailableEngines;
};

// The preload is the single capability declaration for every frontend. Never
// expose arbitrary properties of the runtime, Electron, or the IPC registry.
function createBackendDispatch({
  runtime,
  ipcMain,
  bridge,
  eventBus,
  desktop,
  shutdown,
  bootState,
  storageDir,
  defaultStorageDir,
  workspacesBaseDir,
  getWorkspacesBaseDir,
  defaultWorkspacesBaseDir,
  onWorkspacesRelocated,
  desktopDialogs,
  lean4Handler,
  product,
  getTrayManaged,
  backendEngine = 'node',
  getAvailableEngines,
  switchEngine,
}: BackendDispatchOptions): BackendDispatchFunction {
  const activeEngine = normalizeEngine(backendEngine);
  const resolveAvailableEngines = (): AvailableEngines =>
    typeof getAvailableEngines === 'function' ? getAvailableEngines() : availableEngines();
  const channels = new Set<string>(require('../../shared/ipc-capabilities.json') as string[]);
  const ipc: IpcDispatchLike =
    bridge ||
    createIpcDispatch({
      ipcMain,
      publishEvent: (c: string, p: unknown) => eventBus.publish(c, p),
      subscribe: (c: string, f: (payload: unknown) => void) => eventBus.subscribe(c, f),
    });
  const methods = new Set([
    'getSettings',
    'saveSettings',
    'getSystemTheme',
    'getLanguage',
    'setLanguage',
    'listSessions',
    'getSession',
    'getSessionDetails',
    'goalCommand',
    'getStats',
    'getSubscriptionUsage',
    'getTodos',
    'toggleTodo',
    'openCurrentDirectory',
    'openVmDesktop',
    'setTitle',
    'sendMessage',
    'submitMessage',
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
    'setTemporaryMode',
    'setWorkspace',
    'syncWorkspace',
    'listLocalWorkspaceDirectories',
    'listHistory',
    'getHistory',
    'deleteHistory',
    'renameHistory',
    'openHistory',
    'getView',
    'initialize',
    'agentAction',
    'configureSession',
    'getSessionModels',
    'selectSessionModel',
    'setSessionReasoning',
    'setSessionApproval',
    'prepareWorkspace',
    'uploadAttachment',
  ]);
  const quantDirectory = storageDir && join(storageDir, 'quant');
  const walletDirectory = storageDir && join(storageDir, 'wallet');
  const hasExchangeLedger = () =>
    quantDirectory && existsSync(join(quantDirectory, 'coinbase-orders.json'));
  let restartReservation: symbol | undefined;
  let tradingRisk: TradingRiskLike | undefined;
  let lastMetricsSample: { at: number; cpu: NodeJS.CpuUsage } | null = null;
  let peakRssKiB = 0;
  const assertNewRisk = (kind?: unknown, walletOperation?: unknown, change?: unknown): void => {
    if (restartReservation) throw Error('TRADING_RESTART_RESERVED');
    if (kind && storageDir) getTradingRisk().assert(walletOperation, change);
  };
  const ledgerExists = (directory: string | null | undefined, filename: string): boolean => {
    try {
      if (!lstatSync(join(directory as string, filename)).isFile())
        throw Error('TRADING_RISK_STATE_UNAVAILABLE');
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  };
  const getTradingRisk = (): TradingRiskLike => {
    if (!quantDirectory) throw Error('TRADING_RISK_STATE_UNAVAILABLE');
    tradingRisk ??= new (
      require('../services/quant/trading-risk') as {
        TradingRisk: new (
          directory: string,
          writeAtomic: (file: string, data: unknown) => unknown,
          riskProvider: (options?: { operations?: boolean; scope?: unknown }) => unknown,
        ) => TradingRiskLike;
      }
    ).TradingRisk(
      quantDirectory,
      (file: string, data: unknown) =>
        (
          require('../services/quant') as {
            writeAtomic: (file: string, data: unknown) => unknown;
          }
        ).writeAtomic(file, data),
      (options?: { operations?: boolean; scope?: unknown }) => {
        const wallet =
          runtime.walletService ||
          (ledgerExists(walletDirectory, 'state.json') ? getWallet() : null);
        const exchange =
          runtime.quantService?.exchangeOrders ||
          (ledgerExists(quantDirectory, 'coinbase-orders.json') ? getQuant().exchange() : null);
        const intents = wallet?.pendingTradingIntents() || [];
        const orders = exchange?.pendingTradingOrderRecords() || [];
        const walletAmounts: Map<unknown, unknown> =
          wallet?.pendingTradingAmounts(intents) || new Map();
        const exchangeAmounts: Map<unknown, unknown> =
          exchange?.pendingTradingAmounts(orders) || new Map();
        return {
          wallets: wallet?.pendingTradingOperations(intents) || new Set(),
          exchange: orders.length,
          walletAmounts,
          exchangeAmounts,
          ...(options?.operations && {
            operations: [
              ...(wallet?.tradingRiskOperations(intents, walletAmounts, options.scope) || []),
              ...(exchange?.tradingRiskOperations(orders, exchangeAmounts, options.scope) || []),
            ],
          }),
        };
      },
    );
    return tradingRisk;
  };
  // Lazily create ONE owner for every attached frontend, outside chat/workspace cleanup.
  const getQuant = (): QuantServiceLike => {
    if (!runtime.quantService) {
      if (!quantDirectory) throw new Error('QUANT_STORAGE_UNAVAILABLE');
      const QuantService = (
        require('../services/quant') as {
          QuantService: new (options: Record<string, unknown>) => QuantServiceLike;
        }
      ).QuantService;
      runtime.quantService = new QuantService({
        directory: quantDirectory,
        runtime,
        getWallet: () => getWallet(),
        assertNewRisk,
        tradingRiskStatus: () => getTradingRisk().status(),
        tradingRiskOperations: (input: unknown, scope: unknown) =>
          getTradingRisk().operations(input, scope),
        publish: (event: unknown) => eventBus.publish('agent:session-event', event),
      });
    }
    return runtime.quantService as QuantServiceLike;
  };
  const getWallet = (): WalletServiceLike => {
    if (!runtime.walletService) {
      if (!storageDir) throw new Error('WALLET_STORAGE_UNAVAILABLE');
      const WalletService = (
        require('../services/wallet') as {
          WalletService: new (options: Record<string, unknown>) => WalletServiceLike;
        }
      ).WalletService;
      runtime.walletService = new WalletService({
        directory: walletDirectory as string,
        assertNewRisk,
        needsTradingValuation: () => getTradingRisk().needsWalletValuation(),
        publish: (event: unknown) => eventBus.publish('agent:session-event', event),
        onEmergencyHalt: () => {
          runtime.quantService?.exchangeOrders?.emergencyHalt();
          return runtime.quantService?.liveExecution?.emergencyHalt();
        },
        onExchangeCancel: (latchId: unknown, options: unknown) => {
          if (hasExchangeLedger())
            getQuant().exchange().emergencyCancellation.start(latchId, options);
        },
        exchangeCancelStatus: (latchId: unknown) =>
          runtime.quantService?.exchangeOrders?.emergencyCancellation.status(latchId) ||
          (!hasExchangeLedger()
            ? { phase: 'complete', targeted: 0, canceled: 0, remaining: 0 }
            : null),
      });
      if (runtime.walletService!.emergency.status().cancelExchangeOrders)
        queueMicrotask(() => runtime.walletService?.startExchangeCancellation());
    }
    return runtime.walletService as WalletServiceLike;
  };
  if (
    hasExchangeLedger() &&
    walletDirectory &&
    existsSync(join(walletDirectory, 'live-emergency-stop.json'))
  ) {
    try {
      getWallet();
    } catch {
      /* Report a damaged or inaccessible latch through the Wallet request path. */
    }
  }
  if (
    walletDirectory &&
    existsSync(join(walletDirectory, 'allowance-monitors')) &&
    require('../services/wallet/portfolio-allowance-monitor').PortfolioAllowanceMonitor.shouldStart(
      walletDirectory,
    )
  ) {
    try {
      getWallet();
    } catch {
      /* Wallet initialization errors are surfaced on the next wallet request. */
    }
  }
  if (
    walletDirectory &&
    existsSync(join(walletDirectory, 'browser-control.json')) &&
    require('../services/wallet/browser-connector').WalletBrowserConnector.shouldStart(
      walletDirectory,
    )
  ) {
    void Promise.resolve()
      .then(() => getWallet().browser.start(true))
      .catch(() => {
        /* The connector exposes its startup error through the Wallet panel. */
      });
  }
  const getSuperAgent = (): SuperAgentServiceLike => {
    if (!runtime.superAgentService) {
      if (!storageDir) throw Error('SUPER_STORAGE_UNAVAILABLE');
      const SuperAgentService = (
        require('../services/super-agent') as {
          SuperAgentService: new (options: Record<string, unknown>) => SuperAgentServiceLike;
        }
      ).SuperAgentService;
      runtime.superAgentService = new SuperAgentService({
        directory: join(storageDir, 'superagent'),
        runtime,
        publish: (event: unknown) => eventBus.publish('agent:session-event', event),
      });
      const unsubscribe = eventBus.subscribe('agent:session-event', (event: unknown) => {
        try {
          runtime.superAgentService?.event(event);
        } catch (error) {
          runtime.superAgentService?.fail(error);
        }
      });
      const service = runtime.superAgentService as SuperAgentServiceLike,
        dispose = service.dispose.bind(service);
      service.dispose = async () => {
        unsubscribe();
        await dispose();
      };
    }
    return runtime.superAgentService as SuperAgentServiceLike;
  };
  if (storageDir && existsSync(join(storageDir, 'superagent'))) {
    try {
      getSuperAgent();
    } catch (error) {
      runtime.superAgentError = (error as Error).message;
    }
  }
  if (
    quantDirectory &&
    (existsSync(join(quantDirectory, 'coinbase-orders.json')) ||
      existsSync(join(quantDirectory, 'coinbase-order-watch.json')))
  ) {
    try {
      getQuant().exchange();
    } catch {
      /* The exchange panel surfaces inaccessible order records. */
    }
  }
  if (
    quantDirectory &&
    existsSync(join(quantDirectory, 'state.json')) &&
    require('../services/quant/base-history-recorder').BaseHistoryRecorder.shouldStart(
      quantDirectory,
    )
  ) {
    try {
      getQuant();
    } catch {
      /* Initialization errors surface on the next request. */
    }
  }
  let logManager: LogManagerLike | undefined;
  const getLogManager = (): LogManagerLike => {
    logManager ||= (
      require('../services/log-manager') as {
        createLogManager: (options: Record<string, unknown>) => LogManagerLike;
      }
    ).createLogManager({
      getSettings: () => runtime.getSettings(),
      saveSettings: (patch: unknown) => runtime.saveSettings(patch),
      chooseDirectory: desktopDialogs?.chooseDirectory,
      saveFileDialog: desktopDialogs?.saveFileDialog,
      openPath: desktopDialogs?.openPath,
    });
    return logManager;
  };
  let appDataManager: AppDataManagerLike | undefined;
  const getAppDataManager = (): AppDataManagerLike => {
    if (!storageDir) throw new Error('APPDATA_UNAVAILABLE');
    appDataManager ||= (
      require('../services/app-data-manager') as {
        createAppDataManager: (options: Record<string, unknown>) => AppDataManagerLike;
      }
    ).createAppDataManager({
      userDataDir: storageDir,
      defaultUserDataDir: defaultStorageDir || storageDir,
      workspacesBaseDir,
      getWorkspacesBaseDir,
      defaultWorkspacesBaseDir,
      getSettings: () => runtime.getSettings(),
      saveSettings: (patch: unknown) => runtime.saveSettings(patch),
      onWorkspacesRelocated,
      isBusy: () => runtime.listSessions().some((s) => s.busy),
      reserveTradingRestart: () => dispatch.reserveTradingRestart(),
      chooseDirectory: desktopDialogs?.chooseDirectory,
      openPath: desktopDialogs?.openPath,
      relaunchApp: desktopDialogs?.relaunchApp,
    });
    return appDataManager;
  };
  const dispatch = async function dispatch({
    method,
    args = [],
  }: {
    method?: string;
    args?: unknown[];
  } = {}): Promise<unknown> {
    if (!Array.isArray(args) || args.length > 30) throw new Error('Invalid arguments');
    if (method === 'logs:request') return getLogManager().request(args[0], args[1]);
    if (method === 'appdata:request') return getAppDataManager().request(args[0], args[1]);
    if (method === 'firmware:request') {
      runtime.firmwareService ||= new (
        require('../services/firmware') as {
          FirmwareService: new (options: Record<string, unknown>) => FirmwareServiceLike;
        }
      ).FirmwareService({
        publish: (event: unknown) => eventBus.publish('agent:session-event', event),
      });
      return runtime.firmwareService!.request(args[0], args[1]);
    }
    if (method === 'lean4:request') {
      if (typeof lean4Handler === 'function') return lean4Handler(args[0], args[1]);
      return ipc.invoke('lean4:request', args[0], args[1]);
    }
    if (method === 'superagent:request') return getSuperAgent().request(args[0], args[1]);
    if (method === 'quant:request') {
      if (args[0] === 'risk.status') return getTradingRisk().status();
      if (args[0] === 'risk.operations') return getTradingRisk().operations(args[1]);
      if (args[0] === 'risk.reconcile') {
        const { venue, id } = (args[1] || {}) as { venue?: string; id?: unknown };
        if (
          !['wallet', 'coinbase'].includes(venue as string) ||
          typeof id !== 'string' ||
          !/^[\w:-]{1,128}$/.test(id)
        )
          throw Error('TRADING_RISK_OPERATION_FILTER');
        const signal = AbortSignal.timeout(15000);
        return venue === 'wallet'
          ? getWallet().reconcileTradingOperation(id, signal)
          : getQuant().exchange().request('riskReconcile', { orderId: id }, { signal });
      }
      if (args[0] === 'risk.configure') {
        assertNewRisk();
        return getTradingRisk().configure(args[1]);
      }
      return getQuant().request(args[0], args[1]);
    }
    if (method === 'artifacts:list') return runtime.listArtifacts(args[0]);
    if (method === 'history:manage') return runtime.manageHistory(args[0], args[1]);
    if (method === 'entropy:request') {
      const [action, rawInput = {}] = args;
      const input = rawInput as { id?: unknown; pools?: unknown; activePoolId?: unknown };
      const service = runtime.entropyPools;
      if (!service) throw new Error('ENTROPY_UNAVAILABLE');
      if (action === 'status') return service.report(input.id);
      if (action === 'activity') return service.activity(input.id);
      if (action === 'test') return service.test(input.id);
      if (action === 'save') {
        const pools = (
          require('../services/entropy-pool') as {
            normalizedPools: (pools: unknown) => Array<{ id?: unknown; [key: string]: unknown }>;
          }
        ).normalizedPools(input.pools);
        if (!pools.some(({ id }) => id === input.activePoolId) && input.activePoolId)
          throw new Error('INVALID_ACTIVE_ENTROPY_POOL');
        const current = await runtime.getSettings();
        return (
          await runtime.saveSettings({
            entropy: {
              pools,
              activePoolId: input.activePoolId || '',
              source: input.activePoolId
                ? 'pool'
                : current.entropy?.source === 'pool'
                  ? 'csprng'
                  : current.entropy?.source,
            },
          })
        ).entropy;
      }
      throw new Error('UNKNOWN_ENTROPY_ACTION');
    }
    if (method === 'wallet:request') return getWallet().request(args[0], args[1]);
    if (method === 'snapshot') {
      // A connection probe and a native window only need the owner identity,
      // boot state and event watermark. Do not materialize every transcript.
      const snapshotArgument = args[0] as { metadataOnly?: unknown } | null | undefined;
      const sessions = snapshotArgument?.metadataOnly === true ? [] : runtime.listSessions();
      return {
        sessions,
        views: Object.fromEntries(sessions.map((s) => [s.key, runtime.getView(s.key)])),
        boot: bootState?.() || { ready: true },
        platform: process.platform,
        pid: process.pid,
        trayManaged: Boolean(getTrayManaged?.()),
        backendEngine: activeEngine,
        availableEngines: resolveAvailableEngines(),
        features: featuresForEngine(activeEngine),
      };
    }
    if (method === 'backend:capabilities') {
      return {
        backendEngine: activeEngine,
        availableEngines: resolveAvailableEngines(),
        features: featuresForEngine(activeEngine),
      };
    }
    if (method === 'backend:metrics') {
      const now = Date.now();
      const curCpu = process.cpuUsage();
      let cpuPct = 0;
      if (lastMetricsSample) {
        const elapsedMs = Math.max(1, now - lastMetricsSample.at);
        const deltaUs =
          curCpu.user - lastMetricsSample.cpu.user + (curCpu.system - lastMetricsSample.cpu.system);
        cpuPct = Math.max(0, (deltaUs / (elapsedMs * 1000)) * 100);
      }
      lastMetricsSample = { at: now, cpu: curCpu };
      const rssKiB = Math.round(process.memoryUsage().rss / 1024);
      if (rssKiB > peakRssKiB) peakRssKiB = rssKiB;
      return {
        pid: process.pid,
        type: 'Backend',
        name: 'Node Backend',
        cpu: Number(cpuPct.toFixed(2)),
        memory: rssKiB,
        peak: peakRssKiB,
      };
    }
    if (method === 'backend:switchEngine') {
      if (typeof switchEngine !== 'function') {
        return {
          ok: false,
          code: 'CAPABILITY_UNAVAILABLE',
          error: 'Backend engine switching is unavailable in this host.',
        };
      }
      const opts = (args[0] && typeof args[0] === 'object' ? args[0] : { engine: args[0] }) as {
        engine?: unknown;
        targetEngine?: unknown;
        force?: unknown;
      };
      return switchEngine({
        targetEngine: opts.engine || opts.targetEngine,
        force: Boolean(opts.force),
      });
    }
    if (method === 'settings:catalog')
      return require('./settings-catalog').settingsCatalog(await runtime.getSettings());
    if (method === 'chat:appearance') {
      const settings = await runtime.getSettings();
      const encode = async (
        profile: ProfileSettings = {},
      ): Promise<{ name: string; avatar: string; frame: string }> => {
        const avatar = profile.avatar
          ? (
              (await ipc.invoke('avatar:encodeFile', profile.avatar)) as
                { dataUrl?: string } | null | undefined
            )?.dataUrl || ''
          : '';
        const frame =
          profile.avatarFrame && /^[\w-]+$/.test(profile.avatarFrame)
            ? (
                (await ipc.invoke('avatar-frames:get', profile.avatarFrame)) as
                  { content?: string } | null | undefined
              )?.content || ''
            : '';
        return { name: profile.name || '', avatar, frame };
      };
      const [user, ai, babe] = await Promise.all([
        encode(settings.userProfile),
        encode(settings.aiPersona),
        encode(settings.babe),
      ]);
      return { user, ai, babe, theme: settings.theme, animations: settings.animations !== false };
    }
    if (method === 'boot:state') return bootState?.() || { ready: true };
    if (method === 'desktop:open')
      return desktop ? desktop() : { ok: false, error: 'No graphical environment available' };
    if (method === 'backend:shutdown') return shutdown?.() || { ok: false };
    if (method === 'createSession') {
      const session = runtime.createSession(args[0]);
      return runtime.getSession(session.key);
    }
    if (method === 'ipc:invoke' || method === 'ipc:send') {
      const [channel, ...values] = args as [string, ...unknown[]];
      if (!channels.has(channel) || channel === 'backend:request')
        throw new Error('Unknown capability');
      if (/^backend:remote/.test(channel))
        throw new Error('Remote connections belong to the client');
      // Browser window chrome belongs to the client, not to the server's GUI.
      if (
        /^(window:|tray:|app:renderer-(?:ready|failed)|app:startup-(?:retry|close)|webControl:push|webControl:mirror)/.test(
          channel,
        )
      )
        return null;
      return method === 'ipc:invoke'
        ? ipc.invoke(channel, ...values)
        : ipc.send(channel, ...values);
    }
    if (!methods.has(method as string) || typeof runtime[method as string] !== 'function')
      throw new Error('Unknown backend method');
    return (runtime as Record<string, (...callArgs: unknown[]) => unknown>)[method as string](
      ...args,
    );
  } as BackendDispatchFunction;
  dispatch.reserveTradingRestart = () => {
    assertNewRisk();
    const wallet = (runtime.walletService ||
      (walletDirectory && existsSync(join(walletDirectory, 'state.json')) && getWallet())) as
      WalletServiceLike | null | undefined;
    const exchange = (runtime.quantService?.exchangeOrders ||
      (hasExchangeLedger() && getQuant().exchange())) as
      { hasPendingOrders?: () => unknown } | null | undefined;
    const execution = runtime.quantService?.liveExecution;
    if (wallet?.hasPendingBroadcast?.()) throw Error('UPDATE_TRADING_WALLET_PENDING');
    if (exchange?.hasPendingOrders?.()) throw Error('UPDATE_TRADING_EXCHANGE_PENDING');
    if (execution?.hasRunningPlans?.()) throw Error('UPDATE_TRADING_PLAN_ACTIVE');
    const token = Symbol();
    restartReservation = token;
    return () => {
      if (restartReservation === token) restartReservation = undefined;
    };
  };
  dispatch.remote = require('../services/remote-control').createRemoteControl({
    runtime,
    eventBus,
    bootState,
    storageDir,
    product,
    backendEngine: activeEngine,
    getAvailableEngines: resolveAvailableEngines,
    switchEngine,
  });
  return dispatch;
}

export { createBackendDispatch };
