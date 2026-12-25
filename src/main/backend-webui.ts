/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { BackendServer } = require('./core/backend-server') as {
  BackendServer: new (options: {
    dispatch: unknown;
    eventBus: EventBusLike | undefined;
    ui: boolean;
    config: WebConfig;
    codeoss: unknown;
  }) => BackendLike;
};

interface WebConfig {
  host?: string;
  port?: number | string;
  passwordHash?: string;
  password?: string;
  totpSecret?: string;
  enable2FA?: boolean;
  [key: string]: unknown;
}

interface BackendAddress {
  port: number;
  url: string;
  host?: string;
  [key: string]: unknown;
}

interface BackendLike {
  config: WebConfig;
  clients: { size: number };
  invalidateSessions(): void;
  start(config: WebConfig): Promise<BackendAddress>;
  stop(): Promise<void>;
}

interface EventBusLike {
  publish(channel: string, payload: unknown): unknown;
}

interface LifecycleHooks {
  onStarting?: () => void;
  waitUntilReady?: (signal: AbortSignal) => Promise<void> | void;
  onFailed?: (error: unknown) => void;
  onStarted?: (status: WebStatus) => void;
  onStopped?: () => void;
  bootState?: () => unknown;
}

interface WebStatus {
  ok: boolean;
  running: boolean;
  starting: boolean;
  boot: unknown;
  port: number;
  host: string;
  url: string;
  clients: number;
  backendPid: number;
  addresses: string[];
}

interface SecretConstructor {
  new (options: { size: number }): { base32: string };
  fromBase32(value: string): unknown;
}

class WebControlService {
  declare running: boolean;
  declare port: number;
  declare starting: Promise<WebStatus> | null;
  declare dispatch: unknown;
  declare eventBus: EventBusLike | undefined;
  declare codeoss: unknown;
  declare lifecycle: LifecycleHooks | undefined;
  declare config: WebConfig;
  declare backend: BackendLike | null | undefined;
  declare startAbort: AbortController | undefined;
  declare address: BackendAddress;

  constructor() {
    this.running = false;
    this.port = 0;
  }
  attach(
    dispatch: unknown,
    eventBus: EventBusLike | undefined,
    codeoss: unknown,
    lifecycle: LifecycleHooks = {},
  ) {
    this.dispatch = dispatch;
    this.eventBus = eventBus;
    this.codeoss = codeoss;
    this.lifecycle = lifecycle;
  }
  configure(config: WebConfig = {}) {
    const credentialsChanged =
      this.config &&
      ['passwordHash', 'enable2FA', 'totpSecret'].some((key) => this.config[key] !== config[key]);
    this.config = {
      ...config,
      host: config.host || '127.0.0.1',
      port: Number(config.port) || 3456,
    };
    if (this.backend) {
      this.backend.config = this.config;
      if (credentialsChanged) {
        this.backend.invalidateSessions();
      }
    }
  }
  async reconfigure(config: WebConfig): Promise<WebStatus> {
    const changed =
      (this.running || this.starting) &&
      (this.config.host !== (config.host || '127.0.0.1') ||
        this.config.port !== Number(config.port || 3456));
    if (changed) await this.stop();
    this.configure(config);
    return changed ? this.start() : this.status();
  }
  hashPassword(value: string): Promise<string> {
    return require('bcryptjs').hash(value, 10);
  }
  async generateTOTPSecret(): Promise<{ secret: string; uri: string; qrDataUrl: string }> {
    const { TOTP, Secret } = require('otpauth') as {
      TOTP: new (options: { issuer: string; label: string; secret: unknown }) => {
        toString(): string;
      };
      Secret: SecretConstructor;
    };
    const secret = new Secret({ size: 20 });
    const uri = new TOTP({ issuer: 'CIBYP', label: 'WebUI', secret }).toString();
    return { secret: secret.base32, uri, qrDataUrl: await require('qrcode').toDataURL(uri) };
  }
  verifyTOTP(code: string): boolean {
    const totpSecret = this.config?.totpSecret;
    if (!totpSecret) return false;
    const { TOTP, Secret } = require('otpauth') as {
      TOTP: new (options: { secret: unknown }) => {
        validate(options: { token: string; window: number }): unknown;
      };
      Secret: SecretConstructor;
    };
    return (
      new TOTP({ secret: Secret.fromBase32(totpSecret) }).validate({
        token: String(code),
        window: 1,
      }) !== null
    );
  }
  async start(): Promise<WebStatus> {
    if (this.running) return this.status();
    if (this.starting) return this.starting;
    this.starting = this.startServer().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }
  async startServer(): Promise<WebStatus> {
    if (!this.dispatch) throw new Error('Backend is still initializing');
    if (!this.config?.passwordHash && !this.config?.password)
      throw new Error('Set a WebUI access password first');
    this.startAbort = new AbortController();
    const signal = this.startAbort.signal;
    this.lifecycle?.onStarting?.();
    try {
      if (!this.config.passwordHash)
        this.config.passwordHash = await this.hashPassword(this.config.password!);
      signal.throwIfAborted();
      await this.lifecycle?.waitUntilReady?.(signal);
      signal.throwIfAborted();
    } catch (error) {
      this.lifecycle?.onFailed?.(error);
      throw error;
    }
    this.backend = new BackendServer({
      dispatch: this.dispatch,
      eventBus: this.eventBus,
      ui: true,
      config: this.config,
      codeoss: this.codeoss,
    });
    try {
      this.address = await this.backend.start(this.config);
      signal.throwIfAborted();
      this.running = true;
      this.port = this.address.port;
      this.lifecycle?.onStarted?.(this.status());
      return this.status();
    } catch (error) {
      await this.backend!.stop();
      this.backend = null;
      this.lifecycle?.onFailed?.(error);
      throw error;
    }
  }
  async stop(): Promise<WebStatus> {
    this.startAbort?.abort();
    if (this.starting) await this.starting.catch(() => {});
    await this.backend?.stop();
    this.backend = null;
    this.running = false;
    this.lifecycle?.onStopped?.();
    return this.status();
  }
  status(): WebStatus {
    return {
      ok: true,
      running: this.running,
      starting: !!this.starting && !this.running,
      boot: this.lifecycle?.bootState?.(),
      port: this.port,
      host: this.config?.host || '127.0.0.1',
      url: this.running ? this.address.url : '',
      clients: this.backend?.clients.size || 0,
      backendPid: process.pid,
      addresses: this.running ? this.connectionAddresses() : [],
    };
  }
  connectionAddresses(): string[] {
    if (this.config.host !== '0.0.0.0' && this.config.host !== '::') return [this.address.url];
    const os = require('node:os') as typeof import('node:os');
    const interfaces = os.networkInterfaces() as Record<
      string,
      import('node:os').NetworkInterfaceInfo[]
    >;
    const hosts = Object.values(interfaces)
      .flat()
      .filter((row) => row.family === 'IPv4' && !row.internal)
      .map((row) => row.address);
    return ['127.0.0.1', ...hosts].map((host) => `http://${host}:${this.port}`);
  }
  pushVoiceEvent(channel: string, payload: unknown) {
    this.eventBus?.publish(channel, payload);
  }
  setVoiceCapabilities(value: unknown) {
    this.eventBus?.publish('voice:capabilities', value);
  }
}
export = { WebControlService };
