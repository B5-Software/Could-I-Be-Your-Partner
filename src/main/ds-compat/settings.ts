/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { Service } = require('@deepseek-ai/cordis');
const path: typeof import('node:path') = require('node:path');
const FORBIDDEN = new Set(['__proto__', 'prototype', 'constructor']);
const secretName = /(?:api.?key|password|secret|token|credential|private.?key)/i;

interface SecretReport {
  path: string[];
  present: boolean;
}

interface SchemaLike {
  (value: unknown): unknown;
  meta?: { role?: string; [key: string]: unknown };
  inner?: SchemaLike;
  dict?: Record<string, SchemaLike>;
  toJSON?: () => unknown;
  [key: string]: unknown;
}

interface SettingsOptions {
  dataDir?: string;
  manifestPath?: string;
  setPluginConfig?: (ns: string, value: unknown) => unknown;
  [key: string]: unknown;
}

interface SettingsEntry {
  ns: string;
  autoGenerate: boolean;
  schema: SchemaLike | undefined;
  value: unknown;
  revision: number;
}

interface ConfigureOptions {
  auto?: boolean;
}

interface SettingsOperation {
  op: string;
  path?: unknown[];
  value?: unknown;
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}
function redact(
  value: unknown,
  schema?: SchemaLike,
  trail: string[] = [],
  secrets: SecretReport[] = [],
): unknown {
  if (schema?.meta?.role === 'secret' || secretName.test(trail.at(-1) || '')) {
    secrets.push({ path: trail, present: value !== undefined && value !== '' });
    return undefined;
  }
  if (Array.isArray(value))
    return value.map((v, i) => redact(v, schema?.inner, [...trail, String(i)], secrets) ?? null);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([k]) => !FORBIDDEN.has(k))
        .map(([k, v]) => [k, redact(v, schema?.dict?.[k] || schema?.inner, [...trail, k], secrets)])
        .filter(([, v]) => v !== undefined),
    );
  return value;
}
function merge(a: unknown, b: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(a as Record<string, unknown>) };
  for (const [key, value] of Object.entries(b)) {
    if (FORBIDDEN.has(key)) throw new TypeError('Invalid settings key');
    out[key] =
      value && typeof value === 'object' && !Array.isArray(value)
        ? merge(
            (a as Record<string, unknown> | undefined)?.[key] || {},
            value as Record<string, unknown>,
          )
        : value;
  }
  return out;
}
class CibypSettings extends Service {
  constructor(ctx: unknown, options: SettingsOptions) {
    super(ctx, 'settings');
    this.options = options;
    this.entries = new Map<string, SettingsEntry>();
    this.locks = new Map<string, Promise<void>>();
    this.documentPath =
      options.manifestPath || path.join(options.dataDir || process.cwd(), 'plugins.json');
  }
  get writable() {
    return typeof this.options.setPluginConfig === 'function';
  }
  prepareDocument() {
    return Promise.resolve(this.documentPath);
  }
  configure({ auto = true }: ConfigureOptions = {}) {
    const owner = this.ctx[Symbol.for('cibyp.plugin.owner')];
    if (!owner) return () => {};
    const entry = this.entries.get(owner.pluginId);
    if (!entry) return () => {};
    const previous = entry.autoGenerate;
    entry.autoGenerate = auto;
    return this.ctx.effect(() => () => {
      entry.autoGenerate = previous;
    });
  }
  registerPlugin(id: string, schema: SchemaLike | undefined, value: unknown) {
    const previous = this.entries.get(id);
    this.entries.set(id, {
      ns: id,
      autoGenerate: true,
      schema,
      value: clone(value),
      revision: (previous?.revision || 0) + 1,
    });
  }
  describe(options: { redactSecrets?: boolean } = {}) {
    return [...this.entries.values()].map((entry) => {
      const secrets: SecretReport[] = [];
      const value =
        options.redactSecrets === false
          ? clone(entry.value)
          : redact(entry.value, entry.schema, [], secrets);
      return {
        ns: entry.ns,
        schema: entry.schema?.toJSON?.() || entry.schema || {},
        autoGenerate: entry.autoGenerate,
        value,
        revision: entry.revision,
        applies: 'live',
        secrets,
      };
    });
  }
  get(ns?: string) {
    return ns === undefined ? this.describe() : this.describe().find((e) => e.ns === ns)?.value;
  }
  _edit(
    ns: string,
    expected: number | undefined,
    operation: (value: Record<string, unknown>) => unknown,
  ) {
    const previous = this.locks.get(ns) || Promise.resolve();
    const pending = previous
      .catch(() => {})
      .then(async () => {
        const entry = this.entries.get(ns);
        if (!entry) throw new Error('Unknown plugin settings namespace: ' + ns);
        if (expected !== undefined && entry.revision !== expected)
          throw Object.assign(new Error('Plugin settings changed since they were read'), {
            code: 'SETTINGS_CONFLICT',
            expected,
            actual: entry.revision,
          });
        let value: unknown = operation(clone(entry.value) as Record<string, unknown>);
        if (typeof entry.schema === 'function') value = await entry.schema(value);
        if (!this.writable) throw new Error('Plugin settings backend is read-only');
        await this.options.setPluginConfig!(ns, value);
        entry.value = clone(value);
        entry.revision++;
        this.ctx.emit('settings/change', ns);
      });
    this.locks.set(ns, pending);
    return pending.finally(() => {
      if (this.locks.get(ns) === pending) this.locks.delete(ns);
    });
  }
  update(ns: string, patch: Record<string, unknown>, revision?: number) {
    return this._edit(ns, revision, (value) => merge(value, clone(patch)));
  }
  replace(ns: string, section: Record<string, unknown>, revision?: number) {
    return this._edit(ns, revision, () => clone(section));
  }
  mutate(ns: string, operations: SettingsOperation[], revision?: number) {
    return this._edit(ns, revision, (value) => {
      for (const operation of operations) {
        if (
          !['set', 'unset'].includes(operation.op) ||
          !operation.path?.length ||
          operation.path.some((k) => typeof k !== 'string' || FORBIDDEN.has(k))
        )
          throw new TypeError('Invalid settings mutation');
        let current = value;
        for (const key of (operation.path as string[]).slice(0, -1))
          current = (current[key] ||= {}) as Record<string, unknown>;
        const key = (operation.path as string[]).at(-1) as string;
        if (operation.op === 'set') current[key] = clone(operation.value);
        else if (Array.isArray(current)) current.splice(Number(key), 1);
        else delete current[key];
      }
      return value;
    });
  }
}
export = { CibypSettings, redact };
