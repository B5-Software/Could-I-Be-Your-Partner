/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (root: Record<string, unknown>) {
  'use strict';
  interface ProviderLimits {
    context?: number | string;
    input?: number | string;
    output?: number | string;
    free?: boolean;
    conservative?: boolean;
    [key: string]: unknown;
  }
  interface PoolEntry {
    id?: string;
    provider?: string;
    model?: string;
    contextLength?: number | string;
    [key: string]: unknown;
  }
  interface SettingsLike {
    llm?: Record<string, unknown>;
    toolExposure?: Record<string, unknown>;
    contextCompaction?: Record<string, unknown>;
    [key: string]: unknown;
  }
  interface OverrideLike {
    poolEntryId?: string;
    model?: string;
    provider?: string;
    contextLength?: number | string;
    [key: string]: unknown;
  }
  const integer = (value: unknown, fallback: number, min: number, max: number): number => {
    const n = Number(value);
    return Math.max(
      min,
      Math.min(max, Number.isFinite(n) && value !== '' && value != null ? Math.floor(n) : fallback),
    );
  };
  function resolve(settings: SettingsLike = {}, override: OverrideLike = {}) {
    const llm = (settings.llm || {}) as Record<string, unknown>;
    const pool = Array.isArray(llm.pool) ? (llm.pool as PoolEntry[]) : [];
    const entry = override.poolEntryId
      ? pool.find((e) => e.id === override.poolEntryId)
      : override.model
        ? pool.find(
            (e) =>
              e.model === override.model &&
              (!override.provider || e.provider === override.provider),
          )
        : pool.find((e) => e.id === llm.activeEntryId && e.model === llm.model) ||
          pool.find((e) => e.model === llm.model);
    const providerLimitsModule = (
      typeof module !== 'undefined' && module.exports
        ? require('./provider-limits')
        : root.ProviderLimits
    ) as { resolve: (llm: Record<string, unknown>) => ProviderLimits };
    const providerLimits = providerLimitsModule.resolve({
      ...llm,
      ...(entry || {}),
      ...override,
    });
    const contextTokens = Math.min(
      Number(providerLimits.context) || Infinity,
      integer(
        entry?.contextLength || override.contextLength || llm.maxContextLength,
        131072,
        1024,
        2000000,
      ),
    );
    const requestedOutput = integer(llm.maxResponseTokens, 8192, 256, 100000);
    const minimumInput = Math.min(4096, Math.floor(contextTokens / 2));
    const outputTokens = Math.min(
      Number(providerLimits.output) || Infinity,
      requestedOutput,
      Math.max(256, contextTokens - minimumInput),
    );
    const inputTokens = Math.min(
      Number(providerLimits.input) || Infinity,
      contextTokens - outputTokens,
    );
    const requestedTools = integer((settings.toolExposure || {}).budgetTokens, 4000, 1000, 16000);
    const toolTokens = Math.min(requestedTools, Math.max(512, Math.floor(inputTokens * 0.2)));
    const compaction = (settings.contextCompaction || {}) as Record<string, unknown>;
    return {
      contextTokens,
      outputTokens,
      inputTokens,
      toolTokens,
      requestedOutput,
      requestedTools,
      providerLimits,
      summaryTokens:
        compaction.limitSummaryTokens === true
          ? Math.min(integer(compaction.summarizeMaxTokens, 2048, 512, 8192), outputTokens)
          : undefined,
      source: entry?.contextLength ? 'pool' : override.contextLength ? 'session' : 'default',
    };
  }
  function requestOutput(
    settings: SettingsLike,
    options: OverrideLike & { max_tokens?: unknown } = {},
  ): number {
    const limits = resolve(settings, options);
    return Math.min(
      limits.outputTokens,
      integer(options.max_tokens, limits.outputTokens, 1, 100000),
    );
  }
  function migratePatch<T extends Record<string, unknown>>(patch: T): T {
    const result = { ...patch } as Record<string, unknown>;
    const patchLlm = patch.llm as Record<string, unknown> | undefined;
    if (patch.budget || patchLlm?.dailyMaxTokens !== undefined) {
      const resultBudget = { ...((patch.budget || {}) as Record<string, unknown>) };
      result.budget = resultBudget;
      if (resultBudget.dailyTokenLimit === undefined && patchLlm?.dailyMaxTokens !== undefined)
        resultBudget.dailyTokenLimit = patchLlm.dailyMaxTokens;
      if (resultBudget.monthlyLimitUSD === undefined && resultBudget.monthlyCapUsd !== undefined)
        resultBudget.monthlyLimitUSD = resultBudget.monthlyCapUsd;
      if (resultBudget.overLimitAction === undefined && resultBudget.overAction !== undefined)
        resultBudget.overLimitAction = resultBudget.overAction;
      if (resultBudget.overLimitAction === 'fallback') resultBudget.overLimitAction = 'stop';
      delete resultBudget.monthlyCapUsd;
      delete resultBudget.overAction;
      delete resultBudget.fallbackModel;
    }
    if (patch.llm) {
      const resultLlm = { ...(patch.llm as Record<string, unknown>) };
      result.llm = resultLlm;
      delete resultLlm.dailyMaxTokens;
      delete resultLlm.fallbackModel;
    }
    return result as T;
  }
  function normalize<T extends Record<string, unknown>>(settings: T): T {
    const result = { ...settings } as Record<string, unknown>;
    const settingsLlm = settings.llm as Record<string, unknown> | undefined;
    if (settingsLlm && ('maxContextLength' in settingsLlm || 'maxResponseTokens' in settingsLlm)) {
      const resultLlm: Record<string, unknown> = {
        ...settingsLlm,
        maxContextLength: integer(settingsLlm.maxContextLength, 131072, 1024, 2000000),
        maxResponseTokens: integer(settingsLlm.maxResponseTokens, 8192, 256, 100000),
        maxRetries: integer(settingsLlm.maxRetries, 10, 0, 50),
        timeoutMs: integer(settingsLlm.timeoutMs, 300000, 0, 3600000),
      };
      result.llm = resultLlm;
      delete resultLlm.dailyMaxTokens;
      delete resultLlm.fallbackModel;
    }
    const settingsBudget = settings.budget as Record<string, unknown> | undefined;
    if (settingsBudget) {
      const resultBudget: Record<string, unknown> = {
        ...settingsBudget,
        dailyTokenLimit: integer(settingsBudget.dailyTokenLimit, 0, 0, Number.MAX_SAFE_INTEGER),
      };
      result.budget = resultBudget;
      for (const key of ['dailyLimitUSD', 'weeklyLimitUSD', 'monthlyLimitUSD']) {
        const n = Number(settingsBudget[key]);
        resultBudget[key] = Number.isFinite(n) ? Math.max(0, n) : 0;
      }
      resultBudget.overLimitAction = settingsBudget.overLimitAction === 'warn' ? 'warn' : 'stop';
      delete resultBudget.monthlyCapUsd;
      delete resultBudget.overAction;
      delete resultBudget.fallbackModel;
    }
    const settingsCompaction = settings.contextCompaction as Record<string, unknown> | undefined;
    if (settingsCompaction) {
      const c = settingsCompaction;
      const ratio = (value: unknown, fallback: number, min: number, max: number): number =>
        Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Number(value))) : fallback;
      result.contextCompaction = {
        ...c,
        semanticSummary: c.semanticSummary !== false,
        pruneToolResults: c.pruneToolResults === true,
        decisionPruning: c.decisionPruning === true,
        truncateOnOverflow: c.truncateOnOverflow === true,
        thresholdRatio: ratio(c.thresholdRatio, 0.8, 0.6, 0.95),
        retainRatio: ratio(c.retainRatio, 0.16, 0.05, 0.4),
        compactionRetries: integer(c.compactionRetries, 1, 0, 5),
        limitSummaryTokens: c.limitSummaryTokens === true,
        summarizeMaxTokens: integer(c.summarizeMaxTokens, 2048, 512, 8192),
      };
    }
    const settingsToolExposure = settings.toolExposure as Record<string, unknown> | undefined;
    if (settingsToolExposure)
      result.toolExposure = {
        ...settingsToolExposure,
        mode: settingsToolExposure.mode === 'all' ? 'all' : 'adaptive',
        budgetTokens: integer(settingsToolExposure.budgetTokens, 4000, 1000, 16000),
      };
    return result as T;
  }
  function syncActiveEntry(
    settings: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): void {
    const patchLlm = patch.llm as Record<string, unknown> | undefined;
    if (!patchLlm || patchLlm.pool) return;
    const llm = settings.llm as Record<string, unknown>;
    const pool = llm.pool as PoolEntry[] | undefined;
    const entry = pool?.find((e) => e.id === llm.activeEntryId) || pool?.[0];
    if (!entry) return;
    for (const [key, target] of Object.entries({
      provider: 'provider',
      apiUrl: 'apiUrl',
      apiKey: 'apiKey',
      zenApiKey: 'apiKey',
      model: 'model',
      providerLimits: 'providerLimits',
      opencodeTransport: 'opencodeTransport',
      reasoningEffort: 'effort',
      maxContextLength: 'contextLength',
    })) {
      const zen = ['opencode-zen', 'opencode-go'].includes(String(llm.provider));
      if ((key === 'apiKey' && zen) || (key === 'zenApiKey' && !zen)) continue;
      if (Object.hasOwn(patchLlm, key)) entry[target] = llm[key];
    }
  }
  const api = { resolve, requestOutput, migratePatch, normalize, syncActiveEntry };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.TokenPolicy = api;
})(
  typeof globalThis !== 'undefined'
    ? (globalThis as Record<string, unknown>)
    : (globalThis as Record<string, unknown>),
);
