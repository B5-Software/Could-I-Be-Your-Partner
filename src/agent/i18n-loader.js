/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * Node-side (headless / agent core) i18n adapter wrapping the canonical flat KV
 * store (src/shared/i18n.cjs) and dynamic LLM prompt builders
 * (src/shared/locales/agent-prompts.js).
 */

'use strict';

const shared = require('../shared/i18n.cjs');
const AGENT_PROMPTS = require('../shared/locales/agent-prompts.js');

const EXPORTS = [
  't',
  'i18nInit',
  'i18nSetLanguage',
  'i18nGetLanguage',
  'i18nRegister',
  'i18nGetSystemPrompt',
  'i18nGetToolDesc',
  'i18nGetToolSchemaDesc',
  'i18nGetCategory',
  'i18nToolReturn',
  'stripThinkingTags',
];

let cached = null;

function stripThinkingTags(text) {
  if (!text || typeof text !== 'string') return text;
  text = text.replace(
    /<((?:think|reasoning|reasoning_content|thought|reflection))\b[\s\S]*?<\/\1>/gi,
    '',
  );
  text = text.replace(/<(?:think|reasoning|reasoning_content|thought|reflection)\b[\s\S]*$/gi, '');
  return text;
}

function loadI18n() {
  if (cached) return cached;

  const lookup = (key) => {
    const lang = shared.getLanguage();
    const dict = shared.LOCALES[lang];
    if (key && dict && Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
    const zh = shared.LOCALES['zh-CN'];
    if (key && zh && Object.prototype.hasOwnProperty.call(zh, key)) return zh[key];
    return undefined;
  };

  const api = {
    t(key, second, third) {
      return shared.translate(shared.getLanguage(), key, second, third);
    },
    i18nInit(lang) {
      return shared.setLanguage(lang || 'zh-CN');
    },
    i18nSetLanguage(lang) {
      return shared.setLanguage(lang);
    },
    i18nGetLanguage() {
      return shared.getLanguage();
    },
    i18nRegister(lang, dict) {
      const norm = shared.normalizeLanguage(lang);
      shared.LOCALES[norm] = dict || {};
    },
    i18nGetSystemPrompt(mode, fallbackPrompt, params) {
      const lang = shared.getLanguage();
      if (lang === 'zh-CN') return fallbackPrompt;
      const prompts = AGENT_PROMPTS?.[lang];
      if (prompts && prompts[mode]) {
        const val = prompts[mode];
        return typeof val === 'function' ? val(params || {}) : val;
      }
      return fallbackPrompt;
    },
    i18nGetToolDesc(toolName, fallbackDesc) {
      const val = lookup('tool.desc.' + toolName);
      if (typeof val === 'string' && (shared.getLanguage() !== 'zh-CN' || !fallbackDesc)) {
        return val;
      }
      return fallbackDesc !== undefined ? fallbackDesc : typeof val === 'string' ? val : toolName;
    },
    i18nGetToolSchemaDesc(toolName, fallbackDesc) {
      if (shared.getLanguage() === 'zh-CN') return fallbackDesc;
      const schema = lookup('agent.toolSchema.' + toolName);
      if (typeof schema === 'string') return schema;
      const desc = lookup('tool.desc.' + toolName);
      if (typeof desc === 'string') return desc;
      return fallbackDesc;
    },
    i18nGetCategory(category, fallback) {
      if (shared.getLanguage() === 'zh-CN') return fallback || category;
      const val = lookup('tool.category.' + category);
      if (typeof val === 'string') return val;
      return fallback || category;
    },
    i18nToolReturn(key, fallback, params) {
      if (shared.getLanguage() === 'zh-CN' || !key) {
        return params ? shared.fill(fallback, params) : fallback;
      }
      const val = lookup('agent.toolReturn.' + key);
      const str = typeof val === 'string' ? val : fallback;
      return params ? shared.fill(str, params) : str;
    },
    stripThinkingTags,
  };

  cached = api;
  return api;
}

module.exports = { loadI18n, EXPORTS };
