/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface ThemeSettings {
  mode?: string;
  focusOutlines?: boolean;
  [key: string]: unknown;
}

interface LlmSettings {
  model?: string;
  maxContextLength?: number;
  [key: string]: unknown;
}

interface ShellSettings {
  shell?: string;
  args?: unknown;
  [key: string]: unknown;
}

interface TerminalSettings extends ShellSettings {
  vm?: ShellSettings;
  [key: string]: unknown;
}

interface SettingsLike {
  theme?: ThemeSettings;
  animations?: boolean;
  language?: string;
  llm?: LlmSettings;
  terminal?: TerminalSettings;
  [key: string]: unknown;
}

interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface BoundsInput {
  x?: unknown;
  y?: unknown;
  width?: unknown;
  height?: unknown;
  [key: string]: unknown;
}

interface PeerFolder {
  location?: string;
  path: string;
  uri: string;
  [key: string]: unknown;
}

interface WorkspaceTarget {
  location: string;
  path: string;
  uri: string;
  [key: string]: unknown;
}

interface WorkspaceTargetOptions {
  location?: string;
  path?: string;
  uri?: string;
  [key: string]: unknown;
}

interface WebContentsLike {
  isDestroyed(): boolean;
  send(channel: string, data: unknown): void;
  reload(): void;
  focus(): void;
  isFocused(): boolean;
  close(): void;
  insertCSS(css: string): Promise<unknown>;
  executeJavaScript(code: string): Promise<unknown>;
  on(event: 'did-finish-load', listener: () => void): unknown;
  on(
    event: 'before-input-event',
    listener: (event: unknown, input: { type?: string; [key: string]: unknown }) => void,
  ): unknown;
  on(
    event: 'render-process-gone',
    listener: (event: unknown, detail: { reason?: unknown; [key: string]: unknown }) => void,
  ): unknown;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  once(event: 'destroyed', listener: () => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface ElectronSessionLike {
  [key: string]: unknown;
}

interface BrowserWindowLike {
  webContents: WebContentsLike;
  contentView: {
    addChildView(view: WebContentsViewLike): void;
    removeChildView(view: WebContentsViewLike): void;
  };
  isDestroyed(): boolean;
  close(): void;
  focus(): void;
  isVisible(): boolean;
  show(): void;
  hide(): void;
  isFocused(): boolean;
  getContentBounds(): Bounds;
  getContentSize(): [number, number];
  once(event: 'closed', listener: () => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown;
  emit(event: string, ...args: unknown[]): unknown;
  [key: string]: unknown;
}

interface WebContentsViewLike {
  webContents: WebContentsLike;
  setBounds(bounds: Bounds): void;
  setVisible(visible: boolean): void;
  getBounds(): Bounds;
}

interface ElectronModuleLike {
  app: {
    isReady(): boolean;
    getPath(name: string): string;
    isPackaged?: boolean;
    on(event: string, listener: (...args: unknown[]) => void): unknown;
    whenReady(): Promise<unknown>;
  };
  BrowserWindow: {
    new (options: Record<string, unknown>): BrowserWindowLike;
    fromWebContents(contents: WebContentsLike): BrowserWindowLike | null;
  };
  WebContentsView: new (options: {
    webPreferences?: Record<string, unknown>;
  }) => WebContentsViewLike;
  protocol: {
    registerSchemesAsPrivileged(
      schemes: Array<{ scheme: string; privileges: Record<string, boolean> }>,
    ): void;
  };
  nativeTheme: { shouldUseDarkColors: boolean };
  session: { fromPartition(name: string): ElectronSessionLike };
  ipcMain: {
    on(channel: string, listener: (event: WorkbenchInteractionEvent) => void): void;
    removeListener(channel: string, listener: (event: WorkbenchInteractionEvent) => void): void;
  };
}

interface WorkbenchInteractionEvent {
  sender?: unknown;
}

interface WsSocket {
  readyState: number;
  windowId?: number;
  workspace?: PeerFolder[];
  send(data: string): void;
  close(code?: number): void;
  terminate(): void;
  on(event: 'message', listener: (buffer: Buffer) => void): unknown;
  on(event: 'close', listener: () => void): unknown;
  on(event: 'error', listener: (error: unknown) => void): unknown;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface WsServer {
  once(event: 'listening', listener: () => void): unknown;
  once(event: 'error', listener: (error: unknown) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'connection', listener: (socket: WsSocket) => void): unknown;
  address(): { port: number };
  close(): void;
}

interface WsModule {
  WebSocketServer: new (options: {
    host: string;
    port: number;
    maxPayload: number;
    verifyClient: (info: {
      req: { headers: { origin?: string; authorization?: string } };
    }) => boolean;
  }) => WsServer;
  WebSocket: { OPEN: number };
}

interface PendingRequest {
  peer: WsSocket;
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

interface AgentRequest extends PendingRequest {
  extensionRequestId: unknown;
}

interface WireMessage {
  type?: unknown;
  event?: unknown;
  id?: string;
  data?: unknown;
  workspace?: PeerFolder[];
  windowId?: unknown;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: string;
  [key: string]: unknown;
}

interface NativeCodeWindowLike {
  windowsMainService: {
    open(options: Record<string, unknown>): Promise<unknown> | unknown;
  };
  environmentMainService: {
    args: Record<string, unknown>;
    userHome: {
      constructor: {
        parse(uri: string): unknown;
      };
    };
  };
}

interface VmInstanceLike {
  state?: string;
  exec(
    command: string,
    options?: { timeoutMs?: number },
  ): Promise<{ ok?: boolean; code?: number; stderr?: string; stdout?: string }>;
}

interface VmServiceLike {
  runtime: {
    location?: string;
    vm?: { workspaceMount?: string; [key: string]: unknown };
    [key: string]: unknown;
  };
  emergencyHost?: unknown;
  instance?: VmInstanceLike | null;
  start(): Promise<unknown>;
  forwardPort(port: number, localPort?: number | null): Promise<{ hostPort: number }>;
  unforwardPort(port: number): unknown;
}

interface VmFsLike {
  resolveVmPath(path: string): { ok: boolean; vm?: string; [key: string]: unknown };
}

interface CodeOSSOverlayLike {
  update(snapshot: unknown, bounds?: Bounds | null): void;
  destroy(): void;
}

interface CodeOSSOptions {
  getMainWindow: () => BrowserWindowLike | null | undefined;
  getSettings: () => SettingsLike;
  getVmService: () => VmServiceLike;
  dataDirectory: string;
  onWorkspaceChanged?: (target: WorkspaceTarget) => void;
  publishEvent?: (channel: string, data: unknown) => void;
  ensureWorkspaceDir?: (directory: string) => Promise<unknown>;
}

interface PopupMenuLike {
  popup(options: Record<string, unknown>): void;
}

interface PopupOptions {
  callback?: () => void;
  x?: number;
  y?: number;
  [key: string]: unknown;
}

interface LayoutOptions {
  visible?: boolean;
  bounds?: BoundsInput;
  overlay?: unknown;
  interactionRevision?: number;
  immersive?: boolean;
}

interface ExtensionRequest {
  method: string;
  params?: Record<string, unknown>;
  id?: unknown;
}

interface AgentResponseInput {
  id: string;
  result?: unknown;
  error?: string | null;
}

interface WindowConfiguration {
  userEnv?: Record<string, unknown>;
  [key: string]: unknown;
}

const { t: _t } = require('../../shared/i18n.cjs') as {
  t: (key: string, second?: unknown, third?: unknown) => string;
};

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { assetsPath, APP_ROOT } = require('../../shared/repo-paths') as {
  APP_ROOT: string;
  assetsPath: (...segments: string[]) => string;
};
const crypto = require('node:crypto') as typeof import('node:crypto');
const { pathToFileURL, fileURLToPath } = require('node:url') as typeof import('node:url');
const { app, BrowserWindow, WebContentsView, protocol, nativeTheme, session, ipcMain } =
  require('electron') as ElectronModuleLike;
const lock = require(path.join(APP_ROOT, 'integrations/codeoss/runtime-lock.json')) as {
  commit: string;
  version: string;
  vscodeVersion: string;
};
const { workbenchColors } = require(path.join(APP_ROOT, 'integrations/codeoss/theme.cjs')) as {
  workbenchColors: (data: unknown) => Record<string, string>;
};
const { VmFs } = require('../vm/vm-fs') as {
  VmFs: new (options: { vmService: VmServiceLike }) => VmFsLike;
};
const { shellQuote } = require('../vm/vm-paths') as { shellQuote: (value: unknown) => string };
const { CodeOSSOverlay } = require('./codeoss-overlay') as {
  CodeOSSOverlay: new (
    getMainWindow: () => BrowserWindowLike | null | undefined,
  ) => CodeOSSOverlayLike;
};
const { resolveTerminalShell } = require('../core/terminal-shell') as {
  resolveTerminalShell: (
    settings: SettingsLike,
    location: string,
    vmService: VmServiceLike,
  ) => Promise<unknown>;
};

const SCHEMES: Array<{ scheme: string; privileges: Record<string, boolean> }> = [
  {
    scheme: 'vscode-webview',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      allowServiceWorkers: true,
    },
  },
  {
    scheme: 'vscode-file',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: 'vscode-remote-resource',
    privileges: { secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  {
    scheme: 'vscode-managed-remote-resource',
    privileges: { secure: true, supportFetchAPI: true, corsEnabled: true },
  },
];

class CodeOSSService {
  getMainWindow: () => BrowserWindowLike | null | undefined;
  getSettings: () => SettingsLike;
  getVmService: () => VmServiceLike;
  onWorkspaceChanged?: (target: WorkspaceTarget) => void;
  publishEvent?: (channel: string, data: unknown) => void;
  ensureWorkspaceDir?: (directory: string) => Promise<unknown>;
  dataDirectory: string;
  profile: string;
  sharedDataPath: string;
  resourcePlatform: string;
  runtime: string;
  pending: Map<string, PendingRequest>;
  agentRequests: Map<string, AgentRequest>;
  peers: Set<WsSocket>;
  workbenches: Set<WebContentsLike>;
  appearanceUpdates: WeakMap<WebContentsLike, Promise<unknown>>;
  visible: boolean;
  sequence: number;
  target: WorkspaceTarget;
  hostArgv: string[];
  scopeArgv: string[];
  token: string;
  bootstrapReady: Promise<void>;
  resolveBootstrap!: (value?: void | PromiseLike<void>) => void;
  _serverReady: Promise<unknown> | null;
  switchQueue: Promise<unknown>;
  overlay: CodeOSSOverlayLike;
  interactionRevision: number;
  onWorkbenchInteraction: (event: WorkbenchInteractionEvent) => void;
  view?: WebContentsViewLike | null;
  embeddedWindow?: BrowserWindowLike | null;
  webWindowIds?: Set<number>;
  server?: WsServer;
  started?: boolean;
  state?: string;
  bootstrapPromise?: Promise<unknown> | null;
  startCode?: () => void;
  nativeCodeWindow?: NativeCodeWindowLike;
  bounds?: Bounds;
  immersive?: boolean;
  vmForward?: { instance: unknown; port: number } | null;
  disposed?: boolean;

  constructor({
    getMainWindow,
    getSettings,
    getVmService,
    dataDirectory,
    onWorkspaceChanged,
    publishEvent,
    ensureWorkspaceDir,
  }: CodeOSSOptions) {
    this.getMainWindow = getMainWindow;
    this.getSettings = getSettings;
    this.getVmService = getVmService;
    this.onWorkspaceChanged = onWorkspaceChanged;
    this.publishEvent = publishEvent;
    this.ensureWorkspaceDir = ensureWorkspaceDir;
    this.dataDirectory = dataDirectory;
    this.profile = path.join(dataDirectory, 'codeoss');
    this.sharedDataPath = path.join(this.profile, 'shared-data');
    this.resourcePlatform =
      process.platform === 'win32'
        ? 'win'
        : process.platform === 'darwin'
          ? 'mac'
          : process.platform;
    this.runtime = this.resolveRuntimeDir();
    this.pending = new Map();
    this.agentRequests = new Map();
    this.peers = new Set();
    this.workbenches = new Set();
    this.appearanceUpdates = new WeakMap();
    this.visible = false;
    this.sequence = 0;
    this.target = { location: 'host', path: '', uri: '' };
    this.hostArgv = [...process.argv];
    this.scopeArgv = [
      process.execPath,
      '--user-data-dir',
      this.profile,
      '--shared-data-dir',
      this.sharedDataPath,
      '--extensions-dir',
      path.join(this.profile, 'extensions'),
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-updates',
      ...this.hostArgv.filter((arg) =>
        /^--(?:trace|inspect(?:-brk)?-extensions(?:=\d+)?|disable-extensions)$/.test(arg),
      ),
    ];
    fs.mkdirSync(this.profile, { recursive: true });
    this.token = crypto.randomBytes(32).toString('hex');
    if (!app.isReady()) protocol.registerSchemesAsPrivileged(SCHEMES);
    (globalThis as { __cibypWorkbenchHost?: unknown }).__cibypWorkbenchHost = this;
    this.bootstrapReady = new Promise<void>((resolve) => {
      this.resolveBootstrap = resolve as (value?: void | PromiseLike<void>) => void;
    });
    this._serverReady = null;
    this.switchQueue = Promise.resolve();
    this.overlay = new CodeOSSOverlay(this.getMainWindow);
    this.interactionRevision = 0;
    this.onWorkbenchInteraction = (event) => {
      if (event.sender === this.view?.webContents) this.dismissHostHover();
    };
    ipcMain.on('vscode:cibyp-interaction', this.onWorkbenchInteraction);
    app.on('will-quit', () => this.dispose());
  }

  argv(): string[] {
    return this.scopeArgv;
  }
  relaunchArgv(): string[] {
    // Electron development builds require CIBYP's entry path as the first arg.
    // The IDE's --user-data-dir profile is never an Electron application path.
    return this.hostArgv.slice(1);
  }
  argvFile(): string {
    return path.join(this.profile, 'argv.json');
  }
  preserveWorkingDirectory(): void {
    /* CIBYP owns process.cwd(); Code-OSS receives explicit workspace URIs. */
  }
  session(): ElectronSessionLike {
    return session.fromPartition('persist:cibyp-codeoss');
  }
  scopeWindowEnvironment(configuration: WindowConfiguration, window: { id: number }): void {
    configuration.userEnv = {
      ...configuration.userEnv,
      CIBYP_CODE_WINDOW_ID: String(window.id),
    };
  }
  ownerFor(contents: WebContentsLike): BrowserWindowLike | null | undefined {
    return this.view?.webContents === contents ? this.embeddedWindow : undefined;
  }
  isEmbeddedWindow(window: BrowserWindowLike | null | undefined): boolean {
    return !!window && window === this.embeddedWindow;
  }
  setUserData(): void {
    /* Code-OSS's profile is scoped by --user-data-dir; CIBYP owns app.userData. */
  }
  registerSchemes(): void {
    /* Registered synchronously before Electron ready. */
  }
  enableSandbox(): void {
    /* Each embedded renderer uses upstream sandboxed webPreferences. */
  }
  onReady(callback: () => unknown): void {
    app
      .whenReady()
      .then(callback)
      .catch((error: Error) => this.notifyState('error', error.message));
  }
  deferStart(callback: () => void): void {
    this.startCode = callback;
    this.resolveBootstrap();
  }

  get serverReady(): Promise<unknown> {
    return (this._serverReady ||= this.startBridge());
  }

  async startBridge(): Promise<void> {
    const ws = require('ws') as WsModule;
    this.server = new ws.WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      maxPayload: 16 * 1024 * 1024,
      verifyClient: ({ req }) =>
        !req.headers.origin && req.headers.authorization === `Bearer ${this.token}`,
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('listening', resolve);
      this.server!.once('error', (error) => reject(error));
    });
    process.env.CIBYP_CODE_BRIDGE_URL = `ws://127.0.0.1:${this.server.address().port}`;
    process.env.CIBYP_CODE_BRIDGE_TOKEN = this.token;
    this.server.on('error', (error) => console.error('[Code-OSS bridge]', error.message));
    this.server.on('connection', (socket) => {
      this.peers.add(socket);
      socket.on('error', () => {});
      socket.on('close', () => {
        this.peers.delete(socket);
        for (const [id, pending] of this.pending)
          if (pending.peer === socket) {
            clearTimeout(pending.timer);
            pending.reject(new Error('IDE connection closed'));
            this.pending.delete(id);
          }
        for (const [id, pending] of this.agentRequests)
          if (pending.peer === socket) {
            clearTimeout(pending.timer);
            pending.reject(new Error('IDE connection closed'));
            this.agentRequests.delete(id);
          }
      });
      socket.on('message', (buffer) => {
        let message: WireMessage;
        try {
          message = JSON.parse(buffer.toString()) as WireMessage;
        } catch {
          socket.close(1003);
          return;
        }
        if (!message || typeof message !== 'object' || Array.isArray(message)) {
          socket.close(1003);
          return;
        }
        if (message.type === 'hello') {
          socket.windowId = Number(message.windowId);
          socket.workspace = message.workspace || [];
          this.send(socket, {
            type: 'event',
            event: 'personalization',
            data: this.personalization(),
          });
          if (this.isEmbeddedPeer(socket)) {
            this.adoptWorkspace(socket);
            this.notifyState('ready');
          }
        } else if (message.type === 'response') {
          const entry = this.pending.get(message.id as string);
          if (!entry || entry.peer !== socket) return;
          clearTimeout(entry.timer);
          this.pending.delete(message.id as string);
          message.error ? entry.reject(new Error(message.error)) : entry.resolve(message.result);
        } else if (message.type === 'request' && typeof message.id === 'string') {
          this.handleExtensionRequest(socket, message as ExtensionRequest).then(
            (result) => this.send(socket, { type: 'response', id: message.id, result }),
            (error: Error) =>
              this.send(socket, { type: 'response', id: message.id, error: error.message }),
          );
        } else if (message.type === 'event' && message.event === 'workspace') {
          socket.workspace = (message.data as PeerFolder[] | undefined) || [];
          if (this.isEmbeddedPeer(socket)) this.adoptWorkspace(socket);
        } else if (message.type === 'event' && this.isEmbeddedPeer(socket)) {
          if (message.event === 'ide-state') this.emitRenderer('codeoss:ide-state', message.data);
          if (message.event === 'changes') this.emitRenderer('codeoss:changes', message.data);
        }
      });
    });
  }

  send(peer: WsSocket | null | undefined, data: unknown): void {
    const ws = require('ws') as WsModule;
    if (peer?.readyState === ws.WebSocket.OPEN) peer.send(JSON.stringify(data));
  }
  emitRenderer(channel: string, data: unknown): void {
    if (this.publishEvent) {
      this.publishEvent(channel, data);
      return;
    }
    const win = this.getMainWindow();
    if (win && !win.isDestroyed()) win.webContents.send(channel, data);
  }
  resolveRuntimeDir(): string {
    const sub = `${this.resourcePlatform}-${process.arch}`;
    const candidates: string[] = [];
    try {
      const userData = app.getPath('userData');
      if (userData) candidates.push(path.join(userData, 'components', 'codeoss', sub, 'app'));
    } catch {
      /* ignore */
    }
    if (this.dataDirectory) {
      candidates.push(
        path.join(path.dirname(this.dataDirectory), 'components', 'codeoss', sub, 'app'),
      );
    }
    if (app.isPackaged && (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath) {
      candidates.push(
        path.join(
          (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath!,
          'codeoss/app',
        ),
      );
    } else {
      candidates.push(assetsPath('codeoss', sub, 'app'));
    }
    for (const dir of candidates) {
      if (this._isValidRuntimeDir(dir)) return dir;
    }
    return candidates[0] || assetsPath('codeoss', sub, 'app');
  }
  _isValidRuntimeDir(dir: string): boolean {
    try {
      const markerFile = path.join(dir, 'cibyp-runtime.json');
      if (!fs.existsSync(markerFile) || !fs.existsSync(path.join(dir, 'out/main.js'))) return false;
      return (
        (JSON.parse(fs.readFileSync(markerFile, 'utf8')) as { commit?: unknown }).commit ===
        lock.commit
      );
    } catch {
      return false;
    }
  }
  isInstalled(): boolean {
    this.runtime = this.resolveRuntimeDir();
    return this._isValidRuntimeDir(this.runtime);
  }
  status() {
    const installed = this.isInstalled();
    return {
      ok: true,
      installed,
      started: !!this.started,
      state: this.state || (installed ? 'idle' : 'lite'),
      version: lock.version,
      vscodeVersion: lock.vscodeVersion,
      location: this.target.location,
      path: this.target.path,
    };
  }
  refreshRuntime(): void {
    this.runtime = this.resolveRuntimeDir();
    if (this._isValidRuntimeDir(this.runtime)) {
      this.bootstrapPromise = null;
      this.emitRenderer('codeoss:state', {
        state: this.started ? this.state || 'ready' : 'installed',
        installed: true,
        error: '',
        version: lock.version,
        location: this.target.location,
        path: this.target.path,
      });
    } else if (!this.started) {
      this.bootstrapPromise = null;
      this.emitRenderer('codeoss:state', {
        state: 'lite',
        installed: false,
        error: '',
        version: lock.version,
        location: this.target.location,
        path: this.target.path,
      });
    }
  }
  notifyState(state: string, error = ''): void {
    this.state = state;
    this.emitRenderer('codeoss:state', {
      state,
      error,
      installed: this._isValidRuntimeDir(this.runtime),
      version: lock.version,
      location: this.target.location,
      path: this.target.path,
    });
  }
  personalization() {
    const settings = this.getSettings();
    return {
      theme: settings.theme,
      dark:
        settings.theme?.mode === 'dark' ||
        (settings.theme?.mode !== 'light' && nativeTheme.shouldUseDarkColors),
      animations: settings.animations !== false,
      focusOutlines: settings.theme?.focusOutlines !== false,
      language: settings.language,
      model: settings.llm?.model || '',
      maxContext: settings.llm?.maxContextLength || 131072,
    };
  }
  syncPersonalization(): void {
    for (const contents of this.workbenches) this.applyWorkbenchAppearance(contents);
    for (const peer of this.peers)
      this.send(peer, { type: 'event', event: 'personalization', data: this.personalization() });
  }
  trackWorkbench(contents: WebContentsLike): void {
    this.workbenches.add(contents);
    contents.on('did-finish-load', () => {
      this.applyWorkbenchAppearance(contents);
      this.applyBranding(contents);
      void contents
        .insertCSS(
          `
        .menubar-menu-items-holder[popover], .context-view[popover] {
          position: fixed; inset: auto; margin: 0; padding: 0; border: 0;
          overflow: visible; background: transparent; color: inherit;
        }
        .menubar-menu-items-holder[popover]::backdrop, .context-view[popover]::backdrop {
          background: transparent; pointer-events: none;
        }
      `,
        )
        .catch(() => {});
      void contents
        .executeJavaScript(
          `(() => {
        if (globalThis.__cibypInteractionInstalled) return;
        globalThis.__cibypInteractionInstalled = true;
        const interact = () => window.vscode.ipcRenderer.send('vscode:cibyp-interaction');
        document.addEventListener('keydown', interact, true);
        document.addEventListener('pointerdown', interact, true);
        window.addEventListener('focus', interact);
        // Keep upstream menu nodes/listeners, but paint them in Chromium's top
        // layer so titlebar/sidepane stacking and GPU layers cannot cover them.
        const promoteMenus = () => {
          for (const menu of document.querySelectorAll('.menubar-menu-items-holder, .context-view:has(.monaco-menu-container)')) {
            // Upstream empties a submenu when Escape returns to its parent.
            // Release its top-layer surface as well, including its hit area.
            if (!menu.childElementCount) {
              if (menu.matches(':popover-open')) menu.hidePopover();
              menu.removeAttribute('popover');
              continue;
            }
            if (!menu.getClientRects().length || menu.matches(':popover-open')) continue;
            menu.setAttribute('popover', 'manual');
            menu.showPopover();
          }
        };
        new MutationObserver(promoteMenus).observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class']});
        promoteMenus();
      })()`,
        )
        .catch((error: Error) => {
          if (!contents.isDestroyed()) console.warn('[Code-OSS interaction]', error.message);
        });
    });
    contents.once('destroyed', () => this.workbenches.delete(contents));
  }
  applyBranding(contents: WebContentsLike): void {
    const icon = fs.readFileSync(assetsPath('icons', 'icons', '256x256.png')).toString('base64');
    void contents
      .insertCSS(
        `
      .monaco-workbench .window-appicon, .monaco-workbench .letterpress {
        background-image: url("data:image/png;base64,${icon}") !important;
        background-size: contain !important; background-repeat: no-repeat !important;
        background-position: center !important; mask: none !important; -webkit-mask: none !important;
      }
      body:not([data-cibyp-immersive="true"]) .window-appicon,
      body:not([data-cibyp-immersive="true"]) .letterpress { display: none !important; }
      .monaco-workbench .window-appicon::before { content: none !important; }
      .monaco-workbench .window-appicon { background-size: 18px 18px !important; width: 28px !important; height: 28px !important; }
      .monaco-workbench .letterpress { background-size: 128px 128px !important; opacity: .12; }
      :is(button, [role="button"], a, input, textarea, select, summary, [tabindex]):focus { outline-color: var(--vscode-focusBorder) !important; }
    `,
      )
      .catch(() => {});
    void contents
      .executeJavaScript(
        `document.body.dataset.cibypImmersive = ${JSON.stringify(String(this.immersive === true))}`,
      )
      .catch(() => {});
  }
  applyWorkbenchAppearance(contents: WebContentsLike): void {
    if (contents.isDestroyed()) return;
    const data = this.personalization();
    const terminal = this.getSettings().terminal || {};
    const shell = this.target.location === 'vm' ? terminal.vm || {} : terminal;
    const appearance = {
      dark: data.dark,
      animations: data.animations,
      colors: workbenchColors(data),
      terminalOverride:
        (!!shell.shell && shell.shell !== 'auto') ||
        (Array.isArray(shell.args) && shell.args.length > 0),
    };
    const operation = (this.appearanceUpdates.get(contents) || Promise.resolve())
      .then(() => {
        if (contents.isDestroyed()) return;
        return contents.executeJavaScript(
          `globalThis.__cibypAppearance=${JSON.stringify(appearance)};globalThis.__cibypApplyAppearance?.(globalThis.__cibypAppearance)`,
        );
      })
      .catch((error: Error) => {
        if (!contents.isDestroyed()) console.warn('[Code-OSS appearance]', error.message);
      });
    this.appearanceUpdates.set(contents, operation);
  }
  workspaceKey(value: unknown): string {
    if (!value) return '';
    try {
      const uri = new URL(value as string);
      const key = `${uri.protocol}//${uri.host}${decodeURIComponent(uri.pathname)}`;
      return process.platform === 'win32' && uri.protocol === 'file:' ? key.toLowerCase() : key;
    } catch {
      return String(value);
    }
  }
  matchesPeer(peer: WsSocket): boolean | undefined {
    if (this.webWindowIds?.has(peer.windowId as number))
      return peer.workspace?.some(
        (folder) =>
          folder.location === this.target.location &&
          (process.platform === 'win32' && folder.location === 'host'
            ? folder.path.toLowerCase() === this.target.path.toLowerCase()
            : folder.path === this.target.path),
      );
    return (
      !this.target.uri ||
      peer.workspace?.some((folder) => {
        try {
          return this.workspaceKey(folder.uri) === this.workspaceKey(this.target.uri);
        } catch {
          return false;
        }
      })
    );
  }
  isEmbeddedPeer(peer: WsSocket): boolean | undefined {
    return (
      peer.windowId === this.embeddedWindow?.id || this.webWindowIds?.has(peer.windowId as number)
    );
  }
  adoptWorkspace(peer: WsSocket): void {
    const selected = peer.workspace![0];
    try {
      const uri = selected ? new URL(selected.uri) : null;
      if (uri && !['file:', 'vscode-remote:'].includes(uri.protocol)) return;
      if (uri?.protocol === 'vscode-remote:' && uri.host !== 'cibyp-vm+default') return;
      const location =
        selected?.location === 'vm' || uri?.protocol === 'vscode-remote:' ? 'vm' : 'host';
      let directory = uri
        ? location === 'vm'
          ? decodeURIComponent(uri.pathname)
          : fileURLToPath(uri)
        : '';
      if (
        location === 'host' &&
        process.platform === 'win32' &&
        directory.toLowerCase() === this.target.path.toLowerCase()
      )
        directory = this.target.path;
      const changed = this.target.path !== directory || this.target.location !== location;
      this.target = { location, path: directory, uri: selected?.uri || '' };
      if (changed) this.onWorkspaceChanged?.(this.target);
      this.emitRenderer('codeoss:workspace', { ...(selected || {}), ...this.target });
    } catch (error) {
      this.notifyState('error', (error as Error).message);
    }
  }
  activePeer(): WsSocket | undefined {
    if (!this.peers.size) return undefined;
    return [...this.peers].find(
      (peer) => peer.readyState === 1 && this.isEmbeddedPeer(peer) && this.matchesPeer(peer),
    );
  }

  async request(method: string, params: unknown, timeoutMs = 30000): Promise<unknown> {
    const peer = this.activePeer();
    if (!peer) throw new Error('IDE extension host is not connected');
    const id = `main-${++this.sequence}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`IDE request timed out: ${method}`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, peer });
      this.send(peer, { type: 'request', id, method, params });
    });
  }

  async bootstrap(): Promise<unknown> {
    if (this.bootstrapPromise) return this.bootstrapPromise;
    const promise = (async () => {
      await this.serverReady;
      this.runtime = this.resolveRuntimeDir();
      const markerFile = path.join(this.runtime, 'cibyp-runtime.json');
      if (!fs.existsSync(markerFile)) throw new Error(_t('main.service.codeoss.notDownloaded'));
      if (
        (JSON.parse(fs.readFileSync(markerFile, 'utf8')) as { commit?: unknown }).commit !==
        lock.commit
      )
        throw new Error(_t('main.service.codeoss.versionMismatch'));
      await import(pathToFileURL(path.join(this.runtime, 'out/main.js')).href);
      await Promise.race([
        this.bootstrapReady,
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error('Code-OSS bootstrap timeout')), 30000),
        ),
      ]);
    })();
    this.bootstrapPromise = promise;
    return promise;
  }

  async resolveWorkspace(directory?: string): Promise<WorkspaceTarget> {
    if (directory && typeof this.ensureWorkspaceDir === 'function') {
      try {
        await this.ensureWorkspaceDir(directory);
      } catch {
        /* ignore */
      }
    }
    return require('./workspace-target').resolveWorkspaceTarget(
      this.getVmService(),
      directory,
    ) as WorkspaceTarget;
  }

  open(directory: string): Promise<Record<string, unknown>> {
    const operation = async () => {
      const target = await this.resolveWorkspace(directory);
      if (!this.started && !this.isInstalled()) {
        this.target = target;
        this.onWorkspaceChanged?.(target);
        this.emitRenderer('codeoss:workspace', { ...target });
        this.notifyState('lite');
        return { ok: true, mode: 'lite', installed: false, ...target };
      }
      if (this.started && (!this.view || this.view.webContents.isDestroyed())) {
        this.target = target;
        const native = this.nativeCodeWindow!;
        await native.windowsMainService.open({
          context: 3,
          cli: { ...native.environmentMainService.args, _: [], 'folder-uri': [], 'file-uri': [] },
          forceNewWindow: true,
          forceEmpty: !target.uri,
          urisToOpen: target.uri
            ? [{ folderUri: native.environmentMainService.userHome.constructor.parse(target.uri) }]
            : undefined,
          remoteAuthority: target.location === 'vm' ? 'cibyp-vm+default' : undefined,
        });
        this.onWorkspaceChanged?.(target);
        this.notifyState('starting');
        return { ok: true, ...target };
      }
      if (this.started && this.workspaceKey(target.uri) === this.workspaceKey(this.target.uri)) {
        if (!this.activePeer() && this.state === 'error') this.view!.webContents.reload();
        this.syncPersonalization();
        this.notifyState(this.activePeer() ? 'ready' : 'starting');
        return { ok: true, ...this.target };
      }
      if (this.started) {
        if (!this.activePeer()) throw new Error(_t('main.service.codeoss.notConnected'));
        const accepted = (await this.request('ide.openWorkspace', target)) as
          { cancelled?: unknown } | null | undefined;
        if (accepted?.cancelled) return { ok: false, cancelled: true };
        this.target = target;
        this.onWorkspaceChanged?.(target);
      } else {
        this.target = target;
        if (target.uri) this.scopeArgv.push('--folder-uri', target.uri);
        await this.bootstrap();
        this.started = true;
        this.startCode!();
        this.onWorkspaceChanged?.(target);
      }
      this.notifyState('starting');
      return { ok: true, ...target };
    };
    const task = this.switchQueue.then(operation);
    this.switchQueue = task.catch(() => {});
    return task.catch((error: Error) => {
      this.notifyState('error', error.message);
      return { ok: false, error: error.message };
    });
  }

  createWindow(
    options: { webPreferences?: Record<string, unknown>; [key: string]: unknown },
    nativeCodeWindow: NativeCodeWindowLike,
  ): BrowserWindowLike {
    options = {
      ...options,
      icon: assetsPath('icons', 'icons', '256x256.png'),
      webPreferences: { ...options.webPreferences, session: this.session() },
    };
    if (this.embeddedWindow && !this.embeddedWindow.isDestroyed()) {
      const window = new BrowserWindow(options);
      this.trackWorkbench(window.webContents);
      return window;
    }
    const parent = this.getMainWindow();
    if (!parent || parent.isDestroyed()) throw new Error('CIBYP window is unavailable');
    this.nativeCodeWindow = nativeCodeWindow;
    const owner = new BrowserWindow({
      ...options,
      show: false,
      skipTaskbar: true,
      webPreferences: { sandbox: true, contextIsolation: true },
    });
    const view = new WebContentsView({
      webPreferences: { ...options.webPreferences, backgroundThrottling: false },
    });
    Object.defineProperty(owner, 'webContents', { value: view.webContents, configurable: true });
    this.embeddedWindow = owner;
    this.view = view;
    this.trackWorkbench(view.webContents);
    view.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown') this.dismissHostHover();
    });
    parent.contentView.addChildView(view);
    view.setBounds(this.bounds || { x: 0, y: 80, width: 1, height: 1 });
    view.setVisible(this.visible);
    owner.show = () => {
      if (this.visible) view.setVisible(true);
    };
    owner.hide = () => view.setVisible(false);
    owner.focus = () => {
      if (this.visible) {
        parent.focus();
        view.webContents.focus();
        owner.emit('focus');
      }
    };
    owner.isFocused = () => this.visible && view.webContents.isFocused();
    owner.isVisible = () => this.visible && parent.isVisible();
    for (const method of [
      'minimize',
      'maximize',
      'unmaximize',
      'restore',
      'setFullScreen',
      'setAlwaysOnTop',
      'isMaximized',
      'isMinimized',
      'isFullScreen',
      'isAlwaysOnTop',
    ])
      (owner as unknown as Record<string, (...args: unknown[]) => unknown>)[method] = (
        ...args: unknown[]
      ) => (parent as unknown as Record<string, (...args: unknown[]) => unknown>)[method](...args);
    // Upstream restoration must not move or resize CIBYP's outer shell.
    for (const method of ['setBounds', 'setSize', 'setContentSize', 'setPosition', 'center'])
      (owner as unknown as Record<string, () => void>)[method] = () => {};
    owner.getContentBounds = () => ({
      ...(this.bounds || { x: 0, y: 0, width: 1000, height: 700 }),
    });
    owner.getContentSize = () => [this.bounds?.width || 1000, this.bounds?.height || 700];
    const forwardFocus = () => {
      if (this.visible) owner.emit('focus');
    };
    parent.on('focus', forwardFocus);
    const windowEvents: Array<[string, (...args: unknown[]) => void]> = [
      'maximize',
      'unmaximize',
      'minimize',
      'restore',
      'enter-full-screen',
      'leave-full-screen',
      'always-on-top-changed',
    ].map((name): [string, (...args: unknown[]) => void] => {
      const listener = (...args: unknown[]) => owner.emit(name, ...args);
      parent.on(name, listener);
      return [name, listener];
    });
    const closeOwner = () => {
      if (!owner.isDestroyed()) owner.close();
    };
    parent.once('closed', closeOwner);
    owner.once('closed', () => {
      this.overlay.destroy();
      parent.removeListener('focus', forwardFocus);
      for (const [name, listener] of windowEvents) parent.removeListener(name, listener);
      parent.removeListener('closed', closeOwner);
      if (!parent.isDestroyed()) parent.contentView.removeChildView(view);
      if (!view.webContents.isDestroyed()) view.webContents.close();
      this.view = null;
      this.embeddedWindow = null;
      this.notifyState('closed');
    });
    view.webContents.on('render-process-gone', (_event, detail) =>
      this.notifyState('error', _t('main.service.codeoss.exited', { reason: detail.reason })),
    );
    return owner;
  }

  popupMenu(menu: PopupMenuLike, contents: WebContentsLike, options: PopupOptions): void {
    const embedded = contents === this.view?.webContents;
    const window = embedded ? this.getMainWindow() : BrowserWindow.fromWebContents(contents);
    if (!window || window.isDestroyed()) {
      options.callback?.();
      return;
    }
    // Electron popup coordinates are relative to the owning window, in DIP.
    // The workbench sends coordinates relative to its embedded native surface.
    const bounds = embedded ? this.view!.getBounds() : { x: 0, y: 0 };
    if (embedded) this.dismissHostHover();
    menu.popup({
      ...options,
      window,
      x: Number.isFinite(options.x) ? Math.round(bounds.x + (options.x as number)) : undefined,
      y: Number.isFinite(options.y) ? Math.round(bounds.y + (options.y as number)) : undefined,
    });
  }

  dismissHostHover(): void {
    this.interactionRevision++;
    this.overlay.update(null);
    this.emitRenderer('codeoss:interaction', { revision: this.interactionRevision });
  }

  setLayout({
    visible,
    bounds,
    overlay,
    interactionRevision = 0,
    immersive = false,
  }: LayoutOptions = {}) {
    if (this.immersive !== immersive) {
      this.immersive = immersive;
      for (const contents of this.workbenches)
        if (!contents.isDestroyed())
          void contents
            .executeJavaScript(
              `document.body.dataset.cibypImmersive = ${JSON.stringify(String(immersive))}`,
            )
            .catch(() => {});
    }
    this.visible = visible === true;
    if (bounds) {
      const parent = this.getMainWindow();
      const [width, height] = parent && !parent.isDestroyed() ? parent.getContentSize() : [0, 0];
      const x = Math.max(0, Math.min(width, Math.round(Number(bounds.x) || 0)));
      const y = Math.max(0, Math.min(height, Math.round(Number(bounds.y) || 0)));
      this.bounds = {
        x,
        y,
        width: Math.max(0, Math.min(width - x, Math.round(Number(bounds.width) || 0))),
        height: Math.max(0, Math.min(height - y, Math.round(Number(bounds.height) || 0))),
      };
    }
    if (this.view && !this.view.webContents.isDestroyed()) {
      if (this.bounds) this.view.setBounds(this.bounds);
      this.view.setVisible(this.visible);
    }
    this.overlay.update(
      this.visible && this.view && interactionRevision >= this.interactionRevision ? overlay : null,
      this.bounds,
    );
    return { ok: true };
  }

  async handleExtensionRequest(
    peer: WsSocket,
    { method, params = {}, id }: ExtensionRequest,
  ): Promise<unknown> {
    if (method === 'personalization.get') return this.personalization();
    if (method === 'terminal.resolve') {
      if (!this.isEmbeddedPeer(peer))
        throw new Error('Shell settings belong to the active CIBYP workbench');
      return resolveTerminalShell(this.getSettings(), this.target.location, this.getVmService());
    }
    if (method === 'vm.resolve') return this.resolveVm();
    if (method === 'vm.forward') {
      const port = Number(params.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error('Invalid guest port');
      return this.getVmService().forwardPort(port, (params.localPort as number | null) || null);
    }
    if (method === 'vm.unforward') return this.getVmService().unforwardPort(Number(params.port));
    if (method.startsWith('agent.') && !this.isEmbeddedPeer(peer))
      throw new Error(_t('main.service.codeoss.useMainWindow'));
    if (
      ![
        'agent.send',
        'agent.focus',
        'agent.cancel',
        'agent.approve',
        'agent.sessions',
        'agent.newSession',
        'agent.selectSession',
        'app.settings',
      ].includes(method)
    )
      throw new Error(`Unknown bridge method: ${method}`);
    const key = `extension-${++this.sequence}`;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.agentRequests.delete(key);
          reject(new Error('CIBYP Agent request timed out'));
        },
        method === 'agent.send' ? 3600000 : 30000,
      );
      this.agentRequests.set(key, { resolve, reject, timer, peer, extensionRequestId: id });
      this.emitRenderer('codeoss:agent-request', {
        id: key,
        method,
        params: { ...params, workspace: peer.workspace },
      });
    });
  }

  agentResponse({ id, result, error }: AgentResponseInput) {
    const entry = this.agentRequests.get(id);
    if (!entry) return { ok: false };
    clearTimeout(entry.timer);
    this.agentRequests.delete(id);
    error ? entry.reject(new Error(error)) : entry.resolve(result);
    return { ok: true };
  }
  async interceptFile(channel: string, args: unknown[]): Promise<unknown> {
    if (
      !this.started ||
      !this.activePeer() ||
      !['fs:readFile', 'fs:writeFile', 'fs:createFile'].includes(channel)
    )
      return null;
    if (
      require('../vm/tool-location').isVmOperation(this.getVmService) !==
      (this.target.location === 'vm')
    )
      return null;
    let file = String(args[0] || '');
    if (this.target.location === 'vm') {
      const result = new VmFs({ vmService: this.getVmService() }).resolveVmPath(file);
      if (!result.ok) return null;
      file = result.vm!;
    }
    const root = this.target.path;
    const relative =
      this.target.location === 'vm' ? path.posix.relative(root, file) : path.relative(root, file);
    if (!root || relative.startsWith('..') || path.isAbsolute(relative)) return null;
    const params: Record<string, unknown> = {
      path: file,
      location: this.target.location,
      content: args[1],
      options: args[2],
    };
    if (channel === 'fs:readFile') params.encoding = args[1];
    const result = (await this.request(
      channel === 'fs:readFile' ? 'ide.readDocument' : 'ide.writeDocument',
      params,
    )) as { handled?: unknown; result?: unknown } | null | undefined;
    return result?.handled ? result.result : null;
  }

  async resolveVm() {
    const vm = this.getVmService();
    if (vm.runtime.location !== 'vm' || vm.emergencyHost)
      throw new Error('VM workspace is no longer active');
    if (vm.instance?.state !== 'ready') await vm.start();
    const token = crypto.randomBytes(32).toString('hex');
    const command = `cibyp-codeoss-server --cibyp-start ${shellQuote(lock.commit)} ${shellQuote(token)}`;
    const result = await vm.instance!.exec(command, { timeoutMs: 60000 });
    if (result.code !== 0) throw new Error(result.stderr || _t('main.service.codeoss.vmMissing'));
    let data: { commit?: unknown; port?: unknown; token?: unknown };
    try {
      data = JSON.parse(result.stdout!.trim().split('\n').at(-1) as string) as {
        commit?: unknown;
        port?: unknown;
        token?: unknown;
      };
    } catch {
      throw new Error(_t('main.service.codeoss.vmInvalidResult'));
    }
    if (data.commit !== lock.commit || !Number.isInteger(data.port))
      throw new Error(_t('main.service.codeoss.vmVersionMismatch'));
    if (this.vmForward && this.vmForward.instance === vm.instance)
      vm.unforwardPort(this.vmForward.port);
    const forward = await vm.forwardPort(data.port as number);
    this.vmForward = { instance: vm.instance, port: forward.hostPort };
    return { host: '127.0.0.1', port: forward.hostPort, connectionToken: data.token || token };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    ipcMain.removeListener('vscode:cibyp-interaction', this.onWorkbenchInteraction);
    this.overlay.destroy();
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Application closed'));
    }
    for (const entry of this.agentRequests.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error('Application closed'));
    }
    this.pending.clear();
    this.agentRequests.clear();
    for (const peer of this.peers) peer.terminate();
    this.server?.close();
    if (this.vmForward) this.getVmService().unforwardPort(this.vmForward.port);
  }
}

export { CodeOSSService };
