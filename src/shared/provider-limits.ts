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
  interface LlmLike {
    provider?: string;
    model?: string;
    providerLimits?: ProviderLimits;
    [key: string]: unknown;
  }
  function resolve(llm: LlmLike = {}): ProviderLimits {
    const freeZen =
      llm.provider === 'opencode-zen' &&
      llm.providerLimits?.free !== false &&
      (llm.providerLimits?.free === true ||
        /-free$/.test(llm.model || '') ||
        llm.model === 'big-pickle');
    if (!freeZen) return llm.providerLimits || {};
    // A channel's quota is different from the underlying model's advertised window.
    // Unknown free channels use conservative limits until channel metadata is available.
    const limit = llm.providerLimits || {};
    const positive = (value: unknown, fallback: number): number =>
      Number.isFinite(Number(value)) && Number(value) > 0 ? Math.floor(Number(value)) : fallback;
    const context = Math.min(positive(limit.context, 200000), 200000);
    return {
      ...limit,
      free: true,
      conservative: positive(limit.context, 200000) > 200000 || !limit.context,
      context,
      input: Math.min(positive(limit.input, Math.min(context, 160000)), context),
      output: positive(limit.output, 32000),
    };
  }
  const api = { resolve };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ProviderLimits = api;
})(
  typeof globalThis !== 'undefined'
    ? (globalThis as Record<string, unknown>)
    : (globalThis as Record<string, unknown>),
);
