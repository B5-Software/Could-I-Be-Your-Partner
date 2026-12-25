/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

import { normalizeLanguage, translate } from './i18n.cjs';

interface UsageData {
  subscription?: unknown;
  mode?: string;
  equivalent?: {
    pricedRequests?: number;
    unknownRequests?: number;
    costUSD: number;
  };
  equivalentLimitUSD?: number;
  daily?: { costUSD?: number; limitUSD?: number };
  selected?: {
    usedPercent: number;
    period?: string;
    label?: string;
    resetsAt?: string | number;
  };
  unavailable?: boolean;
  error?: string;
  [key: string]: unknown;
}

function formatUsage(
  data: UsageData,
  language = 'zh-CN',
): { text: string; title: string; pct: number; level: 'danger' | 'warn' | 'normal' } {
  const lang = normalizeLanguage(language);
  const u = (k: string): string => translate(lang, 'panel.usage.' + k);
  let text: string;
  let title: string;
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
    const known = (value.pricedRequests || 0) > 0 || value.unknownRequests === 0;
    text = known
      ? u('equivalent') +
        ' $' +
        value.costUSD.toFixed(4) +
        ((data.equivalentLimitUSD || 0) > 0
          ? ' / $' + (data.equivalentLimitUSD as number).toFixed(2)
          : '') +
        (value.unknownRequests ? ' *' : '')
      : u('unavailable');
    title = u('reference') + (value.unknownRequests ? '\n' + u('partial') : '');
    pct =
      known && (data.equivalentLimitUSD || 0) > 0
        ? (value.costUSD / (data.equivalentLimitUSD as number)) * 100
        : 0;
  } else if (data.selected) {
    const window = data.selected;
    pct = window.usedPercent;
    const periodKey = ['5hour', 'weekly', 'monthly'].includes(window.period || '')
      ? (window.period as string)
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

export { formatUsage };
