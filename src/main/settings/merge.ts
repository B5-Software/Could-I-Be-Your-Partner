/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

interface TokenPolicyApi {
  migratePatch<T extends Record<string, unknown>>(patch: T): T;
  normalize<T extends Record<string, unknown>>(settings: T): T;
}
interface ApprovalPolicyApi {
  migratePatch<T extends Record<string, unknown>>(patch: T): T;
  normalize<T extends Record<string, unknown>>(settings: T): T;
}
interface AgentIterationsApi {
  migrate<T extends Record<string, unknown>>(settings: T): T;
}

const forbidden = new Set(['__proto__', 'prototype', 'constructor']);
const TokenPolicy = require('../../shared/token-policy') as TokenPolicyApi;
const ApprovalPolicy = require('../../shared/approval-policy') as ApprovalPolicyApi;
const AgentIterations = require('../../shared/agent-iterations') as AgentIterationsApi;
function isRecord(value: unknown): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value))
  );
}

/** Merge partial settings without erasing sibling fields or mutating defaults. */
function mergeSettings(defaults: Record<string, unknown>, saved: unknown): Record<string, unknown> {
  if (!isRecord(saved)) throw new TypeError('Settings must be an object');
  function merge(
    base: Record<string, unknown>,
    value: Record<string, unknown>,
    depth: number,
    path = '',
  ): Record<string, unknown> {
    if (depth > 32) throw new RangeError('Settings nesting is too deep');
    const result: Record<string, unknown> = {};
    for (const key of new Set([...Object.keys(base), ...Object.keys(value)])) {
      if (forbidden.has(key)) continue;
      const original = base[key];
      const incoming = Object.hasOwn(value, key) ? value[key] : original;
      const nextPath = path ? `${path}.${key}` : key;
      if (nextPath === 'budget.models' && Object.hasOwn(value, key) && isRecord(incoming))
        result[key] = merge({}, incoming, depth + 1, nextPath);
      else if (isRecord(original))
        result[key] = merge(original, isRecord(incoming) ? incoming : {}, depth + 1, nextPath);
      else if (isRecord(incoming)) result[key] = merge({}, incoming, depth + 1, nextPath);
      else result[key] = structuredClone(incoming);
    }
    return result;
  }
  return merge(defaults, AgentIterations.migrate(saved), 0);
}

function loadSettings(
  defaults: Record<string, unknown>,
  saved: unknown,
  legacyTuiPreferences: Record<string, unknown> = {},
): Record<string, unknown> {
  let input = isRecord(saved) ? saved : {};
  // The former standalone file is read only for migration. New values live in
  // shared settings, so /thinking, /theme and the GUI edit the same preferences.
  const tui: Record<string, unknown> = {
    ...(isRecord(input.tui) ? input.tui : {}),
  };
  for (const key of ['thinkingExpanded', 'followGuiTheme']) {
    if (typeof tui[key] !== 'boolean' && typeof legacyTuiPreferences?.[key] === 'boolean')
      tui[key] = legacyTuiPreferences[key];
  }
  if (Object.keys(tui).length) input = { ...input, tui };
  return mergePreferences(defaults, input);
}

function mergePreferences(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const migrated = ApprovalPolicy.migratePatch(TokenPolicy.migratePatch(patch));
  const result = ApprovalPolicy.normalize(TokenPolicy.normalize(mergeSettings(base, migrated)));
  const agent = result.agent as Record<string, unknown> | undefined;
  if (agent && !['balanced', 'parallel', 'sequential'].includes(String(agent.toolCallStrategy)))
    agent.toolCallStrategy = 'balanced';
  return result;
}

export { mergeSettings, mergePreferences, loadSettings };
