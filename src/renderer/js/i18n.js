/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * Pure flat KV i18n runtime — supports zh-CN, en, de.
 * All UI strings live in src/shared/locales/{zh-CN,en,de}.json and are emitted
 * to src/renderer/js/i18n/{zh-CN,en,de}.js by scripts/lib/i18n-build.cjs.
 */

const I18N_SUPPORTED_LANGUAGES = [
  { value: 'zh-CN', get label() { return t('ui.language.zhCN'); } },
  { value: 'en', label: 'English' },
  { value: 'de', label: 'Deutsch' },
];

const I18N_TRANSLATIONS = {};
let _i18nLang = 'zh-CN';
let _i18nDict = {};
let _i18nInitCalled = false;

function _i18nNormalize(lang) {
  if (typeof lang !== 'string') return 'zh-CN';
  const raw = lang.trim().toLowerCase();
  if (raw === 'en' || raw.startsWith('en-') || raw.startsWith('en_')) return 'en';
  if (raw === 'de' || raw.startsWith('de-') || raw.startsWith('de_')) return 'de';
  return 'zh-CN';
}

function _i18nFill(str, params) {
  if (!params || typeof str !== 'string') return str;
  return str.replace(/\{(\w+)\}/g, (m, k) =>
    Object.prototype.hasOwnProperty.call(params, k) && params[k] !== undefined
      ? String(params[k])
      : m,
  );
}

function _i18nLookup(key) {
  if (!key) return undefined;
  if (Object.prototype.hasOwnProperty.call(_i18nDict, key)) return _i18nDict[key];
  const zh = I18N_TRANSLATIONS['zh-CN'];
  if (zh && Object.prototype.hasOwnProperty.call(zh, key)) return zh[key];
  return undefined;
}

/**
 * Initialise i18n from saved settings. Called once at app startup.
 * @param {string} lang  Language code: 'zh-CN' | 'en' | 'de'
 */
function i18nInit(lang) {
  _i18nInitCalled = true;
  i18nSetLanguage(lang || 'zh-CN');
}

/**
 * Switch active language at runtime.
 * Dispatches a 'languagechange' CustomEvent on window so listeners can react.
 */
function i18nSetLanguage(lang) {
  _i18nLang = _i18nNormalize(lang);
  _i18nDict = I18N_TRANSLATIONS[_i18nLang] || I18N_TRANSLATIONS['zh-CN'] || {};
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = _i18nLang;
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('languagechange', { detail: { lang: _i18nLang } }));
  }
  if (typeof document !== 'undefined' && document.body) {
    i18nApplyToDOM();
  }
}

function i18nGetLanguage() {
  return _i18nLang;
}

/**
 * Translate a flat dotted KV key.
 * @param {string} key  Translation key (e.g. 'ui.sidebar.chat')
 * @param {object} [params]  { placeholder: value } for {placeholder} substitution.
 * @returns {string}  Translated string, or key if missing.
 */
function t(key, params) {
  if (!key) return '';
  const val = _i18nLookup(key);
  const resolved = typeof val === 'string' ? val : key;
  return params && typeof params === 'object' ? _i18nFill(resolved, params) : resolved;
}

function _i18nIsUntitledTitle(text) {
  const trimmed = (text || '').trim();
  if (!trimmed) return true;
  for (const l of I18N_SUPPORTED_LANGUAGES) {
    const u = I18N_TRANSLATIONS[l.value]?.['ui.titlebar.untitledConversation'];
    if (u && trimmed === u.trim()) return true;
  }
  return false;
}

/**
 * Apply translations to all [data-i18n*] elements under root.
 */
function i18nApplyToDOM(root) {
  if (typeof document === 'undefined') return;
  const scope = root || document;
  if (!scope || typeof scope.querySelectorAll !== 'function') return;

  scope.querySelectorAll('[data-i18n]').forEach((el) => {
    if (el.closest?.('[data-i18n-nooverride]')) return;
    if (el.id === 'titlebar-title') {
      if (el.dataset?.customTitle === '1') return;
      if (!_i18nIsUntitledTitle(el.textContent)) return;
    }
    if (el.id === 'agent-status' && el.classList?.contains('working')) return;
    const key = el.getAttribute('data-i18n');
    const val = _i18nLookup(key);
    if (typeof val === 'string' && el.textContent !== val) {
      el.textContent = val;
    }
  });

  scope.querySelectorAll('[data-i18n-html]').forEach((el) => {
    if (el.closest?.('[data-i18n-nooverride]')) return;
    const key = el.getAttribute('data-i18n-html');
    const val = _i18nLookup(key);
    if (typeof val === 'string' && el.innerHTML !== val) {
      el.innerHTML = val;
    }
  });

  for (const attr of ['placeholder', 'title', 'aria-label', 'alt']) {
    const dataAttr = 'data-i18n-' + attr;
    scope.querySelectorAll('[' + dataAttr + ']').forEach((el) => {
      if (el.closest?.('[data-i18n-nooverride]')) return;
      const key = el.getAttribute(dataAttr);
      const val = _i18nLookup(key);
      if (typeof val === 'string' && el.getAttribute(attr) !== val) {
        el.setAttribute(attr, val);
      }
    });
  }
}

/**
 * Register a flat KV translation dictionary for a language.
 * Called by generated i18n/{zh-CN,en,de}.js scripts at load time.
 */
function i18nRegister(lang, dict) {
  const norm = _i18nNormalize(lang);
  I18N_TRANSLATIONS[norm] = dict || {};
  if (_i18nLang === norm) {
    _i18nDict = I18N_TRANSLATIONS[norm];
    if (typeof document !== 'undefined' && document.body) {
      i18nApplyToDOM();
    }
  }
}

/**
 * Returns the localized LLM system prompt for the given mode.
 * Delegates to window.CIBYP_AGENT_PROMPTS (src/shared/locales/agent-prompts.js).
 */
function i18nGetSystemPrompt(mode, fallbackPrompt, params) {
  if (_i18nLang === 'zh-CN') return fallbackPrompt;
  const prompts =
    (typeof window !== 'undefined' && window.CIBYP_AGENT_PROMPTS?.[_i18nLang]) ||
    (typeof globalThis !== 'undefined' && globalThis.CIBYP_AGENT_PROMPTS?.[_i18nLang]);
  if (prompts && prompts[mode]) {
    const val = prompts[mode];
    return typeof val === 'function' ? val(params || {}) : val;
  }
  return fallbackPrompt;
}

/**
 * Returns the localized description for a tool from tool.desc.<toolName>.
 */
function i18nGetToolDesc(toolName, fallbackDesc) {
  const val = _i18nLookup('tool.desc.' + toolName);
  if (typeof val === 'string' && (_i18nLang !== 'zh-CN' || !fallbackDesc)) return val;
  return fallbackDesc !== undefined ? fallbackDesc : typeof val === 'string' ? val : toolName;
}

/**
 * Returns the localized tool schema description from agent.toolSchema.<toolName>,
 * falling back to tool.desc.<toolName>.
 */
function i18nGetToolSchemaDesc(toolName, fallbackDesc) {
  if (_i18nLang === 'zh-CN') return fallbackDesc;
  const schema = _i18nLookup('agent.toolSchema.' + toolName);
  if (typeof schema === 'string') return schema;
  const desc = _i18nLookup('tool.desc.' + toolName);
  if (typeof desc === 'string') return desc;
  return fallbackDesc;
}

/**
 * Returns the localized category label from tool.category.<category>.
 */
function i18nGetCategory(category, fallback) {
  if (_i18nLang === 'zh-CN') return fallback || category;
  const val = _i18nLookup('tool.category.' + category);
  if (typeof val === 'string') return val;
  return fallback || category;
}

/**
 * Returns a localized tool return / error message from agent.toolReturn.<key>.
 */
function i18nToolReturn(key, fallback, params) {
  if (_i18nLang === 'zh-CN' || !key) {
    return params ? _i18nFill(fallback, params) : fallback;
  }
  const val = _i18nLookup('agent.toolReturn.' + key);
  const str = typeof val === 'string' ? val : fallback;
  return params ? _i18nFill(str, params) : str;
}

/**
 * Strip thinking tags (<think>, <reasoning>, <reasoning_content>, <thought>, <reflection>)
 * from LLM output, including unclosed trailing tags.
 */
function stripThinkingTags(text) {
  if (!text || typeof text !== 'string') return text;
  text = text.replace(
    /<((?:think|reasoning|reasoning_content|thought|reflection))\b[\s\S]*?<\/\1>/gi,
    '',
  );
  text = text.replace(/<(?:think|reasoning|reasoning_content|thought|reflection)\b[\s\S]*$/gi, '');
  return text;
}

window.i18nInit = i18nInit;
window.i18nSetLanguage = i18nSetLanguage;
window.i18nGetLanguage = i18nGetLanguage;
window.t = t;
window.i18nApplyToDOM = i18nApplyToDOM;
window.i18nRegister = i18nRegister;
window.i18nGetSystemPrompt = i18nGetSystemPrompt;
window.i18nGetToolDesc = i18nGetToolDesc;
window.i18nGetToolSchemaDesc = i18nGetToolSchemaDesc;
window.i18nGetCategory = i18nGetCategory;
window.i18nToolReturn = i18nToolReturn;
window.I18N_SUPPORTED_LANGUAGES = I18N_SUPPORTED_LANGUAGES;
window.I18N_TRANSLATIONS = I18N_TRANSLATIONS;
window.stripThinkingTags = stripThinkingTags;

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  const _autoApply = () => {
    if (_i18nInitCalled) return;
    let saved = 'zh-CN';
    try {
      saved = localStorage.getItem('cibyp.language') || 'zh-CN';
    } catch {}
    i18nSetLanguage(saved);
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _autoApply, { once: true });
  } else {
    _autoApply();
  }
}
