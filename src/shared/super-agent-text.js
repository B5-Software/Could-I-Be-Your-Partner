/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { normalizeLanguage, translate } = require('./i18n.cjs');

function superText(language, key) {
  const lang = normalizeLanguage(language);
  const errKey = 'panel.superAgent.err.' + key;
  const errVal = translate(lang, errKey);
  if (errVal !== errKey) return errVal;
  const fullKey = 'panel.superAgent.' + key;
  const val = translate(lang, fullKey);
  return val !== fullKey ? val : key;
}

module.exports = { superText };
