/* SPDX-License-Identifier: GPL-3.0-or-later */
(function (root: Record<string, unknown>) {
  'use strict';
  const DEFAULT_ITERATIONS = 1024;
  const valid = (value: unknown): value is number =>
    Number.isSafeInteger(value) && (value as number) >= 0;
  const limit = (value: unknown): number => (valid(value) ? value : DEFAULT_ITERATIONS);
  function migrate<T extends Record<string, unknown>>(settings: T): T {
    const agent = settings?.agent;
    if (!agent || typeof agent !== 'object' || Array.isArray(agent)) return settings;
    const { maxIterations, ...current } = agent as Record<string, unknown>;
    if (!Object.hasOwn(current, 'iterationLimit') && valid(maxIterations) && maxIterations !== 50)
      current.iterationLimit = maxIterations;
    if (Object.hasOwn(current, 'iterationLimit'))
      current.iterationLimit = limit(current.iterationLimit);
    return { ...settings, agent: current } as T;
  }
  const api = { DEFAULT_ITERATIONS, valid, limit, migrate };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AgentIterations = api;
})(
  typeof globalThis !== 'undefined'
    ? (globalThis as Record<string, unknown>)
    : (globalThis as Record<string, unknown>),
);
