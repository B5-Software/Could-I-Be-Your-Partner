// SPDX-License-Identifier: GPL-3.0-or-later
// V2 and the native bridge use the same resolved token limits and localized summaries.
(function (root) {
  'use strict';

  function settingsOverview(s, TokenPolicy, language, t) {
    const limits = TokenPolicy.resolve(s);
    const budget = s.budget || {};
    const number = new Intl.NumberFormat(language);
    const dollars = new Intl.NumberFormat(language, {
      style: 'currency',
      currency: 'USD',
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: 0,
    });
    const budgetSummary = [
      budget.dailyTokenLimit > 0 &&
        t('ui.settingsOverview.dailyTokens', { count: number.format(budget.dailyTokenLimit) }),
      budget.dailyLimitUSD > 0 &&
        t('ui.settingsOverview.dailyCost', { amount: dollars.format(budget.dailyLimitUSD) }),
      budget.weeklyLimitUSD > 0 &&
        t('ui.settingsOverview.weeklyCost', { amount: dollars.format(budget.weeklyLimitUSD) }),
      budget.monthlyLimitUSD > 0 &&
        t('ui.settingsOverview.monthlyCost', { amount: dollars.format(budget.monthlyLimitUSD) }),
      s.imageGen?.dailyMaxImages > 0 &&
        t('ui.settingsOverview.dailyImages', { count: number.format(s.imageGen.dailyMaxImages) }),
      s.decision?.dailyMaxCalls > 0 &&
        t('ui.settingsOverview.dailyDecisions', {
          count: number.format(s.decision.dailyMaxCalls),
        }),
    ]
      .filter(Boolean)
      .join(' · ');
    const themeKey =
      {
        light: 'ui.settingsOverview.themeLight',
        dark: 'ui.settingsOverview.themeDark',
        system: 'ui.settingsOverview.themeSystem',
      }[s.theme?.mode] || 'ui.settingsOverview.themeSystem';
    return [
      [
        'llm',
        'fa-microchip',
        t('ui.settingsOverview.llm'),
        s.llm?.model || t('ui.settingsOverview.defaultModel'),
      ],
      [
        'context',
        'fa-sliders',
        t('ui.settingsOverview.contextTitle'),
        t('ui.settingsOverview.context', {
          context: number.format(limits.contextTokens),
          output: number.format(limits.outputTokens),
        }),
      ],
      [
        'budget',
        'fa-wallet',
        t('ui.settingsOverview.budgetTitle'),
        budgetSummary || t('ui.settingsOverview.noBudget'),
      ],
      [
        'runtime',
        'fa-server',
        t('ui.settingsOverview.location'),
        s.runtime?.location === 'vm'
          ? t('ui.settingsOverview.vm')
          : t('ui.settingsOverview.local'),
      ],
      ['theme', 'fa-palette', t('ui.settingsOverview.themeTitle'), t(themeKey)],
      [
        'decision',
        'fa-scale-balanced',
        t('ui.settingsOverview.decisionTitle'),
        s.decision?.enabled
          ? t('ui.settingsOverview.decisionOn')
          : t('ui.settingsOverview.decisionOff'),
      ],
    ];
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = settingsOverview;
  else root.settingsOverview = settingsOverview;
})(globalThis);
