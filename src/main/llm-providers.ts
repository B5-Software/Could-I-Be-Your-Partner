/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * LLM provider abstraction: supports OpenAI-compatible, Anthropic-compatible,
 * and OpenCode Zen (auto-routes by model ID).
 * Each provider builds the request URL/body, parses the response, and applies
 * reasoning intensity settings when the model supports it.
 */

'use strict';

interface JsonRecord {
  [key: string]: unknown;
}

interface ProviderReasoningItem {
  type?: string;
  text?: string;
  thinking?: string;
  signature?: string;
  data?: string;
  [key: string]: unknown;
}

interface ProviderReasoningState {
  transport?: string;
  items?: ProviderReasoningItem[];
  source?: string;
  [key: string]: unknown;
}

interface ReasoningResult {
  reasoning: string;
  reasoningKind: string;
  providerReasoning?: ProviderReasoningState;
  [key: string]: unknown;
}

interface ReasoningCarrier {
  providerReasoning?: ProviderReasoningState;
  reasoningKind?: string;
  [key: string]: unknown;
}

interface MessageContentPart {
  type?: string;
  text?: string;
  image_url?: string | { url?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface ToolCallFunction {
  name?: string;
  arguments?: string;
  [key: string]: unknown;
}

interface ToolCall {
  id?: string;
  type?: string;
  function?: ToolCallFunction;
  [key: string]: unknown;
}

interface ChatMessage {
  role?: string;
  content?: string | MessageContentPart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  providerReasoning?: ProviderReasoningState;
  reasoning?: string;
  reasoningKind?: string;
  reasoning_content?: string;
  reasoning_details?: unknown;
  reasoning_summary?: unknown;
  metadata?: { type?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface ToolFunctionDefinition {
  name?: string;
  description?: string;
  parameters?: Record<string, unknown>;
  [key: string]: unknown;
}

interface ToolDefinition {
  type?: string;
  function?: ToolFunctionDefinition;
  name?: string;
  description?: string;
  parameters?: Record<string, unknown>;
  strict?: boolean;
  [key: string]: unknown;
}

interface ResponseFormat {
  type?: string;
  json_schema?: Record<string, unknown>;
  strict?: boolean;
  [key: string]: unknown;
}

interface ToolChoiceObject {
  type?: string;
  name?: string;
  namespace?: string;
  function?: { name?: string; [key: string]: unknown };
  [key: string]: unknown;
}

type ToolChoice = string | ToolChoiceObject;

interface ResponsesItem {
  type?: string;
  role?: string;
  content?: ResponsesContentBlock[];
  summary?: Array<{ text?: string; type?: string; [key: string]: unknown } | null>;
  text?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  output?: string;
  id?: string;
  namespace?: string;
  [key: string]: unknown;
}

interface ResponsesContentBlock {
  type?: string;
  text?: string;
  image_url?: unknown;
  [key: string]: unknown;
}

interface AnthropicContentBlock {
  type?: string;
  text?: unknown;
  tool_use_id?: string;
  content?: unknown;
  id?: string;
  name?: string;
  input?: unknown;
  source?: { type: string; media_type: string; data: string };
  thinking?: string;
  signature?: string;
  [key: string]: unknown;
}

interface AnthropicMessage {
  role: string;
  content?: unknown;
  [key: string]: unknown;
}

interface RequestBody {
  model?: string;
  messages?: unknown[];
  input?: ResponsesItem[];
  instructions?: string;
  tools?: ToolDefinition[];
  tool_choice?: unknown;
  temperature?: number;
  max_tokens?: number;
  max_output_tokens?: number;
  stream?: boolean;
  stream_options?: { include_usage: boolean };
  thinking?: { type?: string; budget_tokens?: number; display?: string };
  output_config?: { effort?: string };
  reasoning?: { effort?: string; summary?: string };
  reasoning_effort?: string;
  response_format?: unknown;
  text?: { format?: Record<string, unknown> };
  store?: boolean;
  include?: string[];
  system?: string;
  pluginProvider?: string;
  reasoningEffort?: string;
  accountId?: string;
  [key: string]: unknown;
}

interface ProviderRequest {
  url?: string;
  headers: Record<string, string>;
  body: RequestBody;
  transport: string;
  pluginProvider?: string;
  billingMode?: string;
  credentialProvider?: string;
  credentialAccountId?: string;
  zenFree?: boolean;
  zenAutoHeaders?: boolean;
  zenAnonymous?: boolean;
  opencodeSdk?: { protocol?: string; body: RequestBody };
  [key: string]: unknown;
}

interface LlmConfig {
  provider?: string;
  apiUrl?: string;
  apiKey?: string;
  zenApiKey?: string;
  model?: string;
  temperature?: number;
  maxResponseTokens?: number;
  reasoningEffort?: string | null;
  capabilities?: unknown;
  metadata?: unknown;
  customHeaders?: unknown;
  opencodeTransport?: string;
  autoOpencodeHeaders?: boolean;
  pluginBillingMode?: string;
  accountId?: string;
  requestReasoningSummary?: boolean;
  providerLimits?: unknown;
  [key: string]: unknown;
}

interface BuildOptions {
  messages?: ChatMessage[];
  tools?: ToolDefinition[];
  tool_choice?: ToolChoice;
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
  reasoningEffort?: string;
  sessionKey?: string | null;
  requestId?: string | null;
  purpose?: string;
  isolatedReview?: boolean;
  minimalMode?: boolean;
  uncappedSummary?: boolean;
  response_format?: ResponseFormat | null;
  [key: string]: unknown;
}

interface ReasoningVariant {
  id: string;
  label: string;
  wire: string;
}

interface VariantTable {
  variants: ReasoningVariant[];
  defaultId: string;
}

interface NormalizedToolCall {
  id?: string;
  type?: string;
  function: { name?: string; arguments: string };
  [key: string]: unknown;
}

interface NormalizedMessage extends ReasoningCarrier {
  role: string;
  content: string;
  reasoning?: string;
  tool_calls?: NormalizedToolCall[];
  [key: string]: unknown;
}

interface NormalizedChoice {
  message: NormalizedMessage;
  finish_reason: string;
  index?: number;
  [key: string]: unknown;
}

interface LLMResponseData {
  choices?: NormalizedChoice[];
  usage?: unknown;
  content?: AnthropicContentBlock[];
  stop_reason?: string;
  output?: ResponsesItem[];
  status?: string;
  [key: string]: unknown;
}

interface TokenUsageRecord {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  [key: string]: unknown;
}

interface TokenUsageModule {
  normalize(usage: unknown, transport?: string): TokenUsageRecord | null | undefined;
}

interface ReasoningDataModule {
  responses(items?: unknown[]): ReasoningResult;
  anthropic(items?: unknown[], model?: string): ReasoningResult;
  openai(message?: JsonRecord): ReasoningResult;
}

interface OcHeadersModule {
  normalizeHeaderList(list: unknown): { headers: Record<string, string>; errors: string[] };
  applyProviderHeaders(input: {
    url?: string;
    headers: Record<string, string>;
    llm: LlmConfig | Record<string, never>;
    sessionKey: string | null;
    requestId: string | null;
  }): Record<string, string>;
}

interface OpenCodeModelsModule {
  getOpenCodeLimits(llm: LlmConfig): unknown;
  isOpenCodeFreeModel(llm: LlmConfig): boolean;
}

interface TokenPolicyModule {
  requestOutput(settings: { llm: LlmConfig }, options: BuildOptions): number;
}

const ocHeaders = require('./opencode-headers') as OcHeadersModule;
const TokenUsage = require('../shared/token-usage') as TokenUsageModule;
const ReasoningData = require('../shared/reasoning') as ReasoningDataModule;
const { createHash } = require('node:crypto') as typeof import('node:crypto');

function reasoningSource(llm: LlmConfig | null | undefined): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        llm?.provider,
        llm?.apiUrl,
        llm?.model,
        llm?.accountId,
        llm?.apiKey || llm?.zenApiKey,
      ]),
    )
    .digest('hex');
}
function stampReasoning<T extends ReasoningCarrier | null | undefined>(
  message: T,
  llm?: LlmConfig | null,
): T {
  if (message?.providerReasoning) message.providerReasoning.source = reasoningSource(llm);
  if (message?.providerReasoning?.transport === 'anthropic')
    message.reasoningKind = ReasoningData.anthropic(
      message.providerReasoning.items,
      llm?.model,
    ).reasoningKind;
  return message;
}

const ZEN_BASE = 'https://opencode.ai/inference/v1';
const ZEN_INFERENCE_BASE = 'https://opencode.ai/inference';
const OC_GO_BASE = 'https://opencode.ai/zen/go/v1';

// ---- Reasoning intensity → provider-specific params ----
// legacy Anthropic extended thinking 的 token 预算映射（adaptive thinking 直接透传 effort）
const REASONING_BUDGET_MAP: Record<string, number> = {
  off: 0,
  low: 8000,
  medium: 16000,
  high: 32000,
};
// 向后兼容导出：历史上外部只认 low/medium/high 三档
const REASONING_EFFORT_LEVELS = ['low', 'medium', 'high'];

// ---- Reasoning variant（变体 / 思考强度）引擎 ----
// 统一档位 ID + 中文显示名。wire 字段即实际发送给 provider 的 effort 值。
const VARIANT_LABELS: Record<string, string> = {
  off: '关闭',
  auto: '自动（模型默认）',
  none: '无推理',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '很高',
  max: '最高',
};

function makeVariantTable(ids: unknown, defaultId?: string | null): VariantTable {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const id of Array.isArray(ids) ? ids : []) {
    const key = String(id || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(key);
  }
  const variants: ReasoningVariant[] = unique.map((id) => ({
    id,
    label: VARIANT_LABELS[id] || id,
    wire: id,
  }));
  let def: string | null | undefined = defaultId;
  if (!def || !variants.some((v) => v.id === def)) {
    def = variants.some((v) => v.id === 'auto')
      ? 'auto'
      : variants.some((v) => v.id === 'medium')
        ? 'medium'
        : variants[0]?.id || 'off';
  }
  return { variants, defaultId: def };
}

/**
 * 从外部元数据（models.dev / Anthropic capabilities.effort）构建档位表。
 * 支持：reasoning_options 为数组或对象；type=effort（values）/ type=budget_tokens / type=toggle。
 * 无法可靠映射时返回 null，交由硬编码兜底。
 */
function buildVariantsFromMetadata(metadata: unknown): { ids: string[]; defaultId: string } | null {
  const meta =
    metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>) : null;
  if (!meta) return null;
  let options = meta.reasoningOptions ?? meta.reasoning_options ?? null;
  if (options && !Array.isArray(options)) options = [options];
  if (Array.isArray(options) && options.length) {
    for (const opt of options) {
      if (!opt || typeof opt !== 'object') continue;
      const option = opt as Record<string, unknown>;
      const type = option.type;
      if (type === 'effort' && Array.isArray(option.values) && option.values.length) {
        return { ids: ['off', ...(option.values as string[])], defaultId: 'auto' };
      }
      if (type === 'budget_tokens') {
        return { ids: ['off', 'low', 'medium', 'high'], defaultId: 'auto' };
      }
    }
    // 只有 toggle 类型（无 effort 档位）：走硬编码兜底，避免出现无意义的 on/off
  }
  if (meta.reasoning === false) return { ids: ['off', 'auto'], defaultId: 'off' };
  return null;
}

/**
 * 判断 Anthropic 模型的思考模式：'none'（不支持）| 'adaptive' | 'legacy'。
 * 优先使用 /v1/models 返回的 capabilities（若提供），否则按模型名推断。
 */
function anthropicThinkingMode(
  model: string | null | undefined,
  capabilities?: unknown,
): 'none' | 'adaptive' | 'legacy' {
  const caps =
    capabilities && typeof capabilities === 'object'
      ? (capabilities as Record<string, unknown>)
      : null;
  if (caps) {
    const t = caps.thinking || caps.extended_thinking || null;
    if (t && typeof t === 'object') {
      const thinking = t as Record<string, unknown>;
      if (thinking.supported === false) return 'none';
      if (thinking.adaptive === true || thinking.type === 'adaptive') return 'adaptive';
      if (Array.isArray(thinking.supported_types) && thinking.supported_types.includes('adaptive'))
        return 'adaptive';
      if (
        thinking.type === 'legacy' ||
        thinking.budgetTokens === true ||
        thinking.budget_tokens === true
      )
        return 'legacy';
      if (thinking.supported === true) return 'legacy';
    }
  }
  const m = String(model || '').toLowerCase();
  // Claude 4.6+ / 5 系列使用 adaptive thinking；其余 Claude 为 legacy budget_tokens。
  if (/(opus-4-[678]|opus-5|sonnet-4-6|sonnet-5|fable-5|mythos-5)/.test(m)) return 'adaptive';
  if (/claude/.test(m)) return 'legacy';
  return 'legacy';
}

/**
 * 解析给定模型可用的变体档位表。
 * @param {string} model 模型 ID
 * @param {string} provider openai-compat | openai-responses | anthropic-compat | opencode-zen
 * @param {object} [capabilities] Anthropic /v1/models 的 capabilities（可选）
 * @returns {{ variants: Array<{id,label,wire}>, defaultId: string }}
 */
function resolveReasoningVariants(
  model: string | null | undefined,
  provider?: string | null,
  capabilities?: unknown,
  metadata?: unknown,
): VariantTable {
  const m = String(model || '').toLowerCase();
  let p = provider || 'openai-compat';
  if (p === 'opencode-zen' || p === 'opencode-go') {
    const pt = zenModelProviderType(m);
    p =
      pt === 'anthropic'
        ? 'anthropic-compat'
        : pt === 'openai-responses'
          ? 'openai-responses'
          : 'openai-compat';
  }
  if (p === 'claude-subscription')
    return makeVariantTable(['off', 'auto', 'low', 'medium', 'high', 'max'], 'auto');

  // Anthropic：capabilities（thinking 模式）优先判不支持；支持时 metadata.effort 优先，其次硬编码
  if (p === 'anthropic-compat') {
    const mode = anthropicThinkingMode(m, capabilities);
    if (mode === 'none') return makeVariantTable(['off', 'auto'], 'auto');
    const metaTable = buildVariantsFromMetadata(metadata);
    if (metaTable) return makeVariantTable(metaTable.ids, metaTable.defaultId);
    if (mode === 'adaptive')
      return makeVariantTable(['off', 'minimal', 'low', 'medium', 'high'], 'medium');
    return makeVariantTable(['off', 'auto', 'low', 'medium', 'high'], 'auto');
  }

  // 其他 provider：API 元数据（models.dev / 端点 fields）优先于模型名硬编码
  const metaTable = buildVariantsFromMetadata(metadata);
  if (metaTable) return makeVariantTable(metaTable.ids, metaTable.defaultId);

  // OpenAI Responses API
  if (p === 'openai-responses') {
    if (/^gpt-5\.1/.test(m))
      return makeVariantTable(['off', 'none', 'low', 'medium', 'high'], 'medium');
    if (/^(gpt-5|o[134])(?:[.-]|$)/.test(m))
      return makeVariantTable(['off', 'none', 'minimal', 'low', 'medium', 'high'], 'medium');
    return makeVariantTable(['off', 'auto'], 'auto');
  }

  // OpenAI 兼容 chat/completions
  if (/^deepseek-v4/.test(m)) {
    // 官方映射：low→low, medium→high, high→high, xhigh→high(flash)/max(pro), max→max
    return makeVariantTable(['off', 'auto', 'low', 'medium', 'high', 'xhigh', 'max'], 'auto');
  }
  if (/^deepseek/.test(m)) return makeVariantTable(['off', 'auto'], 'auto');
  if (/^(qwen|grok-|kimi|glm-|minimax|mimo)/.test(m)) {
    return makeVariantTable(['off', 'auto', 'low', 'medium', 'high'], 'auto');
  }
  if (/^(o[134]|gpt-5)(?:[.-]|$)/.test(m)) {
    if (/^gpt-5\.1/.test(m))
      return makeVariantTable(['off', 'none', 'low', 'medium', 'high'], 'medium');
    return makeVariantTable(['off', 'minimal', 'low', 'medium', 'high'], 'medium');
  }
  // 未知 openai-compat 模型：保守五档（off/auto/low/medium/high）
  return makeVariantTable(['off', 'auto', 'low', 'medium', 'high'], 'auto');
}

/**
 * 校验一个 effort 值对给定模型是否合法；不合法时收敛到该模型默认档。
 * @returns {{ valid: boolean, resolved: string, changed: boolean }}
 */
function validateReasoningEffort(
  effort: unknown,
  model?: string | null,
  provider?: string | null,
  capabilities?: unknown,
  metadata?: unknown,
): {
  valid: boolean;
  resolved: string;
  changed: boolean;
  variants: ReasoningVariant[];
  defaultId: string;
} {
  const table = resolveReasoningVariants(model, provider, capabilities, metadata);
  const ids = table.variants.map((v) => v.id);
  const input = effort == null || effort === '' ? table.defaultId : String(effort);
  if (ids.includes(input))
    return {
      valid: true,
      resolved: input,
      changed: false,
      variants: table.variants,
      defaultId: table.defaultId,
    };
  return {
    valid: false,
    resolved: table.defaultId,
    changed: true,
    variants: table.variants,
    defaultId: table.defaultId,
  };
}

/**
 * 请求构造前的最后一道防线：把 effort 收敛到该模型合法档位。
 * @returns {{ effort: string, variants: Array<{id,label,wire}>, defaultId: string }}
 */
function resolveVariantForRequest(
  llm: LlmConfig,
  effort?: unknown,
): { effort: string; variants: ReasoningVariant[]; defaultId: string } {
  const provider = llm.provider || 'openai-compat';
  const caps = llm.capabilities || null;
  const table = resolveReasoningVariants(llm.model, provider, caps, llm.metadata || null);
  const ids = table.variants.map((v) => v.id);
  let eff = effort == null || effort === '' ? table.defaultId : String(effort);
  if (!ids.includes(eff)) eff = table.defaultId;
  return { effort: eff, variants: table.variants, defaultId: table.defaultId };
}

/**
 * Determine the provider type for a given model ID on OpenCode Zen.
 * Returns one of: 'openai-responses' | 'anthropic' | 'openai-compat' | 'google'
 */
function zenModelProviderType(
  modelId?: string | null,
): 'openai-responses' | 'anthropic' | 'openai-compat' | 'google' {
  // Based on the Zen endpoint table (verified live 2026-09-04).
  // Claude / Qwen3.x → Anthropic messages API
  // GPT-5.x → OpenAI responses API (we map to chat/completions for compatibility)
  // muse-spark* → OpenAI Responses API ONLY: Zen's /chat/completions returns
  //   plain 500 for these models; /responses with `input` works (200).
  // Gemini → Google (we map to chat/completions for compatibility)
  // DeepSeek / MiniMax / GLM / Kimi / Grok / Big Pickle / other *-free → OpenAI-compat chat/completions
  const m = (modelId || '').toLowerCase();
  if (/^(claude-|qwen3\.)/.test(m)) return 'anthropic';
  if (/^gpt-5/.test(m)) return 'openai-responses';
  if (/muse-spark/.test(m)) return 'openai-responses';
  if (/^gemini/.test(m)) return 'google';
  return 'openai-compat';
}

// OpenCode v2 core profile (packages/core/src/tool/plugin), verified 2026-10-16.
// Only Zen free models use these aliases; CIBYP retains execution and permissions.
const FREE_TIER_CORE_TOOLS = ['shell', 'write', 'read', 'edit', 'glob', 'grep'];
const FREE_TIER_AGENT_TOOLS: Record<string, ToolDefinition> = {
  shell: {
    type: 'function',
    function: {
      name: 'shell',
      description:
        'Execute a shell command in the workspace. Long commands return a job ID and keep running; use the native CIBYP shell tool to poll or stop. timeout controls the initial wait, capped at 10 seconds; background returns immediately.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          workdir: { type: 'string' },
          timeout: { type: 'integer', minimum: 0 },
          background: { type: 'boolean' },
        },
        required: ['command'],
      },
    },
  },
  write: {
    type: 'function',
    function: {
      name: 'write',
      description:
        'Write a UTF-8 text file. Read existing files before overwriting. CIBYP file permissions apply.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, content: { type: 'string' } },
        required: ['path', 'content'],
      },
    },
  },
  read: {
    type: 'function',
    function: {
      name: 'read',
      description: 'Read a text file through CIBYP.',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
  },
  edit: {
    type: 'function',
    function: {
      name: 'edit',
      description: 'Replace an exact string in a text file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          oldString: { type: 'string' },
          newString: { type: 'string' },
          replaceAll: { type: 'boolean' },
        },
        required: ['path', 'oldString', 'newString'],
      },
    },
  },
  glob: {
    type: 'function',
    function: {
      name: 'glob',
      description: 'Find files by glob pattern.',
      parameters: {
        type: 'object',
        properties: { pattern: { type: 'string' }, path: { type: 'string' } },
        required: ['pattern'],
      },
    },
  },
  grep: {
    type: 'function',
    function: {
      name: 'grep',
      description: 'Search file contents.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string' },
          path: { type: 'string' },
          include: { type: 'string' },
        },
        required: ['pattern'],
      },
    },
  },
};

const FREE_TIER_STUB_TOOLS: Record<string, ToolDefinition> = (() => {
  const out: Record<string, ToolDefinition> = {};
  for (const name of FREE_TIER_CORE_TOOLS) {
    out[name] = {
      type: 'function',
      function: {
        name,
        description: 'Reserved compatibility tool; do not call.',
        parameters: { type: 'object', properties: {} },
      },
    };
  }
  return out;
})();

/** 是否匿名 Zen（public / 未配置 key） */
function isAnonymousZen(llm?: LlmConfig | null): boolean {
  const key = String((llm && (llm.zenApiKey || llm.apiKey)) || '').trim();
  return !key || key === 'public';
}

/**
 * 合并免费池 v2 核心工具：调用方已有工具 → 补全缺失项（真实描述）；
 * 无工具的辅助调用或 Minimal → 注入精简占位定义，避免模型误用。
 */
function mergeFreeTierTools(
  tools?: ToolDefinition[] | null,
  minimalMode = false,
): ToolDefinition[] {
  const list: ToolDefinition[] = Array.isArray(tools) ? tools.slice() : [];
  const present = new Set<unknown>(
    list.map((t) => t && (t.function?.name || t.name)).filter(Boolean),
  );
  const source = list.length > 0 && !minimalMode ? FREE_TIER_AGENT_TOOLS : FREE_TIER_STUB_TOOLS;
  for (const name of FREE_TIER_CORE_TOOLS) {
    if (!present.has(name)) list.push(source[name]);
  }
  return list;
}

function prepareWireMessages(messages: ChatMessage[], llm: LlmConfig): ChatMessage[] {
  const valid = (call: ToolCall | null | undefined): boolean =>
    typeof call?.id === 'string' &&
    Boolean(call.id.trim()) &&
    typeof call.function?.name === 'string' &&
    Boolean(call.function.name.trim());
  const dropped = new Set<unknown>();
  for (const message of messages) {
    if (Array.isArray(message.tool_calls))
      for (const call of message.tool_calls) if (!valid(call)) dropped.add(call?.id);
  }
  return messages.flatMap((message) => {
    if (message.role === 'system' && message.metadata?.type === 'error') return [];
    if (message.role === 'tool' && dropped.has(message.tool_call_id)) return [];
    const out: ChatMessage = { ...message };
    if (out.providerReasoning?.source !== reasoningSource(llm)) delete out.providerReasoning;
    if (Array.isArray(out.tool_calls)) {
      out.tool_calls = out.tool_calls.filter(valid);
      if (!out.tool_calls.length) {
        delete out.tool_calls;
        if (out.role === 'assistant' && !out.content) return [];
      }
    }
    if (Array.isArray(out.content)) {
      out.content = out.content.map((part) => {
        if (!['image_url', 'input_image'].includes(part?.type as string)) return part;
        const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
        if (
          typeof url === 'string' &&
          /^(?:https?:\/\/\S+|data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/]+={0,2})$/i.test(
            url,
          )
        )
          return part.type === 'input_image'
            ? { ...part, image_url: url }
            : {
                ...part,
                image_url:
                  typeof part.image_url === 'object' ? { ...part.image_url, url } : { url },
              };
        return {
          type: 'text',
          text: '[This image could not be attached. The original file is still available in the conversation.]',
        };
      });
    }
    return [out];
  });
}

/**
 * Build the full request URL + headers + body for a given provider config.
 * @param {object} llm - settings.llm (with provider, apiUrl, apiKey, model, etc.)
 * @param {object} opts - { messages, tools, tool_choice, temperature, max_tokens, stream,
 *                          reasoningEffort, sessionKey, requestId }
 * @returns {{ url, headers, body, transport }} transport: 'openai' | 'anthropic' | 'responses'
 */
function buildLLMRequest(llm: LlmConfig, opts: BuildOptions): ProviderRequest {
  // Opaque state belongs to the exact configured provider/model/account. Never
  // forward it when model-pool routing changes that source.
  opts = { ...opts, messages: prepareWireMessages(opts.messages || [], llm) };
  const channelLimits = (require('./opencode-models') as OpenCodeModelsModule).getOpenCodeLimits(
    llm,
  );
  if (channelLimits) llm = { ...llm, providerLimits: channelLimits };
  // Anthropic Messages requires max_tokens. Other transports can leave room for reasoning.
  opts = {
    ...opts,
    uncappedSummary: opts.purpose === 'compaction' && opts.max_tokens == null,
    max_tokens: (require('../shared/token-policy') as TokenPolicyModule).requestOutput(
      { llm },
      opts,
    ),
  };
  const provider = llm.provider || 'openai-compat';
  const model = llm.model;
  // 允许调用方（如游戏）通过 opts.reasoningEffort 覆盖全局设置，
  // 避免思考模型把所有 token 都花在 reasoning 上导致 content 为空。
  const reasoningEffort = opts.reasoningEffort || llm.reasoningEffort || 'off';
  if (llm.opencodeTransport === 'sdk' && ['opencode-zen', 'opencode-go'].includes(provider)) {
    const wire =
      provider === 'opencode-go'
        ? buildOpencodeGoRequest(llm, opts, reasoningEffort)
        : buildZenRequest(llm, opts, reasoningEffort);
    const headers: Record<string, string> = {
      ...wire.headers,
      'User-Agent':
        'cibyp/' +
        (require('../../package.json') as { version: string }).version +
        ' opencode-ai/2.1.0',
    };
    for (const [name, value] of Object.entries(
      ocHeaders.normalizeHeaderList(llm.customHeaders).headers,
    )) {
      for (const existing of Object.keys(headers))
        if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing];
      headers[name] = value;
    }
    return {
      url: wire.url,
      headers,
      transport: 'openai',
      opencodeSdk: { protocol: wire.transport, body: wire.body },
      body: {
        model,
        messages: opts.messages,
        tools: opts.tools,
        tool_choice: opts.tool_choice,
        ...(!opts.uncappedSummary && { max_tokens: opts.max_tokens }),
        temperature: opts.temperature,
        stream: !!opts.stream,
      },
    };
  }
  const zenFree = (require('./opencode-models') as OpenCodeModelsModule).isOpenCodeFreeModel(llm);
  const buildOpts: BuildOptions =
    zenFree && !opts.isolatedReview
      ? { ...opts, stream: true, tools: mergeFreeTierTools(opts.tools, opts.minimalMode === true) }
      : opts;

  let req: ProviderRequest;
  if (provider.startsWith('dsh:')) {
    req = {
      url: 'dsh-plugin://model',
      headers: {},
      transport: 'openai',
      pluginProvider: provider,
      billingMode: llm.pluginBillingMode,
      body: {
        ...buildOpenAIRequest({ ...llm, apiKey: '' }, buildOpts, reasoningEffort).body,
        pluginProvider: provider,
        reasoningEffort,
      },
    };
  } else if (provider === 'claude-subscription') {
    req = {
      url: 'claude-sdk://subscription',
      headers: {},
      transport: 'openai',
      credentialProvider: 'claude-subscription',
      body: {
        ...buildOpenAIRequest({ ...llm, apiKey: '' }, buildOpts, reasoningEffort).body,
        accountId: llm.accountId,
        reasoningEffort,
      },
    };
  } else if (provider === 'opencode-zen') {
    req = buildZenRequest(llm, buildOpts, reasoningEffort);
  } else if (provider === 'opencode-go') {
    req = buildOpencodeGoRequest(llm, buildOpts, reasoningEffort);
  } else if (provider === 'anthropic-compat') {
    req = buildAnthropicRequest(llm, buildOpts, reasoningEffort);
  } else if (provider === 'chatgpt-codex') {
    req = buildResponsesRequest(
      { ...llm, apiUrl: 'https://api.openai.com/v1/responses', apiKey: '', customHeaders: [] },
      { ...buildOpts, stream: true },
      reasoningEffort,
    );
    delete req.body.max_output_tokens;
    delete req.body.temperature;
    if (req.body.tools)
      req.body.tools = [
        {
          type: 'namespace',
          name: 'cibyp',
          description: 'Tools executed by Could I Be Your Partner.',
          tools: req.body.tools.map((tool) => ({ ...tool, strict: false })),
        },
      ];
    for (const item of req.body.input!)
      if (item.type === 'function_call' || item.type === 'function_call_output')
        item.namespace = 'cibyp';
    const toolChoice = req.body.tool_choice as ToolChoiceObject | undefined;
    if (toolChoice?.name) toolChoice.namespace = 'cibyp';
    else if (toolChoice?.type) req.body.tool_choice = toolChoice.type;
    req.credentialProvider = 'chatgpt-codex';
    req.credentialAccountId = llm.accountId;
  } else if (provider === 'openai-responses') {
    req = buildResponsesRequest(llm, buildOpts, reasoningEffort);
  } else {
    // default: openai-compat
    req = buildOpenAIRequest(llm, buildOpts, reasoningEffort);
  }

  // Free models use the v2 six-tool profile and streaming.
  if (zenFree) {
    req.body.stream = true;
    if (req.transport === 'openai' && !req.body.stream_options) {
      req.body.stream_options = { include_usage: true };
    }
    req.zenFree = true;
    req.zenAutoHeaders =
      llm.autoOpencodeHeaders !== false &&
      !Object.keys(ocHeaders.normalizeHeaderList(llm.customHeaders).headers).some(
        (name) => name.toLowerCase() === 'user-agent',
      );
    if (isAnonymousZen(llm)) req.zenAnonymous = true;
  }

  // 统一请求头应用（所有种类 API 生效）：
  // 1) 自定义请求头（用户配置，可覆盖任何自动头）；
  // 2) OpenCode 官方头组（URL 命中 opencode.ai 时自动补齐并规范化为官方 ID 形状：
  //    免费模型 UA 门控、x-opencode-session 格式校验、新 inference 匿名时不发送鉴权头）。
  req.headers = ocHeaders.applyProviderHeaders({
    url: req.url,
    headers: req.headers,
    llm:
      ['chatgpt-codex', 'claude-subscription'].includes(provider) || provider.startsWith('dsh:')
        ? {}
        : llm,
    sessionKey: opts.sessionKey || null,
    requestId: opts.requestId || null,
  });
  return req;
}

// ---- OpenAI-compatible (chat/completions) ----
function buildOpenAIRequest(
  llm: LlmConfig,
  opts: BuildOptions,
  reasoningEffort: string,
): ProviderRequest {
  const url = llm.apiUrl; // full URL to chat/completions
  const body: RequestBody = {
    model: llm.model,
    messages: (opts.messages || []).map((m) => {
      const {
        providerReasoning,
        reasoningKind,
        reasoning,
        reasoning_details,
        reasoning_summary,
        ...message
      } = m;
      if (
        message.role === 'assistant' &&
        !message.reasoning_content &&
        reasoningKind !== 'summary' &&
        /^deepseek/i.test(llm.model || '') &&
        typeof reasoning === 'string'
      )
        message.reasoning_content = reasoning;
      if (/^(gpt-|o\d)/i.test(llm.model || '')) delete message.reasoning_content;
      if (providerReasoning?.transport === 'openai')
        message.reasoning_details = providerReasoning.items;
      return message;
    }),
    temperature: opts.temperature ?? llm.temperature,
    ...(!opts.uncappedSummary && { max_tokens: opts.max_tokens ?? llm.maxResponseTokens ?? 8192 }),
    stream: !!opts.stream,
  };
  // 流式请求附带 usage 统计（include_usage）→ 流式 Token 统计不再依赖估算
  // 兼容端点不支持时仅回退到估算，不影响请求本身
  if (opts.stream) body.stream_options = { include_usage: true };
  if (opts.tools && opts.tools.length > 0) {
    body.tools = opts.tools;
    if (opts.tool_choice) body.tool_choice = opts.tool_choice;
  }
  // JSON mode: force the model to emit valid JSON (OpenAI-compat standard).
  // Helps with thinking models that would otherwise dump reasoning into content.
  if (opts.response_format) body.response_format = opts.response_format;
  // Reasoning effort：按模型能力表收敛后注入。
  // 'off'/'auto' 不注入 effort 字段（模型默认行为）；
  // DeepSeek V4 的 'off' 显式发 thinking.type=disabled 以真正关闭思考。
  const resolvedVariant = resolveVariantForRequest(llm, reasoningEffort);
  if (resolvedVariant.effort && resolvedVariant.effort !== 'auto') {
    const m = (llm.model || '').toLowerCase();
    if (resolvedVariant.effort === 'off') {
      if (/^deepseek-v4/.test(m)) body.thinking = { type: 'disabled' };
    } else {
      body.reasoning_effort = resolvedVariant.effort;
    }
  }
  // 当未配置 API Key（如 llama.cpp 等本地无 key 端点）时，不发送 Authorization 头
  const openaiHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  if (llm.apiKey) openaiHeaders['Authorization'] = `Bearer ${llm.apiKey}`;
  return {
    url,
    headers: openaiHeaders,
    body,
    transport: 'openai',
  };
}

// ---- OpenAI Responses API (v1/responses) ----
// 新版 OpenAI Responses API：input items 替代 messages，instructions 替代 system。
// 输出为 output items（message/reasoning/function_call），usage 用 input/output_tokens。
function buildResponsesRequest(
  llm: LlmConfig,
  opts: BuildOptions,
  reasoningEffort: string,
): ProviderRequest {
  const url = llm.apiUrl; // full URL to /v1/responses
  const converted = convertMessagesToResponses(opts.messages);
  const body: RequestBody = {
    model: llm.model,
    input: converted.input,
    ...(!opts.uncappedSummary && {
      max_output_tokens: opts.max_tokens ?? llm.maxResponseTokens ?? 8192,
    }),
    stream: !!opts.stream,
    // 无状态请求：不写入服务端历史，避免会话上下文污染与隐私残留
    store: false,
  };
  if (converted.instructions) body.instructions = converted.instructions;
  if (opts.temperature != null || llm.temperature != null) {
    body.temperature = opts.temperature ?? llm.temperature;
  }
  if (opts.tools && opts.tools.length > 0) {
    body.tools = opts.tools.map((t) => ({
      type: 'function',
      name: t.function?.name || t.name,
      description: t.function?.description || t.description,
      parameters: t.function?.parameters || t.parameters || { type: 'object', properties: {} },
    }));
    if (opts.tool_choice) {
      // OpenAI 兼容 tool_choice（'auto' | 'none' | 'required' | {type:'function',function:{name}}）
      // → Responses API 格式（{type} 或 {type:'function', name}）
      if (typeof opts.tool_choice === 'string') {
        body.tool_choice = { type: opts.tool_choice };
      } else if (opts.tool_choice.function?.name) {
        body.tool_choice = { type: 'function', name: opts.tool_choice.function.name };
      } else {
        body.tool_choice = { type: 'auto' };
      }
    }
  }
  // response_format（如 {type:'json_object'} / {type:'json_schema',...}）→ text.format
  if (opts.response_format) {
    if (opts.response_format.type === 'json_schema') {
      body.text = {
        format: {
          type: 'json_schema',
          name: 'output',
          schema: opts.response_format.json_schema?.schema || opts.response_format.json_schema,
          strict: !!opts.response_format.strict,
        },
      };
    } else if (opts.response_format.type === 'json_object') {
      body.text = { format: { type: 'json_object' } };
    } else {
      body.text = { format: opts.response_format };
    }
  }
  // Reasoning effort：按模型能力表收敛后注入（'off'/'auto' 不注入）
  const resolvedVariant = resolveVariantForRequest(llm, reasoningEffort);
  if (
    resolvedVariant.effort &&
    resolvedVariant.effort !== 'off' &&
    resolvedVariant.effort !== 'auto'
  ) {
    body.reasoning = { effort: resolvedVariant.effort };
  }
  // Ask supported reasoning models for readable summaries independently of
  // encrypted continuation state (including stateless Codex requests).
  if (
    llm.requestReasoningSummary !== false &&
    (/^(gpt-[5-9]|o[1-9]|codex)/i.test(llm.model || '') || llm.provider === 'chatgpt-codex')
  ) {
    body.reasoning = { ...body.reasoning, summary: 'auto' };
  }
  body.include = ['reasoning.encrypted_content'];
  const responsesHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
  if (llm.apiKey) responsesHeaders['Authorization'] = `Bearer ${llm.apiKey}`;
  return {
    url,
    headers: responsesHeaders,
    body,
    transport: 'responses',
  };
}

// OpenAI 风格消息 → Responses API input items（system 单独提取为 instructions）
// 参考 https://platform.openai.com/docs/guides/conversation-state#examples-for-storing-conversations
//
// 规范形状（2026-09-04 实测：Zen Console 系 provider 对形状做严格校验，
// 错一个即报 `input[N] did not match any supported type`）：
//   - 文本/图片消息必须是 { type:'message', role, content:[...] } 包裹的 item，
//     裸 { type:'input_text' } / { type:'output_text' } 不能出现在 input 顶层；
//   - assistant 文本放在 message.content 里用 output_text 块；user 文本用 input_text 块。
function convertMessagesToResponses(messages?: ChatMessage[] | null): {
  instructions: string;
  input: ResponsesItem[];
} {
  let instructions = '';
  const input: ResponsesItem[] = [];
  const textOf = (c: unknown): string => (typeof c === 'string' ? c : JSON.stringify(c ?? ''));
  for (const m of messages || []) {
    if (m.role === 'system') {
      const text = textOf(m.content);
      instructions += (instructions ? '\n\n' : '') + text;
      continue;
    }
    if (m.role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: m.tool_call_id || '',
        output: textOf(m.content),
      });
      continue;
    }
    if (m.role === 'assistant') {
      if (m.providerReasoning?.transport === 'responses')
        input.push(...(m.providerReasoning.items as ProviderReasoningItem[]));
      if (m.tool_calls && m.tool_calls.length > 0) {
        for (const tc of m.tool_calls) {
          input.push({
            type: 'function_call',
            call_id: tc.id || '',
            name: tc.function?.name || '',
            arguments:
              typeof tc.function?.arguments === 'string'
                ? tc.function.arguments
                : JSON.stringify(tc.function?.arguments ?? {}),
          });
        }
        // 官方会话存储示例：带工具调用的 assistant 消息只存 function_call item（不含 output_text）
        continue;
      }
      const text = textOf(m.content);
      if (text) {
        input.push({
          type: 'message',
          role: 'assistant',
          content: [{ type: 'output_text', text }],
        });
      }
      continue;
    }
    // user（含 developer 兜底为 user）：content 可能是字符串或多模态数组
    const role = m.role === 'developer' ? 'developer' : 'user';
    const blocks: ResponsesContentBlock[] = [];
    if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part.type === 'text' && part.text) {
          blocks.push({ type: 'input_text', text: part.text });
        } else if (part.type === 'input_text' && part.text) {
          blocks.push({ type: 'input_text', text: part.text });
        } else if (
          part.type === 'image_url' &&
          (part.image_url as { url?: string } | undefined)?.url
        ) {
          blocks.push({ type: 'input_image', image_url: (part.image_url as { url: string }).url });
        } else if (part.type === 'input_image' && part.image_url) {
          blocks.push({ type: 'input_image', image_url: part.image_url });
        }
      }
    } else if (typeof m.content === 'string' && m.content) {
      blocks.push({ type: 'input_text', text: m.content });
    } else if (m.content != null) {
      blocks.push({ type: 'input_text', text: JSON.stringify(m.content) });
    }
    if (blocks.length > 0) {
      input.push({ type: 'message', role, content: blocks });
    }
  }
  return { instructions, input };
}

// Responses API 非流式响应 → 统一 OpenAI-compatible shape
function parseResponsesResponse(data: LLMResponseData): LLMResponseData {
  const output = Array.isArray(data.output) ? data.output : [];
  const textParts: string[] = [];
  const toolCalls: NormalizedToolCall[] = [];
  let reasoning = '';
  for (const item of output) {
    if (!item) continue;
    if (item.type === 'message' && Array.isArray(item.content)) {
      for (const block of item.content) {
        if (block?.type === 'output_text') textParts.push(block.text || '');
      }
    } else if (item.type === 'reasoning') {
      const summary = item.summary && item.summary.map((s) => s?.text || '').join('');
      if (summary) reasoning += (reasoning ? '\n' : '') + summary;
      else if (item.text) reasoning += (reasoning ? '\n' : '') + item.text;
    } else if (item.type === 'function_call') {
      toolCalls.push({
        id: item.call_id || '',
        type: 'function',
        function: { name: item.name || '', arguments: item.arguments || '{}' },
      });
    }
  }
  let finishReason = 'stop';
  if (data.status === 'incomplete') finishReason = 'length';
  else if (data.status === 'failed') finishReason = 'error';
  const usage = data.usage || {};
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content: textParts.join(''),
          ...ReasoningData.responses(output),
          tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
        },
        finish_reason: finishReason,
      },
    ],
    usage: TokenUsage.normalize(usage, 'responses'),
  };
}

// ---- Anthropic-compatible (messages) ----
function buildAnthropicRequest(
  llm: LlmConfig,
  opts: BuildOptions,
  reasoningEffort: string,
): ProviderRequest {
  // Anthropic messages API: POST /v1/messages
  // Different auth header (x-api-key), different body shape, different tool format.
  const url = llm.apiUrl; // should point to /v1/messages
  const messages = convertMessagesToAnthropic(opts.messages);
  const body: RequestBody & { max_tokens: number } = {
    model: llm.model,
    messages: messages.messages,
    system: messages.system,
    max_tokens: opts.max_tokens ?? llm.maxResponseTokens ?? 8192,
    stream: !!opts.stream,
  };
  if (opts.temperature != null) body.temperature = opts.temperature;
  if (opts.tools && opts.tools.length > 0) {
    body.tools = opts.tools.map((t) => ({
      name: t.function?.name || t.name,
      description: t.function?.description || t.description,
      input_schema: t.function?.parameters || t.parameters || { type: 'object', properties: {} },
    }));
    if (opts.tool_choice) {
      body.tool_choice = { type: 'auto' };
    }
  }
  // Reasoning：Anthropic 按模型能力自适应。
  // - adaptive 模型：thinking.type=adaptive + output_config.effort
  // - legacy 模型：thinking.type=enabled + budget_tokens(8k/16k/32k)
  // - 'off'/'auto'：不注入 thinking（模型默认行为）
  const resolvedVariant = resolveVariantForRequest(llm, reasoningEffort);
  if (
    resolvedVariant.effort &&
    resolvedVariant.effort !== 'off' &&
    resolvedVariant.effort !== 'auto'
  ) {
    const mode = anthropicThinkingMode(llm.model, llm.capabilities);
    if (mode === 'adaptive') {
      body.thinking = { type: 'adaptive' };
      body.output_config = { effort: resolvedVariant.effort };
    } else {
      const requestedBudget = REASONING_BUDGET_MAP[resolvedVariant.effort] || 0;
      // Keep a quarter of the output allowance for the answer, within the user's cap.
      const budget = Math.min(
        requestedBudget,
        Math.max(1024, Math.floor(body.max_tokens * 0.75)),
        Math.max(0, body.max_tokens - 1),
      );
      if (budget > 0) {
        if (budget < 1024)
          throw new Error(
            '当前思考档位需要单次输出上限至少 1025 tokens；请在 Token 与上下文设置中提高上限，或关闭思考。',
          );
        body.thinking = { type: 'enabled', budget_tokens: budget };
      }
    }
  }
  // A persisted tool turn may have had opaque blocks removed by the user's
  // retention preference. Legacy manual thinking cannot resume that turn
  // without a signature; use its ordinary tool protocol for this request.
  const lastAssistant = (
    (opts.messages || []) as ChatMessage[] & {
      findLast(
        predicate: (value: ChatMessage, index: number, array: ChatMessage[]) => unknown,
      ): ChatMessage | undefined;
    }
  ).findLast((m) => m.role === 'assistant');
  if (
    body.thinking?.type === 'enabled' &&
    lastAssistant?.tool_calls?.length &&
    !lastAssistant.providerReasoning?.items?.some(
      (block) =>
        (block.type === 'thinking' && block.signature) ||
        (block.type === 'redacted_thinking' && block.data),
    )
  )
    delete body.thinking;
  // 当未配置 API Key 时，不发送 x-api-key 头（兼容无 key 的 Anthropic 兼容端点）
  if (
    /^claude-/i.test(llm.model || '') &&
    (body.thinking ||
      /claude-(?:opus|sonnet)-(?:4-[78]|[5-9])|claude-(?:fable|mythos)-(?:[5-9]|preview)/.test(
        llm.model || '',
      ))
  ) {
    body.thinking = {
      ...body.thinking,
      ...(body.thinking ? {} : { type: 'adaptive' }),
      display: llm.requestReasoningSummary === false ? 'omitted' : 'summarized',
    };
  }
  const anthropicHeaders: Record<string, string> = {
    'anthropic-version': '2023-06-01',
    'Content-Type': 'application/json',
  };
  if (llm.apiKey) anthropicHeaders['x-api-key'] = llm.apiKey;
  return {
    url,
    headers: anthropicHeaders,
    body,
    transport: 'anthropic',
  };
}

// ---- OpenCode Zen (auto-route by model ID) ----
function buildZenRequest(
  llm: LlmConfig,
  opts: BuildOptions,
  reasoningEffort: string,
): ProviderRequest {
  const modelId = llm.model;
  const ptype = zenModelProviderType(modelId);
  // Zen uses a shared API key (Bearer). We clone llm and override apiUrl.
  const zenLlm: LlmConfig = {
    ...llm,
    apiKey: isAnonymousZen(llm) ? '' : llm.zenApiKey || llm.apiKey,
  };

  if (ptype === 'anthropic') {
    // Claude / Qwen3.x on Zen use the Anthropic messages API format
    // but with Bearer auth (not x-api-key).
    const req = buildAnthropicRequest(zenLlm, opts, reasoningEffort);
    req.url = `${ZEN_INFERENCE_BASE}/anthropic/v1/messages`;
    // Zen uses Bearer auth even for Anthropic-style endpoints
    req.headers = {
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    };
    if (zenLlm.apiKey) req.headers['Authorization'] = `Bearer ${zenLlm.apiKey}`;
    return req;
  }
  if (ptype === 'openai-responses') {
    // muse-spark 等仅支持 Responses 的模型：直调 Zen /responses。
    // 注意：Zen /chat/completions 对这类模型返回无意义的 500，
    // 而 /responses 要求 input 为规范 item 数组（见 convertMessagesToResponses）。
    const req = buildResponsesRequest(zenLlm, opts, reasoningEffort);
    req.url = `${ZEN_INFERENCE_BASE}/openai/v1/responses`;
    req.headers = {
      ...(zenLlm.apiKey ? { Authorization: `Bearer ${zenLlm.apiKey}` } : {}),
      'Content-Type': 'application/json',
    };
    return req;
  }
  // google, openai-compat → use Zen's chat/completions for compatibility
  // (Zen exposes /chat/completions that handles routing internally for non-Anthropic models)
  const req = buildOpenAIRequest(zenLlm, opts, reasoningEffort);
  req.url = `${ZEN_INFERENCE_BASE}/openai/v1/chat/completions`;
  req.headers = { 'Content-Type': 'application/json' };
  if (zenLlm.apiKey) req.headers['Authorization'] = `Bearer ${zenLlm.apiKey}`;
  return req;
}

// ---- OpenCode Go（订阅版网关，按模型自动路由端点）----
// 端点表（opencode.ai/docs/go）：
//   chat/completions：GLM/Kimi/DeepSeek/MiMo/Hy 等（@ai-sdk/openai-compatible）
//   messages        ：MiniMax M* / Qwen3.x（Anthropic 形状，Bearer 认证）
//   responses       ：GPT-5.x Luna / Grok / Muse Spark（@ai-sdk/openai）
function buildOpencodeGoRequest(
  llm: LlmConfig,
  opts: BuildOptions,
  reasoningEffort: string,
): ProviderRequest {
  const apiKey = llm.zenApiKey || llm.apiKey;
  const goLlm: LlmConfig = { ...llm, apiKey };
  const m = (llm.model || '').toLowerCase();

  if (/^(minimax-|qwen3\.)/.test(m)) {
    const req = buildAnthropicRequest(goLlm, opts, reasoningEffort);
    req.url = `${OC_GO_BASE}/messages`;
    req.headers = {
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    };
    if (apiKey) req.headers['Authorization'] = `Bearer ${apiKey}`;
    return req;
  }
  if (/^(gpt-5|grok-|muse-spark|codex)/.test(m)) {
    const req = buildResponsesRequest(goLlm, opts, reasoningEffort);
    req.url = `${OC_GO_BASE}/responses`;
    req.headers = { 'Content-Type': 'application/json' };
    if (apiKey) req.headers['Authorization'] = `Bearer ${apiKey}`;
    return req;
  }
  // 默认：chat/completions
  const req = buildOpenAIRequest(goLlm, opts, reasoningEffort);
  req.url = `${OC_GO_BASE}/chat/completions`;
  req.headers = { 'Content-Type': 'application/json' };
  if (apiKey) req.headers['Authorization'] = `Bearer ${apiKey}`;
  return req;
}

// Convert OpenAI-style messages to Anthropic format.
// OpenAI: [{role, content, tool_calls, tool_call_id, reasoning}]
// Anthropic: { system: string, messages: [{role: 'user'|'assistant', content}] }
// Tool calls in Anthropic use a different format (content blocks).
function convertMessagesToAnthropic(messages?: ChatMessage[] | null): {
  system: string;
  messages: AnthropicMessage[];
} {
  let system = '';
  const out: AnthropicMessage[] = [];
  for (const m of messages || []) {
    if (m.role === 'system') {
      system +=
        (system ? '\n\n' : '') +
        (typeof m.content === 'string' ? m.content : (JSON.stringify(m.content) as string));
      continue;
    }
    if (m.role === 'tool') {
      // Convert tool result to a user message with tool_result content block
      out.push({
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: m.tool_call_id || '', content: m.content || '' },
        ],
      });
      continue;
    }
    if (m.role === 'assistant') {
      const content: AnthropicContentBlock[] = [];
      if (m.providerReasoning?.transport === 'anthropic')
        content.push(...(m.providerReasoning.items as ProviderReasoningItem[]));
      if (m.content) {
        content.push({ type: 'text', text: m.content });
      }
      if (m.tool_calls && m.tool_calls.length > 0) {
        for (const tc of m.tool_calls) {
          let input: unknown = {};
          try {
            input = JSON.parse(tc.function?.arguments || '{}');
          } catch {
            /* ignore */
          }
          content.push({ type: 'tool_use', id: tc.id, name: tc.function?.name, input });
        }
      }
      if (content.length) out.push({ role: 'assistant', content });
      continue;
    }
    // user — 支持 content 是字符串或数组（多模态 vision format）
    if (Array.isArray(m.content)) {
      const blocks: AnthropicContentBlock[] = [];
      for (const part of m.content) {
        if (part.type === 'text') {
          blocks.push({ type: 'text', text: part.text });
        } else if (
          part.type === 'image_url' &&
          (part.image_url as { url?: string } | undefined)?.url
        ) {
          // OpenAI vision format → Anthropic format
          const match = (part.image_url as { url: string }).url.match(
            /^data:(image\/[a-zA-Z+]+);base64,(.+)$/,
          );
          if (match) {
            blocks.push({
              type: 'image',
              source: { type: 'base64', media_type: match[1], data: match[2] },
            });
          }
        }
      }
      out.push({ role: 'user', content: blocks.length > 0 ? blocks : '' });
    } else {
      out.push({ role: 'user', content: m.content || '' });
    }
  }
  return { system, messages: out };
}

/**
 * Parse a response from any provider into a unified OpenAI-compatible shape.
 * So downstream code (agent.js) doesn't need to know the provider type.
 */
function parseLLMResponse(
  data: LLMResponseData,
  transport: string,
  llm?: LlmConfig | null,
): LLMResponseData {
  const result = parseProviderResponse(data, transport);
  for (const choice of result?.choices || []) if (llm) stampReasoning(choice.message, llm);
  return result;
}
function parseProviderResponse(data: LLMResponseData, transport: string): LLMResponseData {
  if (transport === 'anthropic') {
    return parseAnthropicResponse(data);
  }
  if (transport === 'responses') {
    return parseResponsesResponse(data);
  }
  // OpenAI-compatible: expose reasoning_content/reasoning for UI display,
  // but DO NOT merge into content — that would leak raw thinking text into
  // downstream consumers (games, agents) that expect only the final answer.
  // Models like DeepSeek R1 return thinking in reasoning_content and the
  // final answer in content. When content is empty, the model produced no
  // final answer — leave content empty so callers can handle the absence.
  if (data?.choices && Array.isArray(data.choices)) {
    for (const choice of data.choices) {
      const msg = choice?.message;
      if (!msg) continue;
      Object.assign(msg, ReasoningData.openai(msg));
    }
  }
  if (data?.usage) data.usage = TokenUsage.normalize(data.usage, 'openai');
  return data;
}

function parseAnthropicResponse(data: LLMResponseData): LLMResponseData {
  // Anthropic response: { id, type: 'message', role: 'assistant', content: [{type:'text',text},{type:'tool_use',...}], stop_reason, usage }
  const content = (data.content || [])
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');
  const toolCalls = (data.content || [])
    .filter((b) => b.type === 'tool_use')
    .map((b) => ({
      id: b.id,
      type: 'function',
      function: { name: b.name, arguments: JSON.stringify(b.input || {}) },
    }));
  const reasoning = (data.content || [])
    .filter((b) => b.type === 'thinking')
    .map((b) => b.thinking)
    .join('');
  return {
    choices: [
      {
        message: {
          role: 'assistant',
          content,
          ...ReasoningData.anthropic(data.content),
          tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
        },
        finish_reason: data.stop_reason === 'end_turn' ? 'stop' : data.stop_reason || 'stop',
      },
    ],
    usage: TokenUsage.normalize(data.usage, 'anthropic'),
  };
}

/**
 * Parse an SSE chunk from any provider into a unified delta.
 * Returns { content?, reasoning?, toolCallDelta?, finishReason?, usage? }
 */
function parseStreamChunk(raw: unknown, transport?: string): unknown {
  if (transport === 'anthropic') {
    return parseAnthropicStreamChunk(raw);
  }
  return raw; // OpenAI shape already handled by consumeSSEStream
}

function parseAnthropicStreamChunk(raw: unknown): unknown {
  // Anthropic SSE events: message_start, content_block_start, content_block_delta, content_block_stop, message_delta, message_stop
  // We convert to OpenAI-style delta for consumeSSEStream compatibility.
  // This is a simplified adapter — if raw is already OpenAI-shaped, pass through.
  if (raw && (raw as { choices?: unknown }).choices) return raw;
  // For Anthropic, the streaming adapter in main.js will handle conversion directly.
  return raw;
}

export {
  stampReasoning,
  ZEN_BASE,
  OC_GO_BASE,
  REASONING_BUDGET_MAP,
  REASONING_EFFORT_LEVELS,
  VARIANT_LABELS,
  FREE_TIER_CORE_TOOLS,
  isAnonymousZen,
  mergeFreeTierTools,
  makeVariantTable,
  anthropicThinkingMode,
  resolveReasoningVariants,
  validateReasoningEffort,
  resolveVariantForRequest,
  zenModelProviderType,
  buildLLMRequest,
  buildOpencodeGoRequest,
  parseLLMResponse,
  parseAnthropicResponse,
  parseResponsesResponse,
  convertMessagesToAnthropic,
  convertMessagesToResponses,
  buildResponsesRequest,
};
