/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * This file is part of Could I Be Your Partner.
 *
 * TUI 斜线命令体系：
 *
 *   - 内置命令表（同时用于 /help 与补全面板）
 *   - 自定义命令：`~/.cibyp/commands/*.md` 与 `<工作区>/.cibyp/commands/*.md`
 *       ---
 *       description: 提交代码          ← 可选，补全面板显示
 *       agent: code                   ← 可选，限定模式（chat|babe|code）
 *       ---
 *       请把工作区改动整理成一次提交…… $ARGUMENTS
 *     执行 `/name 参数` 时正文作为提示词发送，$ARGUMENTS / {{args}} 替换为参数
 *   - 补全建议：命令补全（带描述）与参数补全（模式 / 历史会话等）
 */

'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const os = require('node:os') as typeof import('node:os');
const { t } = require('./text.js') as typeof import('./text');

interface BuiltinCommand {
  name: string;
  args: boolean;
  group: string;
}

interface CustomCommand {
  name: string;
  args: string;
  desc: string;
  group: string;
  custom: true;
  agent: string;
  body: string;
}

interface Command {
  name: string;
  args?: boolean | string;
  group?: string;
  desc?: string;
  custom?: boolean;
  agent?: string;
  body?: string;
}

interface CommandSuggestion {
  label: string;
  value: string;
  description: string;
  hint?: string;
}

interface ArgSuggestion {
  label: string;
  value: string;
  description?: string;
}

interface ModelEntry {
  model?: string;
  label?: string;
  id?: string;
  provider?: string;
  enabled?: boolean;
}

interface SuggestArgsContext {
  modes?: string[];
  models?: Array<ModelEntry | null | undefined>;
  history?: Array<{ id: string; title?: string }>;
}

interface ParsedInput {
  kind: 'command' | 'message';
  name?: string;
  argText?: string;
  error?: string;
  custom?: CustomCommand;
  builtin?: BuiltinCommand;
  text?: string;
}

interface ParseInputOptions {
  customCommands?: Map<string, CustomCommand> | null;
}

interface DefaultCommandDirsOptions {
  env?: Record<string, string | undefined> | null;
  workspace?: string | null;
}

/** 命令的展示文案（延迟翻译：语言由 settings.language 在运行时决定） */
function localizeCommand(cmd: Command | null | undefined): { desc: string; args: string } {
  if (!cmd) return { desc: '', args: '' };
  if (cmd.custom) return { desc: cmd.desc || '', args: (cmd.args || '') as string };
  return {
    desc: t('ui.tui.cmd.' + cmd.name),
    args: cmd.args ? t('ui.tui.args.' + cmd.name) : '',
  };
}

/** 内置命令表 */
const COMMANDS: BuiltinCommand[] = [
  { name: 'super', args: false, group: 'general' },
  { name: 'goal', args: true, group: 'session' },
  { name: 'quant', args: false, group: 'general' },
  { name: 'wallet', args: false, group: 'general' },
  { name: 'claude', args: true, group: 'general' },
  { name: 'devices', args: true, group: 'general' },
  { name: 'hardware', args: false, group: 'general' },
  { name: 'backend', args: true, group: 'general' },
  { name: 'undo', args: false, group: 'message' },
  { name: 'cwd', args: false, group: 'general' },
  { name: 'config', args: true, group: 'general' },
  { name: 'logs', args: false, group: 'general' },
  { name: 'appdata', args: false, group: 'general' },
  { name: 'theme', args: true, group: 'general' },
  { name: 'minimal', args: true, group: 'session' },
  { name: 'help', args: false, group: 'general' },
  { name: 'mode', args: true, group: 'session' },
  { name: 'new', args: true, group: 'session' },
  { name: 'temp', args: true, group: 'session' },
  { name: 'topics', args: true, group: 'session' },
  { name: 'plain', args: true, group: 'message' },
  { name: 'variant', args: true, group: 'session' },
  { name: 'doctor', args: false, group: 'info' },
  { name: 'fork', args: true, group: 'session' },
  { name: 'export', args: true, group: 'session' },
  { name: 'sessions', args: false, group: 'session' },
  { name: 'history', args: false, group: 'session' },
  { name: 'open', args: true, group: 'session' },
  { name: 'rename', args: true, group: 'session' },
  { name: 'delete', args: true, group: 'session' },
  { name: 'commands', args: false, group: 'general' },
  { name: 'attach', args: true, group: 'message' },
  { name: 'workspace', args: true, group: 'session' },
  { name: 'todo', args: false, group: 'info' },
  { name: 'usage', args: false, group: 'info' },
  { name: 'relationship', args: false, group: 'info' },
  { name: 'mouse', args: true, group: 'general' },
  { name: 'model', args: true, group: 'session' },
  { name: 'status', args: false, group: 'info' },
  { name: 'thinking', args: false, group: 'info' },
  { name: 'vmdesk', args: false, group: 'session' },
  { name: 'clear', args: true, group: 'general' },
  { name: 'stop', args: false, group: 'message' },
  { name: 'continue', args: true, group: 'message' },
  { name: 'compact', args: false, group: 'message' },
  { name: 'quit', args: false, group: 'general' },
  { name: 'update', args: true, group: 'general' },
];

/** 解析 markdown 自定义命令文件（简单 frontmatter） */
function parseCommandFile(name: string, text: unknown): CustomCommand {
  const raw = String(text == null ? '' : text);
  let description = '';
  let agent = '';
  let body = raw;
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (match) {
    body = match[2];
    for (const line of match[1].split(/\r?\n/)) {
      const kv = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      const value = kv[2].trim();
      if (key === 'description' || key === 'desc') description = value;
      else if (key === 'agent' || key === 'mode') agent = value.toLowerCase();
    }
  }
  return {
    name,
    args: t('ui.tui.customArgs'),
    desc: description || t('ui.tui.customCommand'),
    group: 'custom',
    custom: true,
    agent: ['chat', 'babe', 'code'].includes(agent) ? agent : '',
    body: body.trim(),
  };
}

/**
 * 从目录列表加载自定义命令（不存在/不可读的目录跳过）。
 * @param {string[]} dirs
 * @returns {Map<string, object>}
 */
function loadCustomCommands(dirs?: readonly string[] | null): Map<string, CustomCommand> {
  const map = new Map<string, CustomCommand>();
  for (const dir of dirs || []) {
    if (!dir) continue;
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md'));
    } catch {
      continue;
    }
    for (const file of entries) {
      const name = file
        .replace(/\.md$/i, '')
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '-');
      if (!name) continue;
      try {
        const text = fs.readFileSync(path.join(dir, file), 'utf8');
        map.set(name, parseCommandFile(name, text));
      } catch {
        /* 单个文件读取失败不影响其余 */
      }
    }
  }
  return map;
}

/** 默认的自定义命令目录（用户级 + 工作区级） */
function defaultCommandDirs(options: DefaultCommandDirsOptions = {}): string[] {
  const home = (options.env && options.env.CIBYP_USER_DATA) || path.join(os.homedir(), '.cibyp');
  const dirs = [path.join(home, 'commands')];
  if (options.workspace) dirs.push(path.join(options.workspace, '.cibyp', 'commands'));
  return dirs;
}

/**
 * 解析输入文本。
 * @returns {{kind: 'command'|'message', name?: string, argText?: string, error?: string, custom?: object, text?: string}}
 */
function parseInput(raw: unknown, options: ParseInputOptions = {}): ParsedInput {
  const text = String(raw == null ? '' : raw);
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return { kind: 'message', text };
  const spaceIndex = trimmed.search(/\s/);
  const name = (spaceIndex === -1 ? trimmed.slice(1) : trimmed.slice(1, spaceIndex)).toLowerCase();
  const argText = spaceIndex === -1 ? '' : trimmed.slice(spaceIndex + 1).trim();

  const builtin = COMMANDS.find((c) => c.name === name);
  if (builtin) return { kind: 'command', name, argText, builtin };

  const custom = options.customCommands && options.customCommands.get(name);
  if (custom) return { kind: 'command', name, argText, custom };

  return {
    kind: 'command',
    name,
    argText,
    error: t('ui.tui.unknownCommandHelp', { name }),
  };
}

/**
 * 命令补全建议（输入以 / 开头时）。
 * @returns {Array<{label: string, value: string, description: string, hint?: string}>}
 */
function suggestCommands(partial: unknown, options: ParseInputOptions = {}): CommandSuggestion[] {
  const text = String(partial || '').trimStart();
  if (!text.startsWith('/')) return [];
  const query = text.slice(1).split(/\s/)[0].toLowerCase();
  const items: CommandSuggestion[] = [];
  for (const cmd of COMMANDS) {
    if (!cmd.name.startsWith(query)) continue;
    const localized = localizeCommand(cmd);
    items.push({
      label: '/' + cmd.name,
      value: '/' + cmd.name,
      description: localized.desc,
      hint: localized.args || '',
    });
  }
  const custom = options.customCommands;
  if (custom) {
    for (const cmd of custom.values()) {
      if (!cmd.name.startsWith(query)) continue;
      items.push({
        label: '/' + cmd.name,
        value: '/' + cmd.name,
        description: cmd.desc,
        hint: t('ui.tui.customTag'),
      });
    }
  }
  return items.slice(0, 8);
}

/**
 * 参数补全建议。
 * @param {string} name 命令名
 * @param {string} argPrefix 已输入的参数前缀
 * @param {{modes?: string[], history?: Array<{id: string, title?: string}>}} context
 */
function suggestArgs(
  name: string,
  argPrefix: unknown,
  context: SuggestArgsContext = {},
): ArgSuggestion[] {
  const prefix = String(argPrefix || '')
    .trimStart()
    .toLowerCase();
  const items: ArgSuggestion[] = [];
  if (name === 'theme' || name === 'minimal') {
    for (const value of ['on', 'off']) {
      if (value.startsWith(prefix)) items.push({ label: value, value });
    }
  }
  if (name === 'mode' || name === 'new') {
    for (const mode of context.modes || ['chat', 'babe', 'code']) {
      if (!mode.startsWith(prefix)) continue;
      items.push({
        label: mode,
        value: mode,
        description:
          mode === 'chat'
            ? t('ui.tui.modeOptionChat')
            : mode === 'babe'
              ? t('ui.tui.modeOptionBabe')
              : t('ui.tui.modeOptionCode'),
      });
    }
  }
  if (name === 'model') {
    for (const entry of context.models || []) {
      if (!entry || !entry.model || entry.enabled === false) continue;
      const label = entry.label || entry.model;
      const hay = [label, entry.model, entry.id, entry.provider]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (prefix && !hay.includes(prefix)) continue;
      const value = /\s/.test(label) ? entry.model : label;
      items.push({
        label,
        value,
        description: [entry.model !== label ? entry.model : '', entry.provider || '']
          .filter(Boolean)
          .join(' · '),
      });
    }
  }
  return items.slice(0, 8);
}

/** 自定义命令正文 → 提示词（替换参数占位符） */
function expandCustomCommand(command: { body?: unknown }, argText: unknown): string {
  const args = String(argText || '');
  return String(command.body || '')
    .replace(/\$ARGUMENTS\b/g, args)
    .replace(/\{\{\s*args\s*\}\}/g, args)
    .trim();
}

/** /help 内容行（按分组） */
function helpLines(customCommands?: Map<string, CustomCommand> | null): string[] {
  const groups = new Map<string, Command[]>();
  const push = (cmd: Command) => {
    const key = cmd.group || 'general';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(cmd);
  };
  COMMANDS.forEach(push);
  if (customCommands) for (const cmd of customCommands.values()) push(cmd);

  const lines: string[] = [];
  for (const [key, list] of groups) {
    const localized = list.map((cmd) => {
      const text = localizeCommand(cmd);
      return { head: '/' + cmd.name + ' ' + text.args, desc: text.desc };
    });
    const width = Math.max(...localized.map((c) => c.head.length)) + 3;
    lines.push(t('ui.tui.group.' + key));
    for (const entry of localized) {
      lines.push('  ' + entry.head.padEnd(width) + entry.desc);
    }
    lines.push('');
  }
  return lines;
}

export = {
  COMMANDS,
  parseCommandFile,
  loadCustomCommands,
  defaultCommandDirs,
  parseInput,
  suggestCommands,
  suggestArgs,
  expandCustomCommand,
  helpLines,
};
