/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { registerExternalRequest, augmentSSEResponse } = require('../llm-retry') as {
  registerExternalRequest: (
    controller: AbortController,
    options?: OpenCodeFetchOptions,
  ) => () => unknown;
  augmentSSEResponse: (response: Response, transport: string) => Response;
};
const { providerFailure } = require('./provider-failure') as {
  providerFailure: (source: unknown, defaults?: Record<string, unknown>) => ProviderFailureResult;
};
let loaded: Promise<OpenCodeSdk> | null | undefined;

interface OpenCodeApi {
  Auth: { none: unknown };
  Message: { tool(input: Record<string, unknown>): unknown };
  Media: { Asset: new (input: Record<string, unknown>) => unknown };
}
interface OpenCodeProvider {
  configure(options: { baseURL: string; auth: unknown; headers: unknown }): {
    model(model: unknown): unknown;
  };
}
interface OpenCodeUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cacheReadInputTokens?: number;
  reasoningTokens?: number;
  [key: string]: unknown;
}
interface OpenCodeEvent {
  type?: unknown;
  text?: unknown;
  id?: unknown;
  name?: unknown;
  input?: unknown;
  providerMetadata?: unknown;
  reason?: { normalized?: unknown } | null;
  finishReason?: unknown;
  usage?: OpenCodeUsage | null;
  [key: string]: unknown;
}
interface OpenCodeClient {
  llm: {
    stream(input: unknown, options: { signal: AbortSignal }): AsyncIterable<OpenCodeEvent>;
  };
}
interface OpenCodeSdk {
  api: OpenCodeApi;
  client: OpenCodeClient;
  chat: OpenCodeProvider;
  anthropic: OpenCodeProvider;
  openai: OpenCodeProvider;
}
interface ProviderReasoningItem {
  format?: string;
  data?: { providerMetadata?: unknown; text?: unknown; [key: string]: unknown } | null;
  [key: string]: unknown;
}
interface ToolFunction {
  name?: string;
  description?: unknown;
  parameters?: unknown;
  [key: string]: unknown;
}
interface ToolDefinition extends ToolFunction {
  function?: ToolFunction;
}
interface ChatMessage {
  role?: string;
  content?: string | ContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
  reasoning?: string;
  reasoning_content?: string;
  providerReasoning?: { items?: ProviderReasoningItem[] } | null;
  [key: string]: unknown;
}
interface ContentPart {
  type?: string;
  text?: unknown;
  image_url?: { url?: string } | null;
  [key: string]: unknown;
}
interface ToolCall {
  id: string;
  function: { name?: string; arguments?: string };
  [key: string]: unknown;
}
interface OpenCodeSdkBody {
  reasoning?: { summary?: unknown } | null;
  thinking?: { display?: unknown } | null;
  [key: string]: unknown;
}
interface OpenCodeRequestBody {
  model?: unknown;
  messages?: ChatMessage[];
  tools?: ToolDefinition[];
  tool_choice?: string | { function?: { name?: unknown }; name?: unknown } | null;
  max_tokens?: number;
  temperature?: number;
  [key: string]: unknown;
}
interface OpenCodeRequest {
  body: OpenCodeRequestBody;
  url: string;
  headers?: unknown;
  opencodeSdk: {
    protocol?: string;
    body: OpenCodeSdkBody;
  };
  [key: string]: unknown;
}
interface OpenCodeFetchOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  requestId?: string | null;
  sessionKey?: string | null;
  [key: string]: unknown;
}
interface ProviderFailureResult {
  ok: false;
  error: string;
  code?: unknown;
  kind?: string;
  retryable?: boolean;
  [key: string]: unknown;
}
interface SdkError {
  message?: unknown;
  http?: { status?: unknown; response?: { body?: unknown } | null } | null;
  responseBody?: unknown;
  status?: unknown;
  code?: unknown;
}

async function loadSdk(): Promise<OpenCodeSdk> {
  return (loaded ||= Promise.all([
    import('@opencode/ai'),
    import('@opencode/ai/promise'),
    import('@opencode/ai/providers/openai-compatible'),
    import('@opencode/ai/providers/anthropic'),
    import('@opencode/ai/providers/openai'),
  ])
    .then(([api, promise, chat, anthropic, openai]) => ({
      api: api as unknown as OpenCodeApi,
      client: promise.make() as unknown as OpenCodeClient,
      chat: chat as unknown as OpenCodeProvider,
      anthropic: anthropic as unknown as OpenCodeProvider,
      openai: openai as unknown as OpenCodeProvider,
    }))
    .catch((error: unknown) => {
      loaded = null;
      throw error;
    }));
}

function prepareInput(req: OpenCodeRequest, sdk: OpenCodeSdk) {
  const body = req.body;
  const { protocol } = req.opencodeSdk;
  const baseURL = req.url.replace(/\/(chat\/completions|responses|messages)\/?$/, '');
  const provider =
    protocol === 'anthropic' ? sdk.anthropic : protocol === 'responses' ? sdk.openai : sdk.chat;
  const model = provider
    .configure({ baseURL, auth: sdk.api.Auth.none, headers: req.headers })
    .model(body.model);
  const names = new Map<string | undefined, string | undefined>();
  for (const message of body.messages || [])
    for (const call of message.tool_calls || []) names.set(call.id, call.function?.name);
  const messages = (body.messages || []).map((message) => {
    if (message.role === 'tool') {
      const name = message.name || names.get(message.tool_call_id);
      if (!name) throw new Error('OpenCode SDK cannot pair a tool result: ' + message.tool_call_id);
      return sdk.api.Message.tool({
        id: message.tool_call_id,
        name,
        result: { type: 'text', value: message.content || '' },
      });
    }
    const content: unknown[] = [];
    for (const part of (typeof message.content === 'string'
      ? [{ type: 'text', text: message.content }]
      : message.content || []) as ContentPart[]) {
      if (part.type === 'text') content.push({ type: 'text', text: part.text });
      else if (part.type === 'image_url') {
        const url = part.image_url?.url || '';
        const inline = /^data:([^;,]+);base64,([\s\S]+)$/.exec(url);
        if (!inline && !/^https?:\/\//i.test(url))
          throw new Error('Unsupported OpenCode SDK image attachment');
        content.push({
          type: 'media',
          media: new sdk.api.Media.Asset({
            source: inline
              ? { type: 'base64', mediaType: inline[1], data: inline[2] }
              : { type: 'url', url, mediaType: 'image/png' },
          }),
        });
      } else throw new Error('Unsupported OpenCode SDK message part: ' + (part.type as string));
    }
    if (message.role === 'assistant') {
      const reasoning = message.reasoning || message.reasoning_content;
      const opaque =
        message.providerReasoning?.items?.filter(
          (item) => item.format === 'opencode-ai' && item.data?.providerMetadata,
        ) || [];
      for (const item of opaque)
        content.unshift({
          type: 'reasoning',
          text: item.data!.text || '',
          providerMetadata: item.data!.providerMetadata,
        });
      if (!opaque.length && typeof reasoning === 'string' && reasoning)
        content.unshift({ type: 'reasoning', text: reasoning });
      for (const call of message.tool_calls || [])
        content.push({
          type: 'tool-call',
          id: call.id,
          name: call.function.name,
          input: JSON.parse(call.function.arguments || '{}'),
        });
    }
    return { role: message.role === 'developer' ? 'system' : message.role, content };
  });
  const native: Record<string, unknown> = { ...req.opencodeSdk.body };
  for (const key of [
    'model',
    'messages',
    'system',
    'input',
    'tools',
    'tool_choice',
    'stream',
    'stream_options',
    'max_tokens',
    'max_output_tokens',
    'temperature',
  ])
    delete native[key];
  return {
    model,
    messages,
    tools: (body.tool_choice === 'none' ? [] : body.tools || []).map((tool) => {
      const definition = tool.function || tool;
      return {
        name: definition.name,
        description: definition.description || definition.name,
        inputSchema: definition.parameters || { type: 'object', properties: {} },
      };
    }),
    ...(body.tool_choice
      ? {
          toolChoice:
            typeof body.tool_choice === 'string'
              ? body.tool_choice
              : body.tool_choice.function?.name || body.tool_choice.name || 'auto',
        }
      : {}),
    generation: {
      maxTokens: body.max_tokens || 8192,
      ...(body.temperature != null ? { temperature: body.temperature } : {}),
    },
    http: { body: native },
  };
}

function sdkFailure(error: unknown): ProviderFailureResult {
  const err = error as SdkError | null | undefined;
  const source = err?.http?.response?.body || err?.responseBody || err?.message || String(error);
  const failure = providerFailure(source, {
    status: err?.status || err?.http?.status,
    kind: err?.code === 'CIBYP_PRIVACY_UNAVAILABLE' ? 'privacy' : undefined,
  });
  if (err?.code) failure.code ||= err.code;
  return failure;
}

function sdkUsage(usage?: OpenCodeUsage | null) {
  if (!usage) return undefined;
  const input = usage.inputTokens || 0,
    output = usage.outputTokens || 0;
  return {
    prompt_tokens: input,
    completion_tokens: output,
    total_tokens: usage.totalTokens ?? input + output,
    prompt_tokens_details: { cached_tokens: usage.cacheReadInputTokens || 0 },
    completion_tokens_details: { reasoning_tokens: usage.reasoningTokens || 0 },
  };
}

async function fetchOpenCode(req: OpenCodeRequest, options: OpenCodeFetchOptions = {}) {
  const controller = new AbortController();
  const unregister = registerExternalRequest(controller, options);
  const signal = options.signal
    ? AbortSignal.any([controller.signal, options.signal])
    : controller.signal;
  const timer = setTimeout(
    () => controller.abort(new Error('OpenCode SDK request timed out')),
    options.timeoutMs || 300000,
  );
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    unregister();
  };
  try {
    signal.throwIfAborted();
    const sdk = await loadSdk();
    const input = prepareInput(req, sdk);
    signal.throwIfAborted();
    const run = async (send: (value: Record<string, unknown>) => void) => {
      let index = 0,
        finished = false;
      const summaries =
        (req.opencodeSdk.body.reasoning?.summary &&
          req.opencodeSdk.body.reasoning.summary !== 'none') ||
        req.opencodeSdk.body.thinking?.display === 'summarized';
      let reasoningIndex = 0;
      for await (const event of sdk.client.llm.stream(input, { signal })) {
        signal.throwIfAborted();
        if (event.type === 'text-delta')
          send({ choices: [{ index: 0, delta: { content: event.text } }] });
        else if (event.type === 'reasoning-delta')
          send({
            choices: [
              {
                index: 0,
                delta: { [summaries ? 'reasoning_summary' : 'reasoning_content']: event.text },
              },
            ],
          });
        else if (event.type === 'reasoning-end' && event.providerMetadata)
          send({
            choices: [
              {
                index: 0,
                delta: {
                  reasoning_details: [
                    {
                      type: 'reasoning.encrypted',
                      format: 'opencode-ai',
                      id: event.id,
                      index: reasoningIndex++,
                      data: { providerMetadata: event.providerMetadata, text: event.text || '' },
                    },
                  ],
                },
              },
            ],
          });
        else if (event.type === 'tool-call')
          send({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: index++,
                      id: event.id,
                      type: 'function',
                      function: { name: event.name, arguments: JSON.stringify(event.input) },
                    },
                  ],
                },
              },
            ],
          });
        else if (event.type === 'step-finish') {
          const reason =
            event.reason?.normalized ||
            (event.finishReason as { normalized?: unknown } | null | undefined)?.normalized ||
            event.finishReason;
          if (reason === 'error')
            throw new Error('OpenCode SDK provider returned an unsuccessful generation');
          finished = true;
          send({
            choices: [
              {
                index: 0,
                delta: {},
                finish_reason:
                  reason === 'tool-calls'
                    ? 'tool_calls'
                    : reason === 'content-filter'
                      ? 'content_filter'
                      : reason || 'stop',
              },
            ],
            usage: sdkUsage(event.usage),
          });
        }
      }
      if (!finished) throw new Error('OpenCode SDK stream ended without a completed generation');
    };
    const encoder = new TextEncoder();
    const response = augmentSSEResponse(
      new Response(
        new ReadableStream({
          start(stream: ReadableStreamDefaultController<Uint8Array>) {
            const send = (value: Record<string, unknown>) =>
              stream.enqueue(encoder.encode('data: ' + JSON.stringify(value) + '\n\n'));
            void run(send)
              .then(() => {
                stream.enqueue(encoder.encode('data: [DONE]\n\n'));
                stream.close();
              })
              .catch((error) => {
                try {
                  const failure = sdkFailure(error);
                  const payload: Record<string, unknown> = {
                    type: 'error',
                    error: { message: failure.error, code: failure.code },
                  };
                  Object.assign(payload, failure);
                  send(payload);
                  stream.close();
                } catch {
                  /* reader was canceled */
                }
              })
              .finally(release);
          },
          cancel() {
            controller.abort();
            release();
          },
        }),
        { headers: { 'Content-Type': 'text/event-stream' } },
      ),
      'openai',
    );
    return { ok: true, response, controller, releaseController: release };
  } catch (error) {
    release();
    return signal.aborted
      ? { ok: false, kind: 'aborted', error: 'OpenCode SDK request stopped', retryable: false }
      : sdkFailure(error);
  }
}

export { fetchOpenCode, prepareInput, sdkFailure, sdkUsage };
