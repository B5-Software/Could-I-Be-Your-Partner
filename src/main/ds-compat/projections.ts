/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface ProjectionEventData {
  turn?: number;
  target: 'next-turn' | 'next-step';
  start: number;
  removedCount?: number;
  inserted: unknown[];
}
interface ProjectionEvent {
  type: string;
  seq: number;
  data: ProjectionEventData;
}
interface TurnBoundaryState {
  openTurnStartSeq: number | null;
  lastStepStartSeq: number | null;
  lastStepBoundary: { kind: 'start' | 'end'; seq: number } | null;
  lastTurn: number;
}
interface InboxState {
  'next-turn': unknown[];
  'next-step': unknown[];
}
interface ProjectionRegistration {
  key: string;
  stateVersion: number;
  stateSchema: unknown;
  init: () => unknown;
  apply: (state: unknown, event: ProjectionEvent) => unknown;
}
interface ProjectionsContext {
  sessionProjections: {
    register(definition: ProjectionRegistration): unknown;
  };
}
async function setupProjections(ctx: ProjectionsContext) {
  // Reuse the SDK's ESM copy, including its validators and locale tables.
  const { z } = await import('zod');
  ctx.sessionProjections.register({
    key: 'turnBoundary',
    stateVersion: 2,
    stateSchema: z.object({
      openTurnStartSeq: z.number().int().nonnegative().nullable(),
      lastStepStartSeq: z.number().int().nonnegative().nullable(),
      lastStepBoundary: z
        .object({ kind: z.enum(['start', 'end']), seq: z.number().int().nonnegative() })
        .nullable(),
      lastTurn: z.number().int().nonnegative(),
    }),
    init: () => ({
      openTurnStartSeq: null,
      lastStepStartSeq: null,
      lastStepBoundary: null,
      lastTurn: 0,
    }),
    apply: (state, event) => {
      const current = state as TurnBoundaryState;
      if (event.type === 'turn/start')
        return { ...current, openTurnStartSeq: event.seq, lastTurn: event.data.turn };
      if (event.type === 'turn/end') return { ...current, openTurnStartSeq: null };
      if (event.type === 'step/start')
        return {
          ...current,
          lastStepStartSeq: event.seq,
          lastStepBoundary: { kind: 'start', seq: event.seq },
        };
      if (event.type === 'step/end')
        return { ...current, lastStepBoundary: { kind: 'end', seq: event.seq } };
      return current;
    },
  });
  ctx.sessionProjections.register({
    key: 'inbox',
    stateVersion: 1,
    stateSchema: z.object({ 'next-turn': z.array(z.any()), 'next-step': z.array(z.any()) }),
    init: () => ({ 'next-turn': [], 'next-step': [] }),
    apply: (state, event) => {
      const current = state as InboxState;
      if (event.type !== 'agent/inbox/spliced') return current;
      const op = event.data,
        queue = [...current[op.target]];
      if (
        !Number.isSafeInteger(op.start) ||
        op.start < 0 ||
        op.start > queue.length ||
        !Number.isSafeInteger(op.removedCount || 0) ||
        (op.removedCount || 0) < 0 ||
        (op.removedCount || 0) > queue.length - op.start
      )
        throw new Error('Invalid durable inbox splice');
      queue.splice(op.start, op.removedCount || 0, ...op.inserted);
      return { ...current, [op.target]: queue };
    },
  });
}
export = { setupProjections };
