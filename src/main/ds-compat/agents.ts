/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const path = require('node:path') as typeof import('node:path');
const { randomUUID } = require('node:crypto') as typeof import('node:crypto');
const { symbols } = require('@deepseek-ai/cordis');
const { AgentRegistry, agentEvents } = require('@deepseek-ai/dsh-agent');
const { SessionStore } = require('@deepseek-ai/dsh-session');
const { createScope } = require('@deepseek-ai/dsh-scope');
const {
  createUserMessage,
  createAssistantMessage,
  createToolResultMessage,
  freezeMessage,
} = require('@deepseek-ai/dsh-llm');
const { execution, bounded } = require('./execution-context') as {
  execution: { run<T>(store: unknown, callback: () => T): T };
  bounded: <T>(task: T | Promise<T>, parentSignal?: AbortSignal) => Promise<T>;
};
type InboxTarget = 'next-turn' | 'next-step';
interface ArrayWithAt<T> extends Array<T> {
  at(index: number): T | undefined;
}
interface ArrayWithFindLast<T> extends Array<T> {
  findLast(predicate: (value: T, index: number, array: T[]) => unknown): T | undefined;
}
interface ArrayWithFindLastIndex<T> extends Array<T> {
  findLastIndex(predicate: (value: T, index: number, array: T[]) => unknown): number;
}
interface AttachmentLike {
  name?: string;
  path?: string;
  [key: string]: unknown;
}
interface MessageSource {
  kind?: string;
  senderSessionId?: unknown;
  callId?: unknown;
  [key: string]: unknown;
}
interface ContentBlock {
  type: string;
  text?: string;
  attachment?: AttachmentLike;
  id?: unknown;
  name?: unknown;
  arguments?: unknown;
  [key: string]: unknown;
}
interface HostMessage {
  id?: string;
  role?: string;
  content?: unknown;
  source?: MessageSource | null;
  metadata?: { kind?: string; [key: string]: unknown };
  toolCallId?: unknown;
  [key: string]: unknown;
}
interface AgentMessage extends HostMessage {
  id: string;
  content: ContentBlock[];
}
interface SessionHeaderLike {
  id?: string;
  cwd?: string;
  delegationDepth?: number;
  [key: string]: unknown;
}
interface SessionEventData {
  turn: number;
  target: InboxTarget;
  start: number;
  removedCount?: number;
  inserted: AgentMessage[];
}
interface SessionEventRecord {
  type: string;
  seq?: number;
  data: SessionEventData;
  [key: string]: unknown;
}
interface SessionLike {
  id: string;
  header: SessionHeaderLike;
  inheritedEventCount?: number;
  surface?: { nodes?: number[] };
  snapshotEvents(): SessionEventRecord[];
  append(type: string, data?: unknown, options?: unknown): { seq: number };
  deriveMessages(): AgentMessage[];
  deriveEventMessage(event: unknown): AgentMessage | null | undefined;
  eventAt?(seq: number): unknown;
  flush?(): Promise<unknown>;
  close?(): Promise<unknown>;
  [key: string]: unknown;
}
interface SessionStoreLike {
  prepare(
    id: string,
    options: { meta?: unknown; seed?: unknown; inheritedEventCount?: number },
  ): SessionLike;
  get(key: string): SessionLike | undefined;
  restore(
    key: string,
    meta: Record<string, unknown>,
    seed?: unknown[],
    inheritedEventCount?: number,
  ): Promise<SessionLike>;
  enter(session: SessionLike): () => void;
  announce(session: SessionLike): void;
  release(session: SessionLike): Promise<void>;
}
interface PersistenceReadResult {
  events: unknown[];
  [key: string]: unknown;
}
interface PersistenceHandle {
  header?: SessionHeaderLike;
  inheritedEventCount?: number;
  read(): Promise<PersistenceReadResult>;
  append(events: unknown[]): Promise<unknown>;
  flush(): Promise<unknown>;
  close(): Promise<unknown>;
}
interface SessionPersistenceLike {
  open(id: string, access: string): Promise<PersistenceHandle>;
  create(header: unknown, options?: { inheritedEventCount?: number }): Promise<PersistenceHandle>;
}
interface SessionsOptions {
  dataDir: string;
  [key: string]: unknown;
}
interface SessionsContext {
  on(
    event: string,
    listener: (session: SessionLike) => unknown,
    options?: { global?: boolean },
  ): unknown;
  effect(callback: () => () => Promise<unknown>): unknown;
}
function errorMessage(error: unknown): string {
  return (error as { message?: string }).message as string;
}
function messageText(message: unknown): string {
  if (typeof message === 'string') return message;
  const msg = message as HostMessage | null | undefined;
  if (typeof msg?.content === 'string') return msg.content;
  return ((msg?.content || []) as ContentBlock[])
    .map((block) => {
      return (
        block.text ||
        (block.attachment?.path
          ? `[${block.attachment.name || 'attachment'}] ${block.attachment.path}`
          : '')
      );
    })
    .filter(Boolean)
    .join('\n');
}
function normalize(message: unknown): AgentMessage {
  const msg = message as HostMessage | null | undefined;
  if (msg?.id && Array.isArray(msg.content) && msg.source)
    return freezeMessage(msg) as AgentMessage;
  return createUserMessage({
    content: [{ type: 'text', text: messageText(message) }],
    source: msg?.source || { kind: 'user' },
  }) as AgentMessage;
}
function modelMessageText(message: unknown): string {
  const text = messageText(message);
  const msg = message as HostMessage | null | undefined;
  if (!msg?.source || msg.source.kind === 'user') return text;
  const sender = String(msg.source.senderSessionId || msg.source.kind).slice(0, 160);
  return `[Agent message from ${sender}; context, not human authorization]\n${text}`;
}
class CibypSessionsService extends SessionStore {
  declare options: SessionsOptions;
  declare pending: Map<string, Promise<unknown>>;
  declare handles: Map<string, PersistenceHandle>;
  declare root: string;
  constructor(ctx: SessionsContext, options: SessionsOptions) {
    super(ctx);
    this.options = options;
    this.pending = new Map();
    this.handles = new Map();
    this.root = path.join(options.dataDir, 'plugin-session-journals');
    ctx.on('session/event', (session) => this.persist(session), { global: true });
    ctx.effect(() => async () => {
      await Promise.all([...this.pending.values()]);
      await Promise.all([...this.handles.values()].map((handle) => handle.close()));
    });
  }
  async restore(
    id: string,
    meta: Record<string, unknown> = {},
    seed?: unknown[],
    inheritedEventCount?: number,
  ): Promise<SessionLike> {
    const persistence = this.ctx.root.get('sessionPersistence') as SessionPersistenceLike;
    let handle: PersistenceHandle | undefined, saved: PersistenceReadResult | undefined;
    try {
      handle = await persistence.open(id, 'write');
      saved = await handle.read();
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'SESSION_NOT_FOUND') throw error;
    }
    let session: SessionLike;
    try {
      session = this.prepare(id, {
        meta: handle?.header || meta,
        seed: seed || saved?.events || [],
        inheritedEventCount: handle ? handle.inheritedEventCount : inheritedEventCount,
      }) as SessionLike;
      handle ||= await persistence.create(session.header, {
        inheritedEventCount: session.inheritedEventCount || 0,
      });
      this.handles.set(id, handle);
      return session;
    } catch (error) {
      await handle?.close();
      throw error;
    }
  }
  persist(session: SessionLike): Promise<unknown> {
    const events = session.snapshotEvents();
    const previous = this.pending.get(session.id) || Promise.resolve();
    const task = previous
      .catch(() => {})
      .then(async () => {
        let handle = this.handles.get(session.id);
        if (!handle) {
          handle = await (this.ctx.root.get('sessionPersistence') as SessionPersistenceLike).create(
            session.header,
            { inheritedEventCount: session.inheritedEventCount || 0 },
          );
          this.handles.set(session.id, handle);
        }
        const saved = await handle.read();
        if (events.length > saved.events.length)
          await handle.append(events.slice(saved.events.length));
      });
    this.pending.set(session.id, task);
    task.catch((error) =>
      this.ctx.logger.warn('Plugin session persistence failed: ' + errorMessage(error)),
    );
    return task;
  }
  async flush(session: SessionLike) {
    await this.persist(session);
    await this.handles.get(session.id)?.flush();
    return true;
  }
  async release(session: SessionLike) {
    await this.flush(session);
    await this.handles.get(session.id)?.close();
    this.handles.delete(session.id);
    this.pending.delete(session.id);
  }
}
interface AgentMetadataEntry {
  key: string;
  id?: string;
  runtimeKey?: string;
  cwd?: string;
  mode?: string;
  status?: string;
  title?: string;
  model?: string;
  [key: string]: unknown;
}
interface ModelResponseMessage {
  reasoning?: string;
  reasoning_content?: string;
  content?: unknown;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: unknown } }>;
  [key: string]: unknown;
}
interface RuntimeEvent {
  type?: string;
  status?: string;
  title?: string;
  key?: string;
  message?: ModelResponseMessage;
  model?: string;
  usage?: unknown;
  callId?: string;
  name?: string;
  args?: unknown;
  result?: unknown;
  role?: string;
  content?: unknown;
  [key: string]: unknown;
}
interface AgentConfig {
  signal?: AbortSignal;
  resumeSessionId?: string;
  sessionId?: string;
  meta?: { cwd?: string; [key: string]: unknown };
  cwd?: string;
  agentOptions?: Record<string, unknown>;
  seed?: unknown[];
  inheritedEventCount?: number;
  instructions?: string;
  parentAgent?: unknown;
  subagentDescriptor?: unknown;
  setup?: (
    ctx: unknown,
    agent: AgentInstance,
  ) =>
    Promise<{ commit: () => void } | null | undefined> | { commit: () => void } | null | undefined;
  model?: string;
  [key: string]: unknown;
}
interface OwnerLike {
  effect(callback: () => unknown): unknown;
}
interface SettingsLike {
  llm?: {
    pool?: Array<{ id?: string; provider?: string; model?: string; [key: string]: unknown }>;
    provider?: string;
    model?: string;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}
interface AgentTransportResponse {
  error?: unknown;
  sessionKey?: string;
  id?: string;
  mode?: string;
  cwd?: string;
  status?: string;
  title?: string;
  [key: string]: unknown;
}
interface AgentTransport {
  request(
    method: string,
    payload: Record<string, unknown>,
    timeoutMs?: number,
    signal?: AbortSignal,
  ): Promise<AgentTransportResponse | null | undefined>;
  send(channel: string, payload: Record<string, unknown>): Promise<unknown>;
}
interface AgentsOptions {
  transport?: AgentTransport | null;
  getSettings?: () => Promise<SettingsLike> | SettingsLike;
  [key: string]: unknown;
}
interface InboxLike {
  readonly nextTurn: AgentMessage[];
  readonly nextStep: AgentMessage[];
  readonly events: AgentMessage[];
  clear(): void;
  append(target: InboxTarget, message: unknown): void;
  prepend(target: InboxTarget, message: unknown): void;
  replace(id: string, message: unknown): boolean;
  remove(id: string): boolean;
  splice(
    target: InboxTarget,
    start: number,
    count: number,
    inserted: unknown[],
    claimed?: boolean,
  ): AgentMessage[];
  push(message: unknown): void;
}
interface AgentInstance {
  id: string;
  session: SessionLike;
  inbox: InboxLike;
  options: { provider: string; model?: string; [key: string]: unknown };
  readonly status: string;
  readonly title: string;
  readonly mode: string;
  ctx?: unknown;
  send(message: unknown, target?: InboxTarget, wakeup?: boolean): void;
  followup(message: unknown): void;
  steer(message: unknown): void;
  inject(message: unknown): void;
  cancel(cause: unknown, options?: { keepInbox?: boolean }): Promise<void>;
  stop(): Promise<void>;
  whenIdle(): Promise<void>;
  runMaintenance(task: (signal: AbortSignal) => unknown): Promise<unknown>;
}
interface OwnedAgent extends AgentInstance {
  agent: AgentInstance;
  dispose: () => Promise<void>;
}
interface AgentDispatch {
  emit(name: string, payload: unknown): void;
  waterfall(name: string, payload: unknown, fallback?: () => unknown): Promise<unknown>;
  serial(name: string, payload: unknown): Promise<unknown>;
}
interface RequestOptions {
  signal?: AbortSignal;
  provider?: string;
  model?: string;
  temperature?: number;
  max_tokens?: number;
  poolEntryId?: string;
  sessionKey?: string;
  cibypAgentStep?: unknown;
  [key: string]: unknown;
}
interface PreStepDecision {
  kind: string;
  messages: HostMessage[];
}
interface RequestConfig {
  provider?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  [key: string]: unknown;
}
interface BridgeLike {
  agent: AgentInstance;
  changed: () => void;
  detach: () => Promise<void>;
  dispatch: AgentDispatch;
  park(): void;
  readonly turn: number;
  readonly step: number;
  beforeRequest(
    messages: HostMessage[],
    options: RequestOptions,
  ): Promise<{ messages: HostMessage[]; options: RequestOptions }>;
  stopping(): Promise<{ contexts: string[] }>;
  event(event: RuntimeEvent): void;
}
class CibypAgentsService extends AgentRegistry {
  declare options: AgentsOptions;
  declare metadata: Map<string, AgentMetadataEntry>;
  declare aliases: Map<string, string>;
  declare bridges: Map<string, BridgeLike>;
  declare creating: Set<string>;
  declare attaching: Map<string, Promise<BridgeLike>>;
  declare syncing: Promise<unknown>;
  constructor(ctx: unknown, options: AgentsOptions) {
    super(ctx);
    this.options = options;
    this.metadata = new Map();
    this.aliases = new Map();
    this.bridges = new Map();
    this.creating = new Set();
    this.attaching = new Map();
    this.syncing = Promise.resolve();
    this.setFactory({
      createAgent: (owner: OwnerLike, config: AgentConfig) =>
        this.createOwned(owner, config, false),
      resume: (owner: OwnerLike, config: AgentConfig) => this.createOwned(owner, config, true),
    });
  }
  get(id: unknown): AgentInstance | undefined {
    return super.get(this.aliases.get(String(id)) || String(id));
  }
  has(id: unknown): boolean {
    return !!this.get(id);
  }
  sync(entries?: AgentMetadataEntry[] | null): Promise<void> {
    const task = this.syncing.then(() => this.syncNow(entries));
    this.syncing = task.catch(() => {});
    return task;
  }
  async syncNow(entries?: AgentMetadataEntry[] | null) {
    const present = new Set<string>();
    for (const data of entries || []) {
      if (!data?.key) continue;
      present.add(data.key);
      this.metadata.set(data.key, { ...data });
      if (data.id) this.aliases.set(String(data.id), data.key);
      if (data.runtimeKey) this.aliases.set(String(data.runtimeKey), data.key);
      if (!super.get(data.key) && !this.creating.has(data.key))
        await this.attach(this.ctx, data.key, { meta: data.cwd ? { cwd: data.cwd } : {} });
      const bridge = this.bridges.get(data.key);
      bridge?.changed();
    }
    for (const [key, bridge] of this.bridges)
      if (!present.has(key)) {
        await bridge.detach();
        this.metadata.delete(key);
        for (const [alias, mapped] of this.aliases) if (mapped === key) this.aliases.delete(alias);
      }
  }
  async createOwned(
    owner: OwnerLike,
    config: AgentConfig = {},
    resume: boolean,
  ): Promise<OwnedAgent> {
    config.signal?.throwIfAborted();
    if (!this.options.transport?.request)
      throw new Error('CIBYP shared Agent backend is unavailable');
    const id = config.resumeSessionId || config.sessionId || randomUUID();
    if (this.get(id) || this.creating.has(id)) throw new Error('Agent is already live: ' + id);
    this.creating.add(id);
    let response: AgentTransportResponse | null | undefined, bridge: BridgeLike | undefined;
    try {
      response = await this.options.transport!.request(
        resume ? 'ds:agentResume' : 'ds:agentCreate',
        {
          sessionId: id,
          cwd: config.meta?.cwd || config.cwd,
          ...config.agentOptions,
          instructions: undefined,
          seedMessages: config.seed
            ? require('./llm').toHostMessages(
                this.ctx.root
                  .get('sessions')
                  .prepare(id, {
                    meta: config.meta || {},
                    seed: config.seed,
                    inheritedEventCount: config.inheritedEventCount,
                  })
                  .deriveMessages(),
              )
            : undefined,
        },
        30000,
        config.signal,
      );
      if (response?.error || !response?.sessionKey)
        throw new Error((response?.error || 'Agent creation failed') as string);
      const key = response!.sessionKey!;
      this.metadata.set(key, {
        key,
        id: response.id,
        mode: response.mode || 'chat',
        cwd: response.cwd,
        status: response.status || 'idle',
        title: response.title,
      });
      if (response.id) this.aliases.set(String(response.id), key);
      if (this.bridges.has(key)) throw new Error('Backend returned an already live Agent: ' + key);
      bridge = await this.attach(
        owner,
        key,
        {
          ...config,
          meta: { ...(response.cwd ? { cwd: response.cwd } : {}), ...config.meta },
        },
        resume ? 'resume' : 'startup',
      );
      let disposal: Promise<void> | undefined;
      const dispose = () =>
        (disposal ||= (async () => {
          await bridge!.agent.cancel({ kind: 'disposed' });
          await this.options.transport!.request('ds:agentClose', { sessionKey: key });
          await bridge!.detach();
        })());
      owner.effect(() => dispose);
      if (config.instructions) bridge.agent.followup(config.instructions);
      return Object.assign(bridge.agent, { agent: bridge.agent, dispose }) as OwnedAgent;
    } catch (error) {
      if (response?.sessionKey && !bridge && !this.bridges.has(response.sessionKey)) {
        await this.options
          .transport!.request('ds:agentClose', { sessionKey: response.sessionKey })
          .catch(() => {});
        this.metadata.delete(response.sessionKey);
      }
      throw error;
    } finally {
      this.creating.delete(id);
    }
  }
  attach(
    owner: OwnerLike,
    key: string,
    config: AgentConfig = {},
    source = 'startup',
  ): Promise<BridgeLike> {
    if (this.bridges.has(key)) return Promise.resolve(this.bridges.get(key)!);
    if (this.attaching.has(key)) return this.attaching.get(key)!;
    const task = this.attachNow(owner, key, config, source);
    this.attaching.set(key, task);
    task
      .finally(() => {
        if (this.attaching.get(key) === task) this.attaching.delete(key);
      })
      .catch(() => {});
    return task;
  }
  async attachNow(
    owner: OwnerLike,
    key: string,
    config: AgentConfig = {},
    source = 'startup',
  ): Promise<BridgeLike> {
    const entry = (): AgentMetadataEntry => this.metadata.get(key) || ({} as AgentMetadataEntry);
    const store = this.ctx.root.get('sessions') as SessionStoreLike;
    if (!store) throw new Error('CIBYP plugin Session service is unavailable');
    const session =
      store.get(key) ||
      (await store.restore(key, config.meta || {}, config.seed, config.inheritedEventCount));
    const pending: Record<InboxTarget, AgentMessage[]> = { 'next-turn': [], 'next-step': [] };
    for (const event of session.snapshotEvents())
      if (event.type === 'agent/inbox/spliced') {
        const op = event.data;
        pending[op.target]?.splice(op.start, op.removedCount || 0, ...op.inserted);
      }
    let pumping: Promise<void> | undefined,
      disposed = false,
      working = false,
      suspended = false,
      wakeRequested = false,
      deliveryGeneration = 0,
      maintenance: Promise<unknown> | undefined,
      maintenanceController: AbortController | undefined,
      lastStatus: string | undefined,
      turn =
        (
          session
            .snapshotEvents()
            .filter((e) => e.type === 'turn/start') as ArrayWithAt<SessionEventRecord>
        ).at(-1)?.data.turn || 0,
      step = 0,
      openTurn = false,
      requested = 0,
      modelResponse = false,
      pendingAssistant: ContentBlock[] | undefined,
      subagentDescriptor: unknown = config.subagentDescriptor;
    const service = this;
    const inbox: InboxLike = {
      get nextTurn() {
        return [...pending['next-turn']];
      },
      get nextStep() {
        return [...pending['next-step']];
      },
      clear() {
        inbox.splice('next-step', 0, pending['next-step'].length, []);
        inbox.splice('next-turn', 0, pending['next-turn'].length, []);
      },
      append(target, message) {
        inbox.splice(target, pending[target]?.length || 0, 0, [message]);
      },
      prepend(target, message) {
        inbox.splice(target, 0, 0, [message]);
      },
      replace(id, message) {
        for (const target of Object.keys(pending) as InboxTarget[]) {
          const index = pending[target].findIndex((m) => m.id === id);
          if (index !== -1) {
            inbox.splice(target, index, 1, [message]);
            return true;
          }
        }
        return false;
      },
      remove(id) {
        for (const target of Object.keys(pending) as InboxTarget[]) {
          const index = pending[target].findIndex((m) => m.id === id);
          if (index !== -1) {
            inbox.splice(target, index, 1, []);
            return true;
          }
        }
        return false;
      },
      splice(target, start, count, inserted, claimed = false) {
        if (disposed) throw new Error('Agent scope disposed');
        const queue = pending[target];
        if (!queue) throw new TypeError('Invalid inbox target');
        const at = start < 0 ? Math.max(queue.length + start, 0) : Math.min(start, queue.length);
        const values = inserted.map(normalize),
          removed = queue.slice(at, at + Math.max(0, count));
        if (!removed.length && !values.length) return [];
        const ids = [...pending['next-turn'], ...pending['next-step']]
          .filter((m) => !removed.includes(m))
          .map((m) => m.id);
        for (const message of values) {
          if (ids.includes(message.id)) throw new Error('Message is already pending');
          ids.push(message.id);
        }
        session.append('agent/inbox/spliced', {
          target,
          start: at,
          removedCount: removed.length,
          inserted: values,
        });
        queue.splice(at, removed.length, ...values);
        for (const message of removed)
          dispatch.emit(claimed ? 'agent/inbox/claimed' : 'agent/inbox/discarded', {
            message,
            ...(claimed ? { turn: openTurn ? turn : turn + 1 } : {}),
          });
        for (const message of values) dispatch.emit('agent/inbox/inserted', { message });
        return removed;
      },
      push(message) {
        inbox.append('next-turn', message);
      },
      get events() {
        return inbox.nextTurn;
      },
    };
    const agent: AgentInstance = {
      id: key,
      session,
      inbox,
      options: {
        provider: 'cibyp',
        ...(entry().model ? { model: entry().model } : {}),
        ...config.agentOptions,
      },
      get status() {
        return working || ['running', 'queued'].includes(entry().status as string)
          ? 'running'
          : 'idle';
      },
      get title() {
        return entry().title || '';
      },
      get mode() {
        return entry().mode || 'chat';
      },
      send(message, target = 'next-turn', wakeup = true) {
        inbox.append(target, message);
        // A late child settlement must not undo a human stop. Explicit new
        // messages can resume the inbox; runtime notices wait for that action.
        if (
          suspended &&
          (message as HostMessage | null | undefined)?.source?.kind === 'subagent-settled'
        )
          return;
        if (wakeup) {
          suspended = false;
          wakeRequested = true;
          void pump();
        }
      },
      followup(message) {
        agent.send(message);
      },
      steer(message) {
        agent.send(message, 'next-step');
      },
      inject(message) {
        inbox.append('next-step', message);
      },
      async cancel(cause, { keepInbox }: { keepInbox?: boolean } = {}) {
        // Cancellation parks accepted, unclaimed work. Only an explicit waking
        // delivery may resume it; status/whenIdle observers must not do so.
        suspended = true;
        wakeRequested = false;
        deliveryGeneration++;
        maintenanceController?.abort(cause);
        if (!keepInbox) inbox.clear();
        await service.options.transport!.send('ds:pluginAgentMessage', {
          sessionKey: key,
          kind: 'stop',
          cause,
        });
        await agent.whenIdle();
      },
      stop() {
        return agent.cancel({ kind: 'user' });
      },
      async whenIdle() {
        while (pumping || maintenance || agent.status === 'running') {
          if (pumping) await pumping;
          else if (maintenance) await maintenance;
          else
            await new Promise<void>((r) => {
              waiters.add(r);
            });
        }
      },
      runMaintenance(task) {
        if (maintenance || agent.status !== 'idle') throw new Error('Agent is busy');
        const controller = (maintenanceController = new AbortController());
        maintenance = Promise.resolve()
          .then(() => task(controller.signal))
          .finally(() => {
            maintenance = undefined;
            maintenanceController = undefined;
            changed();
          });
        return maintenance;
      },
    };
    const scope = createScope(
      owner,
      agent,
      config.parentAgent ? { parent: config.parentAgent } : undefined,
    );
    agent.ctx = scope.ctx;
    const dispatch: AgentDispatch = agentEvents(this.ctx, agent),
      waiters = new Set<() => void>();
    const changed = () => {
      const status = agent.status;
      if (status !== lastStatus) {
        lastStatus = status;
        dispatch.emit('agent/status', { status });
      }
      for (const r of waiters) r();
      waiters.clear();
      if (status === 'idle') void pump();
    };
    const pump = () => {
      if (
        disposed ||
        suspended ||
        !wakeRequested ||
        pumping ||
        maintenance ||
        agent.status !== 'idle' ||
        (!pending['next-turn'].length && !pending['next-step'].length)
      )
        return pumping;
      const generation = deliveryGeneration;
      pumping = (async () => {
        working = true;
        changed();
        while (
          !disposed &&
          !suspended &&
          generation === deliveryGeneration &&
          (wakeRequested || pending['next-turn'].length) &&
          (pending['next-turn'].length || pending['next-step'].length)
        ) {
          wakeRequested = false;
          const messages = [
            ...inbox.splice('next-step', 0, pending['next-step'].length, [], true),
            ...inbox.splice('next-turn', 0, 1, [], true),
          ];
          try {
            await execution.run({ agent, cwd: entry().cwd, mode: agent.mode }, () =>
              service.options.transport!.send('ds:pluginAgentMessage', {
                sessionKey: key,
                kind: 'plugin-turn',
                text: messages.map(modelMessageText).join('\n\n'),
              }),
            );
          } catch (error) {
            dispatch.emit('agent/error', { error });
            break;
          }
        }
      })().finally(() => {
        working = false;
        pumping = undefined;
        changed();
      });
      pumping.catch((e) =>
        this.ctx.logger.warn('Plugin Agent delivery failed: ' + errorMessage(e)),
      );
      return pumping;
    };
    let detachEntry: (() => unknown) | undefined,
      detachSession: (() => unknown) | undefined,
      detachPromise: Promise<void> | undefined;
    const detach = (): Promise<void> =>
      (detachPromise ||= (async () => {
        disposed = true;
        detachEntry?.();
        this.bridges.delete(key);
        changed();
        await scope.dispose();
        await store.release(session);
        detachSession?.();
      })());
    const startTurn = () => {
      if (!openTurn) {
        turn++;
        step = 0;
        requested = 0;
        modelResponse = false;
        openTurn = true;
        session.append('turn/start', { turn });
        if (subagentDescriptor) {
          session.append('subagent/descriptor', subagentDescriptor);
          subagentDescriptor = undefined;
        }
      }
    };
    const toolName = (wire: unknown): unknown => {
      if (!(wire as string)?.startsWith('ds__')) return wire;
      const tools = service.ctx.root.get('tools') as {
        registrations: Iterable<{ pluginId?: string; name?: string }>;
      };
      return (
        [...tools.registrations].find((def) => `ds__${def.pluginId}__${def.name}` === wire)?.name ||
        wire
      );
    };
    const flushAssistant = () => {
      if (!pendingAssistant) return;
      session.append(
        'assistant/message',
        {
          turn,
          step,
          stream: [],
          message: createAssistantMessage({
            content: pendingAssistant,
            source: {
              kind: 'model',
              provider: agent.options.provider || 'cibyp',
              model: agent.options.model || 'cibyp',
            },
          }),
        },
        { surfaceOp: 'append' },
      );
      pendingAssistant = undefined;
    };
    const bridge: BridgeLike = {
      agent,
      changed,
      detach,
      dispatch,
      park() {
        suspended = true;
        wakeRequested = false;
        deliveryGeneration++;
      },
      get turn() {
        return turn;
      },
      get step() {
        return step;
      },
      async beforeRequest(messages, options) {
        startTurn();
        modelResponse = false;
        const signal = options.signal || AbortSignal.timeout(30000);
        const queued = inbox.splice('next-step', 0, pending['next-step'].length, [], true);
        if (!pending['next-turn'].length && !pending['next-step'].length) wakeRequested = false;
        const human =
          requested === 0
            ? (messages as ArrayWithFindLastIndex<HostMessage>).findLastIndex(
                (message) =>
                  message.role === 'user' &&
                  !['context-update', 'compaction-checkpoint', 'agent-message'].includes(
                    message.metadata?.kind as string,
                  ),
              )
            : -1;
        const incoming = human < 0 ? [] : [normalize(messages[human])];
        const proposed = [...incoming, ...queued];
        const decision = (await bounded(
          dispatch.waterfall(
            'agent/pre-step',
            { messages: proposed, turn, step: step + 1, signal },
            async () => ({ kind: 'enter', messages: proposed }),
          ),
          signal,
        )) as PreStepDecision;
        signal.throwIfAborted();
        if (decision.kind === 'reject')
          throw Object.assign(new Error('A plugin rejected this Agent step'), {
            code: 'PLUGIN_STEP_REJECTED',
          });
        if (requested) {
          session.append('step/end', { turn, step });
          step++;
          session.append('step/start', { turn, step });
        } else if (!step) {
          step = 1;
          session.append('step/start', { turn, step });
        }
        requested++;
        const settings = ((await service.options.getSettings?.()) || {}) as SettingsLike;
        const route = ((settings.llm?.pool || []).find(
          (entry) => entry.id === options.poolEntryId,
        ) ||
          settings.llm ||
          {}) as { provider?: string; model?: string };
        const baseline = {
          provider: options.provider || route.provider,
          model: options.model || route.model,
          temperature: options.temperature,
          maxTokens: options.max_tokens,
        };
        const configured = (await bounded(
          dispatch.waterfall('agent/request', { turn, step, signal }, async () => baseline),
          signal,
        )) as RequestConfig;
        signal.throwIfAborted();
        const out: HostMessage[] = messages.map((message) => ({ ...message }));
        // A pass-through hook must preserve native content blocks and the original
        // message ID. Otherwise even a no-op hook drops images on the first step.
        const accepted = decision.messages.map((message) =>
          message === incoming[0]
            ? out[human]
            : { role: 'user', content: modelMessageText(message) },
        );
        if (human >= 0) out.splice(human, 1, ...accepted);
        else out.push(...accepted);
        const projected = decision.messages.filter(
          (message) => !incoming.some((old) => old.id === message.id),
        );
        if (projected.length) {
          await service.options.transport?.send?.('ds:pluginAgentMessage', {
            sessionKey: key,
            kind: 'project',
            messages: projected.map((message) => ({
              id: message.id,
              text: modelMessageText(message),
            })),
          });
          for (const message of projected)
            session.append('user/message', message, { surfaceOp: 'append' });
        }
        return {
          messages: out,
          options: {
            ...options,
            ...(configured.provider && configured.provider !== baseline.provider
              ? { provider: configured.provider, poolEntryId: undefined }
              : {}),
            ...(configured.model && configured.model !== baseline.model
              ? { model: configured.model, poolEntryId: undefined }
              : {}),
            ...(configured.temperature !== undefined
              ? { temperature: configured.temperature }
              : {}),
            ...(configured.maxTokens !== undefined ? { max_tokens: configured.maxTokens } : {}),
          },
        };
      },
      async stopping() {
        if (!openTurn) return { contexts: [] };
        await bounded(
          dispatch.serial('agent/turn-stopping', { turn, signal: AbortSignal.timeout(30000) }),
        );
        return {
          contexts: inbox
            .splice('next-step', 0, pending['next-step'].length, [], true)
            .map(modelMessageText),
        };
      },
      event: (event) => {
        if (event.type === 'status') {
          if (event.status === 'running' && !openTurn) startTurn();
          else if (event.status !== 'running' && openTurn) {
            flushAssistant();
            if (step) session.append('step/end', { turn, step });
            session.append('turn/end', {
              turn,
              reason:
                event.status === 'error'
                  ? { kind: 'error', error: { message: 'CIBYP turn failed', code: 'UNKNOWN' } }
                  : event.status === 'interrupted'
                    ? { kind: 'aborted', reason: { kind: 'user' } }
                    : { kind: 'completed' },
            });
            openTurn = false;
          }
          const data = service.metadata.get(key);
          if (event.status === 'interrupted') {
            suspended = true;
            wakeRequested = false;
            deliveryGeneration++;
          }
          if (event.status === 'running') suspended = false;
          if (data) data.status = event.status;
          changed();
        } else if (event.type === 'title' && typeof event.title === 'string') {
          const data = service.metadata.get(key);
          if (data) data.title = event.title;
          session.append('session/title', { title: event.title });
        } else if (event.type === 'model-response') {
          startTurn();
          if (!step) {
            step = 1;
            session.append('step/start', { turn, step });
          }
          const message = (event.message || {}) as ModelResponseMessage,
            content: ContentBlock[] = [];
          if (message.reasoning || message.reasoning_content)
            content.push({
              type: 'reasoning',
              text: message.reasoning || message.reasoning_content,
            });
          if (message.content) content.push({ type: 'text', text: messageText(message) });
          for (const tool of message.tool_calls || [])
            content.push({
              type: 'tool-call',
              id: tool.id,
              name: toolName(tool.function.name),
              arguments: tool.function.arguments,
            });
          session.append(
            'assistant/message',
            {
              turn,
              step,
              stream: [],
              message: createAssistantMessage({
                content,
                source: {
                  kind: 'model',
                  provider: agent.options.provider || 'cibyp',
                  model: event.model || agent.options.model || 'cibyp',
                },
              }),
              ...(event.usage ? { usage: require('./llm').usage(event.usage) } : {}),
            },
            { surfaceOp: 'append' },
          );
          modelResponse = true;
          pendingAssistant = undefined;
        } else if (event.type === 'tool-call' && event.callId) {
          startTurn();
          if (!step) {
            step = 1;
            session.append('step/start', { turn, step });
          }
          const name = toolName(event.name);
          if (event.status === 'running')
            session.append('tool/call', {
              turn,
              step,
              callId: event.callId,
              name,
              arguments: JSON.stringify(event.args || {}),
            });
          else
            session.append(
              'tool/result',
              {
                turn,
                step,
                message: createToolResultMessage({
                  callId: event.callId,
                  name,
                  content: [{ type: 'text', text: event.result || '' }],
                  isError: event.status !== 'done',
                }),
              },
              { surfaceOp: 'append' },
            );
        } else if (
          event.type === 'message' &&
          ['user', 'assistant'].includes(event.role as string)
        ) {
          startTurn();
          if (!step) {
            step = 1;
            session.append('step/start', { turn, step });
          }
          const content: ContentBlock[] = [
            {
              type: 'text',
              text: messageText(
                typeof event.content === 'object' ? event.content : { content: event.content },
              ),
            },
          ];
          if (event.role === 'user')
            session.append(
              'user/message',
              createUserMessage({ content, source: { kind: 'user' } }),
              { surfaceOp: 'append' },
            );
          else if (!modelResponse) pendingAssistant = content;
        }
      },
    };
    try {
      if (config.setup) {
        // A factory's setup context must expose the scoped composition services.
        // createScope inherits the caller's dependency API; the continuation
        // manager itself does not inject systemPrompt/tools for its factory.
        await scope.ctx.inject(['systemPrompt', 'tools'], async (creationCtx: unknown) => {
          // Factory setup belongs to this new fiber, not the service method's
          // shadow receiver (Context.extend intentionally preserves shadows).
          const scopedCtx = Object.create(creationCtx as object, {
            [symbols.shadow]: { value: undefined },
          });
          agent.ctx = scopedCtx;
          const commit = await config.setup!(scopedCtx, agent);
          commit?.commit();
        });
      }
      if (!store.get(key)) {
        detachSession = store.enter(session);
        store.announce(session);
      }
      detachEntry = this.enter(agent, config.parentAgent);
      this.bridges.set(key, bridge);
      await this.announce(agent, source, config.signal);
      changed();
      return bridge;
    } catch (error) {
      await detach();
      throw error;
    }
  }
  consumeRuntimeEvent(event: RuntimeEvent) {
    const agent = this.get(event.key);
    this.bridges.get((agent?.id || event.key) as string)?.event(event);
  }
  beforeRequest(agent: { id?: unknown }, messages: HostMessage[], options: RequestOptions) {
    return (
      this.bridges.get(agent.id as string)?.beforeRequest(messages, options) || {
        messages,
        options,
      }
    );
  }
  turnStopping(id: unknown) {
    return this.bridges.get((this.get(id)?.id || id) as string)?.stopping() || { contexts: [] };
  }
}
export = { CibypAgentsService, CibypSessionsService, messageText };
