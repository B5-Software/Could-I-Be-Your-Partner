/* SPDX-License-Identifier: GPL-3.0-or-later */
export type Language = 'zh-CN' | 'en' | 'de';

type FlatDict = Record<string, string>;

declare global {
  interface Window {
    I18N_TRANSLATIONS?: Partial<Record<Language, FlatDict>>;
    i18nGetLanguage?: () => string;
  }
}

const exactCache = new WeakMap<FlatDict, Map<string, Record<string, string>>>();

export function normalizeLanguage(lang?: string | null): Language {
  if (typeof lang !== 'string') return 'zh-CN';
  const raw = lang.trim().toLowerCase();
  if (raw === 'en' || raw.startsWith('en-') || raw.startsWith('en_')) return 'en';
  if (raw === 'de' || raw.startsWith('de-') || raw.startsWith('de_')) return 'de';
  return 'zh-CN';
}

export function activeLanguage(): Language {
  if (typeof window !== 'undefined') {
    if (typeof window.i18nGetLanguage === 'function') {
      return normalizeLanguage(window.i18nGetLanguage());
    }
    if (typeof document !== 'undefined' && document.documentElement?.lang) {
      return normalizeLanguage(document.documentElement.lang);
    }
  }
  return 'zh-CN';
}

function fill(template: string, params?: Record<string, string | number>): string {
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : whole,
  );
}

export function t(key: string, params?: Record<string, string | number>, lang?: string): string {
  const target = lang ? normalizeLanguage(lang) : activeLanguage();
  const dicts = typeof window !== 'undefined' ? window.I18N_TRANSLATIONS : undefined;
  const value = dicts?.[target]?.[key] ?? dicts?.['zh-CN']?.[key] ?? key;
  return fill(value, params);
}

export function hasPanelKey(domain: string, subKey: string, lang?: string): boolean {
  const fullKey = `panel.${domain}.${subKey}`;
  const target = lang ? normalizeLanguage(lang) : activeLanguage();
  const dicts = typeof window !== 'undefined' ? window.I18N_TRANSLATIONS : undefined;
  return (
    Object.prototype.hasOwnProperty.call(dicts?.[target] ?? {}, fullKey) ||
    Object.prototype.hasOwnProperty.call(dicts?.['zh-CN'] ?? {}, fullKey)
  );
}

export function panelText(
  domain: string,
  subKey: string,
  lang?: string,
  params?: Record<string, string | number>,
): string {
  const fullKey = `panel.${domain}.${subKey}`;
  const target = lang ? normalizeLanguage(lang) : activeLanguage();
  const dicts = typeof window !== 'undefined' ? window.I18N_TRANSLATIONS : undefined;
  const value = dicts?.[target]?.[fullKey] ?? dicts?.['zh-CN']?.[fullKey] ?? subKey;
  return fill(value, params);
}

export function panelGetter(
  domain: string,
  lang?: string,
): (key: string, params?: Record<string, string | number>) => string {
  return (key, params) => panelText(domain, key, lang, params);
}

export function panelLabels(domain: string, lang?: string): Record<string, string> {
  const target = lang ? normalizeLanguage(lang) : activeLanguage();
  const dicts = typeof window !== 'undefined' ? window.I18N_TRANSLATIONS : undefined;
  const active = dicts?.[target];
  const zh = dicts?.['zh-CN'];
  const cacheKey = `${target}:${domain}`;
  const bucket = active ?? zh;
  if (bucket) {
    let map = exactCache.get(bucket);
    if (!map) {
      map = new Map();
      exactCache.set(bucket, map);
    }
    const cached = map.get(cacheKey);
    if (cached) return cached;
    const prefix = `panel.${domain}.`;
    const out: Record<string, string> = Object.create(null);
    if (zh) {
      for (const [k, v] of Object.entries(zh)) {
        if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
      }
    }
    if (active && active !== zh) {
      for (const [k, v] of Object.entries(active)) {
        if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
      }
    }
    map.set(cacheKey, out);
    return out;
  }
  return Object.create(null);
}
