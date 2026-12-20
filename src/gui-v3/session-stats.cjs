/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const count = value => Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
const fmt = value => count(value).toLocaleString('en-US');

function cacheHit(cached, reported, available, hasUsage) {
  if (!available) return hasUsage ? '接口未返回缓存数据' : '尚无请求用量';
  const rate = reported ? Math.min(100, count(cached) / reported * 100) : 0;
  return fmt(cached) + ' (' + rate.toFixed(1) + '%)';
}

// Both popovers use the same context snapshot as V2. Cumulative billing
// counters and the current request window are different quantities.
function sessionStats(session, stats) {
  const ctx = stats?.context || {};
  const usage = stats?.usage || {};
  const detail = ctx.detail || {};
  const reported = count(usage.cacheReportedPrompt) || (usage.cached && !usage.estimated ? count(usage.prompt) : 0);
  const cache = cacheHit(usage.cached, reported, usage.cacheReports || reported, usage.total);
  const cost = Number.isFinite(stats?.costUSD) && stats.costUSD > 0
    ? (usage.estimated ? '~$' : '$') + stats.costUSD.toFixed(stats.costUSD >= 0.01 ? 4 : 6) : '';
  const rows = [];
  if (usage.total) {
    rows.push([usage.estimated ? '会话累计 Token（估算）' : '会话累计 Token', fmt(usage.total)]);
    rows.push(['输入', fmt(usage.prompt)], ['输出', fmt(usage.completion)], ['缓存命中（已报告输入）', cache]);
    const last = usage.lastCache;
    if (last) rows.push(['最近请求命中', cacheHit(last.cached, last.prompt, last.reported, true)]);
    if (usage.cacheCreation) rows.push(['缓存创建', fmt(usage.cacheCreation)]);
    const models = Object.entries(stats?.usageByModel || {});
    if (models.length > 1) for (const [name, item] of models) rows.push([name, fmt(item?.total)]);
    if (cost) rows.push(['费用（合计）', cost]);
  }
  const status = {
    idle: '空闲', running: '运行中', queued: '排队中', waiting_approval: '等待审批',
    waiting_tool_auth: '等待工具授权', waiting_question: '等待回答', interrupted: '已中断', error: '发生错误',
  }[session.status] || (session.busy ? '运行中' : '空闲');
  const workspace = session.codeWorkspacePath || session.workspacePath || '';
  const live = stats?.workStartAt ? Math.max(0, Date.now() - stats.workStartAt) : 0;
  const seconds = Math.floor((count(stats?.workingMs) + live) / 1000);
  const elapsed = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
  return {
    id: session.key, status, cost, rows, cache,
    elapsed: seconds ? elapsed : session.busy ? '进行中' : '未开始',
    working_ms: count(stats?.workingMs) + live, session_cost: stats?.costUSD || 0,
    workspace: session.workspaceName || workspace.split(/[\\/]/).filter(Boolean).pop() || '未选择',
    used: count(ctx.used ?? stats?.contextTokens ?? stats?.estimatedTokens),
    max: count(ctx.max ?? stats?.maxContextLength), reserve: count(ctx.reserve), exact: ctx.exact === true,
    system: count(detail.system), tools: count(detail.tools), chat: count(detail.chat),
    tool: count(detail.tool), summaries: count(detail.summaries),
    total: (usage.estimated ? '~' : '') + fmt(usage.total),
  };
}

module.exports = { sessionStats };
