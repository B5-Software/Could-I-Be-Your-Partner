/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Validates canonical KV locales and emits deterministic browser scripts + CodeOSS NLS bundles. */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const LANGS = ['zh-CN', 'en', 'de'];
const I18N_INDEX_BUCKETS = 64;

function i18nBucket(key) {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 31) + key.charCodeAt(i)) | 0;
  return h & (I18N_INDEX_BUCKETS - 1);
}

function writeLocaleIndex(root, lang, dict) {
  const srcFile = path.join(root, 'src/shared/locales', lang + '.json');
  const outFile = path.join(root, 'src/shared/locales', lang + '.idx');
  const sourceSize = fs.statSync(srcFile).size;
  const parts = Array.from({ length: I18N_INDEX_BUCKETS }, () => ({}));
  for (const [k, v] of Object.entries(dict)) parts[i18nBucket(k)][k] = v;
  const header = Buffer.alloc(16);
  header.write('CIBYPI18', 0, 'ascii');
  let offset = header.length;
  const buckets = [];
  const chunks = [header];
  for (const part of parts) {
    const bytes = zlib.deflateRawSync(JSON.stringify(part), { level: 6 });
    buckets.push([offset, bytes.length]);
    chunks.push(bytes);
    offset += bytes.length;
  }
  const directory = Buffer.from(JSON.stringify({ v: 1, sourceSize, buckets }));
  header.writeUInt32LE(offset, 8);
  header.writeUInt32LE(directory.length, 12);
  chunks.push(directory);
  const full = Buffer.concat(chunks);
  if (fs.existsSync(outFile)) {
    try {
      const existing = fs.readFileSync(outFile);
      if (existing.equals(full)) return;
    } catch {
      /* rewrite */
    }
  }
  fs.writeFileSync(outFile, full);
}

function placeholders(str) {
  return [...new Set([...String(str).matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();
}

function readLocale(root, lang) {
  const file = path.join(root, 'src/shared/locales', lang + '.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function validateLocales(dicts) {
  const baseKeys = Object.keys(dicts['zh-CN']).sort();
  const baseSet = new Set(baseKeys);
  const errors = [];
  for (const lang of LANGS) {
    const d = dicts[lang];
    const keys = Object.keys(d).sort();
    for (const k of baseKeys) {
      if (!Object.prototype.hasOwnProperty.call(d, k)) errors.push(`missing key [${lang}]: ${k}`);
    }
    for (const k of keys) {
      if (!baseSet.has(k)) errors.push(`extra key [${lang}]: ${k}`);
      if (typeof d[k] !== 'string') errors.push(`non-string value [${lang}]: ${k}`);
    }
  }
  for (const k of baseKeys) {
    const expected = placeholders(dicts['zh-CN'][k]).join(',');
    for (const lang of ['en', 'de']) {
      if (typeof dicts[lang][k] !== 'string') continue;
      const actual = placeholders(dicts[lang][k]).join(',');
      if (actual !== expected) {
        errors.push(`placeholder mismatch [${lang}] ${k}: expected {${expected}}, got {${actual}}`);
      }
    }
  }
  if (errors.length) {
    throw new Error(
      `Locale validation failed (${errors.length}):\n` + errors.slice(0, 30).join('\n'),
    );
  }
  return baseKeys;
}

function sortedDict(obj, keys) {
  const out = {};
  for (const k of keys) out[k] = obj[k];
  return out;
}

function buildI18nArtifacts(root, opts = {}) {
  const dicts = Object.fromEntries(LANGS.map((lang) => [lang, readLocale(root, lang)]));
  const keys = validateLocales(dicts);
  if (opts.validateOnly) return { count: keys.length };

  const outDir = path.join(root, 'src/renderer/js/i18n');
  fs.mkdirSync(outDir, { recursive: true });
  for (const lang of LANGS) {
    const sorted = sortedDict(dicts[lang], keys);
    writeLocaleIndex(root, lang, sorted);
    const payload = JSON.stringify(sorted, null, 2);
    const content =
      `/* SPDX-License-Identifier: GPL-3.0-or-later */\n` +
      `/* Generated from src/shared/locales/${lang}.json — do not edit directly. */\n` +
      `if (typeof i18nRegister === 'function') i18nRegister(${JSON.stringify(lang)}, ${payload});\n`;
    fs.writeFileSync(path.join(outDir, `${lang}.js`), content);
  }

  // Sync CodeOSS package.nls*.json whenever ext.codeoss.pkg.* keys are present
  const pkgKeys = keys.filter((k) => k.startsWith('ext.codeoss.pkg.'));
  if (pkgKeys.length) {
    const extDir = path.join(root, 'integrations/codeoss/extension');
    const targets = [
      ['en', 'package.nls.json'],
      ['zh-CN', 'package.nls.zh-cn.json'],
      ['de', 'package.nls.de.json'],
    ];
    for (const [lang, file] of targets) {
      const nls = {};
      for (const k of pkgKeys) {
        nls[k] = dicts[lang][k];
      }
      fs.writeFileSync(path.join(extDir, file), JSON.stringify(nls, null, 2) + '\n');
    }
  }
  return { count: keys.length };
}

module.exports = { buildI18nArtifacts, validateLocales, readLocale, LANGS };
