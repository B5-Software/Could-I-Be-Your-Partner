/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
let prices = new Map();
let providersByHost = new Map();
let fetchedAt = null;

function compile(data) {
  const nextPrices = new Map();
  const hosts = new Map();
  for (const [key, provider] of Object.entries(data || {})) {
    if (provider?.api) {
      try {
        const host = new URL(provider.api).hostname;
        if (!hosts.has(host)) hosts.set(host, []);
        hosts.get(host).push(key);
      } catch {
        /* No usable API endpoint. Named providers remain available. */
      }
    }
    const models = provider?.models;
    if (!models || typeof models !== 'object') continue;
    const table = new Map();
    for (const id of Object.keys(models)) {
      if (!models[id]) continue;
      const cost = models[id].cost;
      // Keep an explicit miss when a gateway advertises a model without a
      // price. A subsequent gateway sharing its hostname must not override it.
      table.set(id, cost ? {
        input: cost.input, output: cost.output,
        cache_read: cost.cache_read, cache_write: cost.cache_write,
      } : null);
    }
    nextPrices.set(key, table);
  }
  return { hosts, prices: nextPrices };
}
function install(index, timestamp) {
  providersByHost = index.hosts;
  prices = index.prices;
  fetchedAt = timestamp;
}
function update(data, timestamp = Date.now()) {
  install(compile(data), timestamp);
}
function resolve(model, provider, overrides = {}, billingMode, apiUrl) {
  overrides = overrides || {};
  const keys =
    provider === 'opencode-zen'
      ? ['opencode']
      : provider === 'opencode-go'
        ? ['opencode-go']
        : provider === 'claude-subscription'
          ? ['anthropic']
          : provider === 'chatgpt-codex'
            ? ['openai']
            : [];
  if (!keys.length && apiUrl) {
    try {
      const host = new URL(apiUrl).hostname;
      keys.push(...(providersByHost.get(host) || []));
    } catch {
      /* invalid endpoint */
    }
  }
  if (!keys.length && !apiUrl) keys.push(provider === 'anthropic-compat' ? 'anthropic' : 'openai');
  let cost;
  for (const key of keys) {
    const table = prices.get(key);
    if (!table?.has(model)) continue;
    cost = table.get(model);
    break;
  }
  const automatic = cost
    ? {
        inputPerM: cost.input,
        outputPerM: cost.output,
        cacheReadPerM: cost.cache_read ?? cost.input,
        cacheWritePerM: cost.cache_write ?? cost.input,
        hasCacheWrite: cost.cache_write != null,
      }
    : {};
  const manual = Object.fromEntries(
    Object.entries(overrides || {})
      .filter(([key, value]) =>
        key === 'hasCacheWrite'
          ? typeof value === 'boolean'
          : ['inputPerM', 'outputPerM', 'cacheReadPerM', 'cacheWritePerM'].includes(key) &&
            value !== '' &&
            value != null &&
            Number.isFinite(Number(value)) &&
            Number(value) >= 0,
      )
      .map(([key, value]) => [key, key === 'hasCacheWrite' ? value : Number(value)]),
  );
  if (manual.inputPerM == null && Number.isFinite(overrides.promptPerK))
    manual.inputPerM = Math.max(0, overrides.promptPerK * 1000);
  if (manual.outputPerM == null && Number.isFinite(overrides.completionPerK))
    manual.outputPerM = Math.max(0, overrides.completionPerK * 1000);
  const price = { ...automatic, ...manual };
  return {
    price,
    source: Object.keys(manual).length ? 'override' : cost ? 'models.dev' : 'unknown',
    fetchedAt,
    billingMode:
      billingMode ||
      (['chatgpt-codex', 'claude-subscription'].includes(provider) ? 'subscription' : 'api'),
    apiReference: ['chatgpt-codex', 'claude-subscription'].includes(provider),
  };
}
module.exports = { compile, install, update, resolve };
