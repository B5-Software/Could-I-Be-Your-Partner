/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */

/** Core IPC / RPC / capability manifest contracts. */

export interface IpcRequest {
  channel: string;
  args?: unknown[];
  requestId?: string;
}

export interface IpcResponse<T = unknown> {
  ok: boolean;
  result?: T;
  error?: string;
  code?: string;
}

export interface RpcFrame {
  type?: string;
  id?: string | number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
  [key: string]: unknown;
}

export interface CapabilityManifest {
  version?: number;
  protocol?: number;
  capabilities?: Record<string, boolean | string | number | unknown>;
  features?: string[];
  [key: string]: unknown;
}

export type IpcHandler = (...args: unknown[]) => unknown | Promise<unknown>;
