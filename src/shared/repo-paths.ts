/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * Runtime path resolution anchored at the application root. Works from source,
 * build/backend, Electron ASAR, slim packages and bundled node-core outputs.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';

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
  return path.join(APP_ROOT, 'node_modules', ...segments);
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
