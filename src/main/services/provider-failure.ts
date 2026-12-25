/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface ProviderFailureValue {
  response?: { error?: unknown };
  error?: unknown;
  message?: unknown;
  detail?: string | Array<{ msg?: unknown }>;
  status?: unknown;
  code?: unknown;
}

interface ProviderFailureDetail {
  message?: unknown;
  code?: unknown;
  type?: unknown;
  status?: unknown;
}

interface ProviderFailureDefaults {
  status?: unknown;
  error?: unknown;
  kind?: string;
  [key: string]: unknown;
}

interface ProviderFailureResult {
  ok: false;
  error: string;
  status?: unknown;
  code?: unknown;
  kind?: string;
  retryable?: boolean;
  [key: string]: unknown;
}

// Keep gateway refusals distinct from authentication and transient transport
// failures. These decisions belong to the provider and cannot be repaired by
// sanitizing a conversation or repeating it as a non-streaming request.
function providerFailure(
  raw: unknown,
  defaults: ProviderFailureDefaults = {},
): ProviderFailureResult {
  let value: unknown = raw;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      // Gateways also return plain text with non-JSON content types.
    }
  }
  const record = value && typeof value === 'object' ? (value as ProviderFailureValue) : undefined;
  const detail = record?.response?.error || record?.error || value;
  const detailRecord =
    detail && typeof detail === 'object' ? (detail as ProviderFailureDetail) : undefined;
  const message =
    (typeof detail === 'string' ? detail : detailRecord?.message) ||
    record?.message ||
    (typeof record?.detail === 'string' ? record.detail : record?.detail?.[0]?.msg) ||
    detailRecord?.code ||
    defaults.error ||
    `HTTP ${defaults.status || 'error'}`;
  const status = defaults.status ?? record?.status ?? detailRecord?.status;
  const code = detailRecord?.code || detailRecord?.type || record?.code;
  const error = String(message);
  let reason: string | undefined;
  if (
    /abusive traffic.*\bIP\b|\bIP address\b.*(?:blocked|flagged)|free model gateway detect abuse traffic/i.test(
      error,
    )
  )
    reason = 'ip_blocked';
  else if (
    code === 'FreeTierError' ||
    /free tier can only be used from within OpenCode/i.test(error)
  )
    reason = 'client_restricted';
  else if (code === 'RegionError' || /model is not available in your country/i.test(error))
    reason = 'region_restricted';

  return {
    ok: false,
    error,
    ...(status != null ? { status } : {}),
    ...(code ? { code } : {}),
    ...(reason
      ? { kind: 'provider-policy', reason, retryable: false }
      : code === 'CIBYP_PRIVACY_UNAVAILABLE' ||
          /Network privacy is enabled but Tor is not connected/i.test(error)
        ? { kind: 'privacy', retryable: false }
        : defaults.kind
          ? { kind: defaults.kind }
          : status === 401 || status === 403
            ? { kind: 'auth', retryable: false }
            : {}),
  };
}

export { providerFailure };
