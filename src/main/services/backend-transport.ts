/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface TransportSettings {
  sessions?: {
    maxConcurrent?: number;
    maxSubagents?: number;
  };
  llm?: {
    pool?: Array<{
      id?: string;
      enabled?: boolean;
      model?: string;
      provider?: string;
    }>;
  };
}
interface SessionRecord {
  key: string;
  conversationId?: string;
  title?: string;
  status?: string;
  mode?: string;
  profile?: string;
  workspacePath?: string;
  busy?: boolean;
  agent?: { messagingId?: string };
}
interface SessionMap extends Map<
  string,
  SessionRecord & { agent: { messagingId?: string }; finished: Promise<unknown> }
> {}
interface SendResult {
  ok?: boolean;
  error?: string;
}
interface SubagentConfig {
  mode?: string;
  workspacePath?: string;
  [key: string]: unknown;
}
interface BackendRuntimeOwner {
  superAgentService?: {
    request(action: string, payload: Record<string, unknown>): Promise<{ id: string }>;
  };
  sessions: SessionMap;
  listSessions(): SessionRecord[];
  getSession(key: string): SessionRecord | undefined;
  sendMessage(
    key: string,
    text: string,
    content: unknown[],
    options: { origin: string },
  ): Promise<SendResult>;
  requestPluginApproval(payload: BackendPayload, signal?: AbortSignal): Promise<unknown>;
  requestPluginQuestions(payload: BackendPayload, signal?: AbortSignal): Promise<unknown>;
  close(key: string): Promise<unknown>;
  agentAction(key: string, action: string, args: unknown[]): Promise<{ result: unknown }>;
  getHistory(
    mode: string,
    sessionId: string | undefined,
    workspacePath: string | undefined,
  ): Promise<{ ok?: boolean } | null | undefined>;
  createSession(config: Record<string, unknown>): SessionRecord;
  configureNativeSubagent(key: string, config: SubagentConfig): unknown;
  openHistory(key: string, sessionId: string): Promise<{ ok?: boolean; error?: string }>;
  setWorkspace(key: string, cwd: string): Promise<{ ok?: boolean; error?: string }>;
  configureSession(key: string, config: Record<string, unknown>): Promise<unknown>;
  stop(key: string): Promise<unknown>;
  projectAgentMessages(key: string, messages: unknown[]): unknown;
  inject(key: string, text: string): unknown;
}
interface BackendPayload {
  delivery?: { mode?: string };
  prompt?: string;
  requestId?: unknown;
  taskId?: unknown;
  sessionKey?: string;
  sessionId?: string;
  focus?: unknown;
  cwd?: string;
  model?: string;
  provider?: string;
  reasoningEffort?: unknown;
  maxTokens?: number;
  seedMessages?: unknown;
  instructions?: string;
  kind?: string;
  messages?: unknown[];
  text?: unknown;
  [key: string]: unknown;
}
interface BackendTransportOptions {
  getRuntime: () => BackendRuntimeOwner | null | undefined;
  publish: (channel: string, payload: unknown) => void;
  getSettings?: () => TransportSettings;
  getSubagentConfig?: (sessionId: string | undefined) => SubagentConfig | null | undefined;
}

// Plugins and automations use the same owner whether or not a GUI is attached.
function createBackendTransport({
  getRuntime,
  publish,
  getSettings = () => ({}),
  getSubagentConfig = () => null,
}: BackendTransportOptions) {
  const queued = new Map<string, Promise<unknown>>(),
    generations = new Map<string, number>();
  const handles = (channel: string) =>
    [
      'automation:dispatch',
      'ds:agentCreate',
      'ds:agentResume',
      'ds:pluginAgentMessage',
      'ds:approvalRequest',
      'ds:questionsRequest',
      'ds:agentClose',
      'ds:compact',
    ].includes(channel);
  function runtime(): BackendRuntimeOwner {
    const value = getRuntime();
    if (!value) throw new Error('Shared backend is not ready');
    return value;
  }
  function find(owner: BackendRuntimeOwner, identity: string | undefined) {
    return owner
      .listSessions()
      .find(
        (s) =>
          s.key === identity ||
          s.conversationId === identity ||
          owner.sessions?.get(s.key)?.agent.messagingId === identity,
      );
  }
  function metadata(owner: BackendRuntimeOwner, key: string) {
    const s = owner.getSession(key)!;
    return {
      sessionKey: key,
      id: s.conversationId || key,
      title: s.title,
      status: s.status,
      mode: s.mode,
      cwd: s.workspacePath,
    };
  }
  function admit(owner: BackendRuntimeOwner, key: string, text: string) {
    const maximum = Math.max(1, Number(getSettings().sessions?.maxConcurrent) || 10);
    const child = owner.getSession(key)?.profile === 'subagent';
    const limit = child
      ? Math.max(1, Math.min(16, Number(getSettings().sessions?.maxSubagents) || 4))
      : maximum;
    if (
      !owner.getSession(key)?.busy &&
      owner.listSessions().filter((s) => s.busy && (s.profile === 'subagent') === child).length >=
        limit
    )
      throw new Error('Maximum concurrent sessions reached');
    owner
      .sendMessage(key, String(text || ''), [], { origin: 'plugin' })
      .then((result) => {
        if (!result.ok) publish('notifications:toast', { type: 'error', message: result.error });
      })
      .catch((error) => publish('notifications:toast', { type: 'error', message: error.message }));
  }
  async function request(
    channel: string,
    payload: BackendPayload = {},
    _timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<unknown> {
    signal?.throwIfAborted();
    const owner = runtime();
    if (channel === 'automation:dispatch' && payload.delivery?.mode === 'superagent') {
      if (!owner.superAgentService) throw Error('SuperAgent is unavailable');
      const accepted = await owner.superAgentService.request('submit', {
        text: String(payload.prompt || ''),
        mode: 'chat',
        operationId: payload.requestId,
        threadId: 'automation:' + payload.taskId,
      });
      return { sessionKey: 'superagent:' + accepted.id, eventId: accepted.id, accepted: true };
    }
    if (channel === 'ds:approvalRequest') return owner.requestPluginApproval(payload, signal);
    if (channel === 'ds:questionsRequest') return owner.requestPluginQuestions(payload, signal);
    if (channel === 'ds:agentClose')
      return owner.close((find(owner, payload.sessionKey)?.key || payload.sessionKey)!);
    const childConfig = getSubagentConfig(payload.sessionId);
    if (payload.sessionId?.startsWith('native-sub-') && !childConfig)
      throw new Error('Native subagent delegation policy is unavailable');
    if (channel === 'ds:compact')
      return (await owner.agentAction(payload.sessionKey!, 'compactNow', [payload.focus])).result;
    if (channel === 'ds:agentResume') {
      let session = owner
        .listSessions()
        .find(
          (s) =>
            s.key === payload.sessionId || String(s.conversationId) === String(payload.sessionId),
        );
      if (!session) {
        const history = await owner.getHistory(
          childConfig?.mode || 'chat',
          payload.sessionId,
          childConfig?.workspacePath,
        );
        if (!history || history.ok === false) throw new Error('Conversation does not exist');
        session = owner.createSession({
          mode: childConfig?.mode || 'chat',
          key: payload.sessionId,
          conversationId: payload.sessionId,
          workspacePath: childConfig?.workspacePath,
          profile: childConfig ? 'subagent' : 'default',
        });
        if (childConfig) owner.configureNativeSubagent(session.key, childConfig);
        try {
          const result = await owner.openHistory(session.key, payload.sessionId!);
          if (!result.ok) throw new Error(result.error);
          signal?.throwIfAborted();
        } catch (error) {
          await owner.close(session.key);
          throw error;
        }
      }
      return metadata(owner, session.key);
    }
    let session: SessionRecord | undefined;
    if (channel === 'automation:dispatch' && payload.delivery?.mode === 'continue')
      session = owner
        .listSessions()
        .filter((s) => s.mode === 'chat' && s.profile === 'default')
        .at(-1);
    const created = !session;
    if (created) {
      // createSession reuses a matching key. A plugin must never accidentally
      // claim an existing frontend conversation or close it during rollback.
      if (channel === 'ds:agentCreate' && payload.sessionId && owner.getSession(payload.sessionId))
        throw new Error('Session already exists');
      session = owner.createSession({
        mode: childConfig?.mode || 'chat',
        workspacePath: childConfig?.workspacePath,
        profile: childConfig ? 'subagent' : 'default',
        ...(channel === 'ds:agentCreate' && payload.sessionId
          ? { key: payload.sessionId, conversationId: payload.sessionId }
          : {}),
      });
    }
    try {
      if (childConfig) owner.configureNativeSubagent(session!.key, childConfig);
      if (payload.cwd && !childConfig) {
        const result = await owner.setWorkspace(session!.key, payload.cwd);
        if (!result.ok) throw new Error(result.error);
      }
      if (
        payload.model ||
        payload.provider ||
        payload.reasoningEffort !== undefined ||
        payload.maxTokens !== undefined
      ) {
        const pool = getSettings().llm?.pool || [];
        const routeId = payload.provider?.startsWith('cibyp:')
          ? payload.provider.slice(6)
          : undefined;
        const entry = pool.find(
          (e) =>
            e.enabled !== false &&
            (routeId
              ? e.id === routeId
              : e.model === payload.model &&
                (!payload.provider ||
                  payload.provider === 'cibyp' ||
                  e.provider === payload.provider)),
        );
        if (routeId && !entry) throw new Error('Plugin model pool route is unavailable');
        if (
          payload.maxTokens !== undefined &&
          (!Number.isSafeInteger(payload.maxTokens) || payload.maxTokens < 1)
        )
          throw new Error('Invalid plugin output token limit');
        await owner.configureSession(session!.key, {
          llmOverride: {
            ...(entry
              ? { poolEntryId: entry.id, model: entry.model, provider: entry.provider }
              : {}),
            ...(payload.model ? { model: payload.model } : {}),
            ...(payload.provider && payload.provider !== 'cibyp' && !routeId
              ? { provider: payload.provider }
              : {}),
            ...(payload.reasoningEffort !== undefined
              ? { reasoningEffort: payload.reasoningEffort }
              : {}),
            ...(payload.maxTokens !== undefined ? { maxResponseTokens: payload.maxTokens } : {}),
          },
        });
      }
      if (payload.seedMessages)
        await owner.configureSession(session!.key, { pluginSeed: payload.seedMessages });
      signal?.throwIfAborted();
      const text = channel === 'automation:dispatch' ? payload.prompt : payload.instructions;
      if (text) admit(owner, session!.key, text);
      // Acknowledgement means accepted, rather than waiting for a whole LLM turn.
      return metadata(owner, session!.key);
    } catch (error) {
      if (created) await owner.close(session!.key);
      throw error;
    }
  }
  async function send(channel: string, payload: BackendPayload = {}): Promise<unknown> {
    if (channel !== 'ds:pluginAgentMessage') {
      publish(channel, payload);
      return;
    }
    const owner = runtime();
    const session = find(owner, payload.sessionKey);
    if (!session) throw new Error('Conversation does not exist');
    const key = session.key;
    if (payload.kind === 'stop') {
      generations.set(key, (generations.get(key) || 0) + 1);
      return owner.stop(key);
    }
    if (payload.kind === 'project') return owner.projectAgentMessages(key, payload.messages || []);
    if (payload.kind === 'inject') return owner.inject(key, String(payload.text || ''));
    const generation = generations.get(key) || 0;
    const operation = (queued.get(key) || Promise.resolve())
      .catch(() => {})
      .then(async () => {
        while (owner.sessions.get(key)?.busy) await owner.sessions.get(key)!.finished;
        if ((generations.get(key) || 0) !== generation || !owner.getSession(key)) return;
        const child = owner.getSession(key)?.profile === 'subagent';
        const maximum = child
          ? Math.max(1, Math.min(16, Number(getSettings().sessions?.maxSubagents) || 4))
          : Math.max(1, Number(getSettings().sessions?.maxConcurrent) || 10);
        if (
          owner.listSessions().filter((s) => s.busy && (s.profile === 'subagent') === child)
            .length >= maximum
        )
          throw new Error('Maximum concurrent sessions reached');
        const result = await owner.sendMessage(key, String(payload.text || ''), [], {
          origin: 'plugin',
        });
        if (result?.ok === false) throw new Error(result.error || 'Agent turn failed');
        return result;
      });
    queued.set(key, operation);
    operation
      .finally(() => {
        if (queued.get(key) === operation) queued.delete(key);
      })
      .catch(() => {});
    return operation;
  }
  return { handles, request, send };
}
export { createBackendTransport };
