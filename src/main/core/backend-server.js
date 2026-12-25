/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const crypto = require('node:crypto');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { APP_ROOT } = require('../../shared/repo-paths');
const wire = require('../../shared/wire-values');
const { featuresForEngine, normalizeEngine } = require('../../shared/backend-capabilities');

const ROOT = APP_ROOT;
const cookieToken = (req) =>
  /(?:^|;\s*)cibyp_session=([^;]+)/.exec(req.headers.cookie || '')?.[1] || '';
const bearerToken = (req) =>
  /^Bearer ([\x21-\x7e]+)$/.exec(req.headers.authorization || '')?.[1] || '';
const credential = (req) =>
  req.headers.authorization === undefined ? cookieToken(req) : bearerToken(req);
const validUpgrade = new Set(['/api/events', '/remote/v2/events', '/remote/v2/devices']);
const RPC_CACHE_BYTES = 16 * 1024 * 1024;
const RPC_CACHED_REPLY_BYTES = 4 * 1024 * 1024;

function limitConcurrentRequests(max, message) {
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
  constructor({
    dispatch,
    eventBus,
    token = '',
    ui = false,
    config = {},
    codeoss,
    desktop,
    engine = 'node',
  }) {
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

  authorized(req) {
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

  ownerCredential(candidate) {
    if (!this.token || !candidate || candidate.length > 1024) return false;
    const supplied = Buffer.from(candidate);
    const owner = Buffer.from(this.token);
    return supplied.length === owner.length && crypto.timingSafeEqual(supplied, owner);
  }

  remotePrincipal(req) {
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

  trimRequests() {
    const now = Date.now();
    const expireBefore = now - 600000;
    const replyExpireBefore = now - 60000;
    for (const [id, entry] of this.requests) {
      if (entry.pending) continue;
      if (entry.finishedAt < expireBefore || this.requests.size > 512) {
        this.requestBytes -= entry.bytes || 0;
        this.requests.delete(id);
      } else if (
        entry.reply !== undefined &&
        (this.requestBytes > RPC_CACHE_BYTES || entry.finishedAt < replyExpireBefore)
      ) {
        this.requestBytes -= entry.bytes;
        entry.bytes = 0;
        entry.reply = undefined;
      }
    }
  }

  ensureSessionSweep() {
    if (this.sessionSweep || !this.server) return;
    this.sessionSweep = setInterval(() => {
      this.trimRequests();
      const now = Date.now();
      for (const [token, session] of this.sessions) if (session.expires < now) this.revoke(token);
      if (this.sessions.size === 0 && this.requests.size === 0) {
        clearInterval(this.sessionSweep);
        this.sessionSweep = null;
      }
    }, 30000);
    this.sessionSweep.unref();
  }

  revoke(token) {
    this.sessions.delete(token);
    for (const socket of this.wss?.clients || [])
      if (socket.authToken === token) socket.close(1008, 'Session ended');
    for (const socket of this.upgradedSockets) if (socket.authToken === token) socket.destroy();
  }

  invalidateSessions() {
    for (const token of this.sessions.keys()) this.revoke(token);
    this.attempts.clear();
  }

  exportSwitchSessions() {
    const now = Date.now();
    const out = [];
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

  importSwitchSessions(list = []) {
    const now = Date.now();
    let imported = 0;
    for (const item of Array.isArray(list) ? list : []) {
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
        ...(Array.isArray(item.scopes) ? { scopes: item.scopes } : {}),
      });
      imported++;
    }
    if (imported > 0) this.ensureSessionSweep();
    return imported;
  }

  validOrigin(req) {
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

  publish(channel, payload) {
    // Raw model transport is internal; clients receive the normalized Agent
    // callbacks instead. Do not retain two copies of each streamed token.
    if (/^llm:/.test(channel)) return;
    // Skip serialization and replay buffering until HTTP/WS routes are mounted.
    if (!this.wss) {
      ++this.sequence;
      return;
    }
    let encoded;
    try {
      encoded = JSON.stringify({ sequence: ++this.sequence, channel, payload }, wire.replacer);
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
      this.eventBytes -= this.events.shift().bytes;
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

  installRoutes(server) {
    const express = require('express');
    const expressWs = require('express-ws');
    const app = express();
    server.on('request', app);
    const ws = expressWs(app, server, {
      wsOptions: { maxPayload: 65536, perMessageDeflate: false },
    });
    this.wss = ws.getWss();
    this.wss.prependListener('connection', (socket, request) => {
      socket.peerAddress = request.socket.remoteAddress;
      socket.authToken = credential(request);
      socket.waitingForAuth =
        /^\/api\/events(?:\?|$)/.test(request.url) && !this.authorized(request);
      socket.on('error', () => {});
    });
    app.disable('x-powered-by');
    app.set('json replacer', wire.replacer);
    app.use((req, res, next) => {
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
      app.use('/codeoss', (req, res) => {
        if (!this.authorized(req)) return res.status(401).end();
        req.url = req.originalUrl;
        this.codeoss.proxy(req, res);
      });
    const requireAuth = (req, res, next) => {
      if (!this.authorized(req))
        return res
          .set('Connection', 'close')
          .status(401)
          .json({ error: 'Authentication required' });
      next();
    };
    app.get('/api/health', (_req, res) =>
      res.json({
        ok: true,
        service: 'cibyp-backend',
        protocol: 1,
        engine: this.engine,
        features: featuresForEngine(this.engine),
      }),
    );
    app.get('/api/files/download', async (req, res, next) => {
      if (!this.authorized(req)) return res.status(401).end();
      if (typeof req.query.path !== 'string' || !req.query.path || req.query.path.length > 4096)
        return res.status(400).end();
      try {
        const result = await this.dispatch({
          method: 'ipc:invoke',
          args: ['filePicker:download', req.query.path],
        });
        if (!result?.ok) return res.status(400).json({ error: result?.error || 'Download failed' });
        res.setHeader(
          'Content-Disposition',
          "attachment; filename*=UTF-8''" +
            encodeURIComponent(result.name).replace(
              /['()*]/g,
              (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
            ),
        );
        res.setHeader('Cache-Control', 'private, no-store');
        res.type('application/octet-stream').send(Buffer.from(result.bytes));
      } catch (error) {
        next(error);
      }
    });
    app.post(
      '/api/upload',
      (req, res, next) => {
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
      async (req, res, next) => {
        const release = res.locals.holdRequestSlot();
        try {
          if (!Buffer.isBuffer(req.body) || typeof req.query.name !== 'string')
            return res.status(400).json({ error: 'File bytes and name required' });
          const bytes = req.body.buffer.slice(
            req.body.byteOffset,
            req.body.byteOffset + req.body.byteLength,
          );
          const result = await this.dispatch({
            method: 'ipc:invoke',
            args: ['fs:saveUploadedFile', req.query.name, bytes],
          });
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
      const authenticate = (req) => this.remotePrincipal(req);
      const readBlob = express.raw({
        type: 'application/octet-stream',
        limit: '8mb',
        inflate: false,
      });
      const limitBlobs = limitConcurrentRequests(4, 'Too many attachment uploads');
      app.post(
        '/remote/v2/rpc',
        (req, res, next) => {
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
        validOrigin: (req) => this.validOrigin(req),
        parseBinary: (req, res, next) =>
          limitBlobs(req, res, () =>
            readBlob(req, res, (error) => {
              if (error) return next(error);
              const principal = authenticate(req);
              if (
                !principal ||
                principal.id !== req.remotePrincipal?.id ||
                JSON.stringify(principal.scopes) !== JSON.stringify(req.remotePrincipal.scopes)
              )
                return res.status(401).json(errorResponse(null, new RemoteError('AUTH_REQUIRED')));
              next();
            }),
          ),
      });
    }
    app.post(
      ['/api/login', '/remote/v2/auth/login'],
      (req, res, next) => {
        const ip = req.socket.remoteAddress;
        const now = Date.now();
        for (const [address, attempt] of this.attempts)
          if (attempt.until <= now) this.attempts.delete(address);
        let attempt = this.attempts.get(ip);
        if ((!attempt && this.attempts.size >= 512) || attempt?.count >= 10) {
          res.setHeader('Retry-After', '60');
          return res
            .status(429)
            .json({ error: 'Too many login attempts; try again in one minute' });
        }
        if (!attempt) this.attempts.set(ip, (attempt = { count: 0, until: now + 60000 }));
        attempt.count++;
        next();
      },
      limitConcurrentRequests(16, 'Too many sign-in requests'),
      express.json({ limit: '8kb', inflate: false }),
      async (req, res) => {
        if (this.loginInFlight >= 4) {
          res.setHeader('Retry-After', '2');
          return res.status(429).json({ error: 'Too many concurrent sign-ins' });
        }
        const { password, code } = req.body || {};
        const config = this.config;
        let valid;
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
        if (this.sessions.size >= 128) this.revoke(this.sessions.keys().next().value);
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
    app.post(['/api/logout', '/remote/v2/auth/logout'], (req, res) => {
      const token = credential(req);
      if (token && this.sessions.has(token)) this.revoke(token);
      res.setHeader('Set-Cookie', 'cibyp_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
      res.json({ ok: true });
    });
    app.get('/api/avatar', async (req, res, next) => {
      if (!this.authorized(req)) return res.status(401).end();
      try {
        const source = req.query.source;
        if (typeof source !== 'string' || !source || source.length > 4096)
          return res.status(400).end();
        const settings = await this.dispatch({ method: 'getSettings' });
        // Serve configured portraits only, never an arbitrary host file.
        if (!['aiPersona', 'userProfile', 'babe'].some((key) => settings[key]?.avatar === source))
          return res.status(404).end();
        const result = await this.dispatch({
          method: 'ipc:invoke',
          args: ['avatar:encodeFile', source],
        });
        const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
          result?.dataUrl || '',
        );
        if (!result?.ok || !match) return res.status(404).end();
        res.setHeader('Cache-Control', 'private, no-cache');
        res.type(match[1]).send(Buffer.from(match[2], 'base64'));
      } catch (error) {
        next(error);
      }
    });
    app.post(
      '/api/rpc',
      requireAuth,
      (req, res, next) => {
        if (req.headers['x-cibyp-client'] !== '1')
          return res.status(403).json({ error: 'Client header required' });
        next();
      },
      limitConcurrentRequests(16, 'Too many concurrent requests'),
      express.json({ limit: '16mb', inflate: false, reviver: wire.reviver }),
      requireAuth,
      async (req, res) => {
        const body = req.body || {};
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
          .update(JSON.stringify([body.method, body.args], wire.replacer))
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
                result: body.method === 'snapshot' ? { ...result, sequence } : result,
              }),
              (error) => ({ error: error.message }),
            )
            .then((value) => JSON.stringify(value, wire.replacer))
            .catch(() => JSON.stringify({ error: 'Unable to serialize backend reply' }))
            .then((reply) => {
              const bytes = Buffer.byteLength(reply);
              if (this.requests.get(requestKey) === entry && bytes <= RPC_CACHED_REPLY_BYTES) {
                entry.reply = reply;
                entry.bytes = bytes;
                this.requestBytes += bytes;
              }
              // Keep the request identity when a reply cannot stay in memory.
              entry.pending = false;
              entry.finishedAt = Date.now();
              entry.promise = undefined;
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
    app.ws('/api/events', (socket, req) => {
      if (!this.validOrigin(req)) return socket.close(1008, 'Untrusted origin');
      socket.authorize = () => this.authorized(req);
      let authenticated = false;
      let audioQueue = Promise.resolve(),
        queuedAudio = 0;
      const voiceSessions = new Set();
      const authenticate = () => {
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
                        error: error.message,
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
      app.get('/src/renderer/css/motion.css', (_req, res) =>
        res.sendFile(path.join(ROOT, 'src/renderer/css/motion.css')),
      );
      app.get('/assets/icons/icon.png', (_req, res) =>
        res.sendFile(path.join(ROOT, 'assets/icons/icon.png')),
      );
      app.get('/login', async (_req, res, next) => {
        try {
          const settings = await this.dispatch({ method: 'getSettings' });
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
      app.get('/', (_req, res) => res.redirect('/src/renderer/pages/index.html'));
      app.use((req, res, next) => (this.authorized(req) ? next() : res.redirect('/login')));
      app.get('/src/renderer/pages/index.html', (_req, res) => {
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
      for (const page of Object.values(require('../../shared/browser-pages'))) {
        app.get('/src/renderer/pages/' + page + '.html', (_req, res) => {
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
        });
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
    app.use((error, _req, res, next) => {
      if (res.headersSent) return next(error);
      if (error.type === 'entity.too.large')
        return res.status(413).json({ error: 'Request body too large' });
      if (error.type === 'encoding.unsupported')
        return res.status(415).json({ error: 'Unsupported content encoding' });
      res.status(400).json({ error: 'Invalid request' });
    });
    const handlers = server.listeners('upgrade');
    server.removeAllListeners('upgrade');
    server.on('upgrade', (req, socket, head) => {
      if (!this.validOrigin(req)) return socket.destroy();
      const route = (req.url || '').split('?', 1)[0];
      if (route === '/local/desktop') {
        // A browser, including an authenticated WebUI tab, cannot be a desktop
        // endpoint. Require a loopback owner connection with a bearer header.
        if (
          !this.desktop ||
          req.headers.origin !== undefined ||
          !['127.0.0.1', '::ffff:127.0.0.1', '::1'].includes(req.socket.remoteAddress) ||
          !this.ownerCredential(bearerToken(req)) ||
          (this.desktopSockets?.clients.size || 0) >= 16
        )
          return socket.destroy();
        this.desktopSockets ??= new (require('ws').WebSocketServer)({
          noServer: true,
          maxPayload: 24 * 1024 * 1024,
          perMessageDeflate: false,
        });
        return this.desktopSockets.handleUpgrade(req, socket, head, this.desktop.accept);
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
        this.wss.clients.size >= 96
      )
        return socket.destroy();
      if (route === '/remote/v2/events' || route === '/remote/v2/devices') {
        const permitted =
          route === '/remote/v2/events'
            ? this.remotePrincipal(req)?.scopes?.some(
                (scope) => scope === '*' || scope === 'events.read',
              )
            : this.remote.devices?.authenticate(bearerToken(req));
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
      for (const peer of this.wss.clients) {
        if (peer.peerAddress !== req.socket.remoteAddress) continue;
        samePeer++;
        if (peer.waitingForAuth) pending++;
      }
      if (samePeer >= 48 || (route === '/api/events' && pending >= 4 && !this.authorized(req)))
        return socket.destroy();
      for (const handler of handlers) handler.call(server, req, socket, head);
    });
  }

  async start({ host = '127.0.0.1', port = 0, deferRoutes = false } = {}) {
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
    await new Promise((resolve, reject) => {
      server.listen(port, host, resolve);
      server.once('error', reject);
      this.server = server;
    });
    if (this.sessions.size > 0 || this.requests.size > 0) this.ensureSessionSweep();
    this.address = {
      host,
      port: this.server.address().port,
      url:
        'http://' +
        (host.includes(':') ? '[' + host + ']' : host) +
        ':' +
        this.server.address().port,
    };
    this.unsubscribe = this.eventBus.addSink((channel, payload) => this.publish(channel, payload));
    return this.address;
  }

  async stop() {
    this.unsubscribe?.();
    clearInterval(this.sessionSweep);
    this.sessionSweep = null;
    for (const socket of this.wss?.clients || []) socket.terminate();
    for (const socket of this.desktopSockets?.clients || []) socket.terminate();
    this.desktopSockets?.close();
    this.desktopSockets = null;
    for (const socket of this.upgradedSockets) socket.destroy();
    this.upgradedSockets.clear();
    if (this.server) {
      this.server.closeAllConnections?.();
      await new Promise((resolve) => this.server.close(resolve));
    }
    this.server = null;
    this.sessions.clear();
    this.requests.clear();
    this.requestBytes = 0;
    this.events.length = 0;
    this.eventBytes = 0;
  }
}

module.exports = { BackendServer };
