/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const path: typeof import('node:path') = require('node:path');
const os: typeof import('node:os') = require('node:os');
const fs: typeof import('node:fs') = require('node:fs');
const { Service } = require('@deepseek-ai/cordis');
const {
  SystemPrompt,
  renderPrompt,
  joinContextSections,
} = require('@deepseek-ai/dsh-system-prompt');
const { CibypAgentsService, CibypSessionsService } = require('./agents');
const { CibypSandboxPolicyService, CibypApprovalService } = require('./services');
const sandbox = require('../sandbox-runner');

type ServiceConstructor = new (ctx: unknown, options?: unknown) => object;

interface LookupOptions {
  signal?: AbortSignal;
  [key: string]: unknown;
}

interface SkillInfo {
  name?: string;
  invocation?: unknown;
  [key: string]: unknown;
}

interface SkillCandidate {
  locator?: string;
  invocation?: unknown;
  [key: string]: unknown;
}

interface SkillsBackend {
  list(lookup: LookupOptions): Promise<SkillInfo[]>;
  get(name: string | undefined, lookup: LookupOptions): Promise<SkillInfo | undefined>;
}

interface SkillProvider {
  name: string;
  list(lookup: LookupOptions): Promise<Array<Record<string, unknown>>>;
  get(
    candidate: SkillCandidate,
    lookup: LookupOptions,
  ): Promise<Record<string, unknown> | undefined>;
}

interface QuestionAnswerLike {
  id?: unknown;
  selected?: unknown;
  [key: string]: unknown;
}

interface QuestionsResult {
  answers?: QuestionAnswerLike[];
  [key: string]: unknown;
}

interface TransportLike {
  request?: (
    channel: string,
    payload: unknown,
    timeoutMs?: number,
    signal?: AbortSignal,
  ) => Promise<QuestionsResult | undefined>;
  [key: string]: unknown;
}

interface InvokeResult {
  ok?: boolean;
  error?: string;
  content?: unknown;
  text?: unknown;
  results?: unknown;
  sources?: unknown;
  truncated?: boolean;
  url?: string;
  statusCode?: number;
  status?: number;
  [key: string]: unknown;
}

interface HostOptions {
  dataDir?: string;
  skills?: () => SkillsBackend;
  transport?: TransportLike;
  invoke?: (channel: string, payload?: unknown, options?: unknown) => Promise<InvokeResult>;
  getSettings?: () => unknown;
  [key: string]: unknown;
}

interface UserQuestion {
  id?: unknown;
  multi_select?: unknown;
  options?: Array<{ label?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

interface UserQuestionRequest {
  agent?: { id?: string; [key: string]: unknown };
  questions: UserQuestion[];
  callId?: string;
  signal?: AbortSignal;
  [key: string]: unknown;
}

interface WebRequest {
  url?: string;
  maxResults?: unknown;
  [key: string]: unknown;
}

interface SearchProviderLike {
  id: string;
  available(): boolean;
  search(request: WebRequest, signal?: AbortSignal): Promise<unknown>;
}

interface FetchProviderLike {
  id: string;
  available(): boolean;
  fetch(request: WebRequest, signal?: AbortSignal): Promise<unknown>;
}

interface WebServiceLike {
  registerSearchProvider(provider: SearchProviderLike): unknown;
  registerFetchProvider(provider: FetchProviderLike): unknown;
}

interface TerminalBackendLike {
  type: string;
  spawn(spec: unknown): Promise<unknown>;
}

interface TerminalsServiceLike {
  registerBackend(backend: TerminalBackendLike): unknown;
}

interface ToolRegistrationLike {
  pluginId?: string | null;
  name?: string;
  [key: string]: unknown;
}

interface ToolsServiceLike {
  registrations: Set<ToolRegistrationLike>;
  tools: Map<string, ToolRegistrationLike>;
  get(name: string | undefined, agent?: unknown): ToolRegistrationLike | undefined;
  [key: string]: unknown;
}

interface AgentLike {
  id?: string;
  mode?: string;
  session?: { header?: { cwd?: string; [key: string]: unknown }; [key: string]: unknown };
  [key: string]: unknown;
}

interface PromptTool {
  type?: string;
  function?: { name?: string; [key: string]: unknown };
  name?: string;
  [key: string]: unknown;
}

interface AugmentMessage {
  role?: string;
  content?: string | Array<Record<string, unknown>>;
  metadata?: { kind?: string; at?: number; messageId?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface AugmentOptions {
  sessionKey?: string;
  cibypPluginPromptApplied?: boolean;
  cibypAgentStep?: boolean;
  tools?: PromptTool[];
  signal?: AbortSignal;
  [key: string]: unknown;
}

interface AgentsServiceLike {
  get(sessionKey?: unknown): AgentLike | undefined;
  beforeRequest(
    agent: AgentLike,
    messages: AugmentMessage[],
    options: AugmentOptions,
  ): Promise<{ messages: AugmentMessage[]; options: AugmentOptions }>;
  [key: string]: unknown;
}

interface ContextLike {
  effect(callback: () => unknown): unknown;
  plugin(plugin: unknown, config?: unknown): Promise<unknown>;
  on(event: 'user-questions/request', listener: (request: UserQuestionRequest) => unknown): unknown;
  tools: ToolsServiceLike;
  agents: AgentsServiceLike;
  sandboxPolicy: { refresh(): Promise<unknown> };
  skills: { registerProvider(provider: () => SkillProvider): unknown };
  llm: { refreshRoutes(): Promise<unknown> };
  jobs: { attachController(name: string): unknown };
  systemPrompt: { assemble(args: { agent?: unknown; scope?: unknown }): unknown };
  web: WebServiceLike;
  terminals: TerminalsServiceLike;
  [key: string]: unknown;
}

interface HostLike {
  ctx: ContextLike;
  options: HostOptions;
  toolsService?: ToolsServiceLike | null;
  agentsService?: AgentsServiceLike;
  sessionOptions?: HostOptions;
}

interface RuntimeSnapshotNote {
  id?: string;
  content: string;
  snapshot?: string | null;
  separate?: unknown;
}

interface RuntimeSnapshotState {
  epoch?: number;
  tail?: string;
  notes: RuntimeSnapshotNote[];
}

interface WorkingState {
  pluginRuntime?: RuntimeSnapshotState;
  [key: string]: unknown;
}

interface SnapshotMessage {
  role?: string;
  content?: string | Array<Record<string, unknown>>;
  metadata?: { kind?: string; at?: number; messageId?: string; [key: string]: unknown };
  [key: string]: unknown;
}

function mount(ctx: ContextLike, Implementation: ServiceConstructor, options: HostOptions) {
  class Bridge extends Implementation {
    constructor(c: unknown) {
      super(c, options);
    }
  }
  return ctx.plugin(Bridge);
}
// Agent journals, prompt composition and approval rules are live even on a
// profile with no extensions. Keep these services across later plugin enables.
async function setupSessions(host: HostLike, ToolsService: ServiceConstructor) {
  const ctx = host.ctx;
  const temporary =
    !host.options.dataDir && fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-plugin-host-'));
  const options: HostOptions = {
    ...host.options,
    dataDir: host.options.dataDir || (temporary as string),
  };
  if (temporary)
    ctx.effect(() => () => fs.promises.rm(temporary, { recursive: true, force: true }));
  await ctx.plugin(SystemPrompt, { includeHarnessIdentity: false });
  await ctx.plugin(ToolsService);
  host.toolsService = ctx.tools;
  await mount(ctx, CibypAgentsService, options);
  host.agentsService = ctx.agents;
  await mount(ctx, require('./persistence').CibypPersistence, options);
  await mount(ctx, CibypSessionsService, { ...options, agents: host.agentsService });
  await mount(ctx, CibypSandboxPolicyService, options);
  await ctx.sandboxPolicy.refresh();
  await mount(ctx, CibypApprovalService, options);
  host.sessionOptions = options;
}

async function setupServices(host: HostLike) {
  const ctx = host.ctx;
  const options = host.sessionOptions!;
  const { SkillRegistry } = require('@deepseek-ai/dsh-skill');
  const { Storage } = require('@deepseek-ai/dsh-storage');
  const json = require('@deepseek-ai/dsh-storage-json');
  const domain = require('@deepseek-ai/dsh-storage-domain');
  const { LocalJobRegistry } = require('@deepseek-ai/dsh-jobs-local');
  const { WebRuntime } = require('@deepseek-ai/dsh-web');
  const { CommandRuntime } = require('@deepseek-ai/dsh-commands');
  const { UserQuestionService } = require('@deepseek-ai/dsh-user-questions');
  const { TerminalSessionService } = require('@deepseek-ai/dsh-terminal');
  const { CibypFileSystem } = require('./filesystem');
  const { CibypSubprocess, CibypShell } = require('./process');
  const { CibypLlmService } = require('./llm');
  const { CibypSettings } = require('./settings');
  await mount(ctx, CibypFileSystem, options);
  await mount(ctx, CibypSubprocess, options);
  await mount(ctx, CibypShell, options);
  await ctx.plugin(require('@deepseek-ai/dsh-shell-env').ShellEnvRegistry, {
    dshHome: path.join(options.dataDir!, 'plugin-home'),
  });
  await mount(ctx, CibypSettings, options);
  await ctx.plugin(SkillRegistry, {});
  if (options.skills)
    ctx.skills.registerProvider(() => ({
      name: 'cibyp',
      async list(lookup: LookupOptions) {
        lookup.signal?.throwIfAborted();
        return (await options.skills!().list(lookup)).map((skill: SkillInfo) => ({
          ...skill,
          invocation: skill.invocation || { modelInvocable: true, userInvocable: true },
          provider: 'cibyp',
          rank: 100,
          locator: skill.name,
        }));
      },
      async get(candidate: SkillCandidate, lookup: LookupOptions) {
        lookup.signal?.throwIfAborted();
        const skill = await options.skills!().get(candidate.locator, lookup);
        return skill
          ? { ...candidate, ...skill, invocation: candidate.invocation, provider: 'cibyp' }
          : undefined;
      },
    }));
  await ctx.plugin(require('@deepseek-ai/dsh-session-projection').SessionProjectionRegistry);
  await require('./projections').setupProjections(ctx);
  await ctx.plugin(require('./session-query').CibypSessionQuery);
  await mount(ctx, CibypLlmService, options);
  await ctx.llm.refreshRoutes();
  await ctx.plugin(require('@deepseek-ai/dsh-token-meter').default, {});
  await ctx.plugin(require('@deepseek-ai/dsh-attachment-local').default, {
    dshHome: path.join(options.dataDir!, 'plugin-home'),
  });
  await mount(ctx, require('./language').CibypLanguage, options);
  await ctx.plugin(Storage);
  await ctx.plugin(json, { root: path.join(options.dataDir!, 'plugin-storage') });
  await ctx.plugin(domain, { backend: 'json', routes: {} });
  await ctx.plugin(require('@deepseek-ai/dsh-workspace').default);
  await ctx.plugin(LocalJobRegistry, {});
  // CIBYP itself offers background-job control; no foreign tool panel is required.
  ctx.jobs.attachController('cibyp');
  await ctx.plugin(CommandRuntime);
  await ctx.plugin(TerminalSessionService);
  await ctx.plugin(UserQuestionService);
  ctx.on('user-questions/request', async (request: UserQuestionRequest) => {
    if (!options.transport?.request) throw new Error('CIBYP question backend is unavailable');
    const result = await options.transport!.request!(
      'ds:questionsRequest',
      {
        sessionKey: request.agent?.id,
        questions: request.questions.map((question) => ({
          ...question,
          multiple: question.multi_select,
        })),
        callId: request.callId,
      },
      undefined,
      request.signal,
    );
    const answers = result?.answers || [];
    return {
      answers: request.questions.map((question, index) => {
        const value = answers.find((answer) => answer?.id === question.id) || answers[index];
        if (
          value &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          Array.isArray(value.selected)
        )
          return value;
        const labels: unknown[] = question.options?.map((option) => option.label) || [];
        const selected = (Array.isArray(value) ? value : [value]).filter((value) =>
          labels.includes(value),
        );
        const custom = (Array.isArray(value) ? value : [value])
          .filter((value) => typeof value === 'string' && !labels.includes(value))
          .join('\n');
        return { id: question.id, selected, ...(custom ? { custom } : {}) };
      }),
    };
  });
  await ctx.plugin(WebRuntime, { searchProvider: 'cibyp', fetchProvider: 'cibyp' });
  ctx.web.registerSearchProvider({
    id: 'cibyp',
    available: () => !!options.invoke,
    async search(request: WebRequest, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const result = await options.invoke!('web:search', { ...request, limit: request.maxResults });
      signal?.throwIfAborted();
      if (!result.ok) throw new Error(result.error);
      return {
        content: result.content || result.text,
        sources: result.results || result.sources || [],
        truncated: result.truncated === true,
      };
    },
  });
  ctx.web.registerFetchProvider({
    id: 'cibyp',
    available: () => !!options.invoke,
    async fetch(request: WebRequest, signal?: AbortSignal) {
      signal?.throwIfAborted();
      const result = await options.invoke!('web:fetch', request);
      signal?.throwIfAborted();
      if (!result.ok) throw new Error(result.error);
      return {
        url: result.url || request.url,
        statusCode: result.statusCode || result.status || 200,
        body: { kind: 'text', content: result.content || result.text || '' },
        truncated: result.truncated === true,
      };
    },
  });
  await ctx.plugin(
    class SandboxBridge extends Service {
      constructor(c: unknown) {
        super(c, 'sandbox');
        this.confine = (argv: unknown, policy: unknown) => sandbox.confine(argv, policy);
      }
    },
  );
  // Register additional capability translators, never a foreign agent loop or UI.
  await require('./auxiliary-services').setupAuxiliaryServices(host, options);
  const { BashTerminalBackend, Config } = require('@deepseek-ai/dsh-terminal-bash');
  ctx.terminals.registerBackend({
    type: 'shell',
    async spawn(spec: unknown) {
      const shell = require('../core/terminal-shell').resolveHostShell(
        (await options.getSettings?.()) || {},
      );
      const pwsh = /(?:powershell|pwsh)(?:\.exe)?$/i.test(shell.file);
      if (!pwsh && !/(?:bash|zsh|sh)(?:\.exe)?$/i.test(shell.file))
        throw new Error('Persistent DS terminals require a Bash-compatible shell or PowerShell');
      const config = Config({
        shellPath: shell.file,
        shellArgs: shell.args.length ? shell.args : pwsh ? ['-NoLogo', '-NoProfile'] : ['-i'],
        shellDialect: pwsh ? 'pwsh' : 'bash',
      });
      return new BashTerminalBackend(ctx, config).spawn(spec);
    },
  });
}
// Request-only plugin state follows the same append-only contract as chat
// context. Keep just the notes and their IDs, never copies of tool outputs.
// A checkpoint, explicit history deletion or session teardown releases them.
const runtimeSnapshots = new WeakMap<object, RuntimeSnapshotState>();
function addRuntimeSnapshot(
  out: SnapshotMessage[],
  agent: object | null | undefined,
  text: string | null | undefined,
  working?: WorkingState | null,
) {
  const saved = working ? working.pluginRuntime : agent && runtimeSnapshots.get(agent);
  if (!text && !saved) return;
  const notes: RuntimeSnapshotNote[] = [];
  const anchors = new Map<string | undefined, number>();
  let epoch: number | undefined = 0;
  let at = -1;
  for (let i = 0; i < out.length; i++) {
    const m = out[i];
    if (m.metadata?.kind === 'compaction-checkpoint') epoch = m.metadata.at;
    if (m.role !== 'user' && m.role !== 'tool') continue;
    const id = m.metadata?.messageId;
    if (id) anchors.set(id, i);
    at = i;
  }
  if (saved?.epoch === epoch) {
    for (const note of saved!.notes) if (anchors.has(note.id)) notes.push(note);
  }
  const id = out[at]?.metadata?.messageId;
  const last = notes.at(-1);
  if (text !== (last?.snapshot || '')) {
    const content =
      text || 'The previous plugin runtime snapshot is no longer active. Disregard it.';
    // A retry can revisit the same result. Never rewrite its earlier bytes.
    const separate = at < 0 || (id && id === saved?.tail);
    notes.push({ id, content, snapshot: text, separate });
  }
  const state: RuntimeSnapshotState = { epoch, tail: id, notes: notes.filter((n) => n.id) };
  if (working) working.pluginRuntime = state;
  else if (agent) runtimeSnapshots.set(agent, state);
  // Apply from the end so a retry-only insertion cannot move an earlier anchor.
  for (let i = notes.length - 1; i >= 0; i--) {
    const note = notes[i];
    const index = anchors.get(note.id) ?? at;
    const target = out[index];
    if (note.separate || !target) {
      out.splice(index < 0 ? out.length : index + 1, 0, { role: 'user', content: note.content });
    } else {
      target.content = Array.isArray(target.content)
        ? [...target.content, { type: 'text', text: note.content }]
        : (target.content || '') + '\n\n' + note.content;
    }
  }
}

async function augmentRequest(
  host: HostLike,
  messages: AugmentMessage[],
  options: AugmentOptions = {},
  working?: WorkingState,
): Promise<{ messages: AugmentMessage[]; options: AugmentOptions }> {
  if (!host.sessionOptions || options.cibypPluginPromptApplied) return { messages, options };
  const agent = host.agentsService!.get(options.sessionKey);
  // Titles, tool selection and other auxiliary model calls must not open an
  // Agent turn or consume its plugin inbox. Only the real loop marks steps.
  if (agent && !options.cibypAgentStep) return { messages, options };
  const admitted = agent
    ? await host.agentsService!.beforeRequest(agent, messages, options)
    : { messages, options };
  messages = admitted.messages;
  options = admitted.options;
  const assembly = await require('./execution-context').bounded(
    host.ctx.systemPrompt.assemble({ agent, scope: agent }),
    options.signal,
    'Plugin prompt assembly',
  );
  let prompt = renderPrompt(assembly);
  const context = joinContextSections(assembly.contexts);
  const out: AugmentMessage[] = messages.map((m) => ({ ...m }));
  // Dynamic contributions are request-only; they never replace chat history.
  addRuntimeSnapshot(out, agent, context, working);
  const allowed = new Set((options.tools || []).map((tool) => tool.function?.name));
  const allowedPlugins = new Set(
    [...host.ctx.tools.registrations]
      .filter((def) => allowed.has(`ds__${def.pluginId}__${def.name}`))
      .map((def) => def.pluginId),
  );
  const toolSchemas: PromptTool[] = assembly.tools.filter((tool: PromptTool) => {
    const def = host.ctx.tools.get(tool.name, agent);
    return (
      def?.pluginId &&
      (allowed.has(`ds__${def.pluginId}__${tool.name}`) ||
        (allowedPlugins.has(def.pluginId) && !host.ctx.tools.tools.has(tool.name!)))
    );
  });
  const aliases = toolSchemas.map(
    (tool) =>
      [tool.name, `ds__${host.ctx.tools.get(tool.name, agent)!.pluginId}__${tool.name}`] as [
        string | undefined,
        string,
      ],
  );
  // Namespace at the model boundary; preserve SDK names inside plugins.
  const tools = Array.isArray(options.tools)
    ? [
        ...options.tools.filter((tool) => !tool.function?.name?.startsWith('ds__')),
        ...toolSchemas.map((tool, i) => ({
          type: 'function',
          function: { ...tool, name: aliases[i][1] },
        })),
      ]
    : options.tools;
  if (aliases.length && Array.isArray(options.tools)) {
    const mapping = aliases.map(([original, wire]) => original + ' → ' + wire).join('\n');
    prompt +=
      (prompt ? '\n\n' : '') +
      'Plugin tool names in instructions map to these callable names:\n' +
      mapping;
  }
  if (prompt) {
    const leading = out.find((m) => m.role === 'system');
    if (leading)
      leading.content =
        typeof leading.content === 'string'
          ? leading.content + '\n\n' + prompt
          : [
              ...(leading.content as Array<Record<string, unknown>>),
              { type: 'text', text: prompt },
            ];
    else out.unshift({ role: 'system', content: prompt });
  }
  return { messages: out, options: { ...options, tools, cibypPluginPromptApplied: true } };
}
export = { setupSessions, setupServices, augmentRequest };
