/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { randomUUID } = require('node:crypto');
const { StringDecoder } = require('node:string_decoder');
import type { Readable, Writable } from 'node:stream';
const PREFIX = 'CIBYP_PLUGIN_RPC ';

interface RpcFrame {
  type?: string;
  id?: string;
  method?: string;
  args?: unknown;
  name?: string;
  value?: unknown;
  error?: { message?: string; code?: string } | null;
  [key: string]: unknown;
}

interface RpcPeerHandlers {
  request?: (method: string, args: unknown, signal: AbortSignal) => unknown;
  event?: (name: unknown, value: unknown) => unknown;
  close?: (error: unknown) => unknown;
}

interface PendingRequest {
  settle(error: unknown, value?: unknown): void;
}

// Symmetric, multiplexed transport over an SSH channel or ordinary process pipes.
// Cancelling one call never terminates unrelated plugin jobs or retries a mutation.
class RpcPeer {
  declare input: Readable;
  declare output: Writable;
  declare requestHandler?: (method: string, args: unknown, signal: AbortSignal) => unknown;
  declare eventHandler?: (name: unknown, value: unknown) => unknown;
  declare onClose?: (error: unknown) => unknown;
  declare pending: Map<string, PendingRequest>;
  declare active: Map<string, AbortController>;
  declare events: Promise<unknown>;
  declare decoder: InstanceType<typeof StringDecoder>;
  declare buffer: string;
  declare closed: boolean;
  declare receive: (bytes: Buffer | string) => void;
  declare ended: () => void;
  declare failed: (error: Error) => void;

  constructor(input: Readable, output: Writable, { request, event, close }: RpcPeerHandlers = {}) {
    this.input = input;
    this.output = output;
    this.requestHandler = request;
    this.eventHandler = event;
    this.onClose = close;
    this.pending = new Map();
    this.active = new Map();
    this.events = Promise.resolve();
    this.decoder = new StringDecoder('utf8');
    this.buffer = '';
    this.closed = false;
    this.receive = (bytes: Buffer | string) => {
      this.buffer += this.decoder.write(bytes);
      if (Buffer.byteLength(this.buffer) > 32 * 1024 * 1024)
        return this.close(new Error('Plugin RPC frame exceeded 32 MiB'));
      let index;
      while ((index = this.buffer.indexOf('\n')) !== -1) {
        const line = this.buffer.slice(0, index);
        this.buffer = this.buffer.slice(index + 1);
        if (!line.startsWith(PREFIX)) continue;
        try {
          void this.frame(JSON.parse(line.slice(PREFIX.length))).catch((error) =>
            this.close(error),
          );
        } catch (error) {
          this.close(error);
        }
      }
    };
    this.ended = () => this.close(new Error('Plugin runtime disconnected'));
    this.failed = (error: Error) => this.close(error);
    input.on('data', this.receive);
    input.on('end', this.ended);
    input.on('error', this.failed);
    output.on('error', this.failed);
  }
  write(frame: RpcFrame) {
    if (this.closed) throw new Error('Plugin runtime disconnected');
    this.output.write(PREFIX + JSON.stringify(frame) + '\n');
  }
  emit(name: string, value: unknown) {
    this.write({ type: 'event', name, value });
  }
  ask(
    method: string,
    args: unknown,
    { signal, timeoutMs = 120000 }: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<unknown> {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const id = randomUUID();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const settle = (error: unknown, value?: unknown) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        this.pending.delete(id);
        error ? reject(error) : resolve(value);
      };
      const abort = () => {
        try {
          this.write({ type: 'cancel', id });
        } catch {}
        settle(
          signal?.reason || Object.assign(new Error('Plugin RPC timed out'), { code: 'TIMEOUT' }),
        );
      };
      this.pending.set(id, { settle });
      signal?.addEventListener('abort', abort, { once: true });
      if (timeoutMs > 0) timer = setTimeout(abort, timeoutMs);
      try {
        this.write({ type: 'request', id, method, args });
      } catch (error) {
        settle(error);
      }
    });
  }
  async frame(frame: RpcFrame) {
    if (frame.type === 'event') {
      const delivered = this.events.then(() => {
        if (!this.closed) return this.eventHandler?.(frame.name, frame.value);
      });
      this.events = delivered.catch(() => {});
      await delivered;
      return;
    }
    if (frame.type === 'response') {
      this.pending
        .get(frame.id as string)
        ?.settle(
          frame.error
            ? Object.assign(new Error(frame.error.message), { code: frame.error.code })
            : null,
          frame.value,
        );
      return;
    }
    if (frame.type === 'cancel') {
      this.active.get(frame.id as string)?.abort(new Error('Plugin request cancelled'));
      return;
    }
    if (
      frame.type !== 'request' ||
      typeof frame.id !== 'string' ||
      typeof frame.method !== 'string'
    )
      return;
    const controller = new AbortController();
    this.active.set(frame.id, controller);
    let response: { value?: unknown; error?: { message: string; code?: string } };
    try {
      await this.events;
      if (this.closed) return;
      controller.signal.throwIfAborted();
      response = {
        value: await this.requestHandler?.(frame.method, frame.args, controller.signal),
      };
    } catch (error) {
      const failure = error as { message?: string; code?: string };
      response = { error: { message: failure.message || String(error), code: failure.code } };
    } finally {
      this.active.delete(frame.id);
    }
    if (!this.closed) this.write({ type: 'response', id: frame.id, ...response });
  }
  close(error: unknown = new Error('Plugin runtime closed')) {
    if (this.closed) return;
    this.closed = true;
    this.input.off('data', this.receive);
    this.input.off('end', this.ended);
    for (const { settle } of this.pending.values()) settle(error);
    for (const controller of this.active.values()) controller.abort(error);
    this.active.clear();
    this.buffer = '';
    this.onClose?.(error);
  }
}
export = { RpcPeer };
