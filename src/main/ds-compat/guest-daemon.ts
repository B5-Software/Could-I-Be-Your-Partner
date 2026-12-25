/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const { RpcPeer } = require('./rpc-peer') as {
  RpcPeer: new (
    input: unknown,
    output: unknown,
    handlers?: {
      request?: (method: string, args: unknown, signal: AbortSignal) => unknown;
      event?: (name: string, value: unknown) => unknown;
      close?: (error: Error) => unknown;
    },
  ) => {
    ask(
      method: string,
      args: unknown,
      options?: { signal?: AbortSignal; timeoutMs?: number },
    ): Promise<unknown>;
    close(error?: Error): void;
  };
};
const { PluginHost } = require('./plugin-host');
interface GuestCallArgs {
  settings?: Record<string, unknown>;
  dataDir?: string;
  agents?: unknown[];
  plugin: PluginDescriptor;
  name: string | null;
  arguments: unknown;
  context?: Record<string, unknown>;
  version?: unknown;
  wire: string;
  sessionKey: string;
  messages: unknown[];
  options: Record<string, unknown>;
  [key: string]: unknown;
}
interface PluginDescriptor {
  id: string;
  entry: string;
  name?: string;
  config?: unknown;
  [key: string]: unknown;
}
interface LoadedPlugin {
  issues: string[];
  ok?: boolean;
  error?: string;
  tools?: unknown[];
  [key: string]: unknown;
}
interface GuestAgentsService {
  sync(entries: unknown[]): Promise<unknown>;
  consumeRuntimeEvent(event: unknown): unknown;
  turnStopping(id: unknown): unknown;
}
interface GuestHost {
  init(): Promise<unknown>;
  agentsService: GuestAgentsService;
  unloadPlugin(id: string): Promise<unknown>;
  loadPlugin(
    id: string,
    entry: string,
    options: { name?: string; config?: unknown },
  ): Promise<LoadedPlugin>;
  toolsForPlugin(id: string): unknown;
  callTool(
    id: string,
    name: string,
    values: unknown,
    context: Record<string, unknown>,
  ): Promise<unknown>;
  callSurfaceTool(wire: string, args: unknown, context: Record<string, unknown>): Promise<unknown>;
  surfaceTool(wire: string, sessionKey: string): unknown;
  _activeTools: Map<string, Iterable<{ pluginId?: string }>>;
  dispose(): Promise<unknown>;
}
interface GuestTransport {
  request(
    channel: string,
    payload: unknown,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<unknown>;
  send(channel: string, payload: unknown): Promise<unknown>;
}
interface PluginHostOptions {
  dataDir: string;
  getSettings: () => Record<string, unknown>;
  invoke: (
    channel: string,
    values: unknown,
    options?: { signal?: AbortSignal; [key: string]: unknown } | null,
  ) => Promise<unknown>;
  subscribe: (name: string, listener: (value: unknown) => void) => () => boolean;
  cancelRequest: (filter: unknown) => void;
  skills: () => {
    list: (options: Record<string, unknown> | undefined) => Promise<unknown>;
    get: (name: string, options: Record<string, unknown> | undefined) => Promise<unknown>;
  };
  setPluginConfig: (id: string, value: unknown) => Promise<unknown>;
  transport: GuestTransport;
}
async function serve(input: unknown, output: unknown, initial: { dataDir?: string } = {}) {
  let settings: Record<string, unknown> = {},
    host: GuestHost | undefined,
    shuttingDown: Promise<unknown> | undefined;
  const listeners = new Map<string, Set<(value: unknown) => void>>(),
    versions = new Map<string, unknown>();
  const peer = new RpcPeer(input, output, {
    event(name, value) {
      if (name === 'settings') settings = value as Record<string, unknown>;
      else if (name === 'agents') return host?.agentsService.sync(value as unknown[]);
      else if (name === 'runtime') host?.agentsService.consumeRuntimeEvent(value);
      else for (const listener of listeners.get(name) || []) listener(value);
    },
    async request(method, args, signal) {
      if (method === 'init') {
        if (host) throw new Error('Plugin runtime already initialized');
        const initArgs = args as GuestCallArgs;
        settings = (initArgs.settings || {}) as Record<string, unknown>;
        const createdHost = new PluginHost({
          dataDir:
            initial.dataDir ||
            initArgs.dataDir ||
            path.join(os.homedir(), '.local/share/cibyp/plugin-runtime'),
          getSettings: () => settings,
          invoke: (channel, values, options) =>
            peer.ask('invoke', [channel, values, options && { ...options, signal: undefined }], {
              signal: options?.signal || require('./execution-context').currentExecution().signal,
              timeoutMs: 0,
            }),
          subscribe: (name, listener) => {
            const set = listeners.get(name) || new Set();
            set.add(listener);
            listeners.set(name, set);
            return () => set.delete(listener);
          },
          cancelRequest: (filter) => {
            peer.ask('cancelRequest', filter).catch(() => {});
          },
          skills: () => ({
            list: (options) => peer.ask('skills:list', { ...options, signal: undefined }),
            get: (name, options) =>
              peer.ask('skills:get', { name, options: { ...options, signal: undefined } }),
          }),
          setPluginConfig: (id, value) => peer.ask('plugin:config', { id, value }),
          transport: {
            request: (channel, payload, timeoutMs, signal) =>
              peer.ask(
                'backend:request',
                { channel, payload },
                { signal, timeoutMs: timeoutMs ?? 0 },
              ),
            send: (channel, payload) =>
              peer.ask('backend:send', { channel, payload }, { timeoutMs: 0 }),
          },
        } as PluginHostOptions) as GuestHost;
        host = createdHost;
        await createdHost.init();
        await createdHost.agentsService.sync(initArgs.agents || []);
        return { ok: true };
      }
      if (!host) throw new Error('Plugin runtime not initialized');
      if (method === 'call') {
        const callArgs = args as GuestCallArgs;
        const { plugin, name, arguments: values, context = {}, version } = callArgs;
        settings = (callArgs.settings || settings) as Record<string, unknown>;
        // Metadata arrives before dispatch so tool consumers get the exact live scope.
        await host.agentsService.sync(callArgs.agents || []);
        if (versions.get(plugin.id) !== version) {
          await host.unloadPlugin(plugin.id);
          const loaded = await host.loadPlugin(plugin.id, plugin.entry, {
            name: plugin.name,
            config: plugin.config,
          });
          if (loaded.issues.length)
            return { ok: false, error: loaded.issues.join('; '), ...loaded };
          versions.set(plugin.id, version);
        }
        if (name === null) return { ok: true, tools: host.toolsForPlugin(plugin.id), issues: [] };
        return host.callTool(plugin.id, name, values, { ...context, signal });
      }
      if (method === 'unload') {
        const id = args as string;
        versions.delete(id);
        await host.unloadPlugin(id);
        return { ok: true };
      }
      if (method === 'surface-call') {
        const surfaceArgs = args as GuestCallArgs;
        return host.callSurfaceTool(surfaceArgs.wire, surfaceArgs.arguments, {
          ...surfaceArgs.context,
          signal,
        });
      }
      if (method === 'surface-tool') {
        const surfaceArgs = args as GuestCallArgs;
        return host.surfaceTool(surfaceArgs.wire, surfaceArgs.sessionKey) || null;
      }
      if (method === 'plugin-busy')
        return [...host._activeTools.values()].some((jobs) =>
          [...jobs].some((job) => job.pluginId === args),
        );
      if (method === 'augment') {
        const augmentArgs = args as GuestCallArgs;
        const result = await require('./service-setup').augmentRequest(host, augmentArgs.messages, {
          ...augmentArgs.options,
          signal,
        });
        return { ...result, options: { ...result.options, signal: undefined } };
      }
      if (method === 'turn-stopping') return host.agentsService.turnStopping(args);
      if (method === 'dispose') {
        await shutdown();
        return { ok: true };
      }
      throw new Error('Unsupported plugin runtime operation: ' + method);
    },
    close: () => {
      void shutdown();
    },
  });
  function shutdown() {
    return (shuttingDown ||= host?.dispose() || Promise.resolve());
  }
  return {
    peer,
    close: async () => {
      await shutdown();
      peer.close();
    },
  };
}
export = { serve };
