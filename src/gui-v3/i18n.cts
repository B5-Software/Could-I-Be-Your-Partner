/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const shared = require('../shared/i18n.cjs');

function dictionary(language: string): Record<string, unknown> {
  return shared.getDictionary(shared.normalizeLanguage(language));
}

function createLocale(send: (value: Record<string, unknown>) => void) {
  let language = 'zh-CN';
  const translate = (key: string, params?: Record<string, unknown>) =>
    shared.translate(language, key, params);
  function setLanguage(value: string): void {
    const next = shared.normalizeLanguage(value);
    shared.setLanguage(next);
    if (next === language) return;
    language = next;
    send({ type: 'ui_locale', language });
  }
  function write(frame: Record<string, unknown>): void {
    send(frame);
  }
  return { setLanguage, write, translate, t: translate, getLanguage: () => language };
}

module.exports = { createLocale, dictionary, t: shared.t, translate: shared.translate };
