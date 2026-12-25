/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
require('../main/services/tls-trust').enforceNodeTrustLazily();
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const os = require('node:os') as typeof import('node:os');
const crypto = require('node:crypto') as typeof import('node:crypto');
interface RemoteModule {
  atomic(file: string, value: unknown): unknown;
  read(file: string, fallback?: unknown): unknown;
  record(value: unknown): value is Record<string, unknown>;
  RemoteError: new (reason: string, message?: string, data?: object) => Error;
  ToolRegistry: unknown;
}
const { atomic, read, record, RemoteError, ToolRegistry } =
  require('../../packages/remote') as RemoteModule;
const { createEventBus } = require('../main/core/event-bus') as {
  createEventBus: () => EventBusLike;
};
const { createApiFacade } = require('../preload/api-facade');
const { createAgentRuntime } = require('../main/agent-runtime');
const { createBackendDispatch } = require('../main/core/backend-dispatch');
const { BackendServer } = require('../main/core/backend-server');
const { rendererPath } = require('../shared/repo-paths') as {
  rendererPath: (...segments: string[]) => string;
};

declare const CIBYP_AVATAR_FRAMES: Record<string, string>;

interface EventBusLike {
  publish(channel: string, payload: unknown): unknown;
  subscribe(channel: string, listener: (payload: unknown) => void): () => void;
}

type HostBind = (channel: string, handler: (...args: any[]) => unknown) => void;
type RegistryHandler = (event: unknown, ...args: any[]) => unknown;
type BridgeListener = (...args: unknown[]) => unknown;

interface RegistryLike {
  handle(channel: string, handler: RegistryHandler): void;
}

interface HostBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  send(channel: string, ...args: unknown[]): void;
  on(channel: string, fn: BridgeListener): void;
  off(channel: string, fn: BridgeListener): void;
  removeListener(channel: string, fn: BridgeListener): void;
}

interface RuntimeToolSchema {
  type?: string;
  function: {
    name: string;
    description?: string;
    parameters?: unknown;
    [key: string]: unknown;
  };
}

interface AgentLike {
  workspacePath: string;
  sessionKey?: string;
  usesToolDiscovery?: () => boolean;
  getRuntimeToolSchemas: () => RuntimeToolSchema[];
  executeTool: (name: string, args: Record<string, unknown>, invocation: unknown) => unknown;
  requestApproval(name: string, args: unknown): unknown;
  _sandboxMode(): string;
  [key: string]: unknown;
}

interface SessionLike {
  key: string;
  workspacePath?: string;
  busy?: boolean;
  profile?: string;
  conversationId?: string;
  mode?: string;
  title?: string;
  status?: string;
  agent?: AgentLike;
  [key: string]: unknown;
}

interface RuntimeLike {
  sessions: Map<string, SessionLike>;
  listSessions(): SessionLike[];
  dispose(): Promise<unknown> | unknown;
  persistInterruptedSessions(): Promise<unknown> | unknown;
  close(key: string): Promise<unknown> | unknown;
  [key: string]: unknown;
}

interface ServerAddress {
  host?: string;
  port?: number;
  [key: string]: unknown;
}

interface BackendServerLike {
  address?: ServerAddress;
  start(options: { host: string; port: number; deferRoutes?: boolean }): Promise<ServerAddress>;
  stop(): Promise<unknown> | unknown;
}

interface RemoteControlLike {
  tools: { active: number; [key: string]: unknown };
  devices: unknown;
  register(
    name: string,
    scope: string,
    handler: (params: unknown, principal: unknown) => unknown,
    options?: { write?: boolean },
  ): unknown;
  handle(
    request: { jsonrpc: string; id: string; method: string; params?: unknown },
    principal: { id: string; scopes: string[] },
  ): Promise<{
    result?: unknown;
    error?: { message?: string; data?: { reason?: unknown } };
  }>;
  close(): void;
}

interface DispatchLike {
  remote: RemoteControlLike;
  reserveTradingRestart(): () => void;
  [key: string]: unknown;
}

interface WorkspaceLifecycle {
  relocateRoot?: (prev: string, next: string) => unknown;
  cleanup(options: { shutdown: boolean }): unknown;
}

interface ProductInfo {
  name?: string;
  version?: string;
  [key: string]: unknown;
}

interface NodeRuntimePlugin {
  id: string;
  entry: string;
  config?: Record<string, unknown>;
}

interface UpdateResult {
  ok?: boolean;
  [key: string]: unknown;
}

interface UpdateAdapter {
  status?: (report: (value: unknown) => void) => unknown;
  check?: (report: (value: unknown) => void) => unknown;
  download?: (report: (value: unknown) => void) => unknown;
  install?: (
    report: (value: unknown) => void,
  ) => Promise<UpdateResult | null | undefined> | UpdateResult | null | undefined;
}

interface NodeSettings {
  runtime: { location?: string; [key: string]: unknown };
  sessions?: { maxConcurrent?: number; [key: string]: unknown };
  logging?: unknown;
  proxy?: unknown;
  workspace?: { baseDir?: unknown; [key: string]: unknown };
  theme: { customCss?: unknown; customCssEnabled?: unknown; [key: string]: unknown };
  mcp?: { servers?: Array<{ autoConnect?: unknown; [key: string]: unknown }> };
  entropy?: { source?: unknown; [key: string]: unknown };
  llm: {
    provider?: string;
    pool?: Array<{ id?: string; provider?: string; apiKey?: string; [key: string]: unknown }>;
    [key: string]: unknown;
  };
  budget?: { subscriptionDisplay?: unknown; [key: string]: unknown };
  decision?: unknown;
  language?: string;
  [key: string]: unknown;
}

interface NodeRuntimeOptions {
  dataDir?: string;
  workspaceRoot?: string;
  settings?: Partial<NodeSettings> & Record<string, unknown>;
  product?: ProductInfo;
  plugins?: NodeRuntimePlugin[];
  updateAdapter?: UpdateAdapter | null;
  lock?: boolean;
  switchEngine?: (options: { targetEngine: unknown; force: boolean }) => unknown;
  getAvailableEngines?: () => unknown;
}

interface DecisionCallParams {
  usage?: unknown;
  state?: unknown;
  questions?: unknown;
  sessionKey?: unknown;
  assets?: unknown;
  instructions?: unknown;
  options?: unknown;
  criteria?: unknown;
  [key: string]: unknown;
}

interface SubscriptionUsageOptions {
  poolEntryId?: unknown;
  provider?: string;
  force?: boolean;
  includeWindows?: boolean;
  [key: string]: unknown;
}

interface SubscriptionUsageResult {
  ok?: unknown;
  subscription?: unknown;
  windows?: unknown[];
  [key: string]: unknown;
}

interface TarotSpread {
  id?: string;
  cardCount: number;
  positions?: unknown[];
  [key: string]: unknown;
}

interface TarotCard {
  [key: string]: unknown;
}

interface TarotTools {
  tarotSpreads: TarotSpread[];
  getTrngDraw(...args: unknown[]): unknown;
  drawTarotSpreadCSPRNG(...args: unknown[]): TarotCard[];
  drawTarotSpreadTRNG(...args: unknown[]): Promise<TarotCard[]>;
}

interface Lean4InstanceLike {
  service: {
    dispose(): unknown;
  };
  handleRequest: (...args: unknown[]) => unknown;
}

interface StartOptions {
  host?: string;
  port?: number;
  token?: string;
  config?: Record<string, unknown>;
}

function merge<T extends Record<string, unknown>>(base: T, patch: unknown): T {
  if (!record(patch)) throw new TypeError('Settings must be an object');
  const target = base as Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key))
      throw new TypeError('Invalid settings key');
    target[key] = record(value)
      ? merge(record(target[key]) ? (target[key] as Record<string, unknown>) : {}, value)
      : structuredClone(value);
  }
  return base;
}
function confinePath(root: string, value: string): string {
  const canonical = (target: string): string => {
    let existing = path.resolve(target),
      suffix: string[] = [];
    while (!fs.existsSync(existing)) {
      const parent = path.dirname(existing);
      if (parent === existing) throw new RemoteError('FORBIDDEN');
      suffix.unshift(path.basename(existing));
      existing = parent;
    }
    return path.resolve(fs.realpathSync(existing), ...suffix);
  };
  const base = canonical(root),
    target = canonical(path.resolve(root, value));
  const relative = path.relative(base, target);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
    throw new RemoteError('FORBIDDEN', 'Path is outside the session workspace');
  return target;
}

/** A real Node host. No Electron import, fake BrowserWindow, or desktop main entry. */
async function createNodeRuntime({
  dataDir,
  workspaceRoot,
  settings: initial = {},
  product,
  plugins = [],
  updateAdapter,
  lock = true,
  switchEngine,
  getAvailableEngines,
}: NodeRuntimeOptions = {}) {
  if (!dataDir) throw new TypeError('dataDir is required');
  dataDir = path.resolve(dataDir);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const ownership = lock
    ? await require('../main/core/instance-lock').acquireInstanceLock(dataDir, 'mini')
    : null;
  if (ownership && !ownership.acquired)
    throw new Error('This profile is already running; connect to its existing backend');
  try {
    let server: BackendServerLike | undefined,
      runtime: RuntimeLike,
      dispatch: DispatchLike,
      disposeFacade: (() => void) | undefined,
      unpublish: (() => void) | undefined;
    const eventBus = createEventBus();
    const publish = (channel: string, value: unknown) => eventBus.publish(channel, value);
    const handlers = new Map<string, RegistryHandler>(),
      subscriptions = new Map<BridgeListener, () => void>();
    const registry: RegistryLike = {
      handle(channel, handler) {
        if (handlers.has(channel)) throw new Error('Duplicate host capability: ' + channel);
        handlers.set(channel, handler);
      },
    };
    const bind: HostBind = (channel, fn) =>
      registry.handle(channel, (_event, ...args) => fn(...args));
    const bridge: HostBridge = {
      async invoke(channel, ...args) {
        const handler = handlers.get(channel);
        if (!handler)
          throw new RemoteError('CAPABILITY_UNAVAILABLE', 'Unavailable on this host: ' + channel);
        return handler({ sender: null }, ...args);
      },
      send(channel, ...args) {
        bridge
          .invoke(channel, ...args)
          .catch((error: unknown) =>
            publish('host:error', { channel, message: (error as Error).message }),
          );
      },
      on(channel, fn) {
        const off = eventBus.subscribe(channel, (payload) => fn({}, payload));
        subscriptions.set(fn, off);
      },
      off(_channel, fn) {
        subscriptions.get(fn)?.();
        subscriptions.delete(fn);
      },
      removeListener(channel, fn) {
        this.off(channel, fn);
      },
    };
    const file = (name: string) => path.join(dataDir, name + '.json');
    const defaults = require('../main/settings/defaults')({
      DEFAULT_DECISION_SETTINGS: require('../main/decision-service').DEFAULT_DECISION_SETTINGS,
    }).DEFAULT_SETTINGS;
    const iterationSettings = require('../shared/agent-iterations');
    let settings: NodeSettings = merge(
      merge(defaults, iterationSettings.migrate(read(file('settings'), {}))),
      iterationSettings.migrate(initial),
    );
    settings.runtime = { ...settings.runtime, location: 'host' };
    try {
      const appLog = require('../main/app-log');
      if (!appLog.getLogDir()) {
        appLog.initLogging({ logDir: path.join(dataDir, 'logs'), config: settings.logging });
      }
    } catch {
      /* ignore */
    }
    const netProxy = require('../main/net-proxy');
    const networkPrivacy = new (require('../main/services/network-privacy').NetworkPrivacy)({
      app: { getPath: () => dataDir },
      settings: () => settings,
      publish,
      proxy: netProxy,
    });
    async function applyNetworkPrivacy() {
      networkPrivacy.configure();
      netProxy.install();
      await netProxy.setConfig(settings.proxy);
    }
    await applyNetworkPrivacy();
    bind('privacyTor:start', () => networkPrivacy.start());
    bind('privacyTor:stop', () => networkPrivacy.stop());
    bind('privacyTor:status', () => networkPrivacy.status());
    if (
      !initial.sessions?.maxConcurrent &&
      !(read(file('settings'), {}) as NodeSettings).sessions?.maxConcurrent
    )
      settings.sessions = { ...settings.sessions, maxConcurrent: 1 };
    const getSettings = (): NodeSettings => settings;
    const extensions = require('./node-extensions').createNodeExtensions({
      dataDir,
      bind,
      bridge,
      eventBus,
      getRuntime: () => runtime,
      getSettings,
      publish,
      plugins,
    });
    const persistSettings = () => atomic(file('settings'), settings);
    const saveJSON = (name: string, value: unknown) => atomic(name, value);
    const loadJSON = (name: string, fallback: unknown) => read(name, fallback);
    const defaultWorkspaceBase: string = path.resolve(
      workspaceRoot || path.join(dataDir, 'workspaces'),
    );
    let workspaceBase: string =
      settings.workspace?.baseDir &&
      typeof settings.workspace.baseDir === 'string' &&
      settings.workspace.baseDir.trim()
        ? path.resolve(settings.workspace.baseDir.trim())
        : defaultWorkspaceBase;
    const historyDir = path.join(dataDir, 'history'),
      babeHistoryDir = path.join(dataDir, 'babe-history'),
      imagesDir = path.join(dataDir, 'images');
    for (const directory of [historyDir, babeHistoryDir, imagesDir])
      fs.mkdirSync(directory, { recursive: true });
    let getCodeHistoryDir!: (...args: unknown[]) => unknown,
      workspaceLifecycle!: WorkspaceLifecycle,
      ensureWorkspaceMaterializedSync: ((dirPath: string) => unknown) | undefined,
      isLazyWorkspace: ((dirPath: string) => unknown) | undefined;
    const history = require('../main/services/history')({
      path,
      fs,
      dataDir,
      imagesDir,
      historyDir,
      babeHistoryDir,
      loadJSON,
      saveJSON,
      getSettings,
      scheduleSettingsPersist: persistSettings,
      ipcMain: registry,
      getCodeHistoryDir: (...args: unknown[]) => getCodeHistoryDir(...args),
    });
    // Register the shared workspace/history services with explicit platform capabilities.
    ({ getCodeHistoryDir, workspaceLifecycle, ensureWorkspaceMaterializedSync, isLazyWorkspace } =
      require('../main/ipc/workspaces')({
        ipcMain: registry,
        path,
        fs,
        getSettings,
        workspacesBaseDir: workspaceBase,
        getWorkspacesBaseDir: () => workspaceBase,
        lifecycleFile: path.join(dataDir, 'workspaces.json'),
        historyDirectories: [historyDir, babeHistoryDir, path.join(dataDir, 'code-history')],
        activeWorkspaces: () =>
          runtime
            ?.listSessions()
            .map((session) => session.workspacePath)
            .filter(Boolean) || [],
        busyWorkspaces: () =>
          runtime
            ?.listSessions()
            .filter((session) => session.busy)
            .map((session) => session.workspacePath)
            .filter(Boolean) || [],
        app: { getPath: () => workspaceBase },
        vmService: { runtime: { location: 'host' } },
        dialog: {
          showOpenDialog: async () => {
            throw new RemoteError(
              'CAPABILITY_UNAVAILABLE',
              'Use workspace.bind on a remote client',
            );
          },
        },
        getMainWindow: () => null,
        shell: {
          openPath: async () => {
            throw new RemoteError('CAPABILITY_UNAVAILABLE');
          },
        },
        hasDesktop: () => false,
        openDirectory: async () => ({ ok: false, error: 'No graphical environment' }),
        scheduleSettingsPersist: persistSettings,
        persistSettings,
        saveJSON,
        ...history,
      }));
    for (const action of ['list', 'get', 'save', 'delete', 'rename']) {
      bind('babeHistory:' + action, (...args) => {
        const id = action === 'save' ? args[0]?.id : args[0];
        const target = id
          ? require('../main/core/data-path').dataPath(babeHistoryDir, id, '.json')
          : null;
        if (action === 'list')
          return fs
            .readdirSync(babeHistoryDir)
            .filter((v) => v.endsWith('.json'))
            .map((v) => {
              const value = read(path.join(babeHistoryDir, v), {}) as Record<string, unknown>;
              return { id: v.slice(0, -5), title: value.title, updatedAt: value.updatedAt };
            });
        if (action === 'get') return read(target, null);
        if (action === 'save') atomic(target, args[0]);
        if (action === 'delete') fs.rmSync(target, { force: true });
        if (action === 'rename') {
          const value = read(target, null) as Record<string, unknown> | null;
          if (value) atomic(target, { ...value, title: args[1] });
        }
        return { ok: true };
      });
    }
    const encoding = require('../main/file-encoding');
    const files = require('../main/ipc/files')({
      ipcMain: registry,
      fs,
      path,
      ...encoding,
      getSettings: () => settings,
      searchWorkerEntry: __filename,
      isLazyWorkspace: (dirPath: string) => isLazyWorkspace?.(dirPath),
    });
    bind('fs:saveUploadedFile', (name, data) => {
      name = path.basename(String(name || '')).replace(/[\x00-\x1f:*?"<>|]/g, '_');
      if (!name || name === '.' || name === '..' || name.length > 240)
        throw new RemoteError('INVALID_PARAMS');
      let bytes: Buffer;
      if (typeof data === 'string') {
        const match = /^data:[^;]*;base64,([A-Za-z0-9+/]*={0,2})$/.exec(data);
        if (!match || match[1].length > 12 * 1024 * 1024) throw new RemoteError('INVALID_PARAMS');
        bytes = Buffer.from(match[1], 'base64');
      } else bytes = Buffer.from(data);
      if (bytes.length > 8 * 1024 * 1024) throw new RemoteError('PAYLOAD_TOO_LARGE');
      const directory = path.join(dataDir, 'attachments');
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      const target = path.join(directory, crypto.randomUUID() + '_' + name);
      fs.writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 });
      return { ok: true, path: target, name, isImage: /\.(png|jpe?g|gif|webp|avif)$/i.test(name) };
    });
    bind('filePicker:download', async (target) => {
      const stat = await fs.promises.stat(target);
      if (!stat.isFile() || stat.size > 8 * 1024 * 1024) throw new RemoteError('PAYLOAD_TOO_LARGE');
      return { ok: true, name: path.basename(target), bytes: await fs.promises.readFile(target) };
    });
    bind('settings:get', () => structuredClone(settings));
    const applySettings = (changes: unknown) => {
      const next: NodeSettings = merge(
        structuredClone(settings),
        iterationSettings.migrate(changes),
      );
      if (next.runtime?.location !== 'host')
        throw new RemoteError('CAPABILITY_UNAVAILABLE', 'Mini executes on its host');
      atomic(file('settings'), next);
      settings = next;
      applyNetworkPrivacy().catch((error: unknown) =>
        publish('host:error', { message: (error as Error).message }),
      );
      publish('settings:changed', settings);
      return { ok: true };
    };
    bind('settings:set', applySettings);
    require('../main/services/settings-assistant').registerSettingsAssistant(bind, {
      getSettings,
      update: applySettings,
    });
    bind('theme:get', () => settings.theme);
    bind('app:reset-custom-css', () => {
      applySettings({
        theme: { ...(settings.theme || {}), customCss: '', customCssEnabled: false },
      });
      return { ok: true };
    });
    let _frames: Record<string, string> | null = null;
    const getFrames = (): Record<string, string> => {
      if (_frames) return _frames;
      _frames =
        typeof CIBYP_AVATAR_FRAMES === 'undefined'
          ? Object.fromEntries(
              fs
                .readdirSync(rendererPath('assets', 'avatar-frames'))
                .filter((name) => name.endsWith('.svg'))
                .map((name): [string, string] => [
                  path.basename(name, '.svg'),
                  fs.readFileSync(rendererPath('assets', 'avatar-frames', name), 'utf8'),
                ]),
            )
          : CIBYP_AVATAR_FRAMES;
      return _frames;
    };
    bind('avatar-frames:list', () => ({
      ok: true,
      frames: Object.keys(getFrames()).map((id) => ({ id, file: id + '.svg' })),
    }));
    bind('avatar-frames:get', (id) => {
      const frames = getFrames();
      return typeof id === 'string' && Object.hasOwn(frames, id)
        ? { ok: true, content: frames[id] }
        : { ok: false };
    });
    bind('avatar:encodeFile', (source) => {
      try {
        if (typeof source !== 'string') return { ok: false };
        if (/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(source))
          return source.length <= 512 * 1024 ? { ok: true, dataUrl: source } : { ok: false };
        const target = confinePath(path.join(dataDir, 'avatars'), source);
        const stat = fs.statSync(target),
          mime = (
            {
              '.png': 'image/png',
              '.jpg': 'image/jpeg',
              '.jpeg': 'image/jpeg',
              '.webp': 'image/webp',
              '.gif': 'image/gif',
            } as Record<string, string>
          )[path.extname(target).toLowerCase()];
        if (!mime || !stat.isFile() || stat.size > 384 * 1024) return { ok: false };
        return {
          ok: true,
          dataUrl: `data:${mime};base64,${fs.readFileSync(target).toString('base64')}`,
        };
      } catch {
        return { ok: false };
      }
    });
    for (const [channel, action] of [
      ['status', 'status'],
      ['check', 'check'],
      ['start', 'download'],
      ['install', 'install'],
    ] as const)
      bind('updates:' + channel, async () => {
        if (!updateAdapter?.[action])
          throw new RemoteError(
            'CAPABILITY_UNAVAILABLE',
            'Updates are not configured for this host',
          );
        const report = (value: unknown) => publish('updates:state', value);
        if (action !== 'install') return updateAdapter![action]!(report);
        if (runtime.listSessions().some((session) => session.busy))
          return { ok: false, error: 'Stop running tasks before restarting to install' };
        let release: (() => void) | undefined;
        try {
          release = dispatch.reserveTradingRestart();
        } catch (error) {
          return { ok: false, ...require('../main/services/update-restart').restartDenial(error) };
        }
        let result: UpdateResult | null | undefined;
        try {
          result = await updateAdapter!.install!(report);
          return result;
        } finally {
          if (!result?.ok) release!();
        }
      });
    bind('runtime:getLocation', () => ({ location: 'host' }));
    bind('app:startup-runtime', () => ({ ok: true, location: 'host' }));
    bind('app:is-no-tarot-build', () => false);
    bind('system:fullInfo', () => ({
      platform: process.platform,
      arch: process.arch,
      hostname: os.hostname(),
      cpus: os.cpus().length,
      totalMemory: os.totalmem(),
    }));
    bind('system:info', () => ({ platform: process.platform, arch: process.arch }));
    bind('webControl:setWorkDir', () => null);
    const skills = require('../main/services/skill-store').createSkillStore({
      directory: path.join(dataDir, 'skills'),
      load: read,
      save: atomic,
      changed: () => publish('skills:changed', {}),
    });
    bind('skills:list', () => skills.list());
    bind('skills:create', (value) => skills.create(value));
    bind('skills:update', (id, value) => skills.update(id, value));
    bind('skills:delete', (id) => skills.remove(id));
    let _tarot: TarotTools | null = null;
    const getTarot = (): TarotTools => (_tarot ||= require('../main/tarot-tools') as TarotTools);
    const entropyPools = new (require('../main/services/entropy-pool').EntropyPools)({
      getSettings,
      hardware: (...args: unknown[]) => getTarot().getTrngDraw(...args),
    });
    bind('tarot:draw', async (options) => {
      const tarot = getTarot();
      const spread =
        tarot.tarotSpreads.find((value: TarotSpread) => value.id === options?.spread) ||
        tarot.tarotSpreads[0];
      let cards: TarotCard[];
      if (settings.entropy?.source === 'pool' && entropyPools.selection()) {
        const mixed = await entropyPools.use(undefined, options?.context || '', (random: unknown) =>
          tarot.drawTarotSpreadCSPRNG(spread.cardCount, random, 'Entropy pool'),
        );
        cards = mixed.result;
      } else if (settings.entropy?.source === 'trng') {
        cards = await tarot
          .drawTarotSpreadTRNG(spread.cardCount, settings.entropy)
          .catch(() => tarot.drawTarotSpreadCSPRNG(spread.cardCount));
      } else cards = tarot.drawTarotSpreadCSPRNG(spread.cardCount);
      return cards.length === 1
        ? cards[0]
        : {
            spread,
            cards: cards.map((card, index) => ({
              ...card,
              position: spread.positions![index],
            })),
          };
    });
    const todo = new (require('../main/services/todo-service').TodoService)({
      file: file('todos'),
      changed: (value: unknown) => publish('todo:state', value),
    });
    await todo.ready;
    bind('todo:get', () => todo.get());
    bind('todo:mutate', (args) => todo.mutate(args));
    const babe = new (require('../main/services/babe-relationship').BabeRelationship)({
      file: file('babe-relationship'),
      getSettings,
      publish,
    });
    for (const action of ['get', 'context', 'begin', 'complete', 'edit'])
      bind('babe-relationship:' + action, (...args) =>
        babe[action === 'get' ? 'snapshot' : action](...args),
      );
    const budget = require('../main/services/budget')({
      getSettings,
      calculateTokenCost: require('../shared/generated/pricing.cjs').calculateTokenCost,
    });
    const {
      DecisionService,
      normalizeDecisionSettings,
      DEFAULT_MODEL,
    } = require('../main/decision-service');
    const { PROVIDERS: SYSTEM_ONE_PROVIDERS } = require('../main/services/system-one-protocol');
    const decision = new DecisionService({ getSettings, persistSettings });
    bind('decision:call', (p: DecisionCallParams = {}) => {
      if (p.usage && !decision.enabledFor(p.usage)) return { ok: false, error: 'Usage disabled' };
      return decision.call(p.state, p.questions, {
        sessionKey: p.sessionKey,
        assets: p.assets,
        usage: p.usage,
      });
    });
    for (const action of ['noul', 'choice', 'score', 'box'])
      bind('decision:' + action, (p: DecisionCallParams = {}) => {
        if (p.usage && !decision.enabledFor(p.usage))
          return { value: null, error: 'System One usage is disabled' };
        if (action === 'noul') return decision.noul(p.state, p.instructions, p);
        if (action === 'choice') return decision.choice(p.state, p.options, p.instructions, p);
        if (action === 'box') return decision.box(p.state, p.instructions, p.assets, p);
        return decision.score(p.state, p.instructions, p.criteria, p);
      });
    bind('decision:models', () => decision.models());
    bind('decision:test', () => decision.test());
    bind('decision:status', () => {
      const config = normalizeDecisionSettings(settings.decision);
      const today = new Date().toISOString().slice(0, 10);
      return {
        ok: true,
        enabled: config.enabled,
        provider: config.provider,
        model: config.model || DEFAULT_MODEL[config.provider] || '',
        capabilities: config.capabilities,
        usages: config.usages,
        callsToday: config.usage?.date === today ? config.usage.calls || 0 : 0,
        dailyMaxCalls: config.dailyMaxCalls,
        providers: SYSTEM_ONE_PROVIDERS,
      };
    });
    const ocHeaders = require('../main/opencode-headers');
    ocHeaders.setOpenCodeSessionStore(file('opencode-sessions'));
    ocHeaders.refreshOpenCodeVersion().catch(() => {});
    const llmRetry = require('../main/llm-retry'),
      reqLog = require('../main/req-log');
    const accounts = new (require('../main/services/chatgpt-accounts').ChatGPTAccounts)({
      file: file('accounts'),
      openExternal: async (url: string) => publish('account:login-url', { url }),
      onChange: (value: unknown) => publish('account:changed', value),
    });
    const claudeAccounts = require('../main/ipc/claude')({
      ipcMain: registry,
      dataDir,
      publishEvent: publish,
    });
    bind('llm:pluginProviders', async () => ({
      ok: true,
      providers: await extensions.models.providers(),
    }));
    const subscriptionUsage = require('../main/services/subscription-usage');
    const goUsage = new subscriptionUsage.GoUsage();
    bind('subscription:usage', async (options: SubscriptionUsageOptions = {}) => {
      const settings = getSettings();
      const entry = settings.llm.pool?.find((e) => e.id === options.poolEntryId) || settings.llm;
      const provider = options.provider || entry.provider;
      const mode = subscriptionUsage.MODES.includes(settings.budget?.subscriptionDisplay)
        ? settings.budget!.subscriptionDisplay
        : 'urgent';
      let result: SubscriptionUsageResult;
      const plugin = provider?.startsWith('dsh:')
        ? (await extensions.models.providers()).find((p: { id?: string }) => p.id === provider)
        : null;
      const isSubscription =
        ['claude-subscription', 'chatgpt-codex', 'opencode-go'].includes(provider!) ||
        plugin?.billingMode === 'subscription';
      if (!isSubscription) result = { ok: true, subscription: false, windows: [] };
      else if (mode === 'api-equivalent' && !options.includeWindows)
        result = { ok: true, windows: [] };
      else if (provider?.startsWith('dsh:'))
        result = await extensions.models.usage(provider, { force: options.force === true });
      else if (provider === 'claude-subscription') result = claudeAccounts.limits();
      else if (provider === 'chatgpt-codex')
        result = subscriptionUsage.normalizeCodex(await accounts.limits(options.force === true));
      else if (provider === 'opencode-go')
        result = await goUsage.read(entry.apiKey || '', options.force === true);
      else result = { ok: true, subscription: false, windows: [] };
      const value = {
        ...result,
        provider,
        mode,
        subscription: result.subscription !== false,
        selected: subscriptionUsage.selectWindow(result.windows || [], mode),
      };
      return {
        ...value,
        indicator: require('../shared/usage-indicator').formatUsage(value, settings.language),
      };
    });
    for (const [action, handler] of Object.entries({
      status: () => accounts.status(),
      login: (id: unknown) => accounts.login(id),
      cancel: () => {
        accounts.cancelLogin();
        return { ok: true };
      },
      switch: (id: unknown) => accounts.switchAccount(id),
      logout: (id: unknown) => accounts.logout(id),
      models: () => accounts.models(),
      limits: () => accounts.limits(),
    }))
      bind('chatgpt:' + action, handler);
    require('../main/ipc/llm')({
      path,
      fs,
      dataDir,
      loadJSON,
      ipcMain: registry,
      getSettings,
      LLMProviders: require('../main/llm-providers'),
      logTs: reqLog.ts,
      maskLogUrl: reqLog.maskUrl,
      logSnippet: reqLog.snippet,
      ...budget,
      normalizeMessagesForThinking: (messages: Array<Record<string, unknown>>) =>
        messages.map(({ metadata, ...message }: Record<string, unknown>) =>
          message.reasoning != null && message.reasoning_content === undefined
            ? { ...message, reasoning_content: message.reasoning, reasoning: undefined }
            : message,
        ),
      getMainWindow: () => null,
      publishEvent: publish,
      ...llmRetry,
      persistSettings,
      augmentRequest: (messages: unknown, options: unknown) =>
        extensions.augment(messages, options),
      broadcastUsageChanged: () => publish('usage:changed', {}),
      ocHeaders: require('../main/opencode-headers'),
      chatGPTAccounts: accounts,
      claudeAccounts,
      pluginModels: extensions.models,
    });
    const memory = new (require('../main/services/automatic-memory').AutomaticMemory)({
      file: file('automatic-memory'),
      getSettings,
      publish,
      chat: (messages: unknown, options: unknown) => bridge.invoke('llm:chat', messages, options),
    });
    for (const action of ['list', 'edit', 'remove', 'recall', 'observe'])
      bind('automatic-memory:' + action, (...args) =>
        memory[action === 'list' ? 'snapshot' : action](...args),
      );
    const jobs = new (require('../main/services/shell-jobs').ShellJobs)({
      isVmOperation: () => false,
      getVmService: () => null,
      ensureWorkspaceDir: (dirPath: string) => ensureWorkspaceMaterializedSync?.(dirPath),
      confine: (mode: unknown, cwd: unknown, argv: unknown) =>
        require('../main/sandbox-runner').confine(argv, { mode, workspaceRoot: cwd }),
    });
    bind('code:runShell', (...args) => jobs.run(...args));
    const mcp = require('../main/mcp-service')({
      ipcMain: registry,
      getSettings,
      persist: persistSettings,
      appVersion: product?.version || '0.1.0',
      getVmService: () => null,
      notifyRenderer: (value: unknown) => publish('mcp:servers-changed', value),
    });
    const terminals = require('../main/terminal-service')({
      ipcMain: registry,
      getMainWindow: () => null,
      getSettings,
      getVmService: () => null,
      ensureWorkspaceDir: (dirPath: string) => ensureWorkspaceMaterializedSync?.(dirPath),
      publishEvent: publish,
      selectShellBinary: async () => {
        throw new RemoteError('CAPABILITY_UNAVAILABLE', 'Set terminal.customShellPath explicitly');
      },
    });
    const { api, dispose } = createApiFacade(bridge);
    disposeFacade = dispose;
    const supported = new Set([
      'bash',
      'str_replace_editor',
      'read',
      'edit',
      'readFile',
      'editFile',
      'multiEditFile',
      'createFile',
      'getFileEncodingInfo',
      'convertFileEncoding',
      'deleteFile',
      'moveFile',
      'copyFile',
      'presentFile',
      'presentInteractive',
      'listDirectory',
      'localSearch',
      'searchInFiles',
      'makeDirectory',
      'deleteDirectory',
      'runShellScriptCode',
      'makeTerminal',
      'runTerminalCommand',
      'awaitTerminalCommand',
      'killTerminal',
      'readTerminalOutput',
      'sendTerminalText',
      'pressTerminalKey',
      'askQuestions',
      'goalSet',
      'goalStatus',
      'goalComplete',
      'sleep',
    ]);
    for (const name of require('./node-tools').registerNodeTools({ bind, getSettings }))
      supported.add(name);
    for (const name of ['runSubAgent', 'sendAgentMessage', 'listSubAgents', 'interruptSubAgent'])
      supported.add(name);
    for (const name of [
      'listSkills',
      'makeSkill',
      'updateSkill',
      'deleteSkill',
      'activateSkill',
      'deactivateSkill',
      'automationList',
      'automationGetGuide',
      'automationCreate',
      'automationToggle',
      'automationRun',
      'automationTest',
      'automationDelete',
      'decisionModel',
    ])
      supported.add(name);
    runtime = createAgentRuntime({
      api,
      eventBus,
      getSettings,
      artifactFile: path.join(dataDir, 'presented-artifacts.jsonl'),
      decorateAgent(agent: AgentLike, session: { profile?: unknown }) {
        if (session.profile === 'settings-assistant') return;
        agent.usesToolDiscovery = () => false;
        const schemas = agent.getRuntimeToolSchemas.bind(agent),
          execute = agent.executeTool.bind(agent);
        agent.getRuntimeToolSchemas = () => {
          return [
            ...schemas().filter(
              (t) => supported.has(t.function.name) || t.function.name.startsWith('mcp__'),
            ),
            ...extensions.schemas(agent),
          ];
        };
        agent.executeTool = async (
          name: string,
          args: Record<string, unknown>,
          invocation: unknown,
        ) => {
          if (!supported.has(name) && !/^(mcp__|ds__)/.test(name))
            return Promise.resolve({ ok: false, error: 'Capability unavailable on Mini: ' + name });
          if (/^(mcp__|ds__)/.test(name) && !(await agent.requestApproval(name, args)))
            return { ok: false, error: 'Extension action declined' };
          if (agent._sandboxMode() !== 'danger-full-access') {
            const readOnly =
              [
                'readFile',
                'read',
                'listDirectory',
                'getFileEncodingInfo',
                'localSearch',
                'searchInFiles',
                'presentFile',
              ].includes(name) ||
              (name === 'str_replace_editor' && args.command === 'view');
            if (
              agent._sandboxMode() === 'read-only' &&
              !readOnly &&
              /File|Directory|str_replace_editor|^edit$/.test(name)
            )
              return { ok: false, error: 'Read-only session' };
            const inspect = (value: unknown): void => {
              if (!record(value)) return;
              for (const [key, item] of Object.entries(value)) {
                if (
                  ['path', 'source', 'destination', 'filePath', 'directory', 'cwd'].includes(key) &&
                  typeof item === 'string'
                )
                  confinePath(agent.workspacePath, item);
                else if (key === 'paths' && Array.isArray(item))
                  item.forEach((entry) => confinePath(agent.workspacePath, entry));
                else if (Array.isArray(item)) item.forEach(inspect);
                else if (record(item)) inspect(item);
              }
            };
            try {
              inspect(args);
            } catch (error) {
              return { ok: false, error: (error as Error).message };
            }
          }
          return execute(name, args, invocation);
        };
      },
    });
    let lean4Inst: Lean4InstanceLike | null = null;
    let lean4Handlers: Map<string, (event: unknown, ...args: unknown[]) => unknown> | null = null;
    const getLean4 = (): Lean4InstanceLike => {
      if (!lean4Inst) {
        lean4Handlers = new Map();
        lean4Inst = require('../main/ipc/lean4')({
          ipcMain: {
            handle: (channel: string, fn: (event: unknown, ...args: unknown[]) => unknown) =>
              lean4Handlers!.set(channel, fn),
          },
          getSettings,
          updateSettings: async (patch: Record<string, unknown>) => {
            Object.assign(settings, patch);
            persistSettings();
          },
          getUserDataPath: () => dataDir,
          getVmService: () => null,
          sandboxRunner: require('../main/sandbox-runner'),
          publishEvent: publish,
          ensureWorkspaceDir: (dirPath: string) => ensureWorkspaceMaterializedSync?.(dirPath),
        }) as Lean4InstanceLike;
      }
      return lean4Inst;
    };
    for (const ch of [
      'lean4:request',
      'lean4:status',
      'lean4:check',
      'lean4:project',
      'lean4:install',
    ]) {
      registry.handle(ch, (event, ...args) => {
        getLean4();
        return lean4Handlers!.get(ch)!(event, ...args);
      });
    }
    runtime.entropyPools = entropyPools;
    dispatch = createBackendDispatch({
      runtime,
      bridge,
      eventBus,
      storageDir: dataDir,
      workspacesBaseDir: workspaceBase,
      getWorkspacesBaseDir: () => workspaceBase,
      defaultWorkspacesBaseDir: defaultWorkspaceBase,
      onWorkspacesRelocated: ({ from, to }: { from?: string; to: string }) => {
        const dataDirCfg = require('../main/core/data-dir-config');
        const prev = path.resolve(from || workspaceBase);
        workspaceBase = path.resolve(to);
        try {
          workspaceLifecycle?.relocateRoot?.(prev, workspaceBase);
        } catch {
          /* ignore */
        }
        if (runtime?.sessions) {
          for (const session of runtime.sessions.values()) {
            if (!session || session.busy) continue;
            let changed = false;
            const ag = session.agent;
            for (const field of ['workspacePath', 'hostWorkspacePath', 'codeWorkspacePath']) {
              if (
                ag &&
                typeof ag[field] === 'string' &&
                path.isAbsolute(ag[field] as string) &&
                dataDirCfg.isSameOrInside(prev, ag[field])
              ) {
                ag[field] = dataDirCfg.replacePathPrefix(ag[field], prev, workspaceBase);
                changed = true;
              }
            }
            if (changed) {
              eventBus.publish('agent:session-event', { type: 'view-changed', key: session.key });
            }
          }
        }
      },
      lean4Handler: (...args: unknown[]) => getLean4().handleRequest(...args),
      shutdown: () => {
        setTimeout(() => publish('host:shutdown', {}), 100);
        return { ok: true };
      },
      switchEngine,
      getAvailableEngines,
      product: product || { name: 'CIBYP Mini', version: '0.1.0-alpha.1' },
      bootState: () => ({ ready: true }),
    });
    dispatch.remote.register(
      'system.stop',
      'system.manage',
      () => {
        if (runtime.listSessions().some((s) => s.busy) || dispatch.remote.tools.active > 0)
          throw new RemoteError('RESOURCE_BUSY', 'Wait for active tasks before stopping Mini');
        setTimeout(() => publish('host:shutdown', {}), 100);
        return { ok: true };
      },
      { write: true },
    );
    bind('remote:invoke', async (method, params) => {
      const result = await dispatch.remote.handle(
        { jsonrpc: '2.0', id: crypto.randomUUID(), method, params },
        { id: 'local-owner', scopes: ['*'] },
      );
      return result.error
        ? { ok: false, error: result.error.message, reason: result.error.data?.reason }
        : { ok: true, result: result.result };
    });
    let mcpRevision = 0;
    const refreshMcp = async () => {
      const revision = ++mcpRevision;
      const result = (await bridge.invoke('mcp:listTools')) as { tools?: unknown[] };
      if (revision === mcpRevision)
        require('./index')
          .loadAgentCore()
          .toolsDef.registerMcpTools(result.tools || []);
    };
    const offMcp = eventBus.subscribe('mcp:servers-changed', () =>
      refreshMcp().catch((error: unknown) =>
        publish('host:error', { message: (error as Error).message }),
      ),
    );
    const connections = (settings.mcp?.servers || [])
      .filter((s) => s.autoConnect)
      .map(async (s) => {
        const result = await mcp.startMcpServer(s);
        if (result?.ok === false) publish('host:error', { message: result.error });
      });
    Promise.allSettled(connections)
      .then(refreshMcp)
      .catch((error: unknown) => publish('host:error', { message: (error as Error).message }));
    let closing: Promise<void> | undefined;
    function close(): Promise<void> {
      return (closing ||= (async () => {
        networkPrivacy.stop();
        await server?.stop();
        dispatch.remote.close();
        llmRetry.abortAllRequests();
        await runtime.dispose();
        await runtime.persistInterruptedSessions();
        files.dispose();
        lean4Inst?.service.dispose();
        await extensions.close();
        clearTimeout(decision._persistTimer);
        persistSettings();
        accounts.dispose();
        claudeAccounts.dispose();
        terminals.abortTerminalsForSession('', true);
        offMcp();
        await mcp.stopAllMcpServers();
        for (const session of runtime.listSessions()) await runtime.close(session.key);
        await jobs.dispose();
        await memory.drain();
        history.flushPendingHistorySaves();
        await workspaceLifecycle.cleanup({ shutdown: true });
        disposeFacade?.();
        unpublish?.();
        ownership?.release();
      })());
    }
    networkPrivacy.autoStart();
    return {
      runtime,
      api,
      eventBus,
      dispatch,
      tools: dispatch.remote.tools,
      devices: dispatch.remote.devices,
      dataDir,
      getSettings,
      async start({ host = '127.0.0.1', port = 12000, token, config = {} }: StartOptions = {}) {
        if (server) return server.address;
        if (!token || token.length < 32)
          throw new Error('A random access token of at least 32 characters is required');
        if (!['127.0.0.1', '::1', 'localhost'].includes(host))
          throw new Error('Bind to loopback; use an authenticated TLS or Tor reverse proxy');
        await extensions.start();
        server = new BackendServer({ dispatch, eventBus, token, config, ui: false });
        const address = await server!.start({ host, port, deferRoutes: host === '127.0.0.1' });
        unpublish = require('../main/core/backend-discovery').publishBackend(
          dataDir,
          address,
          token,
        );
        return address;
      },
      close,
    };
  } catch (error) {
    ownership?.release();
    throw error;
  }
}
export = { createNodeRuntime, merge, confinePath };

if (require.main === module && process.send && process.argv[2] === '--cibyp-file-search-worker')
  require('../main/services/file-search-worker').startWorker();
