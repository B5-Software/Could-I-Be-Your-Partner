/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
import type { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';

const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const path = require('node:path') as typeof import('node:path');
const { spawn } = require('node:child_process') as {
  spawn: (command: string, args: string[], options: Record<string, unknown>) => RemoteChild;
};
const { parse: parseBridges } = require('../../shared/tor-bridges') as {
  parse: (text: unknown, allowEmpty?: boolean) => Array<{ transport: string; line: string }>;
};
const { startTransport } = require('./tor-transport') as {
  startTransport: (
    binary: string,
    directory: string,
    requested: string[],
  ) => Promise<ManagedTransport>;
};

interface RemoteChild extends EventEmitter {
  stdout: Readable;
  stderr: Readable;
  kill(signal?: NodeJS.Signals | number): boolean;
}
interface ManagedTransport {
  child: RemoteChild;
  ports: Record<string, number>;
  stop(): void;
}
interface TorConfig {
  useBridges?: unknown;
  bridges?: unknown;
  [key: string]: unknown;
}
interface TorSettings {
  networkPrivacy?: { tor?: TorConfig | null } | null;
  remote?: { tor?: TorConfig | null } | null;
  resources?: { mirror?: unknown } | null;
  [key: string]: unknown;
}
interface TorApp {
  getPath(name: string): string;
}
interface TorWeb {
  config?: { passwordHash?: unknown; password?: unknown; [key: string]: unknown } | null;
  running?: boolean;
  port: number;
  start(): Promise<unknown>;
}
interface TorState {
  phase: string;
  progress: number;
  error?: string;
  onion?: string;
  socksUrl?: string;
  detail?: string;
  [key: string]: unknown;
}
type TorPrepare = (
  platform: string,
  arch: string,
  directory: string,
  options?: { mirror?: unknown },
) => Promise<string>;
interface TorRemoteOptions {
  app: TorApp;
  web?: TorWeb | null;
  settings: () => TorSettings;
  publish: (channel: string, payload: unknown) => unknown;
  prepare?: TorPrepare;
  purpose?: string;
  onState?: (state: TorState) => unknown;
  allocatePort?: () => Promise<number>;
}

async function allocateLoopbackPort(): Promise<number> {
  const server = (require('node:net') as typeof import('node:net')).createServer();
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}
const quoted = (value: unknown): string =>
  '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
function bridgeLines(text: unknown): string[] {
  return parseBridges(text).map((bridge) => 'Bridge ' + bridge.line);
}
class TorRemote {
  declare app: TorApp;
  declare web?: TorWeb | null;
  declare settings: () => TorSettings;
  declare publish: (channel: string, payload: unknown) => unknown;
  declare prepare?: TorPrepare;
  declare purpose: string;
  declare onState?: (state: TorState) => unknown;
  declare allocatePort: () => Promise<number>;
  declare directory: string;
  declare state: TorState;
  declare operation?: Promise<unknown> | null;
  declare child?: RemoteChild | null;
  declare transport?: ManagedTransport | null;
  declare generation?: number;
  constructor({
    app,
    web,
    settings,
    publish,
    prepare,
    purpose = 'remote',
    onState,
    allocatePort = allocateLoopbackPort,
  }: TorRemoteOptions) {
    Object.assign(this, { app, web, settings, publish, purpose, onState, allocatePort });
    this.prepare = prepare;
    this.directory = path.join(
      app.getPath('userData'),
      purpose === 'privacy' ? 'privacy-tor' : 'remote-tor',
    );
    this.state = { phase: 'stopped', progress: 0 };
  }
  status(): TorState {
    return { ...this.state };
  }
  change(value: Partial<TorState>): void {
    Object.assign(this.state, value);
    this.publish(
      this.purpose === 'privacy' ? 'privacyTor:state' : 'remoteTor:state',
      this.status(),
    );
    this.onState?.(this.status());
  }
  async start(): Promise<TorState> {
    if (this.operation || this.child) return this.status();
    this.change({
      phase: 'preparing',
      progress: 0,
      error: '',
      onion: '',
      socksUrl: '',
      detail: '',
    });
    const generation = (this.generation = (this.generation || 0) + 1);
    this.operation = this.startServer(generation)
      .catch((error: unknown) => {
        if (generation !== this.generation) return;
        this.child?.kill();
        this.child = null;
        this.transport?.stop();
        this.transport = null;
        this.change({
          phase: 'error',
          error: (error as { message?: string }).message,
          socksUrl: '',
        });
      })
      .finally(() => {
        this.operation = null;
      });
    return this.status();
  }
  async startServer(generation: number): Promise<void> {
    const privacy = this.purpose === 'privacy';
    const cfg: TorConfig =
      (privacy ? this.settings().networkPrivacy?.tor : this.settings().remote?.tor) || {};
    const bridges = cfg.useBridges ? bridgeLines(cfg.bridges) : [];
    if (!privacy && !this.web!.config?.passwordHash && !this.web!.config?.password)
      throw new Error('Set a WebUI password before enabling remote access');
    if (!privacy && !this.web!.running) await this.web!.start();
    const managedDir = path.join(this.app.getPath('userData'), 'components', 'tor');
    const bundled = path.join(
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath || '',
      'tor',
    );
    const name = process.platform === 'win32' ? 'tor.exe' : 'tor';
    let runtime: string;
    if (await fs.stat(path.join(managedDir, 'tor', name)).catch(() => null)) runtime = managedDir;
    else if (await fs.stat(path.join(bundled, 'tor', name)).catch(() => null)) runtime = bundled;
    else {
      const prepare =
        this.prepare ||
        (
          require('../../../scripts/lib/tor-runtime.cjs') as {
            prepareTor: TorPrepare;
          }
        ).prepareTor;
      runtime = await prepare(
        process.platform,
        process.arch,
        path.join(this.directory, 'runtime'),
        { mirror: (this.settings().resources && this.settings().resources!.mirror) || 'cn' },
      );
    }
    await fs.mkdir(path.join(this.directory, 'data'), { recursive: true, mode: 0o700 });
    if (!privacy)
      await fs.mkdir(path.join(this.directory, 'onion'), { recursive: true, mode: 0o700 });
    const transport = path.join(
      runtime,
      'tor/pluggable_transports',
      process.platform === 'win32' ? 'lyrebird.exe' : 'lyrebird',
    );
    const port = privacy ? await this.allocatePort() : 0;
    const torrc = [
      privacy ? 'SocksPort 127.0.0.1:' + port + ' IsolateSOCKSAuth' : 'SocksPort 0',
      'RunAsDaemon 0',
      'Log notice stdout',
      'DataDirectory ' + quoted(path.join(this.directory, 'data')),
      ...(privacy
        ? ['ClientOnly 1', 'ClientRejectInternalAddresses 1', 'ClientDNSRejectInternalAddresses 1']
        : [
            'HiddenServiceDir ' + quoted(path.join(this.directory, 'onion')),
            'HiddenServiceVersion 3',
            'HiddenServicePort 80 127.0.0.1:' + this.web!.port,
          ]),
    ];
    if (bridges.length) {
      const requested = parseBridges(cfg.bridges)
        .map((bridge) => bridge.transport)
        .filter(Boolean);
      if (requested.length) {
        const managed = await startTransport(
          transport,
          path.join(this.directory, 'transports'),
          requested,
        );
        if (this.generation !== generation) {
          managed.stop();
          return;
        }
        this.transport = managed;
        for (const [name, port] of Object.entries(managed.ports))
          torrc.push('ClientTransportPlugin ' + name + ' socks5 127.0.0.1:' + port);
      }
      torrc.push('UseBridges 1', ...bridges);
    }
    for (const file of ['geoip', 'geoip6']) {
      const location = path.join(runtime, 'data', file);
      if (await fs.stat(location).catch(() => null))
        torrc.push((file === 'geoip' ? 'GeoIPFile ' : 'GeoIPv6File ') + quoted(location));
    }
    const config = path.join(this.directory, 'torrc');
    await fs.writeFile(config, torrc.join('\n') + '\n', { mode: 0o600 });
    if (this.generation !== generation) return;
    this.change({ phase: 'connecting' });
    const child = spawn(path.join(runtime, 'tor', name), ['-f', config], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, LD_LIBRARY_PATH: path.join(runtime, 'tor') },
    });
    this.child = child;
    const managed = this.transport;
    managed?.child.once('exit', () => {
      if (generation === this.generation && this.child === child) child.kill();
    });
    await new Promise<void>((resolve, reject) => {
      let output = '',
        settled = false;
      const stalled = () => {
        if (!settled) {
          settled = true;
          clearTimeout(maxTimer);
          reject(new Error('Tor bootstrap timed out; check the network or use a working bridge'));
        }
      };
      let timer = setTimeout(stalled, 180000);
      const maxTimer = setTimeout(stalled, 600000);
      const accept = (chunk: unknown) => {
        output = (output + String(chunk)).slice(-16384);
        const match = /Bootstrapped (\d+)%[^\r\n]*/g;
        let current: RegExpExecArray | null;
        while ((current = match.exec(output))) {
          if (generation !== this.generation || Number(current[1]) <= this.state.progress) continue;
          clearTimeout(timer);
          timer = setTimeout(stalled, 180000);
          this.change({ progress: Number(current[1]), detail: current[0] });
          if (Number(current[1]) === 100 && !settled) {
            settled = true;
            clearTimeout(timer);
            clearTimeout(maxTimer);
            resolve();
          }
        }
      };
      child.stdout.on('data', accept);
      child.stderr.on('data', accept);
      child.once('error', (error) => {
        clearTimeout(timer);
        clearTimeout(maxTimer);
        settled = true;
        reject(error);
      });
      child.once('exit', (code) => {
        clearTimeout(timer);
        clearTimeout(maxTimer);
        if (this.child === child) this.child = null;
        managed?.stop();
        if (this.transport === managed) this.transport = null;
        if (!settled) {
          settled = true;
          reject(
            new Error(
              'Tor exited (' +
                code +
                '): ' +
                output.replace(/Bridge[^\r\n]*/g, 'Bridge [redacted]'),
            ),
          );
        } else if (
          generation === this.generation &&
          !['stopped', 'error'].includes(this.state.phase)
        )
          this.change({
            phase: 'error',
            error: 'Tor connection closed (' + code + ')',
            socksUrl: '',
          });
      });
    });
    if (this.generation !== generation) return;
    if (privacy) {
      this.change({ phase: 'ready', progress: 100, socksUrl: 'socks5://127.0.0.1:' + port });
      return;
    }
    const hostname = (
      await fs.readFile(path.join(this.directory, 'onion/hostname'), 'utf8')
    ).trim();
    if (!/^[a-z2-7]{56}\.onion$/.test(hostname)) throw new Error('Invalid Tor onion address');
    this.change({ phase: 'ready', progress: 100, onion: 'http://' + hostname });
  }
  stop(): TorState {
    this.generation = (this.generation || 0) + 1;
    this.change({ phase: 'stopped', progress: 0, onion: '', socksUrl: '', error: '', detail: '' });
    this.child?.kill();
    this.child = null;
    this.transport?.stop();
    this.transport = null;
    return this.status();
  }
}
export { TorRemote, bridgeLines };
