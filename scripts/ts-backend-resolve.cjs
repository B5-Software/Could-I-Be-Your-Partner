/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

/**
 * Module resolution bridge for tests and scripts still requiring legacy
 * `src/**\/*.js` / `src/**\/*.cjs` paths after those modules were migrated to
 * TypeScript. Missing source files are transparently redirected to the
 * compiled output under build/backend/.
 */

const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const SRC_ROOT = path.join(ROOT, 'src');
const BUILD_ROOT = path.join(ROOT, 'build', 'backend');
const HOOK_KEY = Symbol.for('cibyp.tsBackendResolveHook');
const SHIM_MARKERS = [
  'Transitional CommonJS redirect to the compiled TypeScript source.',
  'CommonJS compatibility entry for unmigrated JS modules that require repo-paths.',
];
const shimCache = new Map();

function isShim(filePath) {
  if (shimCache.has(filePath)) return shimCache.get(filePath);
  let result = false;
  try {
    if (fs.statSync(filePath).size < 1024) {
      const text = fs.readFileSync(filePath, 'utf8');
      result = SHIM_MARKERS.some((marker) => text.includes(marker));
    }
  } catch {
    result = false;
  }
  shimCache.set(filePath, result);
  return result;
}

const MIRROR_ROOT = path.join(ROOT, 'build');
const MIRROR_MAPPINGS = [
  [path.join(MIRROR_ROOT, 'packages') + path.sep, path.join(ROOT, 'packages') + path.sep],
  [path.join(MIRROR_ROOT, 'integrations') + path.sep, path.join(ROOT, 'integrations') + path.sep],
  [path.join(MIRROR_ROOT, 'scripts', 'lib') + path.sep, path.join(ROOT, 'scripts', 'lib') + path.sep],
  [path.join(MIRROR_ROOT, 'build', 'cli') + path.sep, path.join(ROOT, 'build', 'cli') + path.sep],
];
function mapBuildToSource(filePath) {
  if (filePath === path.join(MIRROR_ROOT, 'package.json')) return path.join(ROOT, 'package.json');
  for (const [from, to] of MIRROR_MAPPINGS) {
    if (filePath.startsWith(from)) {
      const target = path.join(to, filePath.slice(from.length));
      try {
        if (fs.statSync(target).isFile()) return target;
      } catch {}
    }
  }
  if (!filePath.startsWith(BUILD_ROOT + path.sep)) return null;
  const rel = path.relative(BUILD_ROOT, filePath);
  const srcPath =
    rel === 'bin' || rel.startsWith('bin' + path.sep)
      ? path.join(ROOT, rel)
      : path.join(SRC_ROOT, rel);
  try {
    if (!fs.statSync(srcPath).isFile()) return null;
  } catch {
    return null;
  }
  if (isShim(srcPath)) return null;
  return srcPath;
}

function mapToBuild(filePath) {
  const resolved = path.resolve(filePath);
  const relative = path.relative(SRC_ROOT, resolved);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return null;
  const variants = [relative];
  if (relative.endsWith('.js')) variants.push(relative.slice(0, -3) + '.cjs');
  else if (relative.endsWith('.cjs')) variants.push(relative.slice(0, -4) + '.js');
  for (const variant of variants) {
    const candidate = path.join(BUILD_ROOT, variant);
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function install() {
  if (globalThis[HOOK_KEY]) return;
  globalThis[HOOK_KEY] = true;
  const original = Module._resolveFilename;
  const candidatesFor = (request) => {
    const list = [request];
    if (!path.extname(request)) {
      for (const ext of ['.js', '.cjs', '.json', '.node']) list.push(request + ext);
    }
    return list;
  };
  Module._resolveFilename = function patchedResolveFilename(request, parent, isMain, options) {
    try {
      const resolved = original.call(this, request, parent, isMain, options);
      return mapBuildToSource(resolved) || resolved;
    } catch (error) {
      if (
        typeof request === 'string' &&
        (request.startsWith('.') || path.isAbsolute(request)) &&
        parent &&
        parent.filename
      ) {
        const base = path.resolve(path.dirname(parent.filename), request);
        for (const candidate of candidatesFor(base)) {
          const mapped = mapToBuild(candidate);
          if (mapped) return mapBuildToSource(mapped) || mapped;
        }
      }
      throw error;
    }
  };
}

install();

module.exports = { install, mapToBuild, mapBuildToSource };
