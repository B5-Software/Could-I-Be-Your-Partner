// SPDX-License-Identifier: GPL-3.0-or-later
// V2 and the native bridge use the same resolved token limits and localized summaries.
(function (root: Record<string, unknown>) {
  'use strict';

  interface TokenPolicyLike {
    resolve(
      settings?: Record<string, unknown>,
      override?: Record<string, unknown>,
    ): { contextTokens: number; outputTokens: number };
  }
  type TranslateFn = (key: string, params?: Record<string, unknown>) => string;
  type OverviewCard = [string, string, string, string];

  function settingsOverview(
    s: Record<string, unknown>,
    TokenPolicy: TokenPolicyLike,
    language: string,
    t: TranslateFn,
  ): OverviewCard[] {
    const limits = TokenPolicy.resolve(s);
    const budget = (s.budget || {}) as Record<string, number | undefined>;
    const number = new Intl.NumberFormat(language);
    const dollars = new Intl.NumberFormat(language, {
      style: 'currency',
      currency: 'USD',
      currencyDisplay: 'narrowSymbol',
      minimumFractionDigits: 0,
    });
    const imageGen = (s.imageGen || {}) as { dailyMaxImages?: number };
    const decision = (s.decision || {}) as { dailyMaxCalls?: number; enabled?: boolean };
    const theme = (s.theme || {}) as { mode?: string };
    const llm = (s.llm || {}) as { model?: string };
    const runtime = (s.runtime || {}) as { location?: string };
    const themeKey =
      (
        {
          light: 'ui.settingsOverview.themeLight',
          dark: 'ui.settingsOverview.themeDark',
          system: 'ui.settingsOverview.themeSystem',
        } as Record<string, string>
      )[theme.mode || ''] || 'ui.settingsOverview.themeSystem';
    const dailyTokenLimit = budget.dailyTokenLimit ?? 0;
    const dailyLimitUSD = budget.dailyLimitUSD ?? 0;
    const weeklyLimitUSD = budget.weeklyLimitUSD ?? 0;
    const monthlyLimitUSD = budget.monthlyLimitUSD ?? 0;
    const dailyMaxImages = imageGen.dailyMaxImages ?? 0;
    const dailyMaxCalls = decision.dailyMaxCalls ?? 0;
    const budgetSummary = [
      dailyTokenLimit > 0 &&
        t('ui.settingsOverview.dailyTokens', {
          count: number.format(dailyTokenLimit),
        }),
      dailyLimitUSD > 0 &&
        t('ui.settingsOverview.dailyCost', { amount: dollars.format(dailyLimitUSD) }),
      weeklyLimitUSD > 0 &&
        t('ui.settingsOverview.weeklyCost', { amount: dollars.format(weeklyLimitUSD) }),
      monthlyLimitUSD > 0 &&
        t('ui.settingsOverview.monthlyCost', { amount: dollars.format(monthlyLimitUSD) }),
      dailyMaxImages > 0 &&
        t('ui.settingsOverview.dailyImages', { count: number.format(dailyMaxImages) }),
      dailyMaxCalls > 0 &&
        t('ui.settingsOverview.dailyDecisions', {
          count: number.format(dailyMaxCalls),
        }),
    ]
      .filter(Boolean)
      .join(' · ');
    return [
      [
        'llm',
        'fa-microchip',
        t('ui.settingsOverview.llm'),
        llm.model || t('ui.settingsOverview.defaultModel'),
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
        runtime.location === 'vm' ? t('ui.settingsOverview.vm') : t('ui.settingsOverview.local'),
      ],
      ['theme', 'fa-palette', t('ui.settingsOverview.themeTitle'), t(themeKey)],
      [
        'decision',
        'fa-scale-balanced',
        t('ui.settingsOverview.decisionTitle'),
        decision.enabled
          ? t('ui.settingsOverview.decisionOn')
          : t('ui.settingsOverview.decisionOff'),
      ],
    ];
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = settingsOverview;
  else root.settingsOverview = settingsOverview;
})(globalThis as Record<string, unknown>);
