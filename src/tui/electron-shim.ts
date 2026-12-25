/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * Electron API shim（纯 Node 运行时用）。
 *
 * 目的：让 src/main 的服务装配（settings / LLM / 历史 / 文件 / 终端 / 网络 / …）
 * 在没有 Electron 的进程里照常启动，从而让 TUI 以纯 Node 方式运行
 * （node bin/cibyp-tui.js）。原生模块（node-pty / sherpa-onnx / sharp …）都是
 * N-API，Node 与 Electron 共用同一份编译产物，无需重建。
 *
 * 设计：permissive Proxy —— 未特判的 API 返回无害桩（函数返回桩、属性继续代理），
 * 少数有真实语义的 API 显式实现（app.getPath / ipcMain.handle / whenReady …）。
 * GUI 专属能力（BrowserWindow / dialog / Tray …）在无界面下按"不可用"降级。
 */

'use strict';

const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { APP_ROOT } = require('../shared/repo-paths') as { APP_ROOT: string };
const fs = require('node:fs') as typeof import('node:fs');
const { EventEmitter } = require('node:events') as typeof import('node:events');

interface DataDirConfigApi {
  resolveAndMigrateUserData(options: {
    defaultDir?: string;
    fallbackDirs?: string[];
    env?: Record<string, string | undefined>;
  }): { userDataDir: string };
}

interface PathOptions {
  platform?: string;
  env?: Record<string, string | undefined>;
  home?: string;
}

interface AppPaths {
  home: string;
  userData: string;
  appData: string;
  documents: string;
  downloads: string;
  desktop: string;
  temp: string;
  logs: string;
  crashDumps: string;
  sessionData: string;
  [key: string]: string;
}

type IpcHandler = (...args: unknown[]) => unknown;

interface ModuleWithLoad {
  _load(this: ModuleWithLoad, request: string, parent: unknown, isMain: boolean): unknown;
  __cibypElectronShimInstalled?: boolean;
  __cibypElectronShim?: ReturnType<typeof createElectronShim>;
}

/** 无害桩：属性/调用/构造都继续返回桩，`then` 保持非 thenable */
function permissive(name: string): any {
  const fn = function shimStub() {
    return permissive(name + '()');
  };
  return new Proxy(fn, {
    get(target, key) {
      if (key in target) return (target as unknown as Record<PropertyKey, unknown>)[key];
      if (key === 'then' || key === Symbol.toStringTag) return undefined;
      if (key === Symbol.toPrimitive) return () => `[shim:${name}]`;
      if (key === 'toString') return () => `[shim:${name}]`;
      if (key === Symbol.iterator) return function* () {};
      if (typeof key === 'symbol') return undefined;
      return permissive(name + '.' + String(key));
    },
    apply() {
      return permissive(name + '()');
    },
    construct() {
      return permissive(name + '.new');
    },
  });
}

function createImageStub() {
  return {
    isEmpty: () => true,
    getSize: () => ({ width: 0, height: 0 }),
    getAspectRatio: () => 1,
    resize: () => createImageStub(),
    crop: () => createImageStub(),
    toPNG: () => Buffer.alloc(0),
    toJPEG: () => Buffer.alloc(0),
    toDataURL: () => '',
    toBitmap: () => Buffer.alloc(0),
    setTemplateImage: () => {},
    isTemplateImage: () => false,
  };
}

/**
 * 解析应用数据目录 —— 必须与 Electron 的 app.getPath('userData') 完全一致，
 * 否则 TUI 读不到 GUI 的设置/记忆/知识/待办/历史（"没有沿用设置"）。
 *
 * Electron 的 userData = <appData>/<应用名>；应用名在开发态取 package.json 的
 * name（could-i-be-your-partner），打包后可能是 productName（Could I Be Your
 * Partner）。这里按"哪个目录已有 data/settings.json"优先选择，兜底新建 name 那个。
 */
function getDefaultUserDataCandidates({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
}: PathOptions = {}): { appData: string; candidates: string[] } {
  const appData =
    platform === 'win32'
      ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
      : platform === 'darwin'
        ? path.join(home, 'Library', 'Application Support')
        : env.XDG_CONFIG_HOME || path.join(home, '.config');

  const pkg = (() => {
    try {
      return require('../../package.json') as {
        name?: unknown;
        build?: { productName?: unknown };
      };
    } catch {
      return {} as { name?: unknown; build?: { productName?: unknown } };
    }
  })();
  const names = [
    pkg.name,
    pkg.build && pkg.build.productName,
    'could-i-be-your-partner',
    'Could I Be Your Partner',
  ].filter((name): name is string => typeof name === 'string' && name.length > 0);

  return {
    appData,
    candidates: [...new Set(names.map((name) => path.join(appData, name)))],
  };
}

function createAppPaths({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
}: PathOptions = {}): AppPaths {
  const { appData, candidates } = getDefaultUserDataCandidates({ platform, env, home });

  // CIBYP_USER_DATA 显式指定（测试/多配置隔离）优先；
  // 否则与 Electron 共享同一套默认候选目录与数据迁移指针解析逻辑，
  // 优先识别 .cibyp-data-dir.json 指针或已有 data/settings.json 的目录。
  const resolved = (
    require('../main/core/data-dir-config') as DataDirConfigApi
  ).resolveAndMigrateUserData({
    defaultDir: candidates[0],
    fallbackDirs: candidates.slice(1),
    env,
  });
  const userData = resolved.userDataDir;

  return {
    home,
    userData,
    appData,
    documents:
      env.CIBYP_DOCUMENTS ||
      (platform === 'win32' && env.USERPROFILE
        ? path.join(env.USERPROFILE, 'Documents')
        : path.join(home, 'Documents')),
    downloads: path.join(home, 'Downloads'),
    desktop: path.join(home, 'Desktop'),
    temp: os.tmpdir(),
    logs: path.join(userData, 'logs'),
    crashDumps: path.join(userData, 'crash-dumps'),
    sessionData: path.join(userData, 'session'),
  };
}

function candidateUserDataDirs({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
}: PathOptions = {}): string[] {
  if (env.CIBYP_USER_DATA) {
    return [path.resolve(env.CIBYP_USER_DATA)];
  }
  const { candidates } = getDefaultUserDataCandidates({ platform, env, home });
  const resolved = (
    require('../main/core/data-dir-config') as DataDirConfigApi
  ).resolveAndMigrateUserData({
    defaultDir: candidates[0],
    fallbackDirs: candidates.slice(1),
    env,
  });
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of [resolved.userDataDir, ...candidates]) {
    if (!dir) continue;
    const norm = path.resolve(dir);
    const key = platform === 'win32' ? norm.toLowerCase() : norm;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(norm);
  }
  return out;
}

function createElectronShim() {
  const paths: AppPaths = createAppPaths();
  for (const dir of Object.values(paths)) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* 只读环境忽略 */
    }
  }

  const appEmitter = new EventEmitter();
  const appName = path.basename(paths.userData);
  let quitting = false;
  let quitFallback: ReturnType<typeof setTimeout> | null = null;
  const app = Object.assign(appEmitter, {
    name: appName,
    version: (() => {
      try {
        return require('../../package.json').version;
      } catch {
        return '0.0.0';
      }
    })(),
    isPackaged: !!process.env.CIBYP_PACKAGED_RESOURCES,
    isReady: () => true,
    whenReady: () => nativeTheme.ready,
    getPath: (name: string) => paths[name] || permissive('app.getPath(' + name + ')'),
    setPath: (name: string, value: string) => {
      paths[name] = value;
    },
    getName: () => appName,
    getVersion: () => app.version,
    getAppPath: () => APP_ROOT,
    getLocale: () => 'zh-CN',
    getSystemLocale: () => 'zh-CN',
    quit: () => {
      if (quitting) {
        clearTimeout(quitFallback as ReturnType<typeof setTimeout>);
        appEmitter.emit('will-quit');
        process.exit(0);
      }
      quitting = true;
      let prevented = false;
      appEmitter.emit('before-quit', {
        preventDefault() {
          prevented = true;
        },
      });
      if (!prevented) {
        appEmitter.emit('will-quit');
        process.exit(0);
      }
      quitFallback = setTimeout(() => {
        appEmitter.emit('will-quit');
        process.exit(0);
      }, 6000);
      quitFallback.unref?.();
    },
    exit: (code?: number) => process.exit(code || 0),
    relaunch: () => {},
    releaseSingleInstanceLock: () => true,
    requestSingleInstanceLock: () => true,
    hide: () => {},
    show: () => {},
    focus: () => {},
    setAppUserModelId: () => {},
    commandLine: { appendSwitch: () => {}, appendArgument: () => {} },
    dock: permissive('app.dock'),
  });

  // ipcMain：真实语义（handler 注册表是无头运行时的通道分发基础）
  const handlers = new Map<string, IpcHandler>();
  const ipcEmitter = new EventEmitter();
  const ipcMain = Object.assign(ipcEmitter, {
    handle(channel: string, handler: IpcHandler) {
      if (handlers.has(channel))
        throw new Error('Attempted to register a second handler for ' + channel);
      handlers.set(channel, handler);
    },
    handleOnce(channel: string, handler: IpcHandler) {
      handlers.set(channel, (...args: unknown[]) => {
        handlers.delete(channel);
        return handler(...args);
      });
    },
    removeHandler(channel: string) {
      handlers.delete(channel);
    },
  });

  class BrowserWindow extends EventEmitter {
    declare options: Record<string, unknown>;
    declare id: number;
    declare webContents: any;
    declare destroyed: boolean;
    constructor(options: Record<string, unknown> = {}) {
      super();
      this.options = options;
      this.id = -1;
      this.webContents = permissive('BrowserWindow.webContents');
      this.destroyed = true; // 无界面：视为不可用，调用方的 isDestroyed() 守卫会跳过推送
    }
    isDestroyed(): boolean {
      return this.destroyed;
    }
    loadURL(): Promise<void> {
      return Promise.resolve();
    }
    loadFile(): Promise<void> {
      return Promise.resolve();
    }
    static getAllWindows(): BrowserWindow[] {
      return [];
    }
    static getFocusedWindow(): BrowserWindow | null {
      return null;
    }
    static fromId(): BrowserWindow | null {
      return null;
    }
    static fromWebContents(): BrowserWindow | null {
      return null;
    }
  }

  const dialog = {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showOpenDialogSync: () => [],
    showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
    showSaveDialogSync: () => undefined,
    showMessageBox: async () => ({ response: 0, checkboxChecked: false }),
    showMessageBoxSync: () => 0,
    showErrorBox: () => {},
  };

  const shell = {
    openPath: async () => '',
    openExternal: async () => {},
    showItemInFolder: () => {},
    beep: () => {},
    moveItemToTrash: () => true,
    writeShortcutLink: () => true,
    readShortcutLink: () => ({}),
  };

  const nativeTheme: any = require('./native-theme').createNativeTheme();

  const permissiveSession = () => {
    const ses = permissive('session');
    return Object.assign(ses, {
      webRequest: {
        onBeforeSendHeaders: () => {},
        onBeforeRequest: () => {},
        onHeadersReceived: () => {},
        onCompleted: () => {},
        onErrorOccurred: () => {},
      },
      setProxy: async () => {},
      clearCache: async () => {},
      clearStorageData: async () => {},
      getCacheSize: async () => 0,
      protocol: {
        handle: () => true,
        unhandle: () => {},
        interceptFileProtocol: () => {},
        interceptStringProtocol: () => {},
      },
    });
  };

  const session = {
    defaultSession: permissiveSession(),
    fromPartition: () => permissiveSession(),
  };

  const screen = {
    getPrimaryDisplay: () => ({
      id: 1,
      label: 'shim',
      size: { width: 1920, height: 1080 },
      workArea: { x: 0, y: 0, width: 1920, height: 1040 },
      workAreaSize: { width: 1920, height: 1040 },
      scaleFactor: 1,
      rotation: 0,
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    }),
    getAllDisplays: () => [screen.getPrimaryDisplay()],
    getDisplayNearestPoint: () => screen.getPrimaryDisplay(),
    getDisplayMatching: () => screen.getPrimaryDisplay(),
    getCursorScreenPoint: () => ({ x: 0, y: 0 }),
  };

  class Notification extends EventEmitter {
    declare options: Record<string, unknown>;
    constructor(options: Record<string, unknown> = {}) {
      super();
      this.options = options;
    }
    show() {}
    close() {}
    static isSupported() {
      return false;
    }
  }

  class Tray extends EventEmitter {
    constructor() {
      super();
    }
    setToolTip() {}
    setContextMenu() {}
    setImage() {}
    setTitle() {}
    destroy() {}
    isDestroyed() {
      return true;
    }
  }

  const Menu = {
    buildFromTemplate: (template: unknown[] | null | undefined) => ({
      items: template || [],
      popup: () => {},
    }),
    setApplicationMenu: () => {},
    getApplicationMenu: () => null,
    sendActionToFirstResponder: () => {},
  };

  const nativeImage = {
    isShim: true,
    createFromPath: () => createImageStub(),
    createFromBuffer: () => createImageStub(),
    createFromDataURL: () => createImageStub(),
    createEmpty: () => createImageStub(),
  };

  const safeStorage = {
    isEncryptionAvailable: () => false,
    isEncryptionAvailableSync: () => false,
    encryptString: (value: unknown) => Buffer.from(String(value), 'utf8'),
    decryptString: (buffer: unknown) => String(buffer),
    setUseStrongEncryption: () => {},
  };

  const clipboard = {
    readText: () => '',
    writeText: () => {},
    readHTML: () => '',
    writeHTML: () => {},
    readImage: () => createImageStub(),
    writeImage: () => {},
    availableFormats: () => [],
    clear: () => {},
  };

  const crashReporter = {
    start: () => {},
    getLastCrashReport: () => null,
    getUploadedReports: () => [],
  };

  const globalShortcut = {
    register: () => true,
    unregister: () => {},
    unregisterAll: () => {},
    isRegistered: () => false,
  };

  const powerMonitor = Object.assign(new EventEmitter(), {
    getSystemIdleTime: () => 0,
    getSystemIdleState: () => 'active',
    isOnBatteryPower: () => false,
  });

  const protocol = {
    registerFileProtocol: () => {},
    registerHttpProtocol: () => {},
    registerStringProtocol: () => {},
    registerBufferProtocol: () => {},
    interceptFileProtocol: () => {},
    unregisterProtocol: () => {},
    isProtocolHandled: () => false,
    handle: () => true,
    unhandle: () => {},
    registerSchemesAsPrivileged: () => {},
  };

  return {
    app,
    ipcMain,
    BrowserWindow,
    WebContents: permissive('WebContents'),
    webContents: { getAllWebContents: () => [], fromId: () => null },
    dialog,
    shell,
    nativeTheme,
    session,
    screen,
    Notification,
    Tray,
    Menu,
    MenuItem: permissive('MenuItem'),
    nativeImage,
    safeStorage,
    clipboard,
    crashReporter,
    globalShortcut,
    powerMonitor,
    protocol,
    desktopCapturer: { getSources: async () => [] },
    systemPreferences: {
      isDarkMode: () => true,
      isSwipeTrackingFromScrollEventsEnabled: () => false,
      getUserDefault: () => undefined,
      askForMediaAccess: async () => true,
      getMediaAccessStatus: () => 'granted',
    },
    contentTracing: permissive('contentTracing'),
    autoUpdater: permissive('autoUpdater'),
    net: permissive('net'),
    contextBridge: {
      exposeInMainWorld: (name: string, api: unknown) => {
        const bridge = globalThis as typeof globalThis & {
          __cibypShimBridge?: (name: string, api: unknown) => void;
        };
        if (bridge.__cibypShimBridge) bridge.__cibypShimBridge(name, api);
      },
    },
    MessageChannelMain: permissive('MessageChannelMain'),
    utilityProcess: permissive('utilityProcess'),
  };
}

/**
 * 安装 shim：拦截 require('electron')，让 src/main 的模块拿到桩实现。
 * 只应在纯 Node 入口调用（Electron 进程里不要用）。
 */
function installElectronShim() {
  if (process.env.CIBYP_PACKAGED_RESOURCES)
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath = path.resolve(
      process.env.CIBYP_PACKAGED_RESOURCES,
    );
  const shim = createElectronShim();
  const Module = require('node:module') as ModuleWithLoad;
  if (!Module.__cibypElectronShimInstalled) {
    const originalLoad = Module._load;
    Module._load = function (request: string, parent: unknown, isMain: boolean) {
      if (request === 'electron') return shim;
      return originalLoad.apply(this, arguments as unknown as [string, unknown, boolean]);
    };
    Module.__cibypElectronShimInstalled = true;
    Module.__cibypElectronShim = shim;
  }
  return Module.__cibypElectronShim || shim;
}

export = {
  createElectronShim,
  installElectronShim,
  createAppPaths,
  candidateUserDataDirs,
  getDefaultUserDataCandidates,
};
