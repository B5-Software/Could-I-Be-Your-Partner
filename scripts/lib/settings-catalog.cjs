/* SPDX-License-Identifier: GPL-3.0-or-later */
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');
const { parseDocument } = require('htmlparser2');
const { FIELDS } = require('../../src/main/services/settings-assistant');
const { collectParts } = require('./renderer-parts.cjs');
const vm = require('node:vm');

function buildSettingsCatalog(root) {
  const dictionaries = {};
  for (const language of ['en', 'de'])
    vm.runInNewContext(
      fs.readFileSync(path.join(root, 'src/renderer/js/i18n', language + '.js'), 'utf8'),
      {
        i18nRegister: (name, dictionary) => {
          dictionaries[name] = dictionary;
        },
      },
    );
  const translations = (label) => ({
    'zh-CN': label,
    en: dictionaries.en._textMap?.[label] || label,
    de: dictionaries.de._textMap?.[label] || label,
  });
  const html = parseDocument(
    fs.readFileSync(path.join(root, 'src/renderer/pages/index.html'), 'utf8'),
  );
  const text = (node) => {
    if (node.type === 'text') return node.data;
    if (node.attribs?.class?.split(' ').includes('setting-value')) return '';
    return (node.children || []).map(text).join(' ').replace(/\s+/g, ' ').trim();
  };
  const all = [];
  const visit = (node) => {
    if (node.attribs) all.push(node);
    for (const child of node.children || []) visit(child);
  };
  visit(html);
  const categories = all
    .filter((node) => node.attribs.class?.split(' ').includes('settings-tab'))
    .map((node) => ({
      id: node.attribs['data-tab'],
      label: text(node),
      labels: translations(text(node)),
    }));
  const ancestor = (node, test) => {
    for (let current = node.parent; current; current = current.parent)
      if (test(current)) return current;
    return null;
  };
  const explicitLabels = {
    'setting-theme-mode': '外观模式',
    'setting-budget-peak-enabled': '启用峰时段价格',
    'setting-budget-peak-start': '开始时间（小时）',
    'setting-budget-peak-end': '结束时间（小时）',
    'setting-budget-peak-input-mul': '输入价格倍率',
    'setting-budget-peak-cacheread-mul': '缓存读取价格倍率',
    'setting-budget-peak-output-mul': '输出价格倍率',
    'setting-budget-peak-cachewrite-mul': '缓存写入价格倍率',
    'setting-llm-external-vision-url': '外置视觉 API 地址',
    'setting-llm-external-vision-key': '外置视觉 API Key',
    'setting-llm-external-vision-model': '外置视觉模型名称',
    'setting-llm-external-vision-model-select': '外置视觉模型列表',
  };
  const controls = all
    .filter(
      (node) =>
        (['input', 'select', 'textarea', 'button', 'summary'].includes(node.name) ||
          node.attribs.id === 'setting-theme-mode') &&
        ancestor(node, (n) => n.attribs?.class?.includes('settings-panel')),
    )
    .map((node) => {
      const item = ancestor(node, (n) => n.attribs?.class?.split(' ').includes('setting-item'));
      const panel = ancestor(node, (n) => n.attribs?.class?.split(' ').includes('settings-panel'));
      const labels = item?.children?.filter((n) => n.name === 'label') || [];
      const nestedLabel = ancestor(node, (n) => n.name === 'label');
      const caption = nestedLabel?.children?.find((n) => n.name === 'span' && text(n));
      const group = ancestor(node, (n) => n.attribs?.class?.split(' ').includes('settings-group'));
      const heading = group?.children?.find((n) => n.name === 'h3');
      const name =
        labels.find((n) => n.attribs?.for === node.attribs.id) ||
        labels.find((n) => text(n)) ||
        node;
      const section = ancestor(node, (n) => n.name === 'details');
      const summary = section?.children?.find((n) => n.name === 'summary');
      const help = (nestedLabel || item)?.children
        ?.filter((n) => ['p', 'small'].includes(n.name) || /\b(?:setting-hint|privacy-trigger-desc)\b/.test(n.attribs?.class || ''))
        .map(text)
        .join(' ');
      return {
        id: node.attribs.id,
        path: node.attribs['data-setting'],
        category: panel.attribs['data-tab'],
        label:
          explicitLabels[node.attribs.id] ||
          (caption && text(caption)) ||
          (['button', 'summary'].includes(node.name) &&
            (text(node) || node.attribs['aria-label'] || node.attribs.title)) ||
          text(name) ||
          node.attribs['aria-label'] ||
          node.attribs.title ||
          node.attribs.placeholder ||
          node.attribs.id,
        section: summary || heading ? text(summary || heading).slice(0, 160) : undefined,
        help: help ? help.slice(0, 280) : undefined,
        type: node.attribs.type || node.name,
        min: node.attribs.min,
        max: node.attribs.max,
        step: node.attribs.step,
        placeholder: node.attribs.placeholder,
        options:
          node.name === 'select'
            ? node.children
                .filter((n) => n.name === 'option')
                .map((n) => ({
                  value: n.attribs.value ?? text(n),
                  label: text(n),
                  labels: translations(text(n)),
                }))
            : undefined,
      };
    })
    .filter((row) => row.id);
  const bindings = new Map(FIELDS.filter((row) => row[2]).map((row) => [row[2], row[0]]));
  const controlIds = new Set(controls.map((row) => row.id));
  const directory = path.join(root, 'src/renderer/js/app-parts');
  const variables = new Map();
  for (const file of collectParts(directory)) {
    const source = fs.readFileSync(path.join(directory, file), 'utf8');
    let tree;
    try {
      tree = acorn.parse(source, {
        ecmaVersion: 'latest',
        sourceType: 'module',
        allowAwaitOutsideFunction: true,
        allowReturnOutsideFunction: true,
      });
    } catch {
      continue;
    } // Some legacy parts intentionally split a lexical block.
    const aliases = new Map([
      ['s', ''],
      ['settings', ''],
    ]);
    function domId(node) {
      if (!node) return null;
      if (node.type === 'Identifier') return variables.get(node.name);
      if (node.type === 'Literal' && controlIds.has(node.value)) return node.value;
      if (
        node.type === 'CallExpression' &&
        node.callee.property?.name === 'getElementById' &&
        typeof node.arguments[0]?.value === 'string'
      )
        return node.arguments[0].value;
      if (node.type === 'CallExpression' && node.arguments.length === 1)
        return domId(node.arguments[0]);
      if (node.type === 'MemberExpression') return domId(node.object);
      if (node.type === 'ChainExpression') return domId(node.expression);
      return null;
    }
    function settingPath(node) {
      if (!node) return null;
      if (node.type === 'Identifier') return aliases.has(node.name) ? aliases.get(node.name) : null;
      if (node.type === 'MemberExpression' && !node.computed) {
        const parent = settingPath(node.object);
        return parent === null ? null : (parent ? parent + '.' : '') + node.property.name;
      }
      if (node.type === 'LogicalExpression')
        return settingPath(node.left) || settingPath(node.right);
      if (node.type === 'BinaryExpression') return settingPath(node.left);
      if (node.type === 'UnaryExpression') return settingPath(node.argument);
      if (node.type === 'CallExpression')
        return (
          settingPath(node.callee.object) ||
          node.arguments.map(settingPath).find((value) => value !== null) ||
          null
        );
      if (node.type === 'ConditionalExpression')
        return (
          settingPath(node.consequent) || settingPath(node.alternate) || settingPath(node.test)
        );
      if (node.type === 'ChainExpression') return settingPath(node.expression);
      return null;
    }
    function walk(node) {
      if (node.type === 'CallExpression') {
        const id = domId(node.arguments[0]);
        const value = settingPath(node.arguments[1]);
        if (id && value) bindings.set(id, value);
      }
      if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
        const id = domId(node.init);
        if (id) variables.set(node.id.name, id);
        const value = settingPath(node.init);
        if (value) aliases.set(node.id.name, value);
      }
      if (node.type === 'AssignmentExpression' && node.operator === '=') {
        const id = domId(node.left);
        const value = settingPath(node.right);
        if (id && value) bindings.set(id, value);
        const reverse = domId(node.right);
        const target = settingPath(node.left);
        if (reverse && target) bindings.set(reverse, target);
        if (target && node.right.type === 'ObjectExpression')
          for (const property of node.right.properties) {
            const id = domId(property.value);
            const key = property.key?.name || property.key?.value;
            if (id && key) bindings.set(id, target + '.' + key);
          }
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.filter((child) => child?.type).forEach(walk);
        else if (value?.type) walk(value);
      }
    }
    walk(tree);
  }
  const extras = {
    'setting-voice-hotkey': 'voice.hotkey',
    'setting-reasoning-summary': 'llm.requestReasoningSummary',
    'setting-reasoning-preserve': 'llm.preserveEncryptedReasoning',
    'setting-wc-host': 'webControl.host',
    'setting-wc-enabled': 'webControl.enabled',
    'setting-wc-autostart': 'webControl.autoStartOnOpen',
    'setting-wc-port': 'webControl.port',
    'setting-wc-password': 'webControl.password',
    'setting-wc-enable-2fa': 'webControl.enable2FA',
    'setting-llm-provider': 'llm.provider',
    'setting-llm-model': 'llm.model',
    'setting-llm-url': 'llm.apiUrl',
    'setting-llm-key': 'llm.apiKey',
  };
  for (const [id, value] of Object.entries(extras)) bindings.set(id, value);
  for (const [path, , id] of FIELDS) if (id) bindings.set(id, path);
  const fields = controls.map((row) => ({
    ...row,
    labels: translations(row.label),
    sectionLabels: row.section ? translations(row.section) : undefined,
    path: row.path || bindings.get(row.id) || null,
  }));
  const target = path.join(root, 'src/shared/generated/settings-catalog.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify({ categories, fields }, null, 2) + '\n');
  // Only UI strings go to the native renderer. Never ship agent prompts or
  // execute the browser language packs inside the desktop window.
  const native = {};
  for (const [language, dictionary] of Object.entries(dictionaries)) {
    const ui = dictionary.ui.frontend;
    native[language] = {
      ...dictionary._textMap,
      '新对话': ui.new, '搜索会话': ui.search, '打开工作区': ui.chooseWorkspace,
      '本机': ui.host, '工具与能力': ui.moreTools, '活跃会话': ui.open,
      '更早的对话': ui.recent, '没有匹配的会话': ui.noMatches,
      '未命名会话': ui.untitled, '未命名对话': ui.untitled,
      'Enter 发送 · Shift+Enter 换行 · Ctrl+K 命令': ui.inputHint,
      '轨迹': ui.inspectorActivity, '面板': ui.inspectorActions,
      '上下文窗口': ui.contextLabel, '消息数': ui.messagesCount, '工具步数': ui.stepsCount,
      '当前会话尚无思考或工具调用轨迹。': ui.inspectorEmpty,
      '搜索消息': ui.searchChat, '管理消息': ui.manageMessages,
      '快捷命令': ui.commands, '没有匹配的命令': ui.commandEmpty,
      '切换侧栏': ui.toggle, '上下文检查器': ui.inspector,
    };
  }
  fs.writeFileSync(path.join(path.dirname(target), 'gui-v3-i18n.json'), JSON.stringify(native) + '\n');
  return { categories, fields };
}
module.exports = { buildSettingsCatalog };
