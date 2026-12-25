/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

/**
 * Fast 1:1 backend TypeScript -> CommonJS transpiler (esbuild) with incremental
 * copying of not-yet-migrated backend sources into build/backend/.
 *
 * Layout:
 *   src/<dir>/<file>.ts   -> build/backend/<dir>/<file>.js
 *   src/<dir>/<file>.cts  -> build/backend/<dir>/<file>.cjs
 *   src/<dir>/<file>.js   -> build/backend/<dir>/<file>.js  (unmigrated copy)
 *   bin/<file>.js         -> build/backend/bin/<file>.js
 *
 * The build also refreshes the small runtime mirrors under build/ (package.json,
 * packages/, integrations/, scripts/lib/, build/cli lockfiles and renderer/js)
 * so root-relative Node requires implemented by unmigrated modules keep resolving
 * identically when Electron runs from build/backend/main/main.js.
 */

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const BUILD_ROOT = path.join(ROOT, 'build', 'backend');
const MANIFEST_FILE = path.join(ROOT, '.cache', 'backend-build-manifest.json');
const MANIFEST_VERSION = 2;

const SRC_DIRS = ['shared', 'main', 'agent', 'gui-v3', 'tui', 'preload', 'data', 'tools'];
const SKIPPED_EXTENSIONS = new Set(['.map', '.md', '.mm', '.gyp', '.tsx', '.mts']);
const ROOT_MIRRORS = [
  { from: 'package.json', to: 'build/package.json', file: true },
  { from: 'packages', to: 'build/packages', file: false },
  { from: 'integrations', to: 'build/integrations', file: false },
  { from: 'scripts/lib', to: 'build/scripts/lib', file: false },
  { from: 'src/renderer/js', to: 'build/backend/renderer/js', file: false },
];

function toPosix(rel) {
  return rel.split(path.sep).join('/');
}

function isGenerated(rel) {
  return /(?:^|[\\/])generated(?:[\\/]|$)/.test(rel);
}

function walkFiles(dir, baseDir, out, options = {}) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = toPosix(path.relative(baseDir, full));
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      if (options.skipGenerated && isGenerated(rel)) continue;
      walkFiles(full, baseDir, out, options);
    } else if (entry.isFile()) {
      if (options.skipGenerated && isGenerated(rel)) continue;
      out.push({ abs: full, rel });
    }
  }
}

function readManifest() {
  try {
    const parsed = JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8'));
    if (parsed && parsed.version === MANIFEST_VERSION && parsed.files) return parsed;
  } catch {
    /* rebuild from scratch */
  }
  return { version: MANIFEST_VERSION, files: {} };
}

function writeManifest(manifest) {
  fs.mkdirSync(path.dirname(MANIFEST_FILE), { recursive: true });
  fs.writeFileSync(MANIFEST_FILE, JSON.stringify(manifest, null, 2) + '\n');
}

function statSig(file) {
  const st = fs.statSync(file);
  return { mtimeMs: st.mtimeMs, size: st.size };
}

function sigMatches(entry, file) {
  if (!entry || entry.mtimeMs !== file.mtimeMs || entry.size !== file.size) return false;
  return true;
}

function collectAll() {
  const tsEntries = []; // { srcAbs, srcRel, destAbs, destRel, ext }
  const copyEntries = []; // { srcAbs, srcRel, destAbs, destRel }
  const srcRoot = path.join(ROOT, 'src');

  const pushSourceFile = (abs, relFromSrc) => {
    const ext = path.extname(abs).toLowerCase();
    const isTs = (ext === '.ts' || ext === '.cts') && !abs.endsWith('.d.ts');
    if (isTs) {
      const outExt = ext === '.cts' ? '.cjs' : '.js';
      const destRelOut = relFromSrc.slice(0, -ext.length) + outExt;
      if (isGenerated(relFromSrc)) {
        copyEntries.push({
          srcAbs: abs,
          srcRel: toPosix(path.relative(ROOT, abs)),
          destAbs: path.join(BUILD_ROOT, destRelOut),
          destRel: toPosix(path.relative(ROOT, path.join(BUILD_ROOT, destRelOut))),
        });
        return;
      }
      tsEntries.push({
        srcAbs: abs,
        srcRel: toPosix(path.relative(ROOT, abs)),
        destAbs: path.join(BUILD_ROOT, destRelOut),
        destRel: toPosix(path.relative(ROOT, path.join(BUILD_ROOT, destRelOut))),
        ext,
      });
      return;
    }
    if (ext === '.d.ts' || abs.endsWith('.d.ts')) return;
    if (SKIPPED_EXTENSIONS.has(ext)) return;
    // A TypeScript source shadows its legacy JS/CJS file (e.g. compatibility shim).
    if (ext === '.js' || ext === '.cjs') {
      const stem = abs.slice(0, -ext.length);
      const twins = ext === '.cjs' ? [stem + '.cts'] : [stem + '.ts', stem + '.cts'];
      if (twins.some((twin) => fs.existsSync(twin))) return;
    }
    copyEntries.push({
      srcAbs: abs,
      srcRel: toPosix(path.relative(ROOT, abs)),
      destAbs: path.join(BUILD_ROOT, relFromSrc),
      destRel: toPosix(path.relative(ROOT, path.join(BUILD_ROOT, relFromSrc))),
    });
  };

  for (const dir of SRC_DIRS) {
    const files = [];
    walkFiles(path.join(srcRoot, dir), srcRoot, files);
    for (const file of files) pushSourceFile(file.abs, file.rel);
  }
  const binFiles = [];
  walkFiles(path.join(ROOT, 'bin'), ROOT, binFiles);
  for (const file of binFiles) {
    if (file.rel.startsWith('bin/')) {
      const ext = path.extname(file.abs).toLowerCase();
      const isTs = ext === '.ts' || ext === '.cts';
      if (isTs) {
        const outExt = ext === '.cts' ? '.cjs' : '.js';
        const destAbs = path.join(BUILD_ROOT, file.rel.slice(0, -ext.length) + outExt);
        tsEntries.push({
          srcAbs: file.abs,
          srcRel: file.rel,
          destAbs,
          destRel: toPosix(path.relative(ROOT, destAbs)),
          ext,
        });
      } else if (ext !== '.map' && ext !== '.md' && ext !== '.d.ts') {
        const stem = file.abs.slice(0, -ext.length);
        const twins =
          ext === '.cjs' ? [stem + '.cts'] : ext === '.js' ? [stem + '.ts', stem + '.cts'] : [];
        if (twins.some((twin) => fs.existsSync(twin))) continue;
        const destAbs = path.join(BUILD_ROOT, file.rel);
        copyEntries.push({
          srcAbs: file.abs,
          srcRel: file.rel,
          destAbs,
          destRel: toPosix(path.relative(ROOT, destAbs)),
        });
      }
    }
  }

  // Root mirrors used by existing root-relative requires when running from build/backend.
  for (const mirror of ROOT_MIRRORS) {
    const src = path.join(ROOT, mirror.from);
    if (!fs.existsSync(src)) continue;
    if (mirror.file) {
      const destAbs = path.join(ROOT, mirror.to);
      copyEntries.push({
        srcAbs: src,
        srcRel: toPosix(mirror.from),
        destAbs,
        destRel: toPosix(mirror.to),
      });
    } else {
      const files = [];
      walkFiles(src, src, files);
      for (const file of files) {
        if (file.rel.startsWith('app-parts/')) continue;
        const ext = path.extname(file.abs).toLowerCase();
        if (SKIPPED_EXTENSIONS.has(ext) || ext === '.ts' || ext === '.cts') continue;
        const destAbs = path.join(ROOT, mirror.to, file.rel);
        copyEntries.push({
          srcAbs: file.abs,
          srcRel: toPosix(path.relative(ROOT, file.abs)),
          destAbs,
          destRel: toPosix(path.relative(ROOT, destAbs)),
        });
      }
    }
  }
  // Runtime lockfiles consumed by services/runtime-components.js.
  for (const name of ['node-runtime.json', 'electron-runtime.json']) {
    const src = path.join(ROOT, 'build', 'cli', name);
    if (!fs.existsSync(src)) continue;
    const destRel = `build/build/cli/${name}`;
    copyEntries.push({
      srcAbs: src,
      srcRel: `build/cli/${name}`,
      destAbs: path.join(ROOT, destRel),
      destRel,
    });
  }

  return { tsEntries, copyEntries };
}

async function compileTs(changed) {
  if (!changed.length) return;
  const srcRoot = path.join(ROOT, 'src');
  for (const kind of ['ts', 'cts']) {
    const subset = changed.filter((item) => (item.ext === '.cts' ? 'cts' : 'ts') === kind);
    if (!subset.length) continue;
    const groups = new Map(); // outbase|outdir -> { entries: [], outbase, outdir }
    for (const item of subset) {
      const isBin = item.srcRel.startsWith('bin/');
      const outbase = isBin ? path.join(ROOT, 'bin') : srcRoot;
      const outdir = isBin ? path.join(BUILD_ROOT, 'bin') : BUILD_ROOT;
      const key = outbase + '|' + outdir;
      if (!groups.has(key)) groups.set(key, { outbase, outdir, entries: [] });
      groups.get(key).entries.push(item.srcAbs);
    }
    for (const group of groups.values()) {
      await esbuild.build({
        entryPoints: group.entries,
        outbase: group.outbase,
        outdir: group.outdir,
        bundle: false,
        platform: 'node',
        format: 'cjs',
        target: 'node24',
        sourcemap: true,
        ...(kind === 'cts' ? { outExtension: { '.js': '.cjs' } } : {}),
        logLevel: 'silent',
      });
    }
  }
}

async function buildBackend(options = {}) {
  const started = Date.now();
  if (options.clean) {
    fs.rmSync(BUILD_ROOT, { recursive: true, force: true });
    fs.rmSync(MANIFEST_FILE, { force: true });
  }
  const previous = readManifest();
  const previousFiles = previous.files || {};
  const nextFiles = {};
  const { tsEntries, copyEntries } = collectAll();

  const expectedDest = new Set();
  let tsCompiled = 0;
  let copied = 0;
  let unchanged = 0;

  const tsChanged = [];
  for (const item of tsEntries) {
    expectedDest.add(item.destRel);
    expectedDest.add(item.destRel + '.map');
    const srcSig = statSig(item.srcAbs);
    const entry = previousFiles[item.destRel];
    const fresh =
      entry &&
      entry.kind === 'ts' &&
      sigMatches(entry, srcSig) &&
      fs.existsSync(item.destAbs) &&
      fs.existsSync(item.destAbs + '.map');
    if (fresh) {
      nextFiles[item.destRel] = entry;
      nextFiles[item.destRel + '.map'] = previousFiles[item.destRel + '.map'] || entry;
      unchanged += 1;
    } else {
      tsChanged.push(item);
      nextFiles[item.destRel] = {
        kind: 'ts',
        src: item.srcRel,
        mtimeMs: srcSig.mtimeMs,
        size: srcSig.size,
      };
    }
  }
  await compileTs(tsChanged);
  for (const item of tsChanged) {
    tsCompiled += 1;
    const srcSig = statSig(item.srcAbs);
    const mapAbs = item.destAbs + '.map';
    let mapSig = srcSig;
    if (fs.existsSync(mapAbs)) mapSig = statSig(mapAbs);
    nextFiles[item.destRel + '.map'] = {
      kind: 'ts-map',
      src: item.srcRel,
      mtimeMs: mapSig.mtimeMs,
      size: mapSig.size,
    };
  }

  for (const item of copyEntries) {
    expectedDest.add(item.destRel);
    const srcSig = statSig(item.srcAbs);
    const entry = previousFiles[item.destRel];
    const fresh =
      entry && entry.kind === 'copy' && sigMatches(entry, srcSig) && fs.existsSync(item.destAbs);
    if (fresh) {
      nextFiles[item.destRel] = entry;
      unchanged += 1;
      continue;
    }
    fs.mkdirSync(path.dirname(item.destAbs), { recursive: true });
    fs.copyFileSync(item.srcAbs, item.destAbs);
    nextFiles[item.destRel] = {
      kind: 'copy',
      src: item.srcRel,
      mtimeMs: srcSig.mtimeMs,
      size: srcSig.size,
    };
    copied += 1;
  }

  // Remove stale outputs from previous builds.
  let removed = 0;
  for (const destRel of Object.keys(previousFiles)) {
    if (expectedDest.has(destRel)) continue;
    const abs = path.join(ROOT, destRel);
    try {
      if (fs.existsSync(abs)) {
        fs.rmSync(abs, { force: true });
        removed += 1;
      }
    } catch {
      /* ignore cleanup errors */
    }
  }

  writeManifest({ version: MANIFEST_VERSION, files: nextFiles });
  const summary = {
    tsCompiled,
    copied,
    unchanged,
    removed,
    ms: Date.now() - started,
  };
  if (!options.quiet) {
    console.log(
      `[build-backend] ts=${tsCompiled} copied=${copied} unchanged=${unchanged} removed=${removed} (${summary.ms}ms)`,
    );
  }
  return summary;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  buildBackend({ clean: args.includes('--clean'), quiet: args.includes('--quiet') }).catch(
    (error) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}

module.exports = { buildBackend, BUILD_ROOT, MANIFEST_FILE };
