/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { tsSourceFirstPlugin } = require('./ts-source-resolve.cjs');

// ESM SDKs read their own package metadata with createRequire(import.meta.url).
// A deployed worker has no node_modules or package.json beside it. Preserve
// each SDK's metadata at build time rather than resolving relative to the worker.
function sdkMetadataPlugin() {
  return {
    name: 'guest-sdk-metadata',
    setup(build) {
      build.onLoad({ filter: /[\\/]@deepseek-ai[\\/].*\.[cm]?js$/ }, async (args) => {
        let source = await fs.readFile(args.path, 'utf8');
        // The PTY backend lazily requires its pure JS terminal emulator. Its
        // caller-relative loader otherwise survives bundling and looks for an
        // absent guest node_modules. Keep native node-pty external, but embed
        // this reviewed dependency with a static, still lazy require.
        source = source.replace(
          /createLazyRequire\(\s*(['"])@xterm\/headless\1\s*,\s*import\.meta\.url\s*\)/g,
          '(() => require("@xterm/headless"))',
        );
        const pattern =
          /createRequire\(import\.meta\.url\)\(\s*(["'])(\.\.?\/[^"']+\.json)\1\s*\)/g;
        const matches = [...source.matchAll(pattern)];
        for (const match of matches) {
          const metadata = JSON.parse(
            await fs.readFile(path.resolve(path.dirname(args.path), match[2]), 'utf8'),
          );
          source = source.replace(match[0], '(' + JSON.stringify(metadata) + ')');
        }
        return { contents: source, loader: 'js' };
      });
    },
  };
}

async function buildGuestToolWorker(root) {
  return require('esbuild').build({
    entryPoints: [path.join(root, 'src/main/vm/guest-tool-worker.ts')],
    outfile: path.join(root, 'src/main/vm/generated/guest-tool-worker.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20.19',
    plugins: [tsSourceFirstPlugin(), sdkMetadataPlugin()],
    // Other ESM dependencies may need a require rooted in the deployed worker.
    define: { 'import.meta.url': '__cibypGuestModuleUrl' },
    banner: {
      js: 'const __cibypGuestModuleUrl = require("node:url").pathToFileURL(__filename).href; if (!Promise.withResolvers) Promise.withResolvers = function () { let resolve, reject; const promise = new Promise((a,b) => {resolve=a;reject=b;}); return {promise,resolve,reject}; };',
    },
    external: [
      '@aws-sdk/client-s3',
      'pdfjs-dist/*',
      'tesseract.js',
      'puppeteer',
      '@napi-rs/canvas',
      'ffmpeg-static',
      'ffprobe-static',
      'electron',
      'node-pty',
      'sharp',
      'eslint',
      'eslint/*',
    ],
    logLevel: 'warning',
  });
}
module.exports = { buildGuestToolWorker, sdkMetadataPlugin };
