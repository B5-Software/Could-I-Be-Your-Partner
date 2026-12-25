/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * DeepSeek 插件管理器：安装/卸载/启停/配置 + 清单存储（plugins.json）。
 * 插件目录：<dataDir>/plugins/<id>/
 *   - 本地目录安装：拷贝源码（跳过 node_modules/.git）
 *   - npm/GitHub/tgz：npm CLI 安装（需要网络）
 * 依赖 shim：把 CIBYP 自研的 @deepseek-ai/dsh-tools / cordis shim 与
 * 真实 schemastery 以 symlink 放进插件的 node_modules，实现零配置离线兼容。
 */

'use strict';

const fs = require('fs') as typeof import('fs');
const path = require('path') as typeof import('path');
const { nodeModulesPath } = require('../../shared/repo-paths') as {
  nodeModulesPath(...segments: string[]): string;
};
const { spawn, spawnSync } = require('child_process') as typeof import('child_process');

interface PackageDsh {
  runtime?: unknown;
  bundle?: { patch?: unknown } | null;
  [key: string]: unknown;
}
interface PackageJsonLike {
  name?: string;
  version?: string;
  description?: string;
  main?: unknown;
  exports?: unknown;
  dsh?: PackageDsh | null;
  dependencies?: Record<string, unknown> | null;
  [key: string]: unknown;
}
interface YamlTypeOptions {
  kind: string;
  resolve: (data: string) => boolean;
  construct: (data: unknown) => unknown;
}
interface YamlModule {
  Type: new (tag: string, options: YamlTypeOptions) => unknown;
  DEFAULT_SCHEMA: { extend(types: unknown[]): unknown };
  load(input: string, options?: { schema?: unknown }): unknown;
}
interface NpmOutput {
  type: string;
  line: string;
  [key: string]: unknown;
}
interface NpmRunOptions {
  cmd?: string;
  env?: NodeJS.ProcessEnv;
  timeout?: number;
  onOutput?: (payload: NpmOutput) => void;
}
interface NpmResult {
  status: number | null;
  error: Error | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}
interface ProgressPayload {
  stage: string;
  source?: string;
  line?: string;
  [key: string]: unknown;
}
interface InstallSource {
  type?: string;
  ref?: string;
  [key: string]: unknown;
}
interface InstallHooks {
  onProgress?: (payload: ProgressPayload) => void;
  [key: string]: unknown;
}
type InstallError = Error & { catalog?: string[]; catalogKind?: string };
interface PatchRow {
  id: string;
  name: string;
  config: unknown;
  disabled: boolean;
}
interface BundlePatchResult {
  file?: string | null;
  rows: PatchRow[];
}
interface PluginSource {
  type?: string;
  ref?: string;
  [key: string]: unknown;
}
interface PluginTool {
  name?: unknown;
  description?: unknown;
  schema?: unknown;
  compatTier?: unknown;
  [key: string]: unknown;
}
interface PluginRecord {
  id: string;
  name: string;
  version: string;
  description: string;
  source: PluginSource;
  installDir: string;
  entry: string;
  config: Record<string, unknown>;
  bundlePatch: BundlePatchResult;
  runtime: string;
  enabled: boolean;
  compatTier: string;
  compatIssues: string[];
  toolCount: number;
  tools?: PluginTool[];
}
interface VmServiceLike {
  runtime: { location?: string; [key: string]: unknown };
  emergencyHost?: unknown;
  [key: string]: unknown;
}
interface ActiveToolJob {
  pluginId?: string;
  [key: string]: unknown;
}
interface AgentsServiceLike {
  sync(entries: unknown[]): Promise<unknown>;
  metadata?: Map<string, unknown>;
  get(key: unknown): unknown;
  beforeRequest(
    agent: unknown,
    messages: unknown,
    options: unknown,
  ): Promise<{ messages: unknown; options: unknown }>;
  turnStopping(id: string): Promise<{ contexts?: unknown[] }> | { contexts?: unknown[] };
  consumeRuntimeEvent(event: unknown): void;
}
interface LoadedPluginLike {
  ok?: boolean;
  error?: string;
  tools?: PluginTool[];
  issues?: string[];
  [key: string]: unknown;
}
interface PluginHostLike {
  initialized?: boolean;
  _initializing?: boolean;
  agentsService?: AgentsServiceLike | null;
  _activeTools?: Map<string, Iterable<ActiveToolJob>>;
  init(...args: unknown[]): Promise<unknown>;
  initSessions(...args: unknown[]): Promise<unknown>;
  unloadPlugin(id: string): Promise<unknown>;
  loadPlugin(
    id: string,
    entry: string,
    options: { name?: string; config?: Record<string, unknown> },
  ): Promise<LoadedPluginLike>;
  surfaceTool(
    toolName: string,
    sessionKey?: unknown,
  ): { pluginId: string; name: string } | null | undefined;
  callTool(
    pluginId: string,
    toolName: string,
    args: unknown,
    execCtx: Record<string, unknown>,
  ): Promise<unknown>;
  dispose(): Promise<unknown>;
  [key: string]: unknown;
}
interface PluginManagerOptions {
  getVmService?: () => VmServiceLike | null | undefined;
  skills?: unknown;
  transport?: unknown;
  getSettings?: unknown;
  applyTimeoutMs?: unknown;
  [key: string]: unknown;
}
interface HostOptions {
  dataDir?: string;
  manifestPath?: string;
  setPluginConfig?: (id: string, value: unknown) => Promise<void> | void;
  skills?: unknown;
  transport?: unknown;
  getSettings?: unknown;
  applyTimeoutMs?: unknown;
  getVmService?: () => VmServiceLike | null | undefined;
  agentsService?: AgentsServiceLike | null;
  [key: string]: unknown;
}
interface AgentEntry {
  key: string;
  [key: string]: unknown;
}
function errorMessage(error: unknown): string {
  return (error as { message?: string }).message as string;
}

let cachedShims: Record<string, string> | null = null;
function getShims(): Record<string, string> {
  if (cachedShims) return cachedShims;
  cachedShims = {
    '@deepseek-ai/dsh-tools': path.join(__dirname, 'shims', 'dsh-tools'),
    '@deepseek-ai/cordis': path.join(__dirname, 'shims', 'cordis'),
    ...Object.fromEntries(
      Object.keys(require('./sdk-catalog'))
        .filter((name) => !['cordis', 'schemastery', 'dsh-tools'].includes(name))
        .map((name) => ['@deepseek-ai/' + name, nodeModulesPath('@deepseek-ai', name)]),
    ),
    '@deepseek-ai/schemastery': nodeModulesPath('@deepseek-ai', 'schemastery'),
  };
  return cachedShims;
}

// ---- workspace:* 协议清理 ----
// npm 不认识 pnpm/yarn monorepo 的 workspace: 协议（EUNSUPPORTEDPROTOCOL）。
// 对以仓库源码方式安装的插件（GitHub tarball），在 npm install 前清理：
//  - devDependencies 里的 workspace:* 直接删除（运行时不需要，且 npm 校验阶段也会解析）
//  - dependencies/optional/peer 里的 workspace:* 删除并记录告警（此类内部包无法独立解析，
//    强行改成 registry 版本只会 E404；删除后若插件运行时 import 会在加载阶段给出明确的模块缺失错误）
function sanitizeWorkspaceSpecs(pkg: unknown): string[] {
  const removed: string[] = [];
  for (const field of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
    'peerDependencies',
  ]) {
    const deps =
      pkg && typeof pkg === 'object' ? (pkg as Record<string, unknown>)[field] : undefined;
    if (deps && typeof deps === 'object') {
      const depsRecord = deps as Record<string, unknown>;
      for (const key of Object.keys(deps)) {
        if (
          typeof depsRecord[key] === 'string' &&
          (depsRecord[key] as string).startsWith('workspace:')
        ) {
          delete depsRecord[key];
          removed.push(`${field}.${key}`);
        }
      }
    }
  }
  return removed;
}

// ---- dsh.bundle.patch 解析 ----
// 受限 !!js 求值：只支持 process.env.X / process.platform / process.cwd() /
// 字面量 / ?? / ?: / + 拼接（官方补丁文件里的全部形态）。
function evalJsPatchExpr(src: unknown): unknown {
  const s = String(src).trim();
  let i = 0;
  const skipWs = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  const parsePrimary = (): unknown => {
    skipWs();
    if (s.startsWith('process.env.', i)) {
      i += 'process.env.'.length;
      let name = '';
      while (i < s.length && /[A-Za-z0-9_]/.test(s[i])) name += s[i++];
      return process.env[name];
    }
    if (s.startsWith('process.platform', i)) {
      i += 'process.platform'.length;
      return process.platform;
    }
    if (s.startsWith('process.cwd()', i)) {
      i += 'process.cwd()'.length;
      return process.cwd();
    }
    if (s.startsWith('undefined', i)) {
      i += 9;
      return undefined;
    }
    if (s.startsWith('null', i)) {
      i += 4;
      return null;
    }
    if (s.startsWith('true', i)) {
      i += 4;
      return true;
    }
    if (s.startsWith('false', i)) {
      i += 5;
      return false;
    }
    if (s[i] === '"' || s[i] === "'") {
      const q = s[i++];
      let out = '';
      while (i < s.length && s[i] !== q) {
        if (s[i] === '\\' && s[i + 1] === q) {
          out += q;
          i += 2;
        } else out += s[i++];
      }
      i++;
      return out;
    }
    if (/[-0-9]/.test(s[i] || '')) {
      let num = '';
      if (s[i] === '-') num += s[i++];
      while (i < s.length && /[0-9.]/.test(s[i])) num += s[i++];
      return parseFloat(num);
    }
    if (s[i] === '(') {
      i++;
      const v = parseExpr();
      skipWs();
      if (s[i] === ')') i++;
      return v;
    }
    throw new Error(`不支持的 !!js 片段: ${src}`);
  };
  const parseConcat = (): unknown => {
    let v = parsePrimary();
    skipWs();
    while (s[i] === '+') {
      i++;
      v = String(v) + String(parsePrimary());
      skipWs();
    }
    return v;
  };
  const parseOr = (): unknown => {
    let v = parseConcat();
    skipWs();
    while (s.startsWith('??', i)) {
      i += 2;
      const r = parseConcat();
      v = v == null ? r : v;
      skipWs();
    }
    return v;
  };
  const parseExpr = (): unknown => {
    let v = parseOr();
    skipWs();
    if (s.startsWith('===', i) || s.startsWith('==', i)) {
      const op = s.startsWith('===', i) ? 3 : 2;
      i += op;
      const r = parseOr();
      v = op === 3 ? v === r : v == r;
      skipWs();
    }
    if (s[i] === '?') {
      i++;
      const a = parseExpr();
      skipWs();
      if (s[i] === ':') i++;
      const b = parseExpr();
      return v ? a : b;
    }
    return v;
  };
  const out = parseExpr();
  skipWs();
  if (i !== s.length) throw new Error(`无法完整解析 !!js: ${src}`);
  return out;
}

function evaluatePatchValue(value: unknown): unknown {
  if (
    value &&
    typeof value === 'object' &&
    Object.prototype.hasOwnProperty.call(value, '__jsExpr')
  ) {
    return evalJsPatchExpr((value as { __jsExpr?: unknown }).__jsExpr);
  }
  if (Array.isArray(value)) return value.map(evaluatePatchValue);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>))
      out[k] = evaluatePatchValue(v);
    return out;
  }
  return value;
}

/** 读取并解析插件的 dsh.bundle.patch（YAML 组合补丁）。 */
function readBundlePatch(installDir: string, pkg: unknown): BundlePatchResult {
  const pkgValue = pkg as PackageJsonLike | null | undefined;
  const patchRel = pkgValue && pkgValue.dsh && pkgValue.dsh.bundle && pkgValue.dsh.bundle.patch;
  if (typeof patchRel !== 'string') return { rows: [] };
  const patchFile = path.resolve(installDir, patchRel);
  if (!fs.existsSync(patchFile)) return { file: patchRel, rows: [] };
  const yaml = require('js-yaml') as YamlModule;
  const JS_EXPR_TYPE = new yaml.Type('tag:yaml.org,2002:js', {
    kind: 'scalar',
    resolve: () => true,
    construct: (data) => ({ __jsExpr: data }),
  });
  const BUNDLE_YAML_SCHEMA = yaml.DEFAULT_SCHEMA.extend([JS_EXPR_TYPE]);
  const doc = yaml.load(fs.readFileSync(patchFile, 'utf8'), { schema: BUNDLE_YAML_SCHEMA });
  const rows: PatchRow[] = [];
  for (const item of Array.isArray(doc) ? doc : []) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.insert)) {
      for (const row of item.insert) {
        if (row && row.id)
          rows.push({
            id: row.id,
            name: row.name || row.id,
            config: evaluatePatchValue(row.config || {}),
            disabled: false,
          });
      }
    } else if (item.id) {
      rows.push({
        id: item.id,
        name: item.name || item.id,
        config: evaluatePatchValue(item.config || {}),
        disabled: !!item.disabled,
      });
    }
  }
  return { file: patchRel, rows };
}

/**
 * 修复旧版安装器造成的 react 覆盖坏状态：
 * 旧合并逻辑曾把平铺的 react@18 覆盖进插件根目录，导致 Ink 的
 * `react/compiler-runtime` 子路径丢失。这里用 npm pack 直接解压
 * react 19.2.x 到插件根，不经过 npm 重解析（避免连带剪掉 peer 依赖）。
 */
function repairReactRuntime(installDir: string, pkg: PackageJsonLike | null | undefined): boolean {
  const reactDir = path.join(installDir, 'node_modules', 'react');
  const reactJson = path.join(reactDir, 'package.json');
  if (!fs.existsSync(reactJson)) return false;
  let reactPkg: Record<string, unknown>;
  try {
    reactPkg = JSON.parse(fs.readFileSync(reactJson, 'utf8')) as Record<string, unknown>;
  } catch {
    return false;
  }
  const reactExports = reactPkg.exports as Record<string, unknown> | null | undefined;
  const hasCompilerRuntime = reactExports && reactExports['./compiler-runtime'];
  if (hasCompilerRuntime) return false;
  const want = pkg && pkg.dependencies && pkg.dependencies.react;
  if (typeof want !== 'string' || !/^[\^~]?19(\.|$)/.test(want)) return false;
  const packDir = fs.mkdtempSync(path.join(installDir, '.react-repair-'));
  try {
    const r = spawnSync('npm', ['pack', 'react@' + want, '--pack-destination', packDir], {
      encoding: 'utf8',
      timeout: 120000,
      shell: process.platform === 'win32',
      windowsHide: true,
    });
    const m = String(r.stdout || '').match(/react-\d+\.\d+\.\d+\.tgz/);
    if (r.status !== 0 || !m) return false;
    const tgz = path.join(packDir, m[0]);
    fs.rmSync(reactDir, { recursive: true, force: true });
    fs.mkdirSync(reactDir, { recursive: true });
    const x = spawnSync('tar', ['-xzf', tgz, '-C', reactDir, '--strip-components=1'], {
      encoding: 'utf8',
      timeout: 60000,
      windowsHide: true,
    });
    if (x.status !== 0) return false;
    const fixed = JSON.parse(fs.readFileSync(reactJson, 'utf8')) as Record<string, unknown>;
    const fixedExports = fixed.exports as Record<string, unknown> | null | undefined;
    return !!(fixedExports && fixedExports['./compiler-runtime']);
  } catch (e) {
    console.warn('[DS Plugins] react repair failed:', errorMessage(e));
    return false;
  } finally {
    try {
      fs.rmSync(packDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

/**
 * 交互式终端插件（TUI 前端门）检测：入口树中出现
 * process.stdout.isTTY 守卫 + render/ink 痕迹即判定。
 * CIBYP 是 GUI 宿主，跳过 apply：既不在用户终端渲染 ANSI，
 * 也不会因常驻事件循环触发挂起超时。
 */
function isInteractiveTuiPlugin(dir: string): boolean {
  try {
    let hasTty = false;
    let hasRender = false;
    const walk = (d: string, depth: number) => {
      if (depth > 3 || (hasTty && hasRender)) return;
      for (const name of fs.readdirSync(d)) {
        if (hasTty && hasRender) return;
        if (name === 'node_modules' || name === '.git') continue;
        const p = path.join(d, name);
        let st: ReturnType<typeof fs.statSync>;
        try {
          st = fs.statSync(p);
        } catch {
          continue;
        }
        if (st.isDirectory()) walk(p, depth + 1);
        else if (/\.(js|mjs|cjs)$/.test(name)) {
          const s = fs.readFileSync(p, 'utf8');
          if (s.includes('process.stdout.isTTY')) hasTty = true;
          if (s.includes('render(') || s.includes('ink')) hasRender = true;
        }
      }
    };
    walk(dir, 0);
    return hasTty && hasRender;
  } catch {
    return false;
  }
}

/** 抓取文本（curl 遵循系统代理配置）。 */
function fetchText(url: string): string {
  const r = spawnSync('curl', ['-fsSL', '--connect-timeout', '15', '--max-time', '30', url], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 8 * 1024 * 1024,
  });
  return r.status === 0 ? String(r.stdout || '') : '';
}

/** 从 awesome 目录文本提取可安装的 GitHub 插件仓库。 */
function extractCatalogRepos(text: string, self: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const blockedOwners = new Set([
    'topics',
    'features',
    'orgs',
    'github',
    'sponsors',
    'settings',
    'about',
    'login',
    'signup',
    'marketplace',
    'explore',
    'notifications',
    'collections',
    'events',
    'discussions',
  ]);
  const blockedRepos = new Set(['hub', 'issues', 'discussions', 'topics']);
  const re = /github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const repo = m[1];
    const [owner, name] = repo.split('/');
    if (!name || blockedOwners.has(owner) || blockedRepos.has(name)) continue;
    if (repo.toLowerCase() === String(self).toLowerCase()) continue;
    if (repo.startsWith('deepseek-ai/')) continue;
    const key = repo.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(repo);
  }
  return out;
}

/** 分类无法 npm 安装的 GitHub 仓库：awesome 目录 / 普通非插件仓库。 */
function classifyGithubRepo(spec: string): { kind: string; repos: string[] } {
  const repo = String(spec)
    .replace(/^github:/, '')
    .replace(/\.git(#.*)?$/, (_match, hash) => hash || '');
  for (const file of ['CATALOG.md', 'README.md', 'README.zh-CN.md']) {
    for (const branch of ['HEAD', 'main', 'master']) {
      const text = fetchText(`https://raw.githubusercontent.com/${repo}/${branch}/${file}`);
      if (!text) continue;
      if (/awesome|dsh-plugin|插件目录|catalog/i.test(text.slice(0, 4000))) {
        return { kind: 'catalog', repos: extractCatalogRepos(text, repo) };
      }
      return { kind: 'not-a-package', repos: [] };
    }
  }
  return { kind: 'not-a-package', repos: [] };
}

/**
 * 异步执行 npm（不再使用 spawnSync：安装可能耗时数分钟，同步等待会
 * 阻塞主进程事件循环，导致整个窗口无响应）。
 * @returns {Promise<{status: number|null, error: Error|null, stdout: string, stderr: string, timedOut: boolean}>}
 */
function runNpmAsync(args: string[], opts: NpmRunOptions = {}): Promise<NpmResult> {
  return new Promise((resolve) => {
    const child = spawn(opts.cmd || 'npm', args, {
      env: opts.env || process.env,
      shell: process.platform === 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const emit = (chunk: unknown, isErr: boolean) => {
      const text = String(chunk || '');
      if (isErr) stderr += text;
      else stdout += text;
      if (typeof opts.onOutput === 'function') {
        const line = text.replace(/\r?\n$/, '').trim();
        if (line) opts.onOutput({ type: 'npm', line });
      }
    };
    child.stdout!.on('data', (c: unknown) => emit(c, false));
    child.stderr!.on('data', (c: unknown) => emit(c, true));
    const timer = setTimeout(
      () => {
        timedOut = true;
        try {
          child.kill('SIGKILL');
        } catch {
          /* ignore */
        }
      },
      Math.max(5000, opts.timeout || 300000),
    );
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ status: null, error: e, stdout, stderr, timedOut });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ status: code, error: null, stdout, stderr, timedOut });
    });
  });
}

class PluginManager {
  declare getVmService?: (() => VmServiceLike | null | undefined) | undefined;
  declare dataDir: string;
  declare pluginsDir: string;
  declare manifestPath: string;
  declare _hostOptions: HostOptions;
  declare _host: PluginHostLike | null;
  declare _pendingAgentEntries: AgentEntry[] | null;
  declare plugins: PluginRecord[];
  declare vmOptions: HostOptions;
  declare configReloads: Map<string, ReturnType<typeof setTimeout>>;
  declare disposed?: boolean;
  constructor(dataDir: string, options: PluginManagerOptions = {}) {
    this.getVmService = options.getVmService;
    this.dataDir = dataDir;
    this.pluginsDir = path.join(dataDir, 'plugins');
    this.manifestPath = path.join(dataDir, 'plugins.json');
    this._hostOptions = {
      ...options,
      dataDir,
      manifestPath: this.manifestPath,
      setPluginConfig: async (id, value) => {
        const record = this.plugins.find((p) => p.id === id);
        if (!record) throw new Error('Unknown plugin: ' + id);
        record.config = value as Record<string, unknown>;
        this.save();
        // Persist before acknowledgement. Reload after the requesting tool returns,
        // rather than disposing the caller while it is waiting for this write.
        const reload = async () => {
          if (this.disposed) return;
          const active = [...(this._host?._activeTools?.values() || [])].some((jobs) =>
            [...jobs].some((job) => job.pluginId === id),
          );
          const guestActive = await require('../vm/plugin-runtime-client')
            .busy(this.getVmService?.(), id)
            .catch(() => false);
          if (this.disposed) return;
          if (active || guestActive) {
            this.configReloads.set(id, setTimeout(reload, 100));
            return;
          }
          this.configReloads.delete(id);
          this.refreshPlugin(id).catch((error) =>
            console.warn('[DS Plugins] config reload failed:', errorMessage(error)),
          );
        };
        clearTimeout(this.configReloads.get(id));
        this.configReloads.set(id, setTimeout(reload, 100));
      },
      skills: options.skills || null,
      transport: options.transport || null,
      getSettings: options.getSettings || null,
      applyTimeoutMs: options.applyTimeoutMs || null,
    };
    this._host = null;
    this._pendingAgentEntries = null;
    this.plugins = [];
    this.vmOptions = { ...this._hostOptions, agentsService: null };
    this.configReloads = new Map();
  }

  get host(): PluginHostLike {
    if (!this._host) {
      const { PluginHost } = require('./plugin-host');
      const host = new PluginHost(this._hostOptions) as PluginHostLike;
      const flushPendingAgents = async () => {
        if (!this._pendingAgentEntries) return;
        const pending = this._pendingAgentEntries;
        this._pendingAgentEntries = null;
        this.vmOptions.agentsService = host.agentsService;
        if (host.agentsService) await host.agentsService.sync(pending);
      };
      const origInit = host.init.bind(host);
      host.init = async (...args) => {
        const res = await origInit(...args);
        await flushPendingAgents();
        return res;
      };
      const origInitSessions = host.initSessions.bind(host);
      host.initSessions = async (...args) => {
        const res = await origInitSessions(...args);
        await flushPendingAgents();
        return res;
      };
      this._host = host;
    }
    return this._host;
  }

  set host(value: PluginHostLike | null) {
    this._host = value;
  }

  hasActiveHost(): boolean {
    return Boolean(this._host?.initialized);
  }

  get agentsService(): AgentsServiceLike | null {
    return this._host?.agentsService || null;
  }

  /** 渲染进程会话元数据同步到宿主 agents/sessions seam。 */
  async syncAgents(entries: unknown) {
    const list: AgentEntry[] = Array.isArray(entries) ? (entries as AgentEntry[]) : [];
    const hasEnabled = this.plugins.some((plugin) => plugin.enabled);
    if (!this._host && !hasEnabled) {
      this._pendingAgentEntries = list;
      const service = this.getVmService?.();
      if (service?.runtime?.location === 'vm' && !service.emergencyHost) {
        const vmClient = require('../vm/plugin-runtime-client');
        await vmClient.notify(
          service,
          'agents',
          vmClient.agents(
            {
              agentsService: {
                metadata: new Map(list.map((e): [string, AgentEntry] => [e.key, e])),
              },
            },
            service,
          ),
        );
      }
      return;
    }
    this._pendingAgentEntries = null;
    if (hasEnabled || this.host._initializing) await this.host.init();
    else await this.host.initSessions();
    this.vmOptions.agentsService = this.host.agentsService;
    const service = this.getVmService?.();
    if (service?.runtime?.location === 'vm' && !service.emergencyHost) {
      const vmClient = require('../vm/plugin-runtime-client');
      await vmClient.notify(
        service,
        'agents',
        vmClient.agents(
          {
            agentsService: {
              metadata: new Map(list.map((e): [string, AgentEntry] => [e.key, e])),
            },
          },
          service,
        ),
      );
    }
    if (this.host.agentsService) {
      await this.host.agentsService.sync(list);
    }
  }

  init(): this {
    try {
      fs.mkdirSync(this.pluginsDir, { recursive: true });
    } catch {
      /* ignore */
    }
    let raw: { plugins?: unknown } = {};
    try {
      raw = JSON.parse(fs.readFileSync(this.manifestPath, 'utf-8')) as { plugins?: unknown };
    } catch {
      /* ignore */
    }
    this.plugins = Array.isArray(raw.plugins) ? (raw.plugins as PluginRecord[]) : [];
    return this;
  }

  save(): void {
    try {
      fs.writeFileSync(
        this.manifestPath,
        JSON.stringify({ plugins: this.plugins }, null, 2),
        'utf-8',
      );
    } catch (e) {
      throw new Error(`保存插件清单失败: ${errorMessage(e)}`);
    }
  }

  _slug(name: unknown): string {
    return (
      String(name || 'plugin')
        .toLowerCase()
        .replace(/^@/, '')
        .replace(/[/\\]+/g, '-')
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 80) || 'plugin'
    );
  }

  _readPackage(dir: string): PackageJsonLike & { name: string } {
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) throw new Error('插件目录缺少 package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as PackageJsonLike;
    if (!pkg.name) throw new Error('package.json 缺少 name');
    return pkg as PackageJsonLike & { name: string };
  }

  _resolveEntry(dir: string, pkg: PackageJsonLike): string {
    const candidates: string[] = [];
    if (typeof pkg.main === 'string') candidates.push(pkg.main);
    if (
      pkg.exports &&
      typeof pkg.exports === 'object' &&
      (pkg.exports as Record<string, unknown>)['.']
    ) {
      const exp = (pkg.exports as Record<string, unknown>)['.'];
      if (typeof exp === 'string') candidates.push(exp);
      else if (
        exp &&
        (typeof (exp as Record<string, unknown>).import === 'string' ||
          typeof (exp as Record<string, unknown>).default === 'string' ||
          typeof (exp as Record<string, unknown>).require === 'string')
      ) {
        const expRecord = exp as Record<string, unknown>;
        candidates.push((expRecord.import || expRecord.default || expRecord.require) as string);
      }
    }
    candidates.push('lib/index.js', 'lib/index.mjs', 'dist/index.js', 'index.js', 'index.mjs');
    for (const c of candidates) {
      const full = path.resolve(dir, c);
      if (fs.existsSync(full)) return full;
    }
    throw new Error('找不到插件入口（main/exports/index）');
  }

  _ensureShims(installDir: string): void {
    const nm = path.join(installDir, 'node_modules');
    const scope = path.join(nm, '@deepseek-ai');
    try {
      fs.mkdirSync(scope, { recursive: true });
    } catch {
      /* ignore */
    }
    for (const [name, target] of Object.entries(getShims())) {
      const dest = path.join(scope, name.replace('@deepseek-ai/', ''));
      try {
        // cordis 必须强制指向 CIBYP shim：npm 安装会顺带装真实的 cordis peer，
        // 若任其存在，插件的 Context/Service 会与宿主不同实例，class extends Service
        // 的 instanceof 判断即失效。其余包（dsh-tools/schemastery）优先用真实实现，
        // 覆盖范围更广。
        // Service definitions and scope symbols must share the host's SDK instance.
        if (fs.existsSync(dest) && fs.realpathSync(dest) !== fs.realpathSync(target)) {
          const relative = path.relative(path.resolve(nm), path.resolve(dest));
          if (relative.startsWith('..') || path.isAbsolute(relative))
            throw new Error('Invalid SDK shim target');
          fs.rmSync(dest, { recursive: true, force: true });
        }
        if (!fs.existsSync(dest)) this._linkOrCopy(target, dest);
      } catch {
        /* ignore：权限或平台限制 */
      }
    }
  }

  _linkOrCopy(target: string, dest: string): void {
    try {
      fs.symlinkSync(target, dest, process.platform === 'win32' ? 'junction' : 'dir');
      return;
    } catch {
      /* Windows 无 symlink 权限时回退复制 */
    }
    try {
      fs.cpSync(target, dest, { recursive: true, dereference: true });
    } catch {
      /* ignore */
    }
  }

  /** 从安装 spec 中提取包名（npm/github/tgz/git URL 均适用）。 */
  _parseSpecName(spec: unknown): string {
    let s = String(spec || '')
      .trim()
      .replace(/^npm:/, '')
      .replace(/^github:/, '')
      .replace(/^git\+?/, '')
      .replace(/\.git(#.*)?$/, (_match, hash) => hash || '');
    s = s.split(/[?#]/)[0];
    if (s.startsWith('@')) {
      const parts = s.split('/');
      if (parts.length >= 2) return `${parts[0]}/${parts[1].split('@')[0]}`;
    }
    return s.split('/').pop()!.split('@')[0] || s;
  }

  /**
   * 在 npm 安装产物中定位真正的插件包目录。
   * 优先读取 npm --save 写入 tmpDir/package.json 的根依赖名（GitHub 仓库名
   * 与包名不一致时也准确）；其次按 spec 名做大小写不敏感匹配；最后退化为
   * “唯一候选”。
   */
  _findInstalledPkg(tmpDir: string, spec: string): string | null {
    const nm = path.join(tmpDir, 'node_modules');
    if (!fs.existsSync(nm)) return null;
    const candidates: string[] = [];
    const walk = (dir: string) => {
      for (const name of fs.readdirSync(dir)) {
        const full = path.join(dir, name);
        let st: ReturnType<typeof fs.statSync>;
        try {
          st = fs.statSync(full);
        } catch {
          continue;
        }
        if (!st.isDirectory()) continue;
        if (name.startsWith('@')) {
          walk(full);
          continue;
        }
        if (name === '.bin') continue;
        if (fs.existsSync(path.join(full, 'package.json'))) candidates.push(full);
      }
    };
    walk(nm);
    if (!candidates.length) return null;
    const byName = new Map<string, string>();
    for (const c of candidates) {
      try {
        const p = JSON.parse(fs.readFileSync(path.join(c, 'package.json'), 'utf8')) as {
          name?: string;
        };
        if (p && p.name) byName.set(p.name, c);
      } catch {
        /* ignore */
      }
    }
    try {
      const rootPkg = JSON.parse(fs.readFileSync(path.join(tmpDir, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, unknown> | null;
      };
      const deps = rootPkg.dependencies || {};
      for (const key of Object.keys(deps)) {
        if (byName.has(key)) return byName.get(key)!;
      }
    } catch {
      /* ignore */
    }
    const wanted = this._parseSpecName(spec);
    const named = candidates.filter((c) => {
      try {
        return (
          String(
            (
              JSON.parse(fs.readFileSync(path.join(c, 'package.json'), 'utf8')) as {
                name?: unknown;
              }
            ).name || '',
          ).toLowerCase() === wanted.toLowerCase()
        );
      } catch {
        return false;
      }
    });
    if (named.length) return named[0];
    return candidates.length === 1 ? candidates[0] : null;
  }

  /**
   * 安装插件。source: { type: 'local'|'npm'|'github'|'tgz', ref }
   */
  async install(source: InstallSource | null | undefined, hooks: InstallHooks = {}) {
    const type = source?.type || 'local';
    const ref = String(source?.ref || '').trim();
    if (!ref) throw new Error('缺少安装来源');
    const progress = (payload: ProgressPayload) => {
      if (typeof hooks.onProgress === 'function') {
        try {
          hooks.onProgress(payload);
        } catch {
          /* ignore */
        }
      }
    };
    progress({ stage: 'start', source: type, ref });
    let installDir: string | null = null;
    let pkg: PackageJsonLike | null = null;

    if (type === 'local') {
      progress({ stage: 'copy', source: type });
      const srcDir = path.resolve(ref);
      if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory())
        throw new Error('本地插件目录不存在');
      pkg = this._readPackage(srcDir);
      const id = this._slug(pkg.name);
      if (this.plugins.some((p) => p.id === id)) throw new Error(`插件已安装：${id}`);
      installDir = path.join(this.pluginsDir, id);
      fs.mkdirSync(installDir, { recursive: true });
      this._copyDir(srcDir, installDir);
    } else {
      // npm / github / tgz：先装到一个临时定位目录再解析
      progress({ stage: 'npm', source: type });
      const tmpDir = fs.mkdtempSync(path.join(this.pluginsDir, '.tmp-'));
      // 清洗环境：宿主可能携带 npm_config_allow_scripts（例如从 opencode 启动），
      // 在项目级（--prefix）安装中会触发 EALLOWSCRIPTS 硬错误。
      const npmEnv = { ...process.env };
      delete npmEnv.npm_config_allow_scripts;
      delete npmEnv.npm_config_allow_scripts_pending;
      delete npmEnv.npm_config_strict_allow_scripts;
      let found: string | null = null;
      if (type === 'github') {
        // 不经过 npm 的 git 抓取（用户 git 配置可能把 https 重写成 ssh，
        // 被代理拦截）：直接下载 codeload tarball，再 npm 装依赖。
        const repo = ref.replace(/^github:/, '').replace(/\.git$/, '');
        progress({ stage: 'github', source: type, line: `下载源码 tarball（${repo}）…` });
        const ghSrc = path.join(tmpDir, 'gh-src');
        fs.mkdirSync(ghSrc, { recursive: true });
        const tgz = path.join(tmpDir, 'src.tgz');
        const dl = spawnSync(
          'curl',
          [
            '-fsSL',
            '--connect-timeout',
            '20',
            '--max-time',
            '300',
            '-o',
            tgz,
            `https://codeload.github.com/${repo}/tar.gz/HEAD`,
          ],
          {
            encoding: 'utf8',
            windowsHide: true,
          },
        );
        if (dl.status !== 0 || !fs.existsSync(tgz) || fs.statSync(tgz).size === 0) {
          const cls = classifyGithubRepo(`github:${repo}`);
          const e: InstallError = new Error(
            cls.kind === 'catalog'
              ? '该 GitHub 仓库是插件目录（awesome 列表），不是可安装的插件包'
              : `无法从 GitHub 下载仓库源码（网络/代理问题）：${repo}`,
          );
          e.catalog = cls.repos || [];
          e.catalogKind = cls.kind;
          try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
          throw e;
        }
        const ex = spawnSync('tar', ['-xzf', tgz, '-C', ghSrc, '--strip-components=1'], {
          encoding: 'utf8',
          windowsHide: true,
        });
        if (ex.status !== 0 || !fs.existsSync(path.join(ghSrc, 'package.json'))) {
          const cls = classifyGithubRepo(`github:${repo}`);
          const e: InstallError = new Error(
            cls.kind === 'catalog'
              ? '该 GitHub 仓库是插件目录（awesome 列表），不是可安装的插件包'
              : `该 GitHub 仓库缺少 package.json，不是可安装的插件包：${repo}`,
          );
          e.catalog = cls.repos || [];
          e.catalogKind = cls.kind;
          try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
          throw e;
        }
        // 清理 monorepo 的 workspace:* 协议（npm EUNSUPPORTEDPROTOCOL），devDependencies 不安装
        const pkgPath = path.join(ghSrc, 'package.json');
        try {
          const rawPkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as Record<string, unknown>;
          const removed = sanitizeWorkspaceSpecs(rawPkg);
          if (removed.length > 0) {
            fs.writeFileSync(pkgPath, JSON.stringify(rawPkg, null, 2) + '\n', 'utf8');
            const runtime = removed.filter((r) => !r.startsWith('devDependencies.'));
            progress({
              stage: 'npm',
              source: type,
              line:
                `清理 ${removed.length} 个 workspace:* 依赖（npm 不支持）` +
                (runtime.length
                  ? `；其中 ${runtime.length} 个运行时依赖缺失，插件加载时若引用将报模块不存在`
                  : ''),
            });
          }
        } catch (e) {
          progress({
            stage: 'npm',
            source: type,
            line: `workspace:* 清理跳过: ${errorMessage(e)}`,
          });
        }
        progress({ stage: 'npm', source: type, line: '安装依赖…' });
        const dep = await runNpmAsync(
          [
            'install',
            '--prefix',
            ghSrc,
            '--ignore-scripts',
            '--no-audit',
            '--no-fund',
            '--omit=dev',
          ],
          {
            env: npmEnv,
            timeout: 300000,
            onOutput: (p) => progress({ stage: 'npm-line', source: type, ...p }),
          },
        );
        if (dep.status !== 0) {
          const detail = dep.error ? dep.error.message : String(dep.stderr || dep.stdout || '');
          try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
          throw new Error(`依赖安装失败: ${detail.slice(-600)}`);
        }
        found = ghSrc;
      } else {
        const spec = type === 'npm' ? ref : ref;
        // 使用默认 --save：npm 会把根依赖名写入 tmpDir/package.json，
        // 供 _findInstalledPkg 精确定位（GitHub 仓库名 ≠ 包名时同样可靠）。
        const baseArgs = [
          'install',
          '--prefix',
          tmpDir,
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
        ];
        const runNpm = (extra: string[]) =>
          runNpmAsync([...baseArgs, ...extra, spec], {
            env: npmEnv,
            timeout: 300000,
            onOutput: (p) => progress({ stage: 'npm-line', source: type, ...p }),
          });
        let r: NpmResult | Promise<NpmResult> = runNpm([]);
        r = await r;
        if (r.status !== 0 && /EALLOWGIT/.test(String(r.stderr || r.stdout || ''))) {
          progress({
            stage: 'npm',
            source: type,
            line: 'npm ≥12 默认禁用 git 依赖，放开根依赖后重试…',
          });
          r = await runNpm(['--allow-git=root']);
        }
        if (r.status !== 0) {
          try {
            fs.rmSync(tmpDir, { recursive: true, force: true });
          } catch {
            /* ignore */
          }
          const errText = String(r.stderr || r.stdout || '');
          if (/ENOENT/.test(errText) && /package\.json/.test(errText)) {
            const cls = classifyGithubRepo(spec);
            const e: InstallError = new Error(
              cls.kind === 'catalog'
                ? '该 GitHub 仓库是插件目录（awesome 列表），不是可安装的插件包'
                : '该 GitHub 仓库不是可安装的插件包（缺少 package.json）',
            );
            e.catalog = cls.repos || [];
            e.catalogKind = cls.kind;
            throw e;
          }
          const detail = r.error
            ? `${r.error.message}${r.timedOut ? '（超时）' : ''}`
            : r.timedOut
              ? '安装超时'
              : String(r.stderr || r.stdout || '');
          throw new Error(`npm 安装失败: ${detail.slice(-600)}`);
        }
        progress({ stage: 'locate', source: type });
        found = this._findInstalledPkg(tmpDir, spec);
      }
      if (!found || !fs.existsSync(path.join(found, 'package.json'))) {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
        throw new Error('npm 安装后未找到插件包');
      }
      pkg = this._readPackage(found);
      const id = this._slug(pkg.name);
      if (this.plugins.some((p) => p.id === id)) {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
        throw new Error(`插件已安装：${id}`);
      }
      installDir = path.join(this.pluginsDir, id);
      progress({ stage: 'finalize', source: type, line: `安装依赖与 shim（${id}）…` });
      fs.renameSync(found, installDir);
      // 把 npm 装好的依赖（peerDependencies 等）一并搬进插件目录，
      // 否则插件移动后 @deepseek-ai/dsh-llm 等运行期依赖会随 tmpDir 一起被删。
      const tmpNm = path.join(tmpDir, 'node_modules');
      if (fs.existsSync(tmpNm)) {
        // 合并策略：插件目录可能自带嵌套 node_modules（npm 为它嵌套的
        // 版本敏感依赖，如 react），绝不能被 peer 平铺覆盖，否则会出现
        // react/compiler-runtime 这类子路径丢失。这里只补充缺失的依赖。
        const destNm = path.join(installDir, 'node_modules');
        fs.mkdirSync(destNm, { recursive: true });
        const moveIn = (src: string, dest: string) => {
          try {
            fs.renameSync(src, dest);
          } catch {
            try {
              fs.cpSync(src, dest, { recursive: true });
            } catch {
              /* ignore */
            }
          }
        };
        for (const name of fs.readdirSync(tmpNm)) {
          const s = path.join(tmpNm, name);
          const d = path.join(destNm, name);
          if (name === '@deepseek-ai') {
            if (!fs.existsSync(d)) {
              fs.mkdirSync(d, { recursive: true });
            }
            for (const inner of fs.readdirSync(s)) {
              const si = path.join(s, inner);
              const di = path.join(d, inner);
              if (!fs.existsSync(di)) moveIn(si, di);
            }
            continue;
          }
          if (!fs.existsSync(d)) moveIn(s, d);
        }
      }
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }

    const entry = this._resolveEntry(installDir!, pkg!);
    this._ensureShims(installDir!);
    // dsh.bundle.patch 流程：解析官方组合补丁（rows/config/disabled + 受限 !!js
    // 求值），作为 CIBYP 的组合元数据；依赖解析维持 npm 默认（真实 peer 自动安装，
    // 实测 react 等嵌套版本在官方仓库中已自洽，无需 legacy-peer-deps）。
    const bundlePatch = readBundlePatch(installDir!, pkg!);
    // 自修复旧安装器覆盖 react 的坏状态（compiler-runtime 子路径丢失）
    if (repairReactRuntime(installDir!, pkg!)) {
      progress({
        stage: 'finalize',
        source: type,
        line: '已修复 react 版本漂移（compiler-runtime）',
      });
    }
    // 补丁中属于本插件自身的行 → 作为默认配置种子
    let config: Record<string, unknown> = {};
    const selfRow = bundlePatch.rows.find(
      (r) => r.name === pkg!.name || r.id === this._slug(pkg!.name),
    );
    if (selfRow && selfRow.config && typeof selfRow.config === 'object')
      config = selfRow.config as Record<string, unknown>;
    const record: PluginRecord = {
      id: this._slug(pkg!.name),
      name: pkg!.name as string,
      version: pkg!.version || '0.0.0',
      description: pkg!.description || '',
      source: { type, ref },
      installDir: installDir!,
      entry,
      config,
      bundlePatch: { file: bundlePatch.file || null, rows: bundlePatch.rows },
      runtime: pkg!.dsh?.runtime === 'host' ? 'host' : 'auto',
      enabled: false, // 默认禁用，需用户显式启用（安全）
      compatTier: 'native',
      compatIssues: [],
      toolCount: 0,
    };
    this.plugins.push(record);
    this.save();
    return this._public(record);
  }

  _copyDir(src: string, dest: string): void {
    for (const name of fs.readdirSync(src)) {
      if (name === 'node_modules' || name === '.git') continue;
      const s = path.join(src, name);
      const d = path.join(dest, name);
      const st = fs.statSync(s);
      if (st.isDirectory()) {
        fs.mkdirSync(d, { recursive: true });
        this._copyDir(s, d);
      } else {
        fs.copyFileSync(s, d);
      }
    }
  }

  async refreshPlugin(id: string) {
    const rec = this.plugins.find((p) => p.id === id);
    if (!rec) return { ok: false, error: `插件不存在：${id}` };
    try {
      if (isInteractiveTuiPlugin(rec.installDir)) {
        await this.host.unloadPlugin(id);
        rec.tools = [];
        rec.toolCount = 0;
        rec.compatIssues = ['交互式终端插件（TUI 前端门）：CIBYP GUI 不渲染其终端界面，已跳过加载'];
        this.save();
        return { ok: true, plugin: this._public(rec) };
      }
      if (rec.enabled) {
        const service = this.getVmService?.();
        rec.runtime = this._readPackage(rec.installDir).dsh?.runtime === 'host' ? 'host' : 'auto';
        const inVm =
          rec.runtime !== 'host' && require('../vm/tool-location').isVmOperation(() => service);
        await this.host.unloadPlugin(id);
        if (!inVm) await require('../vm/plugin-runtime-client').unload(service, id);
        const res = inVm
          ? await require('../vm/vm-tool-runtime').runGuestPlugin(
              service,
              rec,
              null,
              {},
              {},
              this.vmOptions,
            )
          : await this.host.loadPlugin(id, rec.entry, { name: rec.name, config: rec.config });
        if (res.ok === false) throw new Error(res.error);
        rec.tools = res.tools;
        rec.toolCount = res.tools.length;
        rec.compatIssues = res.issues || [];
      } else {
        await require('../vm/plugin-runtime-client').unload(this.getVmService?.(), id);
        await this.host.unloadPlugin(id);
        rec.tools = [];
        rec.toolCount = 0;
      }
      this.save();
      return { ok: true, plugin: this._public(rec) };
    } catch (e) {
      return { ok: false, error: errorMessage(e) };
    }
  }

  async setEnabled(id: string, enabled: unknown) {
    const rec = this.plugins.find((p) => p.id === id);
    if (!rec) return { ok: false, error: `插件不存在：${id}` };
    rec.enabled = !!enabled;
    return await this.refreshPlugin(id);
  }

  async uninstall(id: string) {
    const rec = this.plugins.find((p) => p.id === id);
    if (!rec) return { ok: false, error: `插件不存在：${id}` };
    await require('../vm/plugin-runtime-client').unload(this.getVmService?.(), id);
    await this.host.unloadPlugin(id);
    this.plugins = this.plugins.filter((p) => p.id !== id);
    try {
      fs.rmSync(rec.installDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    this.save();
    return { ok: true };
  }

  /**
   * 更新插件：从原来源重新安装（github/npm/tgz 用记录的 ref；
   * local 需显式传入新目录，可为原目录）。
   * 失败时回滚旧版本（目录备份 + 清单记录），成功则保留用户配置与启用状态。
   */
  async update(
    id: string,
    options: {
      ref?: string;
      onProgress?: (payload: ProgressPayload) => void;
      [key: string]: unknown;
    } = {},
  ) {
    const rec = this.plugins.find((p) => p.id === id);
    if (!rec) return { ok: false, error: `插件不存在：${id}` };
    const source = rec.source || {};
    const type = source.type || 'local';
    let ref = String(options.ref || source.ref || '').trim();
    if (!ref) {
      return {
        ok: false,
        error: type === 'local' ? '本地插件更新需要选择插件目录' : '缺少更新来源',
      };
    }
    const wasEnabled = !!rec.enabled;
    const prevConfig = rec.config || {};
    const oldDir = rec.installDir;

    // 先卸载运行实例
    try {
      await this.host.unloadPlugin(id);
    } catch {
      /* ignore */
    }

    // 旧目录改名备份，安装失败时回滚
    const backupDir = oldDir ? `${oldDir}.old-${Date.now()}` : null;
    if (oldDir && fs.existsSync(oldDir)) {
      try {
        fs.renameSync(oldDir, backupDir!);
      } catch (e) {
        return { ok: false, error: `备份旧版本失败: ${errorMessage(e)}` };
      }
    }
    this.plugins = this.plugins.filter((p) => p.id !== id);
    this.save();

    try {
      const fresh = await this.install({ type, ref }, { onProgress: options.onProgress });
      const newRec = this.plugins.find((p) => p.id === fresh.id);
      if (newRec) {
        // 保留用户配置；新版本新增的默认键并入
        newRec.config = { ...(newRec.config || {}), ...prevConfig };
        this.save();
        if (wasEnabled) await this.setEnabled(newRec.id, true);
      }
      if (backupDir) {
        try {
          fs.rmSync(backupDir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
      return { ok: true, plugin: this._public(newRec as PluginRecord) };
    } catch (e) {
      // 回滚：恢复旧目录与清单记录
      if (backupDir && oldDir) {
        try {
          fs.renameSync(backupDir, oldDir);
        } catch {
          /* ignore */
        }
      }
      if (rec && !this.plugins.some((p) => p.id === rec.id)) {
        this.plugins.push(rec);
        try {
          this.save();
        } catch {
          /* ignore */
        }
      }
      return { ok: false, error: errorMessage(e) };
    }
  }

  async augmentRequest(messages: unknown, options: Record<string, unknown>, working: unknown) {
    const isVm =
      this.getVmService && require('../vm/tool-location').isVmOperation(this.getVmService);
    if (isVm) {
      const admitted =
        this._host?.agentsService?.get(options.sessionKey) && options.cibypAgentStep
          ? await this._host!.agentsService!.beforeRequest(
              this._host!.agentsService!.get(options.sessionKey),
              messages,
              options,
            )
          : { messages, options };
      return require('../vm/plugin-runtime-client').augment(
        this.getVmService!(),
        admitted.messages,
        admitted.options,
      );
    }
    if (!this._host?.initialized && !this.plugins.some((plugin) => plugin.enabled))
      return { messages, options };
    return require('./service-setup').augmentRequest(this.host, messages, options, working);
  }
  async turnStopping(id: string) {
    const host = (await this._host?.agentsService?.turnStopping(id)) || { contexts: [] };
    if (!this.getVmService || !require('../vm/tool-location').isVmOperation(this.getVmService))
      return host;
    const guest = await require('../vm/plugin-runtime-client').turnStopping(
      this.getVmService(),
      id,
    );
    return { contexts: [...new Set([...(host.contexts || []), ...(guest.contexts || [])])] };
  }
  consumeRuntimeEvent(event: unknown) {
    this._host?.agentsService?.consumeRuntimeEvent(event);
    const service = this.getVmService?.();
    if (service?.runtime?.location === 'vm' && !service.emergencyHost) {
      require('../vm/plugin-runtime-client')
        .notify(service, 'runtime', event)
        .catch((error: unknown) => console.warn('[DS VM events]', errorMessage(error)));
    }
  }
  async setConfig(id: string, patch: Record<string, unknown> | null | undefined) {
    const rec = this.plugins.find((p) => p.id === id);
    if (!rec) return { ok: false, error: `插件不存在：${id}` };
    rec.config = { ...(rec.config || {}), ...(patch || {}) };
    this.save();
    return await this.refreshPlugin(id);
  }

  async callTool(
    pluginId: string | null | undefined,
    toolName: string,
    args: unknown,
    execCtx: { sessionKey?: string; [key: string]: unknown } = {},
  ) {
    if (!pluginId) {
      const tool =
        this.host.surfaceTool(toolName, execCtx.sessionKey) ||
        (require('../vm/tool-location').isVmOperation(this.getVmService)
          ? await require('../vm/plugin-runtime-client').surfaceTool(
              this.getVmService!(),
              toolName,
              execCtx.sessionKey,
            )
          : null);
      if (!tool) return { ok: false, error: 'Plugin tool unavailable: ' + toolName };
      pluginId = tool.pluginId;
      toolName = tool.name;
    }
    if (!this.plugins.some((plugin) => plugin.id === pluginId && plugin.enabled))
      return { ok: false, error: 'Plugin is disabled' };
    if (
      this.plugins.find((plugin) => plugin.id === pluginId)?.runtime !== 'host' &&
      require('../vm/tool-location').isVmOperation(this.getVmService)
    ) {
      const record = this.plugins.find((plugin) => plugin.id === pluginId && plugin.enabled);
      if (!record) return { ok: false, location: 'vm', error: '插件未启用' };
      return require('../vm/vm-tool-runtime').runGuestPlugin(
        this.getVmService!(),
        record,
        toolName,
        args || {},
        execCtx,
        this.vmOptions,
      );
    }
    return await this.host.callTool(pluginId!, toolName, args || {}, execCtx);
  }

  list() {
    return this.plugins.map((p) => this._public(p));
  }

  /** 启动时加载所有已启用插件（失败仅记录，不阻断应用启动） */
  async loadEnabled() {
    for (const rec of this.plugins) {
      if (!rec.enabled) continue;
      try {
        await this.refreshPlugin(rec.id);
      } catch (e) {
        rec.compatIssues = [...(rec.compatIssues || []), `启动加载失败: ${errorMessage(e)}`];
      }
    }
    this.save();
    return this.list();
  }

  /**
   * 启动时兼容性重审：已启用的正常加载；禁用的只检查包元数据，
   * 不导入或执行插件代码。实际运行时检查留到用户启用时进行。
   */
  async refreshAll() {
    if (!this.plugins.length) return [];
    const service = this.getVmService?.();
    if (service?.runtime.location === 'vm' && !service.emergencyHost) return this.loadEnabled();
    for (const rec of this.plugins) {
      try {
        let pkg: PackageJsonLike | null = null;
        try {
          pkg = this._readPackage(rec.installDir);
        } catch {
          /* ignore */
        }
        if (pkg && repairReactRuntime(rec.installDir, pkg)) {
          console.log(`[DS Plugins] fixed react version drift for ${rec.name}`);
        }
        if (isInteractiveTuiPlugin(rec.installDir)) {
          rec.compatIssues = [
            '交互式终端插件（TUI 前端门）：CIBYP GUI 不渲染其终端界面，已跳过加载',
          ];
          rec.tools = [];
          rec.toolCount = 0;
          await this.host.unloadPlugin(rec.id);
          continue;
        }
        if (rec.enabled) {
          await this.refreshPlugin(rec.id);
          continue;
        }
        // Disabled means no execution, including startup compatibility probes.
        // Inspect package metadata only; perform runtime checks when enabled.
        const refusal = await require('./compatibility-policy').entryRefusal(rec.entry, rec);
        if (refusal) rec.compatIssues = [refusal];
        rec.tools = [];
        rec.toolCount = 0;
        await this.host.unloadPlugin(rec.id);
      } catch (e) {
        rec.compatIssues = [...(rec.compatIssues || []), `启动重审失败: ${errorMessage(e)}`];
      }
    }
    this.save();
    return this.list();
  }

  _public(rec: PluginRecord) {
    return {
      id: rec.id,
      name: rec.name,
      version: rec.version,
      description: rec.description,
      source: rec.source,
      enabled: !!rec.enabled,
      runtime: rec.runtime || 'auto',
      config: rec.config || {},
      bundlePatch: rec.bundlePatch || { file: null, rows: [] },
      compatTier: rec.compatTier,
      compatIssues: rec.compatIssues || [],
      toolCount: rec.toolCount || 0,
      tools: (rec.tools || []).map((t) => ({
        name: t.name,
        description: t.description,
        schema: t.schema,
        compatTier: t.compatTier,
      })),
    };
  }

  async dispose() {
    this.disposed = true;
    for (const timer of this.configReloads.values()) clearTimeout(timer);
    const service = this.getVmService?.();
    if (service?.runtime?.location === 'vm') {
      await require('../vm/plugin-runtime-client').dispose(service);
    }
    if (this._host) {
      try {
        await this._host.dispose();
      } catch {
        /* ignore */
      }
    }
  }
}

export = {
  PluginManager,
  readBundlePatch,
  repairReactRuntime,
  isInteractiveTuiPlugin,
  classifyGithubRepo,
  extractCatalogRepos,
  sanitizeWorkspaceSpecs,
};
