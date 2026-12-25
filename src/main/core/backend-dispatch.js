/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { createIpcDispatch } = require('./ipc-dispatch');
const { existsSync, lstatSync } = require('node:fs');
const { join } = require('node:path');
const { featuresForEngine, normalizeEngine } = require('../../shared/backend-capabilities');
const { availableEngines } = require('./backend-engine');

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
}) {
  const activeEngine = normalizeEngine(backendEngine);
  const resolveAvailableEngines = () =>
    typeof getAvailableEngines === 'function' ? getAvailableEngines() : availableEngines();
  const channels = new Set(require('../../shared/ipc-capabilities.json'));
  const ipc =
    bridge ||
    createIpcDispatch({
      ipcMain,
      publishEvent: (c, p) => eventBus.publish(c, p),
      subscribe: (c, f) => eventBus.subscribe(c, f),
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
  let restartReservation;
  let tradingRisk;
  const assertNewRisk = (kind, walletOperation, change) => {
    if (restartReservation) throw Error('TRADING_RESTART_RESERVED');
    if (kind && storageDir) getTradingRisk().assert(walletOperation, change);
  };
  const ledgerExists = (directory, filename) => {
    try {
      if (!lstatSync(join(directory, filename)).isFile())
        throw Error('TRADING_RISK_STATE_UNAVAILABLE');
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  };
  const getTradingRisk = () => {
    if (!quantDirectory) throw Error('TRADING_RISK_STATE_UNAVAILABLE');
    return (tradingRisk ??= new (require('../services/quant/trading-risk').TradingRisk)(
      quantDirectory,
      (file, data) => require('../services/quant').writeAtomic(file, data),
      (options) => {
        const wallet =
          runtime.walletService ||
          (ledgerExists(walletDirectory, 'state.json') ? getWallet() : null);
        const exchange =
          runtime.quantService?.exchangeOrders ||
          (ledgerExists(quantDirectory, 'coinbase-orders.json') ? getQuant().exchange() : null);
        const intents = wallet?.pendingTradingIntents() || [];
        const orders = exchange?.pendingTradingOrderRecords() || [];
        const walletAmounts = wallet?.pendingTradingAmounts(intents) || new Map();
        const exchangeAmounts = exchange?.pendingTradingAmounts(orders) || new Map();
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
    ));
  };
  // Lazily create ONE owner for every attached frontend, outside chat/workspace cleanup.
  const getQuant = () => {
    if (!runtime.quantService) {
      if (!quantDirectory) throw new Error('QUANT_STORAGE_UNAVAILABLE');
      runtime.quantService = new (require('../services/quant').QuantService)({
        directory: quantDirectory,
        runtime,
        getWallet: () => getWallet(),
        assertNewRisk,
        tradingRiskStatus: () => getTradingRisk().status(),
        tradingRiskOperations: (input, scope) => getTradingRisk().operations(input, scope),
        publish: (event) => eventBus.publish('agent:session-event', event),
      });
    }
    return runtime.quantService;
  };
  const getWallet = () => {
    if (!runtime.walletService) {
      if (!storageDir) throw new Error('WALLET_STORAGE_UNAVAILABLE');
      runtime.walletService = new (require('../services/wallet').WalletService)({
        directory: walletDirectory,
        assertNewRisk,
        needsTradingValuation: () => getTradingRisk().needsWalletValuation(),
        publish: (event) => eventBus.publish('agent:session-event', event),
        onEmergencyHalt: () => {
          runtime.quantService?.exchangeOrders?.emergencyHalt();
          return runtime.quantService?.liveExecution?.emergencyHalt();
        },
        onExchangeCancel: (latchId, options) => {
          if (hasExchangeLedger())
            getQuant().exchange().emergencyCancellation.start(latchId, options);
        },
        exchangeCancelStatus: (latchId) =>
          runtime.quantService?.exchangeOrders?.emergencyCancellation.status(latchId) ||
          (!hasExchangeLedger()
            ? { phase: 'complete', targeted: 0, canceled: 0, remaining: 0 }
            : null),
      });
      if (runtime.walletService.emergency.status().cancelExchangeOrders)
        queueMicrotask(() => runtime.walletService?.startExchangeCancellation());
    }
    return runtime.walletService;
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
  const getSuperAgent = () => {
    if (!runtime.superAgentService) {
      if (!storageDir) throw Error('SUPER_STORAGE_UNAVAILABLE');
      runtime.superAgentService = new (require('../services/super-agent').SuperAgentService)({
        directory: join(storageDir, 'superagent'),
        runtime,
        publish: (event) => eventBus.publish('agent:session-event', event),
      });
      const unsubscribe = eventBus.subscribe('agent:session-event', (event) => {
        try {
          runtime.superAgentService?.event(event);
        } catch (error) {
          runtime.superAgentService?.fail(error);
        }
      });
      const service = runtime.superAgentService,
        dispose = service.dispose.bind(service);
      service.dispose = async () => {
        unsubscribe();
        await dispose();
      };
    }
    return runtime.superAgentService;
  };
  if (storageDir && existsSync(join(storageDir, 'superagent'))) {
    try {
      getSuperAgent();
    } catch (error) {
      runtime.superAgentError = error.message;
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
  let logManager;
  const getLogManager = () => {
    logManager ||= require('../services/log-manager').createLogManager({
      getSettings: () => runtime.getSettings(),
      saveSettings: (patch) => runtime.saveSettings(patch),
      chooseDirectory: desktopDialogs?.chooseDirectory,
      saveFileDialog: desktopDialogs?.saveFileDialog,
      openPath: desktopDialogs?.openPath,
    });
    return logManager;
  };
  let appDataManager;
  const getAppDataManager = () => {
    if (!storageDir) throw new Error('APPDATA_UNAVAILABLE');
    appDataManager ||= require('../services/app-data-manager').createAppDataManager({
      userDataDir: storageDir,
      defaultUserDataDir: defaultStorageDir || storageDir,
      workspacesBaseDir,
      getWorkspacesBaseDir,
      defaultWorkspacesBaseDir,
      getSettings: () => runtime.getSettings(),
      saveSettings: (patch) => runtime.saveSettings(patch),
      onWorkspacesRelocated,
      isBusy: () => runtime.listSessions().some((s) => s.busy),
      reserveTradingRestart: () => dispatch.reserveTradingRestart(),
      chooseDirectory: desktopDialogs?.chooseDirectory,
      openPath: desktopDialogs?.openPath,
      relaunchApp: desktopDialogs?.relaunchApp,
    });
    return appDataManager;
  };
  const dispatch = async function dispatch({ method, args = [] } = {}) {
    if (!Array.isArray(args) || args.length > 30) throw new Error('Invalid arguments');
    if (method === 'logs:request') return getLogManager().request(args[0], args[1]);
    if (method === 'appdata:request') return getAppDataManager().request(args[0], args[1]);
    if (method === 'firmware:request') {
      runtime.firmwareService ||= new (require('../services/firmware').FirmwareService)({
        publish: (event) => eventBus.publish('agent:session-event', event),
      });
      return runtime.firmwareService.request(args[0], args[1]);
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
        const { venue, id } = args[1] || {};
        if (
          !['wallet', 'coinbase'].includes(venue) ||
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
      const [action, input = {}] = args;
      const service = runtime.entropyPools;
      if (!service) throw new Error('ENTROPY_UNAVAILABLE');
      if (action === 'status') return service.report(input.id);
      if (action === 'activity') return service.activity(input.id);
      if (action === 'test') return service.test(input.id);
      if (action === 'save') {
        const pools = require('../services/entropy-pool').normalizedPools(input.pools);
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
      const sessions = args[0]?.metadataOnly === true ? [] : runtime.listSessions();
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
    if (method === 'backend:switchEngine') {
      if (typeof switchEngine !== 'function') {
        return {
          ok: false,
          code: 'CAPABILITY_UNAVAILABLE',
          error: 'Backend engine switching is unavailable in this host.',
        };
      }
      const opts = args[0] && typeof args[0] === 'object' ? args[0] : { engine: args[0] };
      return switchEngine({
        targetEngine: opts.engine || opts.targetEngine,
        force: Boolean(opts.force),
      });
    }
    if (method === 'settings:catalog')
      return require('./settings-catalog').settingsCatalog(await runtime.getSettings());
    if (method === 'chat:appearance') {
      const settings = await runtime.getSettings();
      const encode = async (profile = {}) => {
        const avatar = profile.avatar
          ? (await ipc.invoke('avatar:encodeFile', profile.avatar))?.dataUrl || ''
          : '';
        const frame =
          profile.avatarFrame && /^[\w-]+$/.test(profile.avatarFrame)
            ? (await ipc.invoke('avatar-frames:get', profile.avatarFrame))?.content || ''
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
      const [channel, ...values] = args;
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
    if (!methods.has(method) || typeof runtime[method] !== 'function')
      throw new Error('Unknown backend method');
    return runtime[method](...args);
  };
  dispatch.reserveTradingRestart = () => {
    assertNewRisk();
    const wallet =
      runtime.walletService ||
      (walletDirectory && existsSync(join(walletDirectory, 'state.json')) && getWallet());
    const exchange =
      runtime.quantService?.exchangeOrders || (hasExchangeLedger() && getQuant().exchange());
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

module.exports = { createBackendDispatch };
