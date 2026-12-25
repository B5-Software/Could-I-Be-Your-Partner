/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// An explicit leaf allowlist prevents nested patches and prototype paths from escaping the scope.
type SafeFieldType = 'boolean' | 'color' | string[] | number[];
type SafeFieldRow = [
  path: string,
  category: string,
  fieldId: string,
  label: string,
  type: SafeFieldType,
];
const FIELDS: SafeFieldRow[] = [
  ['babe.relationship.enabled', 'babe', 'setting-babe-relationship-enabled', '关系成长', 'boolean'],
  [
    'babe.relationship.showMetrics',
    'babe',
    'setting-babe-relationship-metrics',
    '聊天顶部显示好感数值',
    'boolean',
  ],
  [
    'babe.relationship.pace',
    'babe',
    'setting-babe-relationship-pace',
    '相处节奏',
    ['slow', 'natural', 'relaxed'],
  ],
  [
    'babe.relationship.start',
    'babe',
    'setting-babe-relationship-start',
    '故事的起点',
    ['gradual', 'partner'],
  ],
  [
    'automaticMemory.enabled',
    'automatic-memory',
    'setting-auto-memory-enabled',
    '自动记忆',
    'boolean',
  ],
  [
    'automaticMemory.capture',
    'automatic-memory',
    'setting-auto-memory-capture',
    '自动记住新信息',
    'boolean',
  ],
  [
    'automaticMemory.chat',
    'automatic-memory',
    'setting-auto-memory-chat',
    'Chat 模式自动记忆',
    'boolean',
  ],
  [
    'automaticMemory.code',
    'automatic-memory',
    'setting-auto-memory-code',
    'Code 模式自动记忆',
    'boolean',
  ],
  [
    'automaticMemory.babe',
    'automatic-memory',
    'setting-auto-memory-babe',
    'Babe 模式自动记忆',
    'boolean',
  ],
  ['language', 'language', 'setting-language', 'Language', ['zh-CN', 'en', 'de']],
  ['theme.frontend', 'theme', 'setting-frontend', 'Interface', ['v1', 'v2', 'v3']],
  ['theme.contentWidth', 'theme', 'setting-content-width', 'Chat content width', [720, 1920]],
  [
    'theme.density',
    'theme',
    'setting-ui-density',
    'Information density',
    ['compact', 'comfortable', 'spacious'],
  ],
  ['theme.mode', 'theme', 'setting-theme-mode', 'Appearance mode', ['system', 'light', 'dark']],
  ['theme.accentColor', 'theme', 'setting-accent-color', 'Accent color', 'color'],
  ['theme.backgroundColor', 'theme', 'setting-bg-color', 'Background color', 'color'],
  ['theme.focusOutlines', 'theme', 'setting-focus-outlines', 'Focus outlines', 'boolean'],
  ['animations', 'animations', 'setting-ui-animations', 'Interface animations', 'boolean'],
  ['modalAnimations', 'animations', 'setting-ui-modal-animations', 'Modal animations', 'boolean'],
  ['tui.followGuiTheme', 'tui', 'setting-tui-follow-theme', 'TUI follows appearance', 'boolean'],
  ['tui.thinkingExpanded', 'tui', 'setting-tui-thinking', 'TUI expanded reasoning', 'boolean'],
  ['tui.mouse', 'tui', 'setting-tui-mouse', 'TUI mouse interaction', 'boolean'],
  ['tarotVisible', 'ai', 'setting-tarot-visible', 'Show fate card', 'boolean'],
  ['llm.streamResponses', 'llm', 'setting-llm-stream', 'Stream replies', 'boolean'],
  ['llm.temperature', 'llm', 'setting-llm-temp', 'Temperature', [0, 2]],
  ['llm.maxContextLength', 'context', 'setting-llm-ctx', 'Context tokens', [1024, 2000000]],
  ['llm.maxResponseTokens', 'context', 'setting-llm-max-response', 'Output tokens', [256, 128000]],
  [
    'agent.iterationLimit',
    'context',
    'setting-agent-iteration-limit',
    'Agent loop limit (0 = unlimited)',
    [0, Number.MAX_SAFE_INTEGER],
  ],
  [
    'agent.toolCallStrategy',
    'context',
    'setting-agent-tool-strategy',
    'Tool call strategy',
    ['balanced', 'parallel', 'sequential'],
  ],
  [
    'agent.restrictDiskScan',
    'context',
    'setting-agent-restrict-disk-scan',
    '禁止全盘扫描（先读目录再搜小目录）',
    'boolean',
  ],
  ['llm.maxRetries', 'llm', 'setting-llm-retries', 'Request retries', [0, 20]],
  [
    'contextCompaction.enabled',
    'context',
    'setting-context-auto',
    'Automatic compaction',
    'boolean',
  ],
  [
    'contextCompaction.semanticSummary',
    'context',
    'setting-context-semantic',
    'Semantic summaries',
    'boolean',
  ],
  [
    'contextCompaction.pruneToolResults',
    'context',
    'setting-context-prune',
    'Shorten old tool results',
    'boolean',
  ],
  [
    'contextCompaction.decisionPruning',
    'context',
    'setting-context-decision',
    'Let System One prune old results',
    'boolean',
  ],
  [
    'contextCompaction.truncateOnOverflow',
    'context',
    'setting-context-truncate',
    'Truncate on overflow',
    'boolean',
  ],
  [
    'contextCompaction.thresholdRatio',
    'context',
    'setting-context-threshold',
    'Compaction threshold',
    [0.6, 0.95],
  ],
  [
    'contextCompaction.retainRatio',
    'context',
    'setting-context-retain',
    'Retained recent context',
    [0.05, 0.4],
  ],
  [
    'contextCompaction.compactionRetries',
    'context',
    'setting-context-retries',
    'Summary retries',
    [0, 5],
  ],
  [
    'contextCompaction.limitSummaryTokens',
    'context',
    'setting-context-limit',
    'Limit summary output',
    'boolean',
  ],
  [
    'contextCompaction.summarizeMaxTokens',
    'context',
    'setting-context-max-tokens',
    'Summary output tokens',
    [512, 8192],
  ],
  [
    'toolExposure.budgetTokens',
    'context',
    'tool-schema-budget',
    'Tool definition budget',
    [1000, 16000],
  ],
  [
    'budget.subscriptionDisplay',
    'budget',
    'setting-subscription-display',
    'Subscription progress display',
    ['api-equivalent', '5hour', 'weekly', 'monthly', 'urgent'],
  ],
  [
    'budget.dailyLimitUSD',
    'budget',
    'setting-budget-daily-cap',
    'Daily API spending cap',
    [0, 100000],
  ],
  [
    'budget.weeklyLimitUSD',
    'budget',
    'setting-budget-weekly-cap',
    'Weekly API spending cap',
    [0, 100000],
  ],
  [
    'budget.monthlyLimitUSD',
    'budget',
    'setting-budget-monthly-cap',
    'Monthly API spending cap',
    [0, 100000],
  ],
  [
    'budget.dailyTokenLimit',
    'budget',
    'setting-llm-daily-limit',
    'Daily token cap',
    [0, 1000000000],
  ],
  [
    'budget.weekMode',
    'budget',
    'setting-budget-week-mode',
    'Budget week cycle',
    ['natural', 'rolling'],
  ],
  [
    'budget.monthMode',
    'budget',
    'setting-budget-month-mode',
    'Budget month cycle',
    ['natural', 'rolling'],
  ],
  ['logging.enabled', 'logs', 'setting-logs-enabled', 'Enable persistent logging', 'boolean'],
  [
    'logging.level',
    'logs',
    'setting-logs-level',
    'Minimum log level',
    ['debug', 'info', 'warn', 'error'],
  ],
  [
    'logging.maxFileSizeMB',
    'logs',
    'setting-logs-max-file',
    'Max single log file size (MB)',
    [1, 200],
  ],
  [
    'logging.maxTotalSizeMB',
    'logs',
    'setting-logs-max-total',
    'Max total log storage (MB)',
    [10, 2048],
  ],
  ['logging.maxFiles', 'logs', 'setting-logs-max-files', 'Max log file count', [1, 200]],
  [
    'logging.autoOverwrite',
    'logs',
    'setting-logs-auto-overwrite',
    'Auto-overwrite oldest logs when full',
    'boolean',
  ],
  [
    'logging.captureRenderer',
    'logs',
    'setting-logs-capture-renderer',
    'Capture frontend/renderer errors',
    'boolean',
  ],
  [
    'llm.requestReasoningSummary',
    'context',
    'setting-reasoning-summary',
    '请求推理摘要',
    'boolean',
  ],
  ['notifications.enabled', 'notifications', 'setting-notify-enabled', '桌面通知', 'boolean'],
  [
    'notifications.sessionDone',
    'notifications',
    'setting-notify-session-done',
    '任务完成通知',
    'boolean',
  ],
  [
    'notifications.updateAvailable',
    'notifications',
    'setting-notify-update',
    '版本更新通知',
    'boolean',
  ],
  ['updates.autoCheckEnabled', 'updates', 'setting-updates-auto', '自动检查应用更新', 'boolean'],
  ['imageGen.dailyMaxImages', 'budget', 'setting-img-daily-limit', '每日生图上限', [0, 100000]],
  ['sessions.maxConcurrent', 'terminal', 'setting-sessions-max', 'Agent 最大并发会话数', [1, 50]],
];
const PRIVATE: Record<string, [string, string | null]> = {
  wallet: ['wallet', null],
  appData: ['app-data', null],
  logs: ['logs', null],
  llm: ['llm', 'setting-llm-key'],
  imageGen: ['image', 'setting-image-key'],
  decision: ['decision', 'setting-decision-key'],
  proxy: ['proxy', null],
  privacyProtection: ['privacy', null],
  sandbox: ['sandbox', null],
  runtime: ['vm', null],
  email: ['email', null],
  webControl: ['webcontrol', null],
  mcp: ['mcp', null],
  ai: ['ai', null],
  user: ['user', null],
  babe: ['babe', null],
  shell: ['shell', null],
  automation: ['automation', null],
  tools: ['tools', null],
  resources: ['resources', null],
  chatgpt: ['llm', 'chatgpt-account-select'],
  claude: ['llm', 'claude-account-select'],
  notifications: ['notifications', null],
};

const safeFields = new Map<string, SafeFieldRow>(FIELDS.map((row) => [row[0], row]));
const valueAt = (object: unknown, path: string): unknown =>
  path
    .split('.')
    .reduce<unknown>(
      (value, key) =>
        value && Object.hasOwn(value as object, key)
          ? (value as Record<string, unknown>)[key]
          : undefined,
      object,
    );
const normalize = (value: unknown): string =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim();
const compact = (value: unknown): string => normalize(value).replace(/ /g, '');

const synonyms: Record<string, string> = {
  'theme.mode':
    '深色模式 浅色模式 主题模式 夜间模式 黑暗模式 暗色 dark mode light mode dunkelmodus',
  'theme.accentColor': '强调色 主题色 主色 高亮颜色 accent colour primary color akzentfarbe',
  animations: '关闭动效 界面动画 transitions motion',
  'llm.apiKey': '模型密钥 接口密钥 模型 API 密钥 OpenAI API Key 模型口令 Modellschnittstelle',
  'llm.externalVision.apiKey': '外置视觉密钥 vision api key',
  'llm.apiUrl': '模型接口 模型地址 反代 base url endpoint API 地址',
  'llm.requestReasoningSummary': '思考过程 推理摘要 reasoning summary thinking Denkzusammenfassung',
  'llm.streamResponses': '逐字回复 流式传输 流式输出 streaming SSE stream',
  'llm.maxContextLength': '最大上下文 上下文长度 context window',
  'llm.maxResponseTokens': '回复长度 输出令牌 最大输出 output limit response tokens',
  'budget.dailyLimitUSD': '每日预算 每天花费 daily budget cost cap Tagesbudget',
  'budget.monthlyLimitUSD': '每月预算 月消费 monthly budget Monatsbudget',
  'sessions.maxConcurrent': '最大并发 并发上限 最大会话 并行会话 concurrent sessions',
  'runtime.location': '本机 虚拟机 VM host QEMU',
  'automaticMemory.enabled': '长期记忆 自动记忆 long term memory',
  'category:automatic-memory': '记忆 memory',
  'category:context': '上下文 Token 压缩 推理 context reasoning',
  'category:firmware': 'TRNG Micro 烧录 Flash ESP32 hardware',
  'category:devices': 'Mini Micro Remote MCU ESP32 设备配对',
  'category:llm': '模型模型池 provider AI connection api',
  'category:wallet': '钱包 私钥 助记词 wallet',
};

function isAllowed(path: unknown, type: SafeFieldType, value: unknown): boolean {
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'color') return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
  if (!Array.isArray(type)) return false;
  if (typeof type[0] !== 'number') return (type as string[]).includes(value as string);
  const range = type as number[];
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= range[0] &&
    value <= range[1] &&
    (!/(?:Tokens|Length|Retries|Limit|MaxImages|Concurrent|Width)$/.test(path as string) ||
      Number.isInteger(value))
  );
}

interface CatalogField {
  id: string;
  path?: string | null;
  category: string;
  label?: string;
  labels?: Record<string, string>;
  help?: unknown;
  section?: unknown;
  sectionLabels?: Record<string, string>;
  [key: string]: unknown;
}
interface CatalogCategory {
  id: string;
  label?: string;
  labels?: Record<string, string>;
  [key: string]: unknown;
}
interface SettingsCatalogData {
  categories: CatalogCategory[];
  fields: CatalogField[];
}
interface CatalogRow {
  path?: string | null;
  target: string;
  category: string;
  fieldId?: string | null;
  label?: string;
  labels?: Record<string, string>;
  alternate?: string;
  help?: unknown;
  section?: unknown;
  sectionLabels?: Record<string, string>;
  type?: SafeFieldType;
  [key: string]: unknown;
}
interface CatalogIndex {
  categories: Map<string, CatalogCategory>;
  list: CatalogRow[];
}
let index: CatalogIndex | undefined;
function catalogIndex(): CatalogIndex {
  if (index) return index;
  const generated = require('../../shared/generated/settings-catalog.json') as SettingsCatalogData;
  const categories = new Map<string, CatalogCategory>(
    generated.categories.map((item): [string, CatalogCategory] => [item.id, item]),
  );
  const controls = new Map<string, CatalogField>(
    generated.fields.map((row): [string, CatalogField] => [row.id, row]),
  );
  const writableIds = new Set<string>(FIELDS.map((row) => row[2]).filter(Boolean));
  const list: CatalogRow[] = FIELDS.map(([path, category, fieldId, label, type]) => {
    const control = controls.get(fieldId);
    return {
      path,
      target: path,
      category,
      fieldId,
      label: control?.label || label,
      labels: control?.labels,
      alternate: label,
      help: control?.help,
      section: control?.section,
      sectionLabels: control?.sectionLabels,
      type,
    };
  });
  for (const row of generated.fields) {
    if (writableIds.has(row.id) || !categories.has(row.category)) continue;
    list.push({
      path: row.path,
      target: 'field:' + row.id,
      category: row.category,
      fieldId: row.id,
      label: row.label,
      labels: row.labels,
      help: row.help,
      section: row.section,
      sectionLabels: row.sectionLabels,
    });
  }
  for (const row of categories.values())
    list.push({
      target: 'category:' + row.id,
      category: row.id,
      fieldId: null,
      label: row.label,
      labels: row.labels,
    });
  index = { categories, list };
  return index;
}

function matches(query: unknown, category?: string): CatalogRow[] {
  const { list, categories } = catalogIndex();
  // Accept short natural phrasing as well as field paths and localized labels.
  const phrase = normalize(query)
    .replace(
      /^(?:请(?:帮我)?|帮我|我想要?|如何|怎么|在哪(?:里)?|find |show me |where (?:is|are) |how (?:to|do i) )/i,
      '',
    )
    .replace(/(?:在哪里|在哪|怎么设置|怎么改|如何设置|在哪设置|设置项)$/u, '')
    .trim();
  const flat = compact(phrase);
  if (!flat) return list.filter((row) => !category || row.category === category);
  const tokens = phrase.split(' ').filter(Boolean);
  return list
    .flatMap((row) => {
      if (category && row.category !== category) return [];
      const primary = [
        row.label,
        ...Object.values(row.labels || {}),
        row.alternate,
        row.path,
        row.fieldId,
        row.target,
      ]
        .map(compact)
        .filter(Boolean);
      const alias = (synonyms[row.path || row.target] || '').split(' ').map(compact);
      const context = compact(
        [
          row.section,
          ...Object.values(row.sectionLabels || {}),
          row.help,
          ...Object.values(categories.get(row.category)?.labels || {}),
          row.category,
        ].join(' '),
      );
      let score = 0;
      if (primary.includes(flat)) score = 100;
      else if (primary.some((word) => word.includes(flat))) score = 74;
      else if (alias.includes(flat)) score = 68;
      else if (primary.some((word) => word.length >= 3 && flat.includes(word))) score = 62;
      else if (alias.some((word) => word.length >= 3 && flat.includes(word))) score = 57;
      else if (
        tokens.length > 1 &&
        tokens.every(
          (word) =>
            primary.some((label) => label.includes(word)) ||
            alias.some((label) => label.includes(word)) ||
            context.includes(word),
        )
      )
        score = 44 + tokens.filter((word) => primary.some((label) => label.includes(word))).length;
      else if (flat.length >= 2 && context.includes(flat)) score = 20;
      return score ? [{ row, score }] : [];
    })
    .sort((left, right) => right.score - left.score)
    .map(({ row }) => row);
}

function exactTarget(value: string): CatalogRow | null | undefined {
  const { list, categories } = catalogIndex();
  const direct = list.find((row) => row.target === value || row.fieldId === value);
  if (direct) return direct;
  const paths = list.filter((row) => row.path === value);
  if (paths.length === 1) return paths[0];
  if (categories.has(value)) return list.find((row) => row.target === 'category:' + value);
  const alias = Object.hasOwn(PRIVATE, value) ? PRIVATE[value][0] : '';
  return alias ? list.find((row) => row.target === 'category:' + alias) : null;
}

function metadata(row: CatalogRow, language: string | undefined) {
  const category = catalogIndex().categories.get(row.category);
  return {
    target: row.target,
    path: row.path || undefined,
    category: row.category,
    categoryLabel: category?.labels?.[language as string] || category?.label || row.category,
    fieldId: row.fieldId,
    label: row.labels?.[language as string] || row.label,
    section: row.sectionLabels?.[language as string] || row.section,
    editable: Boolean(row.type),
  };
}

let defaults: Record<string, unknown> | undefined;
function defaultValue(path: string): unknown {
  defaults ||= (
    require('../settings/defaults') as (options: {
      DEFAULT_DECISION_SETTINGS: Record<string, unknown>;
    }) => { DEFAULT_SETTINGS: Record<string, unknown> }
  )({ DEFAULT_DECISION_SETTINGS: {} }).DEFAULT_SETTINGS;
  return valueAt(defaults, path);
}

interface SettingsAssistantOptions {
  getSettings: () => Record<string, unknown>;
  update: (patch: Record<string, unknown>) => unknown;
}

class SettingsAssistant {
  declare getSettings: () => Record<string, unknown>;
  declare update: (patch: Record<string, unknown>) => unknown;
  declare revision: number;
  constructor({ getSettings, update }: SettingsAssistantOptions) {
    this.getSettings = getSettings;
    this.update = update;
    this.revision = 0;
  }

  catalog(input: unknown = '') {
    const options: Record<string, unknown> =
      typeof input === 'string' ? { query: input } : ((input || {}) as Record<string, unknown>);
    const query = String(options.query ?? '')
      .trim()
      .slice(0, 200);
    const category = typeof options.category === 'string' ? options.category : '';
    const limit = Number.isInteger(options.limit)
      ? Math.min(24, Math.max(1, options.limit as number))
      : 12;
    const offset = Number.isInteger(options.offset) ? Math.max(0, options.offset as number) : 0;
    const settings = this.getSettings();
    const direct = query && exactTarget(query);
    const rows =
      direct && (!category || category === direct.category) ? [direct] : matches(query, category);
    const entries = rows.slice(offset, offset + limit).map((row) => {
      const result = metadata(row, settings.language as string | undefined);
      // Navigation-only fields come from static UI metadata, never settings.
      if (!row.type) return result;
      const value = valueAt(settings, row.path as string);
      const defaultSetting = defaultValue(row.path as string);
      return {
        ...result,
        type: row.type,
        value: isAllowed(row.path, row.type, value) ? value : undefined,
        defaultValue: isAllowed(row.path, row.type, defaultSetting) ? defaultSetting : undefined,
      };
    });
    return {
      ok: true,
      entries,
      total: rows.length,
      nextOffset: offset + limit < rows.length ? offset + limit : null,
      manualCategories: Object.keys(PRIVATE),
    };
  }

  patch(changes: unknown) {
    if (!Array.isArray(changes) || !changes.length || changes.length > 20)
      throw new Error('Provide 1–20 safe setting changes');
    const patch: Record<string, unknown> = {};
    const seen = new Set<string>();
    for (const change of changes) {
      const path = change?.path;
      const descriptor = safeFields.get(path);
      if (!descriptor)
        throw new Error('This setting requires manual editing; use settings_navigate');
      if (seen.has(path)) throw new Error('Duplicate setting: ' + path);
      seen.add(path);
      if (!isAllowed(path, descriptor[4], change.value))
        throw new Error('Invalid setting value: ' + path);
      const keys = path.split('.');
      let target = patch;
      for (const key of keys.slice(0, -1)) target = (target[key] ||= {}) as Record<string, unknown>;
      target[keys.at(-1)!] = change.value;
    }
    this.update(patch);
    const settings = this.getSettings();
    return {
      ok: true,
      changes: changes.map(({ path }) => {
        const row = exactTarget(path)!;
        return {
          ...metadata(row, settings.language as string | undefined),
          value: valueAt(settings, path),
        };
      }),
      revision: ++this.revision,
    };
  }

  reset(paths: unknown) {
    if (!Array.isArray(paths) || !paths.length || paths.length > 20)
      throw new Error('Specify 1–20 exact safe setting paths to reset');
    return this.patch(
      paths.map((path) => {
        if (!safeFields.has(path))
          throw new Error('This setting requires manual editing; use settings_navigate');
        return { path, value: defaultValue(path) };
      }),
    );
  }

  navigate(input: unknown) {
    const path = typeof input === 'string' ? input.trim().slice(0, 200) : '';
    if (
      !path ||
      path.split('.').some((part) => ['__proto__', 'constructor', 'prototype'].includes(part))
    )
      throw new Error('Unknown setting category');
    const language = this.getSettings().language as string | undefined;
    const exact = exactTarget(path);
    if (exact) return { ok: true, ...metadata(exact, language), manual: !exact.type };
    const normalized = compact(path);
    const named = catalogIndex().list.filter((row) =>
      [row.label, ...Object.values(row.labels || {}), row.alternate].some(
        (label) => label && compact(label) === normalized,
      ),
    );
    const rows = named.length ? named : matches(path);
    if (rows.length === 1)
      return { ok: true, ...metadata(rows[0], language), manual: !rows[0].type };
    return {
      ok: false,
      error: rows.length ? 'AMBIGUOUS_SETTING' : 'SETTING_NOT_FOUND',
      matches: rows.slice(0, 8).map((row) => metadata(row, language)),
    };
  }
}

function registerSettingsAssistant(
  bind: (channel: string, handler: (argument: unknown) => unknown) => unknown,
  options: SettingsAssistantOptions,
): void {
  const assistant = new SettingsAssistant(options);
  for (const method of ['catalog', 'patch', 'reset', 'navigate'] as const) {
    bind('settings-assistant:' + method, (argument) => {
      try {
        return assistant[method](argument);
      } catch (error) {
        return { ok: false, error: (error as { message?: unknown }).message };
      }
    });
  }
}
export { SettingsAssistant, FIELDS, registerSettingsAssistant };
