/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * TUI i18n wrapper backed directly by the canonical unified KV locale store
 * (src/shared/i18n.cjs -> src/shared/locales/{zh-CN,en,de}.json).
 */

'use strict';

const shared = require('../shared/i18n.cjs');

let globalTranslator = null;

function setLanguage(lang) {
  return shared.setLanguage(lang);
}

function getLanguage() {
  return shared.getLanguage();
}

function setGlobalTranslator(fn) {
  globalTranslator = typeof fn === 'function' ? fn : null;
}

function fill(template, params) {
  return shared.fill(template, params);
}

function panel(domain, lang = getLanguage()) {
  const norm = shared.normalizeLanguage(lang);
  const dict = shared.getDictionary(norm);
  const zhDict = shared.getDictionary('zh-CN');
  const prefix = 'panel.' + domain + '.';
  const out = Object.create(null);
  for (const [k, v] of Object.entries(zhDict)) {
    if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
  }
  if (norm !== 'zh-CN') {
    for (const [k, v] of Object.entries(dict)) {
      if (k.startsWith(prefix)) out[k.slice(prefix.length)] = v;
    }
  }
  return out;
}

function t(key, second, third) {
  const params = second && typeof second === 'object' ? second : third;
  const lang = getLanguage();
  const dict = shared.getDictionary(lang);
  if (key && Object.prototype.hasOwnProperty.call(dict, key)) {
    return params ? fill(dict[key], params) : dict[key];
  }
  const zhDict = shared.getDictionary('zh-CN');
  if (key && Object.prototype.hasOwnProperty.call(zhDict, key)) {
    return params ? fill(zhDict[key], params) : zhDict[key];
  }
  if (globalTranslator) {
    try {
      const value = globalTranslator(key, second, third);
      if (typeof value === 'string' && value !== key && value !== second) return value;
    } catch {
      /* ignore unavailable global translator */
    }
  }
  if (typeof second === 'string') return params ? fill(second, params) : second;
  return key || '';
}

module.exports = { t, setLanguage, getLanguage, setGlobalTranslator, fill, panel };
