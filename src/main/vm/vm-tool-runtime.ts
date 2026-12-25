/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const { VmFs } = require('./vm-fs') as {
  VmFs: new (opts: { vmService: VmToolService }) => VmFsLike;
};
const { shellQuote } = require('./vm-paths') as { shellQuote(value: string): string };

interface ExecResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  code?: number | null;
}

interface SftpLike {
  writeFile(path: string, data: Buffer | string): Promise<unknown>;
  readFile(path: string): Promise<Buffer>;
}

interface PluginTransferStream {
  destroy(error?: Error): void;
  resume(): void;
  close(): void;
}

interface PluginTarSource {
  on(event: 'error', listener: (error: Error) => void): unknown;
  pipe(destination: PluginTransferStream): unknown;
  destroy(): void;
}

interface TarModule {
  c(
    options: {
      cwd: string;
      follow: boolean;
      filter: (file: string) => boolean;
    },
    files: string[],
  ): PluginTarSource;
}

interface ExecStreamResult {
  stream: PluginTransferStream;
  done: Promise<{ code: number | null; stderr: string }>;
}

interface SshLike {
  execStream(command: string, opts?: { maxStderrBytes?: number }): Promise<ExecStreamResult>;
}

interface VmToolInstance {
  state: string;
  ciServer?: { instanceId: string } | null;
  ssh: SshLike;
  exec(command: string, opts?: { timeoutMs?: number }): Promise<ExecResult>;
  sftp(): Promise<SftpLike>;
}

interface ToolSettings {
  theme?: unknown;
  [key: string]: unknown;
}

interface VmToolService {
  instance?: VmToolInstance | null;
  start(): Promise<unknown>;
  runtime: { workspaceMode?: string; [key: string]: unknown };
  appearanceSync?: { getSystemDark(): boolean } | null;
  getSettings(): ToolSettings;
  pullExternalDir(path: string): Promise<unknown>;
  syncWorkspace(opts: { direction: string; reason: string }): Promise<unknown>;
  prepareTerminalDirectory(cwd: string): Promise<string>;
}

interface VmFsLike {
  mountRoot(): string;
  resolveVmPath(
    path: unknown,
    opts?: { forWrite?: boolean },
  ): { ok: true; vm: string } | { ok: false; error: string };
  makeDirectory(path: string): Promise<{ ok: boolean; error?: string }>;
  writeBuffer(path: string, data: Buffer): Promise<unknown>;
}

interface ToolRoute {
  read?: number[];
  writeFile?: number[];
  writeDir?: number[];
  deep?: number[];
  pathKeys?: string[];
  [key: string]: unknown;
}

interface ToolResponse {
  ok?: boolean;
  [key: string]: unknown;
}

interface GuestPluginRecord {
  id: string;
  name: string;
  version: string;
  entry: string;
  installDir: string;
  config?: unknown;
  [key: string]: unknown;
}

interface GuestPluginContext {
  cwd?: string;
  signal?: AbortSignal;
  [key: string]: unknown;
}

interface GuestPluginOptions {
  getSettings?: (() => unknown) | null;
  agentsService?: unknown;
  [key: string]: unknown;
}

interface PluginPeer {
  ask(
    method: string,
    payload: unknown,
    opts?: { signal?: AbortSignal; timeoutMs?: number },
  ): Promise<ToolResponse>;
}

interface PluginRuntimeClient {
  connect(
    service: VmToolService,
    remote: string,
    options: GuestPluginOptions,
  ): Promise<{ peer: PluginPeer }>;
  translatePaths(io: VmFsLike, value: unknown, key?: string): unknown;
  guestSettings(settings: unknown): unknown;
  agents(options: GuestPluginOptions, service: VmToolService): unknown;
}

interface DeployedRuntime {
  identity: string | undefined;
  pending: Promise<{ root: string; remote: string }>;
}

const deployed = new WeakMap<VmToolInstance, DeployedRuntime>();
const pluginDeployed = new WeakMap<VmToolInstance, Map<string, Promise<unknown>>>();

async function deploy(instance: VmToolInstance): Promise<{ root: string; remote: string }> {
  const identity = instance.ciServer?.instanceId;
  if (deployed.get(instance)?.identity !== identity || !deployed.has(instance)) {
    const pending = (async () => {
      const bundle = fs.readFileSync(path.join(__dirname, 'generated/guest-tool-worker.cjs'));
      const digest = crypto.createHash('sha256').update(bundle).digest('hex');
      const root = `/tmp/cibyp-tool-runtime-${digest}`;
      const checked = await instance.exec(
        `mkdir -p ${shellQuote(root)} && chmod 700 ${shellQuote(root)}`,
      );
      if (!checked.ok) throw new Error(checked.stderr || 'Cannot prepare guest tool runtime');
      const remote = `${root}/worker.cjs`;
      const sftp = await instance.sftp();
      await sftp.writeFile(remote, bundle);
      return { root, remote };
    })();
    deployed.set(instance, { identity, pending });
    pending.catch(() => deployed.delete(instance));
  }
  return deployed.get(instance)!.pending;
}

async function runGuestTool(
  service: VmToolService,
  channel: string,
  args: unknown[],
  route: ToolRoute,
): Promise<ToolResponse> {
  if (!service.instance || service.instance.state !== 'ready') await service.start();
  const instance = service.instance;
  if (!instance || instance.state !== 'ready') throw new Error('虚拟机未就绪，工具不会回退到宿主');
  const io = new VmFs({ vmService: service });
  const vmArgs = [...args];
  for (const index of [
    ...(route.read || []),
    ...(route.writeFile || []),
    ...(route.writeDir || []),
  ]) {
    const raw = vmArgs[index] || ((route.writeDir || []).includes(index) && io.mountRoot());
    if (!raw) continue;
    const target = io.resolveVmPath(raw, { forWrite: (route.writeFile || []).includes(index) });
    if (!target.ok) throw new Error(target.error);
    vmArgs[index] = target.vm;
    if ((route.writeDir || []).includes(index)) {
      const result = await io.makeDirectory(target.vm);
      if (!result.ok) throw new Error(result.error);
    }
    if ((route.writeFile || []).includes(index)) {
      const result = await io.makeDirectory(path.posix.dirname(target.vm));
      if (!result.ok) throw new Error(result.error);
    }
  }
  const translate = (value: unknown, key = ''): unknown => {
    if (
      typeof value === 'string' &&
      (!route.pathKeys || route.pathKeys.includes(key)) &&
      (/^[A-Za-z]:[\\/]/.test(value) || value.startsWith('/'))
    ) {
      const target = io.resolveVmPath(value);
      if (!target.ok) throw new Error(target.error);
      return target.vm;
    }
    if (Array.isArray(value)) return value.map((item) => translate(item, key));
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, translate(item, key)]),
      );
    return value;
  };
  for (const index of route.deep || []) vmArgs[index] = translate(vmArgs[index]);
  const { root, remote } = await deploy(instance);
  if (channel === 'eslint:lint' || channel === 'eslint:lintFile') {
    const version = (require('eslint/package.json') as { version: string }).version;
    const prepared = await instance.exec(
      `test -f ${shellQuote(root + '/node_modules/eslint/package.json')} || NODE_OPTIONS=--use-openssl-ca npm install --prefix ${shellQuote(root)} --ignore-scripts --no-audit --no-fund ${shellQuote('eslint@' + version)}`,
      { timeoutMs: 300000 },
    );
    if (!prepared.ok) throw new Error('VM ESLint 不可用: ' + prepared.stderr);
  }
  const id = crypto.randomUUID();
  const input = `${root}/${id}.json`;
  const output = `${root}/${id}-result.json`;
  const sftp = await instance.sftp();
  try {
    await sftp.writeFile(
      input,
      JSON.stringify({
        channel,
        args: vmArgs,
        settings: { theme: service.getSettings().theme },
        nativeDark: service.appearanceSync?.getSystemDark(),
      }),
    );
    const result = await instance.exec(
      `LANG=C.UTF-8 LC_ALL=C.UTF-8 NODE_OPTIONS=--use-openssl-ca node ${shellQuote(remote)} ${shellQuote(input)} ${shellQuote(output)}`,
      { timeoutMs: 300000 },
    );
    if (!result.ok) throw new Error(result.stderr || result.stdout || 'VM tool process failed');
    const response = JSON.parse((await sftp.readFile(output)).toString('utf8')) as ToolResponse;
    if (service.runtime.workspaceMode === 'shared' && response.ok !== false) {
      for (const raw of args.filter((value): value is string => typeof value === 'string'))
        await service.pullExternalDir(raw);
      await service.syncWorkspace({ direction: 'pull', reason: 'guest-tool' });
    }
    return response;
  } finally {
    await instance.exec(`rm -f -- ${shellQuote(input)} ${shellQuote(output)}`).catch(() => {});
  }
}

async function runGuestPlugin(
  service: VmToolService,
  record: GuestPluginRecord,
  name: string | null,
  args: unknown,
  context: GuestPluginContext = {},
  options: GuestPluginOptions = {},
): Promise<ToolResponse> {
  const working = await service.prepareTerminalDirectory(context.cwd || '/workspace');
  const { root, remote } = await deploy(service.instance!);
  const io = new VmFs({ vmService: service });
  const pluginRoot = `${root}/plugins/${crypto.createHash('sha256').update(record.id).digest('hex')}`;
  if (!pluginDeployed.has(service.instance!)) pluginDeployed.set(service.instance!, new Map());
  const cache = pluginDeployed.get(service.instance!)!;
  const key = [
    service.instance!.ciServer!.instanceId,
    record.id,
    record.version,
    fs.statSync(record.entry).mtimeMs,
  ].join(':');
  if (!cache.has(key)) {
    const transferring = (async () => {
      await io.makeDirectory(pluginRoot);
      const { stream, done } = await service.instance!.ssh.execStream(
        `tar -xf - -C ${shellQuote(pluginRoot)}`,
      );
      const sdkNames = Object.keys(require('../ds-compat/sdk-catalog') as Record<string, object>);
      const source = (require('tar') as TarModule).c(
        {
          cwd: record.installDir,
          follow: false,
          filter: (file) =>
            !sdkNames.some((name) =>
              file
                .replaceAll('\\', '/')
                .split('node_modules/@deepseek-ai/' + name)
                .slice(1)
                .some((tail) => !tail || tail.startsWith('/')),
            ),
        },
        ['.'],
      );
      source.on('error', (error) => stream.destroy(error));
      stream.resume();
      source.pipe(stream);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const result = await Promise.race([
        done,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            source.destroy();
            stream.close();
            reject(new Error('Plugin transfer timed out'));
          }, 60000);
        }),
      ]).finally(() => clearTimeout(timer));
      if (result.code !== 0) throw new Error(result.stderr || 'Plugin transfer failed');
    })();
    cache.set(key, transferring);
    transferring.catch(() => cache.delete(key));
  }
  await cache.get(key);
  const bridgeKey = key + ':sdk';
  if (!cache.has(bridgeKey)) {
    const bridged = (async () => {
      for (const [moduleName, exports] of Object.entries(
        require('../ds-compat/sdk-catalog') as Record<string, object>,
      )) {
        const directory = pluginRoot + '/node_modules/@deepseek-ai/' + moduleName;
        await io.makeDirectory(directory);
        await io.writeBuffer(
          directory + '/package.json',
          Buffer.from(
            JSON.stringify({
              name: '@deepseek-ai/' + moduleName,
              type: 'commonjs',
              main: 'index.cjs',
              exports: {
                '.': { require: './index.cjs', import: './index.mjs' },
                './package.json': './package.json',
                './*': { require: './index.cjs', import: './index.mjs' },
              },
            }),
          ),
        );
        const files = (
          require('./plugin-sdk-files') as {
            sdkFiles(worker: string, name: string, api: object): { commonjs: string; esm: string };
          }
        ).sdkFiles(remote, moduleName, exports);
        await io.writeBuffer(directory + '/index.cjs', Buffer.from(files.commonjs));
        await io.writeBuffer(directory + '/index.mjs', Buffer.from(files.esm));
      }
    })();
    cache.set(bridgeKey, bridged);
    bridged.catch(() => cache.delete(bridgeKey));
  }
  await cache.get(bridgeKey);
  const entryRelative = path.relative(record.installDir, record.entry);
  if (entryRelative.startsWith('..') || path.isAbsolute(entryRelative))
    throw new Error('插件入口不在安装目录内');
  const client = require('./plugin-runtime-client') as PluginRuntimeClient;
  const runtime = await client.connect(service, remote, options);
  const config = client.translatePaths(io, record.config);
  const response = await runtime.peer.ask(
    'call',
    {
      plugin: {
        id: record.id,
        name: record.name,
        config,
        entry: pluginRoot + '/' + entryRelative.split(path.sep).join('/'),
      },
      name,
      arguments: client.translatePaths(io, args),
      context: { ...context, cwd: working, signal: undefined },
      version: key + ':' + JSON.stringify(config),
      settings: client.guestSettings(await options.getSettings?.()),
      agents: client.agents(options, service),
    },
    { signal: context.signal, timeoutMs: 0 },
  );
  if (service.runtime.workspaceMode === 'shared' && response.ok !== false) {
    await service.pullExternalDir(context.cwd || '/workspace');
    await service.syncWorkspace({ direction: 'pull', reason: 'plugin-tool' });
  }
  return { ...response, location: 'vm' };
}
export = { runGuestTool, runGuestPlugin };
