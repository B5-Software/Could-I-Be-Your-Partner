/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface OpenCodeCost {
  input?: number;
  output?: number;
  [key: string]: unknown;
}

interface OpenCodeLimit {
  context?: number;
  input?: number;
  output?: number;
  [key: string]: unknown;
}

interface OpenCodeModelMetadata {
  name?: string;
  cost?: OpenCodeCost;
  limit?: OpenCodeLimit;
  modalities?: { input?: string[]; [key: string]: unknown };
  [key: string]: unknown;
}

interface OpenCodeCatalog {
  opencode?: { models?: Record<string, OpenCodeModelMetadata> };
  'opencode-go'?: { models?: Record<string, OpenCodeModelMetadata> };
  [key: string]: unknown;
}

interface OpenCodeLlm {
  provider?: unknown;
  model?: unknown;
  [key: string]: unknown;
}

interface OpenCodeProviderLimits {
  context?: number;
  input?: number;
  output?: number;
  [key: string]: unknown;
}

interface OpenCodeInputModel {
  id?: unknown;
  name?: unknown;
  cost?: OpenCodeCost | null;
  contextLength?: unknown;
  vision?: unknown;
  [key: string]: unknown;
}

interface EnrichedOpenCodeModel {
  name: string;
  free: boolean;
  contextLength: unknown;
  providerLimits: OpenCodeProviderLimits | null;
  vision: unknown;
  cost: OpenCodeCost | null;
  [key: string]: unknown;
}

const zenCosts = new Map<string, OpenCodeCost>();
const zenLimits = new Map<string, OpenCodeLimit>();
const unavailable = new Map<string, { error?: unknown; until: number }>();

function updateOpenCodeCatalog(catalog: unknown): void {
  const models = (catalog as OpenCodeCatalog | null | undefined)?.opencode?.models;
  if (!models) return;
  zenCosts.clear();
  zenLimits.clear();
  for (const [id, model] of Object.entries(models)) {
    if (model?.cost) zenCosts.set(id, model.cost);
    if (model?.limit) zenLimits.set(id, model.limit);
  }
}

function getOpenCodeLimits(llm: unknown): OpenCodeProviderLimits | null {
  if (!isOpenCodeFreeModel(llm)) return null;
  const cfg = llm as OpenCodeLlm;
  const limit = zenLimits.get(cfg.model as string) || {};
  const ProviderLimits = require('../shared/provider-limits') as {
    resolve(input: Record<string, unknown>): OpenCodeProviderLimits;
  };
  return ProviderLimits.resolve({
    ...cfg,
    providerLimits: {
      free: true,
      context: limit.context,
      input: limit.input,
      output: limit.output,
      source: Object.keys(limit).length ? 'models.dev:opencode' : 'conservative-free-channel',
    },
  });
}

function markOpenCodeAvailability(model: string, result: unknown): void {
  const res = result as { ok?: unknown; status?: unknown; error?: unknown };
  if (res.ok) unavailable.delete(model);
  else if (
    res.status === 404 ||
    /model.*(unavailable|not found|does not exist|deprecated)|模型.*(不可用|不存在)/i.test(
      (res.error || '') as string,
    )
  )
    unavailable.set(model, { error: res.error, until: Date.now() + 15 * 60 * 1000 });
}

function isOpenCodeFreeModel(llm: unknown): boolean {
  // A public key does not imply a free model. Go and custom providers must
  // retain their original tool definitions, even when the model name matches.
  const cfg = llm as OpenCodeLlm | null | undefined;
  if (!cfg || cfg.provider !== 'opencode-zen') return false;
  const id = String(cfg.model || '');
  const cost = zenCosts.get(id);
  if (cost) return cost.input === 0 && cost.output === 0;
  return /(?:^|-)free$/.test(id) || id === 'big-pickle';
}

// Only enrich models advertised by the live endpoint; stale catalog entries
// must never make a removed or paid model appear available for free.
function enrichOpenCodeModels(
  models: unknown,
  catalog: unknown,
  channel = 'zen',
): EnrichedOpenCodeModel[] {
  updateOpenCodeCatalog(catalog);
  const provider = (catalog as OpenCodeCatalog | null | undefined)?.[
    channel === 'go' ? 'opencode-go' : 'opencode'
  ];
  return ((Array.isArray(models) ? models : []) as OpenCodeInputModel[])
    .filter(
      (m) =>
        typeof m?.id === 'string' &&
        (!unavailable.has(m.id as string) || unavailable.get(m.id as string)!.until < Date.now()) &&
        !/^jev-/.test(m.id as string),
    )
    .map((model): EnrichedOpenCodeModel => {
      const metadata = provider?.models?.[model.id as string];
      const cost = model.cost || metadata?.cost;
      const free =
        channel === 'zen' &&
        (cost
          ? cost.input === 0 && cost.output === 0
          : /(?:^|-)free$/.test(model.id as string) || model.id === 'big-pickle');
      const providerLimits = free
        ? getOpenCodeLimits({ provider: 'opencode-zen', model: model.id })
        : null;
      return {
        ...model,
        name: (model.name || metadata?.name || model.id) as string,
        free,
        contextLength:
          providerLimits?.context || model.contextLength || metadata?.limit?.context || null,
        providerLimits,
        vision: model.vision ?? metadata?.modalities?.input?.includes('image') ?? false,
        cost: cost || null,
      };
    })
    .sort((a, b) => Number(b.free) - Number(a.free) || a.name.localeCompare(b.name));
}

export {
  enrichOpenCodeModels,
  updateOpenCodeCatalog,
  isOpenCodeFreeModel,
  getOpenCodeLimits,
  markOpenCodeAvailability,
};
