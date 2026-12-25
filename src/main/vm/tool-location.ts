/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
const { AsyncLocalStorage } = require('node:async_hooks') as typeof import('node:async_hooks');

interface ToolLocationService {
  runtime: { location?: string };
  emergencyHost?: unknown;
}

type ServiceGetter = () => ToolLocationService | null | undefined;

const location = new AsyncLocalStorage<string>();
function isVmOperation(getService?: ServiceGetter): boolean {
  const selected = location.getStore();
  if (selected) return selected === 'vm';
  const service = getService?.();
  return service?.runtime.location === 'vm' && !service.emergencyHost;
}
function withToolLocation<T>(getService: ServiceGetter | undefined, operation: () => T): T {
  return location.run(isVmOperation(getService) ? 'vm' : 'host', operation);
}
function withRuntimeLocation<T>(getService: () => ToolLocationService, operation: () => T): T {
  const service = getService();
  return location.run(
    service.runtime.location === 'vm' && !service.emergencyHost ? 'vm' : 'host',
    operation,
  );
}
export = { isVmOperation, withToolLocation, withRuntimeLocation };
