/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface UpdateAsset {
  name: string;
  digest?: string;
  size?: number;
  browser_download_url?: string;
  [key: string]: unknown;
}

interface SelectedAsset extends UpdateAsset {
  sha256: string;
  url: string;
}

interface DownloadProgress {
  verified?: boolean;
  downloaded: number;
  total: number;
}

interface ReleaseInfo {
  draft?: unknown;
  prerelease?: unknown;
  tag_name: string;
  assets?: UpdateAsset[];
  [key: string]: unknown;
}

interface RuntimeAsset {
  sha256: string;
  node: string;
  entry: string;
  [key: string]: unknown;
}

interface RuntimeInfo {
  directory: string;
  asset: RuntimeAsset;
  [key: string]: unknown;
}

interface UpdateState {
  phase: string;
  error?: string;
  downloaded?: number;
  total?: number;
  version?: string;
  kind?: string;
  file?: string;
  sha256?: string;
  runtime?: RuntimeInfo;
  detail?: string;
  restartIssue?: unknown;
  [key: string]: unknown;
}

interface ElectronAppLike {
  getPath(name: string): string;
  getVersion(): string;
  getAppPath?(): string;
  isPackaged?: boolean;
  quit(): void;
}

interface UpdateSettings {
  resources?: {
    mirror?: string;
    [key: string]: unknown;
  };
  updates?: {
    channel?: string;
    autoCheckEnabled?: boolean;
    autoDownload?: boolean;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

interface ResolveRuntimeOptions {
  force?: boolean;
  channel?: string;
  env?: NodeJS.ProcessEnv;
  platform?: string;
  arch?: string;
  discover?: (options: Record<string, unknown>) => Promise<unknown>;
  log?: (message: string) => void;
  [key: string]: unknown;
}

type ResolveRuntimeFn = (options: ResolveRuntimeOptions) => Promise<RuntimeInfo>;

type JsonFn = (url: string, options?: { limit?: number }) => Promise<unknown>;

type DownloadFn = (
  asset: SelectedAsset,
  file: string,
  options: {
    concurrency: number;
    mirrors: string[];
    onProgress: (progress: DownloadProgress) => void;
  },
) => Promise<unknown>;

interface ChildProcessLike {
  once(event: 'spawn', listener: () => void): unknown;
  once(event: 'error', listener: (error: unknown) => void): unknown;
  once(event: 'exit', listener: (code: number | null) => void): unknown;
  unref(): void;
}

type LaunchFn = (
  command: string,
  args: string[],
  options: Record<string, unknown>,
) => ChildProcessLike;

interface AppUpdatesOptions {
  app: ElectronAppLike;
  settings: () => UpdateSettings;
  publish: (channel: string, state: unknown) => void;
  busy?: () => boolean;
  reserveRestart?: () => () => void;
  json?: JsonFn;
  download?: DownloadFn;
  resolveRuntime?: ResolveRuntimeFn;
  env?: NodeJS.ProcessEnv;
  platform?: string;
  arch?: string;
  launch?: LaunchFn;
}

const fs = require('node:fs/promises') as typeof import('node:fs/promises');
const fss = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { spawn } = require('node:child_process') as typeof import('node:child_process');
const { compareVersions } = require('../update-checker') as {
  compareVersions: (a: string, b: string) => number;
};
const releases = require('../../../packages/npm/lib/releases.cjs') as {
  repo: string;
  json: JsonFn;
  discoverRelease: (options: Record<string, unknown>) => Promise<unknown>;
};
const { downloadVerified } = require('../../../packages/npm/lib/download.cjs') as {
  downloadVerified: DownloadFn;
};
const { checksum, cacheDirectory, inside } = require('../../../packages/npm/lib/runtime.cjs') as {
  checksum: (file: string) => Promise<string>;
  cacheDirectory: (env: NodeJS.ProcessEnv, platform: string) => string;
  inside: (directory: string, relative: string) => string;
};

const { restartDenial } = require('./update-restart') as {
  restartDenial: (error: unknown) => { error: string; restartIssue?: unknown };
};

const CN_UPDATE_MIRRORS = [
  'https://ghfast.top/',
  'https://gh-proxy.com/',
  'https://mirror.ghproxy.com/',
];

const STALE_UPDATE_RE = /\.(?:exe|pkg|deb|AppImage|zip|part)$/i;

function selectInstaller(
  assets: UpdateAsset[],
  platform: string,
  arch: string,
  appImage = false,
  { preferMacZip = false }: { preferMacZip?: boolean } = {},
): SelectedAsset | null {
  const trySuffix = (suffix: string): SelectedAsset | null => {
    const label = platform === 'linux' && !appImage && arch === 'x64' ? 'amd64' : arch;
    const matching = assets.filter(
      (asset) =>
        asset.name.endsWith(suffix) &&
        (platform === 'win32'
          ? new RegExp('(?:Setup[- ]|' + arch + ')[^/]*\\.exe$', 'i').test(asset.name)
          : asset.name.includes(label)),
    );
    // Windows uses separate architecture assets; never choose the other architecture.
    const explicit = matching.filter((asset) => asset.name.includes(label));
    const selected = explicit.length
      ? explicit
      : matching.filter((asset) => !/arm64|x64|ia32/.test(asset.name));
    if (selected.length !== 1) return null;
    const asset = selected[0];
    if (
      !/^sha256:[a-f0-9]{64}$/.test((asset.digest || '') as string) ||
      !Number.isSafeInteger(asset.size) ||
      asset.size! <= 0
    ) {
      throw new Error('The official release does not provide a verified installer digest');
    }
    return {
      ...asset,
      sha256: asset.digest!.slice(7),
      url: asset.browser_download_url as string,
    };
  };

  if (platform === 'darwin' && preferMacZip) {
    const zipAsset = trySuffix('-mac.zip') || trySuffix('.zip');
    if (zipAsset) return zipAsset;
  }

  const suffix =
    platform === 'win32'
      ? '.exe'
      : platform === 'darwin'
        ? '.pkg'
        : appImage
          ? '.AppImage'
          : '.deb';
  const result = trySuffix(suffix);
  if (!result) throw new Error('No unambiguous installer exists for ' + platform + '-' + arch);
  return result;
}

function detectMacAppBundle(execPath: unknown): string {
  const normalized = String(execPath || '').replace(/\\/g, '/');
  const marker = '.app/Contents/MacOS/';
  const idx = normalized.indexOf(marker);
  if (idx < 0) return '';
  return normalized.slice(0, idx + 4);
}

class AppUpdates {
  app: ElectronAppLike;
  settings: () => UpdateSettings;
  publish: (channel: string, state: unknown) => void;
  busy: () => boolean;
  reserveRestart: () => () => void;
  json: JsonFn;
  download: DownloadFn;
  env: NodeJS.ProcessEnv;
  platform: string;
  arch: string;
  launch: LaunchFn;
  resolveRuntime: ResolveRuntimeFn;
  directory: string;
  state: UpdateState;
  operation?: Promise<unknown> | null;
  progressAt?: number;

  constructor({
    app,
    settings,
    publish,
    busy = () => false,
    reserveRestart = () => () => {},
    json = releases.json,
    download = downloadVerified,
    resolveRuntime,
    env = process.env,
    platform = process.platform,
    arch = process.arch,
    launch = spawn,
  }: AppUpdatesOptions) {
    this.app = app;
    this.settings = settings;
    this.publish = publish;
    this.busy = busy;
    this.reserveRestart = reserveRestart;
    this.json = json;
    this.download = download;
    this.env = env;
    this.platform = platform;
    this.arch = arch;
    this.launch = launch;
    this.resolveRuntime =
      resolveRuntime ||
      (
        require('../../../packages/npm/lib/updates.cjs') as {
          resolveRuntime: ResolveRuntimeFn;
        }
      ).resolveRuntime;
    this.directory = path.join(app.getPath('userData'), 'updates');
    this.state = { phase: 'idle' };
  }

  _resolveMirrors(): string[] {
    if (this.env.CIBYP_MIRRORS === 'off') return [];
    if (this.env.CIBYP_MIRRORS) {
      return this.env.CIBYP_MIRRORS.split(',')
        .map((value) => value.trim())
        .filter(Boolean);
    }
    const mirrorPref = this.settings()?.resources?.mirror;
    return mirrorPref === 'official' ? [] : CN_UPDATE_MIRRORS;
  }

  _canMacInPlaceZip(): boolean {
    if (this.platform !== 'darwin') return false;
    const bundle = detectMacAppBundle(process.execPath);
    if (!bundle) return false;
    try {
      fss.accessSync(path.dirname(bundle), fss.constants.W_OK);
      return true;
    } catch {
      return false;
    }
  }

  status() {
    const { file, runtime, ...publicState } = this.state;
    return {
      ...publicState,
      currentVersion: this.app.getVersion(),
      installation: this.installation(),
    };
  }

  installation() {
    const appPath = this.app.getAppPath?.() || '';
    const relative = appPath && path.relative(cacheDirectory(this.env, this.platform), appPath);
    const managed = !!relative && !relative.startsWith('..') && !path.isAbsolute(relative);
    return {
      source: managed ? 'launcher' : this.app.isPackaged === false ? 'development' : 'release',
      platform: this.platform,
      arch: this.arch,
      format: managed
        ? 'runtime'
        : this.platform === 'win32'
          ? 'exe'
          : this.platform === 'darwin'
            ? this._canMacInPlaceZip()
              ? 'zip'
              : 'pkg'
            : this.env.APPIMAGE
              ? 'AppImage'
              : 'deb',
    };
  }

  async cleanupStaleUpdates(keepFile = ''): Promise<void> {
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(this.directory, { withFileTypes: true });
    } catch {
      return;
    }
    const keepResolved = keepFile ? path.resolve(keepFile) : '';
    for (const entry of entries) {
      const full = path.join(this.directory, entry.name);
      if (keepResolved && path.resolve(full) === keepResolved) continue;
      if (entry.name === 'pending.json' && keepResolved) continue;
      const isStale =
        STALE_UPDATE_RE.test(entry.name) ||
        entry.name.startsWith('install-') ||
        entry.name.startsWith('relaunch-') ||
        entry.name === 'pending.tmp.json' ||
        (entry.name === 'pending.json' && !keepResolved);
      if (!isStale) continue;
      await fs.rm(full, { recursive: true, force: true }).catch(() => {});
    }
  }

  async startAutomatic() {
    const preferences = this.settings().updates || {};
    if (
      preferences.autoCheckEnabled === false ||
      preferences.autoDownload !== true ||
      this.busy() ||
      this.installation().source === 'development'
    )
      return this.status();
    return this.start();
  }

  change(value: Partial<UpdateState>) {
    this.state = { ...this.state, ...value };
    const state = this.status();
    this.publish('updates:state', state);
    return state;
  }

  async start() {
    if (this.installation().source === 'development')
      return this.change({
        phase: 'error',
        error: 'Development builds cannot install release updates',
      });
    if (this.operation) return this.status();
    if (['ready', 'installing'].includes(this.state.phase)) return this.change({});
    this.state = { phase: 'idle' };
    this.change({ phase: 'checking', error: '', downloaded: 0, total: 0 });
    this.operation = this.prepare()
      .catch((error) => this.change({ phase: 'error', error: error.message }))
      .finally(() => {
        this.operation = null;
      });
    // Downloads live in the shared owner, not in a long-running frontend RPC.
    return this.status();
  }

  async prepare() {
    await fs.mkdir(this.directory, { recursive: true });
    const channel = this.settings().updates?.channel === 'all' ? 'preview' : 'stable';
    const list = await this.json(
      'https://api.github.com/repos/' + releases.repo + '/releases?per_page=100',
      { limit: 4 * 1024 * 1024 },
    );
    if (!Array.isArray(list)) throw new Error('Invalid release list');
    const latest = (list as ReleaseInfo[])
      .filter(
        (r) =>
          !r.draft &&
          (channel === 'preview' || !r.prerelease) &&
          /^v\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(r.tag_name),
      )
      .sort((a, b) => compareVersions(b.tag_name, a.tag_name))[0];
    if (!latest) throw new Error('No published release exists on the selected channel');
    const version = latest.tag_name.slice(1);
    if (compareVersions(version, this.app.getVersion()) <= 0) {
      await this.cleanupStaleUpdates();
      return this.change({ phase: 'current', version });
    }
    this.change({ phase: 'downloading', version });
    const mirrors = this._resolveMirrors();
    // A verified npm-managed runtime is staged in the launcher's existing cache.
    const managed = this.installation().source === 'launcher';
    if (managed) {
      if (!latest.assets?.some((asset) => asset.name === 'cibyp-runtime.json'))
        throw new Error(
          'The new runtime is still being published; retry after the build completes',
        );
      const runtime = await this.resolveRuntime({
        force: true,
        channel,
        env: {
          ...this.env,
          ...(mirrors.length && !this.env.CIBYP_MIRRORS
            ? { CIBYP_MIRRORS: mirrors.join(',') }
            : {}),
        },
        platform: this.platform,
        arch: this.arch,
        discover: (options) => releases.discoverRelease({ ...options, version }),
        log: (message) => this.change({ detail: message }),
      });
      const { readState } = require('../../../packages/npm/lib/updates.cjs') as {
        readState: (options: {
          env: NodeJS.ProcessEnv;
          platform: string;
        }) => Promise<{ manifest?: { version?: string } }>;
      };
      const installed = await readState({ env: this.env, platform: this.platform });
      if (installed.manifest?.version !== version)
        throw new Error('The downloaded runtime does not match the requested version');
      this.change({ phase: 'ready', kind: 'launcher', runtime });
    } else {
      const asset = selectInstaller(
        latest.assets || [],
        this.platform,
        this.arch,
        !!this.env.APPIMAGE,
        { preferMacZip: this._canMacInPlaceZip() },
      );
      const url = new URL(asset!.url);
      if (
        url.protocol !== 'https:' ||
        url.hostname !== 'github.com' ||
        !url.pathname.startsWith('/' + releases.repo + '/releases/download/') ||
        url.username ||
        url.password
      )
        throw new Error('Unexpected installer download origin');
      await fs.mkdir(this.directory, { recursive: true });
      const file = inside(this.directory, asset!.name);
      await this.cleanupStaleUpdates(file);
      await this.download(asset!, file, {
        concurrency: 4,
        mirrors,
        onProgress: (p) => {
          if (!p.verified && Date.now() - (this.progressAt || 0) < 250) return;
          this.progressAt = Date.now();
          this.change({ downloaded: p.downloaded, total: p.total });
        },
      });
      if ((await fs.stat(file)).size !== asset!.size || (await checksum(file)) !== asset!.sha256)
        throw new Error('Installer SHA-256 verification failed');
      if (this.platform === 'linux') await fs.chmod(file, 0o755);
      this.change({ phase: 'ready', kind: 'installer', file, sha256: asset!.sha256, detail: '' });
    }
    const temporary = path.join(this.directory, 'pending.tmp.json');
    await fs.writeFile(temporary, JSON.stringify(this.state), {
      mode: 0o600,
    });
    await fs.rename(temporary, path.join(this.directory, 'pending.json'));
    return this.status();
  }

  async restore(): Promise<void> {
    try {
      const saved = JSON.parse(
        await fs.readFile(path.join(this.directory, 'pending.json'), 'utf8'),
      ) as UpdateState;
      if (saved.phase !== 'ready' || compareVersions(saved.version!, this.app.getVersion()) <= 0) {
        // Update already applied (or obsolete): reclaim disk space from old installer immediately.
        await this.cleanupStaleUpdates();
        return;
      }
      if (saved.kind === 'installer') {
        if (
          path.dirname(path.resolve(saved.file!)) !== path.resolve(this.directory) ||
          !/^[a-f0-9]{64}$/.test(saved.sha256 as string) ||
          (await checksum(saved.file!)) !== saved.sha256
        ) {
          await this.cleanupStaleUpdates();
          return;
        }
        await this.cleanupStaleUpdates(saved.file!);
      } else if (saved.kind === 'launcher') {
        const { usable } = require('../../../packages/npm/lib/runtime.cjs') as {
          usable: (directory: string, asset: RuntimeAsset) => Promise<boolean>;
        };
        const relation = path.relative(
          cacheDirectory(this.env, this.platform),
          saved.runtime?.directory || '',
        );
        if (
          !relation ||
          relation.startsWith('..') ||
          path.isAbsolute(relation) ||
          !saved.runtime ||
          !(await usable(saved.runtime!.directory, saved.runtime!.asset))
        ) {
          await this.cleanupStaleUpdates();
          return;
        }
      } else {
        await this.cleanupStaleUpdates();
        return;
      }
      this.state = saved;
    } catch {
      // No valid pending.json; clean up any leftover installer packages from completed updates.
      await this.cleanupStaleUpdates();
    }
  }

  async install() {
    if (this.state.phase !== 'ready') return { ok: false, error: 'Download an update first' };
    if (this.busy()) return { ok: false, error: 'Stop running tasks before restarting to install' };
    // Reserve installation before asynchronous verification or process creation.
    // Two frontends cannot launch two installers for the same pending update.
    this.change({ phase: 'installing', restartIssue: undefined, error: '' });
    let releaseRestart: (() => void) | undefined;
    const reserve = () => {
      if (this.busy()) throw Error('Stop running tasks before restarting to install');
      try {
        releaseRestart = this.reserveRestart();
      } catch (error) {
        const denial = restartDenial(error);
        throw Object.assign(Error(denial.error), { restartIssue: denial.restartIssue });
      }
    };
    const pendingPath = path.join(this.directory, 'pending.json');
    try {
      if (this.state.kind === 'installer') {
        if ((await checksum(this.state.file!)) !== this.state.sha256) {
          this.change({ phase: 'error', error: 'Installer checksum has changed; download again' });
          await fs.rm(pendingPath, { force: true });
          return { ok: false, error: this.state.error };
        }
        if (this.platform === 'linux' && this.env.APPIMAGE) {
          const target = path.resolve(this.env.APPIMAGE!);
          await fs.access(path.dirname(target), fss.constants.W_OK);
          const helper = path.join(this.directory, 'install-appimage.cjs');
          await fs.writeFile(
            helper,
            'const fs=require("node:fs/promises"),cp=require("node:child_process");const [pid,source,target,pending]=process.argv.slice(2);(async()=>{for(let n=0;n<240;n++){try{process.kill(Number(pid),0)}catch{await fs.copyFile(source,target+".cibyp-update");await fs.chmod(target+".cibyp-update",0o755);await fs.rename(target+".cibyp-update",target);await fs.rm(source,{force:true}).catch(()=>{});await fs.rm(pending,{force:true}).catch(()=>{});cp.spawn(target,[],{detached:true,stdio:"ignore"}).unref();return}await new Promise(r=>setTimeout(r,500))}throw new Error("App did not exit")})().catch(e=>{console.error(e.message);process.exitCode=1});',
          );
          reserve();
          const child = this.launch(
            process.execPath,
            [helper, String(process.pid), this.state.file!, target, pendingPath],
            { detached: true, stdio: 'ignore', env: { ...this.env, ELECTRON_RUN_AS_NODE: '1' } },
          );
          await new Promise<void>((resolve, reject) => {
            child.once('spawn', () => resolve());
            child.once('error', reject);
          });
          child.unref();
        } else if (this.platform === 'win32') {
          // VS Code-style silent Windows NSIS update: wait for current Electron PID to exit,
          // run NSIS installer silently (/S), remove the downloaded installer, and relaunch!
          const helper = path.join(this.directory, 'install-win.cjs');
          const appExe = this.app.getPath?.('exe') || process.execPath;
          await fs.writeFile(
            helper,
            [
              'const fs=require("node:fs/promises"),cp=require("node:child_process");',
              'const [pid,installer,appExe,pending]=process.argv.slice(2);',
              '(async()=>{',
              '  for(let n=0;n<240;n++){',
              '    try{process.kill(Number(pid),0)}catch{break}',
              '    await new Promise(r=>setTimeout(r,250));',
              '  }',
              '  const r=cp.spawnSync(installer,["/S"],{windowsHide:true,timeout:600000});',
              '  if(r.status===0){',
              '    await fs.rm(installer,{force:true}).catch(()=>{});',
              '    await fs.rm(pending,{force:true}).catch(()=>{});',
              '    const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;',
              '    cp.spawn(appExe,[],{detached:true,stdio:"ignore",env}).unref();',
              '  } else {',
              '    cp.spawn(installer,[],{detached:true,stdio:"ignore"}).unref();',
              '  }',
              '})().catch(()=>{});',
            ].join('\n'),
          );
          reserve();
          const child = this.launch(
            process.execPath,
            [helper, String(process.pid), this.state.file!, appExe, pendingPath],
            {
              detached: true,
              stdio: 'ignore',
              windowsHide: true,
              env: { ...this.env, ELECTRON_RUN_AS_NODE: '1' },
            },
          );
          await new Promise<void>((resolve, reject) => {
            child.once('spawn', () => resolve());
            child.once('error', reject);
          });
          child.unref();
        } else if (
          this.platform === 'darwin' &&
          this.state.file!.endsWith('.zip') &&
          this._canMacInPlaceZip()
        ) {
          // VS Code-style macOS in-place .app swap & relaunch via ditto
          const appBundle = detectMacAppBundle(process.execPath);
          const helper = path.join(this.directory, 'install-mac.cjs');
          await fs.writeFile(
            helper,
            [
              'const fs=require("node:fs/promises"),path=require("node:path"),cp=require("node:child_process");',
              'const [pid,zipFile,appBundle,pending]=process.argv.slice(2);',
              '(async()=>{',
              '  for(let n=0;n<240;n++){try{process.kill(Number(pid),0)}catch{break}await new Promise(r=>setTimeout(r,250))}',
              '  const stage=appBundle+".cibyp-update-"+process.pid;',
              '  const backup=appBundle+".cibyp-old-"+process.pid;',
              '  await fs.mkdir(stage,{recursive:true});',
              '  try{',
              '    const r=cp.spawnSync("/usr/bin/ditto",["-xk",zipFile,stage],{timeout:300000});',
              '    if(r.status!==0)throw new Error("ditto failed");',
              '    const entries=await fs.readdir(stage);',
              '    const found=entries.find(e=>e.endsWith(".app"));',
              '    if(!found)throw new Error("app bundle missing");',
              '    await fs.rename(appBundle,backup);',
              '    try{await fs.rename(path.join(stage,found),appBundle)}catch(e){await fs.rename(backup,appBundle).catch(()=>{});throw e}',
              '    await fs.rm(backup,{recursive:true,force:true}).catch(()=>{});',
              '    await fs.rm(zipFile,{force:true}).catch(()=>{});',
              '    await fs.rm(pending,{force:true}).catch(()=>{});',
              '    cp.spawn("/usr/bin/open",["-n",appBundle],{detached:true,stdio:"ignore"}).unref();',
              '  }finally{await fs.rm(stage,{recursive:true,force:true}).catch(()=>{})}',
              '})().catch(()=>{});',
            ].join('\n'),
          );
          reserve();
          const child = this.launch(
            process.execPath,
            [helper, String(process.pid), this.state.file!, appBundle, pendingPath],
            { detached: true, stdio: 'ignore', env: { ...this.env, ELECTRON_RUN_AS_NODE: '1' } },
          );
          await new Promise<void>((resolve, reject) => {
            child.once('spawn', () => resolve());
            child.once('error', reject);
          });
          child.unref();
        } else {
          const command =
            this.platform === 'darwin'
              ? '/usr/bin/open'
              : this.platform === 'linux'
                ? 'xdg-open'
                : this.state.file!;
          const args = this.platform === 'win32' ? [] : [this.state.file!];
          reserve();
          const child = this.launch(command, args, {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          });
          await new Promise<void>((resolve, reject) => {
            // Desktop openers can start successfully yet reject the file. Keep
            // the owner alive when the OS cannot open its package installer.
            if (this.platform === 'win32') child.once('spawn', () => resolve());
            else
              child.once('exit', (code) =>
                code === 0
                  ? resolve()
                  : reject(new Error('The system installer could not be opened (' + code + ')')),
              );
            child.once('error', reject);
          });
          child.unref();
        }
      } else {
        // npm-managed launcher update: wait for current PID exit, relaunch new verified runtime,
        // and clean up old cached runtime directories automatically!
        const { usable } = require('../../../packages/npm/lib/runtime.cjs') as {
          usable: (directory: string, asset: RuntimeAsset) => Promise<boolean>;
        };
        if (!(await usable(this.state.runtime!.directory, this.state.runtime!.asset)))
          throw new Error('The staged runtime is incomplete; download again');
        const newNode = inside(this.state.runtime!.directory, this.state.runtime!.asset.node);
        const newEntry = inside(this.state.runtime!.directory, this.state.runtime!.asset.entry);
        const cacheBase = cacheDirectory(this.env, this.platform);
        const keepName = path.basename(this.state.runtime!.directory);
        const helper = path.join(this.directory, 'relaunch-runtime.cjs');
        await fs.writeFile(
          helper,
          [
            'const fs=require("node:fs/promises"),path=require("node:path"),cp=require("node:child_process");',
            'const [pid,newNode,newEntry,cacheBase,keepName,pending]=process.argv.slice(2);',
            '(async()=>{',
            '  for(let n=0;n<240;n++){try{process.kill(Number(pid),0)}catch{break}await new Promise(r=>setTimeout(r,250))}',
            '  await fs.rm(pending,{force:true}).catch(()=>{});',
            '  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;',
            '  cp.spawn(newNode,[newEntry,"gui"],{detached:true,stdio:"ignore",env}).unref();',
            '  try{',
            '    const entries=await fs.readdir(cacheBase);',
            '    const re=/^\\d+\\.\\d+\\.\\d+(?:-[\\w.-]+)?-(?:win32|darwin|linux)-(?:x64|arm64)-[a-f0-9]{12}/;',
            '    for(const name of entries){',
            '      if(name===keepName||name.endsWith(".lock"))continue;',
            '      if(re.test(name)||name.includes(".archive-")||name.includes(".staging-")||name.endsWith(".tar.gz")||name.endsWith(".part")){',
            '        await fs.rm(path.join(cacheBase,name),{recursive:true,force:true}).catch(()=>{});',
            '      }',
            '    }',
            '  }catch{}',
            '})().catch(()=>{});',
          ].join('\n'),
        );
        reserve();
        const child = this.launch(
          process.execPath,
          [helper, String(process.pid), newNode, newEntry, cacheBase, keepName, pendingPath],
          {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            env: { ...this.env, ELECTRON_RUN_AS_NODE: '1' },
          },
        );
        await new Promise<void>((resolve, reject) => {
          child.once('spawn', () => resolve());
          child.once('error', reject);
        });
        child.unref();
      }
      // Give all frontends time to show the restart notice before owner shutdown.
      setTimeout(() => this.app.quit(), 500).unref();
      return { ok: true, kind: this.state.kind };
    } catch (error) {
      releaseRestart?.();
      const failure = error as Error & { restartIssue?: unknown };
      const result = {
        error: failure.message,
        ...(failure.restartIssue ? { restartIssue: failure.restartIssue } : {}),
      };
      this.change({ phase: 'ready', ...result });
      return { ok: false, ...result };
    }
  }
}
export { AppUpdates, selectInstaller };
