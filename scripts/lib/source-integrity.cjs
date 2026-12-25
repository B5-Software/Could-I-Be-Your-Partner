/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const INTEGRITY_MANIFEST_VERSION = 1;
const INTEGRITY_MANIFEST_NAME = 'integrity-manifest.json';

const PROTECTED_DIRS = [
  'src',
  'bin',
  'packages/remote',
  'packages/npm/lib',
  'packages/npm/bin',
  'scripts/lib',
  'build/backend',
  'build/packages',
  'build/integrations',
  'build/scripts/lib',
];
const PROTECTED_FILES = [
  'package.json',
  'package-lock.json',
  'LICENSE',
  'build-info.json',
  'build/package.json',
  'build/build/cli/node-runtime.json',
  'build/build/cli/electron-runtime.json',
  'build/cli/node-runtime.json',
  'build/cli/electron-runtime.json',
  'integrations/codeoss/runtime-lock.json',
  'integrations/quant/runtime-lock.json',
  'integrations/wallet/runtime-lock.json',
  'integrations/tor/runtime-lock.json',
];

const INJECTABLE_EXTS = new Set([
  '.js',
  '.cjs',
  '.mjs',
  '.node',
  '.json',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.ps1',
  '.cmd',
  '.bat',
  '.sh',
]);

const SKIPPED_SUBDIRS = new Set(['app-parts', 'node_modules', '.git', 'target', 'build']);

const DANGEROUS_ENV_VARS = [
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_REDIRECT_WARNINGS',
  'NODE_REPL_HISTORY',
  'NODE_EXTRA_CA_CERTS',
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'LD_AUDIT',
  'DYLD_INSERT_LIBRARIES',
  'DYLD_LIBRARY_PATH',
  'DYLD_FRAMEWORK_PATH',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'PERL5OPT',
  'RUBYOPT',
];

const OVERRIDE_ENV_VARS = [
  'CIBYP_NODE_BIN',
  'CIBYP_ELECTRON_EXECUTABLE',
  'CIBYP_RUST_BACKEND_BIN',
  'CIBYP_RG_PATH',
];

function sha256File(filePath) {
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

function sha256String(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = a.trim().toLowerCase();
  const y = b.trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(x) || !/^[a-f0-9]{64}$/.test(y)) return false;
  return crypto.timingSafeEqual(Buffer.from(x, 'hex'), Buffer.from(y, 'hex'));
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

/**
 * Verifies that `targetPath` is strictly confined inside `trustedBaseDir` and
 * contains zero symlinks, NTFS directory junctions, or world/group-writable bits
 * along every segment inside `trustedBaseDir`.
 */
function assertNoSymlinksOrReparsePoints(targetPath, trustedBaseDir) {
  const baseResolved = path.resolve(trustedBaseDir);
  const targetResolved = path.resolve(targetPath);
  const rel = path.relative(baseResolved, targetResolved);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error(`Path escapes trusted root: ${targetPath}`);
  }
  const baseReal = fs.realpathSync(baseResolved);
  const parts = rel ? rel.split(path.sep).filter(Boolean) : [];
  let cursor = baseResolved;
  let expectedReal = baseReal;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    expectedReal = path.join(expectedReal, part);
    const lstat = fs.lstatSync(cursor);
    if (lstat.isSymbolicLink()) {
      throw new Error(`Refusing symlink in trusted path: ${cursor}`);
    }
    // Comparing realpath against expectedReal catches Windows NTFS directory junctions
    // and mount-point reparse points even when lstat.isSymbolicLink() returns false.
    const actualReal = fs.realpathSync(cursor);
    const normExpected = process.platform === 'win32' ? expectedReal.toLowerCase() : expectedReal;
    const normActual = process.platform === 'win32' ? actualReal.toLowerCase() : actualReal;
    if (normActual !== normExpected) {
      throw new Error(`Refusing reparse point / junction in trusted path: ${cursor}`);
    }
    if (process.platform !== 'win32' && (lstat.mode & 0o022) !== 0) {
      throw new Error(`Unsafe writable permissions on trusted path: ${cursor}`);
    }
  }
  return targetResolved;
}

function walkProtectedDir(appRoot, relDir, outFiles) {
  const absDir = path.join(appRoot, relDir);
  if (!fs.existsSync(absDir)) return;
  assertNoSymlinksOrReparsePoints(absDir, appRoot);
  const stack = [relDir];
  while (stack.length > 0) {
    const curRel = stack.pop();
    const curAbs = path.join(appRoot, curRel);
    const entries = fs.readdirSync(curAbs, { withFileTypes: true });
    for (const ent of entries) {
      const childRel = path.join(curRel, ent.name);
      const childAbs = path.join(appRoot, childRel);
      const st = fs.lstatSync(childAbs);
      if (st.isSymbolicLink()) {
        throw new Error(`Refusing symlink inside source tree: ${toPosix(childRel)}`);
      }
      if (st.isDirectory()) {
        if (SKIPPED_SUBDIRS.has(ent.name)) continue;
        assertNoSymlinksOrReparsePoints(childAbs, appRoot);
        stack.push(childRel);
      } else if (st.isFile()) {
        const ext = path.extname(ent.name).toLowerCase();
        if (ext === '.map' || ext === '.ts' || ext === '.cts' || ext === '.md') continue;
        outFiles.push(toPosix(childRel));
      }
    }
  }
}

function canonicalEntriesPayload(entries) {
  // Deterministic canonical serialization matching Rust serde_json formatting.
  return entries.map((e) => `${e.path}\0${e.size}\0${e.sha256}`).join('\n');
}

function generateIntegrityManifest(appRoot, { outFile = null, version = '' } = {}) {
  const rootAbs = path.resolve(appRoot);
  const relFiles = [];
  for (const relDir of PROTECTED_DIRS) {
    walkProtectedDir(rootAbs, relDir, relFiles);
  }
  for (const relFile of PROTECTED_FILES) {
    const abs = path.join(rootAbs, relFile);
    if (!fs.existsSync(abs)) continue;
    assertNoSymlinksOrReparsePoints(abs, rootAbs);
    if (fs.lstatSync(abs).isFile()) {
      relFiles.push(toPosix(relFile));
    }
  }
  const uniqueSorted = [...new Set(relFiles)].sort();
  const entries = uniqueSorted.map((relPath) => {
    const abs = path.join(rootAbs, relPath);
    const stat = fs.lstatSync(abs);
    return {
      path: relPath,
      size: stat.size,
      sha256: sha256File(abs),
    };
  });
  const rootSha256 = sha256String(canonicalEntriesPayload(entries));
  let pkgVersion = version;
  if (!pkgVersion) {
    try {
      pkgVersion =
        JSON.parse(fs.readFileSync(path.join(rootAbs, 'package.json'), 'utf8')).version || '';
    } catch {
      pkgVersion = '';
    }
  }
  const manifest = {
    v: INTEGRITY_MANIFEST_VERSION,
    algorithm: 'sha256',
    version: pkgVersion,
    protectedDirs: PROTECTED_DIRS,
    fileCount: entries.length,
    rootSha256,
    entries,
  };
  const target = outFile || path.join(rootAbs, INTEGRITY_MANIFEST_NAME);
  fs.writeFileSync(target, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  return manifest;
}

function verifyIntegrityManifest(
  appRoot,
  { expectedRootSha256 = '', manifestPath = '', rejectExtraFiles = true } = {},
) {
  const rootAbs = path.resolve(appRoot);
  const mPath = manifestPath || path.join(rootAbs, INTEGRITY_MANIFEST_NAME);
  if (!fs.existsSync(mPath)) {
    return {
      ok: false,
      code: 'INTEGRITY_MANIFEST_MISSING',
      error: `Missing ${INTEGRITY_MANIFEST_NAME}`,
    };
  }
  try {
    assertNoSymlinksOrReparsePoints(mPath, rootAbs);
    const manifest = JSON.parse(fs.readFileSync(mPath, 'utf8'));
    if (
      !manifest ||
      manifest.v !== INTEGRITY_MANIFEST_VERSION ||
      manifest.algorithm !== 'sha256' ||
      !Array.isArray(manifest.entries) ||
      typeof manifest.rootSha256 !== 'string'
    ) {
      return {
        ok: false,
        code: 'INTEGRITY_MANIFEST_INVALID',
        error: 'Malformed integrity manifest',
      };
    }

    // Verify canonical root digest first.
    const computedRoot = sha256String(canonicalEntriesPayload(manifest.entries));
    if (!timingSafeHexEqual(computedRoot, manifest.rootSha256)) {
      return {
        ok: false,
        code: 'INTEGRITY_ROOT_MISMATCH',
        error: 'Integrity manifest internal root digest mismatch (manifest tampered)',
      };
    }
    if (expectedRootSha256 && !timingSafeHexEqual(computedRoot, expectedRootSha256)) {
      return {
        ok: false,
        code: 'INTEGRITY_SEAL_MISMATCH',
        error: 'Integrity manifest root does not match binary-pinned seal (tampered)',
      };
    }

    const declared = new Set();
    for (const entry of manifest.entries) {
      if (
        !entry ||
        typeof entry.path !== 'string' ||
        entry.path.includes('..') ||
        path.isAbsolute(entry.path)
      ) {
        return { ok: false, code: 'INTEGRITY_ENTRY_INVALID', error: 'Unsafe manifest entry path' };
      }
      declared.add(entry.path);
      const abs = path.join(rootAbs, entry.path);
      if (!fs.existsSync(abs)) {
        return {
          ok: false,
          code: 'INTEGRITY_FILE_MISSING',
          file: entry.path,
          error: `Missing source file: ${entry.path}`,
        };
      }
      assertNoSymlinksOrReparsePoints(abs, rootAbs);
      const st = fs.lstatSync(abs);
      if (!st.isFile() || st.size !== entry.size) {
        return {
          ok: false,
          code: 'INTEGRITY_SIZE_MISMATCH',
          file: entry.path,
          error: `Tampered file size: ${entry.path}`,
        };
      }
      const actualHash = sha256File(abs);
      if (!timingSafeHexEqual(actualHash, entry.sha256)) {
        return {
          ok: false,
          code: 'INTEGRITY_HASH_MISMATCH',
          file: entry.path,
          error: `Tampered source file SHA-256: ${entry.path}`,
        };
      }
    }

    // Anti-injection sweep: reject unexpected script/binary files planted inside protected source dirs.
    if (rejectExtraFiles) {
      const present = [];
      for (const relDir of manifest.protectedDirs || PROTECTED_DIRS) {
        walkProtectedDir(rootAbs, relDir, present);
      }
      for (const rel of present) {
        const ext = path.extname(rel).toLowerCase();
        if (INJECTABLE_EXTS.has(ext) && !declared.has(rel)) {
          return {
            ok: false,
            code: 'INTEGRITY_UNEXPECTED_FILE',
            file: rel,
            error: `Untrusted injected file detected in source tree: ${rel}`,
          };
        }
      }
    }

    return {
      ok: true,
      fileCount: manifest.entries.length,
      rootSha256: computedRoot,
    };
  } catch (error) {
    return {
      ok: false,
      code: 'INTEGRITY_VIOLATION',
      error: error.message || String(error),
    };
  }
}

function verifyRuntimeExecutable(binPath, { expectedSha256, trustedBaseDir } = {}) {
  try {
    if (!binPath || !fs.existsSync(binPath)) {
      return { ok: false, code: 'RUNTIME_MISSING', error: 'Runtime executable not found' };
    }
    const resolved = trustedBaseDir
      ? assertNoSymlinksOrReparsePoints(binPath, trustedBaseDir)
      : path.resolve(binPath);
    const st = fs.lstatSync(resolved);
    if (!st.isFile() || st.isSymbolicLink()) {
      return {
        ok: false,
        code: 'RUNTIME_INVALID',
        error: 'Runtime executable is not a regular file',
      };
    }
    if (expectedSha256) {
      const actual = sha256File(resolved);
      if (!timingSafeHexEqual(actual, expectedSha256)) {
        return {
          ok: false,
          code: 'RUNTIME_TAMPERED',
          error: `Runtime binary SHA-256 mismatch for ${path.basename(resolved)}`,
        };
      }
    }
    return { ok: true, path: resolved };
  } catch (error) {
    return { ok: false, code: 'RUNTIME_UNSAFE_PATH', error: error.message || String(error) };
  }
}

function sanitizeChildEnv(baseEnv = process.env, { sealed = false } = {}) {
  const clean = { ...baseEnv };
  for (const key of DANGEROUS_ENV_VARS) {
    delete clean[key];
  }
  if (sealed) {
    for (const key of OVERRIDE_ENV_VARS) {
      delete clean[key];
    }
  }
  return clean;
}

module.exports = {
  INTEGRITY_MANIFEST_VERSION,
  INTEGRITY_MANIFEST_NAME,
  PROTECTED_DIRS,
  PROTECTED_FILES,
  DANGEROUS_ENV_VARS,
  OVERRIDE_ENV_VARS,
  sha256File,
  sha256String,
  timingSafeHexEqual,
  assertNoSymlinksOrReparsePoints,
  generateIntegrityManifest,
  verifyIntegrityManifest,
  verifyRuntimeExecutable,
  sanitizeChildEnv,
};
