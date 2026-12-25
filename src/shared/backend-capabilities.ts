/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface CapabilityManifest {
  version: number;
  engines: string[];
  features: Record<string, Record<string, boolean>>;
  rpcFeatureMap: Record<string, string>;
  channelPrefixFeatureMap: Array<[string, string]>;
  toolFeatureMap: Record<string, string>;
  settingsCategoryFeatureMap: Record<string, string>;
}

const MANIFEST = require('./backend-capabilities.json') as CapabilityManifest;

const CAPABILITIES_VERSION: number = MANIFEST.version;
const VALID_ENGINES = new Set<string>(MANIFEST.engines);

function normalizeEngine(value: unknown, fallback = 'node'): string {
  const raw = String(value || '')
    .trim()
    .toLowerCase();
  if (raw === 'rust' || raw === 'rs' || raw === 'baby') return 'rust';
  if (raw === 'node' || raw === 'nodejs' || raw === 'full') return 'node';
  return VALID_ENGINES.has(fallback) ? fallback : 'node';
}

function featuresForEngine(engine: unknown): Record<string, boolean> {
  const key = normalizeEngine(engine);
  return { ...(MANIFEST.features[key] || MANIFEST.features.node) };
}

function isFeatureSupported(engineOrFeatures: unknown, feature?: string): boolean {
  if (!feature) return true;
  if (typeof engineOrFeatures === 'string') {
    const map = MANIFEST.features[normalizeEngine(engineOrFeatures)] || MANIFEST.features.node;
    return map[feature] !== false;
  }
  if (engineOrFeatures && typeof engineOrFeatures === 'object') {
    const record = engineOrFeatures as { features?: Record<string, unknown> } & Record<
      string,
      unknown
    >;
    const map = record.features || (record as Record<string, unknown>);
    if (Object.prototype.hasOwnProperty.call(map, feature)) {
      return map[feature] !== false;
    }
  }
  return true;
}

function featureForRpc(method: unknown): string | null {
  if (!method) return null;
  return MANIFEST.rpcFeatureMap[String(method)] || null;
}

function featureForChannel(channel: unknown): string | null {
  if (!channel) return null;
  const text = String(channel);
  for (const [prefix, feature] of MANIFEST.channelPrefixFeatureMap) {
    if (text.startsWith(prefix)) return feature;
  }
  return null;
}

function featureForTool(toolName: unknown): string | null {
  if (!toolName) return null;
  const name = String(toolName);
  if (name.startsWith('ds__')) return 'dsPlugins';
  if (MANIFEST.toolFeatureMap[name]) return MANIFEST.toolFeatureMap[name];
  if (/^(?:pw_|browser_|playwright)/i.test(name)) return 'browserControl';
  if (/^(?:computer_|gui_|mouse_|keyboard_)/i.test(name)) return 'computerUse';
  if (/^(?:word_|ppt_|excel_|office_)/i.test(name)) return 'office';
  if (/^(?:cad_|pcb_)/i.test(name)) return name.toLowerCase().startsWith('pcb') ? 'pcb' : 'cad';
  if (/^(?:wallet_|quant_)/i.test(name))
    return name.toLowerCase().startsWith('wallet') ? 'wallet' : 'quant';
  if (/^(?:vm_|lean4_|email_|fedi_|cibypim_|automation_|superagent_)/i.test(name)) {
    const prefix = name.split('_')[0].toLowerCase();
    if (prefix === 'vm') return 'vm';
    if (prefix === 'lean4') return 'lean4';
    if (prefix === 'automation') return 'automation';
    if (prefix === 'superagent') return 'superAgent';
    return 'email';
  }
  return null;
}

function featureForSettingsCategory(category: unknown): string | null {
  if (!category) return null;
  return MANIFEST.settingsCategoryFeatureMap[String(category)] || null;
}

function capabilityErrorPayload(feature: unknown, requiredEngine: unknown = 'node') {
  const safeFeature = String(feature || 'unknown');
  const engine = normalizeEngine(requiredEngine);
  return {
    ok: false,
    code: 'CAPABILITY_UNAVAILABLE',
    feature: safeFeature,
    requiredEngine: engine,
    switchable: true,
    error: `Capability '${safeFeature}' requires the ${engine === 'node' ? 'full Node' : 'Rust'} backend.`,
  };
}

export {
  MANIFEST,
  CAPABILITIES_VERSION,
  VALID_ENGINES,
  normalizeEngine,
  featuresForEngine,
  isFeatureSupported,
  featureForRpc,
  featureForChannel,
  featureForTool,
  featureForSettingsCategory,
  capabilityErrorPayload,
};
