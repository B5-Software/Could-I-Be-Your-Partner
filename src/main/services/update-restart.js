/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { normalizeLanguage, translate } = require('../../shared/i18n.cjs');

function restartDenial(error, language = 'en') {
  const key =
    typeof error?.message === 'string' && error.message.startsWith('UPDATE_TRADING_')
      ? error.message
      : 'UPDATE_TRADING_CHECK_FAILED';
  const fullKey = 'panel.updateRestart.' + key;
  const translated = translate(normalizeLanguage(language), fullKey);
  const reason = translated !== fullKey ? key : 'UPDATE_TRADING_CHECK_FAILED';
  return {
    restartIssue: reason,
    error: translate(normalizeLanguage(language), 'panel.updateRestart.' + reason),
  };
}

module.exports = { restartDenial };
