/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { LineEditor } = require('./editor') as typeof import('./editor');
const { t, getLanguage } = require('./text') as typeof import('./text');
const AgentIterations = require('../shared/agent-iterations') as {
  valid(value: unknown): value is number;
};

type LineEditorInstance = InstanceType<typeof LineEditor>;

interface CatalogOption {
  value: unknown;
  label?: string;
}

interface CatalogField {
  path: string;
  label?: string;
  labels?: Record<string, string>;
  category?: string;
  fieldId?: string;
  type?: string;
  secret?: boolean;
  options?: CatalogOption[];
  min?: number | string;
  max?: number | string;
}

interface CatalogCategory {
  id: string;
  label?: string;
  labels?: Record<string, string>;
}

interface SettingsCatalog {
  categories: CatalogCategory[];
  fields: CatalogField[];
}

interface ConfigField {
  path: string;
  value?: unknown;
  type?: string;
  secret?: boolean;
  readOnly?: boolean;
  label?: string;
  labels?: Record<string, string>;
  category?: string;
  options?: CatalogOption[];
  min?: number | string;
  max?: number | string;
  fieldId?: string;
  parent?: ConfigField | null;
}

interface FieldInfo {
  path: string;
  value: unknown;
  type: string;
  secret: boolean;
  readOnly: boolean;
}

interface ParsableField {
  type?: string;
  path?: string;
  value?: unknown;
}

interface ConfigBackendResult {
  ok?: boolean;
  error?: string;
  onion?: string;
  url?: string;
  phase?: string;
}

interface ConfigRuntimeApi {
  backendRequest(method: string, action: string, input?: unknown): Promise<unknown>;
  [key: string]: unknown;
}

interface ConfigRuntime {
  getSettings(): Promise<Record<string, unknown>>;
  getSettingsCatalog?: () => Promise<SettingsCatalog | null | undefined>;
  saveSettings(patch: unknown): Promise<unknown> | unknown;
  api: ConfigRuntimeApi;
}

interface ConfigModalOption {
  label?: string;
  value?: unknown;
  action?: string;
  category?: string;
  add?: boolean;
  remove?: boolean;
  field?: ConfigField;
}

interface ConfigModal {
  kind: string;
  title?: string;
  subtitle?: string;
  inputMode?: boolean;
  editor?: LineEditorInstance;
  selected?: number;
  options?: ConfigModalOption[];
  footer?: string;
  masked?: boolean;
  field?: ConfigField;
}

interface ConfigApp {
  state: {
    modal?: ConfigModal | null;
    height: number;
    settings: Record<string, unknown>;
    toast?: { text: string } | null;
  };
  runtime: ConfigRuntime;
  systemPanels: {
    openLogs(): Promise<unknown> | unknown;
    exportLogs(): Promise<unknown> | unknown;
    openAppData(): Promise<unknown> | unknown;
  };
  refreshSettings(): Promise<unknown> | unknown;
}

interface TuiKey {
  name?: string;
  ctrl?: boolean;
  alt?: boolean;
  shift?: boolean;
  char?: string;
  direction?: string;
}

const ENUMS: Record<string, string[]> = {
  'budget.subscriptionDisplay': ['api-equivalent', '5hour', 'weekly', 'monthly', 'urgent'],
  language: ['zh-CN', 'en', 'de'],
  'theme.mode': ['system', 'light', 'dark'],
  'runtime.location': ['host', 'vm'],
  'runtime.workspaceMode': ['shared', 'isolated'],
  'webResearch.engine': ['fusion', 'bing', 'exa', 'parallel', 'tinyfish'],
  'llm.opencodeTransport': ['cibyp', 'sdk'],
};
const secret = (path: string): boolean =>
  /(?:api.?key|password|secret|token|credential|private.?key|authorization|cookie|passphrase)$/i.test(
    path,
  ) && !/(?:max|daily|total|context|response)Tokens?$/i.test(path);
const MASK = '••••••••';
function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]): [string, unknown] => [
        key,
        secret(key) && item ? MASK : redact(item),
      ]),
    );
  return value;
}
function restoreSecrets(value: unknown, original: unknown): unknown {
  if (Array.isArray(value))
    return value.map((item, index) =>
      restoreSecrets(item, (original as Record<number, unknown> | null | undefined)?.[index]),
    );
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]): [string, unknown] => [
        key,
        secret(key) && item === MASK
          ? (original as Record<string, unknown> | null | undefined)?.[key] || ''
          : restoreSecrets(item, (original as Record<string, unknown> | null | undefined)?.[key]),
      ]),
    );
  return value;
}
const readOnly = (path: string): boolean =>
  /(?:usageHistory|dailyTokensUsed|dailyTokenDate|usage\.|lastWorkspace|accounts\..*\.last)/.test(
    path,
  );
function fields(settings: unknown, prefix = ''): FieldInfo[] {
  return Object.entries((settings || {}) as Record<string, unknown>).flatMap(
    ([key, value]): FieldInfo[] => {
      const path = prefix ? prefix + '.' + key : key;
      if (['__proto__', 'prototype', 'constructor'].includes(key)) return [];
      if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length)
        return fields(value, path);
      return [
        {
          path,
          value,
          type:
            value === null
              ? 'json'
              : Array.isArray(value) || typeof value === 'object'
                ? 'json'
                : typeof value,
          secret: secret(path),
          readOnly: readOnly(path),
        },
      ];
    },
  );
}
function patchFor(path: string, value: unknown): unknown {
  const parts = path.split('.');
  if (parts.some((part) => !part || ['__proto__', 'prototype', 'constructor'].includes(part)))
    throw new Error('Invalid settings path');
  return parts.reverse().reduce<unknown>((patch, key) => ({ [key]: patch }), value);
}
function parseValue(field: ParsableField, value: string): unknown {
  let parsed: unknown = value;
  if (field.type === 'boolean') {
    if (!['true', 'false'].includes(value)) throw new Error(t('ui.tui.configBoolean'));
    parsed = value === 'true';
  } else if (field.type === 'number') {
    const num = Number(value);
    parsed = num;
    if (!value.trim() || !Number.isFinite(num)) throw new Error(t('ui.tui.configNumber'));
    if (field.path === 'agent.iterationLimit' && !AgentIterations.valid(num))
      throw new Error(t('ui.tui.configRange'));
  } else if (field.type === 'json') parsed = restoreSecrets(JSON.parse(value), field.value);
  if (ENUMS[field.path as string] && !ENUMS[field.path as string].includes(parsed as string))
    throw new Error(ENUMS[field.path as string].join(' | '));
  return parsed;
}
function valueLabel(field: { secret?: boolean; value?: unknown }): string {
  if (field.secret) return field.value ? '••••••••' : '—';
  return JSON.stringify(redact(field.value));
}

class ConfigBrowser {
  declare app: ConfigApp;
  declare category: string | null;
  declare group: ConfigField | null;
  declare settings: Record<string, unknown>;
  declare catalog: SettingsCatalog;
  declare all: ConfigField[];
  declare query: string;

  constructor(app: unknown) {
    this.app = app as ConfigApp;
    this.category = null;
    this.group = null;
  }
  async open(query = ''): Promise<void> {
    this.settings = await this.app.runtime.getSettings();
    this.catalog =
      (await this.app.runtime.getSettingsCatalog?.()) ||
      (
        require('../main/core/settings-catalog') as {
          settingsCatalog(settings: unknown): SettingsCatalog;
        }
      ).settingsCatalog(this.settings);
    const metadata = new Map<string, CatalogField>(
      this.catalog.fields.map((field): [string, CatalogField] => [field.path, field]),
    );
    this.all = fields(this.settings)
      .filter((field) => metadata.has(field.path))
      .map((field): ConfigField => ({
        ...field,
        ...metadata.get(field.path)!,
        value: field.value,
        type: field.type,
      }));
    this.query = query;
    this.list();
  }
  label(field: ConfigField): string {
    return (
      field.labels?.[getLanguage()] ||
      t(
        'ui.settings.field.' + field.path,
        field.label ||
          field.path
            .split('.')
            .at(-1)!
            .replace(/([a-z])([A-Z])/g, '$1 $2'),
      )
    );
  }
  categoryLabel(id: string): string {
    const category = this.catalog.categories.find((row) => row.id === id);
    return (
      category?.labels?.[getLanguage()] || t('ui.settings.category.' + id, category?.label || id)
    );
  }
  readable(field: ConfigField): string {
    if (field.path === 'agent.iterationLimit' && field.value === 0)
      return t('ui.tui.configAgentUnlimited');
    if (field.secret) return field.value ? MASK : '—';
    if (field.type === 'boolean') return field.value ? t('ui.tui.configOn') : t('ui.tui.configOff');
    if (Array.isArray(field.value)) return t('ui.tui.configItems', { count: field.value.length });
    if (field.options?.length)
      return (
        field.options.find((option) => option.value === field.value)?.label ||
        String(field.value || '—')
      );
    return String(field.value ?? '') || '—';
  }
  list(): void {
    const editor = new LineEditor();
    editor.setValue(this.query || '');
    this.app.state.modal = {
      kind: 'configList',
      title: this.group
        ? this.group.label
        : this.category
          ? this.categoryLabel(this.category)
          : t('ui.tui.configTitle'),
      inputMode: true,
      editor,
      selected: 0,
      footer: t('ui.tui.configNavigation'),
    };
    this.filter();
  }
  filter(): void {
    const modal = this.app.state.modal!;
    this.query = modal.editor!.value;
    const words = this.query.toLowerCase().split(/\s+/).filter(Boolean);
    if (this.group) {
      const group = this.group;
      const data = group.value;
      modal.options = (
        Array.isArray(data)
          ? data.map((value, index) => [String(index), value] as [string, unknown])
          : Object.entries((data || {}) as Record<string, unknown>)
      ).map(([name, value]) => {
        const item = value as { name?: unknown; model?: unknown; id?: unknown } | null | undefined;
        const field: ConfigField = {
          path: group.path + '.' + name,
          label: (Array.isArray(data)
            ? item?.name || item?.model || item?.id || String(Number(name) + 1)
            : name.replace(/([a-z])([A-Z])/g, '$1 $2')) as string,
          value,
          type: value && typeof value === 'object' ? 'json' : typeof value,
          secret: secret(name),
        };
        return {
          label:
            this.label(field) +
            '  ' +
            (value && typeof value === 'object' ? '›' : this.readable(field)),
          field,
        };
      });
      if (Array.isArray(data)) modal.options!.push({ label: t('ui.tui.configAdd'), add: true });
      if (group.parent) modal.options!.push({ label: t('ui.tui.configDelete'), remove: true });
      modal.options = modal.options!.filter((option) =>
        words.every((word) => option.label!.toLowerCase().includes(word)),
      );
    } else if (!this.category && !words.length) {
      modal.options = this.catalog.categories
        .map((category) => ({
          label: this.categoryLabel(category.id) + '  ›',
          category: category.id,
        }))
        .filter(
          (option) =>
            option.category === 'app-data' ||
            this.all.some((field) => field.category === option.category),
        );
    } else {
      modal.options = this.all
        .filter((field) => !this.category || field.category === this.category)
        .filter((field) =>
          words.every((word) =>
            (field.path + ' ' + this.label(field) + ' ' + this.categoryLabel(field.category!))
              .toLowerCase()
              .includes(word),
          ),
        )
        .map((field) => ({ label: this.label(field) + '  ' + this.readable(field), field }));
      if (this.category === 'logs' && !words.length)
        modal.options!.push(
          ...['logsPanel', 'logsExport', 'logsClear'].map((action) => ({
            action,
            label: t('ui.tui.configAction.' + action),
          })),
        );
      if (this.category === 'webcontrol' && !words.length)
        modal.options!.push(
          ...['webStart', 'webStop', 'torStart', 'torStop', 'torStatus'].map((action) => ({
            action,
            label: t('ui.tui.configAction.' + action),
          })),
        );
      if (this.category === 'network-privacy' && !words.length)
        modal.options!.push(
          ...['privacyStart', 'privacyStop', 'privacyStatus'].map((action) => ({
            action,
            label: t('ui.networkPrivacy.' + action),
          })),
        );
    }
    modal.selected = Math.min(modal.selected || 0, Math.max(0, modal.options!.length - 1));
    modal.subtitle = t('ui.tui.configShared');
  }
  edit(field: ConfigField): void {
    if (field.value && typeof field.value === 'object') {
      this.group = { ...field, parent: this.group };
      this.query = '';
      this.list();
      return;
    }
    const options =
      field.options || (ENUMS[field.path] || []).map((value) => ({ value, label: value }));
    if (options.length) {
      this.app.state.modal = {
        kind: 'configChoice',
        title: this.label(field),
        field,
        options: options.map((option) => ({
          ...option,
          label: (option.value === field.value ? '● ' : '○ ') + (option.label as string),
        })),
        selected: Math.max(
          0,
          options.findIndex((option) => option.value === field.value),
        ),
      };
      return;
    }
    const editor = new LineEditor();
    editor.setValue(field.secret ? '' : String(field.value ?? ''));
    this.app.state.modal = {
      kind: 'configEdit',
      title: this.label(field),
      subtitle:
        field.path === 'agent.iterationLimit'
          ? t('ui.tui.configAgentIterations')
          : field.type === 'number'
            ? [field.min, field.max].filter((value) => value !== undefined).join(' – ')
            : '',
      inputMode: true,
      masked: field.secret,
      editor,
      field,
      footer: t('ui.tui.configSaveHint'),
    };
  }
  async handle(key: TuiKey): Promise<boolean> {
    const modal = this.app.state.modal;
    if (!modal?.kind?.startsWith('config')) return false;
    if (key.ctrl && key.char === 'c') {
      this.app.state.modal = null;
      return true;
    }
    if (key.name === 'escape') {
      if (modal.kind !== 'configList') this.list();
      else if (this.group) {
        this.group = this.group.parent as ConfigField | null;
        this.query = '';
        this.list();
      } else if (this.category) {
        this.category = null;
        this.query = '';
        this.list();
      } else this.app.state.modal = null;
      return true;
    }
    if (
      ['up', 'down', 'pageup', 'pagedown', 'wheel'].includes(key.name as string) &&
      modal.kind !== 'configEdit'
    ) {
      const delta = key.name === 'up' || key.name === 'pageup' || key.direction === 'up' ? -1 : 1;
      const step = (key.name as string).startsWith('page')
        ? Math.max(1, Math.floor(this.app.state.height / 2))
        : 1;
      modal.selected = Math.max(
        0,
        Math.min(modal.options!.length - 1, (modal.selected || 0) + delta * step),
      );
      return true;
    }
    if (key.name === 'enter' && !key.alt) {
      try {
        if (modal.kind === 'configEdit') {
          const value = parseValue(modal.field!, modal.editor!.value);
          if (
            (modal.field!.min !== undefined && (value as number) < Number(modal.field!.min)) ||
            (modal.field!.max !== undefined && (value as number) > Number(modal.field!.max))
          )
            throw Error(t('ui.tui.configRange'));
          await this.save(modal.field!, value);
        } else if (modal.kind === 'configChoice')
          await this.save(modal.field!, modal.options![modal.selected!].value);
        else {
          const option = modal.options![modal.selected!];
          if (!option) return true;
          if (option.action) {
            if (option.action === 'logsPanel') {
              await this.app.systemPanels.openLogs();
              return true;
            }
            if (option.action === 'logsExport') {
              await this.app.systemPanels.exportLogs();
              return true;
            }
            if (option.action === 'logsClear') {
              await this.app.runtime.api.backendRequest('logs:request', 'clear');
              modal.subtitle = t('common.saved');
              return true;
            }
            const method = {
              webStart: 'webControlStart',
              webStop: 'webControlStop',
              torStart: 'remoteTorStart',
              torStop: 'remoteTorStop',
              torStatus: 'remoteTorStatus',
              privacyStart: 'privacyTorStart',
              privacyStop: 'privacyTorStop',
              privacyStatus: 'privacyTorStatus',
            }[option.action] as string;
            const result = await (
              this.app.runtime.api[method] as () => Promise<ConfigBackendResult>
            )();
            if (result.ok === false || result.error) throw new Error(result.error);
            modal.subtitle = result.onion || result.url || result.phase || t('common.saved');
          } else if (option.category) {
            if (option.category === 'app-data') {
              await this.app.systemPanels.openAppData();
              return true;
            }
            this.category = option.category;
            this.query = '';
            this.list();
          } else if (option.add) {
            const field = this.group!;
            const template =
              field.path === 'llm.pool'
                ? {
                    id: (require('node:crypto') as typeof import('node:crypto')).randomUUID(),
                    name: '',
                    provider: 'openai-compat',
                    apiUrl: '',
                    apiKey: '',
                    model: '',
                    enabled: true,
                  }
                : field.path === 'mcp.servers'
                  ? {
                      id: (require('node:crypto') as typeof import('node:crypto')).randomUUID(),
                      name: '',
                      type: 'stdio',
                      command: '',
                      args: [],
                      autoConnect: false,
                    }
                  : (field.value as unknown[])[0] &&
                      typeof (field.value as unknown[])[0] === 'object'
                    ? Object.fromEntries(
                        Object.entries(
                          (field.value as unknown[])[0] as Record<string, unknown>,
                        ).map(([key, value]): [string, unknown] => [
                          key,
                          typeof value === 'boolean'
                            ? false
                            : typeof value === 'number'
                              ? 0
                              : typeof value === 'object'
                                ? Array.isArray(value)
                                  ? []
                                  : {}
                                : '',
                        ]),
                      )
                    : '';
            await this.save(field, [...(field.value as unknown[]), template]);
          } else if (option.remove) {
            const parent = this.group!.parent!;
            const index = Number(this.group!.path.split('.').at(-1));
            this.group = parent;
            await this.save(
              parent,
              (parent.value as unknown[]).filter((_, i) => i !== index),
            );
            this.list();
          } else if (option.field!.readOnly) modal.subtitle = t('ui.tui.configReadOnly');
          else if (option.field!.type === 'boolean')
            await this.save(option.field!, !option.field!.value);
          else this.edit(option.field!);
        }
      } catch (error) {
        modal.subtitle = (error as { message?: string }).message;
      }
    } else if (modal.editor) {
      modal.editor.handleKey(key);
      modal.selected = 0;
      if (modal.kind === 'configList') this.filter();
    }
    return true;
  }
  async save(field: ConfigField, value: unknown): Promise<void> {
    // Arrays are updated as complete arrays; nested form edits never create an
    // object with numeric keys in the shared settings store.
    let target = field;
    let next: unknown = value;
    if (this.group) {
      let group = this.group;
      const clone = structuredClone(group.value) as Record<string, unknown>;
      if (field.path === group.path) next = value;
      else {
        clone[field.path.slice(group.path.length + 1)] = value;
        next = clone;
      }
      target = group;
      while (group.parent) {
        const parent = group.parent!;
        const copy = structuredClone(parent.value) as Record<string, unknown>;
        copy[group.path.slice(parent.path.length + 1)] = next;
        next = copy;
        target = parent;
        group = parent;
      }
    }
    await this.app.runtime.saveSettings(patchFor(target.path, next));
    await this.app.refreshSettings();
    const groups: ConfigField[] = [];
    for (let group: ConfigField | null | undefined = this.group; group; group = group.parent)
      groups.unshift(group);
    for (const group of groups) {
      group.value = group.path
        .split('.')
        .reduce<unknown>(
          (value, key) => (value as Record<string, unknown> | null | undefined)?.[key],
          this.app.state.settings,
        );
    }
    await this.open(this.query);
    this.app.state.toast = {
      text: t('ui.tui.configSaved', { path: this.label(field) }),
    };
  }
}

export = { ConfigBrowser, fields, patchFor, parseValue, secret, valueLabel };
