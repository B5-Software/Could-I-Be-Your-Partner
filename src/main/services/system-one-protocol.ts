/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Presets select typed System One / Decisions endpoints, never chat-completions.
// Default is 'compatible' (user-configured custom endpoint & parameters).
interface ProviderPreset {
  url: string;
  modelsUrl: string;
  model: string;
  keyRequired: boolean;
}
interface ConnectionConfig {
  provider?: string;
  apiUrl?: unknown;
  model?: unknown;
  modelsUrl?: unknown;
  apiKey?: unknown;
  [key: string]: unknown;
}
interface ResolvedConnection {
  url: string;
  model: string;
  modelsUrl: string;
}
interface ModelEntry {
  id?: unknown;
  name?: unknown;
  model?: unknown;
  architecture?: { output_modalities?: string[] } | null;
  [key: string]: unknown;
}
const PROVIDERS: Readonly<Record<string, ProviderPreset>> = Object.freeze({
  compatible: { url: '', modelsUrl: '', model: '', keyRequired: false },
  typesafe: {
    url: 'https://api.typesafe.ai/v1/systemone',
    modelsUrl: 'https://api.typesafe.ai/v1/models',
    model: 'jev-latest',
    keyRequired: true,
  },
  openrouter: {
    url: 'https://openrouter.ai/api/alpha/decisions',
    modelsUrl: 'https://openrouter.ai/api/v1/models?output_modalities=decisions',
    model: 'typesafe/jev-1.14',
    keyRequired: true,
  },
  perplexity: {
    url: 'https://api.perplexity.ai/v1/decisions',
    modelsUrl: '',
    model: 'pplx-decider-v1-27b',
    keyRequired: true,
  },
  fastino: {
    url: 'https://api.fastino.ai/v1/systemone',
    modelsUrl: '',
    model: 'fastino/GLiDE',
    keyRequired: true,
  },
  cloudflare: { url: '', modelsUrl: '', model: 'clef', keyRequired: true },
});

const TYPES: string[] = ['noul', 'choice', 'score', 'box'];
const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const probability = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

function httpUrl(value: string, label: string): string {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
    throw new Error(`${label} must be an HTTP(S) URL without embedded credentials`);
  url.hash = '';
  return url.toString();
}

function resolveConnection(
  cfg: ConnectionConfig,
  { discovery = false }: { discovery?: boolean } = {},
): ResolvedConnection {
  const preset = PROVIDERS[cfg.provider as string] || PROVIDERS.compatible;
  let url = String(cfg.apiUrl || preset.url).trim();
  if (!url) throw new Error('Set the complete System One API URL');
  url = httpUrl(url, 'API URL');
  let model = String(cfg.model || preset.model).trim();
  if (cfg.provider === 'cloudflare') {
    const pathname = new URL(url).pathname;
    const match = pathname.match(/\/ai\/run\/@cf\/cloudflare\/(clef(?:-flash)?)(?:\/)?$/);
    if (match && !cfg.model) model = match[1];
    model = model.replace(/^@cf\/cloudflare\//, '');
  }
  if (cfg.provider === 'openrouter' && !model && !discovery)
    throw new Error('Select a System One model');
  if (preset.keyRequired && !cfg.apiKey && !discovery)
    throw new Error('This System One provider requires an API key');
  let modelsUrl = String(cfg.modelsUrl || (!cfg.apiUrl ? preset.modelsUrl : '')).trim();
  // Discovery at a custom host stays at that host; do not send its key to the preset host.
  if (!modelsUrl && (cfg.provider === 'compatible' || cfg.apiUrl)) {
    const parsed = new URL(url);
    if (/\/v1\/(?:systemone|decisions)\/?$/.test(parsed.pathname)) {
      parsed.pathname = parsed.pathname.replace(/\/(?:systemone|decisions)\/?$/, '/models');
      parsed.search = '';
      modelsUrl = parsed.toString();
    }
  }
  if (modelsUrl) modelsUrl = httpUrl(modelsUrl, 'Model list URL');
  return { url, model, modelsUrl };
}

function validateQuestions(
  state: unknown,
  questions: unknown,
  capabilities: Record<string, boolean>,
  assets?: unknown,
): void {
  if (!['string', 'object', 'number', 'boolean'].includes(typeof state))
    throw new Error('state must be JSON data');
  if (state == null || (typeof state === 'string' && !state.trim()))
    throw new Error('state must contain context');
  if (!isObject(questions) || !Object.keys(questions).length) throw new Error('missing questions');
  if (assets != null && !isObject(assets)) throw new Error('assets must be an object map');
  // JSON state is passed intact, without stringifying it as [object Object] or truncating it.
  if (typeof state === 'number' && !Number.isFinite(state))
    throw new Error('state must be finite JSON data');
  JSON.stringify({ state, questions, ...(assets ? { assets } : {}) });
  for (const [id, q] of Object.entries(questions)) {
    if (['__proto__', 'constructor', 'prototype'].includes(id))
      throw new Error(`Invalid question ID: ${id}`);
    if (!isObject(q)) throw new Error(`Invalid System One question: ${id}`);
    const qType = q.type;
    const instructions = q.instructions;
    if (
      typeof qType !== 'string' ||
      !TYPES.includes(qType) ||
      typeof instructions !== 'string' ||
      !instructions.trim()
    )
      throw new Error(`Invalid System One question: ${id}`);
    if (capabilities[qType] === false)
      throw new Error(`This System One model has ${qType} disabled`);
    const criteria = q.criteria;
    if (qType === 'noul' && criteria != null) {
      if (!isObject(criteria) || Object.values(criteria).some((v) => typeof v !== 'string'))
        throw new Error(`noul criteria must map labels to strings: ${id}`);
    }
    if (
      qType === 'choice' &&
      (!isObject(criteria) ||
        !Object.keys(criteria).length ||
        Object.values(criteria).some((v) => typeof v !== 'string'))
    )
      throw new Error(`choice requires named criteria: ${id}`);
    if (
      qType === 'score' &&
      (!Array.isArray(criteria) ||
        criteria.length < 2 ||
        criteria.some((v) => typeof v !== 'string'))
    )
      throw new Error(`score requires at least two ordered criteria: ${id}`);
  }
}

interface SystemOneEnvelope {
  success?: unknown;
  error?: { message?: unknown } | null;
  code?: unknown;
  message?: unknown;
  errors?: Array<{ message?: unknown }> | null;
  answers?: unknown;
  result?: { answers?: unknown; [key: string]: unknown } | null;
  data?: {
    answers?: unknown;
    result?: { answers?: unknown; [key: string]: unknown } | null;
    [key: string]: unknown;
  } | null;
  [key: string]: unknown;
}

function unwrapResponse(data: unknown): Record<string, unknown> {
  const envelope = data as SystemOneEnvelope | null | undefined;
  if (
    envelope?.success === false ||
    envelope?.error ||
    (typeof envelope?.code === 'number' && envelope.code !== 0)
  )
    throw new Error(
      (envelope?.error?.message ||
        envelope?.message ||
        envelope?.errors?.[0]?.message ||
        'System One provider rejected the request') as string,
    );
  const result = envelope?.answers
    ? envelope
    : envelope?.result?.answers
      ? envelope.result
      : envelope?.data?.result?.answers
        ? envelope.data.result
        : envelope?.data?.answers
          ? envelope.data
          : null;
  if (!result || !isObject(result.answers)) throw new Error('System One response missing answers');
  return result as Record<string, unknown>;
}

function validBox(box: unknown): boolean {
  if (!isObject(box)) return false;
  const { top, left, bottom, right } = box;
  return (
    probability(top) &&
    probability(left) &&
    probability(bottom) &&
    probability(right) &&
    top <= bottom &&
    left <= right
  );
}

function validateAnswers(answers: unknown, questions: unknown): Record<string, unknown> {
  const selected: Record<string, unknown> = {};
  const answerMap = answers as Record<string, unknown>;
  for (const [id, q] of Object.entries(questions as Record<string, unknown>)) {
    const a = answerMap[id];
    const question = q as { type?: unknown; criteria?: unknown };
    if (!isObject(a) || a.type !== question.type)
      throw new Error(`Missing or mismatched System One answer: ${id}`);
    if (question.type === 'noul' && !probability(a.noul))
      throw new Error(`Invalid noul probability: ${id}`);
    if (
      question.type === 'choice' &&
      (typeof a.choice !== 'string' || !Object.hasOwn(question.criteria as object, a.choice))
    )
      throw new Error(`Unknown choice: ${id}`);
    if (
      question.type === 'score' &&
      (typeof a.score !== 'number' ||
        !Number.isFinite(a.score) ||
        a.score < 0 ||
        a.score > (question.criteria as unknown[]).length - 1)
    )
      throw new Error(`Score outside its criteria: ${id}`);
    if (question.type === 'box') {
      const coords = isObject(a.box) ? a.box : a;
      if (!validBox(coords)) throw new Error(`Invalid box coordinates: ${id}`);
    }
    // Do not invent confidence from probabilities: vendors use different calibration.
    if (question.type !== 'noul' && !probability(a.confidence))
      throw new Error(`Missing or invalid confidence: ${id}`);
    if (a.probabilities != null) {
      if (
        Array.isArray(a.probabilities)
          ? a.probabilities.some((v) => !probability(v))
          : !isObject(a.probabilities) ||
            Object.values(a.probabilities).some((v) => !probability(v))
      )
        throw new Error(`Invalid probability distribution: ${id}`);
    }
    selected[id] = a;
  }
  return selected;
}

function parseModels(data: unknown, provider: string): Array<{ id: string; name: string }> {
  const envelope = data as
    | {
        success?: unknown;
        error?: unknown;
        data?: unknown;
        models?: unknown;
        result?: unknown;
      }
    | null
    | undefined;
  if (envelope?.success === false || envelope?.error)
    throw new Error('System One model discovery failed');
  const candidate = Array.isArray(data)
    ? data
    : envelope?.data || envelope?.models || envelope?.result;
  if (!Array.isArray(candidate)) throw new Error('Model list response has no models');
  const entries: unknown[] = candidate;
  const seen = new Set<string>();
  const result: Array<{ id: string; name: string }> = [];
  for (const entry of entries) {
    const item = entry as ModelEntry | string | null | undefined;
    const id = typeof item === 'string' ? item : item?.id || item?.name || item?.model;
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    if (
      provider === 'openrouter' &&
      typeof item !== 'string' &&
      item?.architecture?.output_modalities &&
      !item.architecture.output_modalities.includes('decisions')
    )
      continue;
    seen.add(id);
    const name = typeof item === 'string' ? id : typeof item?.name === 'string' ? item.name : id;
    result.push({ id, name });
  }
  return result;
}

export {
  PROVIDERS,
  TYPES,
  resolveConnection,
  validateQuestions,
  unwrapResponse,
  validateAnswers,
  parseModels,
};
