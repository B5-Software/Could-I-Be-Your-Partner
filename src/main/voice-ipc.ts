/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * 语音子系统主进程装配：IPC 注册、唤醒动作路由、置顶语音条窗口、隐藏常驻采集窗口、全局热键。
 * 推理核心在 voice-engine.js / voice-worker.js。
 */

'use strict';

const path = require('path') as typeof import('node:path');
const { preloadGeneratedPath, rendererPath } = require('../shared/repo-paths') as {
  preloadGeneratedPath: (...segments: string[]) => string;
  rendererPath: (...segments: string[]) => string;
};
const fs = require('fs') as typeof import('node:fs');
const { BrowserWindow, globalShortcut } = require('electron') as {
  BrowserWindow: new (options: Record<string, unknown>) => MainWindowLike;
  globalShortcut: {
    register(accelerator: string, callback: () => void): boolean;
    unregister(accelerator: string): void;
  };
};
const { VoiceEngine } = require('./voice-engine') as {
  VoiceEngine: new (options: { app: AppLike; getSettings: () => AppSettings }) => VoiceEngineLike;
};

interface AppLike {
  getPath(name: string): string;
  getAppPath?(): string;
}

interface WebContentsLike {
  send(channel: string, ...args: unknown[]): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  isLoading(): boolean;
}

interface MainWindowLike {
  isDestroyed(): boolean;
  show(): void;
  focus(): void;
  close(): void;
  destroy(): void;
  loadFile(filePath: string): Promise<void>;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  setVisibleOnAllWorkspaces(visible: boolean, options?: { visibleOnFullScreen?: boolean }): void;
  setAlwaysOnTop(flag: boolean, level?: string): void;
  webContents: WebContentsLike;
}

interface HostSurfaceLike {
  openSurface(name: string): Promise<unknown>;
  closeSurface(name: string): Promise<unknown>;
  showMainWindow(): Promise<unknown>;
}

interface WakeWord {
  phrase?: string;
  action?: string;
  enabled?: boolean;
  boost?: number;
  threshold?: number;
  [key: string]: unknown;
}

interface VoiceSettings {
  wakeWords?: WakeWord[];
  sttEnabled?: boolean;
  wakeEnabled?: boolean;
  hotkey?: string;
  pushToTalk?: boolean;
  sttModel?: string;
  [key: string]: unknown;
}

interface AppSettings {
  voice?: VoiceSettings;
  [key: string]: unknown;
}

interface VoiceIpcContext {
  ipcMain: IpcMainLike;
  app: AppLike;
  getSettings: () => AppSettings;
  persistSettings?: () => unknown;
  getMainWindow: () => MainWindowLike | null | undefined;
  showWindowFromTray: () => unknown;
  publishEvent?: (channel: string, payload: unknown) => unknown;
  onVoiceEvent?: (channel: string, payload: unknown) => unknown;
  [key: string]: unknown;
}

type IpcListener = (...args: never[]) => unknown;

interface IpcMainLike {
  handle(channel: string, listener: IpcListener): unknown;
  on(channel: string, listener: IpcListener): unknown;
}

interface VoiceEngineLike {
  resolveModels(): void;
  status(): Record<string, unknown>;
  ensureWorker(): Promise<void>;
  startWake(words: WakeWord[]): Promise<void>;
  stopWake(): Promise<void>;
  startStt(sessionId: string, opts?: Record<string, unknown>): Promise<void>;
  feedWakeAudio(samples: unknown): void;
  feedStt(sessionId: string, samples: unknown): void;
  stopStt(sessionId: string): void;
  cancelStt(sessionId: string): void;
  speak(reqId: string, text: string, opts?: Record<string, unknown>): Promise<void>;
  cancelAllTts(): void;
  dispose(): Promise<void>;
  reloadModels(): Promise<boolean>;
  on(event: string, listener: (...args: never[]) => unknown): unknown;
}

interface WakeEvent {
  keyword?: string;
  phrase?: string;
  action?: string;
}

interface VoiceAudioData {
  target?: string;
  samples?: unknown;
  sessionId?: string;
  [key: string]: unknown;
}

interface SttStartOptions {
  sessionId?: string;
  [key: string]: unknown;
}

interface TtsSpeakData {
  text?: string;
  reqId?: string;
  lang?: string;
  voice?: string;
  speed?: number;
  [key: string]: unknown;
}

let engine: VoiceEngineLike | null = null;
let voiceBarWindow: MainWindowLike | null = null;
let captureWindow: MainWindowLike | null = null;
let ctx: VoiceIpcContext | null = null; // { app, getSettings, persistSettings, getMainWindow, showWindowFromTray, onWakeAction }
let barAudioShared = false; // 唤醒命中后：采集窗音频同时分流到语音条 STT 会话（避免丢句首）

// 语音可用性：sherpa-onnx-node 官方不提供 Windows ARM64 原生库（addon 加载为 null），
// 该平台上语音（STT/TTS/唤醒）整体不可用 → 主进程不初始化引擎、不注册热键，
// 渲染进程通过 voice:getStatus 的 supported 字段隐藏全部语音入口。
const VOICE_SUPPORTED = !(process.platform === 'win32' && process.arch === 'arm64');
const UNSUPPORTED_ERROR = 'voice-unsupported';

// 会话归属前缀：stt.final / tts 事件按 sessionId/reqId 前缀路由到对应窗口
const SESSION_MAIN_PREFIX = 'main';
const SESSION_BAR_PREFIX = 'bar';
const SESSION_WEB_PREFIX = 'web';

function log(...a: unknown[]) {
  console.log('[voice-ipc]', ...a);
}

function errorText(e: unknown): string {
  return String((e && (e as { message?: unknown }).message) || e);
}

function voiceSettings(): VoiceSettings {
  const s = ctx!.getSettings() || {};
  return s.voice || {};
}

function surfaceHost(): HostSurfaceLike | null {
  if (process.versions.electron) return null;
  try {
    return (require('electron') as { __cibypHost?: HostSurfaceLike }).__cibypHost || null;
  } catch {
    return null;
  }
}

/** 向所有相关渲染窗口广播语音事件（接收方按 id 过滤） */
function broadcast(channel: string, payload: unknown) {
  if (typeof ctx!.publishEvent === 'function') {
    try {
      ctx!.publishEvent!(channel, payload);
    } catch (_) {}
  } else {
    const mainWin = ctx!.getMainWindow();
    try {
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send(channel, payload);
    } catch (_) {}
  }
  if (voiceBarWindow && !voiceBarWindow.isDestroyed()) {
    try {
      voiceBarWindow.webContents.send(channel, payload);
    } catch (_) {}
  }
  // WebUI 推送（P2：web-control-service 通过 onVoiceEvent 钩子订阅）
  if (typeof ctx!.onVoiceEvent === 'function') {
    try {
      ctx!.onVoiceEvent!(channel, payload);
    } catch (_) {}
  }
}

// ---------- 置顶语音条窗口 ----------
function openVoiceBar(): MainWindowLike | null {
  const host = surfaceHost();
  if (host) {
    host
      .openSurface('voice-bar')
      .catch((e) => log('open voice-bar surface failed:', (e as { message?: unknown }).message));
    return null;
  }
  if (voiceBarWindow && !voiceBarWindow.isDestroyed()) {
    try {
      voiceBarWindow.show();
      voiceBarWindow.focus();
    } catch (_) {}
    return voiceBarWindow;
  }
  const win = new BrowserWindow({
    width: 560,
    height: 170,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    webPreferences: {
      preload: preloadGeneratedPath('voice-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  voiceBarWindow = win;
  try {
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setAlwaysOnTop(true, 'screen-saver');
  } catch (_) {}
  win.loadFile(rendererPath('pages', 'voice-bar.html'));
  win.on('closed', () => {
    voiceBarWindow = null;
  });
  return win;
}

function closeVoiceBar() {
  // 清理语音条残留的听写会话（窗口可能被定时关闭，未走正常 finishDictation）
  if (engine) {
    try {
      engine.cancelStt(`${SESSION_BAR_PREFIX}-stt`);
    } catch (_) {}
  }
  barAudioShared = false;
  const host = surfaceHost();
  if (host) {
    host.closeSurface('voice-bar').catch(() => {});
    return;
  }
  if (voiceBarWindow && !voiceBarWindow.isDestroyed()) {
    try {
      voiceBarWindow.close();
    } catch (_) {}
  }
  voiceBarWindow = null;
}

// ---------- 隐藏常驻采集窗口（后台唤醒的麦克风来源） ----------
function ensureCaptureWindow(): MainWindowLike | null {
  const host = surfaceHost();
  if (host) {
    host
      .openSurface('voice-capture')
      .catch((e) =>
        log('open voice-capture surface failed:', (e as { message?: unknown }).message),
      );
    return null;
  }
  if (captureWindow && !captureWindow.isDestroyed()) return captureWindow;
  const win = new BrowserWindow({
    width: 10,
    height: 10,
    show: false,
    frame: false,
    skipTaskbar: true,
    focusable: false,
    webPreferences: {
      preload: preloadGeneratedPath('voice-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  captureWindow = win;
  win.loadFile(rendererPath('pages', 'voice-capture.html'));
  win.on('closed', () => {
    captureWindow = null;
  });
  return win;
}

function destroyCaptureWindow() {
  const host = surfaceHost();
  if (host) {
    host.closeSurface('voice-capture').catch(() => {});
    return;
  }
  if (captureWindow && !captureWindow.isDestroyed()) {
    try {
      captureWindow.destroy();
    } catch (_) {}
  }
  captureWindow = null;
}

// ---------- 唤醒 ----------
async function startWake(): Promise<{ ok: boolean; error?: string }> {
  const v = voiceSettings();
  const words = (v.wakeWords || []).filter(
    (w): w is WakeWord & { phrase: string } => !!(w && w.phrase && w.enabled !== false),
  );
  if (!words.length) {
    log('no valid wake words, skip start');
    return { ok: false, error: 'no-wake-words' };
  }
  try {
    await engine!.startWake(words);
    const host = surfaceHost();
    if (host) {
      await host.openSurface('voice-capture');
      if (typeof ctx!.publishEvent === 'function') {
        ctx!.publishEvent!('voice-capture:control', { command: 'start' });
      }
    } else {
      ensureCaptureWindow();
      // 采集窗口加载完成后通知其开始推流
      const startPushing = () => {
        if (captureWindow && !captureWindow.isDestroyed()) {
          captureWindow.webContents.send('voice-capture:control', { command: 'start' });
        }
      };
      if (captureWindow!.webContents.isLoading()) {
        captureWindow!.webContents.once('did-finish-load', startPushing);
      } else {
        startPushing();
      }
    }
  } catch (e) {
    const msg = errorText(e);
    log('failed to start wake:', msg);
    broadcast('voice:error', { scope: 'wake', error: msg });
    throw e;
  }
  log('background wake enabled');
  return { ok: true };
}

async function stopWake(): Promise<{ ok: boolean }> {
  if (surfaceHost() && typeof ctx!.publishEvent === 'function') {
    try {
      ctx!.publishEvent!('voice-capture:control', { command: 'stop' });
    } catch (_) {}
  } else if (captureWindow && !captureWindow.isDestroyed()) {
    try {
      captureWindow.webContents.send('voice-capture:control', { command: 'stop' });
    } catch (_) {}
  }
  destroyCaptureWindow();
  barAudioShared = false;
  await engine!.stopWake();
  log('background wake disabled');
  return { ok: true };
}

async function setWakeEnabled(enabled: unknown): Promise<{ ok: boolean; error?: string }> {
  const s = ctx!.getSettings();
  if (s.voice) s.voice.wakeEnabled = !!enabled;
  try {
    ctx!.persistSettings && ctx!.persistSettings!();
  } catch (_) {}
  if (enabled) {
    try {
      return await startWake();
    } catch (e) {
      // 启动失败回滚开关，避免"已开启但实际未运行"的假状态
      const s2 = ctx!.getSettings();
      if (s2.voice) s2.voice.wakeEnabled = false;
      try {
        ctx!.persistSettings && ctx!.persistSettings!();
      } catch (_) {}
      return { ok: false, error: errorText(e) };
    }
  }
  return stopWake();
}

/** 唤醒命中路由 */
async function onWake({ keyword, phrase, action }: WakeEvent) {
  log('wake hit:', keyword, '→', action);
  // 命中即停止正在播放的 TTS（barge-in）
  try {
    engine!.cancelAllTts();
  } catch (_) {}
  broadcast('voice:wake', { keyword, phrase, action });
  const host = surfaceHost();
  if (action === 'mainwindow') {
    if (host) host.showMainWindow().catch(() => {});
    else ctx!.showWindowFromTray();
    return;
  }
  // 默认动作：弹出置顶语音条并进入听写
  // 立即开启 STT 会话并让采集窗音频分流（用户往往唤醒词刚说完继续说指令，
  // 若等语音条窗口重新 getUserMedia 会丢句首 → whisper 识别严重失真）
  if (voiceSettings().sttEnabled === false) {
    log('STT disabled, skip pass-through recognition');
    openVoiceBar();
    return;
  }
  barAudioShared = true;
  try {
    // VAD 用默认参数，与主窗口听写完全一致（自定义参数曾导致识别风格漂移）
    await engine!.startStt('bar-stt');
  } catch (e) {
    barAudioShared = false;
    log('wake pass-through STT start failed:', (e as { message?: unknown }).message);
  }
  if (host) {
    await host
      .openSurface('voice-bar')
      .catch((e) => log('open voice-bar failed:', (e as { message?: unknown }).message));
    if (typeof ctx!.publishEvent === 'function') {
      ctx!.publishEvent!('voicebar:wake-hit', { keyword, phrase, shared: true });
    }
    return;
  }
  const bar = openVoiceBar();
  const notify = () => {
    if (voiceBarWindow && !voiceBarWindow.isDestroyed()) {
      voiceBarWindow.webContents.send('voicebar:wake-hit', { keyword, phrase, shared: true });
    }
  };
  if (bar!.webContents.isLoading()) bar!.webContents.once('did-finish-load', notify);
  else notify();
}

// ---------- 全局热键 ----------
let registeredHotkey: string | null = null;
function registerHotkey() {
  const v = voiceSettings();
  const acc = v.hotkey;
  try {
    if (registeredHotkey) globalShortcut.unregister(registeredHotkey);
  } catch (_) {}
  registeredHotkey = null;
  if (!acc || v.pushToTalk === false) return;
  try {
    const ok = globalShortcut.register(acc, () => {
      const host = surfaceHost();
      if (host) {
        host.showMainWindow().catch(() => {});
        if (typeof ctx!.publishEvent === 'function') ctx!.publishEvent!('voice:hotkey-toggle', {});
        return;
      }
      const win = ctx!.getMainWindow();
      if (!win || win.isDestroyed()) return;
      ctx!.showWindowFromTray();
      win.webContents.send('voice:hotkey-toggle');
    });
    if (ok) {
      registeredHotkey = acc;
      log('global hotkey registered:', acc);
    } else {
      log('global hotkey registration failed (in use?):', acc);
    }
  } catch (e) {
    log('global hotkey error:', (e as { message?: unknown }).message);
  }
}

// ---------- IPC 注册 ----------
function registerIpc(ipcMain: IpcMainLike) {
  ipcMain.handle('voice:getStatus', () => {
    try {
      return {
        ok: true,
        supported: VOICE_SUPPORTED,
        ...engine!.status(),
        settings: voiceSettings(),
      };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  // 音频帧入口（fire-and-forget）：{ target:'wake' } 或 { target:'stt', sessionId }
  ipcMain.on('voice:audio', (_event: unknown, data: VoiceAudioData | null | undefined) => {
    try {
      if (!data || !data.samples) return;
      if (data.target === 'wake') {
        engine!.feedWakeAudio(data.samples);
        // 唤醒命中后 → 采集窗音频同时喂给语音条 STT 会话（防丢句首）
        if (barAudioShared) engine!.feedStt('bar-stt', data.samples);
      } else if (data.target === 'stt' && data.sessionId) {
        engine!.feedStt(data.sessionId, data.samples);
      }
    } catch (_) {}
  });

  ipcMain.handle('voice:stt:start', async (_event: unknown, opts: SttStartOptions = {}) => {
    try {
      const sessionId = opts.sessionId || `${SESSION_MAIN_PREFIX}-${Date.now()}`;
      await engine!.startStt(sessionId, opts);
      return { ok: true, sessionId };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  ipcMain.handle('voice:stt:cancel', (_event: unknown, sessionId: string) => {
    try {
      engine!.cancelStt(sessionId);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  ipcMain.handle('voice:stt:stop', (_event: unknown, sessionId: string) => {
    try {
      engine!.stopStt(sessionId);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  ipcMain.handle(
    'voice:tts:speak',
    async (_event: unknown, data: TtsSpeakData | null | undefined) => {
      try {
        if (!data || !data.text) return { ok: false, error: 'empty-text' };
        const reqId = data.reqId || `tts-${Date.now()}`;
        await engine!.speak(reqId, data.text, data);
        return { ok: true, reqId };
      } catch (e) {
        return { ok: false, error: (e as { message?: unknown }).message };
      }
    },
  );

  ipcMain.handle('voice:tts:stop', () => {
    try {
      engine!.cancelAllTts();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  ipcMain.handle('voice:wake:setEnabled', async (_event: unknown, enabled: unknown) => {
    try {
      return await setWakeEnabled(!!enabled);
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  ipcMain.handle('voice:wake:restart', async () => {
    try {
      if (!voiceSettings().wakeEnabled) return { ok: true, skipped: true };
      await stopWake();
      return await startWake();
    } catch (e) {
      return { ok: false, error: (e as { message?: unknown }).message };
    }
  });

  ipcMain.handle('voice:bar:open', () => {
    openVoiceBar();
    return { ok: true };
  });
  ipcMain.handle('voice:bar:close', () => {
    closeVoiceBar();
    return { ok: true };
  });

  // 语音条识别完成 → 打开主窗口并把文字填入当前模式输入框（autoSend=true 时自动发送）
  ipcMain.on('voice:bar:command', (_event: unknown, data: unknown) => {
    try {
      const win = ctx!.getMainWindow();
      if (!win || win.isDestroyed()) return;
      const dataObj = data as { text?: string } | null | undefined;
      const text = (
        dataObj && dataObj.text ? dataObj.text : typeof data === 'string' ? data : ''
      ).trim();
      if (!text) return;
      ctx!.showWindowFromTray();
      win.webContents.send('voice:bar:fill', { text, autoSend: true });
    } catch (e) {
      log('voice:bar:command failed:', e && (e as { message?: unknown }).message);
    }
  });

  // 语音条请求打开主窗口（可携带识别文本：填入输入框不发送）
  ipcMain.on('voice:bar:show-main', (_event: unknown, data: unknown) => {
    try {
      ctx!.showWindowFromTray();
      const win = ctx!.getMainWindow();
      if (!win || win.isDestroyed()) return;
      const dataObj = data as { text?: string } | null | undefined;
      const text = (dataObj && dataObj.text ? dataObj.text : '').trim();
      if (text) win.webContents.send('voice:bar:fill', { text, autoSend: false });
    } catch (e) {
      log('voice:bar:show-main failed:', e && (e as { message?: unknown }).message);
    }
  });

  // 语音条 / 采集窗口主动报告状态（用于主界面显示麦克风状态等）
  ipcMain.on('voice:client-state', (_event: unknown, state: unknown) => {
    broadcast('voice:client-state', state);
  });
}

// ---------- 引擎事件接线 ----------
function wireEngineEvents() {
  engine!.on('wake', (info: WakeEvent) => {
    onWake(info);
  });
  engine!.on('stt.partial', (msg: unknown) => broadcast('voice:stt-partial', msg));
  engine!.on('stt.final', (msg: unknown) => broadcast('voice:stt-final', msg));
  engine!.on('tts.audio', (msg: unknown) => broadcast('voice:tts-audio', msg));
  engine!.on('tts.done', (msg: unknown) => broadcast('voice:tts-done', msg));
  engine!.on('tts.error', (msg: unknown) => broadcast('voice:tts-error', msg));
  engine!.on('engine.error', (msg: { scope?: unknown; error?: unknown }) => {
    log('engine error:', msg.scope, msg.error);
    broadcast('voice:error', msg);
  });
}

/**
 * 语音不可用平台（Windows ARM64）：注册最小 IPC 集。
 * 所有功能调用统一返回 { ok:false, error:'voice-unsupported' }，
 * 避免渲染进程 invoke 触发"未注册"rejection；getStatus 供前端隐藏语音入口。
 */
function registerDisabledIpc(ipcMain: IpcMainLike) {
  ipcMain.handle('voice:getStatus', () => ({
    ok: true,
    supported: false,
    error: UNSUPPORTED_ERROR,
    missing: ['sherpa-onnx-win-arm64'],
    missingRequired: ['sherpa-onnx-win-arm64'],
    ready: false,
    modelsReady: false,
    anyReady: false,
    capabilities: {
      stt: { ready: false, missing: ['sherpa-onnx-win-arm64'] },
      tts: { ready: false, missing: ['sherpa-onnx-win-arm64'] },
      wake: { ready: false, missing: ['sherpa-onnx-win-arm64'] },
    },
    settings: voiceSettings(),
  }));
  const fail = () => ({ ok: false, error: UNSUPPORTED_ERROR });
  ipcMain.handle('voice:stt:start', fail);
  ipcMain.handle('voice:stt:cancel', fail);
  ipcMain.handle('voice:stt:stop', fail);
  ipcMain.handle('voice:tts:speak', fail);
  ipcMain.handle('voice:tts:stop', fail);
  ipcMain.handle('voice:wake:setEnabled', fail);
  ipcMain.handle('voice:wake:restart', fail);
  ipcMain.handle('voice:bar:open', fail);
  ipcMain.handle('voice:bar:close', fail);
  // 仅事件类通道：忽略即可（不会触发，防御性注册）
  ipcMain.on('voice:audio', () => {});
  ipcMain.on('voice:bar:command', () => {});
  ipcMain.on('voice:bar:show-main', () => {});
  ipcMain.on('voice:client-state', () => {});
}

/**
 * 初始化语音子系统。
 * @param {object} context {
 *   ipcMain, app,
 *   getSettings: () => settings,
 *   persistSettings: () => void,
 *   getMainWindow: () => BrowserWindow,
 *   showWindowFromTray: () => void,
 *   onVoiceEvent?: (channel, payload) => void   // WebUI 桥（P2）
 * }
 */
function initVoice(context: VoiceIpcContext) {
  ctx = context;
  if (!VOICE_SUPPORTED) {
    log(
      `voice engine unsupported on this platform (win32/arm64: no official sherpa-onnx-node binary); voice subsystem disabled`,
    );
    registerDisabledIpc(ctx!.ipcMain);
    const noop = () => {};
    return {
      engine: null,
      supported: false,
      getStatus: () => null,
      openVoiceBar: noop,
      closeVoiceBar: noop,
      setWakeEnabled: async () => ({ ok: false, error: UNSUPPORTED_ERROR }),
      startWake: async () => ({ ok: false, error: UNSUPPORTED_ERROR }),
      stopWake: async () => ({ ok: false, error: UNSUPPORTED_ERROR }),
      registerHotkey: noop,
      onSettingsChanged: async () => {},
      dispose: async () => {},
    };
  }
  engine = new VoiceEngine({ app: ctx!.app, getSettings: ctx!.getSettings });
  engine.resolveModels();
  wireEngineEvents();
  registerIpc(ctx!.ipcMain);
  registerHotkey();

  // 开机自启后台唤醒
  if (voiceSettings().wakeEnabled) {
    setTimeout(() => {
      startWake().catch((e) =>
        log('auto-start wake failed:', (e as { message?: unknown }).message),
      );
    }, 3000);
  }
  return {
    engine,
    getStatus() {
      return engine ? engine.status() : null;
    },
    openVoiceBar,
    closeVoiceBar,
    setWakeEnabled,
    startWake,
    stopWake,
    registerHotkey,
    /** 设置变更后调用（唤醒词/热键/开关等） */
    async onSettingsChanged(prevVoice?: VoiceSettings) {
      const v = voiceSettings();
      const prev = prevVoice || {};
      // STT 模型变更 → 重载模型并重建 worker（识别器路径锁定在 init 时）
      if (v.sttModel !== prev.sttModel) {
        const wasWake = await engine!.reloadModels();
        if (wasWake && v.wakeEnabled) {
          try {
            await startWake();
          } catch (e) {
            log('failed to restart wake after model reload:', (e as { message?: unknown }).message);
          }
        }
      }
      if (!!v.wakeEnabled !== !!prev.wakeEnabled) {
        await setWakeEnabled(!!v.wakeEnabled);
      } else if (v.wakeEnabled && JSON.stringify(v.wakeWords) !== JSON.stringify(prev.wakeWords)) {
        await startWake(); // 词表变更 → 重建 KWS
      }
      if (v.hotkey !== prev.hotkey || v.pushToTalk !== prev.pushToTalk) registerHotkey();
    },
    async dispose() {
      try {
        if (registeredHotkey) globalShortcut.unregister(registeredHotkey);
      } catch (_) {}
      destroyCaptureWindow();
      closeVoiceBar();
      if (engine) await engine.dispose();
    },
  };
}

export = { initVoice };
