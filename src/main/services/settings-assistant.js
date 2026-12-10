/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// An explicit leaf allowlist prevents nested patches and prototype paths from escaping the scope.
const FIELDS = [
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
  ['theme.frontend', 'theme', 'setting-frontend', 'Interface', ['v1', 'v2']],
  ['theme.contentWidth', 'theme', 'setting-content-width', 'Chat content width', [720, 1920]],
  [
    'theme.density',
    'theme',
    'setting-ui-density',
    'Information density',
    ['compact', 'comfortable', 'spacious'],
  ],
  ['theme.mode', 'theme', null, 'Appearance mode', ['system', 'light', 'dark']],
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
];
const PRIVATE = {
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
const valueAt = (object, path) => path.split('.').reduce((value, key) => value?.[key], object);
class SettingsAssistant {
  constructor({ getSettings, update }) {
    this.getSettings = getSettings;
    this.update = update;
    this.revision = 0;
  }
  catalog(query = '') {
    const filter = String(query).slice(0, 200).toLowerCase();
    const entries = FIELDS.filter(
      (row) => !filter || (row[0] + ' ' + row[3]).toLowerCase().includes(filter),
    ).map(([path, category, fieldId, label, type]) => ({
      path,
      category,
      fieldId,
      label,
      type,
      value: valueAt(this.getSettings(), path),
    }));
    return {
      ok: true,
      entries,
      manualCategories: Object.keys(PRIVATE),
      notice:
        'Only the listed safe fields can be read or changed. Credentials, account identity, personal prompts and security controls are never returned. Navigate to other categories for manual editing.',
    };
  }
  patch(changes) {
    if (!Array.isArray(changes) || !changes.length || changes.length > 20)
      throw new Error('Provide 1–20 safe setting changes');
    const patch = {};
    for (const change of changes) {
      const descriptor = FIELDS.find((row) => row[0] === change?.path);
      if (!descriptor)
        throw new Error('This setting requires manual editing; use settings_navigate');
      const type = descriptor[4];
      const value = change.value;
      const valid =
        type === 'boolean'
          ? typeof value === 'boolean'
          : type === 'color'
            ? typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
            : typeof type[0] === 'number'
              ? typeof value === 'number' &&
                Number.isFinite(value) &&
                value >= type[0] &&
                value <= type[1] &&
                (!/(?:Tokens|Length|Retries|Limit)$/.test(change.path) || Number.isInteger(value))
              : type.includes(value);
      if (!valid) throw new Error('Invalid setting value: ' + change.path);
      const keys = change.path.split('.');
      let target = patch;
      for (const key of keys.slice(0, -1)) target = target[key] ||= {};
      target[keys.at(-1)] = value;
    }
    this.update(patch);
    this.revision++;
    return {
      ok: true,
      changes: changes.map(({ path }) => ({ path, value: valueAt(this.getSettings(), path) })),
      revision: this.revision,
    };
  }
  navigate(path) {
    const exact = FIELDS.find((row) => row[0] === path);
    const prefix = String(path).split('.')[0];
    const privateRow = Object.hasOwn(PRIVATE, prefix) ? PRIVATE[prefix] : null;
    if (exact) return { ok: true, category: exact[1], fieldId: exact[2], manual: false };
    if (privateRow)
      return { ok: true, category: privateRow[0], fieldId: privateRow[1], manual: true };
    throw new Error('Unknown setting category');
  }
}
module.exports = { SettingsAssistant, FIELDS };
