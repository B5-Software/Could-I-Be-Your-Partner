/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { AsyncLocalStorage }: typeof import('node:async_hooks') = require('node:async_hooks');
import type { AsyncLocalStorage as AsyncLocalStorageInstance } from 'node:async_hooks';

interface ExecutionAgent {
  id?: string;
  mode?: string;
  session?: { header?: { cwd?: string; [key: string]: unknown }; [key: string]: unknown };
  [key: string]: unknown;
}

interface ExecutionStore {
  agent?: ExecutionAgent;
  cwd?: string;
  mode?: string;
  signal?: AbortSignal;
  policy?: unknown;
  sandboxMode?: string;
  [key: string]: unknown;
}

const execution: AsyncLocalStorageInstance<ExecutionStore> = new AsyncLocalStorage();
async function bounded<T>(
  task: T | PromiseLike<T>,
  parentSignal?: AbortSignal,
  label = 'Plugin hook',
  timeoutMs = 30000,
): Promise<T> {
  const signal = parentSignal
    ? AbortSignal.any([parentSignal, AbortSignal.timeout(timeoutMs)])
    : AbortSignal.timeout(timeoutMs);
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () =>
      reject(
        Object.assign(new Error(label + ' cancelled or timed out', { cause: signal.reason }), {
          code: 'PLUGIN_HOOK_CANCELLED',
        }),
      );
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(task)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort));
  });
}
export = { execution, currentExecution: () => execution.getStore() || {}, bounded };
