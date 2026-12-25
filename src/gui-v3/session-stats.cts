/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: __i18nT } = require('../shared/i18n.cjs');

const count = (value: unknown): number =>
  Number.isFinite(value) && (value as number) > 0 ? Math.round(value as number) : 0;
function formatTokens(value: unknown, estimated?: unknown): string {
  let n = count(value);
  let unit = 0;
  while (n >= 1000 && unit < 5) {
    n /= 1000;
    unit++;
  }
  return (
    (estimated ? '~' : '') + n.toFixed(Math.min(unit, 2)) + ['', 'K', 'M', 'G', 'T', 'P'][unit]
  );
}

function cacheHit(
  cached: unknown,
  reported: number,
  available: unknown,
  hasUsage: unknown,
  fmt: (n: unknown) => string,
): string {
  if (!available) return hasUsage ? __i18nT('v3.bridge.fbc808f3') : __i18nT('v3.bridge.0a2af203');
  const rate = reported ? Math.min(100, (count(cached) / reported) * 100) : 0;
  return fmt(cached) + ' (' + rate.toFixed(1) + '%)';
}

// Both popovers use the same context snapshot as V2. Cumulative billing
// counters and the current request window are different quantities.
function sessionStats(session: Record<string, any>, stats?: Record<string, any> | null) {
  const ctx = stats?.context || {};
  const usage = stats?.usage || {};
  const detail = ctx.detail || {};
  const reported =
    count(usage.cacheReportedPrompt) ||
    (usage.cached && !usage.estimated ? count(usage.prompt) : 0);
  const fmt = (n: unknown) => formatTokens(n, usage.estimated);
  const cache = cacheHit(usage.cached, reported, usage.cacheReports || reported, usage.total, fmt);
  const costUSD = stats?.costUSD;
  const cost =
    Number.isFinite(costUSD) && costUSD > 0
      ? (usage.estimated ? '~$' : '$') + costUSD.toFixed(costUSD >= 0.01 ? 4 : 6)
      : '';
  const rows: unknown[][] = [];
  if (stats?.usage) {
    rows.push([
      usage.estimated ? __i18nT('v3.bridge.33cdac21') : __i18nT('v3.bridge.b31cb339'),
      '',
    ]);
    rows.push(
      [__i18nT('v3.bridge.e8850440'), fmt(usage.prompt)],
      [__i18nT('v3.bridge.ded698ae'), fmt(usage.completion)],
      [__i18nT('v3.bridge.3af1ac5b'), fmt(usage.total)],
      [__i18nT('v3.ui.b3c96328'), cache],
    );
    const last = usage.lastCache;
    if (last)
      rows.push([
        __i18nT('v3.bridge.05995840'),
        cacheHit(last.cached, last.prompt, last.reported, true, fmt),
      ]);
    if (usage.cacheCreation) rows.push([__i18nT('v3.bridge.3dba5527'), fmt(usage.cacheCreation)]);
  }
  // Model IDs are user data. Keep them separate from translatable UI labels.
  const usageByModel: Record<string, any> = stats?.usageByModel || {};
  const models = Object.entries(usageByModel)
    .filter(([, item]) => item?.total || item?.prompt || item?.completion)
    .map(([name, item]) => [name, fmt(item.total)]);
  const status =
    (
      {
        idle: __i18nT('v3.bridge.837e7a10'),
        running: __i18nT('ui.tui.running'),
        queued: __i18nT('panel.superAgent.queued'),
        waiting_approval: __i18nT('v3.bridge.db942675'),
        waiting_tool_auth: __i18nT('panel.walletStatus.approval-required'),
        waiting_question: __i18nT('v3.bridge.ac699526'),
        interrupted: __i18nT('panel.quantEvent.qeInterrupted'),
        error: __i18nT('ui.tools.failed'),
        done: __i18nT('panel.quantEvent.qeComplete'),
        stopped: __i18nT('panel.superAgent.stopped'),
        crashed: __i18nT('v3.bridge.eab388d1'),
      } as Record<string, string>
    )[session.status] || (session.busy ? __i18nT('ui.tui.running') : __i18nT('v3.bridge.837e7a10'));
  const workspace = session.codeWorkspacePath || session.workspacePath || '';
  const now = Date.now();
  const runStart = stats?.runStartedAt || stats?.workStartAt;
  const ticking = !!(session.busy && runStart);
  const live = stats?.workStartAt ? Math.max(0, now - stats.workStartAt) : 0;
  const run = ticking ? Math.max(0, now - runStart) : count(stats?.lastRunMs);
  const seconds = Math.floor((count(stats?.workingMs) + live) / 1000);
  const elapsed = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
  return {
    id: session.key,
    status,
    cost,
    rows,
    cache,
    models,
    elapsed: seconds
      ? elapsed
      : session.busy
        ? __i18nT('v3.bridge.6f1972e4')
        : __i18nT('v3.bridge.062e5e67'),
    working_ms: count(stats?.workingMs) + live,
    run_ms: run,
    ticking,
    session_cost: stats?.costUSD || 0,
    workspace:
      session.workspaceName ||
      workspace.split(/[\\/]/).filter(Boolean).pop() ||
      __i18nT('v3.ui.53e2db70'),
    used: count(ctx.used ?? stats?.contextTokens ?? stats?.estimatedTokens),
    max: count(ctx.max ?? stats?.maxContextLength),
    reserve: count(ctx.reserve),
    exact: ctx.exact === true,
    system: count(detail.system),
    tools: count(detail.tools),
    chat: count(detail.chat),
    tool: count(detail.tool),
    summaries: count(detail.summaries),
    total: fmt(usage.total),
  };
}

module.exports = { sessionStats };
