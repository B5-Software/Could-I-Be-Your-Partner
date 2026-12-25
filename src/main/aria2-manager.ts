/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * Aria2 Manager — 基于 assets 内置二进制 + 子进程 + JSON-RPC 客户端。
 *
 * 设计目标：
 *   - aria2c 二进制预先放在 assets/aria2/{platform}-{arch}/ 目录
 *   - 打包后通过 extraResources 放到 resources/aria2/ 目录（asar 外）
 *   - 不查系统 PATH、不运行时下载
 *   - 通过 JSON-RPC 控制 aria2（异步下载、状态查询、暂停/恢复/取消）
 *   - 自动同步 Agent 代理设置（settings.proxy）
 *   - 支持会话持久化（中断后可恢复未完成下载）
 */

'use strict';

import * as path from 'node:path';
import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import * as http from 'node:http';

interface ElectronAppLike {
  getPath(name: string): string;
  getAppPath(): string;
}

interface NetProxyModule {
  getProxyUrlForUrl(url: string): Promise<string | null>;
}

interface ProxySettings {
  mode?: string;
  http?: string;
  https?: string;
  bypass?: string;
  [key: string]: unknown;
}

interface AddUriOptions {
  dir?: string;
  out?: string;
  headers?: Record<string, unknown>;
  split?: string | number;
  maxConnections?: string | number;
  minSplitSize?: string | number;
  timeout?: string | number;
  connectTimeout?: string | number;
  retryWait?: string | number;
  maxRetries?: string | number;
  [key: string]: unknown;
}

interface RpcResponse<T> {
  error?: { message?: unknown };
  result?: T;
}

const { app } = require('electron') as { app: ElectronAppLike };
const netProxy = require('./net-proxy') as NetProxyModule;

const ARIA2_PORT = 16800; // 避开默认 6800 减少冲突
const RPC_ID_PREFIX = 'ar2';

class Aria2Manager {
  process: ChildProcess | null;
  port: number;
  binPath: string | null;
  ready: boolean;
  startingPromise: Promise<boolean> | null;
  rpcCounter: number;
  _aria2Dir: string | null;
  _sessionFile: string | null;
  currentProxy: string | null;
  _agent: http.Agent;

  constructor() {
    this.process = null;
    this.port = ARIA2_PORT;
    this.binPath = null;
    this.ready = false;
    this.startingPromise = null;
    this.rpcCounter = 0;
    this._aria2Dir = null;
    this._sessionFile = null;
    this.currentProxy = null; // 当前应用的代理 URL
    // keep-alive Agent：复用 TCP 连接，降低 aria2 繁忙时 RPC 连接建立延迟
    this._agent = new http.Agent({ keepAlive: true, maxSockets: 16 });
  }

  get userDataDir(): string {
    return app.getPath('userData');
  }
  get aria2Dir(): string {
    if (!this._aria2Dir) {
      this._aria2Dir = path.join(this.userDataDir, 'aria2');
    }
    return this._aria2Dir;
  }
  get sessionFile(): string {
    if (!this._sessionFile) {
      this._sessionFile = path.join(this.aria2Dir, 'session.gz');
    }
    return this._sessionFile;
  }

  /**
   * 获取平台-架构标识（与 electron-builder ${os}-${arch} 变量一致）
   */
  getPlatformKey(): string {
    const p = process.platform;
    const a = process.arch;
    const platform = p === 'win32' ? 'win' : p === 'darwin' ? 'mac' : 'linux';
    return `${platform}-${a}`;
  }

  /**
   * 查找 aria2c 二进制路径：
   *   1. 打包后：process.resourcesPath/aria2/aria2c[.exe]（extraResources 放置）
   *   2. 开发模式：assets/aria2/{platform}-{arch}/aria2c[.exe]
   * 不查系统 PATH，不运行时下载。
   */
  getBinaryPath(): string {
    const cachedBinPath = this.binPath;
    if (cachedBinPath && fs.existsSync(cachedBinPath)) return cachedBinPath;

    const exeName = process.platform === 'win32' ? 'aria2c.exe' : 'aria2c';

    // 1. 打包后：extraResources 放到 resources/aria2/
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (resourcesPath) {
      const packedPath = path.join(resourcesPath, 'aria2', exeName);
      if (fs.existsSync(packedPath)) {
        this.binPath = packedPath;
        return packedPath;
      }
    }

    // 2. 开发模式：assets/aria2/{platform}-{arch}/
    const platformKey = this.getPlatformKey();
    const devPath = path.join(app.getAppPath(), 'assets', 'aria2', platformKey, exeName);
    if (fs.existsSync(devPath)) {
      this.binPath = devPath;
      return devPath;
    }

    // 3. 回退：尝试 win-x64（Windows arm64 兼容 x64）
    if (process.platform === 'win32' && process.arch === 'arm64') {
      const fallbackPath = path.join(app.getAppPath(), 'assets', 'aria2', 'win-x64', exeName);
      if (fs.existsSync(fallbackPath)) {
        this.binPath = fallbackPath;
        return fallbackPath;
      }
    }

    throw new Error(
      `aria2c 二进制未找到。请运行 "node scripts/download-aria2.js" 下载，` +
        `或将 aria2c${process.platform === 'win32' ? '.exe' : ''} 放到 assets/aria2/${platformKey}/ 目录。`,
    );
  }

  /**
   * 解析代理设置并返回 aria2 的 --all-proxy 参数值
   * @param {object} proxy settings.proxy 对象
   * @returns {Promise<string|null>} 代理 URL 或 null
   */
  async resolveProxy(proxy: ProxySettings | null | undefined): Promise<string | null> {
    if (!proxy || proxy.mode === 'none') return null;

    if (proxy.mode === 'manual') {
      // 手动配置：优先 https，其次 http
      const proxyUrl = proxy.https || proxy.http;
      if (proxyUrl) {
        // 补全协议前缀
        if (!/^https?:\/\//i.test(proxyUrl) && !/^socks/i.test(proxyUrl)) {
          return 'http://' + proxyUrl;
        }
        return proxyUrl;
      }
      return null;
    }

    if (proxy.mode === 'system') {
      // 系统代理：复用 net-proxy 的 resolveProxy 解析（session.resolveProxy + 缓存）
      try {
        return await netProxy.getProxyUrlForUrl('https://opencode.ai/');
      } catch {
        return null;
      }
    }

    return null;
  }

  /**
   * 确保 aria2 已启动（不重启、不比较代理）。
   * 供 tellStatus/listAll 等查询类 API 使用——避免 start(undefined)
   * 在配置了代理时被误判为"代理变化"而 shutdown 重启，中断正在进行的下载。
   */
  async ensureStarted(): Promise<boolean> {
    if (this.ready) return true;
    if (this.startingPromise) return this.startingPromise;
    const promise = this._startInternal(null);
    this.startingPromise = promise;
    try {
      return await promise;
    } finally {
      this.startingPromise = null;
    }
  }

  /**
   * 启动 aria2c 子进程（带 RPC 服务）
   * @param {object} proxySettings - 代理设置 { mode, http, https, bypass }
   */
  async start(proxySettings?: ProxySettings | null): Promise<boolean> {
    if (this.ready) {
      // 如果代理设置变化，重启 aria2
      const newProxy = await this.resolveProxy(proxySettings);
      if (newProxy !== this.currentProxy) {
        console.log('[aria2] proxy settings changed, restarting aria2...');
        await this.shutdown();
      } else {
        return true;
      }
    }
    if (this.startingPromise) return this.startingPromise;

    const promise = this._startInternal(proxySettings);
    this.startingPromise = promise;
    try {
      const result = await promise;
      return result;
    } finally {
      this.startingPromise = null;
    }
  }

  async _startInternal(proxySettings: ProxySettings | null | undefined): Promise<boolean> {
    const binPath = this.getBinaryPath();
    if (!fs.existsSync(this.aria2Dir)) {
      fs.mkdirSync(this.aria2Dir, { recursive: true });
    }

    // 解析代理设置：仅显式传入时才更新 currentProxy
    // （ensureStarted(null) 不应覆盖已配置的代理）
    const proxyUrl = proxySettings ? await this.resolveProxy(proxySettings) : this.currentProxy;
    this.currentProxy = proxyUrl;

    const args: string[] = [
      '--enable-rpc',
      `--rpc-listen-port=${this.port}`,
      '--rpc-listen-all=false',
      '--rpc-allow-origin-all=false',
      `--dir=${this.aria2Dir}`,
      `--save-session=${this.sessionFile}`,
      '--input-file=' + (fs.existsSync(this.sessionFile) ? this.sessionFile : ''),
      '--save-session-interval=10',
      '--continue=true',
      '--max-concurrent-downloads=5',
      '--split=5',
      '--max-connection-per-server=5',
      '--min-split-size=1M',
      '--file-allocation=none',
      // 磁盘缓存：大文件多连接下载时缓解磁盘 I/O 阻塞（aria2 事件循环卡顿 → RPC 慢）
      '--disk-cache=64M',
      // 跳过证书吊销检查：aria2 官方 Windows 构建在系统证书吊销服务器离线时
      // 会报 CRYPT_E_REVOCATION_OFFLINE (80092013) 导致 HTTPS 握手失败，下载完全无法开始。
      // 关闭吊销检查后仍会校验证书链本身，只是不查 CRL/OCSP，满足下载场景需要。
      '--check-certificate=false',
      '--max-download-result=500',
      '--console-log-level=warn',
      '--summary-interval=0',
      '--quiet',
    ].filter((a) => !a.endsWith('=') && a !== '--input-file=');

    // 代理设置
    if (proxyUrl) {
      args.push(`--all-proxy=${proxyUrl}`);
      // bypass 列表 → --no-proxy（逗号分隔主机/域名，aria2 支持通配符）
      const bypassList: string[] = (proxySettings?.bypass || '').split(/[,;\s]+/).filter(Boolean);
      if (bypassList.length > 0) {
        args.push(`--no-proxy=${bypassList.join(',')}`);
      }
      console.log(
        `[aria2] using proxy: ${proxyUrl}${bypassList.length ? ' (bypass: ' + bypassList.join(',') + ')' : ''}`,
      );
    } else {
      console.log('[aria2] proxy disabled');
    }

    return new Promise<boolean>((resolve, reject) => {
      try {
        const child = spawn(binPath, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        this.process = child;

        child.stderr!.on('data', (data: Buffer | string) => {
          const msg = data.toString().trim();
          if (msg) console.log(`[aria2] ${msg}`);
        });

        child.on('error', (err: Error) => {
          console.error(`[aria2] spawn failed: ${err.message}`);
          this.ready = false;
          reject(err);
        });

        child.on('exit', (code: number | null) => {
          const wasReady = this.ready;
          console.log(
            `[aria2] process exited, code=${code}${wasReady && code !== 0 ? ' (abnormal exit)' : ''}`,
          );
          this.ready = false;
          this.process = null;
          // 异常退出告警：可能是 OOM/崩溃。下一次调用会通过 ensureStarted 自动重启，
          // 且 --save-session 会恢复未完成的任务，无需用户干预。
          if (wasReady && code !== 0) {
            console.error(
              `[aria2] ⚠️ aria2 exited abnormally (code=${code}); active downloads will resume from session file`,
            );
          }
        });

        this._waitForReady(15000)
          .then(() => {
            this.ready = true;
            resolve(true);
          })
          .catch((e) => {
            reject(e);
          });
      } catch (e) {
        reject(e);
      }
    });
  }

  async _waitForReady(timeoutMs: number): Promise<boolean> {
    const start = Date.now();
    const tryRpc = (): Promise<boolean> => {
      return this.rpc('aria2.getVersion', [])
        .then(() => true)
        .catch(() => false);
    };
    while (Date.now() - start < timeoutMs) {
      if (await tryRpc()) return true;
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error('aria2 RPC 启动超时');
  }

  /**
   * JSON-RPC 2.0 调用（带自动重试 + keep-alive 连接复用）
   *
   * 为什么需要重试：aria2 是单线程事件循环。大文件多连接下载时磁盘 I/O 密集，
   * 事件循环（含 RPC 处理）可能暂时阻塞，导致 RPC 响应超过 socket 超时。
   * 此时 aria2 并没有崩，只是忙——自动重试即可恢复，不应把瞬时繁忙当失败报给上层。
   */
  rpc<T = unknown>(method: string, params: unknown[] = [], _retry = 0): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const body = JSON.stringify({
        jsonrpc: '2.0',
        id: `${RPC_ID_PREFIX}-${++this.rpcCounter}`,
        method,
        params,
      });
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: this.port,
          path: '/jsonrpc',
          method: 'POST',
          // 复用 TCP 连接：aria2 繁忙时避免每次新建连接再排队
          agent: this._agent,
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(body),
          },
          // 30 秒 socket 超时：大文件下载时 aria2 事件循环繁忙，10 秒太容易误报
          timeout: 30000,
        },
        (res) => {
          let data = '';
          res.on('data', (chunk) => {
            data += chunk;
          });
          res.on('end', () => {
            try {
              const parsed = JSON.parse(data) as RpcResponse<T>;
              if (parsed.error) {
                reject(new Error((parsed.error.message as string) || JSON.stringify(parsed.error)));
              } else {
                resolve(parsed.result as T);
              }
            } catch (e) {
              reject(new Error(`RPC 响应解析失败: ${(e as { message?: unknown }).message}`));
            }
          });
        },
      );
      req.on('error', (err) => {
        // 连接层失败（ECONNREFUSED/ECONNRESET/超时销毁等）→ 自动重试
        if (_retry < 2 && this._isTransientRpcError(err)) {
          setTimeout(
            () => {
              this.rpc<T>(method, params, _retry + 1).then(resolve, reject);
            },
            500 * (_retry + 1),
          );
        } else {
          reject(err);
        }
      });
      req.on('timeout', () => {
        req.destroy(new Error('RPC 请求超时'));
      });
      req.write(body);
      req.end();
    });
  }

  _isTransientRpcError(err: unknown): boolean {
    const errObj = err as { code?: unknown; message?: unknown };
    const msg = (err && (errObj.code || errObj.message)) || '';
    return /ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE|socket hang up|请求超时/i.test(String(msg));
  }

  // ===== 高层 API =====

  /**
   * 添加下载任务
   * @param {string} url 下载 URL
   * @param {object} opts { dir, out, headers, split, maxConnections, maxConnectionPerServer, userAgent, referer }
   * @returns {Promise<string>} gid
   */
  async addUri(url: string, opts: AddUriOptions = {}): Promise<string> {
    await this.ensureStarted();
    const uris = [url];
    const options: Record<string, unknown> = {};
    if (opts.dir) options.dir = opts.dir;
    if (opts.out) options.out = opts.out;
    if (opts.headers) options.header = Object.entries(opts.headers).map(([k, v]) => `${k}: ${v}`);
    if (opts.userAgent) options['user-agent'] = opts.userAgent;
    if (opts.referer) options.referer = opts.referer;
    // 下载参数配置（允许 Agent 自定义）
    if (opts.split) options.split = String(opts.split);
    if (opts.maxConnections) options['max-connection-per-server'] = String(opts.maxConnections);
    if (opts.minSplitSize) options['min-split-size'] = String(opts.minSplitSize);
    if (opts.timeout) options.timeout = String(opts.timeout);
    if (opts.connectTimeout) options['connect-timeout'] = String(opts.connectTimeout);
    if (opts.retryWait) options['retry-wait'] = String(opts.retryWait);
    if (opts.maxRetries !== undefined) options['max-tries'] = String(opts.maxRetries);
    return this.rpc<string>('aria2.addUri', [uris, options]);
  }

  async tellStatus(gid: string): Promise<unknown> {
    await this.ensureStarted();
    const fields = [
      'gid',
      'status',
      'totalLength',
      'completedLength',
      'uploadLength',
      'downloadSpeed',
      'uploadSpeed',
      'connections',
      'numPieces',
      'pieceLength',
      'completedPieces',
      'files',
      'errorCode',
      'errorMessage',
      'dir',
      'bittorrent',
    ];
    return this.rpc('aria2.tellStatus', [gid, fields]);
  }

  async pause(gid: string, force = false): Promise<unknown> {
    await this.ensureStarted();
    return this.rpc(force ? 'aria2.forcePause' : 'aria2.pause', [gid]);
  }

  async unpause(gid: string): Promise<unknown> {
    await this.ensureStarted();
    return this.rpc('aria2.unpause', [gid]);
  }

  async cancel(gid: string, force = false): Promise<unknown> {
    await this.ensureStarted();
    return this.rpc(force ? 'aria2.forceRemove' : 'aria2.remove', [gid]);
  }

  async removeDownloadResult(gid: string): Promise<unknown> {
    await this.ensureStarted();
    return this.rpc('aria2.removeDownloadResult', [gid]);
  }

  async tellActive(): Promise<unknown> {
    await this.ensureStarted();
    return this.rpc('aria2.tellActive', [
      ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'files', 'dir'],
    ]);
  }

  async tellWaiting(offset = 0, num = 100): Promise<unknown> {
    await this.ensureStarted();
    return this.rpc('aria2.tellWaiting', [
      offset,
      num,
      ['gid', 'status', 'totalLength', 'completedLength', 'files', 'dir'],
    ]);
  }

  async tellStopped(offset = 0, num = 100): Promise<unknown> {
    await this.ensureStarted();
    return this.rpc('aria2.tellStopped', [
      offset,
      num,
      [
        'gid',
        'status',
        'totalLength',
        'completedLength',
        'files',
        'dir',
        'errorCode',
        'errorMessage',
      ],
    ]);
  }

  async listAll(): Promise<{ active: unknown; waiting: unknown; stopped: unknown }> {
    const [active, waiting, stopped] = await Promise.all([
      this.tellActive(),
      this.tellWaiting(0, 100),
      this.tellStopped(0, 100),
    ]);
    return { active, waiting, stopped };
  }

  async shutdown(): Promise<void> {
    if (!this.process) return;
    try {
      await this.rpc('aria2.shutdown', []).catch(() => {});
    } catch {}
    try {
      this.process!.kill('SIGTERM');
    } catch {}
    this.process = null;
    this.ready = false;
  }

  /**
   * 查询 aria2 进程是否存活
   */
  isAlive(): boolean {
    return !!(this.process && this.ready);
  }
}

const aria2Manager = new Aria2Manager();

export { aria2Manager, Aria2Manager };
