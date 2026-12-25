/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface CodexUsageItem {
  usedPercent: number;
  windowDurationMins: number;
  resetsAt: number;
  [key: string]: unknown;
}

interface CodexBucket {
  primary?: CodexUsageItem;
  secondary?: CodexUsageItem;
  limitName?: unknown;
  [key: string]: unknown;
}

interface CodexResult {
  ok?: unknown;
  error?: unknown;
  rateLimitsByLimitId?: Record<string, CodexBucket | null | undefined>;
  rateLimits?: CodexBucket;
  fetchedAt?: unknown;
  unavailable?: unknown;
  message?: unknown;
  manageUrl?: unknown;
  [key: string]: unknown;
}

interface UsageWindow {
  id: string;
  label: string;
  period: string;
  minutes?: number;
  usedPercent: number;
  resetsAt: number | null;
}

interface NormalizedUsage {
  ok: boolean;
  windows: UsageWindow[];
  error?: unknown;
  fetchedAt?: unknown;
  unavailable?: boolean;
  manageUrl?: unknown;
}

interface GoUsageItem {
  percent: number;
  status: string;
  resetsAt: string;
}

interface GoUsageResponse {
  usage?: Record<string, GoUsageItem | undefined>;
  [key: string]: unknown;
}

interface UsageResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

type UsageFetch = (
  url: string,
  init: {
    headers: Record<string, string>;
    redirect: 'error';
    signal: AbortSignal;
  },
) => Promise<UsageResponse>;

const crypto = require('node:crypto') as typeof import('node:crypto');
const MODES = ['api-equivalent', '5hour', 'weekly', 'monthly', 'urgent'];
function normalizeCodex(result: CodexResult | null | undefined): NormalizedUsage {
  if (!result?.ok)
    return { ok: false, error: result?.error || 'Subscription usage is unavailable', windows: [] };
  const windows: UsageWindow[] = [];
  const buckets: Record<string, CodexBucket | null | undefined> =
    result.rateLimitsByLimitId || (result.rateLimits ? { codex: result.rateLimits } : {});
  for (const [id, bucket] of Object.entries(buckets))
    for (const item of [bucket?.primary, bucket?.secondary].filter(Boolean) as CodexUsageItem[]) {
      if (!Number.isFinite(item.usedPercent)) continue;
      const minutes = item.windowDurationMins;
      windows.push({
        id,
        label: (bucket?.limitName as string) || id,
        period:
          minutes === 300
            ? '5hour'
            : minutes === 10080
              ? 'weekly'
              : minutes >= 40320
                ? 'monthly'
                : 'other',
        minutes,
        usedPercent: Math.max(0, Math.min(100, item.usedPercent)),
        resetsAt: Number.isFinite(item.resetsAt) ? item.resetsAt * 1000 : null,
      });
    }
  return {
    ok: true,
    windows,
    fetchedAt: result.fetchedAt,
    ...(result.unavailable
      ? { unavailable: true, error: result.message, manageUrl: result.manageUrl }
      : {}),
  };
}
function selectWindow(windows: UsageWindow[], mode: string): UsageWindow | null {
  const list = windows.filter(
    (w) => Number.isFinite(w.usedPercent) && (mode === 'urgent' || w.period === mode),
  );
  return (
    list.sort(
      (a, b) => b.usedPercent - a.usedPercent || (b.resetsAt || 0) - (a.resetsAt || 0),
    )[0] || null
  );
}
class GoUsage {
  fetch: UsageFetch;
  cache: { identity: string; value: NormalizedUsage; at: number } | null;
  pending: Map<string, Promise<NormalizedUsage>>;

  constructor(fetchImpl: UsageFetch = (...args) => fetch(...args)) {
    this.fetch = fetchImpl;
    this.cache = null;
    this.pending = new Map();
  }
  async read(key: string, force = false): Promise<NormalizedUsage> {
    if (!key)
      return {
        ok: false,
        error: 'Add your OpenCode Go API key in Model & connection settings',
        windows: [],
      };
    const identity = crypto.createHash('sha256').update(key).digest('hex');
    if (!force && this.cache?.identity === identity && Date.now() - this.cache!.at < 60000)
      return this.cache!.value;
    if (this.pending.has(identity)) return this.pending.get(identity)!;
    const request = (async (): Promise<NormalizedUsage> => {
      let value: NormalizedUsage;
      try {
        const response = await this.fetch('https://opencode.ai/zen/go/v1/usage', {
          headers: {
            Authorization: 'Bearer ' + key,
            'User-Agent':
              'CIBYP/' + (require('../../../package.json') as { version: string }).version,
          },
          redirect: 'error',
          signal: AbortSignal.timeout(15000),
        });
        if (!response.ok)
          throw new Error(
            response.status === 401
              ? 'OpenCode Go key is invalid'
              : response.status === 403
                ? 'OpenCode Go subscription is required'
                : `OpenCode Go usage request failed (${response.status})`,
          );
        const data = (await response.json()) as GoUsageResponse;
        const windows: UsageWindow[] = [];
        for (const [name, period] of [
          ['rolling', '5hour'],
          ['weekly', 'weekly'],
          ['monthly', 'monthly'],
        ] as Array<[string, string]>) {
          const item = data.usage?.[name];
          if (
            !item ||
            !Number.isFinite(item.percent) ||
            !['ok', 'rate-limited'].includes(item.status)
          )
            continue;
          windows.push({
            id: 'opencode-go',
            label: 'OpenCode Go',
            period,
            usedPercent: Math.max(0, Math.min(100, item.percent)),
            resetsAt: Number.isFinite(Date.parse(item.resetsAt)) ? Date.parse(item.resetsAt) : null,
          });
        }
        if (!windows.length) throw new Error('OpenCode Go did not provide usage data');
        value = { ok: true, windows, fetchedAt: Date.now() };
      } catch (error) {
        value = {
          ok: false,
          error: (error as { message?: unknown }).message,
          windows: [],
        };
      }
      this.cache = { identity, value, at: Date.now() };
      return value;
    })();
    this.pending.set(identity, request);
    try {
      return await request;
    } finally {
      this.pending.delete(identity);
    }
  }
}
export { GoUsage, normalizeCodex, selectWindow, MODES };
