/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface ToolDefinitionLike {
  name: string;
  [key: string]: unknown;
}

interface ContextManagerLike {
  getHistoryMessages(): Array<{ role?: string; content?: unknown; [key: string]: unknown }>;
  setToolSchemaTokens?(count: number): unknown;
}

interface RuntimeAgentLike {
  llmOverride?: Record<string, unknown> | null;
  workspacePath?: string | null;
  conversationId?: string | null;
  _toolScope?: Set<string>;
  allowedToolNames?: Set<string>;
  getEnabledToolDefinitions: () => ToolDefinitionLike[];
  getSystemPrompt?: () => string;
  saveToHistory(options?: { strict?: boolean }): Promise<unknown>;
  contextManager: ContextManagerLike;
  [key: string]: unknown;
}

interface RuntimeSessionLike {
  key: string;
  mode?: string;
  hostWorkspacePath?: string | null;
  busy?: boolean;
  finished?: Promise<unknown>;
  superReadonly?: boolean;
  agent: RuntimeAgentLike;
  [key: string]: unknown;
}

interface LlmPoolEntryLike {
  id?: unknown;
  model?: unknown;
  provider?: unknown;
  effort?: unknown;
  enabled?: unknown;
  [key: string]: unknown;
}

interface RuntimeSettingsLike {
  llm?: { pool?: LlmPoolEntryLike[] | null };
  runtime?: { location?: string };
  [key: string]: unknown;
}

interface RuntimeLike {
  sessions: Map<string, RuntimeSessionLike>;
  createSession(options: Record<string, unknown>): RuntimeSessionLike;
  initialize(options: { key: string }): Promise<unknown>;
  getSettings(): Promise<RuntimeSettingsLike>;
  sendMessage(
    key: string,
    message: string,
  ): Promise<{ ok: boolean; error?: string; [key: string]: unknown }>;
  setWorkspace(
    key: string,
    workspacePath: string,
  ): Promise<{ ok: boolean; error?: string; [key: string]: unknown }>;
  openHistory(
    key: string,
    conversationId: string,
  ): Promise<{ ok: boolean; error?: string; [key: string]: unknown }>;
  inject(key: string, message: string): Promise<unknown>;
  stop(key: string): unknown;
  close(key: string): Promise<unknown>;
  getView?(key: string): unknown;
}

interface RuntimeServiceLike {
  authorize(key: string): unknown;
  find(state: unknown, id: string): { inputIds: string[]; [key: string]: unknown };
  store: { state: unknown };
}

interface SuperConfigLike {
  routerModel: string;
  workerModel: string;
  proactive?: boolean;
  rules: string;
  [key: string]: unknown;
}

interface RuntimeEventLike {
  id: string;
  text: string;
  [key: string]: unknown;
}

interface RoutableTaskLike {
  id: string;
  title?: string;
  scope: string;
  mode: string;
  workspacePath?: string;
  status: string;
  summary: string;
  [key: string]: unknown;
}

interface RuntimeTaskLike {
  id: string;
  title: string;
  mode: string;
  workerKey: string;
  workspacePath: string;
  hostWorkspacePath: string;
  attempts: number;
  observation: boolean;
  conversationId: string;
  [key: string]: unknown;
}

interface RuntimeCheckpoint {
  conversationId?: string;
  workspacePath?: string;
  hostWorkspacePath?: string;
  consumed?: number;
  [key: string]: unknown;
}

interface HistoryEnvelope {
  superAgentInput?: unknown;
  taskId?: unknown;
  events?: Array<{ id?: string; [key: string]: unknown }>;
}

class RuntimeAdapter {
  declare runtime: RuntimeLike;
  declare service: RuntimeServiceLike;
  declare keys: Set<string>;

  constructor(runtime: RuntimeLike, service: RuntimeServiceLike) {
    this.runtime = runtime;
    this.service = service;
    this.keys = new Set();
  }
  async session(
    key: string,
    role: string,
    config: SuperConfigLike,
    mode = 'chat',
    workspacePath = '',
  ): Promise<RuntimeSessionLike> {
    let s = this.runtime.sessions.get(key);
    if (!s) {
      s = this.runtime.createSession({
        key,
        mode,
        profile: 'superagent-' + role,
        ...(workspacePath
          ? {
              workspacePath,
              codeWorkspacePath: mode === 'code' ? workspacePath : null,
            }
          : {}),
      });
      this.keys.add(key);
    }
    await this.runtime.initialize({ key });
    const settings = await this.runtime.getSettings(),
      id = role === 'worker' ? config.workerModel : config.routerModel;
    const entry = id ? settings.llm?.pool?.find((r) => r.id === id && r.enabled !== false) : null;
    if (id && !entry) throw Error('SUPER_MODEL_UNAVAILABLE');
    // Only a pool identity is persisted; credentials stay in the existing credential store.
    s.agent.llmOverride = entry
      ? {
          model: entry.model,
          provider: entry.provider,
          poolEntryId: entry.id,
          reasoningEffort: entry.effort || 'auto',
        }
      : null;
    return s;
  }
  async route(
    key: string,
    events: RuntimeEventLike[],
    tasks: RoutableTaskLike[],
    config: SuperConfigLike,
  ): Promise<void> {
    try {
      await this.session(key, 'router', config);
      const result = await this.runtime.sendMessage(
        key,
        JSON.stringify({
          policy: config.proactive ? config.rules : '',
          events: events.map((e) => ({
            ...e,
            text: e.text.slice(0, 800),
            totalChars: e.text.length,
            ...(e.text.length > 800 ? { readMore: e.id } : {}),
          })),
          existingTasks: tasks.map(
            ({ id, title, scope, mode, workspacePath, status, summary }) => ({
              id,
              title,
              scope,
              mode,
              ...(workspacePath ? { workspacePath } : {}),
              status,
              summary: summary.slice(0, 160),
            }),
          ),
        }) as string,
      );
      if (!result.ok) throw Error(result.error);
    } finally {
      await this.drop(key);
    }
  }
  async run(
    task: RuntimeTaskLike,
    events: unknown[],
    config: SuperConfigLike,
    checkpoint: (metadata: RuntimeCheckpoint) => void,
  ): Promise<void> {
    const existing = this.runtime.sessions.has(task.workerKey);
    const runtimeSettings = await this.runtime.getSettings();
    const isVm = runtimeSettings?.runtime?.location === 'vm';
    let targetWorkspace = task.workspacePath || '';
    // If a task was mounted from a host folder in VM mode and later resumed in Host mode,
    // use its hostWorkspacePath so host execution works seamlessly.
    if (
      !isVm &&
      targetWorkspace &&
      targetWorkspace.startsWith('/') &&
      process.platform === 'win32' &&
      task.hostWorkspacePath
    ) {
      targetWorkspace = task.hostWorkspacePath;
    }
    const s = await this.session(task.workerKey, 'worker', config, task.mode, targetWorkspace);
    const workspaceMatches =
      !targetWorkspace ||
      s.agent.workspacePath === targetWorkspace ||
      s.hostWorkspacePath === targetWorkspace;
    if (!workspaceMatches) {
      const changed = await this.runtime.setWorkspace(task.workerKey, targetWorkspace);
      if (!changed.ok) throw Error(changed.error);
    }
    if (!existing && task.conversationId) {
      const restored = await this.runtime.openHistory(task.workerKey, task.conversationId);
      if (!restored.ok) throw Error('SUPER_HISTORY_UNAVAILABLE');
      await this.session(task.workerKey, 'worker', config, task.mode, s.agent.workspacePath || '');
    }
    if (task.observation) {
      const readonly = new Set([
        'readFile',
        'listDirectory',
        'localSearch',
        'getSystemInfo',
        'calculator',
        'webSearch',
        'webFetch',
        'super_report',
        'super_recall',
      ]);
      s.agent._toolScope = readonly;
      s.agent.allowedToolNames = readonly;
      const definitions = s.agent.getEnabledToolDefinitions.bind(s.agent);
      if (!s.superReadonly) {
        s.agent.getEnabledToolDefinitions = () => definitions().filter((r) => readonly.has(r.name));
        s.superReadonly = true;
      }
    }
    const save = () =>
      checkpoint({
        conversationId: s.agent.conversationId || '',
        workspacePath: s.agent.workspacePath || '',
        hostWorkspacePath: s.hostWorkspacePath || task.hostWorkspacePath || '',
      });
    save();
    this.service.authorize(task.workerKey);
    const result = await this.runtime.sendMessage(
      task.workerKey,
      JSON.stringify({
        superAgentInput: true,
        taskId: task.id,
        title: task.title,
        mode: task.mode,
        ...(s.agent.workspacePath ? { workspacePath: s.agent.workspacePath } : {}),
        recovery: task.attempts > 1,
        policy: task.observation
          ? 'Read-only background investigation under owner policy: ' + config.rules
          : 'Carry out the admitted user request using normal approvals.',
        events,
        reminder: 'Finish with super_report; do not claim completion from an ordinary answer.',
      }) as string,
    );
    save();
    if (!result.ok) throw Error(result.error);
    await s.agent.saveToHistory({ strict: true });
    const consumed = new Set<string>();
    for (const m of s.agent.contextManager.getHistoryMessages()) {
      if (m.role !== 'user' || typeof m.content !== 'string') continue;
      try {
        const envelope = JSON.parse(m.content.replace(/^【用户追加消息】/, '')) as HistoryEnvelope;
        if (envelope.superAgentInput === true && envelope.taskId === task.id)
          for (const e of envelope.events || []) consumed.add(e.id as string);
      } catch {
        /* ordinary runtime observations are not task input acknowledgements */
      }
    }
    const ids = this.service.find(this.service.store.state, task.id).inputIds;
    let cursor = 0;
    while (cursor < ids.length && consumed.has(ids[cursor])) cursor++;
    checkpoint({ consumed: cursor });
  }
  async followup(task: RuntimeTaskLike, event: unknown): Promise<void> {
    if (!this.runtime.sessions.get(task.workerKey)?.busy) return;
    this.service.authorize(task.workerKey);
    await this.runtime.inject(
      task.workerKey,
      JSON.stringify({
        superAgentInput: true,
        taskId: task.id,
        events: [event],
        instruction:
          'A new admitted user follow-up. Adjust this task and its report; it does not broaden permissions.',
      }) as string,
    );
  }
  async review(key: string, task: unknown, config: SuperConfigLike): Promise<void> {
    try {
      await this.session(key, 'watchdog', config);
      const result = await this.runtime.sendMessage(
        key,
        JSON.stringify({
          task,
          instruction:
            'Check for substantial progress without accessing private files or broadening the task.',
        }) as string,
      );
      if (!result.ok) throw Error(result.error);
    } finally {
      await this.drop(key);
    }
  }
  stop(key?: string | null): void {
    if (key && this.runtime.sessions.has(key)) this.runtime.stop(key);
  }
  async drop(key: string): Promise<void> {
    const s = this.runtime.sessions.get(key);
    if (s?.busy) {
      this.stop(key);
      await s.finished;
    }
    if (s) await this.runtime.close(key);
    this.keys.delete(key);
  }
  async close(): Promise<void> {
    await Promise.allSettled([...this.keys].map((key) => this.drop(key)));
  }
}
export = { RuntimeAdapter };
