/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Unified pure KV i18n runtime shared across Node, node-core, TUI, GUI V3 bridge, Main, and bundlers. */
'use strict';

const SUPPORTED_LANGUAGES = Object.freeze(['zh-CN', 'en', 'de'] as const);
const I18N_INDEX_BUCKETS = 64;
const I18N_KEY_CACHE_MAX = 512;
const I18N_PAGE_IDLE_MS = 5000;
const I18N_MISSING = Symbol('i18n.missing');

type Language = (typeof SUPPORTED_LANGUAGES)[number];
type Dictionary = Record<string, string>;
interface LocaleIndexEntry {
  stale: boolean;
  get(key: string): string | undefined | typeof I18N_STALE;
  dispose(): void;
}
interface LocaleIndexDirectory {
  v?: number;
  sourceSize?: number;
  buckets?: Array<[number, number]>;
}

const materialized = new Set<string>();

// Optional bucketed deflated index (built from locales/<lang>.json). Lets the
// Node backend serve t() lookups without parsing 9,000+ unused renderer keys.
const indexCache = new Map<string, LocaleIndexEntry | null>();

// CommonJS caches each dictionary. Keep the public enumerable, writable
// registry for i18nRegister, without parsing unused languages at startup.
const LOCALES: Record<string, Dictionary> = {};
for (const [language, load] of Object.entries({
  'zh-CN': () => require('./locales/zh-CN.json') as Dictionary,
  en: () => require('./locales/en.json') as Dictionary,
  de: () => require('./locales/de.json') as Dictionary,
})) {
  const register = (value: Dictionary): void => {
    materialized.add(language);
    indexCache.get(language)?.dispose?.();
    indexCache.delete(language);
    Object.defineProperty(LOCALES, language, {
      value,
      configurable: true,
      enumerable: true,
      writable: true,
    });
  };
  Object.defineProperty(LOCALES, language, {
    configurable: true,
    enumerable: true,
    get() {
      const dictionary = load();
      register(dictionary);
      return dictionary;
    },
    set: register,
  });
}

function i18nBucket(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (Math.imul(h, 31) + key.charCodeAt(i)) | 0;
  return h & (I18N_INDEX_BUCKETS - 1);
}

function openLocaleIndex(lang: string): LocaleIndexEntry | null {
  if (indexCache.has(lang)) return indexCache.get(lang) ?? null;
  if (typeof __dirname !== 'string' || typeof process === 'undefined' || !process.versions?.node) {
    indexCache.set(lang, null);
    return null;
  }
  try {
    const fs = require('node:fs') as typeof import('node:fs');
    const path = require('node:path') as typeof import('node:path');
    const idxFile = path.join(__dirname, 'locales', lang + '.idx');
    const jsonFile = path.join(__dirname, 'locales', lang + '.json');
    if (!fs.existsSync(idxFile)) {
      indexCache.set(lang, null);
      return null;
    }
    let fd = fs.openSync(idxFile, 'r');
    const ensureFd = (): number => {
      if (fd < 0) fd = fs.openSync(idxFile, 'r');
      return fd;
    };
    const readSlice = (pos: number, length: number): Buffer => {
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
    const closeFd = (): void => {
      if (fd >= 0) {
        try {
          fs.closeSync(fd);
        } catch {
          /* ignore */
        }
        fd = -1;
      }
    };
    try {
      const header = readSlice(0, 16);
      if (header.toString('ascii', 0, 8) !== 'CIBYPI18') throw new Error('Invalid locale index');
      const dir = JSON.parse(
        readSlice(header.readUInt32LE(8), header.readUInt32LE(12)).toString('utf8'),
      ) as LocaleIndexDirectory;
      if (dir.v !== 1 || !Array.isArray(dir.buckets) || dir.buckets.length !== I18N_INDEX_BUCKETS)
        throw new Error('Unsupported locale index');
      if (fs.existsSync(jsonFile) && fs.statSync(jsonFile).size !== dir.sourceSize)
        throw new Error('Stale locale index');
      const idxStat = fs.statSync(idxFile);
      const idxSize = idxStat.size;
      const idxMtimeMs = idxStat.mtimeMs;
      closeFd();
      const pages = new Map<number, Dictionary>();
      const keyCache = new Map<string, string | typeof I18N_MISSING>();
      let idleTimer: ReturnType<typeof setTimeout> | null = null;
      const zlib = require('node:zlib') as typeof import('node:zlib');
      const armIdleRelease = (): void => {
        if (idleTimer) clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
          idleTimer = null;
          pages.clear();
          closeFd();
        }, I18N_PAGE_IDLE_MS);
        idleTimer.unref?.();
      };
      const entry: LocaleIndexEntry = {
        stale: false,
        get(key: string): string | undefined | typeof I18N_STALE {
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
              const bucket = dir.buckets?.[b];
              if (!bucket) throw new Error('Missing locale bucket');
              const [off, len] = bucket;
              page = JSON.parse(
                zlib.inflateRawSync(readSlice(off, len)).toString('utf8'),
              ) as Dictionary;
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
          if (keyCache.size >= I18N_KEY_CACHE_MAX) {
            const first = keyCache.keys().next().value;
            if (first !== undefined) keyCache.delete(first);
          }
          keyCache.set(key, val === undefined ? I18N_MISSING : val);
          return val;
        },
        dispose(): void {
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

function lookupRaw(lang: string, key: string): string | undefined {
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

let activeLanguage: Language = 'zh-CN';

function normalizeLanguage(lang: unknown): Language {
  if (typeof lang !== 'string') return 'zh-CN';
  const raw = lang.trim().toLowerCase();
  if (raw === 'en' || raw.startsWith('en-') || raw.startsWith('en_')) return 'en';
  if (raw === 'de' || raw.startsWith('de-') || raw.startsWith('de_')) return 'de';
  return 'zh-CN';
}

function setLanguage(lang: unknown): Language {
  activeLanguage = normalizeLanguage(lang);
  return activeLanguage;
}

function getLanguage(): Language {
  return activeLanguage;
}

function getDictionary(lang: string = activeLanguage): Dictionary {
  return LOCALES[normalizeLanguage(lang)] || LOCALES['zh-CN'] || {};
}

function getPrefixSlice(prefix: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  const p = prefix.endsWith('.') ? prefix : prefix + '.';
  for (const lang of SUPPORTED_LANGUAGES) {
    const src = LOCALES[lang] || {};
    const slice: Record<string, string> = {};
    for (const [k, v] of Object.entries(src)) {
      if (k.startsWith(p)) slice[k.slice(p.length)] = v;
    }
    out[lang] = slice;
  }
  return out;
}

function fill(template: unknown, params: unknown): unknown {
  if (!params || typeof template !== 'string') return template;
  const values = params as Record<string, unknown>;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(values, name) && values[name] !== undefined
      ? String(values[name])
      : whole,
  );
}

function translate(lang: string, key: string, second?: unknown, third?: unknown): string {
  const norm = normalizeLanguage(lang);
  const params = second && typeof second === 'object' ? second : third;
  let value = lookupRaw(norm, key);
  if (value === undefined && norm !== 'zh-CN') {
    value = lookupRaw('zh-CN', key);
  }
  if (value === undefined) {
    value = typeof second === 'string' ? second : key || '';
  }
  const filled = params ? fill(value, params) : value;
  return typeof filled === 'string' ? filled : String(filled ?? '');
}

function t(key: string, second?: unknown, third?: unknown): string {
  return translate(activeLanguage, key, second, third);
}

function createTranslator(
  getLang: () => string,
): (key: string, second?: unknown, third?: unknown) => string {
  return (key, second, third) => translate(getLang(), key, second, third);
}

export {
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
