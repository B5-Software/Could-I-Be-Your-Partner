/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

import { normalizeLanguage, translate } from './i18n.cjs';

function superText(language: string, key: string): string {
  const lang = normalizeLanguage(language);
  const errKey = 'panel.superAgent.err.' + key;
  const errVal = translate(lang, errKey);
  if (errVal !== errKey) return errVal;
  const fullKey = 'panel.superAgent.' + key;
  const val = translate(lang, fullKey);
  return val !== fullKey ? val : key;
}

export { superText };
