/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface ModelCost {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
  [key: string]: unknown;
}

interface ModelPrice {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
}

interface ModelEntry {
  cost?: ModelCost | null;
  [key: string]: unknown;
}

interface ProviderData {
  api?: string;
  models?: Record<string, ModelEntry | null | undefined> | unknown;
  [key: string]: unknown;
}

interface PriceTable {
  has(model: string): boolean;
  get(model: string): ModelPrice | null | undefined;
}

interface PricingIndex {
  hosts: Map<string, string[]>;
  prices: {
    get(key: string): PriceTable | undefined;
  };
}

interface PricingOverrides {
  inputPerM?: unknown;
  outputPerM?: unknown;
  cacheReadPerM?: unknown;
  cacheWritePerM?: unknown;
  hasCacheWrite?: unknown;
  promptPerK?: unknown;
  completionPerK?: unknown;
  [key: string]: unknown;
}

interface ManualPrice {
  inputPerM?: number;
  outputPerM?: number;
  cacheReadPerM?: number;
  cacheWritePerM?: number;
  hasCacheWrite?: boolean;
}

interface ResolvedPricing {
  price: {
    inputPerM?: number;
    outputPerM?: number;
    cacheReadPerM?: number;
    cacheWritePerM?: number;
    hasCacheWrite?: boolean;
    [key: string]: unknown;
  };
  source: 'override' | 'models.dev' | 'unknown';
  fetchedAt: number | null;
  billingMode: string;
  apiReference: boolean;
}

interface CompiledPricing extends PricingIndex {
  hosts: Map<string, string[]>;
  prices: Map<string, Map<string, ModelPrice | null>>;
}

let prices: PricingIndex['prices'] = new Map();
let providersByHost: Map<string, string[]> = new Map();
let fetchedAt: number | null = null;

function compile(data: unknown): CompiledPricing {
  const nextPrices = new Map<string, Map<string, ModelPrice | null>>();
  const hosts = new Map<string, string[]>();
  for (const [key, provider] of Object.entries((data || {}) as Record<string, ProviderData>)) {
    if (provider?.api) {
      try {
        const host = new URL(provider.api).hostname;
        if (!hosts.has(host)) hosts.set(host, []);
        hosts.get(host)!.push(key);
      } catch {
        /* No usable API endpoint. Named providers remain available. */
      }
    }
    const models = provider?.models;
    if (!models || typeof models !== 'object') continue;
    const modelTable = models as Record<string, ModelEntry | null | undefined>;
    const table = new Map<string, ModelPrice | null>();
    for (const id of Object.keys(modelTable)) {
      if (!modelTable[id]) continue;
      const cost = modelTable[id]!.cost;
      // Keep an explicit miss when a gateway advertises a model without a
      // price. A subsequent gateway sharing its hostname must not override it.
      table.set(
        id,
        cost
          ? {
              input: cost.input,
              output: cost.output,
              cache_read: cost.cache_read,
              cache_write: cost.cache_write,
            }
          : null,
      );
    }
    nextPrices.set(key, table);
  }
  return { hosts, prices: nextPrices };
}
function install(index: PricingIndex, timestamp: number | null): void {
  providersByHost = index.hosts;
  prices = index.prices;
  fetchedAt = timestamp;
}
function update(data: unknown, timestamp: number = Date.now()): void {
  install(compile(data), timestamp);
}
function resolve(
  model: string,
  provider: string,
  overrides: PricingOverrides | null = {},
  billingMode?: string | null,
  apiUrl?: string | null,
): ResolvedPricing {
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
  let cost: ModelPrice | null | undefined;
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
  ) as ManualPrice;
  if (manual.inputPerM == null && Number.isFinite(overrides.promptPerK as number))
    manual.inputPerM = Math.max(0, (overrides.promptPerK as number) * 1000);
  if (manual.outputPerM == null && Number.isFinite(overrides.completionPerK as number))
    manual.outputPerM = Math.max(0, (overrides.completionPerK as number) * 1000);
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
export { compile, install, update, resolve };
