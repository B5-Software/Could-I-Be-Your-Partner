/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * 主进程网络代理：
 * Electron session.setProxy 只影响渲染进程/Chromium 栈；主进程的 Node fetch
 * （undici）不走 Electron 代理。本模块用 undici ProxyAgent（7.28+，原生支持
 * HTTP/HTTPS/SOCKS5）为所有主进程 fetch 注入 dispatcher，使 settings.proxy
 * 对 AI 请求、web:fetch、net:* 工具、模型列表、生图等真正生效。
 *
 * 同时：
 *  - system 模式通过 session.resolveProxy 解析 OS/PAC 代理并缓存；
 *  - 向子进程（npm/curl/MCP/终端/插件）注入 HTTP_PROXY/HTTPS_PROXY/NO_PROXY；
 *  - 对外暴露 getProxyUrlForUrl/getResolvedSystemProxyUrl 供 aria2/SMTP/Playwright 使用。
 */

'use strict';

const net = require('net') as typeof import('net');

interface UndiciHandler {
  onError(error: unknown): void;
  [key: string]: unknown;
}

interface UndiciDispatcher {
  dispatch(options: Record<string, unknown>, handler: UndiciHandler): boolean;
  destroy(): Promise<void> | void;
  close?(): Promise<void>;
}

interface UndiciModule {
  ProxyAgent: new (options: string | Record<string, unknown>) => UndiciDispatcher;
  Agent: new (options?: Record<string, unknown>) => UndiciDispatcher;
  Dispatcher: new () => UndiciDispatcher;
  fetch(input: string, init?: Record<string, unknown>): Promise<Response>;
  getGlobalDispatcher(): UndiciDispatcher;
}

interface ProxyConfig {
  mode: string;
  http: string;
  https: string;
  bypass: string;
}

interface ProxyInput {
  mode?: unknown;
  http?: unknown;
  https?: unknown;
  bypass?: unknown;
}

interface PrivacyState {
  enabled: boolean;
  phase: string;
  socksUrl: string;
}

interface PrivacyInput {
  enabled?: unknown;
  phase?: unknown;
  socksUrl?: unknown;
}

interface PublicWebDispatcher {
  dispatcher: UndiciDispatcher | undefined;
  dispose?: () => unknown;
}

interface SetConfigHooks {
  onSystemResolved?: (resolved: string | null) => void;
}

type UndiciFetch = (input: unknown, init?: Record<string, unknown>) => Promise<Response>;

interface FetchStack {
  undiciFetch: UndiciFetch;
  privacyDispatcher: UndiciDispatcher | null | undefined;
}

let transport: UndiciModule | null | undefined;
function loadTransport(): UndiciModule | null {
  if (transport === undefined) {
    try {
      transport = require('undici') as UndiciModule;
    } catch {
      transport = null;
    }
  }
  return transport as UndiciModule | null;
}

// 当前代理配置 { mode: 'none'|'system'|'manual', http, https, bypass }
let _config: ProxyConfig | null = null;
// 系统代理解析缓存: origin -> { value, at }
const _sysCache = new Map<string, { value: string | null; at: number }>();
const SYS_CACHE_TTL = 60 * 1000;
const SYS_CACHE_MAX = 256;
// 最近的系统代理解析结果（代表性 URL），供 aria2/env/SMTP 同步读取
let _resolvedSystemProxyUrl: string | null = null;
let _systemProxyResolver: ((url: string) => unknown) | null = null;
function setSystemProxyResolver(resolve: unknown): void {
  _systemProxyResolver =
    typeof resolve === 'function' ? (resolve as (url: string) => unknown) : null;
}
// 归一化代理 URL -> undici dispatcher 实例缓存
const _agentCache = new Map<string, UndiciDispatcher>();
// fetch 是否已包装
let _installed = false;
let _privacy: PrivacyState = { enabled: false, phase: 'stopped', socksUrl: '' };
const policyListeners = new Set<() => void>();
function policyChanged(): void {
  for (const listener of policyListeners) {
    try {
      listener();
    } catch {
      /* Views cannot interrupt network policy. */
    }
  }
}
function onPolicyChange(listener: () => void): () => boolean {
  policyListeners.add(listener);
  return () => policyListeners.delete(listener);
}

class NetworkPrivacyError extends Error {
  code: string;
  constructor() {
    super(
      'Network privacy is enabled but Tor is not connected. Connect Tor in Settings > Network privacy, or turn this mode off.',
    );
    this.code = 'CIBYP_PRIVACY_UNAVAILABLE';
  }
}

function setPrivacy(value: PrivacyInput = {}): void {
  const next: PrivacyState = {
    enabled: value.enabled === true,
    phase: (value.phase || 'stopped') as string,
    socksUrl: (value.socksUrl || '') as string,
  };
  const changed = JSON.stringify(next) !== JSON.stringify(_privacy);
  _privacy = next;
  if (changed) policyChanged();
}

function privacyProtected(urlStr: string): boolean {
  const url = new URL(urlStr);
  return ['http:', 'https:'].includes(url.protocol) && !LOOPBACK_RE.test(url.hostname);
}

const LOOPBACK_RE = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|::1|0\.0\.0\.0)$/i;

// ---- 测试钩子 ----
const _test = {
  parsePacResult,
  normalizeProxyUrl,
  isBypassed,
  matchBypassEntry,
  getAgent,
  resetForTest,
};

function clearAgentCache(): void {
  for (const agent of _agentCache.values()) {
    try {
      agent?.close?.()?.catch?.(() => {});
    } catch {
      /* ignore */
    }
  }
  _agentCache.clear();
}

function resetForTest(): void {
  _config = null;
  _sysCache.clear();
  _resolvedSystemProxyUrl = null;
  clearAgentCache();
  setPrivacy();
}

// ---- 归一化 ----

/**
 * 归一化用户填写的代理地址：
 *   "127.0.0.1:7890" → "http://127.0.0.1:7890"
 *   "socks5://127.0.0.1:7890" 保持
 * @param {string} raw
 * @returns {string|null}
 */
function normalizeProxyUrl(raw: unknown): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s) || /^socks[45h]?:\/\//i.test(s)) return s;
  if (/^socks/i.test(s)) return 'socks5://' + s.replace(/^socks[45h]?:\/\//i, '');
  return 'http://' + s;
}

/**
 * 解析 session.resolveProxy 返回的 PAC 风格串，取首个可用代理。
 * 形如 "PROXY 127.0.0.1:7890" / "SOCKS5 127.0.0.1:1080;PROXY ..." / "DIRECT"
 * @returns {string|null} http://... 或 socks5://...
 */
function parsePacResult(pac: unknown): string | null {
  if (!pac || typeof pac !== 'string') return null;
  for (const entryRaw of pac.split(';')) {
    const entry = entryRaw.trim();
    if (!entry) continue;
    const m = /^(PROXY|HTTPS|SOCKS5?|SOCKS4)\s+(\S+)$/i.exec(entry);
    if (!m) continue;
    const scheme = m[1].toUpperCase();
    const host = m[2];
    if (/^SOCKS4$/i.test(scheme)) return 'socks4://' + host;
    if (/^SOCKS5?$/i.test(scheme)) return 'socks5://' + host;
    // PROXY / HTTPS → HTTP CONNECT 代理
    if (!/^https?:\/\//i.test(host)) return 'http://' + host;
    return host;
  }
  return null;
}

// ---- bypass ----

/**
 * 单条 bypass 规则是否匹配主机名。
 * 支持：精确域名、"*.example.com"、".example.com" 后缀、IP/CIDR(前缀数字省略)、"<local>"。
 */
function matchBypassEntry(rule: unknown, hostname: unknown): boolean {
  const r = String(rule || '')
    .trim()
    .toLowerCase();
  if (!r) return false;
  const h = String(hostname || '').toLowerCase();
  if (r === '<local>') {
    return !h.includes('.') || h.endsWith('.local');
  }
  if (r.startsWith('*.')) {
    const suffix = r.slice(1); // ".example.com"
    return h.endsWith(suffix) || h === r.slice(2);
  }
  if (r.startsWith('.')) {
    return h.endsWith(r) || h === r.slice(1);
  }
  // CIDR 简化：仅当规则为 IP/前缀数字形式且主机是 IP 字面量时按 CIDR 匹配
  if (/^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(r) && net.isIP(h)) {
    const [base, bitsRaw] = r.split('/');
    const bits = bitsRaw === undefined ? 32 : parseInt(bitsRaw, 10);
    return ipInCidr(h, base, bits);
  }
  // 精确匹配或子域匹配（chromium 语义：foobar.com 匹配 foobar.com 及其子域？）
  // Chromium bypass 规则中裸 hostname 匹配该主机及所有子域。
  return h === r || h.endsWith('.' + r);
}

function ipToLong(ip: string): number {
  return ip.split('.').reduce((acc, o) => (acc << 8) + (parseInt(o, 10) & 0xff), 0) >>> 0;
}

function ipInCidr(ip: string, base: string, bits: number): boolean {
  if (bits <= 0) return true;
  const mask = bits >= 32 ? 0xffffffff : (0xffffffff << (32 - bits)) >>> 0;
  return (ipToLong(ip) & mask) === (ipToLong(base) & mask);
}

/**
 * 目标 URL 是否应绕过代理（始终绕过 loopback + 用户 bypass 列表）。
 */
function isBypassed(urlStr: string): boolean {
  let u: URL;
  try {
    u = new URL(urlStr);
  } catch {
    return false;
  }
  const proto = (u.protocol || '').toLowerCase();
  // 非 http(s) 目标（file:/ws 由各栈自行处理）
  if (proto && proto !== 'http:' && proto !== 'https:' && proto !== 'ws:' && proto !== 'wss:')
    return true;
  const host = u.hostname || '';
  if (LOOPBACK_RE.test(host)) return true;
  const list = String(_config?.bypass || '');
  if (!list.trim()) return false;
  for (const entry of list.split(/[,;\s]+/)) {
    if (entry && matchBypassEntry(entry, host)) return true;
  }
  return false;
}

// ---- dispatcher ----

/**
 * 归一化代理 URL →（缓存的）undici dispatcher。
 */
function getAgent(proxyUrl: unknown): UndiciDispatcher | undefined {
  const key = String(proxyUrl || '').trim();
  if (!key) return undefined;
  if (_agentCache.has(key)) return _agentCache.get(key);
  let agent: UndiciDispatcher | undefined;
  try {
    const undici = loadTransport();
    agent = new (undici as UndiciModule).ProxyAgent(key);
  } catch (e) {
    console.warn('[Proxy] create proxy dispatcher failed:', key, (e as Error).message);
    agent = undefined;
  }
  if (agent) _agentCache.set(key, agent);
  return agent;
}

/**
 * 手动模式：按目标协议选择代理（https 目标优先 https 字段）。
 */
function manualProxyFor(urlStr: string): string | null {
  let isHttps = false;
  try {
    isHttps = new URL(urlStr).protocol === 'https:';
  } catch {
    /* ignore */
  }
  const config = _config as ProxyConfig;
  const primary = isHttps ? config.https || config.http : config.http || config.https;
  return normalizeProxyUrl(primary);
}

/**
 * system 模式：解析目标 URL 的代理（session.resolveProxy，按 origin 缓存）。
 */
async function systemProxyFor(urlStr: string): Promise<string | null> {
  let origin: string;
  try {
    origin = new URL(urlStr).origin;
  } catch {
    return null;
  }
  const hit = _sysCache.get(origin);
  if (hit) {
    if (Date.now() - hit.at < SYS_CACHE_TTL) {
      _sysCache.delete(origin);
      _sysCache.set(origin, hit);
      return hit.value;
    }
    _sysCache.delete(origin);
  }
  let pac: unknown = null;
  try {
    if (_systemProxyResolver) pac = await _systemProxyResolver(urlStr);
  } catch {
    /* OS proxy resolution may be unavailable on a headless host. */
  }
  const value = parsePacResult(pac);
  if (_sysCache.size >= SYS_CACHE_MAX) _sysCache.delete(_sysCache.keys().next().value as string);
  _sysCache.set(origin, { value, at: Date.now() });
  if (value) {
    _resolvedSystemProxyUrl = value;
  }
  return value;
}

/**
 * 为目标 URL 解析 dispatcher（bypass/none → undefined 直连）。
 */
async function getDispatcher(
  urlStr: string,
  { privacy = true }: { privacy?: boolean } = {},
): Promise<UndiciDispatcher | undefined> {
  const proxyUrl = await proxyForRequest(urlStr, privacy);
  if (!proxyUrl) return undefined;
  const dispatcher = getAgent(proxyUrl);
  if (!dispatcher && privacy && _privacy.enabled && privacyProtected(urlStr))
    throw new NetworkPrivacyError();
  return dispatcher;
}
async function proxyForRequest(urlStr: string, privacy = true): Promise<string | undefined> {
  if (privacy && _privacy.enabled && privacyProtected(urlStr)) {
    if (_privacy.phase !== 'ready' || !/^socks5:\/\/127\.0\.0\.1:\d+$/.test(_privacy.socksUrl))
      throw new NetworkPrivacyError();
    return _privacy.socksUrl;
  }
  if (!_config || _config.mode === 'none') return undefined;
  if (isBypassed(urlStr)) return undefined;
  let proxyUrl: string | null = null;
  if (_config.mode === 'manual') {
    proxyUrl = manualProxyFor(urlStr);
  } else if (_config.mode === 'system') {
    proxyUrl = await systemProxyFor(urlStr);
  }
  if (!proxyUrl) return undefined;
  return proxyUrl;
}

// A stream owns its transport so a policy change can abort that connection
// immediately without destroying the shared HTTP dispatcher or falling direct.
async function createWebSocketDispatcher(
  urlStr: string,
  { maxPayloadSize = 16 * 1024 * 1024 }: { maxPayloadSize?: number } = {},
): Promise<UndiciDispatcher> {
  const url = new URL(urlStr);
  if (!['ws:', 'wss:'].includes(url.protocol)) throw new Error('Unexpected WebSocket protocol');
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  const proxyUrl = await proxyForRequest(url.href);
  const undici = loadTransport();
  if (!undici) throw new Error('WebSocket transport unavailable');
  const options = { webSocketOptions: { maxPayloadSize, maxFragments: 8192 } };
  return proxyUrl
    ? new undici.ProxyAgent({ ...options, uri: proxyUrl })
    : new undici.Agent(options);
}

// Public-only reads keep the original HTTP Host and TLS identity while pinning
// the network destination. Managed Tor resolves on its own protected route.
async function publicWebDispatcher(urlStr: string): Promise<PublicWebDispatcher> {
  const undici = loadTransport();
  if (!undici) throw new Error('Public web transport unavailable');
  const url = new URL(urlStr);
  const route = await proxyForRequest(url.href);
  if (_privacy.enabled) return { dispatcher: await getDispatcher(url.href) };
  const { publicAddresses } = require('./services/public-web-addresses') as {
    publicAddresses(host: string): Promise<Array<{ address: string; family: number }>>;
  };
  if (!route) {
    const dispatcher = new undici.Agent({
      connect: {
        lookup(
          host: string,
          options: { family?: number; all?: boolean },
          done: (
            err: Error | null,
            address?: string | Array<{ address: string; family: number }>,
            family?: number,
          ) => void,
        ) {
          publicAddresses(host).then((answers) => {
            const allowed = options.family
              ? answers.filter((answer) => answer.family === options.family)
              : answers;
            if (!allowed.length) return done(Error('PUBLIC_HTTPS_NEWS_ADDRESS_REQUIRED'));
            if (options.all) return done(null, allowed);
            return done(null, allowed[0].address, allowed[0].family);
          }, done);
        },
      },
    });
    return { dispatcher, dispose: () => dispatcher.destroy() };
  }
  const proxy = new undici.ProxyAgent({ uri: route, requestTls: { servername: url.hostname } });
  let disposed = false;
  const dispatcher = new (class extends undici.Dispatcher {
    override dispatch(options: Record<string, unknown>, handler: UndiciHandler): boolean {
      publicAddresses(url.hostname)
        .then((answers) => {
          if (disposed) throw Error('Public web request ended');
          const address = answers.find((answer) => answer.family === 4) || answers[0];
          const host = address.family === 6 ? '[' + address.address + ']' : address.address;
          const input = options.headers;
          const headers: Record<string, unknown> = Object.create(null);
          if (Array.isArray(input)) {
            for (let i = 0; i < input.length; i += 2)
              headers[String(input[i]).toLowerCase()] = input[i + 1];
          } else
            for (const [key, value] of Object.entries((input || {}) as Record<string, unknown>))
              headers[key.toLowerCase()] = value;
          return proxy.dispatch(
            { ...options, origin: 'https://' + host, headers: { ...headers, host: url.host } },
            handler,
          );
        })
        .catch((error: unknown) => handler.onError(error));
      return true;
    }
  })();
  return {
    dispatcher,
    dispose: () => {
      disposed = true;
      return proxy.destroy();
    },
  };
}

// Tor must be bootstrapped before it can carry protected requests. This narrowly
// scoped downloader only reaches official, pinned Tor archives; AI/API requests
// cannot opt out of the privacy gate through a fetch option or bypass entry.
async function fetchTorRuntime(
  urlStr: string,
  init: Record<string, unknown> = {},
): Promise<Response> {
  const url = new URL(urlStr);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^https:\/\/(?:dist\.torproject\.org\/torbrowser|archive\.torproject\.org\/tor-package-archive\/torbrowser)\/[\w.-]+\/tor-expert-bundle-[\w.-]+\.tar\.gz$/.test(
      url.href,
    )
  )
    throw new Error('Unexpected Tor runtime download URL');
  const undici = loadTransport();
  if (!undici) throw new Error('Tor runtime download transport is unavailable');
  const dispatcher = await getDispatcher(url.href, { privacy: false });
  return undici.fetch(url.href, {
    ...init,
    redirect: 'error',
    ...(dispatcher ? { dispatcher } : {}),
  });
}

/**
 * 同步获取当前已解析的系统代理（可能为 null）。
 */
function getResolvedSystemProxyUrl(): string | null {
  return _resolvedSystemProxyUrl;
}

/**
 * 异步获取目标 URL 应使用的代理 URL（供 aria2/SMTP/Playwright 复用）。
 * @returns {Promise<string|null>}
 */
async function getProxyUrlForUrl(urlStr: string): Promise<string | null> {
  if (!_config || _config.mode === 'none') return null;
  if (isBypassed(urlStr)) return null;
  if (_config.mode === 'manual') return manualProxyFor(urlStr);
  if (_config.mode === 'system') return await systemProxyFor(urlStr);
  return null;
}

// ---- 全局 fetch 包装 ----

/**
 * 安装全局 fetch 代理包装（幂等）。
 * 之后主进程所有 fetch(url) 自动按 settings.proxy 选择 dispatcher。
 */
function install(): void {
  if (_installed) return;
  _installed = true;
  const defaultFetch = globalThis.fetch.bind(globalThis);
  // Capture the original fetch before installing the wrapper. Initialize the
  // dispatcher on first use, so startup does not pull in a second HTTP stack.
  let stack: FetchStack | undefined;
  function fetchStack(): FetchStack {
    if (stack) return stack;
    const undici = loadTransport();
    const undiciFetch = (undici?.fetch?.bind(undici) || defaultFetch) as UndiciFetch;
    // Redirects are dispatched independently by Undici. Recheck every origin so
    // a loopback redirect cannot leak an external request, and a protected URL
    // redirecting to the local backend does not send loopback through Tor.
    const directDispatcher = undici?.getGlobalDispatcher();
    const privacyDispatcher =
      undici &&
      new (class extends undici.Dispatcher {
        override dispatch(options: Record<string, unknown>, handler: UndiciHandler): boolean {
          Promise.resolve()
            .then(async () => {
              const target = new URL(options.path as string, options.origin as string).href;
              const dispatcher = await getDispatcher(target);
              (dispatcher || directDispatcher)!.dispatch(options, handler);
            })
            .catch((error: unknown) => handler.onError(error));
          return true;
        }
      })();
    stack = { undiciFetch, privacyDispatcher };
    return stack;
  }
  const wrapped = (async (
    input: unknown,
    init: Record<string, unknown> = {},
  ): Promise<Response> => {
    let target: string | null = null;
    if (typeof input === 'string') target = input;
    else if (input && typeof (input as { url?: unknown }).url === 'string')
      target = (input as { url: string }).url;
    else if (input instanceof URL) target = input.href;
    let dispatcher: UndiciDispatcher | undefined;
    try {
      dispatcher = target ? await getDispatcher(target) : undefined;
    } catch (error) {
      if (_privacy.enabled || (error as { code?: unknown }).code === 'CIBYP_PRIVACY_UNAVAILABLE')
        throw error;
      dispatcher = undefined;
    }
    // A normal direct request needs only Node's built-in fetch. Keep custom
    // dispatchers, foreign Request bodies and Tor redirects on their original
    // transport so each redirect is re-evaluated under the privacy policy.
    if (
      !_privacy.enabled &&
      !dispatcher &&
      !init?.dispatcher &&
      (typeof input === 'string' || input instanceof URL) &&
      (init?.body == null || typeof init.body === 'string')
    ) {
      return defaultFetch(input, init as RequestInit);
    }
    const { undiciFetch, privacyDispatcher } = fetchStack();
    if (_privacy.enabled) {
      try {
        return await undiciFetch(input, {
          ...init,
          ...(privacyDispatcher ? { dispatcher: privacyDispatcher } : { redirect: 'error' }),
        });
      } catch (error) {
        if ((error as { cause?: { code?: unknown } }).cause?.code === 'CIBYP_PRIVACY_UNAVAILABLE')
          throw (error as { cause?: unknown }).cause;
        throw error;
      }
    }
    if (dispatcher) {
      return undiciFetch(input, { ...init, dispatcher: init?.dispatcher || dispatcher });
    }
    return undiciFetch(input, init);
  }) as unknown as typeof fetch & { __cibypProxiedFetch?: boolean };
  // 保持原属性（便于诊断与避免误判）
  try {
    Object.defineProperty(wrapped, 'name', { value: 'proxiedFetch' });
    wrapped.__cibypProxiedFetch = true;
  } catch {
    /* ignore */
  }
  globalThis.fetch = wrapped;
  console.log('[Proxy] main-process fetch proxy wrapper enabled (undici dispatcher)');
}

/**
 * 包装是否已安装。
 */
function isInstalled(): boolean {
  return _installed;
}

// ---- 环境变量（子进程继承） ----

/**
 * 按当前代理配置设置/清除子进程可继承的代理环境变量。
 * manual → 用户值；system → 最近一次解析结果（如有）；none → 清除。
 */
function applyEnv(): void {
  const keys = ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy'];
  const clear = (): void => {
    for (const k of keys) delete process.env[k];
  };
  if (!_config || _config.mode === 'none') {
    clear();
    return;
  }

  const config = _config as ProxyConfig;
  let proxyUrl: string | null = null;
  if (config.mode === 'manual') {
    proxyUrl = normalizeProxyUrl(config.https || config.http);
  } else if (config.mode === 'system') {
    proxyUrl = _resolvedSystemProxyUrl || null;
  }
  if (!proxyUrl) {
    clear();
    return;
  }
  // undici/aria2 用 socks5://；npm/curl 也接受 socks5://（npm ≥6 支持 socks 代理）
  process.env.HTTP_PROXY = proxyUrl;
  process.env.http_proxy = proxyUrl;
  process.env.HTTPS_PROXY = proxyUrl;
  process.env.https_proxy = proxyUrl;
  const noProxy = ['localhost', '127.0.0.1', '::1'];
  const bypass = String(config.bypass || '')
    .split(/[,;\s]+/)
    .filter(Boolean);
  process.env.NO_PROXY = [...noProxy, ...bypass].join(',');
  process.env.no_proxy = process.env.NO_PROXY;
}

// ---- 配置应用 ----

/**
 * 应用代理配置（由 applyProxySettings 调用）。
 * 清空缓存与 agent 池（旧连接由 GC/服务器超时回收）。
 * @param {object} proxy - settings.proxy
 * @param {object} [hooks] - { onSystemResolved?: Function }
 */
async function setConfig(
  proxy: ProxyInput | null | undefined,
  hooks: SetConfigHooks = {},
): Promise<void> {
  const cfg: ProxyConfig = {
    mode: (proxy?.mode || 'system') as string,
    http: (proxy?.http || '') as string,
    https: (proxy?.https || '') as string,
    bypass: (proxy?.bypass || 'localhost,127.0.0.1') as string,
  };
  _config = cfg;
  _sysCache.clear();
  clearAgentCache();
  policyChanged();
  _resolvedSystemProxyUrl = null;
  // 预解析一次代表性 URL，填充 _resolvedSystemProxyUrl（供 env/aria2/SMTP 同步读取）
  if (cfg.mode === 'system') {
    try {
      const resolved = await getProxyUrlForUrl('https://opencode.ai/');
      if (hooks.onSystemResolved) hooks.onSystemResolved(resolved);
    } catch {
      /* ignore */
    }
  } else if (cfg.mode === 'manual') {
    _resolvedSystemProxyUrl = normalizeProxyUrl(cfg.https || cfg.http);
  }
  applyEnv();
}

const resolveStreamProxy = (url: string): Promise<string | undefined> => proxyForRequest(url);

export = {
  install,
  isInstalled,
  setConfig,
  getDispatcher,
  createWebSocketDispatcher,
  publicWebDispatcher,
  resolveStreamProxy,
  onPolicyChange,
  getProxyUrlForUrl,
  getResolvedSystemProxyUrl,
  normalizeProxyUrl,
  applyEnv,
  setPrivacy,
  NetworkPrivacyError,
  fetchTorRuntime,
  setSystemProxyResolver,
  _test,
};
