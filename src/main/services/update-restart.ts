/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { normalizeLanguage, translate } = require('../../shared/i18n.cjs') as {
  normalizeLanguage(language: unknown): string;
  translate(language: string, key: string, second?: unknown, third?: unknown): string;
};

function restartDenial(error: unknown, language = 'en'): { restartIssue: string; error: string } {
  const key =
    typeof (error as { message?: unknown } | null | undefined)?.message === 'string' &&
    (error as { message: string }).message.startsWith('UPDATE_TRADING_')
      ? (error as { message: string }).message
      : 'UPDATE_TRADING_CHECK_FAILED';
  const fullKey = 'panel.updateRestart.' + key;
  const translated = translate(normalizeLanguage(language), fullKey);
  const reason = translated !== fullKey ? key : 'UPDATE_TRADING_CHECK_FAILED';
  return {
    restartIssue: reason,
    error: translate(normalizeLanguage(language), 'panel.updateRestart.' + reason),
  };
}

export { restartDenial };
