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
      return original.call(this, request, parent, isMain, options);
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
          if (mapped) return mapped;
        }
      }
      throw error;
    }
  };
}

install();

module.exports = { install, mapToBuild };
