/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * esbuild resolver plugin that redirects JS/CJS import specifiers to their
 * migrated TypeScript sources (.ts/.cts) whenever those sources exist. This
 * keeps Node Core and guest worker bundles compiled from the single TS source
 * of truth rather than from generated build/backend copies or thin shims.
 */
function tsSourceFirstPlugin() {
  return {
    name: 'cibyp-ts-source-first',
    setup(build) {
      build.onResolve({ filter: /^\.{1,2}\// }, (args) => {
        if (!args.resolveDir) return undefined;
        const base = path.resolve(args.resolveDir, args.path);
        const candidates = [];
        if (/\.cjs$/.test(base)) candidates.push(base.slice(0, -4) + '.cts');
        else if (/\.js$/.test(base)) candidates.push(base.slice(0, -3) + '.ts');
        else {
          candidates.push(base + '.ts', base + '.cts');
        }
        for (const candidate of candidates) {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
            return { path: candidate };
          }
        }
        return undefined;
      });
    },
  };
}

module.exports = { tsSourceFirstPlugin };
