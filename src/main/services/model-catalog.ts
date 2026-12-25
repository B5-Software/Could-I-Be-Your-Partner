/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface ModelData {
  reasoning?: unknown;
  reasoning_options?: unknown;
  reasoningOptions?: unknown;
  limit?: { context?: unknown; input?: unknown; output?: unknown };
  context_length?: unknown;
  [key: string]: unknown;
}
interface CatalogProvider {
  models?: Record<string, ModelData>;
  [key: string]: unknown;
}
interface CatalogMetadata {
  reasoning: unknown;
  reasoningOptions: unknown;
  contextLength: unknown;
  maxOutput: unknown;
  source: string;
}
interface CatalogIndex {
  opencode?: CatalogProvider;
  'opencode-go'?: CatalogProvider;
  capabilities: Map<string, CatalogMetadata>;
}

// Keep the two catalogs exposed through the OpenCode picker intact. Other
// providers supply capability hints only. Pricing has its own provider-specific
// index and the original response is still persisted to models-dev.json.
function indexCatalog(
  data: Record<string, CatalogProvider | undefined> | null | undefined,
): CatalogIndex {
  const capabilities = new Map<string, CatalogMetadata>();
  for (const [providerKey, provider] of Object.entries(data || {})) {
    if (!provider?.models || typeof provider.models !== 'object') continue;
    for (const id of Object.keys(provider.models)) {
      const model = provider.models[id];
      if (!model || capabilities.has(id)) continue;
      capabilities.set(id, metadata(providerKey, model));
    }
  }
  return { opencode: data?.opencode, 'opencode-go': data?.['opencode-go'], capabilities };
}

function metadata(providerKey: string, model: ModelData): CatalogMetadata {
  return {
    reasoning: model.reasoning,
    reasoningOptions: model.reasoning_options || model.reasoningOptions || null,
    contextLength: model.limit?.context || model.limit?.input || model.context_length || null,
    maxOutput: model.limit?.output || null,
    source: 'models.dev:' + providerKey,
  };
}

function lookupMetadata(
  index: CatalogIndex | null | undefined,
  modelId: unknown,
  provider?: string,
) {
  const id = String(modelId || '').toLowerCase();
  if (!id || !index) return null;
  const specific = provider === 'opencode-go' || provider === 'opencode-zen';
  // A channel-specific request must never borrow a different gateway's limits.
  const channels: Array<'opencode' | 'opencode-go'> = specific
    ? [provider === 'opencode-go' ? 'opencode-go' : 'opencode']
    : ['opencode', 'opencode-go'];
  for (const channel of channels) {
    const models = index[channel]?.models;
    if (models && Object.hasOwn(models, id) && models[id]) return metadata(channel, models[id]!);
  }
  const found = !specific && index.capabilities.get(id);
  return found ? { ...found } : null;
}

export { indexCatalog, lookupMetadata };
