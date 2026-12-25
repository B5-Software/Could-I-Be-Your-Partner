/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface TorStatus {
  phase?: string;
  progress?: number;
  error?: string;
  onion?: string;
  socksUrl?: string;
  detail?: string;
  [key: string]: unknown;
}

interface TorRemoteLike {
  operation?: Promise<unknown> | null;
  child?: unknown;
  status(): TorStatus;
  start(): Promise<TorStatus>;
  stop(): TorStatus;
}

interface TorRemoteOptions {
  app: unknown;
  settings: SettingsGetter;
  publish: (channel: string, state: unknown) => void;
  purpose: string;
  allocatePort?: (() => Promise<number>) | undefined;
  prepare?: ((platform: string, arch: string, directory: string) => Promise<string>) | undefined;
  onState: (state: TorStatus) => void;
}

interface PrivacySettings {
  networkPrivacy?: {
    tor?: {
      enabled?: unknown;
      autoStart?: unknown;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

type SettingsGetter = () => PrivacySettings;

interface ProxyLike {
  setPrivacy(value: Record<string, unknown>): void;
  fetchTorRuntime: unknown;
}

interface NetworkPrivacyOptions {
  app: unknown;
  settings: SettingsGetter;
  publish: (channel: string, state: unknown) => void;
  proxy?: ProxyLike;
  prepare?: ((platform: string, arch: string, directory: string) => Promise<string>) | undefined;
  allocatePort?: (() => Promise<number>) | undefined;
}

interface NetworkPrivacyStatus extends TorStatus {
  enabled: boolean;
}

const { TorRemote } = require('./tor-remote') as {
  TorRemote: new (options: TorRemoteOptions) => TorRemoteLike;
};

class NetworkPrivacy {
  settings: SettingsGetter;
  proxy: ProxyLike;
  tor: TorRemoteLike;

  constructor({
    app,
    settings,
    publish,
    proxy = require('../net-proxy'),
    prepare,
    allocatePort,
  }: NetworkPrivacyOptions) {
    this.settings = settings;
    this.proxy = proxy;
    this.tor = new TorRemote({
      app,
      settings,
      publish,
      purpose: 'privacy',
      allocatePort,
      prepare:
        prepare ||
        ((platform: string, arch: string, directory: string) =>
          (
            require('../../../scripts/lib/tor-runtime.cjs') as {
              prepareTor: (
                platform: string,
                arch: string,
                directory: string,
                options: { fetchFile: unknown },
              ) => Promise<string>;
            }
          ).prepareTor(platform, arch, directory, {
            fetchFile: proxy.fetchTorRuntime,
          })),
      onState: (state) => this.sync(state),
    });
    this.configure();
  }
  sync(state: TorStatus = this.tor.status()): void {
    this.proxy.setPrivacy({
      ...state,
      enabled: this.settings().networkPrivacy?.tor?.enabled === true,
    });
  }
  configure(): void {
    this.sync();
    if (this.settings().networkPrivacy?.tor?.enabled !== true) this.tor.stop();
  }
  status(): NetworkPrivacyStatus {
    return { ...this.tor.status(), enabled: this.settings().networkPrivacy?.tor?.enabled === true };
  }
  async start(): Promise<NetworkPrivacyStatus> {
    if (!this.status().enabled)
      return { ...this.status(), error: 'Enable Tor network privacy before connecting' };
    if (this.tor.operation && !this.tor.child) await this.tor.operation;
    await this.tor.start();
    return this.status();
  }
  stop(): NetworkPrivacyStatus {
    this.tor.stop();
    return this.status();
  }
  autoStart(): Promise<NetworkPrivacyStatus> | undefined {
    if (this.status().enabled && this.settings().networkPrivacy?.tor?.autoStart)
      return this.start();
  }
}

export { NetworkPrivacy };
