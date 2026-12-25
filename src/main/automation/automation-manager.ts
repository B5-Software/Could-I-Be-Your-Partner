/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * 自动化任务管理器：
 *   - 存储：<dataDir>/automations.json
 *   - 触发源：cron 定时 / 系统通知事件 / 专用 HTTP 信号服务器
 *   - 提示词：DSL（见 dsl.js）渲染后经 transport 分发到渲染进程，
 *     由渲染进程新建一个 Chat 会话并发送。
 */

'use strict';

import type { IncomingMessage, Server, ServerResponse } from 'http';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { runDsl } = require('./dsl') as typeof import('./dsl');

const TRIGGER_TYPES = ['schedule', 'notification', 'http'];
// 防 ReDoS：通知正则长度上限
const MAX_REGEX_LENGTH = 200;

interface AutomationToken {
  id: string;
  name: string;
  value: string;
  scope: string[] | 'all';
  allowParams: boolean;
  expiresAt: number;
  createdAt: number;
}

interface AutomationTokenInput {
  id?: unknown;
  name?: unknown;
  value?: unknown;
  scope?: unknown;
  allowParams?: unknown;
  expiresAt?: unknown;
  createdAt?: unknown;
}

interface AutomationTrigger {
  type: string;
  config: Record<string, unknown>;
}

interface AutomationDelivery {
  mode: string;
}

interface AutomationTask {
  id: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  delivery: AutomationDelivery;
  dsl: string;
  runCount: number;
  lastRunAt: number | null;
  lastError: string | null;
}

interface AutomationTaskInput {
  id?: unknown;
  name?: unknown;
  enabled?: unknown;
  trigger?: { type?: unknown; config?: unknown } | null;
  delivery?: { mode?: unknown } | null;
  dsl?: unknown;
  runCount?: unknown;
  lastRunAt?: unknown;
  lastError?: unknown;
}

interface PublicAutomationTask {
  id: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  delivery: AutomationDelivery;
  dsl: string;
  runCount: number;
  lastRunAt: number | null;
  lastError: string | null;
}

interface NormalizedAutomationSettings {
  enabled: boolean;
  allowNoToken: boolean;
  serverPort: number;
  tokens: AutomationToken[];
}

interface AutomationDispatchResult {
  error?: string | null;
  sessionKey?: string | null;
  [key: string]: unknown;
}

interface AutomationTransport {
  request(
    channel: string,
    payload: Record<string, unknown>,
    timeout?: number,
  ): Promise<AutomationDispatchResult | null | undefined>;
  send?: (...args: unknown[]) => unknown;
}

interface AutomationManagerOptions {
  dataDir?: string;
  transport?: AutomationTransport | null;
  getSettings?: () => Promise<Record<string, unknown> | null | undefined>;
}

interface AutomationTriggerInfo {
  kind?: unknown;
  params?: unknown;
  time?: unknown;
}

interface AutomationRunResult {
  ok: true;
  requestId: string;
  sessionKey: string | null;
  elapsedMs: number;
}

interface DslFetchResponse {
  status: number;
  ok: boolean;
  text: string;
  json: () => unknown;
}

interface AutomationServerInfo {
  running: boolean;
  state: string;
  port: number | null;
  url: string | null;
  insecure: boolean;
  tokenCount: number;
}

interface NotificationInput {
  kind?: unknown;
  title?: unknown;
  body?: unknown;
  [key: string]: unknown;
}

class AutomationManager {
  dataDir: string | undefined;
  file: string;
  transport: AutomationTransport | null;
  getSettings: () => Promise<Record<string, unknown> | null | undefined>;
  tasks: AutomationTask[];
  server: Server | null;
  serverPort: number | null;
  serverState: string;
  serverInsecure: boolean;
  serverTokenCount: number;
  _timer: ReturnType<typeof setInterval> | null;
  _lastFire: Map<string, string>;
  _disposed: boolean;

  constructor(options: AutomationManagerOptions = {}) {
    this.dataDir = options.dataDir;
    this.file = path.join(options.dataDir || '.', 'automations.json');
    this.transport = options.transport || null; // { send, request }
    this.getSettings = options.getSettings || (async () => ({}));
    this.tasks = [];
    this.server = null;
    this.serverPort = null;
    // 'off' | 'disabled'（未启用） | 'missing-token'（启用但无 token 且未开 allowNoToken） | 'running'
    this.serverState = 'off';
    this.serverInsecure = false; // allowNoToken 模式下无 token 运行
    this.serverTokenCount = 0;
    this._timer = null;
    this._lastFire = new Map(); // taskId → 'YYYY-MM-DD-HH-MM'
    this._disposed = false;
    this._load();
  }

  _load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { tasks?: unknown };
      this.tasks = Array.isArray(raw.tasks) ? (raw.tasks as AutomationTask[]) : [];
    } catch {
      this.tasks = [];
    }
  }

  save(): void {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify({ tasks: this.tasks }, null, 2), 'utf8');
    } catch (e) {
      throw new Error(`保存自动化任务失败: ${(e as Error).message}`);
    }
  }

  _public(task: AutomationTask): PublicAutomationTask {
    return {
      id: task.id,
      name: task.name || '未命名任务',
      enabled: !!task.enabled,
      trigger: task.trigger || { type: 'schedule', config: {} },
      delivery: task.delivery || { mode: 'new' },
      dsl: task.dsl || '',
      runCount: task.runCount || 0,
      lastRunAt: task.lastRunAt || null,
      lastError: task.lastError || null,
    };
  }

  list(): PublicAutomationTask[] {
    return this.tasks.map((t) => this._public(t));
  }

  normalize(task: unknown): AutomationTask {
    if (!task || typeof task !== 'object') throw new Error('任务数据无效');
    const input = task as AutomationTaskInput;
    const trigger = input.trigger || {};
    if (typeof trigger.type !== 'string' || !TRIGGER_TYPES.includes(trigger.type))
      throw new Error(`未知触发类型: ${trigger.type}`);
    const triggerType = trigger.type;
    const delivery = input.delivery;
    const deliveryMode =
      typeof delivery?.mode === 'string' && ['continue', 'superagent'].includes(delivery.mode)
        ? delivery.mode
        : 'new';
    return {
      id: String(
        input.id || `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      ),
      name: String(input.name || '未命名任务').slice(0, 80),
      enabled: !!input.enabled,
      trigger: { type: triggerType, config: (trigger.config || {}) as Record<string, unknown> },
      delivery: { mode: deliveryMode },
      dsl: String(input.dsl || ''),
      runCount: Number(input.runCount) || 0,
      lastRunAt: (input.lastRunAt || null) as number | null,
      lastError: (input.lastError || null) as string | null,
    };
  }

  upsert(task: unknown): PublicAutomationTask {
    const norm = this.normalize(task);
    const idx = this.tasks.findIndex((t) => t.id === norm.id);
    if (idx >= 0) this.tasks[idx] = norm;
    else this.tasks.push(norm);
    this.save();
    this._refresh();
    this.refreshServer().catch((e: unknown) =>
      console.error('[automation] refreshServer:', (e as Error).message),
    );
    return this._public(norm);
  }

  remove(id: string): boolean {
    const before = this.tasks.length;
    this.tasks = this.tasks.filter((t) => t.id !== id);
    if (this.tasks.length !== before) {
      this.save();
      this._refresh();
      this.refreshServer().catch((e: unknown) =>
        console.error('[automation] refreshServer:', (e as Error).message),
      );
      return true;
    }
    return false;
  }

  setEnabled(id: string, enabled: unknown): PublicAutomationTask | null {
    const t = this.tasks.find((x) => x.id === id);
    if (!t) return null;
    t.enabled = !!enabled;
    this.save();
    this._refresh();
    this.refreshServer().catch((e: unknown) =>
      console.error('[automation] refreshServer:', (e as Error).message),
    );
    return this._public(t);
  }

  /** 启动调度循环 + 按需启动 HTTP 信号服务器（fail-closed）。 */
  start(): void {
    this._refresh();
    this.refreshServer().catch((e: unknown) => {
      console.error(`[automation] HTTP signal server refresh failed:`, (e as Error).message);
    });
  }

  stop(): void {
    this._disposed = true;
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    if (this.server) {
      try {
        this.server.close();
      } catch {
        /* ignore */
      }
      this.server = null;
      this.serverPort = null;
    }
    this.serverState = 'off';
  }

  /** 设置变更（automation:updateSettings）后调用：重新评估服务器生命周期。 */
  async refreshServer(): Promise<void> {
    if (this._disposed) return;
    const settings = (await this.getSettings()) || {};
    const cfg = normalizeAutomationSettings(settings.automation);
    const needHttp = this.tasks.some((t) => t.enabled && t.trigger.type === 'http');
    const enabled = cfg.enabled === true;
    const canServe = cfg.tokens.length > 0 || cfg.allowNoToken === true;
    const shouldRun = needHttp && enabled && canServe;
    if (shouldRun) {
      // 配置变化（token 列表/端口等）时运行中也要重启，保证快照与权限最新
      if (this.server) {
        try {
          this.server.close();
        } catch {
          /* ignore */
        }
        this.server = null;
        this.serverPort = null;
      }
      await this._startServer(cfg);
    } else if (this.server) {
      try {
        this.server.close();
      } catch {
        /* ignore */
      }
      this.server = null;
      this.serverPort = null;
      this.serverInsecure = false;
      this.serverTokenCount = 0;
    }
    this.serverState = this.server
      ? 'running'
      : needHttp
        ? enabled
          ? 'missing-token'
          : 'disabled'
        : 'off';
  }

  _refresh(): void {
    if (this._disposed) return;
    // cron 调度循环：20s 粒度，分钟级去重
    const hasSchedule = this.tasks.some((t) => t.enabled && t.trigger.type === 'schedule');
    if (hasSchedule && !this._timer) {
      this._timer = setInterval(() => this._tickSchedule(), 20000);
    } else if (!hasSchedule && this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  _tickSchedule(): void {
    const now = new Date();
    for (const task of this.tasks) {
      if (!task.enabled || task.trigger.type !== 'schedule') continue;
      const expr = String(task.trigger.config.cron || '').trim();
      if (!expr || !matchesCron(expr, now)) continue;
      const key = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
      if (this._lastFire.get(task.id) === key) continue;
      this._lastFire.set(task.id, key);
      this.run(task.id, { kind: 'schedule', time: now.toISOString() }).catch((e: unknown) => {
        console.error(`[automation] task ${task.name} failed:`, (e as Error).message);
      });
    }
  }

  /** 系统通知触发源（由 main 的 sendAppNotification 调用）。 */
  onSystemNotification(notification: NotificationInput = {}): void {
    const kind = notification.kind || 'other';
    const title = String(notification.title || '');
    const body = String(notification.body || '');
    for (const task of this.tasks) {
      if (!task.enabled || task.trigger.type !== 'notification') continue;
      const cfg = task.trigger.config || {};
      const kindMatch = !cfg.kind || cfg.kind === 'any' || cfg.kind === kind;
      const titleMatch = !cfg.titleRegex || safeRegex(cfg.titleRegex).test(title);
      const bodyMatch = !cfg.bodyRegex || safeRegex(cfg.bodyRegex).test(body);
      if (kindMatch && titleMatch && bodyMatch) {
        this.run(task.id, {
          kind: 'notification',
          params: { notification },
          time: new Date().toISOString(),
        }).catch((e: unknown) => {
          console.error(`[automation] task ${task.name} failed:`, (e as Error).message);
        });
      }
    }
  }

  /** 启动 HTTP 信号服务器（fail-closed：未启用、无 token 且未开 allowNoToken 时不启动）。 */
  async _startServer(cfg: NormalizedAutomationSettings): Promise<void> {
    if (cfg.enabled !== true) {
      this.serverState = 'disabled';
      return;
    }
    if (cfg.tokens.length === 0 && cfg.allowNoToken !== true) {
      this.serverState = 'missing-token';
      return;
    }
    const port = cfg.serverPort;
    const insecure = cfg.allowNoToken === true; // allowNoToken 模式：无鉴权请求放行（无论是否有 token 列表）
    const tokens = cfg.tokens; // 设置变更会先关停再重启，快照安全
    const allowNoToken = cfg.allowNoToken === true;
    let inFlight = 0;
    const server = http.createServer(
      {
        headersTimeout: 10000,
        requestTimeout: 30000,
        keepAliveTimeout: 5000,
        connectionsCheckingInterval: 5000,
      },
      async (req: IncomingMessage, res: ServerResponse) => {
        try {
          const url = new URL(req.url || '/', `http://localhost:${port}`);
          if (req.method === 'GET' && url.pathname === '/health') {
            this._json(res, 200, { ok: true, service: 'cibyp-automation', time: Date.now() });
            return;
          }
          const m = url.pathname.match(/^\/trigger\/([A-Za-z0-9._-]+)$/);
          if (req.method !== 'POST' || !m) {
            this._json(res, 404, { ok: false, error: 'not-found' });
            return;
          }
          const host = req.headers.host as string;
          const origin = req.headers.origin;
          const boundPort = server.address()?.port;
          if (
            req.headers['sec-fetch-site'] === 'cross-site' ||
            (origin !== undefined && origin !== `http://${host}` && origin !== `https://${host}`) ||
            (allowNoToken && ![`127.0.0.1:${boundPort}`, `localhost:${boundPort}`].includes(host))
          ) {
            this._json(res, 403, { ok: false, error: 'untrusted-origin' });
            return;
          }
          const taskId = m[1];
          // 仅接受 Authorization: Bearer <token>（timing-safe 比较）；
          // 不再支持 ?token= 查询参数（避免 token 泄入 URL 日志）
          const { token, authed } = resolveAuth(
            req.headers.authorization || '',
            tokens,
            allowNoToken,
          );
          if (!authed) {
            this._json(res, 401, { ok: false, error: 'unauthorized' });
            return;
          }
          const task = this.tasks.find((t) => t.id === taskId);
          if (!task || !task.enabled || task.trigger.type !== 'http') {
            this._json(res, 404, { ok: false, error: 'unknown-task' });
            return;
          }
          // 权限 1：任务范围（token 存在且 scope 为数组且不含该任务 → 403）
          if (token && Array.isArray(token.scope) && !token.scope.includes(taskId)) {
            this._json(res, 403, { ok: false, error: 'forbidden: task-out-of-scope' });
            return;
          }
          if (inFlight >= 8) {
            res.setHeader('Retry-After', '1');
            this._json(res, 429, { ok: false, error: 'too-many-requests' });
            return;
          }
          inFlight++;
          try {
            // 权限 2：允许传参（allowParams=false 时忽略请求体，args 恒为空）
            let params: unknown = {};
            if (!token || token.allowParams !== false) {
              try {
                const raw = await readBody(req, 2 * 1024 * 1024);
                if (raw) params = JSON.parse(raw);
              } catch {
                this._json(res, 400, { ok: false, error: 'invalid-json-body' });
                return;
              }
            }
            const result = await this.run(task.id, {
              kind: 'http',
              params,
              time: new Date().toISOString(),
            });
            this._json(res, 200, {
              ok: true,
              accepted: true,
              taskId,
              sessionKey: result.sessionKey || null,
            });
          } finally {
            inFlight--;
          }
        } catch (e) {
          this._json(res, 500, { ok: false, error: (e as Error).message });
        }
      },
    );
    server.maxConnections = 64;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', resolve);
    });
    this.server = server;
    this.serverPort = server.address() ? server.address().port : port;
    this.serverInsecure = insecure;
    this.serverTokenCount = tokens.length;
    this.serverState = 'running';
    console.log(
      `[automation] HTTP signal server started: http://127.0.0.1:${this.serverPort}/trigger/:taskId${insecure ? ' (allowNoToken mode)' : ''}`,
    );
  }

  _json(res: ServerResponse, code: number, payload: unknown): void {
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
  }

  /** 执行一次任务：DSL 渲染提示词 → transport 请求渲染进程开新 Chat 会话发送。 */
  async run(taskId: string, triggerInfo: AutomationTriggerInfo = {}): Promise<AutomationRunResult> {
    const task = this.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error(`任务不存在: ${taskId}`);
    const started = Date.now();
    try {
      const prompt = await runDsl(
        task.dsl,
        {
          kind: triggerInfo.kind || 'manual',
          params: triggerInfo.params || {},
          time: triggerInfo.time || new Date().toISOString(),
          taskId: task.id,
        },
        {
          getEnv: (name: string) => process.env[name],
          fetch: this._fetch.bind(this),
        },
      );
      if (!this.transport || typeof this.transport.request !== 'function') {
        throw new Error('自动化分发通道未就绪');
      }
      const requestId = `auto-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const result = await this.transport.request(
        'automation:dispatch',
        {
          requestId,
          taskId: task.id,
          taskName: task.name,
          prompt,
          delivery: task.delivery || { mode: 'new' },
          trigger: { kind: triggerInfo.kind || 'manual', params: triggerInfo.params || {} },
        },
        30000,
      );
      if (!result || result.error || !result.sessionKey)
        throw new Error(result?.error || 'Automation was not accepted by the backend');
      task.runCount = (Number(task.runCount) || 0) + 1;
      task.lastRunAt = Date.now();
      task.lastError = null;
      this.save();
      return {
        ok: true,
        requestId,
        sessionKey: (result && result.sessionKey) || null,
        elapsedMs: Date.now() - started,
      };
    } catch (e) {
      task.lastError = (e as Error).message;
      task.lastRunAt = Date.now();
      this.save();
      throw e;
    }
  }

  /** DSL 测试渲染（不触发分发），返回提示词。 */
  async test(taskOrId: unknown, params: Record<string, unknown> = {}): Promise<{ prompt: string }> {
    const task =
      typeof taskOrId === 'string'
        ? this.tasks.find((t) => t.id === taskOrId)
        : this.normalize(taskOrId);
    if (!task) throw new Error('任务不存在');
    const prompt = await runDsl(
      task.dsl,
      {
        kind: 'manual',
        params,
        time: new Date().toISOString(),
        taskId: task.id,
      },
      {
        getEnv: (name: string) => process.env[name],
        fetch: this._fetch.bind(this),
      },
    );
    return { prompt };
  }

  async _fetch(url: unknown, options: unknown = {}): Promise<DslFetchResponse> {
    const opts = options as { timeout?: unknown; [key: string]: unknown };
    const timeout = Math.max(1000, Math.min(Number(opts.timeout) || 15000, 60000));
    const resp = await fetch(String(url), {
      ...opts,
      signal: AbortSignal.timeout(timeout),
    } as RequestInit);
    const text = await resp.text();
    return {
      status: resp.status,
      ok: resp.ok,
      text,
      json: () => JSON.parse(text),
    };
  }

  serverInfo(): AutomationServerInfo {
    return this.server
      ? {
          running: true,
          state: this.serverState,
          port: this.serverPort,
          url: `http://127.0.0.1:${this.serverPort}`,
          insecure: this.serverInsecure,
          tokenCount: this.serverTokenCount,
        }
      : {
          running: false,
          state: this.serverState,
          port: null,
          url: null,
          insecure: false,
          tokenCount: 0,
        };
  }
}

/** timing-safe 字符串比较（长度不符直接拒绝，不做恒等比较）。 */
function safeEqual(a: unknown, b: unknown): boolean {
  const g = Buffer.from(String(a));
  const e = Buffer.from(String(b));
  if (g.length !== e.length || g.length === 0) return false;
  return crypto.timingSafeEqual(g, e);
}

/**
 * 解析 Bearer 鉴权：返回 { token, authed }。
 * - 无 Authorization 头：allowNoToken 开启时一律放行（token=null），即使已配置 token 列表
 * - 有头：timing-safe 匹配非过期 token（无效 token 恒拒绝，不受 allowNoToken 影响）
 * - 过期 token 不参与匹配（返回 401）
 */
function resolveAuth(
  header: string,
  tokens: AutomationToken[],
  allowNoToken: boolean,
): { token: AutomationToken | null; authed: boolean } {
  const prefix = 'Bearer ';
  if (!header.startsWith(prefix)) {
    return allowNoToken ? { token: null, authed: true } : { token: null, authed: false };
  }
  const given = header.slice(prefix.length).trim();
  const now = Date.now();
  for (const t of tokens) {
    if (t.expiresAt && t.expiresAt > 0 && t.expiresAt < now) continue;
    if (safeEqual(given, t.value)) return { token: t, authed: true };
  }
  return { token: null, authed: false };
}

function genTokenId(): string {
  return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/**
 * 规范化 automation 配置（main 与 manager 共用）：
 * - 旧格式 serverToken 字符串 → tokens[0]「默认」
 * - 校验/填充所有字段默认值
 */
function normalizeAutomationSettings(cfg: unknown): NormalizedAutomationSettings {
  const input = (cfg || {}) as {
    enabled?: unknown;
    allowNoToken?: unknown;
    serverPort?: unknown;
    serverToken?: unknown;
    tokens?: unknown;
  };
  const port = input.serverPort;
  const portValid =
    port === 0 ||
    (typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535);
  const out: NormalizedAutomationSettings = {
    enabled: !!(cfg && input.enabled === true),
    allowNoToken: !!(cfg && input.allowNoToken === true),
    serverPort: portValid ? (port as number) : 8765,
    tokens: [],
  };
  if (cfg && typeof input.serverToken === 'string' && input.serverToken.trim()) {
    out.tokens.push({
      id: genTokenId(),
      name: '默认',
      value: input.serverToken.trim().slice(0, 128),
      scope: 'all',
      allowParams: true,
      expiresAt: 0,
      createdAt: Date.now(),
    });
  }
  if (cfg && Array.isArray(input.tokens)) {
    for (const rawToken of input.tokens as unknown[]) {
      const t = rawToken as AutomationTokenInput | null | undefined;
      if (!t) continue;
      const value = typeof t.value === 'string' ? t.value.trim() : '';
      if (!value) continue;
      out.tokens.push({
        id: typeof t.id === 'string' && t.id ? t.id : genTokenId(),
        name:
          String(t.name || '')
            .trim()
            .slice(0, 64) || '未命名',
        value: value.slice(0, 128),
        scope: Array.isArray(t.scope)
          ? [...new Set((t.scope as unknown[]).map((s) => String(s)).filter(Boolean))]
          : 'all',
        allowParams: !(t.allowParams === false),
        expiresAt:
          typeof t.expiresAt === 'number' && Number.isFinite(t.expiresAt) && t.expiresAt > 0
            ? Math.floor(t.expiresAt)
            : 0,
        createdAt:
          typeof t.createdAt === 'number' && Number.isFinite(t.createdAt) && t.createdAt > 0
            ? Math.floor(t.createdAt)
            : Date.now(),
      });
    }
  }
  return out;
}

function safeRegex(pattern: unknown): RegExp {
  if (typeof pattern !== 'string' || pattern.length > MAX_REGEX_LENGTH) return /(?!)/;
  try {
    return new RegExp(pattern);
  } catch {
    return /(?!)/;
  }
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > maxBytes) {
        reject(new Error('body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function cronField(field: string, value: number, min: number, max: number): boolean {
  for (const part of String(field).split(',')) {
    const [range, stepStr] = part.split('/');
    const step = stepStr ? Math.max(1, parseInt(stepStr, 10) || 1) : 1;
    if (range === '*') {
      for (let v = min; v <= max; v += step) if (v === value) return true;
    } else if (range.includes('-')) {
      const [a, b] = range.split('-').map(Number);
      for (let v = a; v <= b; v += step) if (v === value) return true;
    } else if (Number(range) === value) return true;
  }
  return false;
}

function matchesCron(expr: unknown, date: Date): boolean {
  const parts = String(expr).trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const [minute, hour, dom, mon, dow] = parts;
  return (
    cronField(minute, date.getMinutes(), 0, 59) &&
    cronField(hour, date.getHours(), 0, 23) &&
    cronField(dom, date.getDate(), 1, 31) &&
    cronField(mon, date.getMonth() + 1, 1, 12) &&
    cronField(dow.replace(/\b7\b/g, '0'), date.getDay(), 0, 6)
  );
}

export { AutomationManager, matchesCron, safeRegex, normalizeAutomationSettings };
