/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const fs: typeof import('node:fs') = require('node:fs');
const os: typeof import('node:os') = require('node:os');
const path: typeof import('node:path') = require('node:path');
const { once } = require('node:events') as {
  once: typeof import('node:events').once;
};
const { spawnSync, spawn } = require('node:child_process') as {
  spawnSync: typeof import('node:child_process').spawnSync;
  spawn: typeof import('node:child_process').spawn;
};
const { shellQuote } = require('../../vm/vm-paths') as {
  shellQuote: (value: unknown) => string;
};

const DEFAULT_LEAN4_VERSION = 'v4.19.0';

const MIRROR_PREFIXES: Record<string, string> = {
  official: '',
  cn: 'https://gh-proxy.com/',
  cn2: 'https://ghfast.top/',
  cn3: 'https://mirror.ghproxy.com/',
};

interface DownloadUrlInfo {
  tag: string;
  asset: string;
  url: string;
  upstream: string;
}

interface ProbeOptions {
  timeoutMs?: number;
  retries?: number;
}

interface ProbeDetail {
  ok: false;
  status?: number | null;
  signal?: NodeJS.Signals | null;
  errorCode?: string | number | null;
  errorMessage?: string | null;
  stderr?: string;
}

interface ProbeSuccess {
  ok: true;
  version: string;
}

interface ProbeFailure extends ProbeDetail {
  reason: string;
}

type ProbeResult = ProbeSuccess | ProbeFailure;

interface InstalledToolchain {
  available: true;
  source: string;
  leanBin: string;
  lakeBin: string | null;
  binDir: string;
  version: string;
}

interface MissingToolchain {
  available: false;
  source: string;
  leanBin: null;
  lakeBin: null;
  binDir: null;
  version: null;
}

type HostToolchain = InstalledToolchain | MissingToolchain;

interface VmExecResult {
  ok?: unknown;
  code?: number | null;
  stdout?: string;
  stderr?: string;
}

interface VmInstanceLike {
  state?: string;
  exec(command: string, options?: { timeoutMs?: number }): Promise<VmExecResult>;
}

interface VmServiceLike {
  instance?: VmInstanceLike | null;
  start(): Promise<unknown>;
}

interface VmToolchainAvailable {
  available: true;
  vmReady: boolean;
  source: string;
  leanBin: string;
  lakeBin: string;
  binDir: string;
  version: string;
}

interface VmToolchainMissing {
  available: false;
  vmReady: boolean;
  reason?: string;
  source: string;
  leanBin: null;
  lakeBin: null;
  version: null;
}

type VmToolchain = VmToolchainAvailable | VmToolchainMissing;

interface ProgressInfo {
  stage: string;
  downloaded?: number;
  total?: number;
  percent: number;
  version?: string | null;
  url?: string;
  mirror?: string;
}

type ProgressHandler = (info: ProgressInfo) => void;

interface DownloadOptions {
  signal?: AbortSignal;
  onProgress?: ProgressHandler;
}

interface InstallHostOptions {
  userDataPath?: string;
  version?: string;
  mirror?: string;
  signal?: AbortSignal;
  onProgress?: ProgressHandler;
}

interface InstallVmOptions {
  vmService?: VmServiceLike | null;
  version?: string;
  mirror?: string;
  onProgress?: ProgressHandler;
}

function releaseAssetName(
  version: string,
  platform: string = process.platform,
  arch: string = process.arch,
): string {
  const cleanVer = String(version || DEFAULT_LEAN4_VERSION).replace(/^v/i, '');
  if (platform === 'win32') {
    return `lean-${cleanVer}-windows.zip`;
  }
  if (platform === 'darwin') {
    return arch === 'arm64'
      ? `lean-${cleanVer}-darwin_aarch64.tar.zst`
      : `lean-${cleanVer}-darwin.tar.zst`;
  }
  return arch === 'arm64'
    ? `lean-${cleanVer}-linux_aarch64.tar.zst`
    : `lean-${cleanVer}-linux.tar.zst`;
}

function buildDownloadUrl(
  version: string,
  platform?: string,
  arch?: string,
  mirror = 'official',
): DownloadUrlInfo {
  const tag = String(version || DEFAULT_LEAN4_VERSION).startsWith('v')
    ? String(version || DEFAULT_LEAN4_VERSION)
    : `v${version}`;
  const asset = releaseAssetName(tag, platform, arch);
  const upstream = `https://github.com/leanprover/lean4/releases/download/${tag}/${asset}`;
  const prefix = MIRROR_PREFIXES[mirror] || '';
  return { tag, asset, url: prefix ? prefix + upstream : upstream, upstream };
}

function buildMirrorChain(mirror = 'official'): string[] {
  if (!mirror || mirror === 'official') return ['official'];
  return [...new Set([mirror, 'cn', 'cn2', 'official'])];
}

function managedToolchainDir(userDataPath: string): string {
  return path.join(userDataPath, 'lean4', 'toolchain');
}

function probeBinaryVersionDetailed(
  binPath: string,
  { timeoutMs = 10000, retries = 0 }: ProbeOptions = {},
): ProbeResult {
  if (!binPath) return { ok: false, reason: 'empty binary path' };
  if (!fs.existsSync(binPath)) return { ok: false, reason: `binary not found at ${binPath}` };
  const binDir = path.dirname(binPath);
  const env = {
    ...process.env,
    PATH: `${binDir}${path.delimiter}${process.env.PATH || ''}`,
  };
  let lastDetail: ProbeDetail | null = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const r = spawnSync(binPath, ['--version'], {
        cwd: binDir,
        env,
        encoding: 'utf8',
        timeout: timeoutMs,
        windowsHide: true,
      });
      const out = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
      if (r.status === 0 && out) {
        return { ok: true, version: out.split(/\r?\n/)[0].trim() };
      }
      lastDetail = {
        ok: false,
        status: r.status,
        signal: r.signal,
        errorCode: (r.error as NodeJS.ErrnoException | undefined)?.code || null,
        errorMessage: r.error?.message || null,
        stderr: String(r.stderr || r.stdout || '')
          .trim()
          .slice(0, 300),
      };
      // Retry on cold-start timeout (e.g. Windows Defender first-scan of libleanshared.dll)
      if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT' && attempt < retries)
        continue;
      break;
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      lastDetail = { ok: false, errorCode: e.code || null, errorMessage: e.message };
      break;
    }
  }
  const parts: string[] = [];
  if (lastDetail?.errorCode) parts.push(`code=${lastDetail.errorCode}`);
  if (lastDetail?.status !== undefined && lastDetail?.status !== null)
    parts.push(`exit=${lastDetail.status}`);
  if (lastDetail?.signal) parts.push(`signal=${lastDetail.signal}`);
  if (lastDetail?.stderr) parts.push(`output="${lastDetail.stderr}"`);
  else if (lastDetail?.errorMessage) parts.push(lastDetail.errorMessage);
  return {
    ...(lastDetail as ProbeDetail),
    ok: false,
    reason: parts.join(', ') || 'unknown execution failure',
  };
}

function probeBinaryVersion(binPath: string, opts?: ProbeOptions): string | null {
  const res = probeBinaryVersionDetailed(binPath, opts);
  return res.ok ? res.version : null;
}

function findToolchainRoot(rootDir: string, maxDepth = 3): string | null {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const binRel = path.join('bin', `lean${ext}`);
  const queue = [{ dir: rootDir, depth: 0 }];
  while (queue.length > 0) {
    const { dir, depth } = queue.shift()!;
    if (fs.existsSync(path.join(dir, binRel))) return dir;
    if (depth >= maxDepth) continue;
    let entries: import('node:fs').Dirent[] = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('.')) {
        queue.push({ dir: path.join(dir, e.name), depth: depth + 1 });
      }
    }
  }
  return null;
}

interface HostDetectOptions {
  userDataPath?: string;
  customPath?: string;
  timeoutMs?: number;
}

function detectHostToolchain({
  userDataPath = '',
  customPath = '',
  timeoutMs = 10000,
}: HostDetectOptions = {}): HostToolchain {
  const ext = process.platform === 'win32' ? '.exe' : '';
  const candidates: Array<{ source: string; path: string }> = [];
  if (customPath) candidates.push({ source: 'custom', path: customPath });
  if ((process as NodeJS.Process & { resourcesPath?: string }).resourcesPath) {
    candidates.push({
      source: 'bundled',
      path: path.join(
        (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath as string,
        'lean4',
        'bin',
        `lean${ext}`,
      ),
    });
  }
  if (userDataPath) {
    const managedDir = managedToolchainDir(userDataPath);
    const direct = path.join(managedDir, 'bin', `lean${ext}`);
    candidates.push({ source: 'managed', path: direct });
    if (!fs.existsSync(direct) && fs.existsSync(managedDir)) {
      const nestedRoot = findToolchainRoot(managedDir, 2);
      if (nestedRoot) {
        candidates.push({ source: 'managed', path: path.join(nestedRoot, 'bin', `lean${ext}`) });
      }
    }
  }
  candidates.push({
    source: 'elan',
    path: path.join(os.homedir(), '.elan', 'bin', `lean${ext}`),
  });

  // Also check PATH
  try {
    const finder = process.platform === 'win32' ? 'where' : 'which';
    const found = spawnSync(finder, ['lean'], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });
    if (found.status === 0 && found.stdout) {
      const first = found.stdout.trim().split(/\r?\n/)[0].trim();
      if (first) candidates.push({ source: 'system', path: first });
    }
  } catch {
    /* ignore */
  }

  for (const c of candidates) {
    if (!c.path || !fs.existsSync(c.path)) continue;
    const version = probeBinaryVersion(c.path, { timeoutMs });
    if (version) {
      const binDir = path.dirname(c.path);
      const lakeCandidate = path.join(binDir, `lake${ext}`);
      return {
        available: true,
        source: c.source,
        leanBin: c.path,
        lakeBin: fs.existsSync(lakeCandidate) ? lakeCandidate : null,
        binDir,
        version,
      };
    }
  }
  return {
    available: false,
    source: 'none',
    leanBin: null,
    lakeBin: null,
    binDir: null,
    version: null,
  };
}

async function detectVmToolchain(
  vmService: VmServiceLike | null | undefined,
): Promise<VmToolchain> {
  if (!vmService || !vmService.instance || vmService.instance.state !== 'ready') {
    return {
      available: false,
      vmReady: false,
      reason: 'vm-not-ready',
      source: 'none',
      leanBin: null,
      lakeBin: null,
      version: null,
    };
  }
  try {
    const probe = await vmService.instance.exec(
      'for b in /opt/cibyp-lean4/bin/lean "$HOME/.elan/bin/lean" "$(command -v lean 2>/dev/null)"; do ' +
        'if [ -n "$b" ] && [ -x "$b" ]; then echo "BIN:$b"; "$b" --version | head -n 1; break; fi; done',
      { timeoutMs: 8000 },
    );
    const lines = String(probe.stdout || '')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
    const binLine = lines.find((l) => l.startsWith('BIN:'));
    if (binLine) {
      const leanBin = binLine.slice(4).trim();
      const version = lines.find((l) => !l.startsWith('BIN:')) || 'Lean 4';
      const binDir = path.posix.dirname(leanBin);
      const source = leanBin.startsWith('/opt/cibyp-lean4')
        ? 'managed-vm'
        : leanBin.includes('.elan')
          ? 'elan-vm'
          : 'system-vm';
      return {
        available: true,
        vmReady: true,
        source,
        leanBin,
        lakeBin: `${binDir}/lake`,
        binDir,
        version,
      };
    }
  } catch {
    /* ignore */
  }
  return {
    available: false,
    vmReady: true,
    source: 'none',
    leanBin: null,
    lakeBin: null,
    version: null,
  };
}

function runCommandAsync(
  cmd: string,
  args: string[],
  opts: import('node:child_process').SpawnOptions = {},
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...opts,
    });
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', reject);
    child.on('close', (code: number | null) => {
      if (code === 0) resolve();
      else reject(new Error(`${cmd} exited with code ${code}: ${stderr.slice(-500)}`));
    });
  });
}

function validateArchiveHeader(filePath: string): void {
  if (!fs.existsSync(filePath)) throw new Error('Downloaded archive file is missing');
  const st = fs.statSync(filePath);
  if (st.size < 1024) {
    throw new Error(`Downloaded archive is unexpectedly small (${st.size} bytes)`);
  }
  const fd = fs.openSync(filePath, 'r');
  const head = Buffer.alloc(16);
  try {
    fs.readSync(fd, head, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  const textHead = head.toString('utf8').trim().toLowerCase();
  if (textHead.startsWith('<!doc') || textHead.startsWith('<html') || textHead.startsWith('{')) {
    throw new Error('Download mirror returned an error page instead of the Lean 4 archive');
  }
  if (filePath.endsWith('.zip')) {
    if (!(head[0] === 0x50 && head[1] === 0x4b && head[2] === 0x03 && head[3] === 0x04)) {
      throw new Error(
        'Downloaded .zip archive has invalid header (corrupt or incomplete download)',
      );
    }
  } else if (filePath.endsWith('.tar.zst')) {
    if (!(head[0] === 0x28 && head[1] === 0xb5 && head[2] === 0x2f && head[3] === 0xfd)) {
      throw new Error('Downloaded .tar.zst archive has invalid zstd header');
    }
  }
}

function replaceDirectorySafe(srcDir: string, destDir: string): void {
  const backupDir = `${destDir}.old-${Date.now()}`;
  const hadDest = fs.existsSync(destDir);
  fs.mkdirSync(path.dirname(destDir), { recursive: true });
  if (hadDest) {
    fs.rmSync(backupDir, { recursive: true, force: true });
    fs.renameSync(destDir, backupDir);
  }
  try {
    try {
      fs.renameSync(srcDir, destDir);
    } catch (err) {
      if (
        (err as NodeJS.ErrnoException).code === 'EXDEV' ||
        (err as NodeJS.ErrnoException).code === 'EPERM' ||
        (err as NodeJS.ErrnoException).code === 'EACCES'
      ) {
        fs.cpSync(srcDir, destDir, { recursive: true, force: true });
      } else {
        throw err;
      }
    }
    if (hadDest) {
      try {
        fs.rmSync(backupDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      } catch {
        /* ignore leftover backup */
      }
    }
  } catch (err) {
    if (hadDest && !fs.existsSync(destDir) && fs.existsSync(backupDir)) {
      try {
        fs.renameSync(backupDir, destDir);
      } catch {
        /* ignore */
      }
    }
    throw err;
  }
}

async function extractArchiveHost(archivePath: string, destDir: string): Promise<void> {
  validateArchiveHeader(archivePath);
  const stageDir = destDir + '.staging-' + Date.now();
  fs.mkdirSync(stageDir, { recursive: true });
  try {
    if (archivePath.endsWith('.zip')) {
      if (process.platform === 'win32') {
        // Windows 10/11 ships native bsdtar (tar.exe): 5-10x faster than Expand-Archive,
        // long-path safe, and strictly returns non-zero on corrupt archives.
        let extractedWithTar = false;
        try {
          await runCommandAsync('tar.exe', ['-xf', archivePath, '-C', stageDir]);
          extractedWithTar = true;
        } catch {
          /* fall back to PowerShell with strict terminating error mode */
        }
        if (!extractedWithTar) {
          fs.rmSync(stageDir, { recursive: true, force: true });
          fs.mkdirSync(stageDir, { recursive: true });
          const psCmd =
            `$ErrorActionPreference = 'Stop'; ` +
            `Expand-Archive -LiteralPath '${archivePath.replace(/'/g, "''")}' -DestinationPath '${stageDir.replace(/'/g, "''")}' -Force`;
          await runCommandAsync('powershell.exe', [
            '-NoProfile',
            '-NonInteractive',
            '-Command',
            psCmd,
          ]);
        }
      } else {
        await runCommandAsync('unzip', ['-q', '-o', archivePath, '-d', stageDir]);
      }
    } else if (archivePath.endsWith('.tar.zst')) {
      await runCommandAsync('tar', ['--zstd', '-xf', archivePath, '-C', stageDir]);
    } else {
      await runCommandAsync('tar', ['-xf', archivePath, '-C', stageDir]);
    }

    const rootContent = findToolchainRoot(stageDir, 3);
    if (!rootContent) {
      const top = fs.readdirSync(stageDir).slice(0, 10).join(', ') || '(empty)';
      throw new Error(`Archive extracted without bin/lean executable (entries: ${top})`);
    }
    if (process.platform !== 'win32') {
      const binDir = path.join(rootContent, 'bin');
      for (const name of fs.readdirSync(binDir)) {
        try {
          fs.chmodSync(path.join(binDir, name), 0o755);
        } catch {
          /* ignore */
        }
      }
    }
    replaceDirectorySafe(rootContent, destDir);
  } finally {
    try {
      fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 80 });
    } catch {
      /* ignore */
    }
  }
}

async function downloadFileStream(
  url: string,
  outFile: string,
  { signal, onProgress }: DownloadOptions = {},
): Promise<void> {
  const resp = await fetch(url, { redirect: 'follow', signal });
  if (!resp.ok || !resp.body) throw new Error(`Download failed: HTTP ${resp.status}`);
  const contentType = String(resp.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html')) {
    throw new Error('Download mirror returned HTML instead of binary archive');
  }
  const total = Number(resp.headers.get('content-length')) || 0;
  let downloaded = 0;
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  const ws = fs.createWriteStream(outFile);
  const reader = resp.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      downloaded += value.byteLength;
      if (!ws.write(Buffer.from(value))) {
        await once(ws, 'drain');
      }
      onProgress?.({
        stage: 'downloading',
        downloaded,
        total,
        percent: total ? Math.min(94, Math.round((downloaded / total) * 94)) : 0,
      });
    }
    await new Promise<void>((res, rej) => ws.end((err?: Error | null) => (err ? rej(err) : res())));
    if (total > 0 && downloaded < total) {
      throw new Error(`Incomplete download (${downloaded}/${total} bytes)`);
    }
    validateArchiveHeader(outFile);
  } catch (err) {
    ws.destroy();
    fs.rmSync(outFile, { force: true });
    throw err;
  }
}

async function installHostToolchain({
  userDataPath,
  version = DEFAULT_LEAN4_VERSION,
  mirror = 'official',
  signal,
  onProgress,
}: InstallHostOptions = {}): Promise<InstalledToolchain> {
  const cacheDir = path.join(userDataPath as string, 'lean4', 'cache');
  const destDir = managedToolchainDir(userDataPath as string);
  const mirrors = buildMirrorChain(mirror);
  let archivePath: string | null = null;
  let lastDownloadErr: unknown = null;
  let resolvedTag = version;

  for (const m of mirrors) {
    if (signal?.aborted) throw new Error('Installation canceled');
    const { tag, asset, url } = buildDownloadUrl(version, process.platform, process.arch, m);
    resolvedTag = tag;
    archivePath = path.join(cacheDir, asset);
    onProgress?.({ stage: 'downloading', version: tag, url, mirror: m, percent: 0 });
    try {
      await downloadFileStream(url, archivePath, { signal, onProgress });
      lastDownloadErr = null;
      break;
    } catch (err) {
      lastDownloadErr = err;
      if (signal?.aborted) throw err;
    }
  }
  if (lastDownloadErr || !archivePath) {
    throw lastDownloadErr || new Error('Failed to download Lean 4 archive');
  }

  onProgress?.({ stage: 'extracting', version: resolvedTag, percent: 95 });
  await extractArchiveHost(archivePath, destDir);

  const ext = process.platform === 'win32' ? '.exe' : '';
  const leanBin = path.join(destDir, 'bin', `lean${ext}`);
  const probe = probeBinaryVersionDetailed(leanBin, { timeoutMs: 25000, retries: 1 });
  if (!probe.ok) {
    throw new Error(
      `Lean 4 extracted to ${destDir} but binary verification failed (${probe.reason})`,
    );
  }

  fs.rmSync(archivePath, { force: true });
  const binDir = path.dirname(leanBin);
  const lakeCandidate = path.join(binDir, `lake${ext}`);
  const detected: InstalledToolchain = {
    available: true,
    source: 'managed',
    leanBin,
    lakeBin: fs.existsSync(lakeCandidate) ? lakeCandidate : null,
    binDir,
    version: probe.version,
  };
  onProgress?.({ stage: 'ready', version: detected.version, percent: 100 });
  return detected;
}

async function installVmToolchain({
  vmService,
  version = DEFAULT_LEAN4_VERSION,
  mirror = 'official',
  onProgress,
}: InstallVmOptions = {}): Promise<VmToolchain> {
  if (!vmService) throw new Error('Virtual machine service unavailable');
  if (!vmService.instance || vmService.instance.state !== 'ready') {
    await vmService.start();
  }
  const archProbe = await vmService.instance!.exec('uname -m', { timeoutMs: 8000 });
  const guestArch = /aarch64|arm64/i.test(archProbe.stdout || '') ? 'arm64' : 'x64';
  const mirrors = buildMirrorChain(mirror);
  const urls = mirrors.map((m) => buildDownloadUrl(version, 'linux', guestArch, m));
  const { tag, asset } = urls[0];
  onProgress?.({ stage: 'downloading-vm', version: tag, url: urls[0].url, percent: 15 });

  const downloadLoop = urls
    .map((u) => `curl -fL --retry 2 --connect-timeout 15 -o "$TMPD/${asset}" ${shellQuote(u.url)}`)
    .join(' || ');

  const script = [
    'set -euo pipefail',
    'TMPD=$(mktemp -d /tmp/cibyp-lean4-install.XXXXXX)',
    'trap "rm -rf $TMPD" EXIT',
    `(${downloadLoop})`,
    'if ! command -v zstd >/dev/null 2>&1; then sudo apt-get update -qq && sudo apt-get install -y -qq zstd; fi',
    `tar --zstd -xf "$TMPD/${asset}" -C "$TMPD"`,
    'LEAN_BIN=$(find "$TMPD" -maxdepth 4 -type f -path "*/bin/lean" | head -n 1)',
    'if [ -z "$LEAN_BIN" ]; then echo "bin/lean not found in extracted archive" >&2; exit 1; fi',
    'SRC=$(dirname "$(dirname "$LEAN_BIN")")',
    'chmod +x "$SRC/bin/"*',
    'sudo rm -rf /opt/cibyp-lean4 && sudo mv "$SRC" /opt/cibyp-lean4',
    '/opt/cibyp-lean4/bin/lean --version',
  ].join('\n');

  onProgress?.({ stage: 'installing-vm', version: tag, percent: 60 });
  const res = await vmService.instance!.exec(`bash -c ${shellQuote(script)}`, {
    timeoutMs: 300000,
  });
  if (!res.ok) {
    throw new Error(`VM Lean 4 install failed: ${(res.stderr || res.stdout || '').slice(-400)}`);
  }
  const detected = await detectVmToolchain(vmService);
  onProgress?.({ stage: 'ready', version: detected.version, percent: 100 });
  return detected;
}

export = {
  DEFAULT_LEAN4_VERSION,
  releaseAssetName,
  buildDownloadUrl,
  buildMirrorChain,
  managedToolchainDir,
  probeBinaryVersion,
  probeBinaryVersionDetailed,
  findToolchainRoot,
  validateArchiveHeader,
  extractArchiveHost,
  detectHostToolchain,
  detectVmToolchain,
  installHostToolchain,
  installVmToolchain,
};
