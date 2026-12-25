/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Unified pure KV i18n runtime shared across Node, node-core, TUI, GUI V3 bridge, Main, and bundlers. */
'use strict';

const SUPPORTED_LANGUAGES = Object.freeze(['zh-CN', 'en', 'de']);
const I18N_INDEX_BUCKETS = 64;
const I18N_KEY_CACHE_MAX = 512;
const I18N_PAGE_IDLE_MS = 5000;
const I18N_MISSING = Symbol('i18n.missing');

const materialized = new Set();

// Optional bucketed deflated index (built from locales/<lang>.json). Lets the
// Node backend serve t() lookups without parsing 9,000+ unused renderer keys.
const indexCache = new Map();

// CommonJS caches each dictionary. Keep the public enumerable, writable
// registry for i18nRegister, without parsing unused languages at startup.
const LOCALES = {};
for (const [language, load] of Object.entries({
  'zh-CN': () => require('./locales/zh-CN.json'),
  en: () => require('./locales/en.json'),
  de: () => require('./locales/de.json'),
})) {
  const register = (value) => {
    materialized.add(language);
    indexCache.get(language)?.dispose?.();
    indexCache.delete(language);
    Object.defineProperty(LOCALES, language, {
      value, configurable: true, enumerable: true, writable: true,
    });
  };
  Object.defineProperty(LOCALES, language, {
    configurable: true, enumerable: true,
    get() {
      const dictionary = load();
      register(dictionary);
      return dictionary;
    },
    set: register,
  });
}

function i18nBucket(key) {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 31) + key.charCodeAt(i)) | 0;
  return h & (I18N_INDEX_BUCKETS - 1);
}

function openLocaleIndex(lang) {
  if (indexCache.has(lang)) return indexCache.get(lang);
  if (typeof __dirname !== 'string' || typeof process === 'undefined' || !process.versions?.node) {
    indexCache.set(lang, null);
    return null;
  }
  try {
    const fs = require('node:fs');
    const path = require('node:path');
    const idxFile = path.join(__dirname, 'locales', lang + '.idx');
    const jsonFile = path.join(__dirname, 'locales', lang + '.json');
    if (!fs.existsSync(idxFile)) {
      indexCache.set(lang, null);
      return null;
    }
    let fd = fs.openSync(idxFile, 'r');
    const ensureFd = () => {
      if (fd < 0) fd = fs.openSync(idxFile, 'r');
      return fd;
    };
    const readSlice = (pos, length) => {
      const handle = ensureFd();
      const buf = Buffer.allocUnsafe(length);
      let at = 0;
      while (at < length) {
        const n = fs.readSync(handle, buf, at, length - at, pos + at);
        if (n === 0) throw new Error('Truncated locale index');
        at += n;
      }
      return buf;
    };
    const closeFd = () => {
      if (fd >= 0) {
        try { fs.closeSync(fd); } catch {}
        fd = -1;
      }
    };
    try {
      const header = readSlice(0, 16);
      if (header.toString('ascii', 0, 8) !== 'CIBYPI18') throw new Error('Invalid locale index');
      const dir = JSON.parse(readSlice(header.readUInt32LE(8), header.readUInt32LE(12)).toString('utf8'));
      if (dir.v !== 1 || !Array.isArray(dir.buckets) || dir.buckets.length !== I18N_INDEX_BUCKETS)
        throw new Error('Unsupported locale index');
      if (fs.existsSync(jsonFile) && fs.statSync(jsonFile).size !== dir.sourceSize)
        throw new Error('Stale locale index');
      const idxStat = fs.statSync(idxFile);
      const idxSize = idxStat.size;
      const idxMtimeMs = idxStat.mtimeMs;
      closeFd();
      const pages = new Map();
      const keyCache = new Map();
      let idleTimer = null;
      const zlib = require('node:zlib');
      const armIdleRelease = () => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          idleTimer = null;
          pages.clear();
          closeFd();
        }, I18N_PAGE_IDLE_MS);
        idleTimer.unref?.();
      };
      const entry = {
        stale: false,
        get(key) {
          if (keyCache.has(key)) {
            const cached = keyCache.get(key);
            return cached === I18N_MISSING ? undefined : cached;
          }
          const b = i18nBucket(key);
          let page = pages.get(b);
          if (!page) {
            try {
              const cur = fs.statSync(idxFile);
              if (cur.size !== idxSize || cur.mtimeMs !== idxMtimeMs) {
                throw new Error('Locale index updated on disk');
              }
              const [off, len] = dir.buckets[b];
              page = JSON.parse(zlib.inflateRawSync(readSlice(off, len)).toString('utf8'));
              pages.set(b, page);
              armIdleRelease();
            } catch {
              // Locale index changed on disk (e.g. live dev rebuild); invalidate & signal reload.
              entry.stale = true;
              entry.dispose();
              if (indexCache.get(lang) === entry) indexCache.delete(lang);
              return I18N_STALE;
            }
          }
          const val = Object.prototype.hasOwnProperty.call(page, key) ? page[key] : undefined;
          if (keyCache.size >= I18N_KEY_CACHE_MAX) keyCache.delete(keyCache.keys().next().value);
          keyCache.set(key, val === undefined ? I18N_MISSING : val);
          return val;
        },
        dispose() {
          if (idleTimer) {
            clearTimeout(idleTimer);
            idleTimer = null;
          }
          pages.clear();
          keyCache.clear();
          closeFd();
        },
      };
      indexCache.set(lang, entry);
      return entry;
    } catch {
      closeFd();
      indexCache.set(lang, null);
      return null;
    }
  } catch {
    indexCache.set(lang, null);
    return null;
  }
}

const I18N_STALE = Symbol('i18n-stale');

function lookupRaw(lang, key) {
  if (!key) return undefined;
  if (materialized.has(lang)) {
    const dict = LOCALES[lang];
    return dict && Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
  }
  const idx = openLocaleIndex(lang);
  if (idx) {
    const hit = idx.get(key);
    if (hit !== I18N_STALE) return hit;
    // Index was replaced on disk; reopen once cleanly before falling back to JSON.
    const fresh = openLocaleIndex(lang);
    if (fresh) {
      const retry = fresh.get(key);
      if (retry !== I18N_STALE) return retry;
    }
  }
  const dict = LOCALES[lang];
  return dict && Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : undefined;
}

let activeLanguage = 'zh-CN';

function normalizeLanguage(lang) {
  if (typeof lang !== 'string') return 'zh-CN';
  const raw = lang.trim().toLowerCase();
  if (raw === 'en' || raw.startsWith('en-') || raw.startsWith('en_')) return 'en';
  if (raw === 'de' || raw.startsWith('de-') || raw.startsWith('de_')) return 'de';
  return 'zh-CN';
}

function setLanguage(lang) {
  activeLanguage = normalizeLanguage(lang);
  return activeLanguage;
}

function getLanguage() {
  return activeLanguage;
}

function getDictionary(lang = activeLanguage) {
  return LOCALES[normalizeLanguage(lang)] || LOCALES['zh-CN'] || {};
}

function getPrefixSlice(prefix) {
  const out = {};
  const p = prefix.endsWith('.') ? prefix : prefix + '.';
  for (const lang of SUPPORTED_LANGUAGES) {
    const src = LOCALES[lang] || {};
    const slice = {};
    for (const [k, v] of Object.entries(src)) {
      if (k.startsWith(p)) slice[k.slice(p.length)] = v;
    }
    out[lang] = slice;
  }
  return out;
}

function fill(template, params) {
  if (!params || typeof template !== 'string') return template;
  return template.replace(/\{(\w+)\}/g, (whole, name) =>
    Object.prototype.hasOwnProperty.call(params, name) && params[name] !== undefined
      ? String(params[name])
      : whole,
  );
}

function translate(lang, key, second, third) {
  const norm = normalizeLanguage(lang);
  const params = second && typeof second === 'object' ? second : third;
  let value = lookupRaw(norm, key);
  if (value === undefined && norm !== 'zh-CN') {
    value = lookupRaw('zh-CN', key);
  }
  if (value === undefined) {
    value = typeof second === 'string' ? second : key || '';
  }
  return params ? fill(value, params) : value;
}

function t(key, second, third) {
  return translate(activeLanguage, key, second, third);
}

function createTranslator(getLang) {
  return (key, second, third) => translate(getLang(), key, second, third);
}

module.exports = {
  SUPPORTED_LANGUAGES,
  LOCALES,
  normalizeLanguage,
  setLanguage,
  getLanguage,
  getDictionary,
  getPrefixSlice,
  fill,
  translate,
  t,
  createTranslator,
};
