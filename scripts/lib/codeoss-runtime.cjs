/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEPS_MANIFEST = 'cibyp-deps-manifest.json';

/**
 * Pure-Node Chromium Pickle / ASAR header reader (zero dependency on devDependency @electron/asar).
 * Layout:
 *   [0..4)  uint32 headerSizePickleSize (4)
 *   [4..8)  uint32 headerSize (padded size of header pickle)
 *   [8..12) uint32 headerStringPickleSize
 *   [12..16) uint32 headerStringByteLength
 *   [16..16+headerStringByteLength) UTF-8 JSON header
 *   dataOffset = 8 + headerSize
 */
function readAsarHeader(archivePath) {
  const fd = fs.openSync(archivePath, 'r');
  try {
    const sizeBuf = Buffer.alloc(16);
    if (fs.readSync(fd, sizeBuf, 0, 16, 0) < 16) {
      throw new Error('Invalid ASAR archive: header truncated');
    }
    const headerPickleSize = sizeBuf.readUInt32LE(4);
    const jsonByteLength = sizeBuf.readUInt32LE(12);
    if (!headerPickleSize || !jsonByteLength || jsonByteLength > headerPickleSize) {
      throw new Error('Invalid ASAR archive: corrupt header size');
    }
    const jsonBuf = Buffer.alloc(jsonByteLength);
    if (fs.readSync(fd, jsonBuf, 0, jsonByteLength, 16) < jsonByteLength) {
      throw new Error('Invalid ASAR archive: JSON header truncated');
    }
    const header = JSON.parse(jsonBuf.toString('utf8'));
    const dataOffset = 8 + headerPickleSize;
    return { header, dataOffset };
  } finally {
    fs.closeSync(fd);
  }
}

function walkAsarEntries(node, prefix, out) {
  const files = node && node.files;
  if (!files || typeof files !== 'object') return;
  for (const [name, info] of Object.entries(files)) {
    const relative = prefix ? `${prefix}/${name}` : name;
    if (info && typeof info === 'object' && 'files' in info) {
      walkAsarEntries(info, relative, out);
    } else if (info && typeof info === 'object') {
      out.push({ relative, info });
    }
  }
}

function safeChildPath(base, relative) {
  const target = path.resolve(base, relative);
  const child = path.relative(base, target);
  if (!child || child === '..' || child.startsWith('..' + path.sep) || path.isAbsolute(child)) {
    throw new Error('Unsafe Code-OSS dependency path');
  }
  return target;
}

function extractAsarToDirectory(archivePath, targetDir) {
  const { header, dataOffset } = readAsarHeader(archivePath);
  const unpackedDir = archivePath + '.unpacked';
  const entries = [];
  walkAsarEntries(header, '', entries);
  fs.mkdirSync(targetDir, { recursive: true });
  const manifestFiles = {};
  const fd = fs.openSync(archivePath, 'r');
  try {
    for (const { relative, info } of entries) {
      const target = safeChildPath(targetDir, relative);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (info.link) {
        const linkTarget = path.resolve(targetDir, info.link);
        const relCheck = path.relative(targetDir, linkTarget);
        if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
          throw new Error('Unsafe Code-OSS symlink path');
        }
        try {
          fs.unlinkSync(target);
        } catch {
          /* ignore */
        }
        fs.symlinkSync(linkTarget, target);
        continue;
      }
      if (info.unpacked) {
        const src = safeChildPath(unpackedDir, relative);
        fs.copyFileSync(src, target);
        const st = fs.statSync(target);
        manifestFiles[relative] = st.size;
      } else {
        const size = Number(info.size) || 0;
        const offset = dataOffset + Number(info.offset || 0);
        const buf = Buffer.allocUnsafe(size);
        let readTotal = 0;
        while (readTotal < size) {
          const n = fs.readSync(fd, buf, readTotal, size - readTotal, offset + readTotal);
          if (n <= 0) throw new Error(`Truncated ASAR entry: ${relative}`);
          readTotal += n;
        }
        fs.writeFileSync(target, buf);
        if (info.executable && process.platform !== 'win32') {
          try {
            fs.chmodSync(target, 0o755);
          } catch {
            /* ignore */
          }
        }
        manifestFiles[relative] = size;
      }
    }
  } finally {
    fs.closeSync(fd);
  }
  return manifestFiles;
}

function verifyCodeOSSDependencies(directory) {
  const modules = path.join(directory, 'node_modules');
  const manifestPath = path.join(directory, DEPS_MANIFEST);
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const entries = Object.entries(manifest.files || {});
    let count = 0;
    for (const [relative, expectedSize] of entries) {
      const target = safeChildPath(modules, relative);
      const file = fs.statSync(target, { throwIfNoEntry: false });
      if (!file?.isFile() || file.size !== expectedSize) {
        throw new Error(`Code-OSS dependency missing or incomplete: node_modules/${relative}`);
      }
      count++;
    }
    return count;
  }
  const archive = path.join(directory, 'node_modules.asar');
  const { header } = readAsarHeader(archive);
  const entries = [];
  walkAsarEntries(header, '', entries);
  let count = 0;
  for (const { relative, info } of entries) {
    if (info.link) continue;
    const target = safeChildPath(modules, relative);
    const file = fs.statSync(target, { throwIfNoEntry: false });
    // Platform signing can grow an unpacked native binary after ASAR creation.
    const expectedSize = info.unpacked
      ? fs.statSync(path.join(archive + '.unpacked', relative)).size
      : Number(info.size) || 0;
    if (!file?.isFile() || file.size !== expectedSize) {
      throw new Error(`Code-OSS dependency missing or incomplete: node_modules/${relative}`);
    }
    count++;
  }
  return count;
}

function materializeCodeOSSDependencies(directory, { pruneArchive = true } = {}) {
  // Electron's CJS resolver understands node_modules.asar. Native ESM package
  // resolution does not, so a standalone installation needs physical modules.
  const archive = path.join(directory, 'node_modules.asar');
  const modules = path.join(directory, 'node_modules');
  const manifestPath = path.join(directory, DEPS_MANIFEST);
  if (fs.existsSync(archive)) {
    const files = extractAsarToDirectory(archive, modules);
    fs.writeFileSync(manifestPath, JSON.stringify({ version: 1, files }, null, 2) + '\n', 'utf8');
  }
  const count = verifyCodeOSSDependencies(directory);
  if (pruneArchive && fs.existsSync(manifestPath)) {
    fs.rmSync(archive, { force: true });
    fs.rmSync(archive + '.unpacked', { recursive: true, force: true });
  }
  return count;
}

function pruneCodeOSSBloat(directory) {
  // Prune heavy non-essential built-in extensions (e.g. 58.5 MB mermaid preview bundle).
  const redundantExtensions = ['extensions/mermaid-markdown-features'];
  for (const rel of redundantExtensions) {
    const target = path.join(directory, rel);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
    }
  }
}

module.exports = {
  DEPS_MANIFEST,
  extractAsarToDirectory,
  materializeCodeOSSDependencies,
  verifyCodeOSSDependencies,
  pruneCodeOSSBloat,
};
