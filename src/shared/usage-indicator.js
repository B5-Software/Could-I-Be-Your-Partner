/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { normalizeLanguage, translate } = require('./i18n.cjs');

function formatUsage(data, language = 'zh-CN') {
  const lang = normalizeLanguage(language);
  const u = (k) => translate(lang, 'panel.usage.' + k);
  let text;
  let title;
  let pct = 0;
  if (!data.subscription) {
    const daily = data.daily || {};
    const cost = daily.costUSD || 0;
    const limit = daily.limitUSD || 0;
    text = `$${cost.toFixed(4)}${limit > 0 ? ' / $' + limit.toFixed(2) : ''}`;
    title = u('api');
    pct = limit > 0 ? (cost / limit) * 100 : 0;
  } else if (data.mode === 'api-equivalent' && data.equivalent) {
    const value = data.equivalent;
    const known = value.pricedRequests > 0 || value.unknownRequests === 0;
    text = known
      ? u('equivalent') +
        ' $' +
        value.costUSD.toFixed(4) +
        (data.equivalentLimitUSD > 0 ? ' / $' + data.equivalentLimitUSD.toFixed(2) : '') +
        (value.unknownRequests ? ' *' : '')
      : u('unavailable');
    title = u('reference') + (value.unknownRequests ? '\n' + u('partial') : '');
    pct =
      known && data.equivalentLimitUSD > 0 ? (value.costUSD / data.equivalentLimitUSD) * 100 : 0;
  } else if (data.selected) {
    const window = data.selected;
    pct = window.usedPercent;
    const periodKey = ['5hour', 'weekly', 'monthly'].includes(window.period)
      ? window.period
      : 'other';
    text = u(periodKey) + ' · ' + (100 - pct).toFixed(0) + '% ' + u('remaining');
    title =
      (window.label || '') +
      (window.resetsAt
        ? '\n' + u('reset') + ': ' + new Date(window.resetsAt).toLocaleString(lang)
        : '');
  } else {
    text = u('unavailable');
    title = data.unavailable ? u('managePlan') : data.error || u('unavailable');
  }
  return {
    text,
    title,
    pct: Math.max(0, Math.min(100, pct)),
    level: pct >= 100 ? 'danger' : pct >= 80 ? 'warn' : 'normal',
  };
}

module.exports = { formatUsage };
