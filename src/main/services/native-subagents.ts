/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface SubagentModelInfo {
  model?: unknown;
  provider?: unknown;
  poolEntryId?: unknown;
  reasoningEffort?: unknown;
  [key: string]: unknown;
}

interface SubagentMessage {
  role?: string;
  content?: unknown;
  [key: string]: unknown;
}

interface SubagentRow {
  id: string;
  parentId: string;
  task: string;
  context?: string;
  tools: string[];
  model: SubagentModelInfo | null;
  mode: string;
  workspacePath?: unknown;
  hostWorkspacePath?: unknown;
  maxIterations?: number;
  status: string;
  startTime: number;
  endTime: number | null;
  iterations: number;
  toolUseCount: number;
  error?: unknown;
  quantContext?: unknown;
  messages?: SubagentMessage[];
  usage?: unknown;
  [key: string]: unknown;
}

type SubagentRecord = SubagentRow;

interface SubagentAnswer {
  ok: boolean;
  subAgentId: string;
  status?: string;
  result?: unknown;
  error?: unknown;
  iterations?: number;
}

interface AgentModelLike {
  id: string;
  messagingId?: string;
  conversationId?: string;
  settings: {
    llm: {
      provider?: string;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  contextManager: {
    getHistoryMessages(): SubagentMessage[];
  };
  sessionUsage?: unknown;
  codeWorkspacePath?: string;
  workspacePath?: string;
  subAgents: SubagentRecord[];
  onMessage?: (type: string, data: unknown) => void;
  saveToHistory(): void;
  getEnabledToolDefinitions(): Array<{ name: string }>;
  quantScopeContext?: unknown;
  getActiveModelId(): string;
  _llmOptions(): { provider?: string; poolEntryId?: unknown };
  getActiveReasoningEffort(): unknown;
  _accumulateUsage(usage: unknown, model: unknown): void;
}

interface AgentSessionLike {
  key: string;
  profile?: string;
  initialized?: boolean;
  mode: string;
  hostWorkspacePath?: string;
  lastError?: string | null;
  stopRequested?: boolean;
  agent: AgentModelLike;
  [key: string]: unknown;
}

interface AgentRuntimeLike {
  sessions: Map<string, AgentSessionLike>;
  initialize(options: { key: string }): Promise<unknown>;
}

interface AgentMailboxLike {
  id: string;
  session: {
    header: {
      parentSession?: string;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface HostLike {
  init(): Promise<unknown> | unknown;
  agentsService: {
    get(id: string): AgentMailboxLike | undefined;
    bridges: Map<string, { park(): void }>;
  };
  ctx: {
    subagents: {
      startContinuable(options: Record<string, unknown>): Promise<{
        messageId: string;
        [key: string]: unknown;
      }>;
      interrupt(id: string, options: Record<string, unknown>): unknown;
      sendMessage(
        agent: unknown,
        target: string,
        messages: Array<{ type: string; text: string }>,
        options: Record<string, unknown>,
      ): Promise<string>;
    };
  };
}

interface NativeSubagentsOptions {
  file: string;
  host?: HostLike | null;
  getHost?: () => HostLike;
  getRuntime: () => AgentRuntimeLike;
  sync: () => Promise<unknown> | unknown;
}

interface SubagentStartArgs {
  task?: unknown;
  maxIterations?: unknown;
  tools?: unknown;
  walletScope?: unknown;
  context?: unknown;
  wait?: unknown;
  [key: string]: unknown;
}

interface SubagentControlArgs {
  action?: unknown;
  targetId?: unknown;
  message?: unknown;
  [key: string]: unknown;
}

interface SubagentEvent {
  key: string;
  type?: string;
  status?: string;
  usage?: unknown;
  model?: unknown;
  role?: string;
  content?: unknown;
  [key: string]: unknown;
}

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { randomUUID } = require('node:crypto') as typeof import('node:crypto');
const QUANT_DEFAULT_TOOLS = [
  'quant_inspect',
  'quant_history',
  'quant_news_search',
  'quant_news_fetch',
  'quant_base_inspect',
  'quant_contract',
  'quant_wallets',
  'quant_agent_scopes',
];

const DEFAULT_TOOLS = [
  'readFile',
  'listDirectory',
  'localSearch',
  'createFile',
  'editFile',
  'copyFile',
  'makeDirectory',
  'getSystemInfo',
  'calculator',
  'webSearch',
  'webFetch',
  'runJavaScriptCode',
];
const CONTROL_TOOLS = ['sendAgentMessage', 'listSubAgents', 'interruptSubAgent'];
const MAX_SUB_AGENT_RECORDS = 100;

// Native tools are adapters to the SAME SDK continuation service used by plugins.
// There is no second Agent loop or frontend-owned worker here.
class NativeSubagents {
  file: string;
  getRuntime: () => AgentRuntimeLike;
  sync: () => Promise<unknown> | unknown;
  _host: HostLike | null;
  _getHost: (() => HostLike) | null;
  children: Record<string, SubagentRow>;
  waiters: Map<string, (answer: SubagentAnswer) => void>;
  error?: string;

  constructor({ file, host, getHost, getRuntime, sync }: NativeSubagentsOptions) {
    this.file = file;
    this.getRuntime = getRuntime;
    this.sync = sync;
    this._host = host || null;
    this._getHost = typeof getHost === 'function' ? getHost : null;
    this.children = {};
    this.waiters = new Map();
    try {
      if (fs.statSync(file).size > 32 * 1024 * 1024)
        throw new Error('Subagent catalog is too large');
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as {
        version?: number;
        children?: unknown;
      };
      if (![1, 2].includes(data.version as number) || !Array.isArray(data.children))
        throw new Error('Invalid subagent catalog');
      for (const raw of data.children as unknown[]) {
        const row = raw as SubagentRow;
        if (
          !/^native-sub-[a-f0-9-]{36}$/.test(row.id) ||
          typeof row.parentId !== 'string' ||
          !Array.isArray(row.tools) ||
          !row.model ||
          !['chat', 'code', 'babe'].includes(row.mode as string) ||
          (row.maxIterations !== undefined &&
            (!Number.isSafeInteger(row.maxIterations) || row.maxIterations! < 0))
        )
          throw new Error('Invalid subagent delegation policy');
        if (row.quantContext) require('./wallet/agent-scopes').validateContext(row.quantContext);
        if (data.version === 1 && row.maxIterations === 30) delete row.maxIterations;
        this.children[row.id] = row;
      }
    } catch (error) {
      if ((error as { code?: unknown }).code !== 'ENOENT') this.error = (error as Error).message;
    }
  }
  get host(): HostLike | null {
    if (!this._host && this._getHost) this._host = this._getHost();
    return this._host;
  }
  set host(value: HostLike | null) {
    this._host = value;
  }
  persist(): void {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = this.file + '.tmp';
    fs.writeFileSync(
      temp,
      JSON.stringify({
        version: 2,
        children: Object.values(this.children).map(({ messages, ...row }) => row),
      }),
    );
    fs.renameSync(temp, this.file);
  }
  config(id: string): SubagentRow | undefined {
    return this.children[id];
  }
  runtimeSession(identity: unknown): AgentSessionLike | undefined {
    return [...this.getRuntime().sessions.values()].find(
      (s) =>
        s.agent.messagingId === identity ||
        s.key === identity ||
        s.agent.conversationId === identity,
    );
  }
  async sender(key: string): Promise<{ session: AgentSessionLike; agent: AgentMailboxLike }> {
    const session = this.getRuntime().sessions.get(key);
    if (!session || session.profile === 'settings-assistant')
      throw new Error('Agent is unavailable');
    if (!session.initialized) await this.getRuntime().initialize({ key });
    await this.host!.init();
    await this.sync();
    const agent = this.host!.agentsService.get(session.agent.messagingId || key);
    if (!agent) throw new Error('Agent mailbox is unavailable');
    return { session, agent };
  }
  async start(key: string, args: SubagentStartArgs = {}) {
    if (this.error) throw new Error('Subagent catalog cannot be read: ' + this.error);
    const task = String(args.task || '')
      .trim()
      .slice(0, 16000);
    if (!task) throw new Error('task is required');
    if (
      args.maxIterations !== undefined &&
      (!Number.isSafeInteger(args.maxIterations) || (args.maxIterations as number) < 0)
    )
      throw new Error('Invalid subagent iteration limit');
    const { session, agent: parent } = await this.sender(key);
    const enabled = new Set(session.agent.getEnabledToolDefinitions().map((t) => t.name));
    const quantContext = session.agent.quantScopeContext;
    if (!quantContext && args.walletScope !== undefined)
      throw Error('WALLET_AGENT_SCOPE_FORBIDDEN');
    const tools = (
      Array.isArray(args.tools) ? args.tools : quantContext ? QUANT_DEFAULT_TOOLS : DEFAULT_TOOLS
    ).filter((name) => enabled.has(name));
    const id = 'native-sub-' + randomUUID();
    const row: SubagentRow = {
      id,
      parentId: parent.id,
      ...(quantContext
        ? {
            quantContext: require('./wallet/agent-scopes').deriveChild(
              quantContext,
              id,
              args.walletScope,
              task,
            ),
          }
        : {}),
      task,
      context: String(args.context || '').slice(0, 16000),
      tools: [...new Set(tools)],
      model: {
        model: session.agent.getActiveModelId(),
        provider: session.agent._llmOptions().provider || session.agent.settings.llm.provider,
        poolEntryId: session.agent._llmOptions().poolEntryId,
        reasoningEffort: session.agent.getActiveReasoningEffort(),
      },
      mode: session.mode,
      workspacePath: session.agent.codeWorkspacePath || session.agent.workspacePath,
      hostWorkspacePath: session.hostWorkspacePath || null,
      ...(args.maxIterations !== undefined ? { maxIterations: args.maxIterations as number } : {}),
      status: 'queued',
      startTime: Date.now(),
      endTime: null,
      iterations: 0,
      toolUseCount: 0,
    };
    this.children[id] = row;
    try {
      this.persist();
    } catch (error) {
      delete this.children[id];
      throw error;
    }
    const completion =
      args.wait !== false
        ? new Promise<SubagentAnswer>((resolve) => this.waiters.set(id, resolve))
        : null;
    try {
      const accepted = await this.host!.ctx.subagents.startContinuable({
        childId: id,
        provider: 'cibyp',
        label: task.slice(0, 80),
        signal: new AbortController().signal,
        request: { parent, maxDepth: 4, prompt: [{ type: 'text', text: task }] },
      });
      this.notify(row, 'sub-agent-start', { ...this.view(row), messageId: accepted.messageId });
      if (!completion)
        return { ok: true, accepted: true, subAgentId: id, messageId: accepted.messageId };
      return await completion;
    } catch (error) {
      this.waiters.delete(id);
      row.status = 'error';
      row.error = (error as Error).message;
      row.endTime = Date.now();
      this.persist();
      throw error;
    }
  }
  async control(key: string, args: SubagentControlArgs = {}) {
    if (args.action === 'interrupt-all') {
      this.interruptChildren(key);
      return { ok: true };
    }
    const { agent: sender } = await this.sender(key);
    if (args.action === 'list') {
      return {
        ok: true,
        selfId: sender.id,
        parentId: sender.session.header.parentSession || null,
        children: Object.values(this.children)
          .filter((row) => row.parentId === sender.id)
          .map((row) => ({
            id: row.id,
            task: row.task.slice(0, 160),
            status: row.status,
            startTime: row.startTime,
            endTime: row.endTime,
            iterations: row.iterations,
            toolUseCount: row.toolUseCount,
            error: row.error || null,
            usage: this.view(row).usage,
          })),
      };
    }
    const target = String(args.targetId || '');
    if (!target) throw new Error('targetId is required');
    if (args.action === 'interrupt') {
      const row = this.children[target];
      if (!row || row.parentId !== sender.id)
        throw new Error('Only a direct child may be interrupted');
      this.host!.ctx.subagents.interrupt(target, { kind: 'ancestor', agent: sender });
      return { ok: true, subAgentId: target, interrupted: true };
    }
    if (args.action !== 'send') throw new Error('Unknown subagent action');
    const text = String(args.message || '').trim();
    if (!text || text.length > 32000) throw new Error('Message must contain 1–32000 characters');
    const messageId = await this.host!.ctx.subagents.sendMessage(
      sender,
      target,
      [{ type: 'text', text }],
      { signal: new AbortController().signal },
    );
    return { ok: true, accepted: true, messageId, targetId: target };
  }
  view(row: SubagentRow): SubagentRecord {
    const session = this.runtimeSession(row.id);
    const a = session?.agent;
    return {
      ...row,
      messages: a?.contextManager?.getHistoryMessages() || row.messages || [],
      usage: a?.sessionUsage || row.usage || {},
    };
  }
  notify(row: SubagentRow, type: string, data: unknown): void {
    const parent = this.runtimeSession(row.parentId)?.agent;
    if (!parent) return;
    const record = this.view(row);
    const old = parent.subAgents.find((item) => item.id === row.id);
    if (old) Object.assign(old, record);
    else parent.subAgents.push(record);
    while (parent.subAgents.length > MAX_SUB_AGENT_RECORDS) {
      const at = parent.subAgents.findIndex((item) => !['queued', 'running'].includes(item.status));
      if (at < 0) break;
      parent.subAgents.splice(at, 1);
    }
    parent.onMessage?.(type, data);
    parent.saveToHistory();
  }
  event(event: SubagentEvent): void {
    const session = this.getRuntime().sessions.get(event.key);
    const row = this.children[session?.agent.messagingId || event.key];
    if (!row) return;
    if (event.type === 'model-response') {
      row.iterations++;
      if (event.usage)
        this.runtimeSession(row.parentId)?.agent._accumulateUsage(event.usage, event.model);
    }
    if (event.type === 'tool-call' && event.status === 'done') row.toolUseCount++;
    if (event.type === 'message' && event.role === 'assistant')
      this.notify(row, 'sub-agent-message', { id: row.id, task: row.task, content: event.content });
    if (event.type !== 'status') return;
    row.status =
      event.status === 'running'
        ? 'running'
        : event.status === 'error' || session?.lastError
          ? 'error'
          : session?.stopRequested
            ? 'stopped'
            : 'done';
    if (row.status === 'running') return;
    row.endTime = Date.now();
    row.messages = session?.agent.contextManager.getHistoryMessages() || row.messages || [];
    row.usage = session?.agent.sessionUsage || row.usage || {};
    const result =
      ([...row.messages]
        .reverse()
        .find((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content)
        ?.content as string) || '';
    row.error = session?.lastError || null;
    const answer: SubagentAnswer = {
      ok: row.status === 'done',
      subAgentId: row.id,
      status: row.status,
      result,
      error: row.error,
      iterations: row.iterations,
    };
    try {
      this.persist();
    } catch (error) {
      row.status = 'error';
      row.error = 'Cannot persist subagent state: ' + (error as Error).message;
      answer.ok = false;
      answer.status = 'error';
      answer.error = row.error;
    }
    this.notify(row, 'sub-agent-done', {
      ...this.view(row),
      result,
      duration: (row.endTime as number) - row.startTime,
    });
    this.waiters.get(row.id)?.(answer);
    this.waiters.delete(row.id);
  }
  interruptChildren(key: string): void {
    if (!this._host && Object.keys(this.children).length === 0) return;
    const parent = this.getRuntime().sessions.get(key)?.agent;
    const host = this._host;
    const bridge = parent && host?.agentsService?.get(parent.messagingId || key);
    if (!bridge) return;
    host!.agentsService.bridges.get(bridge.id)?.park();
    for (const row of Object.values(this.children).filter(
      (r) => r.parentId === bridge.id && r.status === 'running',
    )) {
      try {
        host!.ctx.subagents.interrupt(row.id, { kind: 'ancestor', agent: bridge });
      } catch {
        /* a completed child may already be released */
      }
    }
  }
}
export { NativeSubagents, CONTROL_TOOLS };
