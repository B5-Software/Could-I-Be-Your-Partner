/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const shared = require('../shared/i18n.cjs');

function dictionary(language) {
  return shared.getDictionary(shared.normalizeLanguage(language));
}

function createLocale(send) {
  let language = 'zh-CN';
  const translate = (key, params) => shared.translate(language, key, params);
  function setLanguage(value) {
    const next = shared.normalizeLanguage(value);
    shared.setLanguage(next);
    if (next === language) return;
    language = next;
    send({ type: 'ui_locale', language });
  }
  function write(frame) {
    send(frame);
  }
  return { setLanguage, write, translate, t: translate, getLanguage: () => language };
}

module.exports = { createLocale, dictionary, t: shared.t, translate: shared.translate };
