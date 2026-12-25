/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;
interface NativeIpc {
  handle(channel: string, listener: IpcHandler): unknown;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  removeHandler(channel: string): unknown;
}
interface IpcRouterOptions {
  validateSender: (event: unknown) => boolean;
  routeHandler?: (channel: string, handler: IpcHandler) => IpcHandler;
}

/** A private IPC facade, so routing never replaces Electron's global methods. */
function createIpcRouter(
  nativeIpc: NativeIpc,
  {
    validateSender,
    routeHandler = (_channel: string, handler: IpcHandler) => handler,
  }: IpcRouterOptions,
) {
  const originalHandlers = new Map<string, IpcHandler>();
  const routedHandlers = new Map<string, IpcHandler>();
  const listeners = new Map<
    string,
    Map<IpcHandler, (event: unknown, ...args: unknown[]) => void>
  >();
  function handleDirect(channel: string, handler: IpcHandler): void {
    nativeIpc.handle(channel, (event, ...args) => {
      if (!validateSender(event)) throw new Error(`Untrusted IPC sender: ${channel}`);
      return handler(event, ...args);
    });
  }
  function listen(channel: string, handler: IpcHandler, once: boolean) {
    const wrapped = (event: unknown, ...args: unknown[]) => {
      if (!validateSender(event)) return;
      if (once) removeListener(channel, handler);
      handler(event, ...args);
    };
    let channelListeners = listeners.get(channel);
    if (!channelListeners) {
      channelListeners = new Map();
      listeners.set(channel, channelListeners);
    }
    channelListeners.set(handler, wrapped);
    nativeIpc.on(channel, wrapped);
    return router;
  }
  function removeListener(channel: string, handler: IpcHandler) {
    const entries = listeners.get(channel);
    const wrapped = entries?.get(handler);
    if (wrapped) nativeIpc.removeListener(channel, wrapped);
    entries?.delete(handler);
    if (entries?.size === 0) listeners.delete(channel);
    return router;
  }
  const router = {
    originalHandlers,
    handleDirect,
    handle(channel: string, handler: IpcHandler) {
      const routed = routeHandler(channel, handler);
      handleDirect(channel, routed);
      originalHandlers.set(channel, handler);
      routedHandlers.set(channel, routed);
    },
    removeHandler: (channel: string) => {
      routedHandlers.delete(channel);
      return nativeIpc.removeHandler(channel);
    },
    /**
     * 本地直调：与 IPC 进来的调用走同一条流水线（VM 路由 / 编辑器拦截），
     * 但不经过发件人校验（无头运行时与测试自己发起的调用）。
     */
    invokeLocal(channel: string, event: unknown, ...args: unknown[]): unknown {
      const handler = routedHandlers.get(channel);
      if (!handler) throw new Error(`No IPC handler registered for channel: ${channel}`);
      return handler(event, ...args);
    },
    /** 本地广播到 ipcMain.on 监听器（无头运行时发起的 send 语义）。 */
    emitLocal(channel: string, event: unknown, ...args: unknown[]): boolean {
      const entries = listeners.get(channel);
      if (!entries || entries.size === 0) return false;
      for (const [handler] of [...entries]) handler(event, ...args);
      return true;
    },
    on: (channel: string, handler: IpcHandler) => listen(channel, handler, false),
    once: (channel: string, handler: IpcHandler) => listen(channel, handler, true),
    removeListener,
    off: removeListener,
  };
  return router;
}

export { createIpcRouter };
