/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * Web Control Service: Express + WebSocket server for remote control
 * Provides: chat, approval, conversation history, status monitoring
 */

const express = require('express') as ExpressModule;
const expressWs = require('express-ws') as (app: ExpressAppLike) => unknown;
const session = require('express-session') as (options: Record<string, unknown>) => unknown;
const bcrypt = require('bcryptjs') as {
  hash(data: string, salt: number | string): Promise<string>;
  compare(data: string | Buffer, encrypted: string): Promise<boolean>;
};
const crypto = require('crypto') as typeof import('node:crypto');
const path = require('path') as typeof import('node:path');
const { assetsPath, rendererPath, nodeModulesPath } = require('../shared/repo-paths') as {
  assetsPath(...segments: string[]): string;
  rendererPath(...segments: string[]): string;
  nodeModulesPath(...segments: string[]): string;
};
const fs = require('fs') as typeof import('node:fs');
const os = require('os') as typeof import('node:os');

interface OtpAuthSecret {
  base32: string;
}

interface OtpAuthSecretConstructor {
  new (options?: { size?: number }): OtpAuthSecret;
  fromBase32(input: string): unknown;
}

interface OtpAuthTotp {
  toString(): string;
  validate(options: { token: string; window: number }): number | null;
  generate(): string;
}

interface OtpAuthTotpConstructor {
  new (options: Record<string, unknown>): OtpAuthTotp;
}

const { TOTP, Secret } = require('otpauth') as {
  TOTP: OtpAuthTotpConstructor;
  Secret: OtpAuthSecretConstructor;
};
const QRCode = require('qrcode') as { toDataURL(text: string): Promise<string> };
const _i18n = require('../shared/i18n.cjs') as {
  translate(lang: string, key: string, second?: unknown, third?: unknown): string;
  getLanguage(): string;
  normalizeLanguage(lang: unknown): string;
  getPrefixSlice(prefix: string): Record<string, Record<string, string>>;
};

interface ExpressSession {
  authenticated?: boolean;
  destroy(): void;
}

interface ExpressRequest {
  body: Record<string, unknown>;
  session?: ExpressSession;
  query: Record<string, unknown>;
  params: Record<string, string>;
  ip?: string;
  path: string;
  method: string;
}

interface ExpressResponse extends NodeJS.WritableStream {
  json(body: unknown): unknown;
  status(code: number): ExpressResponse;
  header(name: string, value: string): unknown;
  setHeader(name: string, value: string | number): unknown;
  send(body: unknown): unknown;
}

type ExpressHandler = (req: ExpressRequest, res: ExpressResponse) => unknown;

interface ServerSocket {
  on(event: 'close', listener: () => void): unknown;
  destroy(): void;
}

interface ServerLike {
  close(callback?: () => void): unknown;
  on(event: 'connection', listener: (socket: ServerSocket) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  address(): { port: number };
}

interface ExpressAppLike {
  use(...args: unknown[]): unknown;
  get(path: string, ...handlers: ExpressHandler[]): unknown;
  post(path: string, ...handlers: ExpressHandler[]): unknown;
  delete(path: string, ...handlers: ExpressHandler[]): unknown;
  ws(path: string, handler: (ws: WsClient, req: ExpressRequest) => unknown): unknown;
  listen(port: number, host: string, callback: () => void): ServerLike;
}

interface ExpressModule {
  (): ExpressAppLike;
  json(options?: Record<string, unknown>): unknown;
  urlencoded(options?: Record<string, unknown>): unknown;
  static(root: string): unknown;
}

interface WsClient {
  _authenticated?: boolean;
  _authTimer?: ReturnType<typeof setTimeout> | null;
  readyState?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface WsMessage {
  type?: string;
  password?: string;
  totpCode?: string;
  message?: unknown;
  approved?: unknown;
  id?: string;
  mode?: string;
  name?: string;
  mimeType?: string;
  data?: string;
  samples?: string;
  sessionId?: string;
  [key: string]: unknown;
}

interface WebSettingsInput {
  port?: string | number;
  password?: string;
  passwordHash?: string;
  enable2FA?: boolean;
  totpSecret?: string;
  language?: string;
  [key: string]: unknown;
}

interface WebConfig {
  port: number;
  password: string;
  passwordHash: string;
  enable2FA: boolean;
  totpSecret: string;
}

interface ChatMessage {
  role?: string;
  content?: unknown;
  timestamp?: number;
  [key: string]: unknown;
}

interface MirrorUpdate {
  type?: string;
  [key: string]: unknown;
}

type UploadResult =
  | { ok: true; path: string; name: string; type: string | undefined; location?: string }
  | {
      ok: false;
      error: string;
      path?: undefined;
      name?: undefined;
      type?: undefined;
      location?: undefined;
    };

type VoiceEventPayload = Record<string, unknown> & {
  sessionId?: string;
  text?: string;
  samples?: unknown;
  sampleRate?: number;
  reqId?: string | number;
  progress?: number;
  error?: string;
  keyword?: string;
  action?: unknown;
  scope?: string;
};

class WebControlService {
  declare static MIME_BY_EXT: Record<string, string>;
  declare app: ExpressAppLike | null;
  declare server: ServerLike | null;
  declare wsClients: Set<WsClient>;
  declare _sockets: Set<ServerSocket>;
  declare config: WebConfig | null;
  declare running: boolean;
  declare port: number;
  declare onNewChat: (() => unknown) | null;
  declare onSendMessage: ((message: unknown) => unknown) | null;
  declare onGetHistory: (() => unknown) | null;
  declare onGetConversation: ((id: string) => unknown) | null;
  declare onDeleteConversation: ((id: string) => unknown) | null;
  declare onApprovalResponse: ((approved: boolean) => unknown) | null;
  declare onGetStatus: (() => unknown) | null;
  declare onGetSettings: (() => WebSettingsInput | null | undefined) | null;
  declare _t: (key: string, params?: Record<string, unknown>) => string;
  declare onStopAgent: (() => unknown) | null;
  declare onLoadConversation: ((id: string) => unknown) | null;
  declare onMirrorInit: (() => unknown) | null;
  declare onUiEvent: ((data: WsMessage) => unknown) | null;
  declare onFileUploaded:
    ((filePath: string, fileName: string, isImage: boolean) => unknown) | null;
  declare vmUploader:
    | ((
        hostPath: Buffer,
        name: string,
      ) => Promise<{ ok?: boolean; vmPath?: string; error?: string } | null | undefined>)
    | null;
  declare onToggleOsk: (() => unknown) | null;
  declare onSwitchMode: ((mode: string) => unknown) | null;
  declare onReoptimizeTools: (() => unknown) | null;
  declare resolveLocalImage: ((filePath: string) => string | null) | null;
  declare onVoiceAudio: ((sessionId: string, samples: ArrayBufferLike) => unknown) | null;
  declare onVoiceSttControl: ((msg: WsMessage) => unknown) | null;
  declare workDir: string | null;
  declare _pendingApproval: { toolName: string; args: unknown } | null;
  declare _agentStatus: string;
  declare _currentMessages: ChatMessage[];
  declare _currentConversationId: string | null;
  declare _currentTheme: Record<string, unknown> | null;
  declare _currentTarot: unknown;
  declare _currentTitle: string;
  declare _currentAvatars: unknown;
  declare _currentMode: string;
  declare _currentContextProgress: Record<string, unknown> | null;
  declare _reoptimizeVisible: boolean;
  declare _oskState: Record<string, unknown> | null;
  declare _cachedHead: MirrorUpdate | null;
  declare _cachedBody: MirrorUpdate | null;
  declare _voiceCapabilities: Record<string, unknown> | null;
  declare _subscriptionUsage?: Record<string, unknown>;

  constructor() {
    this.app = null;
    this.server = null;
    this.wsClients = new Set();
    this._sockets = new Set();
    this.config = null;
    this.running = false;
    this.port = 0;

    // Callbacks set by main process
    this.onNewChat = null; // () => conversationId
    this.onSendMessage = null; // (message) => void
    this.onGetHistory = null; // () => [{id, title, date}]
    this.onGetConversation = null; // (id) => {messages}
    this.onDeleteConversation = null; // (id) => void
    this.onApprovalResponse = null; // (approved) => void
    this.onGetStatus = null; // () => {status, running, ...}
    this.onGetSettings = null; // () => settings
    this._t = (key, params) =>
      _i18n.translate(
        this.onGetSettings?.()?.language || _i18n.getLanguage(),
        'main.webui.' + key,
        params,
      );
    this.onStopAgent = null; // () => void
    this.onLoadConversation = null; // (id) => void  — triggers host to load this conversation
    // DOM Mirror callbacks
    this.onMirrorInit = null; // () => void — WS client connected, request renderer to push mirror snapshot
    this.onUiEvent = null; // (data) => void — WebUI UI event forwarded to renderer
    this.onFileUploaded = null;
    this.vmUploader = null; // async (hostPath, name) => { ok, vmPath }｜运行位置=虚拟机时把上传文件送进 VM // (filePath, fileName, isImage) => void — WebUI uploaded file, notify renderer to refresh attachments
    this.onToggleOsk = null; // () => void — WebUI 切换屏幕软键盘
    this.resolveLocalImage = null; // (path) => string|null — 本地图片路径校验（WebUI 显示 file:// 图片用）

    // Upload directory — set by main.js to workspace base dir
    this.workDir = null;

    // State pushed from Electron
    this._pendingApproval = null;
    this._agentStatus = 'idle';
    this._currentMessages = [];
    this._currentConversationId = null;
    this._currentTheme = null; // { accent, accentLight, ... }
    this._currentTarot = null; // tarot card object
    this._currentTitle = ''; // conversation title
    this._currentAvatars = null; // { ai, user } base64 data URLs
    this._currentMode = 'chat';
    this._currentContextProgress = null;
    this._reoptimizeVisible = false;
    this._oskState = null; // { visible, mode } 屏幕软键盘状态
    this._cachedHead = null; // 缓存的 mirror_head 快照
    this._cachedBody = null; // 缓存的 mirror_body 快照
    this._voiceCapabilities = null; // { ready, workerRunning, wakeActive, missing, ... } 语音引擎能力
  }

  configure(webSettings: WebSettingsInput): void {
    this.config = {
      port: parseInt(webSettings.port as string) || 3456,
      password: webSettings.password || '',
      passwordHash: webSettings.passwordHash || '',
      enable2FA: !!webSettings.enable2FA,
      totpSecret: webSettings.totpSecret || '',
    };
  }

  async hashPassword(plain: string): Promise<string> {
    return bcrypt.hash(plain, 10);
  }

  async generateTOTPSecret(): Promise<{ secret: string; uri: string; qrDataUrl: string }> {
    const secret = new Secret({ size: 20 });
    const totp = new TOTP({
      issuer: 'CIBYP-WebControl',
      label: 'WebControl',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret,
    });
    const uri = totp.toString();
    const qrDataUrl = await QRCode.toDataURL(uri);
    return { secret: secret.base32, uri, qrDataUrl };
  }

  verifyTOTP(code: string): boolean {
    if (!this.config?.totpSecret) return false;
    const totp = new TOTP({
      issuer: 'CIBYP-WebControl',
      label: 'WebControl',
      algorithm: 'SHA1',
      digits: 6,
      period: 30,
      secret: Secret.fromBase32(this.config.totpSecret),
    });
    const delta = totp.validate({ token: code.trim(), window: 2 });
    return delta !== null;
  }

  async start(): Promise<{ ok: boolean; message?: string; port?: number }> {
    if (this.running) return { ok: true, message: this._t('alreadyRunning') };
    if (!this.config?.passwordHash && !this.config?.password) {
      throw new Error(this._t('passwordRequired'));
    }

    // Hash password if only plain is provided
    if (this.config.password && !this.config.passwordHash) {
      this.config.passwordHash = await this.hashPassword(this.config.password);
    }

    const app = express();
    const sessionSecret = crypto.randomBytes(32).toString('hex');

    app.use(express.json({ limit: '50mb' }));
    app.use(express.urlencoded({ extended: true }));
    app.use(
      session({
        secret: sessionSecret,
        resave: false,
        saveUninitialized: false,
        cookie: { maxAge: 24 * 60 * 60 * 1000 }, // 24h
      }),
    );

    // Enable WebSocket
    const wsInstance = expressWs(app);

    // CORS: allow the Electron renderer (cross-origin) to call HTTP endpoints.
    // We do NOT use cookies for cross-origin auth — WS uses an auth message —
    // so 'Access-Control-Allow-Origin: *' without credentials is sufficient.
    app.use((req: ExpressRequest, res: ExpressResponse, next: () => void) => {
      res.header('Access-Control-Allow-Origin', '*');
      res.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.header('Access-Control-Allow-Headers', 'Content-Type');
      if (req.method === 'OPTIONS') return res.status(204).end();
      next();
    });

    // Serve FontAwesome from local assets
    // CSS 内部 url(../webfonts/...) 在 /static/fa/ 下解析为 /static/webfonts/...
    // 所以必须同时挂载 webfonts 目录，否则字体文件 404。
    const faDir = assetsPath('fonts');
    const webfontsDir = assetsPath('webfonts');
    app.use('/static/fa', express.static(faDir));
    app.use('/static/webfonts', express.static(webfontsDir));
    // 镜像模式：渲染器 CSS / 资源 / KaTeX 通过相对路径请求，需静态挂载
    const rendererCssDir = rendererPath('css');
    const assetsDir = assetsPath();
    const katexDir = nodeModulesPath('katex', 'dist');
    app.use('/css', express.static(rendererCssDir));
    app.use('/assets', express.static(assetsDir));
    app.use('/node_modules/katex/dist', express.static(katexDir));

    // Auth middleware
    const requireAuth = (req: ExpressRequest, res: ExpressResponse, next: () => void) => {
      if (req.session?.authenticated) return next();
      // express-ws 将 WS 升级请求路径改写为 /ws/.websocket，需放行 /ws 及其子路径
      if (
        req.path === '/api/login' ||
        req.path === '/login' ||
        req.path === '/' ||
        req.path.startsWith('/ws') ||
        req.path.startsWith('/static') ||
        req.path.startsWith('/css') ||
        req.path.startsWith('/assets') ||
        req.path.startsWith('/node_modules/katex/dist')
      )
        return next();
      res.status(401).json({ ok: false, error: this._t('notLoggedIn') });
    };

    app.use(requireAuth);

    // ---- Auth Routes ----
    app.post('/api/login', async (req, res) => {
      const { password, totpCode } = req.body as { password?: string; totpCode?: string };
      if (!password) return res.json({ ok: false, error: this._t('enterPassword') });

      const valid = await bcrypt.compare(password, this.config!.passwordHash);
      if (!valid) return res.json({ ok: false, error: this._t('wrongPassword') });

      if (this.config!.enable2FA) {
        if (!totpCode) return res.json({ ok: false, error: this._t('enterTotp'), need2FA: true });
        if (!this.verifyTOTP(totpCode))
          return res.json({ ok: false, error: this._t('wrongTotp'), need2FA: true });
      }

      req.session!.authenticated = true;
      console.log('[WebControl] User authenticated from', req.ip);
      res.json({ ok: true });
    });

    app.post('/api/logout', (req, res) => {
      req.session!.destroy();
      res.json({ ok: true });
    });

    app.get('/api/auth-check', (req, res) => {
      res.json({
        ok: true,
        authenticated: !!req.session?.authenticated,
        need2FA: !!this.config!.enable2FA,
      });
    });

    // ---- Theme ----
    app.get('/api/theme', (req, res) => {
      res.json({ ok: true, theme: this._currentTheme });
    });

    // ---- Avatars ----
    app.get('/api/avatars', (req, res) => {
      res.json({ ok: true, avatars: this._currentAvatars });
    });

    // ---- Local image proxy ----
    // WebUI 页面运行在 http(s)://host:port，无法加载宿主机的 file:// 图片；
    // 渲染器镜像 DOM 时会把本地图片 src 重写为 /api/local-image?path=<绝对路径>。
    // 仅允许 main.js 注入的目录白名单（用户数据目录 / 工作区 / 当前工作目录）。
    app.get('/api/local-image', (req, res) => {
      try {
        if (typeof this.resolveLocalImage !== 'function') {
          return res.status(403).json({ ok: false, error: this._t('imageProxyDisabled') });
        }
        const requested = String(req.query.path || '');
        if (!requested) return res.status(400).json({ ok: false, error: this._t('missingPath') });
        const resolved = this.resolveLocalImage(requested);
        if (!resolved) return res.status(403).json({ ok: false, error: this._t('pathForbidden') });
        const stat = fs.statSync(resolved);
        if (!stat.isFile() || stat.size > 64 * 1024 * 1024) {
          return res.status(400).json({ ok: false, error: this._t('invalidImage') });
        }
        const mime =
          WebControlService.MIME_BY_EXT[path.extname(resolved).toLowerCase()] ||
          'application/octet-stream';
        res.setHeader('Content-Type', mime);
        res.setHeader('Cache-Control', 'private, max-age=3600');
        fs.createReadStream(resolved)
          .on('error', () => {
            try {
              res.end();
            } catch (_) {}
          })
          .pipe(res);
      } catch (e) {
        res.status(404).json({ ok: false, error: (e as { message?: string }).message });
      }
    });

    // ---- Status ----
    app.get('/api/status', (req, res) => {
      res.json({
        ok: true,
        agentStatus: this._agentStatus,
        conversationId: this._currentConversationId,
        title: this._currentTitle,
        tarot: this._currentTarot,
        pendingApproval: this._pendingApproval
          ? {
              toolName: this._pendingApproval.toolName,
              args: this._pendingApproval.args,
            }
          : null,
      });
    });

    // ---- Conversations ----
    app.get('/api/history', async (req, res) => {
      try {
        const history = this.onGetHistory ? await this.onGetHistory() : [];
        res.json({ ok: true, history });
      } catch (e) {
        res.json({ ok: false, error: (e as { message?: string }).message });
      }
    });

    app.get('/api/conversation/:id', async (req, res) => {
      try {
        const conv = this.onGetConversation ? await this.onGetConversation(req.params.id) : null;
        res.json({ ok: true, conversation: conv });
      } catch (e) {
        res.json({ ok: false, error: (e as { message?: string }).message });
      }
    });

    app.delete('/api/conversation/:id', async (req, res) => {
      try {
        if (this.onDeleteConversation) await this.onDeleteConversation(req.params.id);
        res.json({ ok: true });
      } catch (e) {
        res.json({ ok: false, error: (e as { message?: string }).message });
      }
    });

    // ---- Chat ----
    app.post('/api/chat/new', async (req, res) => {
      try {
        const id = this.onNewChat ? await this.onNewChat() : null;
        res.json({ ok: true, conversationId: id });
      } catch (e) {
        res.json({ ok: false, error: (e as { message?: string }).message });
      }
    });

    app.post('/api/chat/send', async (req, res) => {
      try {
        const { message } = req.body;
        if (!message) return res.json({ ok: false, error: this._t('emptyMessage') });
        if (this.onSendMessage) await this.onSendMessage(message);
        res.json({ ok: true });
      } catch (e) {
        res.json({ ok: false, error: (e as { message?: string }).message });
      }
    });

    app.post('/api/chat/stop', async (req, res) => {
      try {
        if (this.onStopAgent) await this.onStopAgent();
        res.json({ ok: true });
      } catch (e) {
        res.json({ ok: false, error: (e as { message?: string }).message });
      }
    });

    // ---- File Upload ----
    app.post('/api/upload-attachment', async (req, res) => {
      try {
        const { name, type, data } = req.body as { name?: string; type?: string; data?: string };
        const result = await this._saveUpload(name, type, data);
        if (result.ok) res.json(result);
        else res.json({ ok: false, error: result.error });
      } catch (e) {
        console.error('[WebControl] Upload error:', (e as { message?: string }).message);
        res.json({ ok: false, error: (e as { message?: string }).message });
      }
    });

    // ---- Approval ----
    app.post('/api/approval/respond', (req, res) => {
      const { approved } = req.body;
      if (this.onApprovalResponse) {
        this.onApprovalResponse(!!approved);
        this._pendingApproval = null;
      }
      res.json({ ok: true });
    });

    // ---- Messages (current conversation) ----
    app.get('/api/messages', (req, res) => {
      res.json({ ok: true, messages: this._currentMessages });
    });

    // ---- Delete a turn (user + matching assistant) ----
    app.post('/api/chat/delete-turn', (req, res) => {
      const { timestamp } = req.body as { timestamp?: number };
      if (!timestamp) return res.json({ ok: false, error: 'Missing timestamp' });
      const msgs = this._currentMessages;
      const idx = msgs.findIndex((m) => m.timestamp === timestamp);
      if (idx === -1) return res.json({ ok: false, error: 'Message not found' });
      const msg = msgs[idx];
      let startIdx = idx,
        endIdx = idx;
      if (msg.role === 'user') {
        // Extend forward to cover matching assistant (skip system messages in between)
        for (let i = idx + 1; i < msgs.length; i++) {
          if (msgs[i].role === 'assistant') {
            endIdx = i;
            break;
          }
          if (msgs[i].role === 'user') break;
        }
      } else if (msg.role === 'assistant') {
        // Extend backward to cover matching user (skip system messages in between)
        for (let i = idx - 1; i >= 0; i--) {
          if (msgs[i].role === 'user') {
            startIdx = i;
            break;
          }
          if (msgs[i].role === 'assistant') break;
        }
      }
      this._currentMessages.splice(startIdx, endIdx - startIdx + 1);
      this.broadcast({ type: 'messagesSync', messages: this._currentMessages });
      res.json({ ok: true });
    });

    // ---- WebSocket for real-time updates ----
    // 同源 WebUI 通过 session cookie 认证；跨源客户端（Electron Remote 模式）
    // 无法携带 cookie，因此允许先建立连接，再通过首条 'auth' 消息完成认证。
    app.ws('/ws', (ws, req) => {
      ws._authenticated = !!req.session?.authenticated;
      if (ws._authenticated) {
        this._attachWsClient(ws);
      } else {
        // 未认证：等待 auth 消息，10 秒超时自动关闭
        ws._authTimer = setTimeout(() => {
          if (!ws._authenticated) {
            try {
              ws.close(4001, this._t('authTimeout'));
            } catch {}
          }
        }, 10000);
      }

      ws.on('close', () => {
        if (ws._authTimer) {
          clearTimeout(ws._authTimer);
          ws._authTimer = null;
        }
        this.wsClients.delete(ws);
        console.log('[WebControl] WS client disconnected, total:', this.wsClients.size);
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw as string) as WsMessage;
          this._handleWsMessage(ws, msg);
        } catch (e) {
          console.error('[WebControl] WS message error:', (e as { message?: string }).message);
        }
      });
    });

    // ---- Serve Web UI ----
    app.get('/', (req, res) => {
      res.send(this._getHtml());
    });

    // Start server
    return new Promise((resolve, reject) => {
      try {
        this.server = app.listen(this.config!.port, '0.0.0.0', () => {
          this.running = true;
          this.port = this.config!.port;
          this.app = app;
          console.log(`[WebControl] Server started on port ${this.config!.port} (0.0.0.0)`);
          resolve({
            ok: true,
            port: this.config!.port,
            message: this._t('started', { port: this.config!.port }),
          });
        });
        // 跟踪所有底层 socket，stop() 时强制销毁，避免 keep-alive 连接导致 server.close() 回调永不触发
        this.server.on('connection', (socket) => {
          this._sockets.add(socket);
          socket.on('close', () => this._sockets.delete(socket));
        });
        this.server.on('error', (e) => {
          console.error('[WebControl] Server error:', e.message);
          reject(e);
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  async stop(): Promise<{ ok: boolean }> {
    if (!this.running) return { ok: true };
    return new Promise((resolve) => {
      // 关闭所有 WebSocket 客户端
      for (const ws of this.wsClients) {
        try {
          ws.close();
        } catch {}
      }
      this.wsClients.clear();

      const finish = () => {
        this.running = false;
        this.server = null;
        this.app = null;
        this._sockets.clear();
        console.log('[WebControl] Server stopped');
        resolve({ ok: true });
      };

      if (this.server) {
        // server.close() 仅停止接受新连接，回调需等所有现存连接关闭才触发。
        // keep-alive HTTP 连接会一直挂着，导致回调永不执行、IPC 永久挂起。
        // 因此先 close() 停止监听，再主动销毁所有底层 socket 强制断开。
        this.server.close(() => finish());
        for (const socket of this._sockets) {
          try {
            socket.destroy();
          } catch {}
        }
        // 兜底：2 秒后无论 close 回调是否触发都 resolve，避免按钮永久无响应
        setTimeout(() => finish(), 2000);
      } else {
        this.running = false;
        resolve({ ok: true });
      }
    });
  }

  // ---- Push updates to all WebSocket clients ----

  broadcast(data: unknown): void {
    // 短路：无客户端时跳过 JSON.stringify，避免空转序列化巨大对象导致 OOM
    if (this.wsClients.size === 0) return;
    const json = JSON.stringify(data);
    for (const ws of this.wsClients) {
      try {
        if (ws.readyState === 1) ws.send(json);
      } catch {}
    }
  }

  pushMessage(role: string, content: unknown, extra: Record<string, unknown> = {}): void {
    const msg: ChatMessage = { role, content, timestamp: Date.now(), ...extra };
    this._currentMessages.push(msg);
    this.broadcast({ type: 'message', message: msg });
  }

  pushStatus(status: string): void {
    this._agentStatus = status;
    this.broadcast({ type: 'status', agentStatus: status });
  }

  pushApproval(toolName: string, args: unknown): void {
    this._pendingApproval = { toolName, args };
    this.broadcast({ type: 'approval', toolName, args });
  }

  clearApproval(): void {
    this._pendingApproval = null;
    this.broadcast({ type: 'approvalCleared' });
  }

  pushToolCall(toolName: string, args: unknown, status: string, result: unknown): void {
    this.broadcast({
      type: 'toolCall',
      toolName,
      args,
      status,
      result: typeof result === 'string' ? result : JSON.stringify(result),
    });
  }

  pushConversationSwitch(conversationId: string): void {
    this._currentConversationId = conversationId;
    this._currentMessages = [];
    this.broadcast({ type: 'conversationSwitch', conversationId });
  }

  pushHistoryMessages(messages: ChatMessage[] | null | undefined): void {
    this._currentMessages = messages || [];
    this.broadcast({ type: 'messagesSync', messages: this._currentMessages });
  }

  pushTheme(vars: Record<string, unknown>): void {
    this._currentTheme = vars;
    this.broadcast({ type: 'theme', theme: vars });
  }

  pushTarot(card: unknown): void {
    this._currentTarot = card;
    this.broadcast({ type: 'tarot', card });
  }

  pushTitle(title?: string | null): void {
    this._currentTitle = title || '';
    this.broadcast({ type: 'title', title: this._currentTitle });
  }

  pushAvatars(avatars: unknown): void {
    this._currentAvatars = avatars;
    this.broadcast({ type: 'avatars', avatars });
  }

  // 模式切换同步：渲染器 → 主进程 → WS 广播 → WebUI
  pushModeSwitch(mode: string): void {
    this._currentMode = mode;
    this.broadcast({ type: 'modeSwitch', mode });
  }

  // 上下文进度更新（圆扇形指示器）：{used, max, percentage, details}
  pushContextProgress(data: Record<string, unknown>): void {
    this._currentContextProgress = data;
    this.broadcast({ type: 'contextProgress', data });
  }
  pushSubscriptionUsage(data: { mode?: string; [key: string]: unknown }): void {
    this._subscriptionUsage ||= {};
    this._subscriptionUsage[data.mode || 'chat'] = data;
    this.broadcast({ type: 'subscriptionUsage', data });
  }

  // 重新优化按钮可见性同步
  pushReoptimizeState(visible: unknown): void {
    this._reoptimizeVisible = !!visible;
    this.broadcast({ type: 'reoptimizeState', visible: !!visible });
  }

  // 屏幕软键盘状态同步（WebUI 显示/切换）
  pushOskState(state: Record<string, unknown> | null | undefined): void {
    this._oskState = state || null;
    this.broadcast({ type: 'oskState', state: this._oskState });
  }

  // DOM 镜像更新：渲染器 → WS 广播
  // mirror_head / 小 mirror_body（<2MB）：缓存供新客户端重放
  // 分块 mirror_body（start/chunk/end）：主进程不累积合并（35MB+ 会导致 OOM），直接逐块广播
  //   新客户端连接时由 onMirrorInit 拉取最新 body
  pushMirrorUpdate(data: MirrorUpdate): void {
    if (data.type === 'mirror_head') {
      try {
        const size = JSON.stringify(data).length;
        if (size <= 2 * 1024 * 1024) this._cachedHead = data;
        else
          console.warn(
            `[WebControl] mirror_head too large (${(size / 1024 / 1024).toFixed(2)}MB), skip caching`,
          );
      } catch {}
      this.broadcast(data);
    } else if (data.type === 'mirror_body') {
      // 小包直接缓存 + 广播
      try {
        const size = JSON.stringify(data).length;
        if (size <= 2 * 1024 * 1024) this._cachedBody = data;
        else
          console.warn(
            `[WebControl] mirror_body too large (${(size / 1024 / 1024).toFixed(2)}MB), skip caching`,
          );
      } catch {}
      this.broadcast(data);
    } else {
      // 分块消息（mirror_body_start/chunk/end）和其他增量事件：直接广播，不在主进程累积
      this.broadcast(data);
    }
  }

  // 将已认证的 ws 加入客户端集合并发送 init 快照
  // head 快照很小（通常 <100KB），直接重放缓存确保样式立即可用
  // body 快照较大，由 onMirrorInit 触发渲染器推送（或分块传输）
  _attachWsClient(ws: WsClient): void {
    this.wsClients.add(ws);
    console.log('[WebControl] WS client connected, total:', this.wsClients.size);
    try {
      ws.send(
        JSON.stringify({
          type: 'init',
          agentStatus: this._agentStatus,
          conversationId: this._currentConversationId,
          messages: this._currentMessages,
          pendingApproval: this._pendingApproval,
          theme: this._currentTheme,
          tarot: this._currentTarot,
          title: this._currentTitle,
          avatars: this._currentAvatars,
          mode: this._currentMode,
          contextProgress: this._currentContextProgress,
          subscriptionUsage: this._subscriptionUsage || {},
          reoptimizeVisible: this._reoptimizeVisible,
          oskState: this._oskState,
        }),
      );
      // 立即重放缓存的 head 快照（样式），确保新客户端不出现无样式闪烁
      if (this._cachedHead) {
        ws.send(JSON.stringify(this._cachedHead));
      }
      // 请求渲染器推送最新 body 快照（head 也可顺便刷新，但缓存通常已足够）
      if (typeof this.onMirrorInit === 'function') this.onMirrorInit();
    } catch {}
  }

  // 保存上传文件到工作目录（HTTP 与 WS 上传共用）
  async _saveUpload(
    name: string | undefined,
    type: string | undefined,
    data: string | undefined,
  ): Promise<UploadResult> {
    if (!name || !data) return { ok: false, error: this._t('missingFileInfo') };
    const base64Data = data.replace(/^data:[^;]+;base64,/, '');
    const buf = Buffer.from(base64Data, 'base64');
    if (typeof this.vmUploader === 'function') {
      try {
        const up = await this.vmUploader(buf, name);
        if (up)
          return up.ok
            ? { ok: true, path: up.vmPath as string, name, type, location: 'vm' }
            : { ok: false, error: up.error || this._t('vmUploadFailed') };
      } catch (error) {
        return {
          ok: false,
          error: this._t('vmUploadError', { error: (error as { message?: string }).message }),
        };
      }
    }
    const safeName = name.replace(/[^a-zA-Z0-9._\-]/g, '_').substring(0, 100);
    const saveDir = this.workDir || os.tmpdir();
    if (this.workDir && !fs.existsSync(this.workDir)) {
      fs.mkdirSync(this.workDir, { recursive: true });
    }
    const savePath = path.join(saveDir, safeName);
    fs.writeFileSync(savePath, buf);
    console.log('[WebControl] File uploaded to workspace:', savePath, 'size:', buf.length);

    return { ok: true, path: savePath, name, type };
  }

  async _handleWsMessage(ws: WsClient, msg: WsMessage): Promise<void> {
    // 未认证连接只允许 auth 消息
    if (!ws._authenticated && msg.type !== 'auth') return;
    switch (msg.type) {
      // 跨源认证：用密码 + 可选 TOTP 完成握手
      case 'auth': {
        if (ws._authenticated) return;
        const { password, totpCode } = msg;
        // 认证失败：先发 auth_fail 让客户端清旧凭据/显示错误，再关闭连接
        const fail = (err: string) => {
          try {
            ws.send(JSON.stringify({ type: 'auth_fail', error: err }));
          } catch {}
          try {
            ws.close(4003, err);
          } catch {}
        };
        if (!password) {
          fail(this._t('missingPassword'));
          return;
        }
        bcrypt
          .compare(password, this.config!.passwordHash)
          .then((ok) => {
            if (!ok) {
              fail(this._t('wrongPassword'));
              return;
            }
            if (this.config!.enable2FA) {
              if (!totpCode || !this.verifyTOTP(totpCode)) {
                fail(this._t('wrongTotp'));
                return;
              }
            }
            ws._authenticated = true;
            if (ws._authTimer) {
              clearTimeout(ws._authTimer);
              ws._authTimer = null;
            }
            this._attachWsClient(ws);
          })
          .catch(() => {
            fail(this._t('authFailed'));
          });
        return;
      }
      case 'sendMessage':
        if (msg.message && this.onSendMessage) this.onSendMessage(msg.message);
        break;
      case 'newChat':
        if (this.onNewChat) this.onNewChat();
        break;
      case 'approvalResponse':
        if (this.onApprovalResponse) {
          this.onApprovalResponse(!!msg.approved);
          this._pendingApproval = null;
        }
        break;
      case 'stopAgent':
        if (this.onStopAgent) this.onStopAgent();
        break;
      case 'loadConversation':
        if (msg.id && this.onLoadConversation) this.onLoadConversation(msg.id);
        break;
      // 切换模式：WebUI → 主进程 → IPC → 渲染器
      case 'switchMode':
        if (msg.mode && this.onSwitchMode) this.onSwitchMode(msg.mode);
        break;
      // 重新优化工具选择
      case 'reoptimizeTools':
        if (this.onReoptimizeTools) this.onReoptimizeTools();
        break;
      // 远程切换屏幕软键盘
      case 'toggleOsk':
        if (this.onToggleOsk) this.onToggleOsk();
        break;
      // DOM 镜像：WebUI UI 事件转发到渲染器
      case 'ui_event':
        if (this.onUiEvent) this.onUiEvent(msg);
        break;
      // WebUI 请求当前状态快照（模式、上下文进度、重新优化按钮可见性）
      case 'requestState':
        try {
          ws.send(
            JSON.stringify({
              type: 'stateSnapshot',
              mode: this._currentMode || 'chat',
              contextProgress: this._currentContextProgress || null,
              subscriptionUsage: this._subscriptionUsage || {},
              reoptimizeVisible: !!this._reoptimizeVisible,
              oskState: this._oskState,
              voiceCapabilities: this._voiceCapabilities,
            }),
          );
        } catch {}
        break;
      // WebUI 请求语音引擎能力状态（模型是否就绪、唤醒/STT/TTS 可用）
      case 'voiceGetStatus':
        try {
          ws.send(JSON.stringify({ type: 'voiceStatus', capabilities: this._voiceCapabilities }));
        } catch {}
        break;
      // 远程客户端请求历史对话列表
      case 'getHistory':
        Promise.resolve(this.onGetHistory ? this.onGetHistory() : [])
          .then((history) => {
            try {
              ws.send(JSON.stringify({ type: 'history', history: history || [] }));
            } catch {}
          })
          .catch((e: unknown) => {
            try {
              ws.send(
                JSON.stringify({
                  type: 'history',
                  history: [],
                  error: (e as { message?: string }).message,
                }),
              );
            } catch {}
          });
        break;
      // 远程客户端删除对话
      case 'deleteConversation':
        if (msg.id) {
          const id = msg.id;
          Promise.resolve(this.onDeleteConversation ? this.onDeleteConversation(id) : null)
            .then(() => {
              try {
                ws.send(JSON.stringify({ type: 'conversationDeleted', id, ok: true }));
              } catch {}
            })
            .catch((e: unknown) => {
              try {
                ws.send(
                  JSON.stringify({
                    type: 'conversationDeleted',
                    id,
                    ok: false,
                    error: (e as { message?: string }).message,
                  }),
                );
              } catch {}
            });
        }
        break;
      // 远程客户端上传附件（跨源无法用 HTTP + cookie，故走 WS）
      case 'uploadAttachment':
        try {
          const r = await this._saveUpload(msg.name, msg.mimeType, msg.data);
          ws.send(JSON.stringify({ ...r, mimeType: r.type, type: 'uploadResult' }));
          // 通知渲染器有文件从 WebUI 上传，刷新附件列表
          if (r.ok && typeof this.onFileUploaded === 'function') {
            const isImage = /\.(png|jpg|jpeg|gif|bmp|webp|svg)$/i.test(r.name || '');
            this.onFileUploaded(r.path, r.name, isImage);
          }
        } catch (e) {
          try {
            ws.send(
              JSON.stringify({
                type: 'uploadResult',
                ok: false,
                error: (e as { message?: string }).message,
              }),
            );
          } catch {}
        }
        break;
      // ---- 语音：WebUI 音频帧（Int16 PCM → base64, 16kHz mono）----
      case 'voiceAudio':
        try {
          if (msg.samples && msg.sessionId && typeof this.onVoiceAudio === 'function') {
            const buf = Buffer.from(msg.samples, 'base64');
            this.onVoiceAudio(
              msg.sessionId,
              buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
            );
          }
        } catch {}
        break;
      // ---- 语音：STT 会话控制（start/stop/cancel）----
      case 'voiceSttControl':
        try {
          if (typeof this.onVoiceSttControl === 'function') {
            this.onVoiceSttControl(msg);
          }
        } catch {}
        break;
    }
  }

  // ===== 语音事件 → WebUI WS 广播 =====
  // 由 main.js voiceIpc.onVoiceEvent 回调调用
  /**
   * 更新语音引擎能力状态（模型就绪、唤醒/STT/TTS 可用）。
   * @param {object} caps { ready, workerRunning, wakeActive, sttActiveSessions, missing, ... }
   */
  setVoiceCapabilities(caps: Record<string, unknown> | null | undefined): void {
    this._voiceCapabilities = caps ? { ...caps } : null;
    if (this.running && this.wsClients.size > 0) {
      this.broadcast({ type: 'voiceStatus', capabilities: this._voiceCapabilities });
    }
  }
  pushVoiceEvent(channel: string, payload: VoiceEventPayload): void {
    try {
      if (!this.running || this.wsClients.size === 0) return;
      switch (channel) {
        case 'voice:stt-partial':
          this.broadcast({ type: 'sttPartial', sessionId: payload.sessionId, text: payload.text });
          break;
        case 'voice:stt-final':
          this.broadcast({ type: 'sttFinal', sessionId: payload.sessionId, text: payload.text });
          break;
        case 'voice:tts-audio':
          if (payload && payload.samples) {
            const buf = Buffer.from(payload.samples as ArrayBuffer);
            this.broadcast({
              type: 'ttsAudio',
              reqId: payload.reqId,
              samples: buf.toString('base64'),
              sampleRate: payload.sampleRate || 24000,
              progress: payload.progress,
            });
          }
          break;
        case 'voice:tts-done':
          this.broadcast({ type: 'ttsDone', reqId: payload.reqId });
          break;
        case 'voice:tts-error':
          this.broadcast({ type: 'ttsError', reqId: payload.reqId, error: payload.error });
          break;
        case 'voice:wake':
          this.broadcast({ type: 'wakeHit', keyword: payload.keyword, action: payload.action });
          break;
        case 'voice:error':
          this.broadcast({ type: 'voiceError', error: payload.error, scope: payload.scope });
          break;
        default:
          break;
      }
    } catch {}
  }

  // ---- Inline HTML for Web UI (DOM Mirror) ----
  // 最小化壳页面：CSS/HTML 由渲染器通过 mirror_head / mirror_body 消息推送
  // 事件委托捕获 click/input/change/submit，生成 CSS path 转发到渲染器执行
  _getHtml(): string {
    const lang = _i18n.normalizeLanguage(this.onGetSettings?.()?.language || _i18n.getLanguage());
    const slice = _i18n.getPrefixSlice('main.webui')[lang];
    const esc = (s: unknown): string =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>CIBYP Web Control</title>
<link rel="stylesheet" href="/static/fa/fontawesome.min.css">
<style data-shell>
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
#app{height:100vh;display:flex}
#mirror-loading{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;background:var(--bg-primary,#f5f7fa);color:var(--text-secondary,#666);font-size:14px;z-index:99999;flex-direction:column;gap:12px}
#mirror-loading.hidden{display:none}
#mirror-loading .spinner{width:32px;height:32px;border:3px solid var(--border,#ddd);border-top-color:var(--accent,#4f8cff);border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
#login-overlay{position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.5);z-index:99998}
#login-overlay.show{display:flex}
#login-box{background:var(--bg-primary,#fff);padding:24px 32px;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.2);width:320px}
#login-box h2{font-size:16px;margin-bottom:16px;color:var(--text-primary,#333);text-align:center}
#login-box input{width:100%;padding:10px 12px;border:1px solid var(--border,#ddd);border-radius:6px;font-size:14px;margin-bottom:10px;outline:none;background:var(--bg-secondary,#fff);color:var(--text-primary,#333)}
#login-box input:focus{border-color:var(--accent,#4f8cff)}
#login-box button{width:100%;padding:10px;border:none;border-radius:6px;background:var(--accent,#4f8cff);color:#fff;font-size:14px;cursor:pointer}
#login-box button:hover{opacity:.9}
#login-box .err{color:#e74c3c;font-size:12px;margin-bottom:8px;display:none}
#connection-switcher{display:none!important}
#btn-minimize,#btn-maximize,#btn-close{display:none!important}
.titlebar-drag{-webkit-app-region:none!important}
#titlebar{display:flex}
</style>
</head>
<body>
<div id="mirror-loading"><div class="spinner"></div><div>${esc(slice.syncing)}</div></div>
<div id="login-overlay"><div id="login-box"><h2>${esc(slice.loginTitle)}</h2><div class="err" id="login-err"></div><input type="password" id="login-pw" placeholder="${esc(slice.passwordPlaceholder)}"><input type="text" id="login-totp" placeholder="${esc(slice.totpPlaceholder)}"><button id="login-btn">${esc(slice.loginBtn)}</button></div></div>
<div id="titlebar"></div>
<div id="app"></div>
<script>
(function(){
  var TR=${JSON.stringify(slice).replace(/</g, '\\u003c')};
  var ws=null,authenticated=false,applyingRemote=false,reconnectTimer=null;
  var voiceMessageHandler=null,voiceConnectionHandler=null;
  var loginOverlay=document.getElementById('login-overlay');
  var loginErr=document.getElementById('login-err');
  var loadingEl=document.getElementById('mirror-loading');

  function getStoredCreds(){
    try{var s=sessionStorage.getItem('cibyp_creds');if(s)return JSON.parse(s);}catch(e){}
    return null;
  }
  function storeCreds(c){try{sessionStorage.setItem('cibyp_creds',JSON.stringify(c));}catch(e){}}

  function connect(){
    var proto=location.protocol==='https:'?'wss:':'ws:';
    var sock=new WebSocket(proto+'//'+location.host+'/ws');
    ws=sock;
    sock.onopen=function(){
      var c=getStoredCreds();
      if(c&&c.password){
        sock.send(JSON.stringify({type:'auth',password:c.password,totpCode:c.totpCode||''}));
      }else{
        showLogin();
      }
    };
    sock.onmessage=function(ev){
      var msg;try{msg=JSON.parse(ev.data);}catch(e){return;}
      handle(msg);
      if(voiceMessageHandler)voiceMessageHandler(msg);
    };
    sock.onclose=function(){
      if(ws!==sock)return;
      ws=null;
      if(!authenticated){
        sessionStorage.removeItem('cibyp_creds');
        showLogin();
      }
      if(reconnectTimer)clearTimeout(reconnectTimer);
      reconnectTimer=setTimeout(connect,2000);
    };
    sock.onerror=function(){};
  }

  function showLogin(){
    loadingEl.classList.add('hidden');
    loginOverlay.classList.add('show');
    loginErr.style.display='none';
  }

  document.getElementById('login-btn').onclick=function(){
    var pw=document.getElementById('login-pw').value;
    var totp=document.getElementById('login-totp').value;
    if(!pw){loginErr.textContent=TR.enterPassword;loginErr.style.display='block';return;}
    loginErr.style.display='none';
    sessionStorage.removeItem('cibyp_creds');
    if(!ws||ws.readyState!==1)connect();
    function tryAuth(){
      if(ws&&ws.readyState===1){
        ws.send(JSON.stringify({type:'auth',password:pw,totpCode:totp||''}));
        storeCreds({password:pw,totpCode:totp||''});
      }else{setTimeout(tryAuth,200);}
    }
    setTimeout(tryAuth,300);
  };
  document.getElementById('login-pw').addEventListener('keydown',function(e){if(e.key==='Enter')document.getElementById('login-btn').click();});
  document.getElementById('login-totp').addEventListener('keydown',function(e){if(e.key==='Enter')document.getElementById('login-btn').click();});

  var _bodyChunks=null;
  function handle(msg){
    switch(msg.type){
      case 'init':
        authenticated=true;
        loginOverlay.classList.remove('show');
        if(msg.theme)applyThemeVars(msg.theme);
        Object.values(msg.subscriptionUsage||{}).forEach(applySubscriptionUsage);
        if(voiceConnectionHandler)voiceConnectionHandler();
        break;
      case 'mirror_head':
        applyHead(msg);
        loadingEl.classList.add('hidden');
        break;
      case 'mirror_body':
        applyBody(msg);
        loadingEl.classList.add('hidden');
        break;
      case 'mirror_body_start':
        _bodyChunks={transferId:msg.transferId,chunks:new Array(msg.totalChunks),totalChunks:msg.totalChunks,received:0};
        break;
      case 'mirror_body_chunk':
        if(_bodyChunks&&_bodyChunks.transferId===msg.transferId){
          _bodyChunks.chunks[msg.index]=msg.chunk;
          _bodyChunks.received++;
        }
        break;
      case 'mirror_body_end':
        if(_bodyChunks&&_bodyChunks.transferId===msg.transferId){
          try{
            var fullJson=_bodyChunks.chunks.join('');
            var snapshot=JSON.parse(fullJson);
            applyBody(snapshot);
            loadingEl.classList.add('hidden');
          }catch(e){console.error('[WebUI] Failed to reassemble chunked mirror_body:',e);}
          _bodyChunks=null;
        }
        break;
      case 'theme':
        applyThemeVars(msg.theme);
        break;
      case 'dom_append':
        applyDomAppend(msg);
        break;
      case 'dom_clear':
        applyDomClear(msg);
        break;
      case 'dom_replace':
        applyDomReplace(msg);
        break;
      case 'dom_remove':
        applyDomRemove(msg);
        break;
      case 'dom_update':
        applyDomUpdate(msg);
        break;
      case 'dom_text':
        applyDomText(msg);
        break;
      case 'dom_value':
        applyDomValue(msg);
        break;
      case 'file_download':
        if(msg.data){
          var binary=atob(msg.data);
          var bytes=new Uint8Array(binary.length);
          for(var i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
          var blob=new Blob([bytes],{type:msg.mimeType||'application/octet-stream'});
          var url=URL.createObjectURL(blob);
          var a=document.createElement('a');
          a.href=url;
          a.download=msg.filename||'download';
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(url);
        }
        break;
      case 'modeSwitch':
        applyModeSwitch(msg.mode);
        break;
      case 'contextProgress':
        applyContextProgress(msg.data);
        break;
      case 'subscriptionUsage':
        applySubscriptionUsage(msg.data);
        break;
      case 'stateSnapshot':
        Object.values(msg.subscriptionUsage||{}).forEach(applySubscriptionUsage);
        if(msg.contextProgress)applyContextProgress(msg.contextProgress);
        break;
      case 'oskState':
        applyOskState(msg.state);
        break;
      case 'auth_fail':
        authenticated=false;
        loginErr.textContent=msg.error||TR.authFailed;
        loginErr.style.display='block';
        loginOverlay.classList.add('show');
        loadingEl.classList.add('hidden');
        sessionStorage.removeItem('cibyp_creds');
        break;
    }
  }


  function applyDomAppend(msg){
    applyingRemote=true;
    try{
      var container=document.querySelector(msg.container);
      if(!container)return;
      if(msg.before){
        var ref=container.querySelector(msg.before);
        if(ref){
          ref.insertAdjacentHTML('beforebegin',msg.html);
        }else{
          container.insertAdjacentHTML('beforeend',msg.html);
        }
      }else{
        container.insertAdjacentHTML('beforeend',msg.html);
      }
      container.scrollTop=container.scrollHeight;
    }catch(e){console.error('[WebUI] dom_append error:',e);}
    finally{setTimeout(function(){applyingRemote=false;},20);}
  }

  function applyDomClear(msg){
    applyingRemote=true;
    try{
      var container=document.querySelector(msg.container);
      if(container)container.innerHTML='';
    }catch(e){console.error('[WebUI] dom_clear error:',e);}
    finally{setTimeout(function(){applyingRemote=false;},20);}
  }

  function applyDomReplace(msg){
    applyingRemote=true;
    try{
      var container=document.querySelector(msg.container);
      if(container)container.innerHTML=msg.html||'';
    }catch(e){console.error('[WebUI] dom_replace error:',e);}
    finally{setTimeout(function(){applyingRemote=false;},20);}
  }

  function applyDomRemove(msg){
    applyingRemote=true;
    try{
      var el=document.querySelector(msg.selector);
      if(el)el.remove();
    }catch(e){console.error('[WebUI] dom_remove error:',e);}
    finally{setTimeout(function(){applyingRemote=false;},20);}
  }

  function applyDomUpdate(msg){
    applyingRemote=true;
    try{
      var el=document.querySelector(msg.selector);
      if(!el)return;
      var inChat=false;
      var chatContainers=['#chat-messages','#code-chat-messages','#babe-chat-messages'];
      for(var i=0;i<chatContainers.length;i++){
        var c=document.querySelector(chatContainers[i]);
        if(c&&c.contains(el)){inChat=true;break;}
      }
      if(msg.attr!==undefined){
        el.setAttribute(msg.attr,msg.value!=null?msg.value:'');
        if(msg.attr==='aria-hidden')el.inert=msg.value==='true';
      }else{
        if(msg.html!==undefined&&el.outerHTML){
          el.outerHTML=msg.html;
        }
      }
      if(inChat){
        for(var j=0;j<chatContainers.length;j++){
          var cc=document.querySelector(chatContainers[j]);
          if(cc){cc.scrollTop=cc.scrollHeight;}
        }
      }
    }catch(e){console.error('[WebUI] dom_update error:',e);}
    finally{setTimeout(function(){applyingRemote=false;},20);}
  }

  function applyDomText(msg){
    applyingRemote=true;
    try{
      var el=document.querySelector(msg.selector);
      if(el)el.textContent=msg.text!=null?msg.text:'';
    }catch(e){console.error('[WebUI] dom_text error:',e);}
    finally{setTimeout(function(){applyingRemote=false;},20);}
  }

  function applyDomValue(msg){
    applyingRemote=true;
    try{
      var el=document.querySelector(msg.selector);
      if(el&&'value'in el){
        el.value=msg.value!=null?msg.value:'';
        el.dispatchEvent(new Event('input',{bubbles:true}));
      }
    }catch(e){console.error('[WebUI] dom_value error:',e);}
    finally{setTimeout(function(){applyingRemote=false;},20);}
  }

  function applyModeSwitch(mode){
    applyingRemote=true;
    try{
      document.querySelectorAll('.mode-btn').forEach(function(b){
        b.classList.toggle('active',b.dataset.mode===mode);
      });
      document.querySelectorAll('.page').forEach(function(p){p.classList.remove('active');});
      var pageMap={chat:'page-chat',code:'page-code',babe:'page-babe'};
      var pageId=pageMap[mode];
      if(pageId){
        var pg=document.getElementById(pageId);
        if(pg)pg.classList.add('active');
      }
      var chatModeNavs=['chat','history'];
      var codeModeNavs=['code','code-history'];
      var babeModeNavs=['babe','babe-history'];
      var showNavs,hideNavs;
      if(mode==='chat'){showNavs=chatModeNavs;hideNavs=codeModeNavs.concat(babeModeNavs);}
      else if(mode==='code'){showNavs=codeModeNavs;hideNavs=chatModeNavs.concat(babeModeNavs);}
      else if(mode==='babe'){showNavs=babeModeNavs;hideNavs=chatModeNavs.concat(codeModeNavs);}
      if(showNavs&&hideNavs){
        showNavs.forEach(function(p){
          var el=document.querySelector('.nav-item[data-page="'+p+'"]');
          if(el)el.classList.remove('hidden');
        });
        hideNavs.forEach(function(p){
          var el=document.querySelector('.nav-item[data-page="'+p+'"]');
          if(el)el.classList.add('hidden');
        });
      }
      var bars={chat:'chat-session-tabs',code:'code-session-tabs',babe:'babe-session-tabs'};
      Object.keys(bars).forEach(function(m){
        var bar=document.getElementById(bars[m]);
        if(bar)bar.style.display=(m===mode)?'flex':'none';
      });
    }catch(e){console.error('[WebUI] modeSwitch error:',e);}
    finally{setTimeout(function(){applyingRemote=false;},20);}
  }

  function applyOskState(state){
    applyingRemote=true;
    try{
      var btn=document.getElementById('osk-toggle-btn');
      if(btn){
        if(state&&state.visible){
          btn.classList.add('active');
          btn.setAttribute('data-active','1');
        }else{
          btn.classList.remove('active');
          btn.setAttribute('data-active','0');
        }
        if(state&&state.mode)btn.setAttribute('title',TR.oskTitle.replace('{mode}',state.mode));
      }
    }catch(e){console.error('[WebUI] oskState error:',e);}
    finally{setTimeout(function(){applyingRemote=false;},20);}
  }

  function applyContextProgress(d){
    if(!d)return;
    var mode=d.mode||'chat';
    var fillId,textId,indId;
    if(mode==='code'){fillId='code-context-progress-fill';textId='code-context-progress-text';indId='code-context-indicator';}
    else if(mode==='babe'){fillId='babe-context-progress-fill';textId='babe-context-progress-text';indId='babe-context-indicator';}
    else{fillId='context-progress-fill';textId='context-progress-text';indId='chat-context-indicator';}
    var fill=document.getElementById(fillId);
    var text=document.getElementById(textId);
    var ind=document.getElementById(indId);
    var pct=d.percentage||0;
    var used=d.used||0;
    var max=d.max||0;
    if(fill)fill.setAttribute('stroke-dasharray',pct+' '+(100-pct));
    if(text){
      var fmt=function(n){return n>=1000?(n/1000).toFixed(1)+'K':''+n;};
      text.textContent=(d.exact===false?'~':'')+fmt(used)+'/'+fmt(max);
    }
    if(ind){
      ind.dataset.used=used;
      ind.dataset.max=max;
      if(pct>=95)ind.dataset.level='danger';
      else if(pct>=80)ind.dataset.level='warn';
      else ind.dataset.level='normal';
    }
  }
  var subscriptionUsageStates={};
  function applySubscriptionUsage(data){
    if(!data||!data.indicator)return;
    var mode=data.mode||'chat';
    subscriptionUsageStates[mode]=data;
    var el=document.getElementById(mode+'-budget-mini-bar');
    if(!el)return;
    el.style.display='';el.title=data.indicator.title;el.dataset.level=data.indicator.level;
    var fill=el.querySelector('.bmb-fill'),label=el.querySelector('.bmb-cost');
    if(fill)fill.style.width=data.indicator.pct+'%';
    if(label)label.textContent=data.indicator.text;
  }

  function applyThemeVars(t){
    if(!t)return;
    var root=document.documentElement;
    var map={
      accent:'--accent',accentLight:'--accent-light',accentDark:'--accent-dark',
      accentBg:'--accent-bg',accentBgHover:'--accent-bg-hover',
      bgPrimary:'--bg-primary',bgSecondary:'--bg-secondary',bgTertiary:'--bg-tertiary',bgHover:'--bg-hover'
    };
    for(var k in map){if(t[k])root.style.setProperty(map[k],t[k]);}
    if(typeof t.customCss==='string'){
      var cs=document.getElementById('cibyp-custom-global-css');
      if(t.customCss.trim()){
        if(!cs){cs=document.createElement('style');cs.id='cibyp-custom-global-css';}
        cs.textContent=t.customCss;
        document.head.appendChild(cs);
      }else if(cs){cs.remove();}
    }
  }

  function applyHead(msg){
    var html=msg.html||'';
    html=html.replace(/<script[\\s\\S]*?<\\/script>/gi,'');
    if(msg.theme_mode)document.documentElement.setAttribute('data-theme',msg.theme_mode);
    var head=document.head;
    var toRemove=head.querySelectorAll('link:not([href*="fontawesome"]),style:not([data-shell])');
    for(var i=0;i<toRemove.length;i++)toRemove[i].remove();
    var parser=new DOMParser();
    var doc=parser.parseFromString('<html><head>'+html+'</head><body></body></html>','text/html');
    var nodes=doc.querySelectorAll('link,style');
    for(var j=0;j<nodes.length;j++){
      var node=nodes[j].cloneNode(true);
      if(node.tagName==='LINK'&&node.rel==='stylesheet'){
        var href=node.getAttribute('href');
        if(href&&!href.startsWith('http')&&!href.startsWith('//')&&!href.startsWith('/')){
          // ../css/theme.css -> /css/theme.css
          // ../../../node_modules/katex/dist/katex.min.css -> /node_modules/katex/dist/katex.min.css
          // ../../../assets/fonts/fontawesome.min.css -> /assets/fonts/fontawesome.min.css
          var cleaned=href;
          while(cleaned.indexOf('../')===0) cleaned=cleaned.substring(3);
          node.setAttribute('href','/'+cleaned);
        }
      }
      head.appendChild(node);
    }
    loadingEl.classList.add('hidden');
  }

  function applyBody(msg){
    applyingRemote=true;
    var focusInfo=null;
    var activeEl=document.activeElement;
    if(activeEl&&(activeEl.tagName==='INPUT'||activeEl.tagName==='TEXTAREA')&&activeEl.id){
      focusInfo={
        id:activeEl.id,
        value:activeEl.value,
        selectionStart:activeEl.selectionStart,
        selectionEnd:activeEl.selectionEnd
      };
    }
    if(msg.titlebar){
      var tb=document.getElementById('titlebar');
      if(tb)tb.outerHTML=msg.titlebar;
      var newTb=document.getElementById('titlebar');
      if(newTb){
        ['btn-minimize','btn-maximize','btn-close'].forEach(function(btnId){
          var b=newTb.querySelector('#'+btnId);
          if(b)b.style.display='none';
        });
        var cs=newTb.querySelector('#connection-switcher');
        if(cs)cs.style.display='none';
        newTb.querySelectorAll('.titlebar-drag').forEach(function(el){el.style.webkitAppRegion='none';});
      }
    }
    var app=document.getElementById('app');
    var scrolls=[];
    if(app){
      var all=app.querySelectorAll('*');
      for(var i=0;i<all.length;i++){
        var el=all[i];
        if(el.scrollTop>0||el.scrollLeft>0){
          var p=cssPath(el);
          if(p)scrolls.push({path:p,top:el.scrollTop,left:el.scrollLeft});
        }
      }
    }
    app.innerHTML=msg.html||'';
    Object.values(subscriptionUsageStates).forEach(applySubscriptionUsage);
    for(var k=0;k<scrolls.length;k++){
      var s=scrolls[k];
      var el=document.querySelector(s.path);
      if(el){el.scrollTop=s.top;el.scrollLeft=s.left;}
    }
    if(focusInfo){
      var restored=document.getElementById(focusInfo.id);
      if(restored&&(restored.tagName==='INPUT'||restored.tagName==='TEXTAREA')){
        try{
          restored.value=focusInfo.value;
          restored.focus();
          if(focusInfo.selectionStart!==null){
            restored.setSelectionRange(focusInfo.selectionStart,focusInfo.selectionEnd);
          }
        }catch(e){}
      }
    }
    var canvases=app.querySelectorAll('canvas');
    for(var c=0;c<canvases.length;c++){
      var cv=canvases[c];
      var div=document.createElement('div');
      div.style.cssText='width:'+(cv.style.width||'100%')+';height:'+(cv.style.height||'200px')+';min-height:100px;display:flex;align-items:center;justify-content:center;background:var(--bg-secondary,#ebebeb);color:var(--text-tertiary,#999);font-size:12px;border-radius:4px;';
      div.textContent=TR.canvasNotMirrorable;
      if(cv.parentNode)cv.parentNode.replaceChild(div,cv);
    }
    if(msg.modals){
      var oldModals=document.getElementById('webui-modals');
      if(oldModals)oldModals.remove();
      var modalsContainer=document.createElement('div');
      modalsContainer.id='webui-modals';
      modalsContainer.innerHTML=msg.modals;
      document.body.appendChild(modalsContainer);
    }
    setTimeout(function(){applyingRemote=false;},20);
  }

  function cssPath(el){
    if(!el||el.nodeType!==1)return'';
    if(el.id)return'#'+el.id;
    var parts=[];
    var cur=el;
    while(cur&&cur.nodeType===1&&cur!==document.documentElement){
      var selector=cur.nodeName.toLowerCase();
      if(cur.id){parts.unshift('#'+cur.id);break;}
      var parent=cur.parentNode;
      if(parent&&parent.children){
        var typeIdx=1;
        var sib=cur.previousElementSibling;
        while(sib){
          if(sib.nodeName.toLowerCase()===selector)typeIdx++;
          sib=sib.previousElementSibling;
        }
        var sameType=0;
        for(var si=0;si<parent.children.length;si++){
          if(parent.children[si].nodeName.toLowerCase()===selector)sameType++;
        }
        if(sameType>1)selector+=':nth-of-type('+typeIdx+')';
      }
      if(cur.className&&typeof cur.className==='string'){
        var cls=cur.className.trim().split(/\\s+/).slice(0,2).join('.');
        if(cls)selector+='.'+cls;
      }
      parts.unshift(selector);
      cur=cur.parentNode;
    }
    return parts.join(' > ');
  }

  function sendEvent(evtType,target,extra){
    if(applyingRemote||!ws||ws.readyState!==1)return;
    if(target.closest('#mirror-loading')||target.closest('#login-overlay'))return;
    var path=cssPath(target);
    if(!path)return;
    var data={type:'ui_event',event:evtType,target:path};
    if(extra)for(var k in extra)data[k]=extra[k];
    ws.send(JSON.stringify(data));
  }

  function handleLocalFileUpload(){
    var input=document.createElement('input');
    input.type='file';
    input.multiple=true;
    input.onchange=function(){
      if(!input.files||!input.files.length)return;
      var pending=input.files.length;
      var results=[];
      for(var i=0;i<input.files.length;i++){
        (function(file){
          var reader=new FileReader();
          reader.onload=function(){
            var dataUrl=reader.result;
            var base64=dataUrl.split(',')[1];
            if(ws&&ws.readyState===1){
              ws.send(JSON.stringify({type:'uploadAttachment',name:file.name,mimeType:file.type,data:dataUrl}));
            }
            pending--;
            if(pending===0){
            }
          };
          reader.readAsDataURL(file);
        })(input.files[i]);
      }
    };
    input.click();
  }

  function handleLocalCamera(){
    var modal=document.createElement('div');
    modal.className='modal-overlay';
    modal.style.cssText='position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.7);z-index:99999;display:flex;align-items:center;justify-content:center;';
    var box=document.createElement('div');
    box.style.cssText='background:#fff;border-radius:12px;padding:20px;max-width:90vw;max-height:90vh;display:flex;flex-direction:column;gap:12px;';
    var video=document.createElement('video');
    video.style.cssText='max-width:80vw;max-height:70vh;border-radius:8px;';
    video.autoplay=true;video.playsinline=true;
    var btnRow=document.createElement('div');
    btnRow.style.cssText='display:flex;gap:8px;justify-content:center;';
    var btnCancel=document.createElement('button');
    btnCancel.textContent=TR.cancel;btnCancel.style.cssText='padding:8px 16px;border-radius:6px;border:1px solid #ccc;cursor:pointer;background:#f5f5f5;';
    var btnCapture=document.createElement('button');
    btnCapture.textContent=TR.capture;btnCapture.style.cssText='padding:8px 16px;border-radius:6px;border:none;cursor:pointer;background:#007bff;color:#fff;';
    btnRow.appendChild(btnCancel);btnRow.appendChild(btnCapture);
    box.appendChild(video);box.appendChild(btnRow);
    modal.appendChild(box);document.body.appendChild(modal);
    var stream=null;
    navigator.mediaDevices.getUserMedia({video:true}).then(function(s){stream=s;video.srcObject=s;}).catch(function(err){alert(TR.cameraError.replace('{error}',err.message));modal.remove();});
    function close(){if(stream){stream.getTracks().forEach(function(t){t.stop();});}modal.remove();}
    btnCancel.onclick=close;
    btnCapture.onclick=function(){
      var canvas=document.createElement('canvas');
      canvas.width=video.videoWidth;canvas.height=video.videoHeight;
      canvas.getContext('2d').drawImage(video,0,0);
      var dataUrl=canvas.toDataURL('image/png');
      var name='camera-'+Date.now()+'.png';
      if(ws&&ws.readyState===1){
        ws.send(JSON.stringify({type:'uploadAttachment',name:name,mimeType:'image/png',data:dataUrl}));
      }
      close();
    };
  }

  document.addEventListener('click',function(e){
    if(applyingRemote)return;
    var target=e.target;
    var btnAttach=target.closest('#btn-attach-file');
    var btnCodeAttach=target.closest('#btn-code-attach-file');
    var btnCamera=target.closest('#btn-camera');
    if(btnAttach||btnCodeAttach){
      e.preventDefault();e.stopPropagation();
      handleLocalFileUpload();
      return;
    }
    if(btnCamera){
      e.preventDefault();e.stopPropagation();
      handleLocalCamera();
      return;
    }
    var link=target.closest('a');
    if(link){
      var href=link.getAttribute('href');
      if(href&&(href.indexOf('http://')===0||href.indexOf('https://')===0)){
        e.preventDefault();e.stopPropagation();
        window.open(href,'_blank');
        return;
      }
      e.preventDefault();
    }
    sendEvent('click',target);
  },true);

  document.addEventListener('input',function(e){
    if(applyingRemote)return;
    sendEvent('input',e.target,{value:e.target.value});
  },true);

  document.addEventListener('change',function(e){
    if(applyingRemote)return;
    sendEvent('change',e.target,{value:e.target.value,checked:e.target.checked});
  },true);

  document.addEventListener('submit',function(e){
    if(applyingRemote)return;
    e.preventDefault();
    sendEvent('submit',e.target);
  },true);

  connect();
(function(){
  if(!('AudioContext' in window || 'webkitAudioContext' in window)) return;
  if(!ws){ console.warn('[Voice] WS not connected'); return; }

  var loc=window.location;
  var isSecure=loc.protocol==='https:'||loc.hostname==='localhost'||loc.hostname==='127.0.0.1'||loc.hostname==='::1'||loc.hostname==='[::1]';
  if(!isSecure){
    console.warn('[Voice] insecure context (https or localhost required), microphone disabled. Use http://localhost:'+(loc.port||3030)+' to access.');
  }

  var VOICE_READY=true;
  var mic=null,player=null,sttSession=null,listening=false,voiceReady=true;
  var ttsCtx=null,ttsGain=null,ttsVol=1,activeTts={}; // reqId->{nextTime,sources:Set,done}

  var WORKLET_BLOB=URL.createObjectURL(new Blob(['class PcmEncoder extends AudioWorkletProcessor{constructor(o){super();this.ratio=sampleRate/'+(16000)+';this.buf=new Float32Array(0);this.pos=0;this.chunkSize='+(1600)+';}process(inputs){var ch=inputs[0]&&inputs[0][0];if(!ch||!ch.length)return true;var m=new Float32Array(this.buf.length+ch.length);m.set(this.buf,0);m.set(ch,this.buf.length);this.buf=m;while((this.buf.length-1-this.pos)/this.ratio>=this.chunkSize){var out=new Int16Array(this.chunkSize);for(var i=0;i<this.chunkSize;i++){var p=this.pos+i*this.ratio,idx=Math.floor(p),f=p-idx,a=this.buf[idx]||0,b=this.buf[idx+1]||0,s=a+(b-a)*f;s=Math.max(-1,Math.min(1,s));out[i]=s<0?s*32768:s*32767;}this.port.postMessage(out.buffer,[out.buffer]);this.pos+=this.chunkSize*this.ratio;}var c=Math.floor(this.pos);if(c>1){this.buf=this.buf.slice(c-1);this.pos-=c-1;}return true}}registerProcessor("pcm-enc",PcmEncoder);'],{type:"application/javascript"}));

  async function startMic(onChunk){
    if(mic&&mic.stream){ return; }
    var stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
    var ctx=new (AudioContext||webkitAudioContext)();
    await ctx.audioWorklet.addModule(WORKLET_BLOB);
    var src=ctx.createMediaStreamSource(stream);
    var node=new AudioWorkletNode(ctx,"pcm-enc");
    node.port.onmessage=function(e){ if(onChunk) onChunk(e.data); };
    var gain=ctx.createGain();gain.gain.value=0;
    src.connect(node);node.connect(gain);gain.connect(ctx.destination);
    mic={stream:stream,ctx:ctx,node:node};
  }
  function stopMic(){
    if(mic){ try{mic.node.disconnect();}catch(_){} try{mic.stream.getTracks().forEach(function(t){t.stop();});}catch(_){} try{mic.ctx.close();}catch(_){} mic=null; }
  }

  function arrayBufferToBase64(buf){ var s="",b=new Uint8Array(buf);for(var i=0;i<b.length;i++)s+=String.fromCharCode(b[i]);return btoa(s); }
  function base64ToArrayBuffer(b64){ var s=atob(b64),len=s.length,b=new Uint8Array(len);for(var i=0;i<len;i++)b[i]=s.charCodeAt(i);return b.buffer; }

  // ---- STT ----
  async function startStt(){
    if(listening) return;
    if(!isSecure){ updateSttText(TR.micInsecure.replace('{host}',loc.hostname||TR.insecureContext)); setTimeout(updateSttText,3500,''); return; }
    sttSession='web-'+Date.now();
    ws.send(JSON.stringify({type:'voiceSttControl',action:'start',sessionId:sttSession}));
    try{
      await startMic(function(b){ ws.send(JSON.stringify({type:'voiceAudio',sessionId:sttSession,samples:arrayBufferToBase64(b)})); });
    }catch(err){
      ws.send(JSON.stringify({type:'voiceSttControl',action:'cancel',sessionId:sttSession}));
      updateSttText(TR.micFailed.replace('{error}',err&&err.message?err.message:err));
      setTimeout(updateSttText,3500,'');
      return;
    }
    listening=true;updateMicBtn();
  }
  async function stopStt(cancel){
    if(!listening) return;
    listening=false;updateMicBtn();
    try{ stopMic(); }catch(_){}
    ws.send(JSON.stringify({type:'voiceSttControl',action:cancel?'cancel':'stop',sessionId:sttSession}));
  }

  function ttsSetup(){
    if(!ttsCtx){ ttsCtx=new (AudioContext||webkitAudioContext)(); ttsGain=ttsCtx.createGain();ttsGain.gain.value=ttsVol;ttsGain.connect(ttsCtx.destination); }
    if(ttsCtx.state==='suspended') ttsCtx.resume().catch(function(){});
  }
  function ttsPush(reqId,b64,sr){
    ttsSetup();
    var buf=base64ToArrayBuffer(b64);
    var i16=new Int16Array(buf),f32=new Float32Array(i16.length);
    for(var i=0;i<i16.length;i++)f32[i]=i16[i]/32768;
    if(f32.length===0) return;
    var ab=ttsCtx.createBuffer(1,f32.length,sr||24000);ab.getChannelData(0).set(f32);
    var st=activeTts[reqId];
    if(!st){st={nextTime:0,sources:new Set(),done:false};activeTts[reqId]=st;}
    var now=ttsCtx.currentTime;
    if(st.nextTime<now+0.03)st.nextTime=now+0.03;
    var src=ttsCtx.createBufferSource();src.buffer=ab;src.connect(ttsGain);
    st.sources.add(src);
    src.onended=function(){st.sources.delete(src);if(st.done&&st.sources.size===0)delete activeTts[reqId];};
    src.start(st.nextTime);st.nextTime+=ab.duration;
  }
  function ttsDone(reqId){var st=activeTts[reqId];if(st){st.done=true;if(st.sources.size===0)delete activeTts[reqId];}}
  function ttsStopAll(){ for(var id in activeTts){var s=activeTts[id];s.sources.forEach(function(x){try{x.stop();}catch(_){}});} activeTts={}; }

  // Share the current connection with the shell, including reconnects.
  voiceMessageHandler=function(m){
    try{
      switch(m.type){
        case'sttPartial':if(m.sessionId===sttSession&&listening){ updateSttText(m.text); } break;
        case'sttFinal':if(m.sessionId===sttSession){ updateSttText(m.text);stopStt(false); } break;
        case'ttsAudio':ttsPush(m.reqId,m.samples,m.sampleRate);break;
        case'ttsDone':ttsDone(m.reqId);break;
        case'ttsError':console.warn('[Voice] TTS error',m.error);break;
        case'voiceStatus':
          if(m.capabilities){
            voiceReady=(m.capabilities.ready!==false)&&!!m.capabilities.workerRunning;
            if(!voiceReady){ if(micBtn){micBtn.disabled=true;micBtn.style.opacity=.35;micBtn.title=TR.voiceNotReady;} }
            else if(micBtn){ micBtn.disabled=false;micBtn.style.opacity=1;micBtn.title=TR.voiceInput; }
          }
          break;
        case'wakeHit':if(!listening) startStt(); break;
        case'voiceError':console.warn('[Voice]',m.error);break;
      }
    }catch(_){}
  };

  var micBtn=document.createElement('button');
  micBtn.id='btn-webui-mic';micBtn.title=TR.voiceInput;
  micBtn.style.cssText='position:fixed;bottom:20px;right:20px;z-index:99999;width:48px;height:48px;border-radius:50%;border:none;background:var(--accent,#4f8cff);color:#fff;font-size:20px;cursor:pointer;box-shadow:0 4px 16px rgba(0,0,0,.3);transition:transform .15s';
  micBtn.innerHTML='<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>';
  micBtn.onclick=function(){ if(listening) stopStt(false); else startStt(); };
  document.body.appendChild(micBtn);

  var sttDisplay=document.createElement('div');
  sttDisplay.id='webui-stt-display';
  sttDisplay.style.cssText='position:fixed;bottom:76px;left:50%;transform:translateX(-50%);z-index:99999;max-width:80vw;padding:8px 16px;border-radius:12px;background:rgba(0,0,0,.75);color:#fff;font-size:13px;display:none;text-align:center;line-height:1.4';
  document.body.appendChild(sttDisplay);

  function updateMicBtn(){ micBtn.style.background=listening?'#e74c3c':'var(--accent,#4f8cff)'; }
  function updateSttText(text){ sttDisplay.textContent=text||'';sttDisplay.style.display=text?'block':'none'; }

  function requestVoiceCaps(){ try{ ws.send(JSON.stringify({type:'voiceGetStatus'})); }catch(_){} }
  voiceConnectionHandler=requestVoiceCaps;
  setTimeout(requestVoiceCaps,3000);

  (function(){
    var ov=null,imgEl=null,label=null,scale=1,fitScale=1,tx=0,ty=0,fit=true,drag=null;
    function ensure(){
      if(ov)return;
      ov=document.createElement('div');
      ov.style.cssText='position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.82);display:none;align-items:center;justify-content:center;flex-direction:column';
      ov.innerHTML='<div style="position:absolute;top:12px;right:16px;display:flex;gap:8px;align-items:center">'
        +'<button data-z="out" style="width:36px;height:36px;border-radius:9px;border:none;background:rgba(255,255,255,.16);color:#fff;font-size:16px;cursor:pointer">−</button>'
        +'<span data-z="label" style="color:#fff;font-size:12px;min-width:46px;text-align:center;font-variant-numeric:tabular-nums">100%</span>'
        +'<button data-z="in" style="width:36px;height:36px;border-radius:9px;border:none;background:rgba(255,255,255,.16);color:#fff;font-size:16px;cursor:pointer">+</button>'
        +'<button data-z="fit" style="height:36px;padding:0 12px;border-radius:9px;border:none;background:rgba(255,255,255,.16);color:#fff;font-size:12px;cursor:pointer">'+TR.fitWindow+'</button>'
        +'<a data-z="dl" download style="height:36px;display:inline-flex;align-items:center;padding:0 12px;border-radius:9px;background:rgba(255,255,255,.16);color:#fff;font-size:12px;text-decoration:none;cursor:pointer">'+TR.download+'</a>'
        +'<button data-z="close" style="width:36px;height:36px;border-radius:9px;border:none;background:rgba(255,255,255,.16);color:#fff;font-size:16px;cursor:pointer">×</button>'
        +'</div>'
        +'<img data-z="img" style="max-width:92vw;max-height:88vh;transform-origin:center center;cursor:grab;user-select:none;-webkit-user-drag:none" draggable="false">';
      document.body.appendChild(ov);
      imgEl=ov.querySelector('[data-z="img"]');
      label=ov.querySelector('[data-z="label"]');
      function apply(){ imgEl.style.transform='translate('+tx+'px,'+ty+'px) scale('+scale+')'; label.textContent=Math.round(scale*100)+'%'; }
      function zoom(next,cx,cy){
        next=Math.max(.05,Math.min(8,next));
        if(cx!=null){
          var r=ov.getBoundingClientRect(),px=cx-r.left-r.width/2,py=cy-r.top-r.height/2,k=next/scale;
          tx=px-(px-tx)*k; ty=py-(py-ty)*k;
        }
        scale=next; fit=false; apply();
      }
      function fitView(){
        if(!imgEl.naturalWidth)return;
        var s=Math.min((window.innerWidth-80)/imgEl.naturalWidth,(window.innerHeight-80)/imgEl.naturalHeight,1);
        fitScale=Math.max(.05,s); scale=fitScale; tx=0; ty=0; fit=true; apply();
      }
      function close(){ ov.style.display='none'; }
      ov.addEventListener('click',function(e){
        var z=e.target.getAttribute&&e.target.getAttribute('data-z');
        if(z==='close'||e.target===ov)close();
        else if(z==='in')zoom(scale*1.25);
        else if(z==='out')zoom(scale/1.25);
        else if(z==='fit')fitView();
      });
      ov.addEventListener('wheel',function(e){e.preventDefault();zoom(scale*(e.deltaY<0?1.12:.9),e.clientX,e.clientY);},{passive:false});
      ov.addEventListener('mousedown',function(e){drag={x:e.clientX,y:e.clientY,tx:tx,ty:ty};imgEl.style.cursor='grabbing';e.preventDefault();});
      window.addEventListener('mousemove',function(e){if(!drag)return;tx=drag.tx+(e.clientX-drag.x);ty=drag.ty+(e.clientY-drag.y);fit=false;apply();});
      window.addEventListener('mouseup',function(){drag=null;if(imgEl)imgEl.style.cursor='grab';});
      imgEl.addEventListener('dblclick',function(){ if(fit){scale=1;tx=0;ty=0;fit=false;apply();}else fitView(); });
      window.addEventListener('keydown',function(e){ if(ov.style.display==='none')return; if(e.key==='Escape')close(); else if(e.key==='0')fitView(); else if(e.key==='1'){scale=1;tx=0;ty=0;fit=false;apply();} });
      window.addEventListener('resize',function(){ if(ov.style.display!=='none'&&fit)fitView(); });
      ov._fit=fitView;
      ov._img=imgEl;
    }
    document.addEventListener('click',function(e){
      var img=e.target.closest?e.target.closest('img[data-previewable],.chat-image,img.chat-image'):null;
      if(!img)return;
      ensure();
      tx=0;ty=0;fit=true;
      imgEl.src=img.src;
      var a=ov.querySelector('[data-z="dl"]');
      try{ a.href=img.src; a.download=(img.dataset.localPath||'').split(/[\\/]/).pop()||'image.png'; }catch(_){}
      ov.style.display='flex';
      var doFit=function(){ov._fit();};
      if(imgEl.complete&&imgEl.naturalWidth)doFit();else imgEl.onload=doFit;
    },true);
  })();

  window.voiced=true;
})();
})();
</script>
</body>
</html>`;
  }
}

WebControlService.MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
};

export { WebControlService };
