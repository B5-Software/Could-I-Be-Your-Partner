/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');
const { parseDocument } = require('htmlparser2');
const { FIELDS } = require('../../src/main/services/settings-assistant');
const { collectParts } = require('./renderer-parts.cjs');
const { readLocale, LANGS } = require('./i18n-build.cjs');

function buildSettingsCatalog(root) {
  const dicts = Object.fromEntries(LANGS.map((lang) => [lang, readLocale(root, lang)]));
  const lookup = (lang, key) => {
    if (!key) return '';
    const d = dicts[lang];
    if (d && Object.prototype.hasOwnProperty.call(d, key)) return d[key];
    const zh = dicts['zh-CN'];
    if (zh && Object.prototype.hasOwnProperty.call(zh, key)) return zh[key];
    return '';
  };

  const textFor = (lang, node) => {
    if (!node) return '';
    if (node.type === 'text') return node.data;
    if (node.attribs?.class?.split(' ').includes('setting-value')) return '';
    if (node.attribs?.['data-i18n']) {
      return lookup(lang, node.attribs['data-i18n']);
    }
    return (node.children || [])
      .map((child) => textFor(lang, child))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
  };
  const text = (node) => textFor('zh-CN', node);

  const attrFor = (lang, node, attr) => {
    const key = node?.attribs?.['data-i18n-' + attr];
    if (key) return lookup(lang, key);
    return node?.attribs?.[attr] || '';
  };

  const translationsForKey = (key) => ({
    'zh-CN': lookup('zh-CN', key),
    en: lookup('en', key),
    de: lookup('de', key),
  });

  const translationsForNode = (node) => ({
    'zh-CN': textFor('zh-CN', node),
    en: textFor('en', node),
    de: textFor('de', node),
  });

  const translationsForLabelNode = (node, explicitKey, fallbackAttr) => {
    if (explicitKey) return translationsForKey(explicitKey);
    if (node) {
      const zhVal = textFor('zh-CN', node);
      if (zhVal) return translationsForNode(node);
    }
    if (fallbackAttr) {
      const [el, attr] = fallbackAttr;
      const key = el.attribs?.['data-i18n-' + attr];
      if (key) return translationsForKey(key);
      const raw = el.attribs?.[attr] || '';
      return { 'zh-CN': raw, en: raw, de: raw };
    }
    return { 'zh-CN': '', en: '', de: '' };
  };

  const html = parseDocument(
    fs.readFileSync(path.join(root, 'src/renderer/pages/index.html'), 'utf8'),
  );
  const all = [];
  const visit = (node) => {
    if (node.attribs) all.push(node);
    for (const child of node.children || []) visit(child);
  };
  visit(html);

  const categories = all
    .filter((node) => node.attribs.class?.split(' ').includes('settings-tab'))
    .map((node) => {
      const id = node.attribs['data-tab'];
      const helpKey = 'ui.settingsHelp.' + id;
      const kwKey = 'ui.settingsKeywords.' + id;
      return {
        id,
        label: text(node),
        labels: translationsForNode(node),
        help: lookup('zh-CN', helpKey),
        keywords: lookup('zh-CN', kwKey),
      };
    });

  const ancestor = (node, test) => {
    for (let current = node.parent; current; current = current.parent)
      if (test(current)) return current;
    return null;
  };

  const explicitLabelKeys = {
    'setting-theme-mode': 'v3.ui.b19be9f8',
    'setting-budget-peak-enabled': 'ui.settingsCatalog.budgetPeakEnabled',
    'setting-budget-peak-start': 'ui.settingsCatalog.budgetPeakStart',
    'setting-budget-peak-end': 'ui.settingsCatalog.budgetPeakEnd',
    'setting-budget-peak-input-mul': 'ui.settingsCatalog.budgetPeakInputMul',
    'setting-budget-peak-cacheread-mul': 'ui.settingsCatalog.budgetPeakCacheReadMul',
    'setting-budget-peak-output-mul': 'ui.settingsCatalog.budgetPeakOutputMul',
    'setting-budget-peak-cachewrite-mul': 'ui.settingsCatalog.budgetPeakCacheWriteMul',
    'setting-llm-external-vision-url': 'ui.settingsCatalog.externalVisionUrl',
    'setting-llm-external-vision-key': 'ui.settingsCatalog.externalVisionKey',
    'setting-llm-external-vision-model': 'ui.settingsCatalog.externalVisionModel',
    'setting-llm-external-vision-model-select': 'ui.settingsCatalog.externalVisionModelSelect',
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
      // Only the hint immediately following the group title is an introduction.
      // Later hints can be tied to individual buttons or dynamic status updates.
      const intro =
        heading &&
        group.children.slice(group.children.indexOf(heading) + 1).find((n) => n.type === 'tag');
      const hasIntro =
        intro?.name === 'p' && intro.attribs?.class?.split(' ').includes('setting-hint');
      const introSpacing = hasIntro
        ? Number(/margin-bottom:\s*(\d+)px/.exec(intro.attribs.style || '')?.[1] || 0)
        : 0;
      const width = /(?:^|;)\s*width:\s*(\d+)px/.exec(node.attribs.style || '');
      const toggle =
        node.attribs.type === 'checkbox'
          ? nestedLabel?.attribs?.class?.split(' ').includes('toggle-label')
            ? 'end'
            : labels.some((n) => n !== nestedLabel && text(n))
              ? 'stack'
              : 'inline'
          : undefined;
      const name =
        labels.find((n) => n.attribs?.for === node.attribs.id) ||
        labels.find((n) => text(n)) ||
        node;
      const section = ancestor(node, (n) => n.name === 'details');
      const summary = section?.children?.find((n) => n.name === 'summary');
      const sectionNode = summary || heading;
      // Toggle labels contain the checkbox, but V2 places the warning or
      // description next to that label. Trigger descriptions are nested.
      const helpSource = /\btoggle-(label|switch)\b/.test(nestedLabel?.attribs?.class || '')
        ? item
        : nestedLabel || item;
      const helpNodes = (helpSource?.children || []).filter(
        (n) =>
          ['p', 'small'].includes(n.name) ||
          /\b(?:setting-hint|privacy-trigger-desc)\b/.test(n.attribs?.class || ''),
      );
      const helpLabels = Object.fromEntries(
        LANGS.map((lang) => [
          lang,
          helpNodes
            .map((child) => textFor(lang, child))
            .filter(Boolean)
            .join(' '),
        ]),
      );
      const help = helpLabels['zh-CN'];

      const explicitKey = explicitLabelKeys[node.attribs.id];
      const ariaZh = attrFor('zh-CN', node, 'aria-label');
      const titleZh = attrFor('zh-CN', node, 'title');
      const placeholderZh = attrFor('zh-CN', node, 'placeholder');
      let labelNode = null;
      let fallbackAttr = null;
      if (!explicitKey) {
        if (caption) labelNode = caption;
        else if (['button', 'summary'].includes(node.name)) {
          if (text(node)) labelNode = node;
          else if (ariaZh) fallbackAttr = [node, 'aria-label'];
          else if (titleZh) fallbackAttr = [node, 'title'];
        } else if (text(name)) labelNode = name;
        else if (ariaZh) fallbackAttr = [node, 'aria-label'];
        else if (titleZh) fallbackAttr = [node, 'title'];
        else if (placeholderZh) fallbackAttr = [node, 'placeholder'];
      }
      const labelTranslations = translationsForLabelNode(labelNode, explicitKey, fallbackAttr);
      const label = labelTranslations['zh-CN'] || node.attribs.id;
      if (!labelTranslations['zh-CN']) {
        labelTranslations['zh-CN'] = node.attribs.id;
        labelTranslations.en = node.attribs.id;
        labelTranslations.de = node.attribs.id;
      }

      const sectionText = sectionNode ? text(sectionNode).slice(0, 160) : undefined;
      const sectionLabels = sectionNode
        ? Object.fromEntries(LANGS.map((lang) => [lang, textFor(lang, sectionNode).slice(0, 160)]))
        : undefined;

      return {
        id: node.attribs.id,
        path: node.attribs['data-setting'],
        category: panel.attribs['data-tab'],
        label,
        labels: labelTranslations,
        section: sectionText,
        sectionLabels,
        intro: hasIntro && !section ? text(intro) : undefined,
        introLabels: hasIntro && !section ? translationsForNode(intro) : undefined,
        introSpacing: introSpacing || undefined,
        toggle,
        width: width ? Number(width[1]) : undefined,
        rows: node.name === 'textarea' && node.attribs.rows ? Number(node.attribs.rows) : undefined,
        help: help || undefined,
        helpLabels: help ? helpLabels : undefined,
        type: node.attribs.type || node.name,
        min: node.attribs.min,
        max: node.attribs.max,
        step: node.attribs.step,
        placeholder: placeholderZh || undefined,
        placeholderLabels: placeholderZh
          ? Object.fromEntries(LANGS.map((lang) => [lang, attrFor(lang, node, 'placeholder')]))
          : undefined,
        options:
          node.name === 'select'
            ? node.children
                .filter((n) => n.name === 'option')
                .map((n) => ({
                  value: n.attribs.value ?? text(n),
                  label: text(n),
                  labels: translationsForNode(n),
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
  for (const [p, , id] of FIELDS) if (id) bindings.set(id, p);

  const fields = controls.map((row) => ({
    ...row,
    path: row.path || bindings.get(row.id) || null,
  }));
  const target = path.join(root, 'src/shared/generated/settings-catalog.json');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const searchHelp = all.find((node) => node.attribs['data-i18n'] === 'ui.search.help');
  const proxyPanel = ancestor(
    all.find((node) => node.attribs.id === 'setting-proxy-http'),
    (node) => node.attribs?.class?.split(' ').includes('settings-group'),
  );
  const proxyHint = proxyPanel?.children.find((node) => node.attribs?.class === 'setting-hint');
  const groupHelp = {
    search: searchHelp ? text(searchHelp) : '',
    proxy: proxyHint ? text(proxyHint) : '',
    searchLabels: translationsForNode(searchHelp),
    proxyLabels: translationsForNode(proxyHint),
  };
  fs.writeFileSync(target, JSON.stringify({ categories, fields, groupHelp }, null, 2) + '\n');
  const legacyNativeI18n = path.join(path.dirname(target), 'gui-v3-i18n.json');
  if (fs.existsSync(legacyNativeI18n)) fs.unlinkSync(legacyNativeI18n);
  return { categories, fields, groupHelp };
}

module.exports = { buildSettingsCatalog };
