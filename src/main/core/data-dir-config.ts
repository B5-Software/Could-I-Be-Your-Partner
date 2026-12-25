/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

import type { Stats } from 'node:fs';

const fs = require('node:fs') as typeof import('node:fs');
const os = require('node:os') as typeof import('node:os');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const { pathToFileURL, fileURLToPath } = require('node:url') as typeof import('node:url');

const POINTER_FILENAME = '.cibyp-data-dir.json';

interface PendingMigration {
  from?: string;
  to?: string;
  removeSource?: boolean;
  requestedAt?: number;
}
interface MigrationRecord {
  ok: boolean;
  from?: string;
  to?: string;
  bytesCopied?: number;
  filesCopied?: number;
  error?: unknown;
  completedAt: number;
}
interface DataDirConfig {
  userDataDir?: string;
  pendingMigration?: PendingMigration;
  lastMigration?: MigrationRecord;
  [key: string]: unknown;
}
interface CopyStats {
  bytes: number;
  files: number;
}
type ValidateMoveResult = { ok: true; from: string; to: string } | { ok: false; error: string };
interface PickEffectiveDefaultDirOptions {
  defaultDir?: string;
  fallbackDirs?: string[];
}
interface EffectiveDefaultDirResult {
  effectiveDefaultDir: string;
  candidates: string[];
}
interface ResolveAndMigrateOptions {
  defaultDir?: string;
  fallbackDirs?: string[];
  env?: Record<string, string | undefined>;
}
interface ResolvedUserData {
  userDataDir: string;
  defaultDir: string;
  candidateDefaultDirs: string[];
  source: 'env' | 'custom' | 'default';
  config: DataDirConfig;
}
interface StageMigrationOptions {
  defaultDir: string;
  fromDir: string;
  targetDir?: unknown;
  removeSource?: boolean;
}
interface DefaultAppDataBaseOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  home?: string;
}

// Transient lock/cache entries skipped during full userData relocation
const SKIP_MIGRATION_NAMES = new Set<string>([
  POINTER_FILENAME,
  'SingletonLock',
  'SingletonCookie',
  'SingletonSocket',
  'lockfile',
  'LOCK',
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GrShaderCache',
  'GraphiteDawnCache',
  'ShaderCache',
]);

function pointerPath(defaultDir: string): string {
  return path.join(path.resolve(defaultDir), POINTER_FILENAME);
}

function readDataDirConfig(defaultDir: string): DataDirConfig {
  const file = pointerPath(defaultDir);
  try {
    if (!fs.existsSync(file)) return {};
    const st = fs.lstatSync(file);
    if (!st.isFile()) return {};
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDataDirConfig<T extends object>(defaultDir: string, nextConfig: T): T {
  const dir = path.resolve(defaultDir);
  fs.mkdirSync(dir, { recursive: true });
  const file = pointerPath(dir);
  const tmp = path.join(dir, `.${POINTER_FILENAME}.${crypto.randomUUID()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(nextConfig, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  return nextConfig;
}

function isSameOrInside(parent: string, child: string): boolean {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function hasSymlinkInChain(targetPath: string): boolean {
  let current = path.resolve(targetPath);
  const seen = new Set<string>();
  while (!seen.has(current)) {
    seen.add(current);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) return true;
    } catch {
      // Non-existent leaf is fine; keep walking up to check ancestors
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return false;
}

function validateMoveTarget({
  fromDir,
  targetDir,
}: {
  fromDir: string;
  targetDir?: unknown;
}): ValidateMoveResult {
  const raw = String(targetDir || '').trim();
  if (!raw || !path.isAbsolute(raw)) {
    return { ok: false, error: '目标目录必须是绝对路径' };
  }
  const from = path.resolve(fromDir);
  const to = path.resolve(raw);
  if (from.toLowerCase() === to.toLowerCase() && process.platform === 'win32') {
    return { ok: false, error: '目标目录与当前数据目录相同' };
  }
  if (from === to) {
    return { ok: false, error: '目标目录与当前数据目录相同' };
  }
  if (isSameOrInside(from, to) || isSameOrInside(to, from)) {
    return { ok: false, error: '目标目录不能与当前数据目录互相包含' };
  }
  if (hasSymlinkInChain(to)) {
    return { ok: false, error: '目标路径不能包含符号链接（钱包与量化账本禁止符号链接）' };
  }
  if (fs.existsSync(to)) {
    const st = fs.lstatSync(to);
    if (!st.isDirectory()) return { ok: false, error: '目标路径已存在且不是目录' };
    const entries = fs
      .readdirSync(to)
      .filter((n) => n !== POINTER_FILENAME && n !== '.DS_Store' && n !== 'Thumbs.db');
    if (entries.length > 0) {
      return { ok: false, error: '目标目录必须为空目录或尚未创建的目录，以免覆盖现有文件' };
    }
  }
  return { ok: true, from, to };
}

function copyTreeSafe(
  srcDir: string,
  dstDir: string,
  stats: CopyStats = { bytes: 0, files: 0 },
): CopyStats {
  fs.mkdirSync(dstDir, { recursive: true });
  let entries: Array<{ name: string }> = [];
  try {
    entries = fs.readdirSync(srcDir, { withFileTypes: true });
  } catch {
    return stats;
  }
  for (const entry of entries) {
    if (SKIP_MIGRATION_NAMES.has(entry.name)) continue;
    if (entry.name.endsWith('.lock') || entry.name.endsWith('.tmp')) continue;
    const src = path.join(srcDir, entry.name);
    const dst = path.join(dstDir, entry.name);
    let st: Stats;
    try {
      st = fs.lstatSync(src);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue; // never propagate symlinks
    if (st.isDirectory()) {
      copyTreeSafe(src, dst, stats);
    } else if (st.isFile()) {
      try {
        fs.copyFileSync(src, dst);
        stats.files += 1;
        stats.bytes += st.size;
      } catch {
        /* Skip transient unreadable files; critical integrity check below verifies required files */
      }
    }
  }
  return stats;
}

function replacePathPrefix(value: unknown, fromDir: string, toDir: string): unknown {
  if (typeof value !== 'string' || !value) return value;
  const fromNorm = path.resolve(fromDir);
  const toNorm = path.resolve(toDir);
  if (isSameOrInside(fromNorm, value)) {
    const rel = path.relative(fromNorm, path.resolve(value));
    return path.join(toNorm, rel);
  }
  return value;
}

function rewriteFileUrlPrefix(urlStr: unknown, fromDir: string, toDir: string): unknown {
  if (typeof urlStr !== 'string' || !urlStr.startsWith('file:')) return urlStr;
  try {
    const p = fileURLToPath(urlStr);
    if (isSameOrInside(fromDir, p)) {
      const rel = path.relative(path.resolve(fromDir), path.resolve(p));
      return pathToFileURL(path.join(path.resolve(toDir), rel)).href;
    }
  } catch {
    /* ignore */
  }
  return urlStr;
}

function rewriteEmbeddedPaths(fromDir: string, toDir: string): void {
  // 1. data/settings.json (avatars, logging.dir, voiceModelDir, vm.assetsDir)
  const settingsFile = path.join(toDir, 'data', 'settings.json');
  if (fs.existsSync(settingsFile)) {
    try {
      const s = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      let changed = false;
      for (const section of ['aiPersona', 'userProfile', 'babe']) {
        if (s?.[section]?.avatar) {
          const next = replacePathPrefix(s[section].avatar, fromDir, toDir);
          if (next !== s[section].avatar) {
            s[section].avatar = next;
            changed = true;
          }
        }
      }
      if (s?.logging?.dir) {
        const next = replacePathPrefix(s.logging.dir, fromDir, toDir);
        if (next !== s.logging.dir) {
          s.logging.dir = next;
          changed = true;
        }
      }
      if (s?.resources?.voiceModelDir) {
        const next = replacePathPrefix(s.resources.voiceModelDir, fromDir, toDir);
        if (next !== s.resources.voiceModelDir) {
          s.resources.voiceModelDir = next;
          changed = true;
        }
      }
      if (s?.runtime?.vm?.assetsDir) {
        const next = replacePathPrefix(s.runtime.vm.assetsDir, fromDir, toDir);
        if (next !== s.runtime.vm.assetsDir) {
          s.runtime.vm.assetsDir = next;
          changed = true;
        }
      }
      if (s?.runtime?.vm?.workspaceRoot) {
        const next = replacePathPrefix(s.runtime.vm.workspaceRoot, fromDir, toDir);
        if (next !== s.runtime.vm.workspaceRoot) {
          s.runtime.vm.workspaceRoot = next;
          changed = true;
        }
      }
      if (s?.workspace?.baseDir) {
        const next = replacePathPrefix(s.workspace.baseDir, fromDir, toDir);
        if (next !== s.workspace.baseDir) {
          s.workspace.baseDir = next;
          changed = true;
        }
      }
      if (s?.workspace?.lastWorkspace) {
        const next = replacePathPrefix(s.workspace.lastWorkspace, fromDir, toDir);
        if (next !== s.workspace.lastWorkspace) {
          s.workspace.lastWorkspace = next;
          changed = true;
        }
      }
      if (s?.codeMode?.lastWorkspace) {
        const next = replacePathPrefix(s.codeMode.lastWorkspace, fromDir, toDir);
        if (next !== s.codeMode.lastWorkspace) {
          s.codeMode.lastWorkspace = next;
          changed = true;
        }
      }
      if (changed) {
        fs.writeFileSync(settingsFile, JSON.stringify(s, null, 2), 'utf8');
      }
    } catch {
      /* ignore */
    }
  }

  // 2. data/presented-artifacts.jsonl
  const artifactsFile = path.join(toDir, 'data', 'presented-artifacts.jsonl');
  if (fs.existsSync(artifactsFile)) {
    try {
      const lines = fs
        .readFileSync(artifactsFile, 'utf8')
        .split('\n')
        .map((line) => {
          if (!line.trim()) return line;
          try {
            const obj = JSON.parse(line);
            if (obj.path) obj.path = replacePathPrefix(obj.path, fromDir, toDir);
            return JSON.stringify(obj);
          } catch {
            return line;
          }
        });
      fs.writeFileSync(artifactsFile, lines.join('\n'), 'utf8');
    } catch {
      /* ignore */
    }
  }

  // 3. remote/attachments.json
  const remoteAtt = path.join(toDir, 'remote', 'attachments.json');
  if (fs.existsSync(remoteAtt)) {
    try {
      const obj = JSON.parse(fs.readFileSync(remoteAtt, 'utf8'));
      const visit = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        const record = node as Record<string, unknown>;
        for (const key of Object.keys(record)) {
          if (typeof record[key] === 'string')
            record[key] = replacePathPrefix(record[key], fromDir, toDir);
          else visit(record[key]);
        }
      };
      visit(obj);
      fs.writeFileSync(remoteAtt, JSON.stringify(obj, null, 2), 'utf8');
    } catch {
      /* ignore */
    }
  }

  // 4. Externalized history image URLs in data/history & data/babe-history
  for (const sub of [
    path.join(toDir, 'data', 'history'),
    path.join(toDir, 'data', 'babe-history'),
  ]) {
    if (!fs.existsSync(sub)) continue;
    let names: string[] = [];
    try {
      names = fs.readdirSync(sub);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const full = path.join(sub, name);
      try {
        const raw = fs.readFileSync(full, 'utf8');
        if (!raw.includes('_cibypHistoryFile')) continue;
        const conv = JSON.parse(raw);
        let changed = false;
        const patchMsg = (msg: { content?: unknown } | null | undefined): void => {
          if (!Array.isArray(msg?.content)) return;
          for (const part of msg.content) {
            if (part?.image_url?._cibypHistoryFile && typeof part.image_url.url === 'string') {
              const next = rewriteFileUrlPrefix(part.image_url.url, fromDir, toDir);
              if (next !== part.image_url.url) {
                part.image_url.url = next;
                changed = true;
              }
            }
          }
        };
        if (Array.isArray(conv.messages)) conv.messages.forEach(patchMsg);
        if (Array.isArray(conv.workingContext?.entries)) {
          conv.workingContext.entries.forEach(
            (e: { message?: { content?: unknown } | null } | null | undefined) =>
              patchMsg(e?.message),
          );
        }
        if (changed) fs.writeFileSync(full, JSON.stringify(conv, null, 2), 'utf8');
      } catch {
        /* ignore */
      }
    }
  }

  // 5. Discard stale VM saved-state.json (contains absolute backing paths)
  const vmInstances = path.join(toDir, 'vm', 'instances');
  if (fs.existsSync(vmInstances)) {
    try {
      for (const inst of fs.readdirSync(vmInstances)) {
        const saved = path.join(vmInstances, inst, 'saved-state.json');
        if (fs.existsSync(saved)) fs.unlinkSync(saved);
      }
    } catch {
      /* ignore */
    }
  }
}

function verifyCriticalMigration(fromDir: string, toDir: string): void {
  const mustMatch = [
    path.join('data', 'settings.json'),
    path.join('wallet', 'state.json'),
    path.join('wallet', 'live-emergency-stop.json'),
    path.join('quant', 'state.json'),
    path.join('quant', 'trading-risk.json'),
    path.join('quant', 'native', 'events.jsonl'),
  ];
  for (const rel of mustMatch) {
    const src = path.join(fromDir, rel);
    const dst = path.join(toDir, rel);
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      throw new Error(`Critical file missing after copy: ${rel}`);
    }
  }
  const srcKeys = path.join(fromDir, 'wallet', 'keystores');
  if (fs.existsSync(srcKeys)) {
    const srcCount = fs.readdirSync(srcKeys).filter((n) => n.endsWith('.json')).length;
    const dstKeys = path.join(toDir, 'wallet', 'keystores');
    const dstCount = fs.existsSync(dstKeys)
      ? fs.readdirSync(dstKeys).filter((n) => n.endsWith('.json')).length
      : 0;
    if (dstCount < srcCount) {
      throw new Error(`Wallet keystore count mismatch after copy (${dstCount}/${srcCount})`);
    }
  }
}

function removeSourceDirectoryContents(fromDir: string, defaultDir: string): void {
  const resolvedFrom = path.resolve(fromDir);
  const resolvedDefault = path.resolve(defaultDir);
  if (resolvedFrom === resolvedDefault) {
    // Keep the bootstrap pointer file in defaultDir!
    for (const name of fs.readdirSync(resolvedFrom)) {
      if (name === POINTER_FILENAME) continue;
      try {
        fs.rmSync(path.join(resolvedFrom, name), { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  } else {
    try {
      fs.rmSync(resolvedFrom, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

function pickEffectiveDefaultDir({
  defaultDir,
  fallbackDirs = [],
}: PickEffectiveDefaultDirOptions = {}): EffectiveDefaultDirResult {
  const seen = new Set<string>();
  const candidates: string[] = [];
  for (const dir of [defaultDir, ...(Array.isArray(fallbackDirs) ? fallbackDirs : [])]) {
    if (typeof dir !== 'string' || !dir.trim()) continue;
    const resolved = path.resolve(dir);
    const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(resolved);
  }
  const primary = candidates[0] || path.resolve(defaultDir!);
  for (const dir of candidates) {
    const cfg = readDataDirConfig(dir);
    if (
      (cfg.pendingMigration && cfg.pendingMigration.from && cfg.pendingMigration.to) ||
      (typeof cfg.userDataDir === 'string' && cfg.userDataDir.trim())
    ) {
      return { effectiveDefaultDir: dir, candidates };
    }
  }
  for (const dir of candidates) {
    try {
      if (fs.existsSync(path.join(dir, 'data', 'settings.json'))) {
        return { effectiveDefaultDir: dir, candidates };
      }
    } catch {
      /* ignore */
    }
  }
  return { effectiveDefaultDir: primary, candidates };
}

/**
 * Executes any staged data-directory migration at the very start of boot,
 * BEFORE Electron locks Chromium profile files or initializes any services.
 */
function resolveAndMigrateUserData({
  defaultDir,
  fallbackDirs = [],
  env = process.env,
}: ResolveAndMigrateOptions = {}): ResolvedUserData {
  const { effectiveDefaultDir, candidates } = pickEffectiveDefaultDir({
    defaultDir,
    fallbackDirs,
  });
  const resolvedDefault = effectiveDefaultDir;
  if (env.CIBYP_USER_DATA) {
    return {
      userDataDir: path.resolve(env.CIBYP_USER_DATA),
      defaultDir: resolvedDefault,
      candidateDefaultDirs: candidates,
      source: 'env',
      config: readDataDirConfig(resolvedDefault),
    };
  }

  let cfg = readDataDirConfig(resolvedDefault);
  if (cfg.pendingMigration && cfg.pendingMigration.from && cfg.pendingMigration.to) {
    const { from, to, removeSource } = cfg.pendingMigration;
    try {
      const check = validateMoveTarget({ fromDir: from, targetDir: to });
      if (!check.ok) throw new Error(check.error);
      const stats = copyTreeSafe(check.from, check.to);
      verifyCriticalMigration(check.from, check.to);
      rewriteEmbeddedPaths(check.from, check.to);
      const isBackToDefault =
        process.platform === 'win32'
          ? check.to.toLowerCase() === resolvedDefault.toLowerCase()
          : check.to === resolvedDefault;
      cfg = writeDataDirConfig(resolvedDefault, {
        userDataDir: isBackToDefault ? '' : check.to,
        lastMigration: {
          ok: true,
          from: check.from,
          to: check.to,
          bytesCopied: stats.bytes,
          filesCopied: stats.files,
          completedAt: Date.now(),
        },
      });
      if (removeSource) {
        removeSourceDirectoryContents(check.from, resolvedDefault);
      }
    } catch (err) {
      try {
        cfg = writeDataDirConfig(resolvedDefault, {
          userDataDir: cfg.userDataDir || '',
          lastMigration: {
            ok: false,
            from,
            to,
            error: (err as { message?: unknown } | null | undefined)?.message || String(err),
            completedAt: Date.now(),
          },
        });
      } catch {
        /* ignore */
      }
    }
  }

  const customDir =
    typeof cfg.userDataDir === 'string' && cfg.userDataDir.trim()
      ? path.resolve(cfg.userDataDir.trim())
      : '';
  if (customDir && !hasSymlinkInChain(customDir)) {
    return {
      userDataDir: customDir,
      defaultDir: resolvedDefault,
      candidateDefaultDirs: candidates,
      source: 'custom',
      config: cfg,
    };
  }

  return {
    userDataDir: resolvedDefault,
    defaultDir: resolvedDefault,
    candidateDefaultDirs: candidates,
    source: 'default',
    config: cfg,
  };
}

function stageMigration({
  defaultDir,
  fromDir,
  targetDir,
  removeSource = false,
}: StageMigrationOptions) {
  const check = validateMoveTarget({ fromDir, targetDir });
  if (!check.ok) return check;
  const current = readDataDirConfig(defaultDir);
  const next = writeDataDirConfig(defaultDir, {
    ...current,
    pendingMigration: {
      from: check.from,
      to: check.to,
      removeSource: Boolean(removeSource),
      requestedAt: Date.now(),
    },
  });
  return { ok: true, pendingMigration: next.pendingMigration };
}

function cancelPendingMigration(defaultDir: string) {
  const current = readDataDirConfig(defaultDir);
  if (!current.pendingMigration) return { ok: true };
  const next = { ...current };
  delete next.pendingMigration;
  writeDataDirConfig(defaultDir, next);
  return { ok: true };
}

function getDefaultAppDataBase({
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
}: DefaultAppDataBaseOptions = {}): string {
  return platform === 'win32'
    ? env.APPDATA || path.join(home, 'AppData', 'Roaming')
    : platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : env.XDG_CONFIG_HOME || path.join(home, '.config');
}

export {
  POINTER_FILENAME,
  readDataDirConfig,
  writeDataDirConfig,
  validateMoveTarget,
  pickEffectiveDefaultDir,
  resolveAndMigrateUserData,
  stageMigration,
  cancelPendingMigration,
  getDefaultAppDataBase,
  isSameOrInside,
  hasSymlinkInChain,
  replacePathPrefix,
};
