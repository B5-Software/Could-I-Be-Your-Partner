/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * LLM API retry wrapper: exponential backoff + error classification +
 * timeout + Retry-After header + 529 model fallback + autoCompact circuit breaker hook.
 * Inspired by claude-code-ref/src/services/api/withRetry.ts and errors.ts.
 */

'use strict';

interface ReqLogModule {
  ts(): string;
  maskUrl(url: unknown): string;
  lastUserSnippet(messages: unknown, max?: number): string;
  bodyMeta(body: unknown): {
    msgs: number;
    tools: number;
    stream: boolean;
    max: string | number | null;
  };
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

interface ProviderReasoningState {
  transport?: string;
  items?: unknown[];
  [key: string]: unknown;
}

interface ReasoningResult {
  reasoning: string;
  reasoningKind: string;
  providerReasoning?: ProviderReasoningState;
  [key: string]: unknown;
}

interface ReasoningDataModule {
  responses(items?: unknown[]): ReasoningResult;
  anthropic(items?: unknown[], model?: string): ReasoningResult;
  openai(message?: Record<string, unknown>): ReasoningResult;
}

interface ProviderFailure {
  ok: false;
  error: string;
  status?: number;
  code?: string;
  kind?: string;
  reason?: string;
  retryable?: boolean;
  [key: string]: unknown;
}

interface ProviderFailureModule {
  providerFailure(
    raw: unknown,
    defaults?: { error?: string; status?: number; kind?: string },
  ): ProviderFailure;
}

interface RetryController extends AbortController {
  _requestId?: string | null;
  _sessionKey?: string | null;
  _userAborted?: boolean;
}

interface LLMErrorOptions {
  status?: number;
  retryAfter?: string | null;
  kind?: string;
  headers?: unknown;
}

interface RetryEvent {
  attempt?: number;
  status?: number;
  kind?: string;
  delayMs?: number;
  requestId?: string | null;
  error?: string;
  reason?: string;
}

interface FetchLLMOptions {
  maxRetries?: number;
  timeoutMs?: number;
  fallbackModel?: string | null;
  requestId?: string | null;
  sessionKey?: string | null;
  signal?: AbortSignal | null;
}

interface LLMRequestBody {
  model?: string;
  messages?: unknown[];
  [key: string]: unknown;
}

interface FetchLLMConfig {
  apiUrl: string;
  apiKey?: string;
  headers?: Record<string, string> | null;
  transport?: string;
  strictResponses?: boolean;
  body: LLMRequestBody;
  options?: FetchLLMOptions;
  onRetry?: (event: RetryEvent) => void;
  label?: string;
}

interface FetchSuccess {
  ok: true;
  response: Response;
  controller: RetryController;
  releaseController: () => boolean;
}

interface FetchFailure {
  ok: false;
  error: string;
  kind?: string;
  status?: number;
  code?: string;
  reason?: string;
  retryable?: boolean;
  [key: string]: unknown;
}

type FetchLLMResult = FetchSuccess | FetchFailure;

interface HttpResponseClassification {
  kind: string;
  retryAfter: string | null;
  retry: boolean;
}

interface ThrownErrorClassification {
  kind: string;
  retry: boolean;
}

interface ResponsesContentPart {
  type?: string;
  text?: string;
  [key: string]: unknown;
}

interface ResponsesItem {
  type?: string;
  id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  content?: ResponsesContentPart[];
  summary?: unknown[];
  text?: string;
  [key: string]: unknown;
}

interface ResponsesEventResponse {
  output?: ResponsesItem[];
  status?: string;
  usage?: TokenUsageRecord;
  model?: string;
  error?: unknown;
  incomplete_details?: { reason?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface ResponsesEvent {
  type?: string;
  delta?: string;
  item?: ResponsesItem;
  item_id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  response?: ResponsesEventResponse;
  [key: string]: unknown;
}

interface ResponsesToolBufferEntry {
  call_id: string;
  name: string;
  argsBuffer: string;
}

interface ResponsesState {
  fullContent: string;
  fullReasoning: string;
  reasoningKind?: string;
  reasoningItems: ResponsesItem[];
  toolCalls: StreamToolCall[];
  finishReason?: string | null;
  usage?: TokenUsageRecord | null | undefined;
  responsesToolBuffer: Record<string, ResponsesToolBufferEntry>;
  finalizedToolIds: Set<string>;
  onChunk?: ChunkCallback | null;
  requestId?: string | null;
}

interface StreamChunk {
  content?: string;
  reasoning?: string;
  reasoningKind?: string;
  toolCallDelta?: unknown;
  parsed?: unknown;
  requestId?: string | null;
  streamTimeout?: boolean;
  [key: string]: unknown;
}

type ChunkCallback = (chunk: StreamChunk) => void;

interface StreamToolCall {
  id?: string;
  type?: string;
  function: { name?: string; arguments: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface ReasoningDetail {
  index?: number | string;
  id?: string;
  type?: string;
  text?: string;
  summary?: string;
  data?: string;
  [key: string]: unknown;
}

interface OpenAIStreamToolCall {
  index?: number;
  id?: string;
  function?: { name?: string; arguments?: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface OpenAIStreamDelta {
  content?: string;
  reasoning?: string;
  reasoning_content?: string;
  reasoning_details?: ReasoningDetail[];
  tool_calls?: OpenAIStreamToolCall[];
  [key: string]: unknown;
}

interface OpenAIStreamChoice {
  delta?: OpenAIStreamDelta;
  finish_reason?: string | null;
  message?: Record<string, unknown>;
  index?: number;
  [key: string]: unknown;
}

interface AnthropicContentBlock {
  type?: string;
  id?: string;
  name?: string;
  text?: unknown;
  thinking?: string;
  signature?: string;
  input?: unknown;
  [key: string]: unknown;
}

interface AnthropicToolBlock {
  id?: string;
  name?: string;
  argsBuffer: string;
  type?: string;
  reasoningBlock?: AnthropicContentBlock;
}

interface AnthropicAggregateBlock {
  type?: string;
  id?: string;
  name?: string;
  text?: unknown;
  thinking?: string;
  signature?: string;
  input?: unknown;
  [key: string]: unknown;
}

interface AnthropicSseMessage {
  id?: string;
  model?: string;
  usage?: TokenUsageRecord;
  [key: string]: unknown;
}

interface SseDelta {
  type?: string;
  text?: string;
  thinking?: string;
  signature?: string;
  partial_json?: string;
  stop_reason?: string;
  content?: string;
  reasoning?: string;
  reasoning_content?: string;
  reasoning_details?: ReasoningDetail[];
  tool_calls?: OpenAIStreamToolCall[];
  [key: string]: unknown;
}

interface SseEvent {
  type: string;
  index: number;
  error?: unknown;
  message?: AnthropicSseMessage;
  content_block?: AnthropicContentBlock;
  delta?: SseDelta;
  usage?: TokenUsageRecord;
  choices?: OpenAIStreamChoice[];
  id?: string;
  model?: string;
  response?: ResponsesEventResponse;
  status?: string;
  item?: ResponsesItem;
  item_id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  [key: string]: unknown;
}

interface ParsedAssistantMessage {
  content?: string;
  reasoning?: string;
  reasoningKind?: string;
  providerReasoning?: unknown;
  tool_calls?: StreamToolCall[];
  [key: string]: unknown;
}

interface ParsedChoice {
  message?: ParsedAssistantMessage;
  finish_reason?: string;
  [key: string]: unknown;
}

interface ParsedLLMResponse {
  choices?: ParsedChoice[];
  usage?: TokenUsageRecord;
  [key: string]: unknown;
}

interface LLMProvidersModule {
  parseLLMResponse(data: unknown, transport: string): ParsedLLMResponse;
}

interface StreamInfo {
  label?: string;
  model?: string;
  durationMs?: number;
  requiresCompleted?: boolean;
  [key: string]: unknown;
}

interface SSEStreamResult {
  content: string;
  finishReason: string | null;
  reasoning?: string;
  reasoningKind?: string;
  providerReasoning?: unknown;
  toolCalls?: StreamToolCall[];
  usage?: TokenUsageRecord | null | undefined;
  error?: string;
  kind?: string;
  status?: number;
  code?: string;
  reason?: string;
  retryable?: boolean;
  ok?: boolean;
  [key: string]: unknown;
}

interface ReadResult {
  done: boolean;
  value?: Uint8Array | undefined;
  timedOut: boolean;
}

const { ts, maskUrl, lastUserSnippet, bodyMeta } = require('./req-log') as ReqLogModule;
const TokenUsage = require('../shared/token-usage') as TokenUsageModule;
const ReasoningData = require('../shared/reasoning') as ReasoningDataModule;
const { providerFailure } = require('./services/provider-failure') as ProviderFailureModule;

// ---- Constants ----
const DEFAULT_MAX_RETRIES = 10;
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 32000;
const MAX_529_RETRIES = 3;
const MAX_PAYMENT_RETRIES = 3;
const DEFAULT_TIMEOUT_MS = 300000; // 5 min
const JITTER_RATIO = 0.25;

// 全局活跃请求控制器集合：停止按钮可一次性 abort 所有正在进行的 LLM 请求
const _activeControllers = new Set<RetryController>();

// SDK transports share the same Stop / session cancellation registry as HTTP.
function registerExternalRequest(
  controller: RetryController,
  options: { requestId?: string | null; sessionKey?: string | null } = {},
): () => boolean {
  controller._requestId = options.requestId || null;
  controller._sessionKey = options.sessionKey || null;
  _activeControllers.add(controller);
  return () => _activeControllers.delete(controller);
}

// Error kinds: 'rate_limit' | 'overloaded' | 'server' | 'payment' | 'timeout' | 'network' | 'auth' | 'client' | 'unknown'

class LLMError extends Error {
  declare status?: number;
  declare retryAfter?: string | null;
  declare kind?: string;
  declare headers?: unknown;
  constructor(message: string, { status, retryAfter, kind, headers }: LLMErrorOptions = {}) {
    super(message);
    this.name = 'LLMError';
    this.status = status;
    this.retryAfter = retryAfter;
    this.kind = kind;
    this.headers = headers;
  }
}

/**
 * Compute retry delay using exponential backoff with jitter.
 * Honors Retry-After header (in seconds) when present.
 */
function getRetryDelay(
  attempt: number,
  retryAfterHeader?: string | null,
  maxDelayMs = MAX_DELAY_MS,
): number {
  if (retryAfterHeader) {
    const seconds = parseInt(retryAfterHeader, 10);
    if (!isNaN(seconds) && seconds > 0) {
      // Allow Retry-After to exceed maxDelay (server explicitly told us to wait).
      return Math.min(seconds * 1000, maxDelayMs * 8);
    }
  }
  const baseDelay = Math.min(BASE_DELAY_MS * 2 ** (attempt - 1), maxDelayMs);
  const jitter = Math.random() * JITTER_RATIO * baseDelay;
  return baseDelay + jitter;
}

function classifyHttpResponse(resp: Response): HttpResponseClassification {
  const status = resp.status;
  const retryAfter = resp.headers.get('retry-after') || resp.headers.get('Retry-After');
  if (status === 429) return { kind: 'rate_limit', retryAfter, retry: true };
  if (status === 529) return { kind: 'overloaded', retryAfter, retry: true };
  if (status === 402) return { kind: 'payment', retryAfter, retry: true };
  if (status >= 500) return { kind: 'server', retryAfter, retry: true };
  if (status === 408 || status === 409 || status === 425)
    return { kind: 'timeout', retryAfter, retry: true };
  if (status === 401 || status === 403) return { kind: 'auth', retryAfter, retry: false };
  if (status >= 400) return { kind: 'client', retryAfter, retry: false };
  return { kind: 'ok', retryAfter, retry: false };
}

function classifyThrownError(err: unknown): ThrownErrorClassification {
  if (!err) return { kind: 'unknown', retry: false };
  const e = err as { code?: unknown; message?: unknown; name?: unknown };
  if (e.code === 'CIBYP_PRIVACY_UNAVAILABLE') return { kind: 'privacy', retry: false };
  const msg = String(e.message || err);
  const code = e.code;
  if (e.name === 'AbortError' || /timeout/i.test(msg)) return { kind: 'timeout', retry: true };
  if (
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNREFUSED' ||
    code === 'ETIMEDOUT' ||
    code === 'ENETUNREACH' ||
    code === 'EAI_AGAIN' ||
    code === 'UND_ERR_SOCKET' ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  ) {
    return { kind: 'network', retry: true };
  }
  if (e.name === 'TypeError' && /fetch|network/i.test(msg)) return { kind: 'network', retry: true };
  if (/fetch failed|network|socket hang up|getaddrinfo/i.test(msg))
    return { kind: 'network', retry: true };
  return { kind: 'unknown', retry: false };
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new Error('aborted'));
        },
        { once: true },
      );
    }
  });
}

/**
 * 当请求返回 404 时，说明用户配置的 API URL 路径可能不完整。
 * 基于原始 URL 生成候选端点列表（按常见 chat/completions 或 messages 路径补全）。
 * @param {string} originalUrl
 * @param {string} transport - 'openai' | 'anthropic'
 * @returns {string[]} 候选 URL 列表（含原始 URL，已去重）
 */
function buildEndpointCandidates(originalUrl: string, transport: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (u?: string | null) => {
    if (!u) return;
    let norm: string;
    try {
      norm = new URL(u).href;
    } catch {
      norm = u;
    }
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  };
  push(originalUrl);
  let url: URL;
  try {
    url = new URL(originalUrl);
  } catch {
    return out;
  }
  const origin = url.origin;
  const path = url.pathname.replace(/\/+$/, '');
  const suffixes =
    transport === 'anthropic'
      ? ['/v1/messages', '/messages']
      : ['/v1/chat/completions', '/chat/completions'];
  // 直接在 origin 后拼接常见路径
  for (const s of suffixes) push(origin + s);
  // 用户可能填写了基础路径前缀（如 /api、/proxy），在其后补全；重复项由 seen 去重
  if (path && !suffixes.includes(path)) {
    for (const s of suffixes) push(origin + path + s);
  }
  return out;
}

/**
 * Perform a fetch to the LLM API with retry/backoff/timeout/fallback.
 * Returns { ok: true, response } on success — caller consumes response.json() or response.body.
 * Returns { ok: false, error, kind, status } on terminal failure.
 *
 * @param {object} cfg
 * @param {string} cfg.apiUrl
 * @param {string} cfg.apiKey
 * @param {object} cfg.body - request body (will be cloned per attempt; .model may be swapped)
 * @param {object} [cfg.options]
 * @param {number} [cfg.options.maxRetries]
 * @param {number} [cfg.options.timeoutMs]
 * @param {string|null} [cfg.options.fallbackModel] - model to switch to after MAX_529_RETRIES consecutive 529s
 * @param {string|null} [cfg.options.requestId]
 * @param {function} [cfg.onRetry] - callback({ attempt, status, kind, delayMs, requestId, error, reason })
 */
async function fetchLLMWithRetry(cfg: FetchLLMConfig): Promise<FetchLLMResult> {
  const apiUrl = cfg.apiUrl;
  const apiKey = cfg.apiKey;
  // Optional custom headers from provider config (e.g. Anthropic uses x-api-key + anthropic-version).
  // When provided, these REPLACE the default Authorization header.
  const customHeaders = cfg.headers && typeof cfg.headers === 'object' ? cfg.headers : null;
  // 推断传输协议（用于 404 端点探索时选择正确的路径后缀）
  const transport =
    cfg.transport ||
    (customHeaders && (customHeaders['x-api-key'] || customHeaders['anthropic-version'])
      ? 'anthropic'
      : 'openai');
  // 404 端点探索：用户可能配置了不完整的 API URL，预生成候选端点
  const endpointCandidates = cfg.strictResponses
    ? [apiUrl]
    : buildEndpointCandidates(apiUrl, transport);
  let endpointIdx = 0;
  let currentEndpoint = endpointCandidates[0] || apiUrl;
  const opts = cfg.options || {};
  const maxRetries = opts.maxRetries && opts.maxRetries > 0 ? opts.maxRetries : DEFAULT_MAX_RETRIES;
  // 0 / negative / non-number → fall back to default. Previously `??` accepted 0
  // and caused setTimeout(abort, 0) → "This operation was aborted" on every call.
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : DEFAULT_TIMEOUT_MS;
  const fallbackModel = opts.fallbackModel || null;
  const requestId = opts.requestId || null;
  const onRetry = typeof cfg.onRetry === 'function' ? cfg.onRetry : () => {};
  const label = cfg.label || 'LLM';

  let lastError: LLMError | null = null;
  let consecutive529 = 0;
  let consecutivePayment = 0;
  let currentModel = cfg.body.model;
  let usingFallback = false;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    if (opts.signal?.aborted)
      return {
        ok: false,
        error: 'Request stopped: account changed or signed out',
        kind: 'aborted',
      };
    const controller: RetryController = new AbortController();
    controller._requestId = requestId || null;
    controller._sessionKey = opts.sessionKey || null;
    _activeControllers.add(controller);
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const startedAt = Date.now();
    // 请求日志：所有 LLM 调用（chat/chatStream/summarize/子代理/游戏/DS 插件）都会经过这里
    if (attempt === 1) {
      const meta = bodyMeta(cfg.body);
      console.log(
        `[${label} ${ts()}] → POST ${maskUrl(currentEndpoint)} model=${currentModel} msgs=${meta.msgs} tools=${meta.tools} stream=${meta.stream} max=${meta.max == null ? '-' : meta.max} retries=${maxRetries} timeout=${Math.round(timeoutMs / 1000)}s msg="${lastUserSnippet(cfg.body?.messages)}"`,
      );
    } else {
      console.log(
        `[${label} ${ts()}] ↻ attempt ${attempt}/${maxRetries} model=${currentModel} endpoint=${maskUrl(currentEndpoint)}`,
      );
    }
    let success = false;
    try {
      const reqBody = { ...cfg.body, model: currentModel };
      const headers = customHeaders
        ? { ...customHeaders, 'Content-Type': 'application/json' }
        : { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
      const resp = await fetch(currentEndpoint, {
        method: 'POST',
        headers: headers as HeadersInit,
        body: JSON.stringify(reqBody),
        signal: opts.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller.signal,
      });
      clearTimeout(timer);
      const dur = Date.now() - startedAt;

      const cls = classifyHttpResponse(resp);
      // Read an HTTP failure once, retaining plain-text gateway diagnostics.
      // A policy refusal remains terminal even if a gateway labels it 429/5xx.
      const failureText = resp.ok ? '' : await resp.text().catch(() => '');
      const failure = resp.ok
        ? null
        : providerFailure(failureText, { status: resp.status, kind: cls.kind });
      if (failure?.kind === 'provider-policy') {
        console.error(
          `[${label} ${ts()}] ✗ ${resp.status} (${dur}ms) model=${currentModel} kind=${failure.kind}: ${failure.error.slice(0, 300)}`,
        );
        return failure;
      }

      if (!cls.retry) {
        if (resp.ok) {
          // 成功返回：controller 保留在 _activeControllers 中（流式响应仍在读取时需可被 abort）
          // 调用方读取完流后应调用 releaseController() 释放
          success = true;
          console.log(
            `[${label} ${ts()}] ← ${resp.status} (${dur}ms) model=${currentModel} type=${String(resp.headers.get('content-type') || '').split(';')[0] || 'json'}`,
          );
          return {
            ok: true,
            response: augmentSSEResponse(resp, transport, cfg.strictResponses),
            controller,
            releaseController: () => _activeControllers.delete(controller),
          };
        }
        // 404 端点探索：用户可能配置了不完整的 API URL，依次尝试候选端点
        if (resp.status === 404 && endpointIdx + 1 < endpointCandidates.length) {
          endpointIdx++;
          currentEndpoint = endpointCandidates[endpointIdx];
          onRetry({
            attempt,
            status: 404,
            kind: 'client',
            delayMs: 0,
            requestId,
            reason: '探索端点: ' + currentEndpoint,
          });
          continue; // 尝试下一个候选端点
        }
        // Non-retryable client/auth error — read body for message.
        const errMsg = failure!.error;
        console.error(
          `[${label} ${ts()}] ✗ ${resp.status} (${dur}ms) model=${currentModel} kind=${cls.kind}: ${String(errMsg).slice(0, 300)}`,
        );
        return failure!;
      }

      // Retryable HTTP status.
      if (cls.kind === 'overloaded') {
        consecutive529++;
        // 已移除 529 自动降级模型：会话锁定后不自动切换（保护提示词缓存），仅退避重试
      } else if (cls.kind === 'payment') {
        // 402 计费不足：仅重试有限次数（用户可能中途充值/切换模型），超过上限则终止
        consecutivePayment++;
        if (consecutivePayment >= MAX_PAYMENT_RETRIES) {
          const errText = failureText;
          lastError = new LLMError(`HTTP ${resp.status}: ${errText.slice(0, 200)}`, {
            status: resp.status,
            retryAfter: cls.retryAfter,
            kind: cls.kind,
          });
          console.error(
            `[${label} ${ts()}] ✗ ${resp.status} (${dur}ms) model=${currentModel} kind=${cls.kind} (billing-insufficient retries exhausted): ${lastError.message.slice(0, 200)}`,
          );
          break;
        }
      } else {
        consecutive529 = 0;
        consecutivePayment = 0;
      }

      const errText = failureText;
      lastError = new LLMError(`HTTP ${resp.status}: ${errText.slice(0, 200)}`, {
        status: resp.status,
        retryAfter: cls.retryAfter,
        kind: cls.kind,
      });
      const delay = getRetryDelay(attempt, cls.retryAfter);
      console.warn(
        `[${label} ${ts()}] ↻ ${resp.status} (${dur}ms) model=${currentModel} kind=${cls.kind} → ${Math.round(delay / 1000)}s retry (${attempt}/${maxRetries}）: ${String(errText).replace(/\s+/g, ' ').slice(0, 200)}`,
      );
      onRetry({
        attempt,
        status: resp.status,
        kind: cls.kind,
        delayMs: delay,
        requestId,
        error: lastError.message,
      });
      await sleep(delay, controller.signal);
    } catch (err) {
      clearTimeout(timer);
      const dur = Date.now() - startedAt;
      // 用户主动停止（abortAllRequests 触发）— 不重试、不通知 UI 重试
      const e = err as { message?: string; name?: string; code?: unknown };
      if (controller._userAborted || opts.signal?.aborted) {
        lastError = new LLMError(e.message || String(err), { kind: 'aborted' });
        console.warn(`[${label} ${ts()}] ✗ cancelled (${dur}ms) model=${currentModel}`);
        break;
      }
      const cls = classifyThrownError(err);
      if (!cls.retry || attempt >= maxRetries) {
        lastError = new LLMError(e.message || String(err), { kind: cls.kind });
        console.error(
          `[${label} ${ts()}] ✗ ${e.name || 'Error'} (${dur}ms) model=${currentModel} kind=${cls.kind}: ${e.message}`,
        );
        break;
      }
      const delay = getRetryDelay(attempt, null);
      lastError = new LLMError(e.message || String(err), { kind: cls.kind });
      console.warn(
        `[${label} ${ts()}] ↻ ${e.name || 'Error'} (${dur}ms) model=${currentModel} kind=${cls.kind} → ${Math.round(delay / 1000)}s retry (${attempt}/${maxRetries}）: ${e.message}`,
      );
      onRetry({
        attempt,
        kind: cls.kind,
        delayMs: delay,
        requestId,
        error: e.message,
      });
      try {
        await sleep(delay, opts.signal || controller.signal);
      } catch {
        break; // aborted during sleep
      }
    } finally {
      // 成功返回路径保留 controller（流仍在读取，需可被 abort）；其他路径立即删除
      if (!success) _activeControllers.delete(controller);
    }
  }

  console.error(
    `[${label} ${ts()}] ✗ final failure model=${currentModel} kind=${lastError?.kind || 'unknown'}: ${lastError?.message || 'unknown error after retries'}`,
  );
  return {
    ok: false,
    error: lastError?.message || 'unknown error after retries',
    kind: lastError?.kind || 'unknown',
    status: lastError?.status,
  };
}

/**
 * 处理 OpenAI Responses API 的单个 SSE 事件（纯函数，便于单测）。
 * state 结构：{ fullContent, fullReasoning, toolCalls, finishReason, usage, responsesToolBuffer, finalizedToolIds, onChunk?, requestId? }
 * 事件类型：response.output_text.delta / response.reasoning_summary_text.delta /
 *          response.function_call_arguments.delta(.done) / response.output_item.added(.done) / response.completed
 * @param {object} state - 聚合状态（会被就地修改）
 * @param {object} parsed - 已解析的 SSE 事件 JSON
 */
function processResponsesEvent(state: ResponsesState, parsed: ResponsesEvent): void {
  const type = parsed && parsed.type;
  if (type === 'response.output_text.delta' && parsed.delta) {
    state.fullContent += parsed.delta;
    if (state.onChunk) state.onChunk({ content: parsed.delta, parsed, requestId: state.requestId });
  } else if (
    ['response.reasoning_summary_text.delta', 'response.reasoning_text.delta'].includes(
      type as string,
    ) &&
    parsed.delta
  ) {
    state.fullReasoning += parsed.delta;
    state.reasoningKind = type === 'response.reasoning_summary_text.delta' ? 'summary' : 'full';
    if (state.onChunk)
      state.onChunk({
        reasoning: parsed.delta,
        reasoningKind: state.reasoningKind,
        parsed,
        requestId: state.requestId,
      });
  } else if (type === 'response.output_item.done' && parsed.item?.type === 'reasoning') {
    const items = state.reasoningItems || (state.reasoningItems = []);
    const item = parsed.item;
    const index = item.id ? items.findIndex((entry) => entry.id === item.id) : -1;
    if (index >= 0) items[index] = item;
    else items.push(item);
  } else if (type === 'response.output_item.done' && parsed.item?.type === 'message') {
    if (!state.fullContent)
      state.fullContent = (parsed.item.content || [])
        .filter((part) => part.type === 'output_text')
        .map((part) => part.text || '')
        .join('');
  } else if (type === 'response.function_call_arguments.delta') {
    const id = parsed.item_id as string;
    if (!state.responsesToolBuffer[id])
      state.responsesToolBuffer[id] = { call_id: '', name: '', argsBuffer: '' };
    state.responsesToolBuffer[id].argsBuffer += parsed.delta || '';
  } else if (type === 'response.function_call_arguments.done') {
    const id = parsed.item_id as string;
    const entry =
      state.responsesToolBuffer[id] ||
      (state.responsesToolBuffer[id] = { call_id: '', name: '', argsBuffer: '' });
    if (!entry.call_id) entry.call_id = parsed.call_id || '';
    if (!entry.name) entry.name = parsed.name || '';
    if (parsed.arguments) entry.argsBuffer = parsed.arguments;
    finalizeResponsesToolCall(state, id);
  } else if (
    ['response.output_item.added', 'response.output_item.done'].includes(type as string) &&
    parsed.item?.type === 'function_call'
  ) {
    const item = parsed.item;
    const id = item.id as string;
    const entry =
      state.responsesToolBuffer[id] ||
      (state.responsesToolBuffer[id] = { call_id: '', name: '', argsBuffer: '' });
    if (!entry.call_id) entry.call_id = item.call_id || '';
    if (!entry.name) entry.name = item.name || '';
    // 部分实现直接带完整 arguments（无 delta 流），此时补全
    if (
      type === 'response.output_item.done' &&
      (typeof item.arguments === 'string' || entry.argsBuffer)
    ) {
      if (item.arguments) entry.argsBuffer = item.arguments;
      finalizeResponsesToolCall(state, id);
    }
  } else if (type === 'response.completed') {
    const resp = parsed.response || {};
    const completedItems = (resp.output || []).filter((item) => item?.type === 'reasoning');
    if (completedItems.length) state.reasoningItems = completedItems;
    if (!state.fullContent)
      state.fullContent = (resp.output || [])
        .filter((item) => item?.type === 'message')
        .flatMap((item) => item.content || [])
        .filter((part) => part.type === 'output_text')
        .map((part) => part.text || '')
        .join('');
    for (const item of resp.output || []) {
      if (item.type !== 'function_call') continue;
      processResponsesEvent(state, { type: 'response.output_item.done', item });
      finalizeResponsesToolCall(state, item.id as string);
    }
    if (resp.status === 'incomplete') state.finishReason = 'length';
    else if (resp.status === 'failed') state.finishReason = 'error';
    else if (resp.status) state.finishReason = 'stop';
    const u = resp.usage || {};
    if (u.input_tokens !== undefined || u.output_tokens !== undefined) {
      state.usage = TokenUsage.normalize(u, 'responses');
    }
  }
}

function finalizeResponsesToolCall(state: ResponsesState, id: string): void {
  if (state.finalizedToolIds.has(id)) return;
  const entry = state.responsesToolBuffer[id];
  if (
    typeof entry?.name !== 'string' ||
    !entry.name.trim() ||
    typeof entry.call_id !== 'string' ||
    !entry.call_id.trim()
  )
    return;
  state.finalizedToolIds.add(id);
  state.toolCalls.push({
    id: entry.call_id,
    type: 'function',
    function: { name: entry.name || '', arguments: entry.argsBuffer || '{}' },
  });
  if (state.onChunk)
    state.onChunk({
      toolCallDelta: state.toolCalls[state.toolCalls.length - 1],
      parsed: { type: 'function_call_done' },
      requestId: state.requestId,
    });
}

/**
 * Parse an SSE-streamed LLM response. Returns { content, reasoning, toolCalls, finishReason, usage }.
 * Supports both OpenAI-format (choices/delta) and Anthropic-format (content_block_delta) SSE.
 * @param {ReadableStream} bodyStream
 * @param {function} [onChunk] - callback({ content?, reasoning?, toolCallDelta?, parsed?, requestId })
 * @param {string|null} [requestId]
 * @param {string} [transport='openai'] - 'openai' or 'anthropic'
 * @param {number} [streamTimeoutMs=120000] - max idle time between chunks before aborting
 */
async function consumeSSEStream(
  bodyStream: ReadableStream<Uint8Array>,
  onChunk: ChunkCallback | null | undefined,
  requestId: string | null | undefined,
  transport = 'openai',
  streamTimeoutMs = 120000,
  info: StreamInfo = {},
): Promise<SSEStreamResult> {
  const _logStart = info && info.label ? Date.now() : 0;
  const reader = bodyStream.getReader();
  const decoder = new TextDecoder();
  let fullContent = '';
  let fullReasoning = '';
  let reasoningKind = 'provider';
  let reasoningItems: ResponsesItem[] = [];
  const openaiReasoningItems = new Map<unknown, ReasoningDetail>();
  let toolCalls: StreamToolCall[] = [];
  let finishReason: string | null = null;
  let usage: TokenUsageRecord | null | undefined = null;
  let buffer = '';
  const anthropicToolBlocks: Record<number, AnthropicToolBlock> = {};
  const responsesToolBuffer: Record<string, ResponsesToolBufferEntry> = {};
  const finalizedToolIds = new Set<string>();
  let responseCompleted = false;
  let responseError: string | null = null;
  let responseFailure: ProviderFailure | null = null;
  let wireFormat: string | null = null;
  let eventCount = 0;

  async function readWithTimeout(): Promise<ReadResult> {
    return new Promise<ReadResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        reader.cancel('stream-idle-timeout').catch(() => {});
        resolve({ done: true, value: undefined, timedOut: true });
      }, streamTimeoutMs);
      reader.read().then(
        (r) => {
          clearTimeout(timer);
          resolve({ ...r, timedOut: false });
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }

  function processEvent(jsonStr: string): void {
    if (!jsonStr || jsonStr === '[DONE]') return;
    const parsed: SseEvent = JSON.parse(jsonStr);
    eventCount++;
    if (parsed.error || parsed.type === 'error') {
      responseFailure = providerFailure(parsed, { error: 'Provider returned an error' });
      responseError = responseFailure.error;
    }
    if (transport === 'anthropic') {
      processAnthropicEvent(parsed);
    } else if (transport === 'responses') {
      if (
        parsed.type === 'response.completed' &&
        (!parsed.response?.status || parsed.response.status === 'completed')
      )
        responseCompleted = true;
      if (['response.failed', 'response.incomplete', 'error'].includes(parsed.type)) {
        responseFailure = providerFailure(parsed, {
          error: parsed.response?.incomplete_details?.reason || 'Response did not complete',
        });
        responseError = responseFailure.error;
      }
      const state: ResponsesState = {
        fullContent,
        fullReasoning,
        toolCalls,
        finishReason,
        usage,
        responsesToolBuffer,
        finalizedToolIds,
        onChunk,
        requestId,
        reasoningItems,
        reasoningKind,
      };
      processResponsesEvent(state, parsed as unknown as ResponsesEvent);
      // processResponsesEvent 就地修改 state 的字符串字段（fullContent/fullReasoning/
      // finishReason/usage 均为值语义），必须回写到闭包变量；只有 toolCalls 数组、
      // responsesToolBuffer 对象与 finalizedToolIds Set 是引用共享。
      // 不回写会导致 finishReason 恒为 null → agentLoop 永远等不到 'stop' 而无限循环。
      fullContent = state.fullContent;
      fullReasoning = state.fullReasoning;
      reasoningItems = state.reasoningItems || [];
      reasoningKind = state.reasoningKind || reasoningKind;
      finishReason = state.finishReason as string | null;
      usage = state.usage;
    } else {
      processOpenAIEvent(parsed);
    }
  }

  function processOpenAIEvent(parsed: SseEvent): void {
    const choice = parsed.choices?.[0];
    const delta = choice?.delta;
    const readableDelta = ReasoningData.openai(delta || {});
    if (readableDelta.reasoning) {
      fullReasoning += readableDelta.reasoning;
      reasoningKind = readableDelta.reasoningKind;
      if (onChunk)
        onChunk({ reasoning: readableDelta.reasoning, reasoningKind, parsed, requestId });
    }
    for (const item of delta?.reasoning_details || []) {
      const key = item.index ?? item.id ?? item.type;
      const prior: ReasoningDetail = openaiReasoningItems.get(key) || {};
      const next: ReasoningDetail = { ...prior, ...item };
      for (const field of ['text', 'summary', 'data'])
        if (typeof item[field] === 'string')
          next[field] = ((prior[field] as string | undefined) || '') + item[field];
      openaiReasoningItems.set(key, next);
    }
    if (delta?.content) {
      fullContent += delta.content;
      if (onChunk) onChunk({ content: delta.content, parsed, requestId });
    }
    if (delta?.tool_calls) {
      for (const tc of delta.tool_calls) {
        if (tc.index !== undefined) {
          while (toolCalls.length <= tc.index) {
            toolCalls.push({ id: '', type: 'function', function: { name: '', arguments: '' } });
          }
          if (tc.id) toolCalls[tc.index].id = tc.id;
          if (tc.function?.name) toolCalls[tc.index].function.name = tc.function.name;
          if (tc.function?.arguments)
            toolCalls[tc.index].function.arguments += tc.function.arguments;
          if (onChunk) onChunk({ toolCallDelta: tc, parsed, requestId });
        }
      }
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (parsed.usage) usage = parsed.usage;
  }

  function processAnthropicEvent(parsed: SseEvent): void {
    const type = parsed.type;
    if (type === 'content_block_start') {
      const idx = parsed.index;
      const block = parsed.content_block || {};
      anthropicToolBlocks[idx] = {
        id: block.id,
        name: block.name,
        argsBuffer: '',
        type: block.type,
      };
      if (['thinking', 'redacted_thinking'].includes(block.type as string))
        anthropicToolBlocks[idx].reasoningBlock = { ...block };
      if (block.type === 'thinking' && block.thinking) {
        fullReasoning += block.thinking;
        if (onChunk) onChunk({ reasoning: block.thinking, reasoningKind: 'provider', requestId });
      }
      if (block.type === 'tool_use') {
        while (toolCalls.length <= idx) {
          toolCalls.push({ id: '', type: 'function', function: { name: '', arguments: '' } });
        }
        toolCalls[idx].id = block.id;
        toolCalls[idx].function.name = block.name;
      }
    } else if (type === 'content_block_delta') {
      const d = parsed.delta || {};
      if (d.type === 'text_delta' && d.text) {
        fullContent += d.text;
        if (onChunk) onChunk({ content: d.text, parsed, requestId });
      } else if (d.type === 'thinking_delta' && d.thinking) {
        const block = anthropicToolBlocks[parsed.index]?.reasoningBlock;
        if (block) block.thinking = (block.thinking || '') + d.thinking;
        fullReasoning += d.thinking;
        if (onChunk) onChunk({ reasoning: d.thinking, parsed, requestId });
      } else if (d.type === 'signature_delta' && d.signature) {
        const block = anthropicToolBlocks[parsed.index]?.reasoningBlock;
        if (block) block.signature = (block.signature || '') + d.signature;
      } else if (d.type === 'input_json_delta' && d.partial_json) {
        const idx = parsed.index;
        if (anthropicToolBlocks[idx]) {
          anthropicToolBlocks[idx].argsBuffer += d.partial_json;
        }
      }
    } else if (type === 'content_block_stop') {
      const idx = parsed.index;
      const block = anthropicToolBlocks[idx];
      if (block && block.type === 'tool_use' && toolCalls[idx]) {
        toolCalls[idx].function.arguments = block.argsBuffer || '{}';
        if (onChunk) onChunk({ toolCallDelta: toolCalls[idx], parsed, requestId });
      }
    } else if (type === 'message_delta') {
      if (parsed.delta?.stop_reason)
        finishReason = parsed.delta.stop_reason === 'end_turn' ? 'stop' : parsed.delta.stop_reason;
      if (parsed.usage) usage = { ...(usage || {}), ...parsed.usage };
    } else if (type === 'message_start') {
      if (parsed.message?.usage) usage = { ...parsed.message.usage };
    }
  }

  function processBlock(block: string): void {
    const payload = sseData(block);
    if (!payload || payload === '[DONE]') return;
    try {
      processEvent(payload);
    } catch (error) {
      responseError = 'Invalid provider event: ' + (error as { message: string }).message;
    }
  }
  const sepRe = /\r?\n\r?\n|\r\r/g;
  while (true) {
    const { done, value, timedOut } = await readWithTimeout();
    if (timedOut) {
      if (onChunk)
        onChunk({ reasoning: '', content: '', parsed: null, requestId, streamTimeout: true });
      responseError = 'Provider stream timed out';
      break;
    }
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    if (!wireFormat && buffer.trim())
      wireFormat = /^(?:\{|\[)/.test(buffer.trimStart()) ? 'json' : 'sse';
    if (wireFormat === 'json') continue;
    let pos = 0;
    sepRe.lastIndex = 0;
    let separator: RegExpExecArray | null;
    while ((separator = sepRe.exec(buffer))) {
      processBlock(buffer.slice(pos, separator.index));
      pos = separator.index + separator[0].length;
    }
    if (pos > 0) buffer = pos === buffer.length ? '' : buffer.slice(pos);
  }
  buffer += decoder.decode();
  if (wireFormat === 'json') {
    try {
      const raw: SseEvent = JSON.parse(buffer);
      if (raw.error)
        return { content: '', reasoning: '', finishReason: 'stop', ...providerFailure(raw) };
      if (info.requiresCompleted && raw.status !== 'completed')
        throw new Error('OpenAI response did not complete');
      if (responseError) throw new Error(responseError);
      const data = (require('./llm-providers') as LLMProvidersModule).parseLLMResponse(
        raw,
        transport,
      );
      const choice = data?.choices?.[0];
      if (!choice?.message) throw new Error('Provider returned no assistant response');
      const message = choice.message;
      if (onChunk)
        onChunk({
          content: message.content || '',
          reasoning: message.reasoning || '',
          reasoningKind: message.reasoningKind,
          parsed: raw,
          requestId,
        });
      return {
        content: message.content || '',
        reasoning: message.reasoning || '',
        reasoningKind: message.reasoningKind,
        providerReasoning: message.providerReasoning,
        toolCalls: message.tool_calls,
        finishReason: choice.finish_reason || (message.tool_calls?.length ? 'tool_calls' : 'stop'),
        usage: data.usage,
      };
    } catch (error) {
      return {
        content: '',
        reasoning: '',
        finishReason: 'stop',
        error: (error as { message: string }).message,
      };
    }
  }
  if (buffer.trim()) processBlock(buffer);
  if (!eventCount && !responseError) responseError = 'Provider returned no usable response events';
  // 兜底：某些网关正常关流却不发 response.completed（finishReason 仍为 null），
  // 此时按"有工具调用→tool_calls，否则→stop"收敛，绝不把 null 抛给 agentLoop。
  if (!finishReason) {
    finishReason = toolCalls.length ? 'tool_calls' : 'stop';
  }
  if (
    finishReason === 'stop' &&
    !fullContent &&
    !toolCalls.length &&
    Object.keys(responsesToolBuffer).length
  ) {
    // Let the agent recover once instead of silently ending an empty turn.
    finishReason = 'tool_calls';
  }
  usage = TokenUsage.normalize(usage, transport);
  if (info && info.label) {
    const u: TokenUsageRecord = usage || {};
    const inTok = u.prompt_tokens ?? u.input_tokens ?? 0;
    const outTok = u.completion_tokens ?? u.output_tokens ?? 0;
    const durMs =
      info.durationMs != null ? info.durationMs : _logStart ? Date.now() - _logStart : null;
    const dr = durMs != null ? ` (${durMs}ms)` : '';
    console.log(
      `[${info.label} ${ts()}] ✓ stream${dr} model=${info.model || ''} finish=${finishReason} content=${fullContent.length}chars reasoning=${fullReasoning.length}chars tools=${toolCalls.length} usage=in:${inTok}/out:${outTok}`,
    );
  }
  const normalizedReasoning =
    transport === 'responses'
      ? ReasoningData.responses(reasoningItems)
      : transport === 'anthropic'
        ? ReasoningData.anthropic(
            Object.values(anthropicToolBlocks)
              .map((b) => b.reasoningBlock)
              .filter(Boolean),
            info.model,
          )
        : {
            reasoning: fullReasoning,
            reasoningKind,
            ...(openaiReasoningItems.size
              ? {
                  providerReasoning: {
                    transport: 'openai',
                    items: [...openaiReasoningItems.values()],
                  },
                }
              : {}),
          };
  return {
    content: fullContent,
    ...(responseError || (info.requiresCompleted && !responseCompleted)
      ? {
          ...(responseFailure || {}),
          error: responseError || 'OpenAI stream ended before response.completed',
        }
      : {}),
    ...normalizedReasoning,
    reasoning: normalizedReasoning.reasoning || fullReasoning,
    reasoningKind: normalizedReasoning.reasoning
      ? normalizedReasoning.reasoningKind
      : reasoningKind,
    toolCalls: toolCalls.length ? toolCalls : undefined,
    finishReason,
    usage,
  };
}

/**
 * 瞬间中止所有正在进行的 LLM 请求（停止按钮调用）
 * 返回被中止的请求数量
 * 标记 _userAborted 让 fetchLLMWithRetry 知道这是用户主动停止而非超时
 */
function abortAllRequests(): number {
  const count = _activeControllers.size;
  for (const c of _activeControllers) {
    try {
      c._userAborted = true;
      c.abort();
    } catch {
      /* ignore */
    }
  }
  _activeControllers.clear();
  return count;
}

/**
 * 定向中止一个会话的 LLM 请求。
 * @param {{sessionKey?: string, requestId?: string}} filter
 * @returns {number}
 */
function abortRequests(
  filter: { sessionKey?: string | null; requestId?: string | null } = {},
): number {
  const sessionKey = filter.sessionKey || null;
  const requestId = filter.requestId || null;
  let count = 0;
  for (const c of _activeControllers) {
    if (sessionKey && c._sessionKey !== sessionKey) continue;
    if (requestId && c._requestId !== requestId) continue;
    try {
      c._userAborted = true;
      c.abort();
    } catch {
      /* ignore */
    }
    _activeControllers.delete(c);
    count++;
  }
  return count;
}

// ---- SSE → JSON 聚合 ----
// 匿名 Zen 免费池会强制流式（见 llm-providers.js），非流式调用方拿到的响应是 SSE。
// augmentSSEResponse 给 Response 挂一个惰性 json()：只在调用 .json() 时读取并聚合，
// 流式调用方照常使用 .body，不受影响。
function aggregateSSEToJSON(
  text: string,
  transport = 'openai',
  requiresCompleted = false,
): Record<string, unknown> {
  const events: SseEvent[] = [];
  for (const block of String(text || '').split(/\r?\n\r?\n|\r\r/)) {
    const payload = sseData(block);
    if (!payload || payload === '[DONE]') continue;
    try {
      events.push(JSON.parse(payload));
    } catch (error) {
      return {
        error: { message: 'Invalid provider event: ' + (error as { message: string }).message },
      };
    }
  }
  if (!events.length) return { error: { message: 'Provider returned no usable response events' } };
  const explicitError = events.find((event) => event.error || event.type === 'error');
  if (explicitError)
    return {
      error: {
        ...(typeof explicitError.error === 'object'
          ? (explicitError.error as Record<string, unknown>)
          : {}),
        message: providerFailure(explicitError).error,
      },
    };

  if (transport === 'responses') {
    const failed = events.find((ev) =>
      ['response.failed', 'response.incomplete', 'error'].includes(ev.type),
    );
    if (failed)
      return {
        error: {
          ...((failed.response?.error || {}) as Record<string, unknown>),
          message: providerFailure(failed, { error: 'OpenAI response did not complete' }).error,
        },
      };
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i];
      if (ev && ev.type === 'response.completed' && ev.response) {
        if (requiresCompleted && ev.response.status && ev.response.status !== 'completed')
          return { error: { message: 'OpenAI response did not complete' } };
        return ev.response;
      }
    }
    if (requiresCompleted)
      return { error: { message: 'OpenAI stream ended before response.completed' } };
    const state: ResponsesState = {
      fullContent: '',
      fullReasoning: '',
      reasoningKind: 'provider',
      reasoningItems: [],
      toolCalls: [],
      responsesToolBuffer: {},
      finalizedToolIds: new Set(),
    };
    let usage: TokenUsageRecord | null = null;
    let model: string | null = null;
    for (const ev of events) {
      processResponsesEvent(state, ev as unknown as ResponsesEvent);
      if (ev && ev.response && ev.response.usage) usage = ev.response.usage;
      if (ev && ev.response && ev.response.model) model = ev.response.model;
    }
    const output: ResponsesItem[] = [...state.reasoningItems];
    if (!output.length && state.fullReasoning)
      output.push({
        type: 'reasoning',
        ...(state.reasoningKind === 'summary'
          ? { summary: [{ type: 'summary_text', text: state.fullReasoning }] }
          : { content: [{ type: 'reasoning_text', text: state.fullReasoning }] }),
      });
    if (state.fullContent)
      output.push({
        type: 'message',
        role: 'assistant',
        content: [{ type: 'output_text', text: state.fullContent }],
      });
    output.push(
      ...state.toolCalls.map((tool) => ({
        type: 'function_call',
        call_id: tool.id,
        name: tool.function.name,
        arguments: tool.function.arguments,
      })),
    );
    return {
      id: 'sse_aggregated',
      object: 'response',
      status: 'completed',
      model,
      output,
      usage: usage || {},
    };
  }

  if (transport === 'anthropic') {
    let id: string | null = null;
    let model: string | null = null;
    let usage: TokenUsageRecord | null = null;
    let stopReason: string | null = null;
    let text = '';
    const blocks: AnthropicAggregateBlock[] = [];
    for (const ev of events) {
      if (!ev || typeof ev.type !== 'string') continue;
      if (ev.type === 'message_start' && ev.message) {
        id = ev.message.id || id;
        model = ev.message.model || model;
        usage = ev.message.usage || usage;
      } else if (ev.type === 'content_block_start' && ev.content_block) {
        blocks[ev.index] =
          ev.content_block.type === 'tool_use'
            ? { ...ev.content_block, input: '' }
            : { ...ev.content_block };
        if (ev.content_block.type === 'text') text += ev.content_block.text || '';
      } else if (ev.type === 'content_block_delta' && ev.delta) {
        if (ev.delta.type === 'text_delta') text += ev.delta.text || '';
        else if (ev.delta.type === 'thinking_delta' && blocks[ev.index])
          blocks[ev.index].thinking = (blocks[ev.index].thinking || '') + (ev.delta.thinking || '');
        else if (ev.delta.type === 'signature_delta' && blocks[ev.index])
          blocks[ev.index].signature =
            (blocks[ev.index].signature || '') + (ev.delta.signature || '');
        else if (ev.delta.type === 'input_json_delta') {
          if (!blocks[ev.index])
            blocks[ev.index] = { type: 'tool_use', id: '', name: '', input: '' };
          (blocks[ev.index] as { input: string }).input += ev.delta.partial_json || '';
        }
      } else if (ev.type === 'message_delta') {
        stopReason = (ev.delta && ev.delta.stop_reason) || stopReason;
        if (ev.usage)
          usage = {
            ...(usage || {}),
            output_tokens:
              ev.usage.output_tokens ?? ((usage || {}) as TokenUsageRecord).output_tokens,
          };
      }
    }
    const content: Array<Record<string, unknown>> = [];
    if (text) content.push({ type: 'text', text });
    for (const b of blocks) {
      if (!b) continue;
      if (['thinking', 'redacted_thinking'].includes(b.type as string)) {
        content.push(b);
        continue;
      }
      if (b.type !== 'tool_use') continue;
      let input: unknown = {};
      try {
        input = JSON.parse((b.input || '{}') as string);
      } catch (_) {
        /* keep empty */
      }
      content.push({ type: 'tool_use', id: b.id, name: b.name, input });
    }
    return {
      id,
      type: 'message',
      role: 'assistant',
      model,
      content,
      stop_reason: stopReason || 'end_turn',
      usage: usage || { input_tokens: 0, output_tokens: 0 },
    };
  }

  // OpenAI chat.completion 流（默认）
  let id: string | null = null;
  let model: string | null = null;
  let usage: TokenUsageRecord | null = null;
  let finishReason: string | null = null;
  let content = '';
  let reasoning = '';
  const reasoningDetails = new Map<unknown, ReasoningDetail>();
  const toolAcc = new Map<number, StreamToolCall>();
  for (const ev of events) {
    if (!ev || typeof ev !== 'object') continue;
    if (ev.id) id = ev.id;
    if (ev.model) model = ev.model;
    if (ev.usage) usage = ev.usage;
    const choice = Array.isArray(ev.choices) ? ev.choices[0] : null;
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const d = choice.delta || {};
    if (typeof d.content === 'string') content += d.content;
    if (typeof d.reasoning === 'string') reasoning += d.reasoning;
    else if (typeof d.reasoning_content === 'string') reasoning += d.reasoning_content;
    for (const item of d.reasoning_details || []) {
      const key = item.index ?? item.id ?? item.type;
      const prior: ReasoningDetail = reasoningDetails.get(key) || {};
      const next: ReasoningDetail = { ...prior, ...item };
      for (const field of ['text', 'summary', 'data'])
        if (typeof item[field] === 'string')
          next[field] = ((prior[field] as string | undefined) || '') + item[field];
      reasoningDetails.set(key, next);
    }
    for (const tc of d.tool_calls || []) {
      const idx = tc.index ?? 0;
      const cur: StreamToolCall = toolAcc.get(idx) || {
        id: '',
        type: 'function',
        function: { name: '', arguments: '' },
      };
      if (tc.id) cur.id = tc.id;
      if (tc.function && tc.function.name) cur.function.name = tc.function.name;
      if (tc.function && tc.function.arguments) cur.function.arguments += tc.function.arguments;
      toolAcc.set(idx, cur);
    }
  }
  const toolCalls = toolAcc.size
    ? [...toolAcc.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v)
    : undefined;
  const message: Record<string, unknown> = { role: 'assistant', content };
  if (reasoning) message.reasoning = reasoning;
  if (reasoningDetails.size) message.reasoning_details = [...reasoningDetails.values()];
  if (toolCalls) message.tool_calls = toolCalls;
  return {
    id: id || 'sse_aggregated',
    object: 'chat.completion',
    model,
    choices: [{ index: 0, message, finish_reason: finishReason || 'stop' }],
    usage: usage || {},
  };
}

function augmentSSEResponse(
  resp: Response,
  transport: string,
  requiresCompleted = false,
): Response {
  try {
    if (typeof resp?.text !== 'function') return resp;
    let cached: Promise<unknown> | null = null;
    Object.defineProperty(resp, 'json', {
      configurable: true,
      value: () => {
        // Some gateways lose Content-Type. Inspect the actual body, and share
        // one read between callers without consuming streaming callers' .body.
        if (!cached)
          cached = resp.text().then((text) => {
            if (/^(?:event:|data:|:)/.test(text.trimStart()))
              return aggregateSSEToJSON(text, transport, requiresCompleted);
            const data = JSON.parse(text);
            if (requiresCompleted && !data.error && data.status !== 'completed')
              return { error: { message: 'OpenAI response did not complete' } };
            return data;
          });
        return cached;
      },
    });
  } catch (_) {
    /* 保持原始 Response */
  }
  return resp;
}

function sseData(block: string): string {
  return String(block)
    .split(/\r\n|\n|\r/)
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).replace(/^ /, ''))
    .join('\n')
    .trim();
}

export {
  registerExternalRequest,
  LLMError,
  fetchLLMWithRetry,
  consumeSSEStream,
  processResponsesEvent,
  aggregateSSEToJSON,
  augmentSSEResponse,
  getRetryDelay,
  classifyHttpResponse,
  classifyThrownError,
  abortAllRequests,
  abortRequests,
  DEFAULT_MAX_RETRIES,
  BASE_DELAY_MS,
  MAX_DELAY_MS,
  MAX_529_RETRIES,
  MAX_PAYMENT_RETRIES,
  DEFAULT_TIMEOUT_MS,
};
