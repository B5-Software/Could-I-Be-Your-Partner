/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * Node and Electron construct the same pure API facade from explicit transports.
 * The VM loader below is retained only for callers supplying a legacy preloadPath.
 */

'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const vm = require('node:vm') as typeof import('node:vm');
const { createRequire } = require('node:module') as typeof import('node:module');
const { preloadPath } = require('../shared/repo-paths') as {
  preloadPath: (...segments: string[]) => string;
};

const compiledPreload = path.join(__dirname, '..', 'preload', 'preload.js');
const DEFAULT_PRELOAD = fs.existsSync(compiledPreload)
  ? compiledPreload
  : preloadPath('preload.js');

interface PreloadBridge {
  invoke(channel: string, ...args: unknown[]): unknown;
  send?(channel: string, ...args: unknown[]): unknown;
  on?(channel: string, listener: (...args: unknown[]) => void): unknown;
  off?(channel: string, listener: (...args: unknown[]) => void): unknown;
}

/**
 * @param {{
 *   invoke: (channel: string, ...args: any[]) => any,
 *   send?: (channel: string, ...args: any[]) => void,
 *   on?: (channel: string, listener: (...args: any[]) => void) => void,
 *   off?: (channel: string, listener: (...args: any[]) => void) => void,
 * }} bridge  通道级桥接（invoke 走 IPC handler 注册表，on 走事件总线）
 * @param {{ preloadPath?: string }} [options]
 * @returns {Record<string, any>} 与 window.api 同形的门面
 */
function loadPreloadApi(
  bridge: PreloadBridge,
  options: { preloadPath?: string } = {},
): Record<string, unknown> {
  if (!bridge || typeof bridge.invoke !== 'function') {
    throw new TypeError('loadPreloadApi: bridge.invoke is required');
  }
  if (!options.preloadPath) {
    return require('../preload/api-facade').createApiFacade({
      invoke: (channel: string, ...args: unknown[]) => bridge.invoke(channel, ...args),
      send: (channel: string, ...args: unknown[]) => bridge.send?.(channel, ...args),
      on: (channel: string, listener: (...args: unknown[]) => void) =>
        bridge.on?.(channel, listener),
      removeListener: (channel: string, listener: (...args: unknown[]) => void) =>
        bridge.off?.(channel, listener),
    }).api;
  }
  const preloadPath = options.preloadPath || DEFAULT_PRELOAD;
  const source = fs.readFileSync(preloadPath, 'utf8');

  let captured: unknown = null;
  const fakeElectron = {
    contextBridge: {
      exposeInMainWorld(name: string, api: unknown) {
        if (name === 'api') captured = api;
      },
    },
    ipcRenderer: {
      invoke: (channel: string, ...args: unknown[]) => bridge.invoke(channel, ...args),
      send: (channel: string, ...args: unknown[]) =>
        bridge.send ? bridge.send(channel, ...args) : undefined,
      on: (channel: string, listener: (...args: unknown[]) => void) =>
        bridge.on ? bridge.on(channel, listener) : undefined,
      removeListener: (channel: string, listener: (...args: unknown[]) => void) =>
        bridge.off ? bridge.off(channel, listener) : undefined,
      once: (channel: string, listener: (...args: unknown[]) => void) => {
        if (!bridge.on) return;
        const wrapped: (...args: unknown[]) => void = (...args: unknown[]) => {
          if (bridge.off) bridge.off(channel, wrapped);
          listener(...args);
        };
        bridge.on(channel, wrapped);
      },
      removeAllListeners: () => {},
    },
  };

  const localRequire = createRequire(preloadPath);
  const sandbox: Record<string, unknown> = {
    require: (request: string) => (request === 'electron' ? fakeElectron : localRequire(request)),
    module: { exports: {} },
    exports: {},
    // preload.js 顶层只用 window.addEventListener 卸载订阅
    window: {
      location: { protocol: '' },
      addEventListener() {},
      removeEventListener() {},
    },
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Buffer,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    process,
    globalThis: undefined,
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(source, sandbox, { filename: preloadPath });

  if (!captured || typeof captured !== 'object') {
    throw new Error(
      `preload-api: ${preloadPath} 未通过 contextBridge.exposeInMainWorld('api', ...) 暴露门面`,
    );
  }
  return captured as Record<string, unknown>;
}

export = { loadPreloadApi, DEFAULT_PRELOAD };
