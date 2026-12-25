/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const URL = 'https://chatgpt.com/backend-api/wham/usage';

interface CodexWindowInput {
  used_percent?: unknown;
  limit_window_seconds?: unknown;
  reset_at?: unknown;
  reset_after_seconds?: unknown;
}

interface CodexUsageLimitInput {
  primary_window?: unknown;
  secondary_window?: unknown;
  allowed?: unknown;
}

interface CodexUsageRow {
  limit_name?: string;
  metered_feature?: string;
  rate_limit?: CodexUsageLimitInput | null;
}

interface CodexResetCreditInput {
  expires_at?: unknown;
  expiresAt?: unknown;
  [key: string]: unknown;
}

interface CodexUsageInput {
  rate_limit?: CodexUsageLimitInput | null;
  additional_rate_limits?: CodexUsageRow[] | null;
  plan_type?: unknown;
  credits?: unknown;
  rate_limit_reset_credits?: {
    available_count?: unknown;
    availableCount?: unknown;
    credits?: CodexResetCreditInput[] | null;
  } | null;
  [key: string]: unknown;
}

interface CodexWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

interface CodexLimitResult {
  limitId: string;
  limitName: string;
  primary: CodexWindow | null;
  secondary: CodexWindow | null;
  planType: unknown;
  allowed: unknown;
  credits: unknown;
}

interface CodexResetCredit {
  id?: string;
  status?: string;
  expiresAt?: number | null;
  [key: string]: unknown;
}

interface CodexUsageResult {
  ok: boolean;
  error?: string;
  redemption?: unknown;
  limits?: CodexUsageResult | null;
  rateLimitsByLimitId?: Record<string, CodexLimitResult>;
  rateLimits?: CodexLimitResult;
  rateLimitResetCredits?: {
    availableCount?: number;
    credits?: CodexResetCredit[];
  } | null;
  fetchedAt?: number;
  source?: string;
  [key: string]: unknown;
}

interface CodexConsume {
  idempotencyKey?: string;
  creditId?: string;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface ReadCodexUsageHttpOptions {
  token: string;
  accountId?: string;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  consume?: CodexConsume;
}

function window(value: unknown, now: number): CodexWindow | null {
  const v = value as CodexWindowInput | null | undefined;
  if (!v || !Number.isFinite(v.used_percent)) return null;
  return {
    usedPercent: Math.max(0, Math.min(100, v.used_percent as number)),
    windowDurationMins: Number.isFinite(v.limit_window_seconds)
      ? (v.limit_window_seconds as number) / 60
      : null,
    resetsAt: Number.isFinite(v.reset_at)
      ? (v.reset_at as number)
      : Number.isFinite(v.reset_after_seconds)
        ? Math.floor(now / 1000) + (v.reset_after_seconds as number)
        : null,
  };
}
function normalizeCodexUsage(data: unknown, now = Date.now()): CodexUsageResult {
  if (!data || typeof data !== 'object') throw new Error('Invalid Codex usage response');
  const payload = data as CodexUsageInput;
  const rows: CodexUsageRow[] = [
    { limit_name: 'codex', rate_limit: payload.rate_limit },
    ...(payload.additional_rate_limits || []),
  ];
  const rateLimitsByLimitId: Record<string, CodexLimitResult> = {};
  for (const row of rows) {
    const id = row.limit_name || row.metered_feature;
    if (!id || ['__proto__', 'prototype', 'constructor'].includes(id)) continue;
    const limit = row.rate_limit;
    if (!limit) continue;
    rateLimitsByLimitId[id] = {
      limitId: id,
      limitName: row.limit_name || id,
      primary: window(limit.primary_window, now),
      secondary: window(limit.secondary_window, now),
      planType: payload.plan_type || null,
      allowed: limit.allowed,
      credits: payload.credits || null,
    };
  }
  if (!Object.keys(rateLimitsByLimitId).length)
    throw new Error('This account returned no readable Codex quota windows');
  return {
    ok: true,
    rateLimitsByLimitId,
    rateLimits: rateLimitsByLimitId.codex || Object.values(rateLimitsByLimitId)[0],
    rateLimitResetCredits: payload.rate_limit_reset_credits
      ? {
          availableCount: (payload.rate_limit_reset_credits.available_count ??
            payload.rate_limit_reset_credits.availableCount) as number | undefined,
          credits: payload.rate_limit_reset_credits.credits?.map((card) => ({
            ...card,
            expiresAt:
              typeof card.expires_at === 'string'
                ? Date.parse(card.expires_at) / 1000
                : ((card.expires_at ?? card.expiresAt) as number | null | undefined),
          })),
        }
      : null,
    fetchedAt: now,
    source: 'codex-subscription',
  };
}
async function readCodexUsageHttp({
  token,
  accountId,
  signal,
  fetchImpl = globalThis.fetch,
  consume,
}: ReadCodexUsageHttpOptions): Promise<CodexUsageResult> {
  if (consume && !/^[a-f0-9-]{36}$/i.test(consume.idempotencyKey || ''))
    throw new Error('Invalid reset request');
  const response = await fetchImpl(
    consume ? URL.replace(/usage$/, 'rate-limit-reset-credits/consume') : URL,
    {
      method: consume ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/json',
        'User-Agent': 'CIBYP/' + (require('../../../package.json') as { version: string }).version,
        ...(accountId ? { 'ChatGPT-Account-Id': accountId } : {}),
        ...(consume ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(consume
        ? {
            body: JSON.stringify({
              redeem_request_id: consume.idempotencyKey,
              ...(consume.creditId ? { credit_id: consume.creditId } : {}),
            }),
          }
        : {}),
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000),
    },
  );
  if (!response.ok) {
    const error = new Error(
      response.status === 401
        ? 'Codex quota authorization expired; reconnect it in account settings'
        : `Codex usage request failed (HTTP ${response.status})`,
    ) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  if (!consume) return normalizeCodexUsage(await response.json());
  // A redemption is never retried, even if the subsequent read fails.
  const redemption = await response.json();
  const limits = await readCodexUsageHttp({ token, accountId, signal, fetchImpl }).catch(
    () => null,
  );
  return { ok: true, redemption, limits };
}
export { readCodexUsageHttp, normalizeCodexUsage };
