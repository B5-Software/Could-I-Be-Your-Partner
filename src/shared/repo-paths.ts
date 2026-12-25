/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * Runtime path resolution anchored at the application root. Works from source,
 * build/backend, Electron ASAR, slim packages and bundled node-core outputs.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as Module from 'node:module';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

function looksLikeAppRoot(dir: string): boolean {
  try {
    if (!fs.statSync(path.join(dir, 'package.json')).isFile()) return false;
    // build/ contains a mirrored package.json for root-relative requires; the
    // real application root is the directory that also owns src/.
    return fs.statSync(path.join(dir, 'src')).isDirectory();
  } catch {
    return false;
  }
}

function findAppRoot(startDir: string): string {
  let dir = path.resolve(startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (looksLikeAppRoot(dir)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(startDir);
}

export const APP_ROOT: string = findAppRoot(__dirname);

function sha256FileHex(filePath: string): string {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(65536);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      hash.update(n === buf.length ? buf : buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function isPlainNonSymlinkDir(dirPath: string): boolean {
  try {
    const st = fs.lstatSync(dirPath);
    if (st.isSymbolicLink() || !st.isDirectory()) return false;
    const real = fs.realpathSync(dirPath);
    const resolved = path.resolve(dirPath);
    return process.platform === 'win32'
      ? real.toLowerCase() === resolved.toLowerCase()
      : real === resolved;
  } catch {
    return false;
  }
}

function resolveActiveNodeModulesDir(): string {
  const localDir = path.join(APP_ROOT, 'node_modules');
  try {
    if (fs.statSync(localDir).isDirectory()) return localDir;
  } catch {
    /* slim package without bundled node_modules */
  }
  const envDir = process.env.CIBYP_VERIFIED_NODE_MODULES;
  if (!envDir) return localDir;
  const candidate = path.resolve(envDir);
  if (!isPlainNonSymlinkDir(candidate)) return localDir;
  const lockPath = path.join(APP_ROOT, 'package-lock.json');
  const markerPath = path.join(path.dirname(candidate), 'deps.json');
  try {
    if (!fs.lstatSync(markerPath).isFile() || !fs.lstatSync(lockPath).isFile()) return localDir;
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf8')) as {
      packageLockSha256?: string;
    };
    const expected = String(marker?.packageLockSha256 || '')
      .trim()
      .toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(expected)) return localDir;
    const actual = sha256FileHex(lockPath);
    if (!crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(actual, 'hex'))) {
      return localDir;
    }
    return candidate;
  } catch {
    return localDir;
  }
}

export const ACTIVE_NODE_MODULES_DIR: string = resolveActiveNodeModulesDir();

let slimResolverInstalled = false;

function installSlimNodeModulesResolver(): void {
  if (slimResolverInstalled) return;
  const localDir = path.join(APP_ROOT, 'node_modules');
  if (ACTIVE_NODE_MODULES_DIR === localDir) return;
  slimResolverInstalled = true;

  const modInternal = Module as unknown as {
    globalPaths?: string[];
    registerHooks?: (hooks: {
      resolve?: (
        specifier: string,
        context: { parentURL?: string; conditions?: string[] },
        nextResolve: (
          specifier: string,
          context?: { parentURL?: string; conditions?: string[] },
        ) => { url: string; shortCircuit?: boolean },
      ) => { url: string; shortCircuit?: boolean };
    }) => void;
  };
  if (
    Array.isArray(modInternal.globalPaths) &&
    !modInternal.globalPaths.includes(ACTIVE_NODE_MODULES_DIR)
  ) {
    modInternal.globalPaths.unshift(ACTIVE_NODE_MODULES_DIR);
  }
  // Support both CJS require() and ESM dynamic import() from hydrated slim node_modules.
  if (typeof modInternal.registerHooks === 'function') {
    const syntheticAnchor = path.join(path.dirname(ACTIVE_NODE_MODULES_DIR), 'package.json');
    const syntheticParent = pathToFileURL(syntheticAnchor).href;
    const slimRequire = Module.createRequire(syntheticAnchor);
    modInternal.registerHooks({
      resolve(specifier, context, nextResolve) {
        try {
          return nextResolve(specifier, context);
        } catch (err) {
          if (
            !specifier ||
            specifier.startsWith('.') ||
            specifier.startsWith('/') ||
            specifier.startsWith('node:') ||
            specifier.startsWith('file:') ||
            specifier === 'electron'
          ) {
            throw err;
          }
          try {
            return nextResolve(specifier, { ...context, parentURL: syntheticParent });
          } catch {
            const resolved = slimRequire.resolve(specifier);
            return { url: pathToFileURL(resolved).href, shortCircuit: true };
          }
        }
      },
    });
  }
}

installSlimNodeModulesResolver();

export function appPath(...segments: string[]): string {
  return path.join(APP_ROOT, ...segments);
}

export function srcPath(...segments: string[]): string {
  return path.join(APP_ROOT, 'src', ...segments);
}

export function assetsPath(...segments: string[]): string {
  return path.join(APP_ROOT, 'assets', ...segments);
}

export function rendererPath(...segments: string[]): string {
  return path.join(APP_ROOT, 'src', 'renderer', ...segments);
}

export function preloadPath(...segments: string[]): string {
  return path.join(APP_ROOT, 'src', 'preload', ...segments);
}

export function preloadGeneratedPath(...segments: string[]): string {
  return path.join(APP_ROOT, 'src', 'preload', 'generated', ...segments);
}

export function scriptsPath(...segments: string[]): string {
  return path.join(APP_ROOT, 'scripts', ...segments);
}

export function binPath(...segments: string[]): string {
  return path.join(APP_ROOT, 'bin', ...segments);
}

export function nodeModulesPath(...segments: string[]): string {
  return path.join(ACTIVE_NODE_MODULES_DIR, ...segments);
}

export function integrationsPath(...segments: string[]): string {
  return path.join(APP_ROOT, 'integrations', ...segments);
}

export function packageJsonPath(): string {
  return path.join(APP_ROOT, 'package.json');
}

export function buildInfoPath(): string {
  return path.join(APP_ROOT, 'build-info.json');
}
