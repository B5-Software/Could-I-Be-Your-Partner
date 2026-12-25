/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { parentPort, workerData } =
  require('node:worker_threads') as typeof import('node:worker_threads');
try {
  const data = workerData as { walkForward?: unknown; candles?: unknown; config?: unknown };
  const run = (
    data.walkForward ? require('./walk-forward').runWalkForward : require('./backtest').runBacktest
  ) as (candles: unknown, config: unknown) => unknown;
  parentPort!.postMessage({ result: run(data.candles, data.config) });
} catch (error) {
  parentPort!.postMessage({ error: (error as { message?: unknown }).message });
}
export {};
