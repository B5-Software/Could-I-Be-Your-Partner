/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
(function (root: Record<string, unknown>) {
  'use strict';
  type UsageRecord = Record<string, unknown> & {
    prompt_tokens?: unknown;
    input_tokens?: unknown;
    completion_tokens?: unknown;
    output_tokens?: unknown;
    prompt_tokens_details?: Record<string, unknown>;
    input_tokens_details?: Record<string, unknown>;
    cache_creation_input_tokens?: unknown;
    cache_read_input_tokens?: unknown;
    prompt_cache_hit_tokens?: unknown;
    output_tokens_details?: { reasoning_tokens?: unknown };
    _estimated?: unknown;
    _cacheReported?: unknown;
  };
  const number = (value: unknown): number =>
    Number.isFinite(Number(value)) && value != null ? Math.max(0, Number(value)) : 0;
  function normalize(usage: unknown, transport = ''): unknown {
    if (!usage || typeof usage !== 'object') return usage;
    const u = usage as UsageRecord;
    const read =
      u.prompt_tokens_details?.cached_tokens ??
      u.input_tokens_details?.cached_tokens ??
      u.prompt_cache_hit_tokens ??
      u.cache_read_input_tokens;
    const created = number(u.cache_creation_input_tokens);
    const nativeAnthropic =
      u.prompt_tokens == null &&
      u.input_tokens != null &&
      (transport === 'anthropic' || (!u.input_tokens_details && transport !== 'responses'));
    const prompt =
      number(u.prompt_tokens ?? u.input_tokens) + (nativeAnthropic ? number(read) + created : 0);
    const completion = number(u.completion_tokens ?? u.output_tokens);
    return {
      ...u,
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: prompt + completion,
      ...(u.output_tokens_details?.reasoning_tokens != null
        ? { reasoning_output_tokens: number(u.output_tokens_details.reasoning_tokens) }
        : {}),
      ...(read != null
        ? {
            cache_read_input_tokens: number(read),
            prompt_tokens_details: {
              ...u.prompt_tokens_details,
              cached_tokens: number(read),
            },
          }
        : {}),
      _cacheReported: u._estimated
        ? false
        : (u._cacheReported ?? (read != null && Number.isFinite(Number(read)))),
    };
  }
  const api = { normalize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TokenUsage = api;
})(
  typeof globalThis !== 'undefined'
    ? (globalThis as Record<string, unknown>)
    : (globalThis as Record<string, unknown>),
);
