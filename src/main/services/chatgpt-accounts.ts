/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const crypto = require('node:crypto') as typeof import('node:crypto');
const http = require('node:http') as typeof import('node:http');

interface AccountVaultLike {
  load(): Promise<unknown>;
  save(data: unknown): Promise<void>;
}

interface AccountVaultConstructor {
  new (file: string, codec?: unknown): AccountVaultLike;
}

const { AccountVault } = require('./account-vault') as { AccountVault: AccountVaultConstructor };
const ISSUER = 'https://auth.openai.com';
const RESOURCE = 'https://api.openai.com/v1';
const SCOPES = 'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct';
const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface CodexQuotaRecord {
  accessToken?: string;
  refreshToken?: string;
  idToken?: string;
  clientId?: string;
  accountId?: string;
  expiresAt?: number;
  ownedGrant?: boolean;
  [key: string]: unknown;
}

interface AccountRecord {
  id: string;
  clientId?: string;
  subject?: string;
  email?: string;
  name?: string;
  label?: string;
  codexAccountId?: string;
  planType?: string;
  accessToken?: string;
  refreshToken?: string;
  idToken?: string;
  scope?: string[];
  expiresAt?: number;
  earliestRefreshAt?: number | string;
  codexQuota?: CodexQuotaRecord;
  [key: string]: unknown;
}

interface AccountStore {
  version: number;
  hostId: string;
  activeId: string | null;
  accounts: AccountRecord[];
}

interface PublicAccount {
  id: string;
  email?: string;
  name?: string;
  label?: string;
  signedIn: boolean;
  planEnabled: boolean;
  quotaConnected: boolean;
}

interface AccountSnapshot {
  accounts: PublicAccount[];
  activeId: string | null;
  pending: { id: string; stage: string } | null;
  error: string | null;
}

interface JwkKey {
  kid?: string;
  kty?: string;
  use?: string;
  alg?: string;
  [key: string]: unknown;
}

interface ValidateIdTokenOptions {
  clientId: string;
  nonce?: string;
  subject?: string;
  keys: JwkKey[];
  now?: number;
}

interface DiscoveryData {
  authorization_endpoint?: string;
  token_endpoint?: string;
  jwks_uri?: string;
  revocation_endpoint?: string;
  issuer?: string;
  [key: string]: unknown;
}

interface PendingLogin {
  id: string;
  selected: AccountRecord | null | undefined;
  quota: boolean;
  state: string;
  nonce: string;
  verifier: string;
  stage: string;
  controller: AbortController;
  server?: import('node:http').Server;
  redirectUri?: string;
  timer?: NodeJS.Timeout;
  consumed?: boolean;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: unknown;
  earliest_refresh_at?: unknown;
  account_id?: string;
  [key: string]: unknown;
}

interface QuotaReaderOptions {
  token: string;
  accountId?: string;
  planType?: string;
  signal: AbortSignal;
  consume?: { idempotencyKey: string; creditId?: string };
}

interface QuotaHttpReaderOptions {
  token: string;
  accountId: string;
  signal: AbortSignal;
  consume?: { idempotencyKey: string; creditId?: string };
}

interface AccountLease {
  id: string | null;
  token: string;
  signal: AbortSignal;
  release: () => boolean;
}

interface ChatGPTAccountsOptions {
  file?: string;
  vault?: AccountVaultLike;
  fetchImpl?: FetchLike;
  openExternal: (url: string) => unknown;
  quotaReader?: (options: QuotaReaderOptions) => Promise<Record<string, unknown>>;
  quotaHttpReader?: (options: QuotaHttpReaderOptions) => Promise<Record<string, unknown>>;
  onChange?: (snapshot: AccountSnapshot) => void;
  loginTimeoutMs?: number;
}

const random = (): string => crypto.randomBytes(32).toString('base64url');
const scopes = (value: unknown): string[] =>
  Array.isArray(value)
    ? (value as string[])
    : String(value || '')
        .split(/\s+/)
        .filter(Boolean);
const publicAccount = (account: AccountRecord): PublicAccount => ({
  id: account.id,
  email: account.email,
  name: account.name,
  label: account.label,
  signedIn: !!account.accessToken,
  planEnabled: scopes(account.scope).includes('chatgpt.tokens.use.direct'),
  quotaConnected: !!account.codexQuota?.accessToken || !!account.codexAccountId,
});

async function validateIdToken(
  token: unknown,
  { clientId, nonce, subject, keys, now = Date.now() }: ValidateIdTokenOptions,
): Promise<Record<string, unknown>> {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Invalid OpenAI identity token');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url') as unknown as string) as {
    kid?: string;
    alg?: string;
    crit?: unknown;
  };
  const claims = JSON.parse(Buffer.from(parts[1], 'base64url') as unknown as string) as Record<
    string,
    unknown
  >;
  const jwk = keys.find(
    (key) =>
      key.kid === header.kid &&
      key.kty === 'RSA' &&
      (!key.use || key.use === 'sig') &&
      (!key.alg || key.alg === 'RS256'),
  );
  if (
    header.alg !== 'RS256' ||
    header.crit ||
    !jwk ||
    !crypto.verify(
      'RSA-SHA256',
      Buffer.from(parts[0] + '.' + parts[1]),
      crypto.createPublicKey({
        key: jwk as unknown as import('node:crypto').JsonWebKey,
        format: 'jwk',
      }),
      Buffer.from(parts[2], 'base64url'),
    )
  )
    throw new Error('OpenAI identity signature validation failed');
  if (
    claims.iss !== ISSUER ||
    ![claims.aud].flat().includes(clientId) ||
    (claims.azp && claims.azp !== clientId) ||
    !Number.isFinite(claims.exp) ||
    (claims.exp as number) * 1000 <= now ||
    (claims.nbf && (claims.nbf as number) * 1000 > now + 30000) ||
    !claims.sub ||
    (nonce !== undefined && claims.nonce !== nonce) ||
    (subject && claims.sub !== subject)
  )
    throw new Error('OpenAI identity validation failed');
  return claims;
}

class ChatGPTAccounts {
  declare vault: AccountVaultLike;
  declare fetch: FetchLike;
  declare openExternal: (url: string) => unknown;
  declare onChange: (snapshot: AccountSnapshot) => void;
  declare loginTimeoutMs: number;
  declare quotaReader: (options: QuotaReaderOptions) => Promise<Record<string, unknown>>;
  declare quotaHttpReader: (options: QuotaHttpReaderOptions) => Promise<Record<string, unknown>>;
  declare refreshes: Map<string, Promise<string>>;
  declare controllers: Map<AbortController, string | null>;
  declare pending: PendingLogin | null;
  declare queue: Promise<unknown>;
  declare loading?: Promise<void>;
  declare data?: AccountStore;
  declare error?: string | null;
  declare discoveryData?: DiscoveryData;
  declare startingLogin?: boolean;
  declare loginGeneration?: number;
  declare limitCache?: { id: string | null; at: number; value: unknown } | null;
  declare limitPending?: {
    id: string | null;
    promise: Promise<Record<string, unknown>>;
  } | null;
  declare resetBusy?: boolean;
  declare resetKeys?: Map<string, string>;
  declare disposed?: boolean;

  constructor({
    file,
    vault,
    fetchImpl,
    openExternal,
    quotaReader = require('./codex-limits').readCodexLimits,
    quotaHttpReader = require('./codex-usage-http').readCodexUsageHttp,
    onChange = () => {},
    loginTimeoutMs = 5 * 60 * 1000,
  }: ChatGPTAccountsOptions) {
    this.vault = vault || new AccountVault(file as string);
    this.fetch = fetchImpl || ((...args: Parameters<FetchLike>) => globalThis.fetch(...args));
    this.openExternal = openExternal;
    this.onChange = onChange;
    this.loginTimeoutMs = loginTimeoutMs;
    this.quotaReader = quotaReader;
    this.quotaHttpReader = quotaHttpReader;
    this.refreshes = new Map();
    this.controllers = new Map();
    this.pending = null;
    this.queue = Promise.resolve();
  }
  async init(): Promise<void> {
    if (!this.loading)
      this.loading = (async () => {
        const data = ((await this.vault.load()) as AccountStore | null) || {
          version: 1,
          hostId: 'urn:uuid:' + crypto.randomUUID(),
          activeId: null,
          accounts: [],
        };
        this.data = data;
        if (data.version !== 1 || !Array.isArray(data.accounts))
          throw new Error('Invalid ChatGPT account store');
        let migrated = false;
        for (const account of data.accounts) {
          if (
            account.codexQuota &&
            !account.codexQuota.ownedGrant &&
            account.codexQuota.refreshToken
          ) {
            delete account.codexQuota.refreshToken;
            migrated = true;
          }
        }
        if (migrated) await this.vault.save(data);
      })();
    return this.loading!;
  }
  mutate<T>(fn: () => T | Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      await this.init();
      const previous = structuredClone(this.data!);
      try {
        const value = await fn();
        await this.vault.save(this.data!);
        this.changed();
        return value;
      } catch (error) {
        // Retain object identities used by pending refreshes, while rolling back failed writes.
        for (const old of previous.accounts) {
          const current = this.data!.accounts.find((a) => a.id === old.id);
          if (current) {
            for (const key of Object.keys(current)) delete current[key];
            Object.assign(current, old);
          }
        }
        previous.accounts = previous.accounts.map(
          (old) => this.data!.accounts.find((a) => a.id === old.id) || old,
        );
        this.data = previous;
        throw error;
      }
    });
    this.queue = result.catch(() => {});
    return result;
  }
  changed(): void {
    this.onChange(this.snapshot());
  }
  snapshot(): AccountSnapshot {
    return {
      accounts: (this.data?.accounts || []).map(publicAccount),
      activeId: this.data?.activeId || null,
      pending: this.pending ? { id: this.pending.id, stage: this.pending.stage } : null,
      error: this.error || null,
    };
  }
  async status(): Promise<AccountSnapshot> {
    await this.init();
    return this.snapshot();
  }
  async request(url: string, options: RequestInit = {}): Promise<Response> {
    const response = await this.fetch(url, {
      ...options,
      redirect: 'error',
      signal: options.signal || AbortSignal.timeout(20000),
    });
    if (!response.ok) {
      const value = (await response.json().catch(() => ({}))) as {
        error?: { code?: unknown } | string | null;
      };
      const errorCode = (value.error as { code?: unknown } | null | undefined)?.code || value.error;
      const error = new Error(
        `OpenAI request failed (${response.status}${
          errorCode
            ? ': ' +
              String(errorCode)
                .replace(/[^\w.-]/g, '')
                .slice(0, 80)
            : ''
        })`,
      ) as Error & { status?: number; oauthCode?: unknown };
      error.status = response.status;
      error.oauthCode = errorCode;
      throw error;
    }
    return response;
  }
  async discovery(): Promise<DiscoveryData> {
    if (!this.discoveryData) {
      const d = (await (
        await this.request(ISSUER + '/.well-known/openid-configuration')
      ).json()) as DiscoveryData;
      for (const key of [
        'authorization_endpoint',
        'token_endpoint',
        'jwks_uri',
        'revocation_endpoint',
      ]) {
        if (!d[key]) {
          if (key === 'revocation_endpoint') continue;
          throw new Error('Incomplete OpenAI discovery');
        }
        if (new URL(d[key] as string).origin !== ISSUER)
          throw new Error('Invalid OpenAI discovery endpoint');
      }
      if (d.issuer !== ISSUER) throw new Error('Invalid OpenAI issuer');
      this.discoveryData = d;
    }
    return this.discoveryData!;
  }
  async identity(
    token: unknown,
    expected: { clientId: string; nonce?: string; subject?: string },
  ): Promise<Record<string, unknown>> {
    const d = await this.discovery();
    const jwks = (await (await this.request(d.jwks_uri as string)).json()) as {
      keys?: JwkKey[];
    };
    return validateIdToken(token, { ...expected, keys: jwks.keys || [] });
  }
  async login(
    accountId?: unknown,
    { quota = false }: { quota?: boolean } = {},
  ): Promise<{ ok: true; loginId: string }> {
    if (this.disposed || this.startingLogin)
      throw new Error('A ChatGPT login is already starting or the application is closing');
    this.startingLogin = true;
    const generation = (this.loginGeneration = (this.loginGeneration || 0) + 1);
    try {
      await this.init();
      this.cancelLogin(false);
      this.error = null;
      const selected = accountId ? this.data!.accounts.find((a) => a.id === accountId) : null;
      if (accountId && !selected) throw new Error('ChatGPT account not found');
      if (quota && (!selected?.accessToken || this.data!.activeId !== selected.id))
        throw new Error('Sign in with ChatGPT first');
      const d = await this.discovery();
      await this.vault.save(this.data!);
      if (this.disposed || this.loginGeneration !== generation) throw new Error('Login cancelled');
      const pending: PendingLogin = {
        id: crypto.randomUUID(),
        selected,
        quota,
        state: random(),
        nonce: random(),
        verifier: random(),
        stage: 'waiting',
        controller: new AbortController(),
      };
      const server = http.createServer(
        {
          headersTimeout: 10000,
          requestTimeout: 15000,
          keepAliveTimeout: 1000,
          connectionsCheckingInterval: 5000,
        },
        (req, res) => this.callback(req, res, pending),
      );
      server.maxConnections = 8;
      pending.server = server;
      const listen = (port: number): Promise<void> =>
        new Promise((resolve, reject) => {
          const onError = (error: Error): void => {
            server.removeListener('listening', onListening);
            reject(error);
          };
          const onListening = (): void => {
            server.removeListener('error', onError);
            resolve();
          };
          server.once('error', onError);
          server.once('listening', onListening);
          server.listen(port, '127.0.0.1');
        });
      try {
        await listen(quota ? 1455 : 0);
      } catch (error) {
        if (!quota || (error as { code?: string }).code !== 'EADDRINUSE') throw error;
        // These are the two loopback redirect ports allowed by Codex OAuth.
        try {
          await listen(1457);
        } catch {
          throw new Error('Codex login callback ports are busy; finish other logins and retry');
        }
      }
      if (this.disposed || this.loginGeneration !== generation) {
        server.close();
        throw new Error('Login cancelled');
      }
      server.on('error', () => {
        if (this.pending === pending) this.failLogin(pending, 'Login callback listener failed');
      });
      pending.redirectUri = `http://127.0.0.1:${(server.address() as { port: number }).port}/auth/callback`;
      pending.timer = setTimeout(
        () => this.failLogin(pending, 'ChatGPT login timed out; please try again'),
        this.loginTimeoutMs,
      );
      pending.timer.unref();
      this.pending = pending;
      const url = new URL(
        quota ? ISSUER + '/oauth/authorize' : (d.authorization_endpoint as string),
      );
      const params: Record<string, string> = {
        client_id: quota ? CODEX_CLIENT_ID : selected?.clientId || 'dynamic_agent_client',
        response_type: 'code',
        redirect_uri: pending.redirectUri!,
        scope: quota ? 'openid profile email offline_access' : SCOPES,
        state: pending.state,
        code_challenge_method: 'S256',
        code_challenge: crypto.createHash('sha256').update(pending.verifier).digest('base64url'),
      };
      if (quota)
        Object.assign(params, {
          id_token_add_organizations: 'true',
          codex_cli_simplified_flow: 'true',
          originator: 'cibyp',
        });
      else
        Object.assign(params, {
          ext_agent_host_id: this.data!.hostId,
          resource: RESOURCE,
          nonce: pending.nonce,
        });
      if (!selected && !quota) params.agent_name_hint = 'Could I Be Your Partner';
      if (selected?.idToken && !quota) params.id_token_hint = selected.idToken;
      if (selected?.email) params.login_hint = selected.email;
      // Missing plan consent can be granted from settings during explicit reauthorization.
      if (selected && !quota && !publicAccount(selected).planEnabled) params.prompt = 'consent';
      url.search = new URLSearchParams(params).toString();
      this.changed();
      try {
        await this.openExternal(url.href);
      } catch {
        this.failLogin(pending, 'Cannot open the browser for ChatGPT login');
        throw new Error(this.error as unknown as string);
      }
      return { ok: true, loginId: pending.id };
    } finally {
      this.startingLogin = false;
    }
  }
  cancelLogin(invalidate = true): void {
    if (invalidate) this.loginGeneration = (this.loginGeneration || 0) + 1;
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    clearTimeout(p.timer);
    p.controller.abort();
    p.server!.close();
    if (!p.consumed) p.server!.closeAllConnections?.();
    this.changed();
  }
  failLogin(pending: PendingLogin, error: string): void {
    if (this.pending !== pending) return;
    this.error = error;
    this.cancelLogin();
  }
  async callback(
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
    pending: PendingLogin,
  ): Promise<void> {
    const reply = (status: number, message: string): void => {
      res.writeHead(status, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
        'Referrer-Policy': 'no-referrer',
      });
      res.end(
        `<html><body style="font:16px system-ui;padding:48px"><h1>Could I Be Your Partner</h1><p>${message}</p></body></html>`,
      );
    };
    const u = new URL(req.url as string, 'http://127.0.0.1');
    if (req.method !== 'GET' || u.pathname !== '/auth/callback') return reply(404, 'Not found');
    if (
      this.pending !== pending ||
      pending.consumed ||
      u.searchParams.get('state') !== pending.state
    )
      return reply(400, 'Invalid or expired login attempt.');
    pending.consumed = true;
    if (u.searchParams.has('error')) {
      reply(400, 'Authorization was declined. Return to CIBYP to try again.');
      this.failLogin(pending, 'ChatGPT authorization was declined');
      return;
    }
    pending.stage = 'verifying';
    this.changed();
    try {
      const callbackClientId = u.searchParams.get('client_id');
      const clientId = pending.quota
        ? CODEX_CLIENT_ID
        : callbackClientId || pending.selected?.clientId;
      const code = u.searchParams.get('code');
      if (
        !code ||
        !clientId ||
        clientId === 'dynamic_agent_client' ||
        (pending.quota
          ? callbackClientId && callbackClientId !== CODEX_CLIENT_ID
          : pending.selected && clientId !== pending.selected.clientId)
      )
        throw new Error('Incomplete or mismatched ChatGPT registration');
      const d = await this.discovery();
      const tokens = (await (
        await this.request(pending.quota ? ISSUER + '/oauth/token' : (d.token_endpoint as string), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: clientId,
            code,
            code_verifier: pending.verifier,
            redirect_uri: pending.redirectUri!,
            ...(!pending.quota ? { resource: RESOURCE } : {}),
          }),
          signal: AbortSignal.any([pending.controller.signal, AbortSignal.timeout(20000)]),
        })
      ).json()) as TokenResponse;
      const claims = await this.identity(tokens.id_token, {
        clientId,
        ...(!pending.quota ? { nonce: pending.nonce } : {}),
        subject: pending.selected?.subject,
      });
      if (
        !tokens.access_token ||
        !Number.isFinite(tokens.expires_in) ||
        (tokens.expires_in as number) <= 0 ||
        tokens.token_type?.toLowerCase() !== 'bearer'
      )
        throw new Error('Invalid ChatGPT credential response');
      if (pending.quota) {
        if (!tokens.refresh_token) throw new Error('Invalid Codex quota credential response');
        await this.storeCodexQuota(tokens, claims, pending.selected!.id, true, pending);
        reply(200, 'Codex usage connected. You can close this page and return to CIBYP.');
        this.cancelLogin();
        return;
      }
      await this.mutate(() => {
        if (this.pending !== pending) throw new Error('Login cancelled');
        const id = crypto
          .createHash('sha256')
          .update(clientId + '\0' + (claims.sub as string))
          .digest('hex')
          .slice(0, 24);
        const existing = this.data!.accounts.find((a) => a.id === id);
        const auth = claims['https://api.openai.com/auth'] as
          { chatgpt_account_id?: string; chatgpt_plan_type?: string } | undefined;
        const account: AccountRecord = {
          id,
          clientId,
          subject: claims.sub as string,
          email: (claims.email as string) || '',
          name: (claims.name as string) || '',
          label: (claims.email as string) || (claims.name as string) || 'ChatGPT',
          codexAccountId: auth?.chatgpt_account_id,
          planType: auth?.chatgpt_plan_type,
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token,
          idToken: tokens.id_token,
          scope: scopes(tokens.scope),
          expiresAt: Date.now() + (tokens.expires_in as number) * 1000,
          earliestRefreshAt: tokens.earliest_refresh_at as number | string | undefined,
        };
        if (existing) Object.assign(existing, account);
        else this.data!.accounts.push(account);
        this.stopRequests();
        this.data!.activeId = id;
      });
      reply(200, 'Signed in. You can close this page and return to CIBYP.');
      this.cancelLogin();
    } catch (error) {
      reply(400, 'Sign-in failed. Return to CIBYP for details.');
      this.failLogin(pending, (error as { message?: string }).message as string);
    }
  }
  stopRequests(id?: string | null): void {
    this.limitCache = null;
    for (const [controller, owner] of this.controllers) if (!id || owner === id) controller.abort();
  }
  async switchAccount(id: unknown): Promise<{ ok: true }> {
    this.cancelLogin();
    return this.mutate(() => {
      const account = this.data!.accounts.find((a) => a.id === id);
      if (!account?.accessToken) throw new Error('Sign in to this ChatGPT account first');
      this.stopRequests();
      this.data!.activeId = id as string;
      return { ok: true };
    });
  }
  async logout(id?: unknown): Promise<{ ok: true; revoked: boolean }> {
    await this.init();
    this.cancelLogin();
    const account = this.data!.accounts.find((a) => a.id === (id || this.data!.activeId));
    if (!account) return { ok: true, revoked: true };
    this.stopRequests(account.id);
    const tokens = (
      [
        { token: account.refreshToken, clientId: account.clientId },
        ...(account.codexQuota?.ownedGrant
          ? [{ token: account.codexQuota!.refreshToken, clientId: CODEX_CLIENT_ID }]
          : []),
      ] as Array<{ token?: string; clientId?: string }>
    ).filter((row): row is { token: string; clientId?: string } => !!row.token);
    let revoked = true;
    // Clear credentials before network I/O, so no new inference/refresh can start.
    await this.mutate(() => {
      delete account.accessToken;
      delete account.refreshToken;
      delete account.idToken;
      delete account.codexQuota;
      account.scope = [];
      if (this.data!.activeId === account.id) this.data!.activeId = null;
    });
    for (const { token, clientId } of tokens) {
      try {
        const d = await this.discovery();
        if (d.revocation_endpoint) {
          await this.request(d.revocation_endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              token,
              token_type_hint: 'refresh_token',
              client_id: clientId as string,
            }),
          });
        } else revoked = false;
      } catch {
        revoked = false;
        /* local logout remains effective */
      }
    }
    return { ok: true, revoked };
  }
  async accessToken(id?: unknown, force = false): Promise<string> {
    await this.init();
    const account = this.data!.accounts.find((a) => a.id === (id || this.data!.activeId));
    if (!account?.accessToken)
      throw new Error('Please sign in with ChatGPT in Model & connection settings');
    if (!publicAccount(account).planEnabled)
      throw new Error('ChatGPT plan usage is not enabled; authorize it in settings');
    if (!force && (account.expiresAt as number) > Date.now() + 60000) return account.accessToken;
    const earliest =
      typeof account.earliestRefreshAt === 'number'
        ? account.earliestRefreshAt * (account.earliestRefreshAt > 1e12 ? 1 : 1000)
        : Date.parse(account.earliestRefreshAt as string);
    if (Number.isFinite(earliest) && earliest > Date.now()) {
      if (!force && (account.expiresAt as number) > Date.now()) return account.accessToken;
      throw new Error('ChatGPT credential renewal is not available yet; try again later');
    }
    if (this.refreshes.has(account.id)) return this.refreshes.get(account.id)!;
    const old = account.refreshToken;
    if (!old) throw new Error('ChatGPT sign-in expired; sign in again');
    const refresh = (async (): Promise<string> => {
      try {
        const d = await this.discovery();
        const tokens = (await (
          await this.request(d.token_endpoint as string, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({
              grant_type: 'refresh_token',
              client_id: account.clientId as string,
              refresh_token: old,
              resource: RESOURCE,
            }),
          })
        ).json()) as TokenResponse;
        if (tokens.id_token)
          await this.identity(tokens.id_token, {
            clientId: account.clientId as string,
            subject: account.subject,
          });
        if (
          !tokens.access_token ||
          !tokens.refresh_token ||
          !Number.isFinite(tokens.expires_in) ||
          (tokens.expires_in as number) <= 0 ||
          (tokens.token_type && tokens.token_type.toLowerCase() !== 'bearer')
        )
          throw new Error('Invalid renewed ChatGPT credentials');
        await this.mutate(() => {
          if (account.refreshToken !== old) throw new Error('ChatGPT session changed');
          Object.assign(account, {
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token,
            expiresAt: Date.now() + (tokens.expires_in as number) * 1000,
            earliestRefreshAt: tokens.earliest_refresh_at,
            ...(tokens.scope ? { scope: scopes(tokens.scope) } : {}),
            ...(tokens.id_token ? { idToken: tokens.id_token } : {}),
          });
        });
        if (!publicAccount(account).planEnabled)
          throw new Error('ChatGPT plan permission was revoked');
        return account.accessToken!;
      } catch (error) {
        const err = error as { oauthCode?: unknown; status?: number };
        if (err.oauthCode === 'invalid_grant' || err.status === 401)
          await this.mutate(() => {
            if (account.refreshToken !== old) return;
            this.stopRequests(account.id);
            delete account.accessToken;
            delete account.refreshToken;
            delete account.idToken;
            account.scope = [];
          });
        throw error;
      } finally {
        this.refreshes.delete(account.id);
      }
    })();
    this.refreshes.set(account.id, refresh);
    return refresh;
  }
  async lease(force = false, expectedId?: unknown): Promise<AccountLease> {
    await this.init();
    const id = this.data!.activeId;
    if (expectedId && expectedId !== id) throw new Error('ChatGPT account changed');
    const token = await this.accessToken(id, force);
    if (id !== this.data!.activeId) throw new Error('ChatGPT account changed');
    const controller = new AbortController();
    this.controllers.set(controller, id);
    return {
      id,
      token,
      signal: controller.signal,
      release: () => this.controllers.delete(controller),
    };
  }
  async models(): Promise<{
    ok: true;
    models: Array<{ id: unknown; name: unknown; contextLength: unknown; vision: boolean }>;
  }> {
    const lease = await this.lease();
    try {
      const data = (await (
        await this.request(RESOURCE + '/models', {
          headers: { Authorization: 'Bearer ' + lease.token },
          signal: AbortSignal.any([lease.signal, AbortSignal.timeout(15000)]),
        })
      ).json()) as { models?: unknown };
      if (!Array.isArray(data.models))
        throw new Error('OpenAI returned an unsupported account model catalog');
      const list = (
        data.models as Array<{
          visibility?: unknown;
          slug?: string;
          display_name?: unknown;
          context_window?: unknown;
          context_length?: unknown;
          supports_image_input?: unknown;
        }>
      ).filter((m) => m.visibility === 'list' && typeof m.slug === 'string');
      return {
        ok: true,
        models: list.map((m) => ({
          id: m.slug,
          name: m.display_name || m.slug,
          contextLength: m.context_window || m.context_length || null,
          vision: m.supports_image_input === true,
        })),
      };
    } finally {
      lease.release();
    }
  }
  async limits(force = false): Promise<Record<string, unknown>> {
    await this.init();
    if (this.limitPending?.id === this.data!.activeId) return this.limitPending!.promise;
    const promise = this.readLimits(force);
    this.limitPending = { id: this.data!.activeId, promise };
    try {
      return await promise;
    } finally {
      if (this.limitPending?.promise === promise) this.limitPending = null;
    }
  }
  async readLimits(force = false): Promise<Record<string, unknown>> {
    await this.init();
    const id = this.data!.activeId;
    if (!force && this.limitCache?.id === id && Date.now() - this.limitCache!.at < 60000)
      return this.limitCache!.value as Record<string, unknown>;
    const lease = await this.lease();
    try {
      const account = this.data!.accounts.find((a) => a.id === id)!;
      // SIWC's direct plan grant carries opaque auth metadata, not a Codex
      // account ID. It cannot be passed to Codex's external-token quota RPC.
      const result = account.codexQuota?.accessToken
        ? await this.readConnectedQuota(account, lease.signal)
        : !account.codexAccountId
          ? {
              ok: true,
              unavailable: true,
              source: 'chatgpt-usage',
              message:
                'This login provides no readable subscription limits; view and manage usage in ChatGPT',
              manageUrl: 'https://chatgpt.com/settings/usage',
              connectCodex: true,
            }
          : await this.quotaReader({
              token: lease.token,
              accountId: account.codexAccountId,
              planType: account.planType,
              signal: lease.signal,
            });
      if (lease.signal.aborted || this.data!.activeId !== id)
        throw new Error('ChatGPT account changed');
      this.limitCache = { id, at: Date.now(), value: result };
      return result;
    } finally {
      lease.release();
    }
  }

  /** Explicit native file-picker import; never scans another app's credentials. */
  async importCodexQuota(
    input:
      | { tokens?: { access_token?: string; id_token?: string; [key: string]: unknown } }
      | null
      | undefined,
    expectedId?: unknown,
  ): Promise<{ ok: true }> {
    await this.init();
    const account = this.data!.accounts.find(
      (row) => row.id === (expectedId || this.data!.activeId),
    );
    if (!account || account.id !== this.data!.activeId) throw new Error('ChatGPT account changed');
    const tokens = input?.tokens;
    if (!tokens?.access_token || !tokens.id_token)
      throw new Error('Select a Codex auth.json created by ChatGPT login');
    let hint: { aud?: unknown };
    try {
      hint = JSON.parse(
        Buffer.from(tokens.id_token.split('.')[1], 'base64url') as unknown as string,
      ) as { aud?: unknown };
    } catch {
      throw new Error('Invalid Codex identity token');
    }
    const clientId = [hint.aud].flat().find((value) => value === CODEX_CLIENT_ID);
    if (!clientId) throw new Error('This file is not a supported Codex subscription login');
    const claims = await this.identity(tokens.id_token, {
      clientId: clientId as string,
      subject: account.subject,
    });
    return this.storeCodexQuota(tokens, claims, account.id);
  }

  async storeCodexQuota(
    tokens: TokenResponse,
    claims: Record<string, unknown>,
    expectedId: string,
    ownedGrant = false,
    pending?: PendingLogin,
  ): Promise<{ ok: true }> {
    const auth = claims['https://api.openai.com/auth'] as
      { chatgpt_account_id?: string } | undefined;
    const accountId = auth?.chatgpt_account_id;
    if (!accountId || (tokens.account_id && tokens.account_id !== accountId))
      throw new Error('Invalid Codex account identifier');
    let expiresAt = 0;
    try {
      expiresAt =
        ((
          JSON.parse(
            Buffer.from(
              (tokens.access_token as string).split('.')[1],
              'base64url',
            ) as unknown as string,
          ) as { exp?: number }
        ).exp as number) * 1000;
    } catch {}
    if (!Number.isFinite(expiresAt)) expiresAt = 0;
    if (ownedGrant && Number.isFinite(tokens.expires_in))
      expiresAt = Date.now() + (tokens.expires_in as number) * 1000;
    await this.mutate(() => {
      const account = this.data!.accounts.find((row) => row.id === expectedId);
      if (
        !account?.accessToken ||
        account.id !== this.data!.activeId ||
        (pending && this.pending !== pending)
      )
        throw new Error('ChatGPT account changed');
      account.codexQuota = {
        accessToken: tokens.access_token,
        ...(ownedGrant ? { refreshToken: tokens.refresh_token } : {}),
        idToken: tokens.id_token,
        clientId: CODEX_CLIENT_ID,
        accountId,
        expiresAt,
        ownedGrant,
      };
      this.limitCache = null;
    });
    return { ok: true };
  }

  async readConnectedQuota(
    account: AccountRecord,
    signal: AbortSignal,
    consume?: { idempotencyKey: string; creditId?: string },
  ): Promise<Record<string, unknown>> {
    let connection = account.codexQuota!;
    const renew = async (): Promise<void> => {
      const previous = connection;
      if (!previous.ownedGrant || !previous.refreshToken)
        throw new Error('Codex quota authorization expired; reconnect it in account settings');
      const response = await this.request(ISSUER + '/oauth/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          client_id: previous.clientId as string,
          refresh_token: previous.refreshToken,
        }),
        signal,
      });
      const tokens = (await response.json()) as TokenResponse;
      if (
        !tokens.access_token ||
        !Number.isFinite(tokens.expires_in) ||
        (tokens.expires_in as number) <= 0 ||
        (tokens.token_type && tokens.token_type.toLowerCase() !== 'bearer')
      )
        throw new Error('Invalid renewed Codex quota credentials');
      if (tokens.id_token)
        await this.identity(tokens.id_token, {
          clientId: previous.clientId as string,
          subject: account.subject,
        });
      await this.mutate(() => {
        if (account.id !== this.data!.activeId || account.codexQuota !== previous)
          throw new Error('ChatGPT account changed');
        connection = account.codexQuota = {
          ...previous,
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token || previous.refreshToken,
          idToken: tokens.id_token || previous.idToken,
          expiresAt: Date.now() + (tokens.expires_in as number) * 1000,
        };
      });
    };
    if ((connection.expiresAt as number) < Date.now() + 60000) await renew();
    const read = () =>
      this.quotaHttpReader({
        token: connection.accessToken as string,
        accountId: connection.accountId as string,
        signal,
        consume,
      });
    try {
      return await read();
    } catch (error) {
      if ((error as { status?: number }).status !== 401 || consume) throw error;
      await renew();
      return read();
    }
  }
  async consumeReset(
    { accountId, creditId }: { accountId?: string; creditId?: string } = {},
    confirm?: (detail: {
      account: PublicAccount;
      card: Record<string, unknown> | null | undefined;
      availableCount: number;
    }) => boolean | Promise<boolean>,
  ): Promise<Record<string, unknown>> {
    await this.init();
    if (!accountId || accountId !== this.data!.activeId) throw new Error('ChatGPT account changed');
    if (typeof confirm !== 'function') throw new Error('Manual confirmation is required');
    if (this.resetBusy) throw new Error('A reset request is already pending');
    this.resetBusy = true;
    try {
      const result = await this.limits(true);
      if (!result.ok) throw new Error(result.error as string);
      const credits = result.rateLimitResetCredits as
        | {
            availableCount?: number;
            credits?: Array<
              Record<string, unknown> & {
                id?: string;
                status?: string;
                expiresAt?: number | null;
              }
            >;
          }
        | null
        | undefined;
      if (!((credits?.availableCount as number) > 0))
        throw new Error('No usage-limit reset credits are available');
      const card = creditId
        ? credits!.credits?.find((card) => card.id === creditId && card.status === 'available')
        : null;
      if (creditId && (!card || (card.expiresAt && card.expiresAt * 1000 <= Date.now())))
        throw new Error('This reset credit is unavailable or expired');
      const account = this.data!.accounts.find((a) => a.id === accountId);
      if (!account || this.data!.activeId !== accountId) throw new Error('ChatGPT account changed');
      if (
        !(await confirm({
          account: publicAccount(account),
          card,
          availableCount: credits!.availableCount as number,
        }))
      )
        return { ok: true, cancelled: true };
      const lease = await this.lease(false, accountId);
      try {
        // Retain the same key after an ambiguous failure, so an explicit retry cannot spend another card.
        this.resetKeys ||= new Map();
        const resetKeys = this.resetKeys;
        const key = accountId + ':' + (creditId || 'next');
        const idempotencyKey = resetKeys.get(key) || crypto.randomUUID();
        resetKeys.set(key, idempotencyKey);
        const response = account.codexQuota
          ? await this.readConnectedQuota(account, lease.signal, { idempotencyKey, creditId })
          : await this.quotaReader({
              token: lease.token,
              accountId: account.codexAccountId,
              planType: account.planType,
              signal: lease.signal,
              consume: { idempotencyKey, creditId },
            });
        this.limitCache = null;
        if (response.ok && response.redemption) resetKeys.delete(key);
        if (lease.signal.aborted || this.data!.activeId !== accountId)
          throw new Error('ChatGPT account changed');
        if (response.limits)
          this.limitCache = { id: accountId, at: Date.now(), value: response.limits };
        return response;
      } finally {
        lease.release();
      }
    } finally {
      this.resetBusy = false;
    }
  }
  dispose(): void {
    this.disposed = true;
    this.cancelLogin();
    this.stopRequests();
  }
}
export { ChatGPTAccounts, validateIdToken };
