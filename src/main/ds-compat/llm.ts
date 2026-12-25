/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { randomUUID }: typeof import('node:crypto') = require('node:crypto');
const { LlmRuntime, LlmAdapter } = require('@deepseek-ai/dsh-llm');
const { currentExecution } = require('./execution-context');

interface MessageAttachment {
  dataUrl?: string;
  url?: string;
  path?: string;
  name?: string;
  fileName?: string;
  [key: string]: unknown;
}

interface MessageBlock {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  attachment?: MessageAttachment;
  [key: string]: unknown;
}

interface MessageLike {
  role?: string;
  content?: string | MessageBlock[] | null;
  toolCallId?: string;
  source?: { callId?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface HostOutMessage {
  role?: string;
  content?: string | unknown[] | null;
  reasoning_content?: string;
  tool_calls?: unknown[];
  tool_call_id?: string;
  [key: string]: unknown;
}

interface UsageRecord {
  prompt_tokens?: number;
  input_tokens?: number;
  completion_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number; [key: string]: unknown };
  completion_tokens_details?: { reasoning_tokens?: number; [key: string]: unknown };
  [key: string]: unknown;
}

function toHostMessages(messages: MessageLike[]): HostOutMessage[] {
  return messages.map((message) => {
    if (!Array.isArray(message.content)) return { ...message };
    const text: Array<string | { type: 'image_url'; image_url: { url: string } } | undefined> = [],
      reasoning: string[] = [],
      tools: Array<{
        id?: string;
        type: 'function';
        function: { name?: string; arguments?: unknown };
      }> = [];
    for (const block of message.content) {
      if (block.type === 'text') text.push(block.text);
      else if (block.type === 'reasoning') reasoning.push(block.text!);
      else if (block.type === 'tool-call')
        tools.push({
          id: block.id,
          type: 'function',
          function: { name: block.name, arguments: block.arguments },
        });
      else if (block.type === 'image') {
        const url = block.attachment?.dataUrl || block.attachment?.url;
        if (!url || !/^data:image\//.test(url))
          throw new Error('Image attachment requires a CIBYP-owned data URL');
        text.push({ type: 'image_url', image_url: { url } });
      } else if (block.type === 'file')
        text.push(
          block.attachment?.path
            ? `[File: ${block.attachment.name || 'attachment'}]\n${block.attachment.path}`
            : '[File attachment]',
        );
      else throw new Error('Unsupported model content block: ' + block.type);
    }
    return {
      role: message.role,
      content: text.some((x) => typeof x !== 'string')
        ? text.map((x) => (typeof x === 'string' ? { type: 'text', text: x } : x))
        : text.join('\n'),
      ...(reasoning.length ? { reasoning_content: reasoning.join('\n') } : {}),
      ...(tools.length ? { tool_calls: tools } : {}),
      ...(message.toolCallId || message.source?.callId
        ? { tool_call_id: message.toolCallId || message.source!.callId }
        : {}),
    };
  });
}
function usage(value: UsageRecord = {}) {
  const cache = value.prompt_tokens_details?.cached_tokens || value.cache_read_input_tokens || 0;
  const input = value.prompt_tokens ?? value.input_tokens ?? 0,
    output = value.completion_tokens ?? value.output_tokens ?? 0;
  return {
    inputTokens: Math.max(0, input - cache),
    outputTokens: output,
    cacheReadTokens: cache,
    ...(value.total_tokens !== undefined ? { totalTokens: value.total_tokens } : {}),
    ...(value.completion_tokens_details?.reasoning_tokens !== undefined
      ? { reasoningTokens: value.completion_tokens_details.reasoning_tokens }
      : {}),
  };
}

interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  totalTokens?: number;
  reasoningTokens?: number;
  [key: string]: unknown;
}

interface FinishReason {
  kind: string;
  failure?: { message?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface ContentBlockOut {
  type: string;
  text?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  [key: string]: unknown;
}

interface LlmChunk {
  type: string;
  index?: number;
  blockType?: string;
  text?: string;
  id?: string;
  name?: string;
  argumentsDelta?: unknown;
  block?: ContentBlockOut;
  usage?: UsageSummary;
  reason?: FinishReason;
  [key: string]: unknown;
}

interface ChatResponse {
  choices?: Array<{
    message?: ChatResponse;
    finish_reason?: string | null;
    [key: string]: unknown;
  }>;
  usage?: UsageRecord;
  content?: string;
  reasoning_content?: string;
  reasoning?: string;
  tool_calls?: Array<{
    id?: string;
    function: { name?: string; arguments?: unknown; [key: string]: unknown };
    [key: string]: unknown;
  }>;
  [key: string]: unknown;
}

interface InvokeResult {
  ok?: boolean;
  error?: string;
  kind?: string;
  data?: ChatResponse;
  content?: string;
  [key: string]: unknown;
}

interface StreamChunkEvent {
  requestId?: string;
  reasoning?: string;
  content?: string;
  [key: string]: unknown;
}

interface LlmPoolEntry {
  id?: string;
  provider?: string;
  model?: string;
  name?: string;
  enabled?: boolean;
  [key: string]: unknown;
}

interface LlmSettings {
  provider?: string;
  model?: string;
  pool?: LlmPoolEntry[];
  [key: string]: unknown;
}

interface SettingsLike {
  llm?: LlmSettings;
  [key: string]: unknown;
}

interface AttachmentServiceLike {
  readImage(
    attachment: MessageAttachment | undefined,
    signal?: AbortSignal,
  ): Promise<{ ref: { mediaType: string }; data: Uint8Array | string }>;
  fileHostPath(attachment: MessageAttachment | undefined): string | undefined;
}

interface AdapterOptions {
  getSettings?: () => SettingsLike | Promise<SettingsLike>;
  invoke?: (
    channel: string,
    payload?: unknown,
    options?: Record<string, unknown>,
  ) => Promise<InvokeResult>;
  subscribe?: (
    name: string,
    listener: (chunk: StreamChunkEvent) => void,
  ) => (() => void) | undefined;
  cancelRequest?: (filter: { requestId: string }) => void;
  attachments: () => AttachmentServiceLike;
  [key: string]: unknown;
}

interface StreamRequest {
  model?: string;
  provider?: string;
  sessionId?: string;
  sessionKey?: string;
  signal?: AbortSignal;
  system?: string;
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: unknown;
  stop?: unknown;
  tools?: Array<Record<string, unknown>>;
  messages?: MessageLike[];
  [key: string]: unknown;
}

interface LlmServiceOptions {
  getSettings?: () => SettingsLike | Promise<SettingsLike>;
  invoke?: AdapterOptions['invoke'];
  subscribe?: AdapterOptions['subscribe'];
  cancelRequest?: AdapterOptions['cancelRequest'];
  [key: string]: unknown;
}

interface LlmContextLike {
  root: { get(name: string): unknown; [key: string]: unknown };
  [key: string]: unknown;
}

interface AdapterRegistration {
  providers: string[];
  adapter: CibypLlmAdapter;
}

type AdapterDispose = (() => void) & { replace(routes: string[]): void };

class CibypLlmAdapter extends LlmAdapter {
  declare options: AdapterOptions;
  constructor(options: AdapterOptions) {
    super();
    this.options = options;
  }
  providerInfo(id: string) {
    return { id, name: 'CIBYP · ' + id };
  }
  providerRetryPolicy() {
    return {
      mode: 'normal',
      maxRetries: 0,
      retryableCodes: [],
      initialDelayMs: 0,
      maxDelayMs: 0,
      jitterRatio: 0,
    };
  }
  async listModels(provider: string) {
    const settings: SettingsLike = (await this.options.getSettings?.()) || {};
    const pool = (settings.llm?.pool || []).filter(
      (e: LlmPoolEntry) => e.enabled !== false && (provider === 'cibyp' || e.provider === provider),
    );
    if (
      settings.llm?.model &&
      (provider === 'cibyp' || settings.llm.provider === provider) &&
      !pool.some((e: LlmPoolEntry) => e.model === settings.llm!.model)
    )
      pool.push(settings.llm);
    return pool.map((e: LlmPoolEntry) => ({ provider, id: e.model, name: e.name || e.model }));
  }
  async *stream(request: StreamRequest): AsyncGenerator<LlmChunk> {
    if (!this.options.invoke) throw new Error('CIBYP model backend is unavailable');
    const requestId = 'ds-plugin-' + randomUUID(),
      signal = request.signal;
    signal?.throwIfAborted();
    const sessionKey = request.sessionId || request.sessionKey || currentExecution().agent?.id;
    const settings: SettingsLike = (await this.options.getSettings?.()) || {},
      route = request.provider;
    // A route is an existing CIBYP model-pool route. This never rewrites global settings.
    const entry = (settings.llm?.pool || []).find(
      (e: LlmPoolEntry) =>
        e.enabled !== false &&
        e.model === request.model &&
        (route === 'cibyp' || e.provider === route),
    );
    const opts = {
      requestId,
      sessionKey,
      cibypPluginPromptApplied: true,
      ...(entry ? { poolEntryId: entry.id } : {}),
      ...(request.model ? { model: request.model } : {}),
      ...(route && route !== 'cibyp' ? { provider: route } : {}),
      temperature: request.temperature,
      max_tokens: request.maxTokens,
      reasoningEffort: request.reasoningEffort,
      stop: request.stop,
      tools: request.tools?.map((t) => ({ type: 'function', function: t })),
    };
    const prepared: MessageLike[] = [];
    for (const message of request.messages || []) {
      if (!Array.isArray(message.content)) {
        prepared.push(message);
        continue;
      }
      const content: MessageBlock[] = [];
      for (const block of message.content) {
        if (block.type === 'image' && !block.attachment?.dataUrl && !block.attachment?.url) {
          const image = await this.options.attachments().readImage(block.attachment, signal);
          content.push({
            ...block,
            attachment: {
              ...block.attachment,
              dataUrl: `data:${image.ref.mediaType};base64,${Buffer.from(image.data).toString('base64')}`,
            },
          });
        } else if (block.type === 'file' && !block.attachment?.path) {
          const target = this.options.attachments().fileHostPath(block.attachment);
          if (!target) throw new Error('Attachment provider cannot expose a file to CIBYP');
          content.push({
            ...block,
            attachment: { ...block.attachment, path: target, name: block.attachment!.fileName },
          });
        } else content.push(block);
      }
      prepared.push({ ...message, content });
    }
    const messages = toHostMessages(prepared);
    if (request.system) messages.unshift({ role: 'system', content: request.system });
    const queue: LlmChunk[] = [],
      blocks = new Map<string, { index: number; text: string }>();
    let wake: (() => void) | undefined,
      finished = false,
      failure: unknown,
      response: ChatResponse | undefined;
    const put = (value: LlmChunk) => {
      queue.push(value);
      wake?.();
      wake = undefined;
    };
    const delta = (type: string, text?: string) => {
      if (!text) return;
      let record = blocks.get(type);
      if (!record) {
        record = { index: blocks.size, text: '' };
        blocks.set(type, record);
        put({ type: 'block-start', index: record.index, blockType: type });
      }
      record.text += text;
      put({ type: type === 'text' ? 'text-delta' : 'reasoning-delta', index: record.index, text });
    };
    const unsub =
      this.options.subscribe?.('llm:stream-chunk', (chunk: StreamChunkEvent) => {
        if (chunk.requestId !== requestId) return;
        delta('reasoning', chunk.reasoning);
        delta('text', chunk.content);
      }) || (() => {});
    const abort = () => {
      this.options.cancelRequest?.({ requestId });
      wake?.();
      wake = undefined;
    };
    signal?.addEventListener('abort', abort, { once: true });
    const pending = Promise.resolve()
      .then(() => {
        signal?.throwIfAborted();
        return this.options.invoke!('llm:chatStream', messages, { ...opts, signal });
      })
      .then((result) => {
        signal?.throwIfAborted();
        if (!result?.ok)
          throw Object.assign(new Error(result?.error || 'CIBYP model request failed'), {
            code: result?.kind || 'LLM_ERROR',
          });
        response = result.data || {};
        const message = response.choices?.[0]?.message || response;
        // Backends without a chunk subscription still produce a complete canonical stream.
        if (!blocks.has('reasoning'))
          delta('reasoning', message.reasoning_content || message.reasoning);
        if (!blocks.has('text')) delta('text', message.content || result.content);
        for (const [type, block] of blocks)
          put({ type: 'block-end', index: block.index, block: { type, text: block.text } });
        let index = blocks.size;
        for (const tool of message.tool_calls || []) {
          const block = {
            type: 'tool-call',
            id: tool.id,
            name: tool.function.name,
            arguments: tool.function.arguments,
          };
          put({ type: 'block-start', index, blockType: 'tool-call' });
          put({
            type: 'tool-call-delta',
            index,
            id: block.id,
            name: block.name,
            argumentsDelta: block.arguments,
          });
          put({ type: 'block-end', index: index++, block });
        }
        if (response.usage) put({ type: 'usage', usage: usage(response.usage) });
        const finish = response.choices?.[0]?.finish_reason;
        put({
          type: 'finish',
          reason: {
            kind: message.tool_calls?.length
              ? 'tool-calls'
              : finish === 'length'
                ? 'max-tokens'
                : 'stop',
          },
        });
      })
      .catch((error) => {
        failure = error;
      })
      .finally(() => {
        finished = true;
        wake?.();
      });
    try {
      while (!finished || queue.length) {
        signal?.throwIfAborted();
        if (queue.length) yield queue.shift()!;
        else
          await new Promise<void>((resolve) => {
            wake = resolve as unknown as () => void;
          });
      }
      if (failure) throw failure;
    } finally {
      unsub();
      signal?.removeEventListener('abort', abort);
      if (!finished) abort();
      void pending;
    }
  }
}
class CibypLlmService extends LlmRuntime {
  declare options: LlmServiceOptions;
  declare adapter: CibypLlmAdapter;
  declare routeRegistration: AdapterDispose;
  declare adapterRegistrations?: Set<AdapterRegistration>;
  registerAdapter(providers: string[], adapter: CibypLlmAdapter): AdapterDispose {
    const handle = super.registerAdapter(providers, adapter);
    this.adapterRegistrations ||= new Set();
    const record: AdapterRegistration = { providers: providers.slice(), adapter };
    this.adapterRegistrations.add(record);
    this.ctx.effect(() => () => this.adapterRegistrations!.delete(record));
    const dispose = (() => {
      this.adapterRegistrations!.delete(record);
      handle();
    }) as AdapterDispose;
    dispose.replace = (routes: string[]) => {
      handle.replace(routes);
      record.providers = routes.slice();
    };
    return dispose;
  }
  pluginAdapter(provider: string) {
    return [...(this.adapterRegistrations || [])].find(
      (record: AdapterRegistration) =>
        record.adapter !== this.adapter && record.providers.includes(provider),
    )?.adapter;
  }
  constructor(ctx: LlmContextLike, options: LlmServiceOptions = {}) {
    super(ctx);
    this.options = options;
    this.adapter = new CibypLlmAdapter({
      ...options,
      attachments: () => ctx.root.get('attachments') as AttachmentServiceLike,
    });
    this.routeRegistration = this.registerAdapter(['cibyp'], this.adapter);
  }
  async refreshRoutes() {
    const settings: SettingsLike = (await this.options.getSettings?.()) || {};
    const routes = new Set([
      'cibyp',
      settings.llm?.provider,
      ...(settings.llm?.pool || [])
        .filter((e: LlmPoolEntry) => e.enabled !== false)
        .map((e: LlmPoolEntry) => e.provider),
    ]);
    this.routeRegistration.replace(
      [...routes].filter(
        (route) => route && !route.startsWith('dsh:') && !this.pluginAdapter(route),
      ) as string[],
    );
  }
  async *stream(options: StreamRequest): AsyncGenerator<LlmChunk> {
    await this.refreshRoutes();
    const settings: SettingsLike = (await this.options.getSettings?.()) || {};
    yield* super.stream({
      ...options,
      model: options.model || settings.llm?.model,
      provider: options.provider || 'cibyp',
      signal: options.signal || currentExecution().signal,
    });
  }
  // Legacy plugins used chat(), while current SDK consumers use stream().
  async chat(request: StreamRequest = {}, signal?: AbortSignal) {
    const content: ContentBlockOut[] = [];
    let tokens: UsageSummary | undefined, finish: FinishReason | undefined;
    for await (const chunk of this.stream({ ...request, signal: signal || request.signal })) {
      if (chunk.type === 'block-end') content.push(chunk.block!);
      else if (chunk.type === 'usage') tokens = chunk.usage;
      else if (chunk.type === 'finish') finish = chunk.reason;
    }
    if (finish?.kind === 'error' || finish?.kind === 'aborted')
      throw Object.assign(new Error(finish.failure?.message || finish.kind), {
        code: finish.kind,
      });
    return {
      content: content
        .filter((b) => b.type === 'text')
        .map((b) => b.text)
        .join(''),
      reasoning: content
        .filter((b) => b.type === 'reasoning')
        .map((b) => b.text)
        .join(''),
      blocks: content,
      usage: tokens,
      model: request.model,
    };
  }
}
export = { CibypLlmService, CibypLlmAdapter, toHostMessages, usage };
