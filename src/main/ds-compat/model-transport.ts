/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { randomUUID } = require('node:crypto');
const { registerExternalRequest, augmentSSEResponse } = require('../llm-retry');

interface HostContentBlock {
  type?: string;
  text?: string;
  image_url?: { url?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface HostToolCall {
  id?: string;
  function: { name?: string; arguments?: unknown; [key: string]: unknown };
  [key: string]: unknown;
}

interface HostMessage {
  role?: string;
  content?: string | HostContentBlock[] | null;
  reasoning_content?: string;
  reasoning?: string;
  tool_calls?: HostToolCall[];
  tool_call_id?: string;
  providerReasoning?: {
    transport?: string;
    items?: Array<{ format?: string; data?: unknown; [key: string]: unknown }>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface ContentBlock {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  attachment?: { dataUrl?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface MessageSource {
  kind: string;
  provider?: string;
  model?: string;
  replayState?: unknown;
  callId?: string;
  [key: string]: unknown;
}

interface LlmModel {
  id?: string;
  name?: string;
  [key: string]: unknown;
}

interface LlmProvider {
  id: string;
  [key: string]: unknown;
}

interface ResolvedModelInfo {
  context?: { contextWindow?: unknown; [key: string]: unknown };
  inputModalities?: string[];
  [key: string]: unknown;
}

interface LlmAdapterLike {
  billingMode?: string;
  usage?: (options: unknown) => Promise<Record<string, unknown>>;
  [key: string]: unknown;
}

interface StreamUsage {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  totalTokens?: number;
  [key: string]: unknown;
}

interface FinishReason {
  kind: string;
  failure?: { message?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface ReplayState {
  response?: unknown;
  blocks?: Array<Record<string, unknown> | undefined>;
  [key: string]: unknown;
}

interface BlockLike {
  type?: string;
  text?: string;
  id?: string;
  name?: string;
  arguments?: unknown;
  [key: string]: unknown;
}

interface StreamChunk {
  type?: string;
  text?: string;
  block?: BlockLike;
  usage?: StreamUsage;
  reason?: FinishReason;
  replayState?: ReplayState;
  [key: string]: unknown;
}

interface LlmLike {
  listProviders(): LlmProvider[];
  pluginAdapter(id: string): LlmAdapterLike | undefined;
  listModels(id: string): Promise<LlmModel[]>;
  resolveModelInfo(id: string, model: string): Promise<ResolvedModelInfo>;
  stream(options: Record<string, unknown>): AsyncIterable<StreamChunk>;
}

interface PluginHostLike {
  init(): Promise<unknown>;
  ctx: { llm: LlmLike; [key: string]: unknown };
}

interface ModelRequestBody {
  pluginProvider: string;
  model: string;
  messages?: HostMessage[] | null;
  tool_choice?: string;
  tools?: Array<{ function?: Record<string, unknown>; [key: string]: unknown }>;
  temperature?: unknown;
  max_tokens?: unknown;
  reasoningEffort?: unknown;
  stream?: unknown;
  [key: string]: unknown;
}

interface FetchOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  sessionKey?: string;
  [key: string]: unknown;
}

interface UsagePayload {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number | undefined;
  prompt_tokens_details: { cached_tokens: number };
}

function messagesFromHost(
  messages: HostMessage[] | null | undefined,
  provider: string,
  model: string | undefined,
) {
  return (messages || []).map((message) => {
    const content: ContentBlock[] =
      typeof message.content === 'string'
        ? message.content
          ? [{ type: 'text', text: message.content }]
          : []
        : (message.content || []).map((block) =>
            block.type === 'image_url'
              ? { type: 'image', attachment: { dataUrl: block.image_url?.url } }
              : block,
          );
    if (message.role === 'assistant' && (message.reasoning_content || message.reasoning))
      content.unshift({ type: 'reasoning', text: message.reasoning_content || message.reasoning });
    for (const call of message.tool_calls || [])
      content.push({
        type: 'tool-call',
        id: call.id,
        name: call.function.name,
        arguments: call.function.arguments,
      });
    const source: MessageSource =
      message.role === 'assistant'
        ? {
            kind: 'model',
            provider,
            model,
            ...(message.providerReasoning?.transport === 'openai' &&
            message.providerReasoning.items?.[0]?.format === 'dsh-plugin'
              ? { replayState: message.providerReasoning!.items![0]!.data }
              : {}),
          }
        : message.role === 'tool'
          ? { kind: 'tool', callId: message.tool_call_id }
          : message.role === 'system'
            ? { kind: 'system-prompt' }
            : { kind: 'user' };
    return {
      id: randomUUID(),
      role: message.role,
      content,
      source,
      ...(message.role === 'tool' ? { toolCallId: message.tool_call_id } : {}),
    };
  });
}

function createPluginModels(getHost: () => PluginHostLike | Promise<PluginHostLike>) {
  async function service(): Promise<LlmLike> {
    const host = await getHost();
    await host.init();
    return host.ctx.llm;
  }
  return {
    async providers() {
      const llm = await service();
      return llm
        .listProviders()
        .filter((p) => llm.pluginAdapter(p.id))
        .map((p) => ({
          ...p,
          id: 'dsh:' + p.id,
          billingMode: llm.pluginAdapter(p.id)!.billingMode || 'api',
        }));
    },
    async models(provider: string) {
      const llm = await service(),
        id = provider.slice(4);
      if (!llm.pluginAdapter(id)) throw new Error('Enable the model provider plugin first');
      const models = await llm.listModels(id);
      return {
        ok: true,
        models: await Promise.all(
          models.map(async (m) => {
            const info = await llm.resolveModelInfo(id, m.id as string);
            return {
              ...m,
              contextLength: info.context?.contextWindow,
              vision: info.inputModalities?.includes('image'),
            };
          }),
        ),
      };
    },
    async usage(provider: string, options: unknown) {
      const llm = await service(),
        adapter = llm.pluginAdapter(provider.slice(4));
      if (!adapter?.usage) return { ok: true, unavailable: true, windows: [] };
      try {
        return { ok: true, ...(await adapter.usage(options)) };
      } catch (error) {
        return { ok: false, error: (error as { message?: string }).message, windows: [] };
      }
    },
    async info(provider: string, model: string) {
      const llm = await service(),
        id = provider.slice(4);
      if (!llm.pluginAdapter(id)) throw new Error('Enable the model provider plugin first');
      return llm.resolveModelInfo(id, model);
    },
    async fetch(body: ModelRequestBody, options: FetchOptions = {}) {
      const controller = new AbortController(),
        releaseRequest = registerExternalRequest(controller, options);
      const timer = setTimeout(() => controller.abort(), options.timeoutMs || 300000);
      const signal = AbortSignal.any([
        controller.signal,
        ...(options.signal ? [options.signal] : []),
      ]);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        clearTimeout(timer);
        controller.abort();
        releaseRequest();
      };
      try {
        const llm = await service(),
          provider = body.pluginProvider.slice(4);
        if (!llm.pluginAdapter(provider))
          throw new Error('Model provider plugin is unavailable or disabled');
        const run = async (emit: (delta: Record<string, unknown>) => void) => {
          const blocks: BlockLike[] = [];
          let usage: UsagePayload | undefined,
            finish: FinishReason | undefined,
            replay: ReplayState | undefined;
          for await (const chunk of llm.stream({
            provider,
            model: body.model,
            messages: messagesFromHost(body.messages, provider, body.model),
            tools: body.tool_choice === 'none' ? [] : body.tools?.map((t) => t.function || t),
            temperature: body.temperature,
            maxTokens: body.max_tokens,
            reasoningEffort: body.reasoningEffort,
            sessionId: options.sessionKey,
            signal,
          })) {
            signal.throwIfAborted();
            if (chunk.type === 'text-delta') emit({ content: chunk.text });
            else if (chunk.type === 'reasoning-delta') emit({ reasoning_content: chunk.text });
            else if (chunk.type === 'block-end') blocks.push(chunk.block!);
            else if (chunk.type === 'usage')
              usage = {
                prompt_tokens:
                  (chunk.usage!.inputTokens || 0) +
                  (chunk.usage!.cacheReadTokens || 0) +
                  (chunk.usage!.cacheWriteTokens || 0),
                completion_tokens: chunk.usage!.outputTokens || 0,
                total_tokens: chunk.usage!.totalTokens,
                prompt_tokens_details: { cached_tokens: chunk.usage!.cacheReadTokens || 0 },
              };
            else if (chunk.type === 'finish') {
              finish = chunk.reason;
              if (['error', 'aborted'].includes(finish!.kind))
                throw new Error(finish!.failure?.message || finish!.kind);
              replay = chunk.replayState;
            }
          }
          if (!finish) throw new Error('Plugin model stream ended without a terminal result');
          const calls = blocks
            .filter((b) => b.type === 'tool-call')
            .map((b) => ({
              id: b.id,
              type: 'function',
              function: { name: b.name, arguments: b.arguments },
            }));
          if (calls.length) emit({ tool_calls: calls.map((call, index) => ({ ...call, index })) });
          const projected = [
            blocks.findIndex((b) => b.type === 'reasoning'),
            blocks.findIndex((b) => b.type === 'text'),
            ...blocks.flatMap((b, i) => (b.type === 'tool-call' ? [i] : [])),
          ].filter((i) => i >= 0);
          const opaque = replay
            ? [
                {
                  type: 'reasoning.encrypted',
                  format: 'dsh-plugin',
                  data: {
                    response: replay.response,
                    blocks: projected.map((i) => replay!.blocks?.[i] || {}),
                  },
                },
              ]
            : null;
          if (opaque) emit({ reasoning_details: opaque });
          return {
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: blocks
                    .filter((b) => b.type === 'text')
                    .map((b) => b.text)
                    .join(''),
                  reasoning_content: blocks
                    .filter((b) => b.type === 'reasoning')
                    .map((b) => b.text)
                    .join(''),
                  ...(opaque ? { reasoning_details: opaque } : {}),
                  ...(calls.length ? { tool_calls: calls } : {}),
                },
                finish_reason: calls.length
                  ? 'tool_calls'
                  : finish.kind === 'max-tokens'
                    ? 'length'
                    : 'stop',
              },
            ],
            usage,
          };
        };
        if (!body.stream) {
          try {
            const result = await run(() => {});
            return { ok: true, response: Response.json(result), releaseController: release };
          } finally {
            release();
          }
        }
        const encoder = new TextEncoder();
        const response = new Response(
          new ReadableStream({
            start(stream) {
              const send = (data: unknown) =>
                stream.enqueue(encoder.encode('data: ' + JSON.stringify(data) + '\n\n'));
              void run((delta) => send({ choices: [{ index: 0, delta }] }))
                .then((result) => {
                  send({
                    choices: [
                      { index: 0, delta: {}, finish_reason: result.choices[0].finish_reason },
                    ],
                    usage: result.usage,
                  });
                  stream.enqueue(encoder.encode('data: [DONE]\n\n'));
                  stream.close();
                })
                .catch((error: unknown) => {
                  try {
                    send({ error: { message: (error as { message?: string }).message } });
                    stream.close();
                  } catch {}
                })
                .finally(release);
            },
            cancel: release,
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        );
        return {
          ok: true,
          response: augmentSSEResponse(response, 'openai'),
          releaseController: release,
        };
      } catch (error) {
        release();
        return {
          ok: false,
          error: (error as { message?: string }).message,
          kind: signal.aborted ? 'cancelled' : 'plugin',
        };
      }
    },
  };
}
export = { createPluginModels, messagesFromHost };
