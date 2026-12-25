/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Optional services reuse the desktop translators. No foreign Agent loop or UI.
const path = require('node:path');

type Bind = (channel: string, handler: (...args: any[]) => unknown) => void;

interface RuntimeSession {
  key: string;
  conversationId?: string;
  mode?: string;
  title?: string;
  workspacePath?: string;
  status?: string;
  [key: string]: unknown;
}

interface RuntimeLike {
  listSessions(): RuntimeSession[];
  sessions: Map<string, { agent: { messagingId?: string }; [key: string]: unknown }>;
}

interface AgentSessionEvent {
  type: string;
  [key: string]: unknown;
}

interface EventBusLike {
  subscribe(channel: string, listener: (event: AgentSessionEvent) => void): () => void;
}

interface PluginRegistration {
  pluginId: string;
  name: string;
  description: string;
  parameters: unknown;
}

interface PluginHostLike {
  initialized?: boolean;
  init(): Promise<unknown>;
  loadPlugin(
    id: string,
    entry: string,
    options: { name: string; config: Record<string, unknown> },
  ): Promise<unknown>;
  dispose(): Promise<unknown> | unknown;
  callTool(id: unknown, name: unknown, args: unknown, context: unknown): unknown;
  toolsForPlugin(id: string): unknown;
  surfaceTool(name: string, sessionKey: unknown): unknown;
  agentsService: {
    sync(sessions: unknown[]): Promise<unknown> | unknown;
    turnStopping(key: string): unknown;
    consumeRuntimeEvent(event: AgentSessionEvent): unknown;
  };
  toolsService: {
    registrations: PluginRegistration[];
  };
  config(id: unknown): unknown;
}

interface NativeSubagentsLike {
  start(key: unknown, args: unknown): unknown;
  control(key: unknown, args: unknown): unknown;
  event(event: AgentSessionEvent): unknown;
  config(id: unknown): unknown;
}

interface NodeExtensionPlugin {
  id: string;
  entry: string;
  config?: Record<string, unknown>;
}

interface CreateNodeExtensionsOptions {
  dataDir: string;
  bind: Bind;
  bridge: { invoke(channel: string, ...args: unknown[]): unknown };
  eventBus: EventBusLike;
  getRuntime: () => RuntimeLike | null | undefined;
  getSettings: () => unknown;
  publish: (channel: string, payload: unknown) => unknown;
  plugins?: NodeExtensionPlugin[];
}

function createNodeExtensions({
  dataDir,
  bind,
  bridge,
  eventBus,
  getRuntime,
  getSettings,
  publish,
  plugins = [],
}: CreateNodeExtensionsOptions) {
  let host: PluginHostLike | null = null,
    native: NativeSubagentsLike | null = null,
    initializing: Promise<PluginHostLike> | null = null;
  let syncTail: Promise<unknown> = Promise.resolve();
  const transport = require('../main/services/backend-transport').createBackendTransport({
    getRuntime,
    getSettings,
    publish,
    getSubagentConfig: (id: unknown) => native?.config(id),
  });
  const sync = (): Promise<unknown> =>
    (syncTail = syncTail
      .catch(() => {})
      .then(async () => {
        if (!host?.initialized || !getRuntime()) return;
        await host!.agentsService.sync(
          getRuntime()!
            .listSessions()
            .map((s: RuntimeSession) => ({
              key: getRuntime()!.sessions.get(s.key)?.agent.messagingId || s.key,
              runtimeKey: s.key,
              id: s.conversationId || s.key,
              mode: s.mode,
              title: s.title,
              cwd: s.workspacePath,
              status: s.status,
            })),
        );
      }));
  async function ensure(): Promise<PluginHostLike> {
    if (initializing) return initializing;
    const pending = (initializing = (async () => {
      const pluginHost = new (require('../main/ds-compat/plugin-host').PluginHost)({
        dataDir,
        transport,
        invoke: (channel: string, ...args: unknown[]) => bridge.invoke(channel, ...args),
        subscribe: (channel: string, listener: (event: AgentSessionEvent) => void) =>
          eventBus.subscribe(channel, listener),
        getSettings: async () => getSettings(),
      }) as PluginHostLike;
      host = pluginHost;
      await pluginHost.init();
      const nativeSubagents = new (require('../main/services/native-subagents').NativeSubagents)({
        file: path.join(dataDir, 'native-subagents.json'),
        host: pluginHost,
        getRuntime,
        sync,
      }) as NativeSubagentsLike;
      native = nativeSubagents;
      await sync();
      for (const plugin of plugins) {
        if (!/^[A-Za-z0-9_-]{1,80}$/.test(plugin.id) || !path.isAbsolute(plugin.entry))
          throw new Error('Plugin entries require an explicit id and absolute path');
        await pluginHost.loadPlugin(plugin.id, plugin.entry, {
          name: plugin.id,
          config: plugin.config || {},
        });
      }
      return pluginHost;
    })());
    try {
      return await pending;
    } catch (error) {
      await host?.dispose();
      host = null;
      initializing = null;
      throw error;
    }
  }
  bind('native-subagent:start', async (key, args) => {
    await ensure();
    return native!.start(key, args);
  });
  bind('native-subagent:control', async (key, args) => {
    if (!host && args?.action === 'interrupt-all') return { ok: true };
    await ensure();
    return native!.control(key, args);
  });
  bind('ds:toolCall', async (id, name, args, context) => {
    await ensure();
    return host!.callTool(id, name, args, context);
  });
  bind('ds:listTools', async () => ({
    ok: true,
    plugins: host
      ? plugins.map((p) => ({
          id: p.id,
          name: p.id,
          enabled: true,
          tools: host!.toolsForPlugin(p.id),
        }))
      : [],
  }));
  bind('ds:turnStopping', (key) =>
    host?.initialized ? host.agentsService.turnStopping(key) : { contexts: [] },
  );
  const automation = new (require('../main/automation/automation-manager').AutomationManager)({
    dataDir,
    transport,
    getSettings: async () => getSettings(),
  });
  bind('automation:list', () => ({
    ok: true,
    tasks: automation.list(),
    server: automation.serverInfo(),
  }));
  const changed = (value: unknown) => {
    publish('automation:changed', automation.list());
    return { ok: true, result: value };
  };
  bind('automation:save', (task) => changed(automation.upsert(task)));
  bind('automation:delete', (id) => changed(automation.remove(id)));
  bind('automation:setEnabled', (id, enabled) => changed(automation.setEnabled(id, enabled)));
  bind('automation:run', (id, params) => automation.run(id, params));
  bind('automation:test', (task, params) => automation.test(task, params));
  bind('automation:guide', (topic) =>
    require('../main/automation/guide').getAutomationGuide(topic),
  );
  const off = eventBus.subscribe('agent:session-event', (event) => {
    if (!host?.initialized) return;
    native?.event(event);
    host.agentsService.consumeRuntimeEvent(event);
    if (
      ['session-created', 'session-closed', 'status', 'title', 'view-changed'].includes(event.type)
    )
      sync().catch((error) => publish('host:error', { message: (error as Error).message }));
  });
  return {
    models: require('../main/ds-compat/model-transport').createPluginModels(ensure),
    async start(): Promise<void> {
      if (plugins.length) await ensure();
      automation.start();
    },
    async augment(messages: unknown, options: unknown) {
      return host?.initialized
        ? require('../main/ds-compat/service-setup').augmentRequest(host, messages, options)
        : { messages, options };
    },
    schemas(agent: { sessionKey?: unknown }): unknown[] {
      if (!host?.initialized) return [];
      return [...host.toolsService.registrations]
        .filter((def) => host!.surfaceTool(`ds__${def.pluginId}__${def.name}`, agent.sessionKey))
        .map((def) => ({
          type: 'function',
          function: {
            name: `ds__${def.pluginId}__${def.name}`,
            description: def.description,
            parameters: def.parameters,
          },
        }));
    },
    async close(): Promise<void> {
      automation.stop();
      off();
      await host?.dispose();
    },
  };
}

export = { createNodeExtensions };
