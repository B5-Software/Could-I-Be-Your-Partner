/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * 决策模型服务（System One / Decisions API）：
 *   - 默认采用标准自定义 System One 兼容接口，不内置 OpenCode 默认地址或专有请求头
 *   - 完整支持最新 System One 规范：noul / choice / score / box、assets、
 *     TypeSafe-Danger-Zone-Images / Long-Context、自定义鉴权头与前缀、自定义请求头与额外参数
 *   - 低置信一律返回 null，调用方回退原有 LLM / 启发式逻辑（绝不阻塞主流程）
 *   - LRU 缓存 + 重试策略 + 每日调用上限 + 用量记账（settings.decision.usage）
 */

'use strict';

import * as crypto from 'node:crypto';

interface DecisionCapabilities {
  noul: boolean;
  choice: boolean;
  score: boolean;
  box: boolean;
  [key: string]: boolean;
}

interface DecisionUsages {
  modelRouting: boolean;
  reasoningRouting: boolean;
  toolSelection: boolean;
  commandGuard: boolean;
  gameDecisions: boolean;
  llmTool: boolean;
  emailIntent: boolean;
  contextRetention: boolean;
  [key: string]: boolean;
}

interface DecisionUsage {
  date: string;
  calls: number;
}

interface CustomHeader {
  name: string;
  value: string;
  enabled?: boolean;
}

interface DecisionSettings {
  enabled: boolean;
  provider: string;
  apiUrl: string;
  apiKey: string;
  authHeader: string;
  authPrefix: string;
  model: string;
  modelsUrl: string;
  capabilities: DecisionCapabilities;
  allowImages: boolean;
  allowLongContext: boolean;
  confidenceThreshold: number;
  guardThreshold: number;
  timeoutMs: number;
  maxRetries: number;
  dailyMaxCalls: number;
  cache: boolean;
  customHeaders: CustomHeader[];
  extraBody: Record<string, unknown>;
  usages: DecisionUsages;
  usage: DecisionUsage;
}

interface RawDecisionSettings {
  enabled?: unknown;
  provider?: unknown;
  apiUrl?: unknown;
  apiKey?: unknown;
  authHeader?: unknown;
  authPrefix?: unknown;
  model?: unknown;
  modelsUrl?: unknown;
  capabilities?: {
    noul?: unknown;
    choice?: unknown;
    score?: unknown;
    box?: unknown;
    [key: string]: unknown;
  } | null;
  allowImages?: unknown;
  allowLongContext?: unknown;
  confidenceThreshold?: unknown;
  guardThreshold?: unknown;
  timeoutMs?: unknown;
  maxRetries?: unknown;
  dailyMaxCalls?: unknown;
  cache?: unknown;
  customHeaders?: unknown;
  extraBody?: unknown;
  usages?: unknown;
  usage?: unknown;
  [key: string]: unknown;
}

interface DecisionUsageLike {
  date?: unknown;
  calls?: unknown;
  [key: string]: unknown;
}

interface DecisionEntryLike {
  usage?: DecisionUsageLike;
  [key: string]: unknown;
}

interface DecisionSettingsHost {
  decision?: unknown;
  [key: string]: unknown;
}

interface DecisionAnswerRecord {
  type?: unknown;
  choice?: unknown;
  confidence?: unknown;
  score?: unknown;
  noul?: unknown;
  probabilities?: Record<string, unknown>;
  box?: Record<string, unknown>;
  legend?: unknown;
  top?: unknown;
  left?: unknown;
  bottom?: unknown;
  right?: unknown;
  [key: string]: unknown;
}

type AnswersMap = Record<string, DecisionAnswerRecord>;

interface DecisionQuestion {
  type?: string;
  instructions?: string;
  criteria?: unknown;
  [key: string]: unknown;
}

type QuestionMap = Record<string, DecisionQuestion>;

interface DecisionResponseUsage {
  input_tokens?: string | number | null;
  output_tokens?: string | number | null;
  [key: string]: unknown;
}

interface DecisionResponseData {
  answers?: unknown;
  usage?: DecisionResponseUsage | null;
  error?: { message?: unknown };
  message?: unknown;
  [key: string]: unknown;
}

interface SystemOneProviderPreset {
  url: string;
  modelsUrl: string;
  model: string;
  keyRequired: boolean;
}

interface SystemOneConnection {
  url: string;
  model: string;
  modelsUrl: string;
}

interface SystemOneProtocolModule {
  PROVIDERS: Record<string, SystemOneProviderPreset>;
  TYPES: string[];
  resolveConnection(cfg: DecisionSettings, opts?: { discovery?: boolean }): SystemOneConnection;
  validateQuestions(
    state: unknown,
    questions: unknown,
    capabilities: DecisionCapabilities,
    assets: unknown,
  ): void;
  unwrapResponse(data: unknown): DecisionResponseData;
  validateAnswers(data: unknown, questions: unknown): unknown;
  parseModels(data: unknown, provider: string): unknown[];
}

interface ReqLogModule {
  ts(): string;
  maskUrl(url: unknown): string;
}

interface DecisionServiceOptions {
  getSettings?: () => DecisionSettingsHost;
  persistSettings?: () => void;
  getDayKey?: () => string;
  fetchImpl?: typeof fetch;
}

interface CallOptions {
  assets?: unknown;
  usage?: string;
  [key: string]: unknown;
}

interface QuestionOptions extends CallOptions {
  key?: string;
  threshold?: number;
  criteria?: unknown;
}

interface UsageGateOk {
  ok: true;
  usage: DecisionUsage;
}

interface UsageGateFail {
  ok: false;
  error: string;
}

type UsageGateResult = UsageGateOk | UsageGateFail;

interface DecisionCallOk {
  ok: true;
  answers: AnswersMap;
  usage: unknown;
  cached?: boolean;
}

interface DecisionCallFail {
  ok: false;
  error: string;
}

type DecisionCallResult = DecisionCallOk | DecisionCallFail;

interface CacheKeyConfig extends DecisionSettings {
  url: string;
}

const { ts, maskUrl } = require('./req-log') as ReqLogModule;
const {
  PROVIDERS,
  TYPES,
  resolveConnection,
  validateQuestions,
  unwrapResponse,
  validateAnswers,
  parseModels,
} = require('./services/system-one-protocol') as SystemOneProtocolModule;

const FORBIDDEN_HEADER_NAMES = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'proxy-authorization',
]);
const RESERVED_BODY_KEYS = new Set([
  'state',
  'questions',
  'assets',
  '__proto__',
  'constructor',
  'prototype',
]);

/** 把 answers 压成一行摘要（choice/score/noul/box） */
function summarizeAnswers(answers: unknown): string {
  const parts: string[] = [];
  const record = (answers || {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(record)) {
    if (!v || typeof v !== 'object') {
      parts.push(`${k}=?`);
      continue;
    }
    const item = v as DecisionAnswerRecord;
    if (item.type === 'choice') {
      const choice = item.choice as string;
      const probabilities = item.probabilities as Record<string, unknown> | null | undefined;
      parts.push(
        `${k}=${item.choice}(${Number(probabilities?.[choice] ?? 0).toFixed(2)},c=${Number(item.confidence ?? 0).toFixed(2)})`,
      );
    } else if (item.type === 'score')
      parts.push(
        `${k}=${Number(item.score).toFixed(2)}(c=${Number(item.confidence ?? 0).toFixed(2)})`,
      );
    else if (item.type === 'noul') parts.push(`${k}=${Number(item.noul).toFixed(3)}`);
    else if (item.type === 'box') {
      const b = (item.box || item) as Record<string, unknown>;
      parts.push(
        `${k}=box(${Number(b.left ?? 0).toFixed(2)},${Number(b.top ?? 0).toFixed(2)},${Number(b.right ?? 0).toFixed(2)},${Number(b.bottom ?? 0).toFixed(2)},c=${Number(item.confidence ?? 0).toFixed(2)})`,
      );
    } else parts.push(`${k}=?`);
  }
  return parts.join(' ');
}

const TYPESAFE_URL = 'https://api.typesafe.ai/v1/systemone';
const DEFAULT_MODEL: Record<string, string> = Object.fromEntries(
  Object.entries(PROVIDERS).map(([key, value]): [string, string] => [key, value.model]),
);
const CACHE_MAX = 500;

/** 默认配置（写入 settings.decision） */
const DEFAULT_DECISION_SETTINGS: DecisionSettings = {
  enabled: false,
  provider: 'compatible', // 默认自定义 / 标准 System One 兼容接口（不内置 OpenCode 默认）
  apiUrl: '', // 完整决策接口地址（如 /v1/systemone 或 /api/alpha/decisions）
  apiKey: '', // 可选 API Key
  authHeader: 'Authorization', // 自定义鉴权请求头名称（默认 Authorization）
  authPrefix: 'Bearer', // 鉴权前缀（默认 Bearer；留空表示直接传原始 Key）
  model: '', // 决策模型 ID（如 jev-latest / typesafe/jev-1.14）
  modelsUrl: '', // 可选模型列表 GET 地址
  capabilities: { noul: true, choice: true, score: true, box: false },
  allowImages: false, // TypeSafe-Danger-Zone-Images: true
  allowLongContext: false, // TypeSafe-Danger-Zone-Long-Context: true
  confidenceThreshold: 0.5, // choice/score/box 置信阈值；低于则返回 null
  guardThreshold: 0.85, // noul 高置信阈值（危险判断等保守场景）
  timeoutMs: 8000,
  maxRetries: 0, // 0..5：仅在 429/5xx/网络瞬断时重试
  dailyMaxCalls: 0, // 0 = 不限
  cache: true,
  customHeaders: [], // Array<{ name: string, value: string, enabled?: boolean }>
  extraBody: {}, // 附加请求体顶层自定义参数（不覆盖 state/questions/assets）
  usages: {
    modelRouting: true, // 会话创建时选择模型（模型池策略=System One）
    reasoningRouting: true, // 会话创建时选择 Reasoning Effort（策略=System One）
    toolSelection: true, // 工具自动选择
    commandGuard: true, // 危险命令护栏
    gameDecisions: true, // 游戏决策（猜人物/卧底/三国杀/成语/飞花令）
    llmTool: true, // LLM 主动调用（decisionModel 工具）
    emailIntent: false, // 邮件/热消息意图分类
    contextRetention: false, // 上下文保留打分
  },
  usage: { date: '', calls: 0 },
};

function todayStamp(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function sanitizeHeaderName(name: unknown): string {
  const cleaned = String(name || '').trim();
  if (!cleaned || /[\r\n:\s]/.test(cleaned)) return '';
  if (!/^[A-Za-z0-9-]+$/.test(cleaned)) return '';
  if (FORBIDDEN_HEADER_NAMES.has(cleaned.toLowerCase())) return '';
  return cleaned;
}

function normalizeCustomHeaders(list: unknown): CustomHeader[] {
  if (!Array.isArray(list)) return [];
  const out: CustomHeader[] = [];
  for (const item of list as unknown[]) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    const name = sanitizeHeaderName(entry.name);
    if (!name) continue;
    const value = String(entry.value ?? '')
      .replace(/[\r\n]/g, '')
      .trim();
    out.push({ name, value, enabled: entry.enabled !== false });
    if (out.length >= 32) break;
  }
  return out;
}

function normalizeExtraBody(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (RESERVED_BODY_KEYS.has(k) || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

/** 合并默认配置（含旧数据迁移：旧 zen 默认自动迁为 compatible） */
function normalizeDecisionSettings(raw?: unknown): DecisionSettings {
  const rawInput = raw as RawDecisionSettings | null | undefined;
  const out = {
    ...DEFAULT_DECISION_SETTINGS,
    ...((raw || {}) as Record<string, unknown>),
  } as unknown as DecisionSettings;
  out.usages = {
    ...DEFAULT_DECISION_SETTINGS.usages,
    ...((rawInput && (rawInput.usages as Partial<DecisionUsages>)) || {}),
  } as unknown as DecisionUsages;
  out.usage = {
    ...DEFAULT_DECISION_SETTINGS.usage,
    ...((rawInput && (rawInput.usage as Partial<DecisionUsage>)) || {}),
  };
  out.provider = Object.hasOwn(PROVIDERS, out.provider) ? out.provider : 'compatible';
  out.capabilities = {
    noul: rawInput?.capabilities?.noul !== false,
    choice: rawInput?.capabilities?.choice !== false,
    score: rawInput?.capabilities?.score !== false,
    box: rawInput?.capabilities?.box === true,
  };
  for (const key of ['apiUrl', 'apiKey', 'model', 'modelsUrl'] as const) {
    out[key] = typeof out[key] === 'string' ? out[key].trim() : '';
  }
  const authHeader = sanitizeHeaderName(
    rawInput?.authHeader ?? DEFAULT_DECISION_SETTINGS.authHeader,
  );
  out.authHeader = authHeader || 'Authorization';
  out.authPrefix =
    typeof rawInput?.authPrefix === 'string'
      ? rawInput.authPrefix.replace(/[\r\n]/g, '').trim()
      : DEFAULT_DECISION_SETTINGS.authPrefix;
  out.allowImages = rawInput?.allowImages === true;
  out.allowLongContext = rawInput?.allowLongContext === true;
  out.confidenceThreshold = Math.min(0.99, Math.max(0.05, Number(out.confidenceThreshold) || 0.5));
  out.guardThreshold = Math.min(0.99, Math.max(0.5, Number(out.guardThreshold) || 0.85));
  out.timeoutMs = Math.min(60000, Math.max(1000, Number(out.timeoutMs) || 8000));
  out.maxRetries = Math.min(5, Math.max(0, parseInt(out.maxRetries as unknown as string, 10) || 0));
  out.dailyMaxCalls = Math.max(0, parseInt(out.dailyMaxCalls as unknown as string, 10) || 0);
  out.cache = out.cache !== false;
  out.customHeaders = normalizeCustomHeaders(rawInput?.customHeaders);
  out.extraBody = normalizeExtraBody(rawInput?.extraBody);
  return out;
}

// Used by the shared settings backend, including TUI and remote patches.
function prepareDecisionPatch(
  previous?: RawDecisionSettings | null,
  patch?: RawDecisionSettings | null,
): RawDecisionSettings | null | undefined {
  if (!patch || !patch.provider || patch.provider === (previous?.provider || 'compatible'))
    return patch;
  const out: Record<string, unknown> = {
    apiUrl: '',
    apiKey: '',
    model: '',
    modelsUrl: '',
    authHeader: 'Authorization',
    authPrefix: 'Bearer',
    capabilities: { ...DEFAULT_DECISION_SETTINGS.capabilities },
    customHeaders: [],
    extraBody: {},
    ...patch,
  };
  for (const key of ['apiKey', 'apiUrl', 'model', 'modelsUrl']) {
    if (out[key] === previous?.[key]) out[key] = '';
  }
  return out as RawDecisionSettings;
}

class DecisionService {
  getSettings: () => DecisionSettingsHost;
  getDayKey: () => string;
  persistSettings: () => void;
  fetchImpl: typeof fetch | null;
  _cache: Map<string, AnswersMap>;
  _persistTimer: NodeJS.Timeout | null;
  _lastPersistAt: number;

  /**
   * @param {object} opts { getSettings: () => settings, persistSettings?: () => void, getDayKey?: () => string }
   */
  constructor(opts: DecisionServiceOptions) {
    this.getSettings = opts.getSettings || (() => ({}));
    this.getDayKey = opts.getDayKey || todayStamp;
    this.persistSettings = opts.persistSettings || (() => {});
    this.fetchImpl = typeof opts.fetchImpl === 'function' ? opts.fetchImpl : null;
    this._cache = new Map(); // key -> answers
    this._persistTimer = null;
    this._lastPersistAt = 0;
  }

  _schedulePersist(): void {
    if (this._persistTimer) return;
    const wait = Math.max(0, 15000 - (Date.now() - this._lastPersistAt));
    const timer = setTimeout(() => {
      this._persistTimer = null;
      this._lastPersistAt = Date.now();
      try {
        this.persistSettings();
      } catch (_) {
        /* ignore */
      }
    }, wait);
    this._persistTimer = timer;
    if (timer.unref) timer.unref();
  }

  flushPersist(): void {
    if (this._persistTimer) {
      clearTimeout(this._persistTimer);
      this._persistTimer = null;
    }
    this._lastPersistAt = Date.now();
    try {
      this.persistSettings();
    } catch (_) {
      /* ignore */
    }
  }

  get config(): DecisionSettings {
    return normalizeDecisionSettings(this.getSettings().decision);
  }

  /** 某个用途是否启用（且总开关打开） */
  enabledFor(usageKey?: string): boolean {
    const cfg = this.config;
    if (!cfg.enabled) return false;
    if (usageKey && cfg.usages[usageKey] === false) return false;
    return true;
  }

  _usageGate(cfg: DecisionSettings): UsageGateResult {
    const stamp = this.getDayKey();
    const usage: DecisionUsage = { ...cfg.usage };
    if (usage.date !== stamp) {
      usage.date = stamp;
      usage.calls = 0;
    }
    if (cfg.dailyMaxCalls > 0 && usage.calls >= cfg.dailyMaxCalls) {
      return { ok: false, error: `decision model daily call cap reached (${cfg.dailyMaxCalls})` };
    }
    return { ok: true, usage };
  }

  _bumpUsage(): void {
    try {
      const s = this.getSettings();
      const stamp = this.getDayKey();
      const decision = s.decision as DecisionEntryLike | null | undefined;
      const prev = (decision && decision.usage) || {};
      const next =
        prev.date === stamp
          ? { date: stamp, calls: Math.max(0, Number(prev.calls) || 0) + 1 }
          : { date: stamp, calls: 1 };
      s.decision = { ...(decision || {}), usage: next };
      this._schedulePersist();
    } catch (_) {
      /* ignore */
    }
  }

  _cacheKey(cfg: CacheKeyConfig, state: unknown, questions: QuestionMap, assets: unknown): string {
    return crypto
      .createHash('sha1')
      .update(
        JSON.stringify([
          cfg.provider,
          cfg.url,
          cfg.model,
          cfg.apiKey,
          cfg.authHeader,
          cfg.authPrefix,
          cfg.allowImages,
          cfg.allowLongContext,
          cfg.extraBody,
          questions,
          state,
          assets || null,
        ]),
      )
      .digest('hex');
  }

  _cacheGet(key: string, cfg: DecisionSettings): AnswersMap | null {
    if (!cfg.cache) return null;
    const hit = this._cache.get(key);
    if (!hit) return null;
    this._cache.delete(key);
    this._cache.set(key, hit);
    return structuredClone(hit);
  }

  _cacheSet(key: string, value: AnswersMap, cfg: DecisionSettings): void {
    if (!cfg.cache) return;
    this._cache.set(key, structuredClone(value));
    while (this._cache.size > CACHE_MAX) {
      const oldest = this._cache.keys().next().value as string;
      this._cache.delete(oldest);
    }
  }

  /**
   * 原始调用：state + questions (+ optional assets) → { ok, answers, usage, cached }
   */
  async call(
    state: unknown,
    questions: QuestionMap,
    opts: CallOptions = {},
  ): Promise<DecisionCallResult> {
    const cfg = this.config;
    if (!cfg.enabled) {
      console.log(`[System One ${ts()}] · skip request: decision model disabled`);
      return { ok: false, error: 'decision model disabled' };
    }
    const assets = opts.assets || undefined;
    let connection: SystemOneConnection;
    try {
      validateQuestions(state, questions, cfg.capabilities, assets);
      connection = resolveConnection(cfg);
    } catch (e) {
      return { ok: false, error: (e as { message: string }).message };
    }

    const provider = cfg.provider;
    const { model, url } = connection;
    const review = opts.usage === 'approvalReview';
    const cacheKey = review
      ? null
      : this._cacheKey({ ...cfg, model, url }, state, questions, assets);
    const cached = review ? null : this._cacheGet(cacheKey as string, cfg);
    if (cached) {
      console.log(
        `[System One ${ts()}] ← cache hit model=${model} answers=[${summarizeAnswers(cached)}]`,
      );
      return { ok: true, answers: cached, usage: null, cached: true };
    }

    const gate = this._usageGate(cfg);
    if (!gate.ok) {
      console.error(`[System One ${ts()}] ✗ skip model=${model}: ${gate.error}`);
      return { ok: false, error: gate.error };
    }

    const hasBoxOrAssets = !!assets || Object.values(questions).some((q) => q?.type === 'box');
    const finalHeaders = this._headers(cfg, { hasImages: hasBoxOrAssets });
    const payload: Record<string, unknown> = {
      ...cfg.extraBody,
      ...(model ? { model } : {}),
      state,
      questions,
      ...(assets ? { assets } : {}),
    };

    const qSummary = Object.entries(questions)
      .map(([k, v]) => `${k}:${v?.type || '?'}`)
      .join(',');
    console.log(
      `[System One ${ts()}] → POST ${maskUrl(url)} provider=${provider} model=${model} state=${(JSON.stringify(state) as string).length}chars q=[${qSummary}] usage=${opts.usage || '-'}`,
    );
    const startedAt = Date.now();
    // Count dispatched requests, including failures; synchronously reserve the daily slot.
    this._bumpUsage();

    const fetchFn = this.fetchImpl || fetch;
    const maxAttempts = review ? 1 : 1 + cfg.maxRetries;
    let resp: Response | null = null;
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        resp = await fetchFn(url, {
          method: 'POST',
          headers: finalHeaders,
          body: JSON.stringify(payload),
          redirect: 'error',
          signal: AbortSignal.timeout(review ? Math.min(15000, cfg.timeoutMs) : cfg.timeoutMs),
        });
        if (resp.ok || (resp.status < 500 && resp.status !== 429) || attempt >= maxAttempts) {
          break;
        }
      } catch (e) {
        lastErr = e;
        if (attempt >= maxAttempts) {
          const error = this._redact((e as { message: unknown }).message, cfg);
          console.error(
            `[System One ${ts()}] ✗ request failed (${Date.now() - startedAt}ms) model=${model}: ${error}`,
          );
          return { ok: false, error: `System One request failed: ${error}` };
        }
      }
      await new Promise((r) => setTimeout(r, Math.min(2000, 200 * attempt)));
    }
    if (!resp) {
      const error = this._redact(
        (lastErr as { message?: unknown } | null)?.message || 'no response',
        cfg,
      );
      return { ok: false, error: `System One request failed: ${error}` };
    }
    const dur = Date.now() - startedAt;

    let data: unknown;
    try {
      data = await resp.json();
    } catch (_) {
      console.error(
        `[System One ${ts()}] ✗ response not JSON (${dur}ms) HTTP ${resp.status} model=${model}`,
      );
      return { ok: false, error: `decision model response not JSON (HTTP ${resp.status})` };
    }
    if (!resp.ok) {
      const body = data as DecisionResponseData | null | undefined;
      const msg = this._redact(
        body?.error?.message || body?.message || body?.error || `HTTP ${resp.status}`,
        cfg,
      );
      console.error(
        `[System One ${ts()}] ✗ HTTP ${resp.status} (${dur}ms) model=${model}: ${String(msg).slice(0, 200)}`,
      );
      return {
        ok: false,
        error: `decision model HTTP ${resp.status}: ${String(msg).slice(0, 200)}`,
      };
    }
    let answers!: AnswersMap;
    try {
      data = unwrapResponse(data);
      const unwrapped = data as DecisionResponseData;
      answers = validateAnswers(unwrapped.answers, questions) as AnswersMap;
    } catch (e) {
      return { ok: false, error: this._redact((e as { message: unknown }).message, cfg) };
    }
    const responseData = data as DecisionResponseData;
    console.log(
      `[System One ${ts()}] ✓ ${resp.status} (${dur}ms) model=${model} answers=[${summarizeAnswers(answers)}] in:${responseData.usage?.input_tokens ?? '-'} out:${responseData.usage?.output_tokens ?? '-'}`,
    );
    if (!review) this._cacheSet(cacheKey as string, answers, cfg);
    return { ok: true, answers, usage: responseData.usage || null };
  }

  _redact(value: unknown, cfg: DecisionSettings): string {
    let text = String(value);
    if (cfg.apiKey) text = text.split(cfg.apiKey).join('[redacted]');
    for (const h of cfg.customHeaders || []) {
      if (
        h.enabled !== false &&
        h.value &&
        h.value.length >= 6 &&
        /auth|key|token|secret/i.test(h.name)
      ) {
        text = text.split(h.value).join('[redacted]');
      }
    }
    return text;
  }

  _headers(
    cfg: DecisionSettings,
    { hasImages = false }: { hasImages?: boolean } = {},
  ): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.apiKey) {
      const authName = sanitizeHeaderName(cfg.authHeader) || 'Authorization';
      headers[authName] = cfg.authPrefix ? `${cfg.authPrefix} ${cfg.apiKey}` : cfg.apiKey;
    }
    if (cfg.allowImages || hasImages) {
      headers['TypeSafe-Danger-Zone-Images'] = 'true';
    }
    if (cfg.allowLongContext) {
      headers['TypeSafe-Danger-Zone-Long-Context'] = 'true';
    }
    for (const h of cfg.customHeaders || []) {
      if (!h || h.enabled === false) continue;
      const name = sanitizeHeaderName(h.name);
      if (!name) continue;
      headers[name] = String(h.value ?? '').replace(/[\r\n]/g, '');
    }
    return headers;
  }

  async models(): Promise<{ ok: true; models: unknown[] } | { ok: false; error: string }> {
    const cfg = this.config;
    try {
      const { modelsUrl, url } = resolveConnection(cfg, { discovery: true });
      if (!modelsUrl)
        return { ok: false, error: 'Set a model list URL or enter a model ID manually' };
      // A list on another origin is public; credentials belong to the inference origin.
      const headers =
        new URL(modelsUrl).origin === new URL(url).origin
          ? this._headers(cfg)
          : { 'Content-Type': 'application/json' };
      const resp = await (this.fetchImpl || fetch)(modelsUrl, {
        method: 'GET',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      if (!resp.ok) return { ok: false, error: `Model list HTTP ${resp.status}` };
      return { ok: true, models: parseModels(await resp.json(), cfg.provider) };
    } catch (e) {
      return { ok: false, error: this._redact((e as { message: unknown }).message, cfg) };
    }
  }

  /**
   * noul：是/否概率。threshold 为"判定为 true 所需的最低概率"。
   * p >= threshold → true；p <= 1-threshold → false；否则 null（低置信回退）。
   */
  async noul(state: unknown, instructions: string, opts: QuestionOptions = {}) {
    const key = opts.key || 'q';
    const threshold = Math.min(
      0.99,
      Math.max(0.5, Number(opts.threshold) || this.config.confidenceThreshold),
    );
    const q: DecisionQuestion = {
      type: 'noul',
      instructions,
      ...(opts.criteria ? { criteria: opts.criteria } : {}),
    };
    const res = await this.call(state, { [key]: q }, opts);
    if (!res.ok) return { value: null, error: res.error, raw: null };
    const p = Number(res.answers?.[key]?.noul);
    if (!Number.isFinite(p))
      return { value: null, error: 'noul response missing probability', raw: res.answers?.[key] };
    const value = p >= threshold ? true : p <= 1 - threshold ? false : null;
    if (value === null)
      console.log(
        `[System One ${ts()}] · noul uncertain p=${p.toFixed(3)} (threshold ${threshold}) -> fallback`,
      );
    return { value, probability: p, raw: res.answers?.[key], usage: res.usage, cached: res.cached };
  }

  /** choice：从 criteria（{value: description}）里选一个；低置信 → null */
  async choice(
    state: unknown,
    instructions: string,
    criteria: unknown,
    opts: QuestionOptions = {},
  ) {
    const key = opts.key || 'q';
    const threshold = Number(opts.threshold) || this.config.confidenceThreshold;
    const res = await this.call(state, { [key]: { type: 'choice', instructions, criteria } }, opts);
    if (!res.ok) return { value: null, error: res.error, raw: null };
    const ans = res.answers?.[key];
    if (!ans || typeof ans.choice !== 'string')
      return { value: null, error: 'choice response missing choice', raw: ans };
    if (Number(ans.confidence) < threshold) {
      console.log(
        `[System One ${ts()}] · choice low confidence ${ans.choice}(c=${Number(ans.confidence).toFixed(2)}<${threshold}) -> fallback (suggested=${ans.choice})`,
      );
      return {
        value: null,
        confidence: Number(ans.confidence),
        lowConfidence: true,
        raw: ans,
        usage: res.usage,
      };
    }
    return {
      value: ans.choice,
      probabilities: ans.probabilities,
      confidence: Number(ans.confidence),
      raw: ans,
      usage: res.usage,
      cached: res.cached,
    };
  }

  /** score：按 criteria（有序档位数组）打分；低置信 → null */
  async score(state: unknown, instructions: string, criteria: unknown, opts: QuestionOptions = {}) {
    const key = opts.key || 'q';
    const threshold = Number(opts.threshold) || this.config.confidenceThreshold;
    const res = await this.call(state, { [key]: { type: 'score', instructions, criteria } }, opts);
    if (!res.ok) return { value: null, error: res.error, raw: null };
    const ans = res.answers?.[key];
    if (!ans || !Number.isFinite(Number(ans.score)))
      return { value: null, error: 'score response missing score', raw: ans };
    if (Number(ans.confidence) < threshold) {
      console.log(
        `[System One ${ts()}] · score low confidence ${Number(ans.score).toFixed(2)}(c=${Number(ans.confidence).toFixed(2)}<${threshold}) -> fallback`,
      );
      return {
        value: null,
        confidence: Number(ans.confidence),
        lowConfidence: true,
        raw: ans,
        usage: res.usage,
      };
    }
    return {
      value: Number(ans.score),
      legend: ans.legend,
      confidence: Number(ans.confidence),
      raw: ans,
      usage: res.usage,
      cached: res.cached,
    };
  }

  /** box：空间目标定位（最新 System One 规范） */
  async box(state: unknown, instructions: string, opts: QuestionOptions = {}) {
    const key = opts.key || 'q';
    const threshold = Number(opts.threshold) || this.config.confidenceThreshold;
    const res = await this.call(state, { [key]: { type: 'box', instructions } }, opts);
    if (!res.ok) return { value: null, error: res.error, raw: null };
    const ans = res.answers?.[key];
    const coords = ans?.box || ans;
    if (!ans || !coords)
      return { value: null, error: 'box response missing coordinates', raw: ans };
    if (Number(ans.confidence) < threshold) {
      return {
        value: null,
        confidence: Number(ans.confidence),
        lowConfidence: true,
        raw: ans,
        usage: res.usage,
      };
    }
    return {
      value: { top: coords.top, left: coords.left, bottom: coords.bottom, right: coords.right },
      confidence: Number(ans.confidence),
      raw: ans,
      usage: res.usage,
      cached: res.cached,
    };
  }

  /** 连通性测试 */
  async test() {
    const type = ['noul', 'choice', 'score'].find((key) => this.config.capabilities[key] !== false);
    if (!type)
      return {
        ok: false,
        error: 'Enable at least one System One decision type (noul/choice/score)',
      };
    const q: DecisionQuestion = {
      type,
      instructions: 'Connectivity test: is the server available?',
      ...(type === 'choice'
        ? { criteria: { yes: 'Available', no: 'Unavailable' } }
        : type === 'score'
          ? { criteria: ['Unavailable', 'Available'] }
          : {}),
    };
    const result = await this.call('ping', { alive: q });
    return result.ok
      ? { ok: true, type, answer: result.answers.alive, probability: result.answers.alive.noul }
      : result;
  }

  /** 清空缓存（设置变更时调用） */
  clearCache(): void {
    this._cache.clear();
  }
}

export {
  DecisionService,
  DEFAULT_DECISION_SETTINGS,
  normalizeDecisionSettings,
  prepareDecisionPatch,
  TYPESAFE_URL,
  DEFAULT_MODEL,
  TYPES,
};
