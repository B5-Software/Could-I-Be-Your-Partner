/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { en } = require('../../shared/update-restart-labels.json');

function restartDenial(error) {
  const reason = Object.hasOwn(en, error?.message) ? error.message : 'UPDATE_TRADING_CHECK_FAILED';
  return { restartIssue: reason, error: en[reason] };
}

module.exports = { restartDenial };
