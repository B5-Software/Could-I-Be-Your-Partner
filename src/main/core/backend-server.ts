/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const crypto: typeof import('node:crypto') = require('node:crypto');
const http: typeof import('node:http') = require('node:http');
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const { APP_ROOT } = require('../../shared/repo-paths') as { APP_ROOT: string };
const wire = require('../../shared/wire-values') as {
  replacer: (key: string, value: unknown) => unknown;
  reviver: (key: string, value: unknown) => unknown;
};
const { featuresForEngine, normalizeEngine } = require('../../shared/backend-capabilities') as {
  featuresForEngine: (engine: unknown) => Record<string, boolean>;
  normalizeEngine: (value: unknown, fallback?: string) => string;
};

const ROOT = APP_ROOT;

type NextFunction = (error?: unknown) => void;

interface ExpressRequest {
  headers: Record<string, string | undefined>;
  method: string;
  url: string;
  originalUrl: string;
  path: string;
  query: Record<string, string | string[] | undefined>;
  body: unknown;
  socket: {
    remoteAddress?: string;
    destroy(): void;
    once(event: string, listener: (...args: unknown[]) => void): unknown;
    on(event: string, listener: (...args: unknown[]) => void): unknown;
    end(data?: string, callback?: () => void): unknown;
  };
  secure?: boolean;
  remotePrincipal?: { id?: unknown; scopes?: unknown } | null;
  [key: string]: unknown;
}

interface ExpressResponse {
  locals: {
    holdRequestSlot: () => () => void;
    [key: string]: unknown;
  };
  destroyed: boolean;
  headersSent: boolean;
  set(field: string | Record<string, string>, value?: string): ExpressResponse;
  status(code: number): ExpressResponse;
  json(body?: unknown): unknown;
  type(value: string): ExpressResponse;
  send(body?: unknown): unknown;
  sendFile(path: string): unknown;
  redirect(url: string): unknown;
  end(body?: unknown): unknown;
  setHeader(name: string, value: string): unknown;
  once(event: string, listener: () => void): ExpressResponse;
  off(event: string, listener: () => void): ExpressResponse;
  on(event: string, listener: () => void): ExpressResponse;
}

type ExpressMiddleware = (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => unknown;

interface UpgradeSocketLike {
  authToken?: string;
  destroy(): void;
  end(data?: string, callback?: () => void): unknown;
  once(event: string, listener: (...args: unknown[]) => void): unknown;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface WebSocketLike {
  peerAddress?: string;
  authToken?: string;
  waitingForAuth?: boolean;
  authorize: () => boolean;
  readyState: number;
  bufferedAmount: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate(): void;
  on(event: 'message', listener: (data: string | Buffer, binary: boolean) => void): unknown;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}

interface WssLike {
  clients: Set<WebSocketLike>;
  prependListener(
    event: string,
    listener: (socket: WebSocketLike, request: ExpressRequest) => void,
  ): unknown;
}

interface DesktopSocketsLike {
  clients: Set<WebSocketLike>;
  close(): void;
  handleUpgrade(
    req: ExpressRequest,
    socket: UpgradeSocketLike,
    head: Buffer,
    callback: (...args: unknown[]) => void,
  ): void;
}

interface CodeOssLike {
  proxy(req: ExpressRequest, res: ExpressResponse): unknown;
  upgrade(req: ExpressRequest, socket: UpgradeSocketLike, head: Buffer): unknown;
}

interface DesktopEndpointLike {
  accept: (...args: unknown[]) => void;
}

interface RemotePrincipal {
  id?: unknown;
  scopes?: string[];
  [key: string]: unknown;
}

interface RemoteServiceLike {
  credentials?: {
    authenticate(token: string): RemotePrincipal | null | undefined;
  } | null;
  devices?: {
    authenticate(token: string): unknown;
  } | null;
  [key: string]: unknown;
}

interface BackendServerDispatch {
  (request: unknown): unknown;
  remote?: RemoteServiceLike | null;
}

interface EventBusLike {
  addSink(listener: (channel: string, payload: unknown) => unknown): (() => void) | undefined;
}

interface WebConfig {
  passwordHash?: string;
  enable2FA?: boolean;
  totpSecret?: string;
  [key: string]: unknown;
}

interface BackendServerOptions {
  dispatch: BackendServerDispatch;
  eventBus: EventBusLike;
  token?: string;
  ui?: boolean;
  config?: WebConfig;
  codeoss?: CodeOssLike | null;
  desktop?: DesktopEndpointLike | null;
  engine?: unknown;
}

interface SessionRecord {
  expires: number;
  scopes?: string[];
}

interface AttemptRecord {
  count: number;
  until: number;
}

interface RequestEntry {
  signature: string;
  pending: boolean;
  reply?: string;
  bytes?: number;
  finishedAt?: number;
  promise?: Promise<string>;
}

interface EventEntry {
  sequence: number;
  encoded: string;
  bytes: number;
}

interface BackendAddress {
  host: string;
  port: number;
  url: string;
}

const cookieToken = (req: ExpressRequest): string =>
  /(?:^|;\s*)cibyp_session=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
const bearerToken = (req: ExpressRequest): string =>
  /^Bearer ([\x21-\x7e]+)$/.exec(req.headers.authorization || '')?.[1] || '';
const credential = (req: ExpressRequest): string =>
  req.headers.authorization === undefined ? cookieToken(req) : bearerToken(req);
const validUpgrade = new Set(['/api/events', '/remote/v2/events', '/remote/v2/devices']);
const RPC_CACHE_BYTES = 16 * 1024 * 1024;
const RPC_CACHED_REPLY_BYTES = 4 * 1024 * 1024;

function limitConcurrentRequests(max: number, message: string): ExpressMiddleware {
  let active = 0;
  return (_req, res, next) => {
    if (active >= max)
      return res
        .set({ 'Retry-After': '2', Connection: 'close' })
        .status(429)
        .json({ error: message });
    active++;
    let done = false;
    const release = () => {
      if (done) return;
      done = true;
      res.off('finish', release);
      res.off('close', release);
      active--;
    };
    res.once('finish', release).once('close', release);
    res.locals.holdRequestSlot = () => {
      res.off('close', release);
      return release;
    };
    next();
  };
}

class BackendServer {
  declare dispatch: BackendServerDispatch;
  declare eventBus: EventBusLike;
  declare token: string;
  declare ui: boolean;
  declare config: WebConfig;
  declare codeoss: CodeOssLike | null | undefined;
  declare desktop: DesktopEndpointLike | null | undefined;
  declare engine: string;
  declare sequence: number;
  declare events: EventEntry[];
  declare eventBytes: number;
  declare clients: Set<WebSocketLike>;
  declare upgradedSockets: Set<UpgradeSocketLike>;
  declare sessions: Map<string, SessionRecord>;
  declare requests: Map<string, RequestEntry>;
  declare requestBytes: number;
  declare attempts: Map<string | undefined, AttemptRecord>;
  declare loginInFlight: number;
  declare remote: RemoteServiceLike | null;
  declare server: import('node:http').Server | null;
  declare sessionSweep: ReturnType<typeof setInterval> | null;
  declare wss: WssLike | null;
  declare desktopSockets: DesktopSocketsLike | null;
  declare address: BackendAddress;
  declare unsubscribe: (() => void) | undefined;

  constructor({
    dispatch,
    eventBus,
    token = '',
    ui = false,
    config = {},
    codeoss,
    desktop,
    engine = 'node',
  }: BackendServerOptions) {
    this.dispatch = dispatch;
    this.eventBus = eventBus;
    this.token = token;
    this.ui = ui;
    this.config = config;
    this.codeoss = codeoss;
    this.desktop = ui ? null : desktop;
    this.engine = normalizeEngine(engine);
    this.sequence = 0;
    this.events = [];
    this.eventBytes = 0;
    this.clients = new Set();
    this.upgradedSockets = new Set();
    this.sessions = new Map();
    this.requests = new Map();
    this.requestBytes = 0;
    this.attempts = new Map();
    this.loginInFlight = 0;
    this.remote = dispatch?.remote || null;
  }

  authorized(req: ExpressRequest): boolean {
    const candidate = credential(req);
    if (!candidate || candidate.length > 1024) return false;
    if (this.ownerCredential(candidate)) return true;
    const session = this.sessions.get(candidate);
    if (!session || session.expires < Date.now()) {
      if (session) this.revoke(candidate);
      return false;
    }
    return true;
  }

  ownerCredential(candidate: string | null | undefined): boolean {
    if (!this.token || !candidate || candidate.length > 1024) return false;
    const supplied = Buffer.from(candidate);
    const owner = Buffer.from(this.token);
    return supplied.length === owner.length && crypto.timingSafeEqual(supplied, owner);
  }

  remotePrincipal(req: ExpressRequest): RemotePrincipal | null {
    const token = credential(req);
    if (token.length > 1024) return null;
    return (
      this.remote?.credentials?.authenticate(token) ||
      (this.authorized(req) && {
        id: crypto.createHash('sha256').update(token).digest('hex'),
        scopes: this.sessions.get(token)?.scopes || ['*'],
      }) ||
      null
    );
  }

  trimRequests(): void {
    const now = Date.now();
    const expireBefore = now - 600000;
    const replyExpireBefore = now - 60000;
    for (const [id, entry] of this.requests) {
      if (entry.pending) continue;
      if (entry.finishedAt! < expireBefore || this.requests.size > 512) {
        this.requestBytes -= entry.bytes || 0;
        this.requests.delete(id);
      } else if (
        entry.reply !== undefined &&
        (this.requestBytes > RPC_CACHE_BYTES || entry.finishedAt! < replyExpireBefore)
      ) {
        this.requestBytes -= entry.bytes!;
        entry.bytes = 0;
        entry.reply = undefined;
      }
    }
  }

  ensureSessionSweep(): void {
    if (this.sessionSweep || !this.server) return;
    this.sessionSweep = setInterval(() => {
      this.trimRequests();
      const now = Date.now();
      for (const [token, session] of this.sessions) if (session.expires < now) this.revoke(token);
      if (this.sessions.size === 0 && this.requests.size === 0) {
        clearInterval(this.sessionSweep!);
        this.sessionSweep = null;
      }
    }, 30000);
    this.sessionSweep.unref();
  }

  revoke(token: string): void {
    this.sessions.delete(token);
    for (const socket of this.wss?.clients || [])
      if (socket.authToken === token) socket.close(1008, 'Session ended');
    for (const socket of this.upgradedSockets) if (socket.authToken === token) socket.destroy();
  }

  invalidateSessions(): void {
    for (const token of this.sessions.keys()) this.revoke(token);
    this.attempts.clear();
  }

  exportSwitchSessions(): Array<{ token: string; expires: number; scopes?: string[] }> {
    const now = Date.now();
    const out: Array<{ token: string; expires: number; scopes?: string[] }> = [];
    for (const [token, session] of this.sessions.entries()) {
      if (!session || session.expires <= now) continue;
      out.push({
        token,
        expires: session.expires,
        ...(Array.isArray(session.scopes) ? { scopes: session.scopes } : {}),
      });
    }
    return out;
  }

  importSwitchSessions(list: unknown = []): number {
    const now = Date.now();
    let imported = 0;
    const items = (Array.isArray(list) ? list : []) as Array<
      | {
          token?: unknown;
          expires?: unknown;
          scopes?: unknown;
        }
      | null
      | undefined
    >;
    for (const item of items) {
      if (
        !item ||
        typeof item.token !== 'string' ||
        item.token.length < 16 ||
        item.token.length > 512
      )
        continue;
      const expires = Number(item.expires || 0);
      if (!Number.isFinite(expires) || expires <= now) continue;
      this.sessions.set(item.token, {
        expires,
        ...(Array.isArray(item.scopes) ? { scopes: item.scopes as string[] } : {}),
      });
      imported++;
    }
    if (imported > 0) this.ensureSessionSweep();
    return imported;
  }

  validOrigin(req: ExpressRequest): boolean {
    if (
      req.headers['sec-fetch-site'] === 'cross-site' &&
      !(
        this.ui &&
        req.method === 'GET' &&
        req.headers['sec-fetch-mode'] === 'navigate' &&
        req.headers['sec-fetch-dest'] === 'document' &&
        ['/', '/login'].includes(req.url)
      )
    )
      return false;
    if (!req.headers.origin) return true;
    try {
      const origin = new URL(req.headers.origin);
      return (
        ['http:', 'https:'].includes(origin.protocol) &&
        origin.origin === req.headers.origin &&
        origin.host === req.headers.host
      );
    } catch {
      return false;
    }
  }

  publish(channel: string, payload: unknown): void {
    // Raw model transport is internal; clients receive the normalized Agent
    // callbacks instead. Do not retain two copies of each streamed token.
    if (/^llm:/.test(channel)) return;
    // Skip serialization and replay buffering until HTTP/WS routes are mounted.
    if (!this.wss) {
      ++this.sequence;
      return;
    }
    let encoded: string;
    try {
      encoded = JSON.stringify(
        { sequence: ++this.sequence, channel, payload },
        wire.replacer,
      ) as string;
    } catch {
      return;
    }
    if (
      !/^(?:voice:tts-|voice:hotkey-toggle$|voicebar:wake-hit$|voice-capture:control$)/.test(
        channel,
      )
    ) {
      const bytes = Buffer.byteLength(encoded);
      this.events.push({ sequence: this.sequence, encoded, bytes });
      this.eventBytes += bytes;
    }
    while (this.events.length > 2048 || this.eventBytes > 4 * 1024 * 1024)
      this.eventBytes -= this.events.shift()!.bytes;
    for (const ws of this.clients) {
      if (ws.readyState !== 1) continue;
      if (!ws.authorize()) {
        ws.close(1008, 'Session expired');
        continue;
      }
      if (ws.bufferedAmount > 4 * 1024 * 1024) ws.close(1013, 'Reconnect to refresh');
      else ws.send(encoded);
    }
  }

  installRoutes(server: import('node:http').Server): void {
    const express = require('express');
    const expressWs = require('express-ws');
    const app = express();
    server.on('request', app);
    const ws = expressWs(app, server, {
      wsOptions: { maxPayload: 65536, perMessageDeflate: false },
    });
    this.wss = ws.getWss() as WssLike;
    this.wss.prependListener('connection', (socket: WebSocketLike, request: ExpressRequest) => {
      socket.peerAddress = request.socket.remoteAddress;
      socket.authToken = credential(request);
      socket.waitingForAuth =
        /^\/api\/events(?:\?|$)/.test(request.url) && !this.authorized(request);
      socket.on('error', () => {});
    });
    app.disable('x-powered-by');
    app.set('json replacer', wire.replacer);
    app.use((req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      if (this.ui) res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      if (/^\/(?:api|remote\/v2)(?:\/|$)/.test(req.path))
        res.setHeader('Cache-Control', 'no-store');
      if (!this.validOrigin(req))
        return res.set('Connection', 'close').status(403).json({ error: 'Untrusted origin' });
      next();
    });
    if (this.codeoss)
      app.use('/codeoss', (req: ExpressRequest, res: ExpressResponse) => {
        if (!this.authorized(req)) return res.status(401).end();
        req.url = req.originalUrl;
        this.codeoss!.proxy(req, res);
      });
    const requireAuth: ExpressMiddleware = (req, res, next) => {
      if (!this.authorized(req))
        return res
          .set('Connection', 'close')
          .status(401)
          .json({ error: 'Authentication required' });
      next();
    };
    app.get('/api/health', (_req: ExpressRequest, res: ExpressResponse) =>
      res.json({
        ok: true,
        service: 'cibyp-backend',
        protocol: 1,
        engine: this.engine,
        features: featuresForEngine(this.engine),
      }),
    );
    app.get(
      '/api/files/download',
      async (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
        if (!this.authorized(req)) return res.status(401).end();
        if (typeof req.query.path !== 'string' || !req.query.path || req.query.path.length > 4096)
          return res.status(400).end();
        try {
          const result = (await this.dispatch({
            method: 'ipc:invoke',
            args: ['filePicker:download', req.query.path],
          })) as
            | {
                ok?: unknown;
                error?: unknown;
                name: string;
                bytes: Uint8Array | ArrayBuffer | string;
              }
            | null
            | undefined;
          if (!result?.ok)
            return res.status(400).json({ error: result?.error || 'Download failed' });
          res.setHeader(
            'Content-Disposition',
            "attachment; filename*=UTF-8''" +
              encodeURIComponent(result.name).replace(
                /['()*]/g,
                (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
              ),
          );
          res.setHeader('Cache-Control', 'private, no-store');
          res.type('application/octet-stream').send(Buffer.from(result.bytes as Uint8Array));
        } catch (error) {
          next(error);
        }
      },
    );
    app.post(
      '/api/upload',
      (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
        if (!this.authorized(req))
          return res
            .set('Connection', 'close')
            .status(401)
            .json({ error: 'Authentication required' });
        if (req.headers['x-cibyp-client'] !== '1') return res.status(403).end();
        next();
      },
      limitConcurrentRequests(1, 'Another file upload is in progress'),
      express.raw({ type: 'application/octet-stream', limit: '100mb', inflate: false }),
      requireAuth,
      async (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
        const release = res.locals.holdRequestSlot();
        try {
          if (!Buffer.isBuffer(req.body) || typeof req.query.name !== 'string')
            return res.status(400).json({ error: 'File bytes and name required' });
          const bytes = req.body.buffer.slice(
            req.body.byteOffset,
            req.body.byteOffset + req.body.byteLength,
          );
          const result = (await this.dispatch({
            method: 'ipc:invoke',
            args: ['fs:saveUploadedFile', req.query.name, bytes],
          })) as { ok?: unknown } | null | undefined;
          res.status(result?.ok ? 200 : 400).json(result);
        } catch (error) {
          next(error);
        } finally {
          release();
        }
      },
    );
    if (this.remote) {
      const { mountRemote, RemoteError, errorResponse } = require('../../../packages/remote');
      const authenticate = (req: ExpressRequest): RemotePrincipal | null =>
        this.remotePrincipal(req);
      const readBlob = express.raw({
        type: 'application/octet-stream',
        limit: '8mb',
        inflate: false,
      });
      const limitBlobs = limitConcurrentRequests(4, 'Too many attachment uploads');
      app.post(
        '/remote/v2/rpc',
        (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
          if (!authenticate(req))
            return res
              .set('Connection', 'close')
              .status(401)
              .json(errorResponse(null, new RemoteError('AUTH_REQUIRED')));
          next();
        },
        limitConcurrentRequests(32, 'Too many Remote requests'),
        express.json({ limit: '256kb', inflate: false }),
      );
      mountRemote(app, {
        service: this.remote,
        devices: this.remote.devices,
        authenticate,
        validOrigin: (req: ExpressRequest) => this.validOrigin(req),
        parseBinary: (req: ExpressRequest, res: ExpressResponse, next: NextFunction) =>
          limitBlobs(req, res, () =>
            readBlob(req, res, (error: unknown) => {
              if (error) return next(error);
              const principal = authenticate(req);
              if (
                !principal ||
                principal.id !== req.remotePrincipal?.id ||
                JSON.stringify(principal.scopes) !== JSON.stringify(req.remotePrincipal!.scopes)
              )
                return res.status(401).json(errorResponse(null, new RemoteError('AUTH_REQUIRED')));
              next();
            }),
          ),
      });
    }
    app.post(
      ['/api/login', '/remote/v2/auth/login'],
      (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
        const ip = req.socket.remoteAddress;
        const now = Date.now();
        for (const [address, attempt] of this.attempts)
          if (attempt.until <= now) this.attempts.delete(address);
        let attempt = this.attempts.get(ip);
        if ((!attempt && this.attempts.size >= 512) || (attempt?.count as number) >= 10) {
          res.setHeader('Retry-After', '60');
          return res
            .status(429)
            .json({ error: 'Too many login attempts; try again in one minute' });
        }
        if (!attempt) this.attempts.set(ip, (attempt = { count: 0, until: now + 60000 }));
        attempt!.count++;
        next();
      },
      limitConcurrentRequests(16, 'Too many sign-in requests'),
      express.json({ limit: '8kb', inflate: false }),
      async (req: ExpressRequest, res: ExpressResponse) => {
        if (this.loginInFlight >= 4) {
          res.setHeader('Retry-After', '2');
          return res.status(429).json({ error: 'Too many concurrent sign-ins' });
        }
        const { password, code } = (req.body || {}) as { password?: unknown; code?: unknown };
        const config = this.config;
        let valid: boolean | undefined;
        this.loginInFlight++;
        try {
          valid =
            typeof password === 'string' &&
            password.length < 4096 &&
            !!config.passwordHash &&
            (await require('bcryptjs').compare(password, config.passwordHash));
          if (valid && config.enable2FA) {
            const { TOTP, Secret } = require('otpauth');
            valid =
              new TOTP({
                secret: Secret.fromBase32(config.totpSecret),
                digits: 6,
                period: 30,
              }).validate({
                token: typeof code === 'string' && /^\d{6}$/.test(code) ? code : '',
                window: 1,
              }) !== null;
          }
        } catch {
          valid = false;
        } finally {
          this.loginInFlight--;
        }
        if (!valid || this.config !== config || res.destroyed)
          return res.status(401).json({ error: 'Invalid password or verification code' });
        const token = crypto.randomBytes(32).toString('hex');
        for (const [key, value] of this.sessions) if (value.expires < Date.now()) this.revoke(key);
        if (this.sessions.size >= 128) this.revoke(this.sessions.keys().next().value as string);
        this.sessions.set(token, { expires: Date.now() + 86400000 });
        this.ensureSessionSweep();
        this.attempts.delete(req.socket.remoteAddress);
        res.setHeader(
          'Set-Cookie',
          'cibyp_session=' +
            token +
            '; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400' +
            (req.secure ? '; Secure' : ''),
        );
        res.json({ ok: true, token });
      },
    );
    app.post(
      ['/api/logout', '/remote/v2/auth/logout'],
      (req: ExpressRequest, res: ExpressResponse) => {
        const token = credential(req);
        if (token && this.sessions.has(token)) this.revoke(token);
        res.setHeader('Set-Cookie', 'cibyp_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
        res.json({ ok: true });
      },
    );
    app.get(
      '/api/avatar',
      async (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
        if (!this.authorized(req)) return res.status(401).end();
        try {
          const source = req.query.source;
          if (typeof source !== 'string' || !source || source.length > 4096)
            return res.status(400).end();
          const settings = (await this.dispatch({ method: 'getSettings' })) as Record<
            string,
            { avatar?: unknown } | undefined
          >;
          // Serve configured portraits only, never an arbitrary host file.
          if (!['aiPersona', 'userProfile', 'babe'].some((key) => settings[key]?.avatar === source))
            return res.status(404).end();
          const result = (await this.dispatch({
            method: 'ipc:invoke',
            args: ['avatar:encodeFile', source],
          })) as { ok?: unknown; dataUrl?: string } | null | undefined;
          const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
            result?.dataUrl || '',
          );
          if (!result?.ok || !match) return res.status(404).end();
          res.setHeader('Cache-Control', 'private, no-cache');
          res.type(match[1]).send(Buffer.from(match[2], 'base64'));
        } catch (error) {
          next(error);
        }
      },
    );
    app.post(
      '/api/rpc',
      requireAuth,
      (req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
        if (req.headers['x-cibyp-client'] !== '1')
          return res.status(403).json({ error: 'Client header required' });
        next();
      },
      limitConcurrentRequests(16, 'Too many concurrent requests'),
      express.json({ limit: '16mb', inflate: false, reviver: wire.reviver }),
      requireAuth,
      async (req: ExpressRequest, res: ExpressResponse) => {
        const body = (req.body || {}) as { method?: string; args?: unknown; id?: unknown };
        if (body.method === 'backend:shutdown' && !this.ownerCredential(credential(req)))
          return res.status(403).json({ error: 'Use the local launcher or system tray to quit' });
        if (typeof body.id !== 'string' || !body.id || body.id.length > 160)
          return res.status(400).json({ error: 'Request ID required' });
        const requestKey =
          crypto.createHash('sha256').update(credential(req)).digest('hex') + ':' + body.id;
        // Include the payload in the identity check. A reused ID must not silently
        // turn a different command into the result of an earlier command.
        const signature = crypto
          .createHash('sha256')
          .update(JSON.stringify([body.method, body.args], wire.replacer) as string)
          .digest('hex');
        const prior = this.requests.get(requestKey);
        if (prior && prior.signature !== signature)
          return res.status(409).json({ error: 'Request ID reused with different arguments' });
        if (prior && !prior.pending && prior.reply === undefined)
          return res
            .status(409)
            .json({ error: 'Previous request was processed; reply unavailable' });
        let entry = prior;
        if (!entry) {
          let pendingCount = 0;
          for (const value of this.requests.values()) if (value.pending) pendingCount++;
          if (pendingCount >= 64)
            return res.status(429).json({ error: 'Too many pending requests' });
          const sequence = this.sequence;
          entry = { signature, pending: true };
          entry.promise = Promise.resolve()
            .then(() => this.dispatch(body))
            .then(
              (result) => ({
                result:
                  body.method === 'snapshot'
                    ? { ...(result as Record<string, unknown>), sequence }
                    : result,
              }),
              (error) => ({ error: (error as Error).message }),
            )
            .then((value) => JSON.stringify(value, wire.replacer) as string)
            .catch(() => JSON.stringify({ error: 'Unable to serialize backend reply' }) as string)
            .then((reply) => {
              const bytes = Buffer.byteLength(reply);
              if (this.requests.get(requestKey) === entry && bytes <= RPC_CACHED_REPLY_BYTES) {
                entry!.reply = reply;
                entry!.bytes = bytes;
                this.requestBytes += bytes;
              }
              // Keep the request identity when a reply cannot stay in memory.
              entry!.pending = false;
              entry!.finishedAt = Date.now();
              entry!.promise = undefined;
              this.trimRequests();
              return reply;
            });
          this.requests.set(requestKey, entry);
          this.ensureSessionSweep();
          this.trimRequests();
        }
        const reply = entry.pending ? await entry.promise : entry.reply;
        if (res.destroyed) return;
        if (!this.authorized(req))
          return res.status(401).json({ error: 'Authentication required' });
        res.type('application/json').send(reply);
      },
    );
    app.ws('/api/events', (socket: WebSocketLike, req: ExpressRequest) => {
      if (!this.validOrigin(req)) return socket.close(1008, 'Untrusted origin');
      socket.authorize = () => this.authorized(req);
      let authenticated = false;
      let audioQueue: Promise<unknown> = Promise.resolve(),
        queuedAudio = 0;
      const voiceSessions = new Set<string>();
      const authenticate = (): void => {
        if (authenticated || !this.authorized(req)) return;
        authenticated = true;
        socket.waitingForAuth = false;
        socket.authToken = credential(req);
        clearTimeout(timer);
        const after = Math.max(0, Number(req.query.after) || 0);
        if (after > this.sequence || (this.events.length && after < this.events[0].sequence - 1))
          socket.send(JSON.stringify({ type: 'reset' }));
        else
          for (const event of this.events) if (event.sequence > after) socket.send(event.encoded);
        this.clients.add(socket);
        socket.send(JSON.stringify({ type: 'connected' }));
      };
      const timer = setTimeout(() => socket.close(1008, 'Authentication required'), 5000);
      const expiryTimer = setInterval(() => {
        if (authenticated && !this.authorized(req)) socket.close(1008, 'Session expired');
      }, 30000);
      expiryTimer.unref();
      authenticate();
      socket.on('message', (data, binary) => {
        if (binary) return socket.close(1003, 'Text frames required');
        if (authenticated) {
          if (!this.authorized(req)) return socket.close(1008, 'Session expired');
          if (data.length > 65536) return socket.close(1009, 'Audio frame too large');
          try {
            const value = JSON.parse(String(data), wire.reviver);
            if (
              value.type === 'voice-control' &&
              ['stop', 'cancel'].includes(value.action) &&
              typeof value.id === 'string' &&
              value.id.length <= 160 &&
              typeof value.sessionId === 'string' &&
              value.sessionId.length <= 160
            ) {
              if (queuedAudio >= 128) return socket.close(1009, 'Audio queue full');
              queuedAudio++;
              audioQueue = audioQueue
                .then(
                  () =>
                    socket.readyState === 1 &&
                    socket.authorize() &&
                    this.dispatch({
                      method: 'ipc:invoke',
                      args: ['voice:stt:' + value.action, value.sessionId],
                    }),
                )
                .then((result) => {
                  if (result !== false) voiceSessions.delete(value.sessionId);
                  if (socket.readyState === 1)
                    socket.send(
                      JSON.stringify({ type: 'voice-control-result', id: value.id, result }),
                    );
                })
                .catch((error) => {
                  if (socket.readyState === 1)
                    socket.send(
                      JSON.stringify({
                        type: 'voice-control-result',
                        id: value.id,
                        error: (error as Error).message,
                      }),
                    );
                })
                .finally(() => queuedAudio--);
              return;
            }
            if (
              value.type === 'voice-audio' &&
              typeof value.sessionId === 'string' &&
              value.sessionId.length <= 160 &&
              value.samples instanceof ArrayBuffer &&
              value.samples.byteLength <= 32000 &&
              value.samples.byteLength % 2 === 0
            ) {
              if (
                queuedAudio >= 128 ||
                (voiceSessions.size >= 64 && !voiceSessions.has(value.sessionId))
              )
                return socket.close(1009, 'Audio queue full');
              queuedAudio++;
              voiceSessions.add(value.sessionId);
              audioQueue = audioQueue
                .then(
                  () =>
                    socket.readyState === 1 &&
                    socket.authorize() &&
                    this.dispatch({
                      method: 'ipc:send',
                      args: [
                        'voice:audio',
                        { target: 'stt', sessionId: value.sessionId, samples: value.samples },
                      ],
                    }),
                )
                .catch(() => socket.close(1011, 'Audio dispatch failed'))
                .finally(() => queuedAudio--);
            }
          } catch {
            socket.close(1007, 'Invalid audio frame');
          }
          return;
        }
        if (data.length > 4096) return socket.close(1009, 'Authentication frame too large');
        try {
          const value = JSON.parse(String(data));
          if (value?.type !== 'auth' || typeof value.token !== 'string') return socket.close(1008);
          req.headers.authorization = 'Bearer ' + value.token;
          authenticate();
          if (!authenticated) socket.close(1008);
        } catch {
          socket.close(1008);
        }
      });
      socket.on('close', () => {
        clearTimeout(timer);
        clearInterval(expiryTimer);
        this.clients.delete(socket);
        for (const sessionId of voiceSessions)
          Promise.resolve(
            this.dispatch({ method: 'ipc:invoke', args: ['voice:stt:cancel', sessionId] }),
          ).catch(() => {});
      });
    });
    if (this.ui) {
      app.get('/src/renderer/css/motion.css', (_req: ExpressRequest, res: ExpressResponse) =>
        res.sendFile(path.join(ROOT, 'src/renderer/css/motion.css')),
      );
      app.get('/assets/icons/icon.png', (_req: ExpressRequest, res: ExpressResponse) =>
        res.sendFile(path.join(ROOT, 'assets/icons/icon.png')),
      );
      app.get('/login', async (_req: ExpressRequest, res: ExpressResponse, next: NextFunction) => {
        try {
          const settings = (await this.dispatch({ method: 'getSettings' })) as {
            language?: string;
            theme?: unknown;
            animations?: unknown;
          };
          const { getPrefixSlice, normalizeLanguage } = require('../../shared/i18n.cjs');
          const lang = normalizeLanguage(settings.language);
          const slice = getPrefixSlice('page.webuiLogin');
          const preferences = {
            theme: settings.theme,
            language: lang,
            animations: settings.animations !== false,
            enable2FA: !!this.config.enable2FA,
            translations: slice[lang] || slice.en,
          };
          const html = fs
            .readFileSync(path.join(ROOT, 'src/renderer/pages/webui-login.html'), 'utf8')
            .replace(
              '/* CIBYP_LOGIN_PREFERENCES */',
              'window.cibypLoginPreferences=' +
                JSON.stringify(preferences).replace(/</g, '\\u003c') +
                ';',
            );
          res.setHeader('Cache-Control', 'no-store');
          res.type('html').send(html);
        } catch (error) {
          next(error);
        }
      });
      app.get('/', (_req: ExpressRequest, res: ExpressResponse) =>
        res.redirect('/src/renderer/pages/index.html'),
      );
      app.use((req: ExpressRequest, res: ExpressResponse, next: NextFunction) =>
        this.authorized(req) ? next() : res.redirect('/login'),
      );
      app.get('/src/renderer/pages/index.html', (_req: ExpressRequest, res: ExpressResponse) => {
        const html = fs
          .readFileSync(path.join(ROOT, 'src/renderer/pages/index.html'), 'utf8')
          .replace(
            '<head>',
            '<head>\n<script>window.cibypPlatform=' +
              JSON.stringify(process.platform) +
              ';</script><script src="/src/preload/generated/browser-preload.js"></script>',
          );
        res.type('html').send(html);
      });
      for (const page of Object.values(
        require('../../shared/browser-pages') as Record<string, string>,
      )) {
        app.get(
          '/src/renderer/pages/' + page + '.html',
          (_req: ExpressRequest, res: ExpressResponse) => {
            const template =
              fs
                .readFileSync(path.join(ROOT, 'src/renderer/pages/index.html'), 'utf8')
                .match(/<template id="vm-file-dialog-template">[\s\S]*?<\/template>/)?.[0] || '';
            const html = fs
              .readFileSync(path.join(ROOT, 'src/renderer/pages/' + page + '.html'), 'utf8')
              .replace(
                '<head>',
                '<head><script>window.cibypPlatform=' +
                  JSON.stringify(process.platform) +
                  ';</script><script src="/src/preload/generated/browser-' +
                  page +
                  '-preload.js"></script><script defer src="/src/preload/generated/browser-child-dialog.js"></script><link rel="stylesheet" href="/src/renderer/css/components.css"><script src="/src/renderer/js/vm-file-dialog.js"></script>',
              )
              .replace('</body>', template + '</body>');
            res.type('html').send(html);
          },
        );
      }
      for (const directory of [
        'src/renderer',
        'src/shared',
        'src/agent',
        'src/data',
        'src/preload/generated',
        'assets/fonts',
        'assets/ui-fonts',
        'assets/webfonts',
        'assets/icons',
        'assets/lib/three',
      ])
        app.use('/' + directory, express.static(path.join(ROOT, directory), { dotfiles: 'deny' }));
      // Only browser dependencies, never the backend source or native modules.
      for (const directory of [
        'katex/dist',
        '@xterm/xterm',
        '@xterm/addon-fit',
        'monaco-editor/min',
      ])
        app.use(
          '/node_modules/' + directory,
          express.static(path.join(ROOT, 'node_modules', directory)),
        );
    }
    app.use(
      (
        error: { type?: unknown },
        _req: ExpressRequest,
        res: ExpressResponse,
        next: NextFunction,
      ) => {
        if (res.headersSent) return next(error);
        if (error.type === 'entity.too.large')
          return res.status(413).json({ error: 'Request body too large' });
        if (error.type === 'encoding.unsupported')
          return res.status(415).json({ error: 'Unsupported content encoding' });
        res.status(400).json({ error: 'Invalid request' });
      },
    );
    const handlers = server.listeners('upgrade');
    server.removeAllListeners('upgrade');
    server.on('upgrade', (req: ExpressRequest, socket: UpgradeSocketLike, head: Buffer) => {
      if (!this.validOrigin(req)) return socket.destroy();
      const route = (req.url || '').split('?', 1)[0];
      if (route === '/local/desktop') {
        // A browser, including an authenticated WebUI tab, cannot be a desktop
        // endpoint. Require a loopback owner connection with a bearer header.
        if (
          !this.desktop ||
          req.headers.origin !== undefined ||
          !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.remoteAddress as string) ||
          !this.ownerCredential(bearerToken(req)) ||
          (this.desktopSockets?.clients.size || 0) >= 16
        )
          return socket.destroy();
        this.desktopSockets ??= new (require('ws').WebSocketServer)({
          noServer: true,
          maxPayload: 24 * 1024 * 1024,
          perMessageDeflate: false,
        });
        return this.desktopSockets!.handleUpgrade(req, socket, head, this.desktop.accept);
      }
      if (this.codeoss && route.startsWith('/codeoss/')) {
        if (!this.authorized(req) || this.upgradedSockets.size >= 24) return socket.destroy();
        socket.authToken = credential(req);
        this.upgradedSockets.add(socket);
        socket.once('close', () => this.upgradedSockets.delete(socket));
        return this.codeoss.upgrade(req, socket, head);
      }
      if (
        !validUpgrade.has(route) ||
        (route.startsWith('/remote/v2/') && !this.remote) ||
        this.wss!.clients.size >= 96
      )
        return socket.destroy();
      if (route === '/remote/v2/events' || route === '/remote/v2/devices') {
        const permitted =
          route === '/remote/v2/events'
            ? this.remotePrincipal(req)?.scopes?.some(
                (scope) => scope === '*' || scope === 'events.read',
              )
            : this.remote!.devices?.authenticate(bearerToken(req));
        if (!permitted) {
          socket.on('error', () => {});
          return socket.end(
            'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
            () => socket.destroy(),
          );
        }
      }
      let samePeer = 0,
        pending = 0;
      for (const peer of this.wss!.clients) {
        if (peer.peerAddress !== req.socket.remoteAddress) continue;
        samePeer++;
        if (peer.waitingForAuth) pending++;
      }
      if (samePeer >= 48 || (route === '/api/events' && pending >= 4 && !this.authorized(req)))
        return socket.destroy();
      for (const handler of handlers) handler.call(server, req, socket, head);
    });
  }

  async start({
    host = '127.0.0.1',
    port = 0,
    deferRoutes = false,
  }: { host?: string; port?: number; deferRoutes?: boolean } = {}): Promise<BackendAddress> {
    if (this.server) return this.address;
    const server = http.createServer({
      headersTimeout: 10000,
      requestTimeout: 300000,
      keepAliveTimeout: 5000,
      connectionsCheckingInterval: 5000,
    });
    server.maxConnections = 256;
    if (deferRoutes && !this.ui && host === '127.0.0.1') {
      // Embedded frontends use dispatch directly. Register both HTTP and upgrade
      // handlers synchronously before Node starts parsing the first local socket.
      server.prependOnceListener('connection', (socket) => {
        try {
          this.installRoutes(server);
        } catch (error) {
          socket.destroy();
          server.close();
          console.error('Backend route initialization failed', error);
        }
      });
    } else this.installRoutes(server);
    await new Promise<void>((resolve, reject) => {
      server.listen(port, host, resolve);
      server.once('error', reject);
      this.server = server;
    });
    if (this.sessions.size > 0 || this.requests.size > 0) this.ensureSessionSweep();
    this.address = {
      host,
      port: (this.server!.address() as import('node:net').AddressInfo).port,
      url:
        'http://' +
        (host.includes(':') ? '[' + host + ']' : host) +
        ':' +
        (this.server!.address() as import('node:net').AddressInfo).port,
    };
    this.unsubscribe = this.eventBus.addSink((channel: string, payload: unknown) =>
      this.publish(channel, payload),
    );
    return this.address;
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    clearInterval(this.sessionSweep!);
    this.sessionSweep = null;
    for (const socket of this.wss?.clients || []) socket.terminate();
    for (const socket of this.desktopSockets?.clients || []) socket.terminate();
    this.desktopSockets?.close();
    this.desktopSockets = null;
    for (const socket of this.upgradedSockets) socket.destroy();
    this.upgradedSockets.clear();
    if (this.server) {
      this.server.closeAllConnections?.();
      await new Promise<unknown>((resolve) => this.server!.close(resolve));
    }
    this.server = null;
    this.sessions.clear();
    this.requests.clear();
    this.requestBytes = 0;
    this.events.length = 0;
    this.eventBytes = 0;
  }
}

export { BackendServer };
