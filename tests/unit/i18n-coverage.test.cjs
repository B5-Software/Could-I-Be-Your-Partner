/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
const acorn = require('acorn');
const { parseDocument } = require('htmlparser2');

const LANGS = ['zh-CN', 'en', 'de'];
const HAN = /[\u3400-\u9fff]/;
const AUTONYM_ALLOW = new Set(['ui.language.zhCN', 'html.index.93659150']);

const dictionaries = Object.fromEntries(
  LANGS.map((lang) => [
    lang,
    JSON.parse(fs.readFileSync(`src/shared/locales/${lang}.json`, 'utf8')),
  ]),
);

const lookup = (dictionary, key) =>
  Object.prototype.hasOwnProperty.call(dictionary, key) ? dictionary[key] : undefined;

const placeholders = (str) =>
  [...new Set([...String(str).matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort().join(',');

function walkFiles(dir, pred, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (['node_modules', 'target', 'dist', 'generated', 'vendor'].includes(entry.name)) continue;
      walkFiles(full, pred, out);
    } else if (pred(full.replace(/\\/g, '/'))) {
      out.push(full.replace(/\\/g, '/'));
    }
  }
  return out;
}

function stripJsComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' '));
}

function stripRustComments(source) {
  // Strip line and block comments while preserving newlines and string literals
  let out = '';
  let i = 0;
  let inStr = false;
  let rawHashes = -1;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (rawHashes >= 0) {
      if (ch === '"' && source.slice(i + 1, i + 1 + rawHashes) === '#'.repeat(rawHashes)) {
        out += ch + '#'.repeat(rawHashes);
        i += 1 + rawHashes;
        rawHashes = -1;
        continue;
      }
      out += ch;
      i++;
      continue;
    }
    if (inStr) {
      if (ch === '\\') {
        out += source.slice(i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '"') inStr = false;
      out += ch;
      i++;
      continue;
    }
    if (ch === 'r' && (next === '"' || next === '#')) {
      let h = 0;
      while (source[i + 1 + h] === '#') h++;
      if (source[i + 1 + h] === '"') {
        rawHashes = h;
        out += source.slice(i, i + 2 + h);
        i += 2 + h;
        continue;
      }
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      let depth = 1;
      while (i < source.length && depth > 0) {
        if (source[i] === '/' && source[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          if (source[i] === '\n') out += '\n';
          i++;
        }
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function collectAstHanLiterals(source, opts = {}) {
  const { allowConsole = true, skippedOperands = new Set(), isTypeScript = false } = opts;
  let code = source;
  if (isTypeScript) {
    // Blank parameter-property modifiers before stripTypeScriptTypes so strip-only mode accepts constructors
    code = code.replace(
      /\b(private|protected|public|readonly)\b(?=\s+(?:readonly\s+)?[A-Za-z_$][\w$]*\s*[:=,)])/g,
      (m) => ' '.repeat(m.length),
    );
    // Allow CommonJS TypeScript export/import assignments in strip-only mode.
    code = code
      .replace(/\bimport\s+([A-Za-z_$][\w$]*)\s*=\s*require\(/g, 'const $1 = require(')
      .replace(/\bexport\s*=\s*/g, 'module.exports = ');
    code = stripTypeScriptTypes(code, { mode: 'strip' });
  }
  let tree;
  try {
    tree = acorn.parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
    });
  } catch {
    tree = acorn.parse(code, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
    });
  }
  const hits = [];
  function walk(node, parent) {
    if (!node || typeof node !== 'object') return;
    if (
      allowConsole &&
      node.type === 'CallExpression' &&
      node.callee?.type === 'MemberExpression'
    ) {
      const obj = node.callee.object;
      if (obj?.type === 'Identifier' && obj.name === 'console') return;
    }
    if (node.type === 'Literal' && typeof node.value === 'string' && HAN.test(node.value)) {
      if (skippedOperands.has(node.value)) return;
      if (
        parent?.type === 'BinaryExpression' &&
        ['===', '!==', '==', '!='].includes(parent.operator) &&
        skippedOperands.has('CMP:' + node.value)
      )
        return;
      if (
        parent?.type === 'CallExpression' &&
        parent.callee?.type === 'MemberExpression' &&
        skippedOperands.has('STRMETHOD:' + node.value)
      )
        return;
      hits.push(node.value);
    } else if (
      node.type === 'TemplateLiteral' &&
      node.quasis.some((q) => HAN.test(q.value.cooked || ''))
    ) {
      hits.push(code.slice(node.start, node.end).slice(0, 80));
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'regex') continue;
      if (Array.isArray(v)) v.forEach((child) => walk(child, node));
      else if (v && typeof v === 'object' && v.type) walk(v, node);
    }
  }
  walk(tree, null);
  return hits;
}

test('canonical locales maintain 100% sorted key parity, non-empty strings, matching placeholders, and zero stray Han', () => {
  const baseKeys = Object.keys(dictionaries['zh-CN']);
  const sortedBase = [...baseKeys].sort();
  assert.deepEqual(baseKeys, sortedBase, 'zh-CN.json keys must be sorted');
  const baseSet = new Set(baseKeys);
  const errors = [];
  for (const lang of LANGS) {
    const dict = dictionaries[lang];
    const keys = Object.keys(dict);
    assert.deepEqual(keys, [...keys].sort(), `${lang}.json keys must be sorted`);
    for (const k of baseKeys) {
      if (!Object.prototype.hasOwnProperty.call(dict, k)) errors.push(`missing [${lang}] ${k}`);
    }
    for (const k of keys) {
      if (!baseSet.has(k)) errors.push(`extra [${lang}] ${k}`);
      if (typeof dict[k] !== 'string') errors.push(`non-string [${lang}] ${k}`);
      else if (dict[k].length === 0) errors.push(`empty [${lang}] ${k}`);
    }
  }
  for (const k of baseKeys) {
    const expected = placeholders(dictionaries['zh-CN'][k]);
    for (const lang of ['en', 'de']) {
      const actual = placeholders(dictionaries[lang][k]);
      if (actual !== expected)
        errors.push(`placeholders [${lang}] ${k}: {${expected}} != {${actual}}`);
      if (!AUTONYM_ALLOW.has(k) && HAN.test(dictionaries[lang][k])) {
        errors.push(`stray Han [${lang}] ${k}: ${dictionaries[lang][k]}`);
      }
    }
  }
  assert.deepEqual(errors, []);
});

test('legacy i18n mechanisms and deleted label files are completely removed', () => {
  const core = fs.readFileSync('src/renderer/js/i18n.js', 'utf8');
  for (const forbidden of [
    '_textMap',
    'I18N_SELECTOR_MAP',
    'MutationObserver',
    'i18nApplyTextMap',
  ]) {
    assert.ok(!core.includes(forbidden), `src/renderer/js/i18n.js must not contain ${forbidden}`);
  }
  const refs = [];
  const pattern =
    /[\w-]+-labels\.json|wallet-status\.json|src\/gui-v3\/translations\.json|gui-v3-i18n\.json/;
  for (const root of ['src', 'scripts', 'integrations']) {
    for (const file of walkFiles(root, (f) => /\.(c?js|ts|rs|json)$/.test(f))) {
      if (file === 'scripts/lib/settings-catalog.cjs') continue; // unlinks legacy gui-v3-i18n.json if present
      const s = fs.readFileSync(file, 'utf8');
      const m = pattern.exec(s);
      if (m) refs.push([file, m[0]]);
    }
  }
  assert.deepEqual(refs, []);
});

test('every renderer page has zero hardcoded Chinese labels and all data-i18n* keys resolve in all locales', () => {
  const missing = [];
  for (const file of fs
    .readdirSync('src/renderer/pages')
    .filter((file) => file.endsWith('.html'))) {
    function walk(node) {
      if (['script', 'style', 'pre', 'code'].includes(node.name)) return;
      const texts = [
        node.type === 'text' ? node.data.trim() : '',
        ...['title', 'placeholder', 'aria-label'].map((key) => node.attribs?.[key] || ''),
      ];
      for (const text of texts) if (HAN.test(text)) missing.push(['hardcoded-html', file, text]);
      for (const [attribute, key] of Object.entries(node.attribs || {}))
        if (/^data-i18n(?:-title|-placeholder|-aria-label|-html|-alt)?$/.test(attribute))
          for (const language of LANGS)
            if (typeof lookup(dictionaries[language], key) !== 'string')
              missing.push([language, file, key]);
      for (const child of node.children || []) walk(child);
    }
    walk(
      parseDocument(fs.readFileSync('src/renderer/pages/' + file, 'utf8').replace(/\r\n?/g, '\n')),
    );
  }
  assert.deepEqual(missing, []);
});

test('literal localization keys resolve in all locales across renderer, V3, TUI, main, and CodeOSS', () => {
  const missing = [];
  const check = (key, file) => {
    for (const lang of LANGS) {
      if (typeof lookup(dictionaries[lang], key) !== 'string') missing.push([lang, file, key]);
    }
  };

  // Renderer app-parts, js, core TS
  const jsFiles = [
    ...walkFiles(
      'src/renderer/js',
      (f) => f.endsWith('.js') && !f.endsWith('/app.js') && !f.includes('/i18n/'),
    ),
    ...walkFiles('src/renderer/core', (f) => f.endsWith('.ts')),
  ];
  for (const file of jsFiles) {
    const src = stripJsComments(fs.readFileSync(file, 'utf8'));
    for (const [, key] of src.matchAll(
      /\b(?:t|_i18nT)\(\s*['"]([a-z][\w.-]*\.[\w.-]+)['"]\s*[,)]/g,
    )) {
      if (
        /^(?:html|js|ui|v3|panel|core|eda|cad|game|oskey|page|tray|tui|tool|agent|common|main|ext)\./.test(
          key,
        )
      ) {
        check(key, file);
      }
    }
  }
  const overview = fs.readFileSync(
    'src/renderer/js/app-parts/06b-settings/00-settings-overview.js',
    'utf8',
  );
  const tabsMatch = overview.match(/const SETTINGS_TABS = (\[[\s\S]*?\]);/);
  assert.ok(tabsMatch, 'SETTINGS_TABS array should exist');
  for (const id of JSON.parse(tabsMatch[1])) {
    check('ui.settingsOverviewTitle.' + id, '00-settings-overview.js');
    check('ui.settingsHelp.' + id, '00-settings-overview.js');
    check('ui.settingsKeywords.' + id, '00-settings-overview.js');
  }

  // V3 Rust tr()/tf()
  for (const file of walkFiles('native/gui-v3/src', (f) => f.endsWith('.rs'))) {
    const src = stripRustComments(fs.readFileSync(file, 'utf8'));
    for (const [, key] of src.matchAll(/\b(?:tr|tf)\(\s*"([\w.-]+)"/g)) check(key, file);
  }

  // V3 Bridge & TUI
  for (const file of [
    ...walkFiles('src/gui-v3', (f) => f.endsWith('.cts') || f.endsWith('.ts')),
    ...walkFiles('src/tui', (f) => f.endsWith('.ts')),
  ]) {
    const src = stripJsComments(fs.readFileSync(file, 'utf8'));
    for (const [, key] of src.matchAll(
      /\b(?:t|__i18nT|translate)\(\s*(?:[^,]+,\s*)?['"]((?:v3|ui|tui|panel|common|tray|agent|tool)\.[\w.-]*[\w])['"]\s*[,)]/g,
    )) {
      check(key, file);
    }
  }

  // Main process
  for (const file of walkFiles('src/main', (f) => /\.(?:js|ts|cts)$/.test(f))) {
    const src = stripJsComments(fs.readFileSync(file, 'utf8'));
    for (const [, key] of src.matchAll(
      /\b(?:mainT|_t)\(\s*['"]((?:main|ui|tray|panel)\.[\w.-]*[\w])['"]\s*[,)]/g,
    )) {
      check(key, file);
    }
    if (file === 'src/main/browser-service.ts') {
      for (const [, key] of src.matchAll(/\b_bt\(\s*['"]([\w-]+)['"]/g))
        check('main.browser.' + key, file);
    }
    if (file === 'src/main/web-control-service.ts') {
      for (const [, key] of src.matchAll(/\bthis\._t\(\s*['"]([\w-]+)['"]/g))
        check('main.webui.' + key, file);
    }
  }

  // CodeOSS extension package.json + generated package.nls*.json
  const extPkg = JSON.parse(fs.readFileSync('integrations/codeoss/extension/package.json', 'utf8'));
  const pkgKeys = [];
  for (const cmd of extPkg.contributes?.commands || []) {
    const m = /^%([\w.-]+)%$/.exec(cmd.title || '');
    assert.ok(m, `CodeOSS command ${cmd.command} must use %nls% placeholder, got: ${cmd.title}`);
    pkgKeys.push(m[1]);
    check(m[1], 'integrations/codeoss/extension/package.json');
  }
  for (const [lang, nlsFile] of [
    ['en', 'package.nls.json'],
    ['zh-CN', 'package.nls.zh-cn.json'],
    ['de', 'package.nls.de.json'],
  ]) {
    const nls = JSON.parse(fs.readFileSync('integrations/codeoss/extension/' + nlsFile, 'utf8'));
    for (const k of pkgKeys) {
      assert.equal(nls[k], dictionaries[lang][k], `${nlsFile} mismatch for ${k}`);
    }
  }

  assert.deepEqual(missing, []);
});

test('zero hardcoded UI Han string literals across V3 Rust, V3 bridge, TUI, renderer core/JS, trays, WebUI, and CodeOSS', () => {
  const hits = [];

  // 1. V3 Rust (non-test code)
  for (const file of walkFiles('native/gui-v3/src', (f) => f.endsWith('.rs'))) {
    const raw = fs.readFileSync(file, 'utf8');
    const nonTest = raw.split(/\n\s*#\[cfg\(test\)\]/)[0];
    const clean = stripRustComments(nonTest);
    for (const m of clean.matchAll(/"(?:\\.|[^"\\])*"/g)) {
      if (HAN.test(m[0])) hits.push([file, m[0].slice(0, 60)]);
    }
  }

  // 2. V3 bridge & TUI
  for (const file of [
    ...walkFiles('src/gui-v3', (f) => f.endsWith('.cts') || f.endsWith('.ts')),
    ...walkFiles('src/tui', (f) => f.endsWith('.ts')),
  ]) {
    const found = collectAstHanLiterals(fs.readFileSync(file, 'utf8'), { isTypeScript: true });
    for (const h of found) hits.push([file, h.slice(0, 60)]);
  }

  // 3. Renderer core TS
  for (const file of walkFiles('src/renderer/core', (f) => f.endsWith('.ts'))) {
    const found = collectAstHanLiterals(fs.readFileSync(file, 'utf8'), { isTypeScript: true });
    for (const h of found) hits.push([file, h.slice(0, 60)]);
  }

  // 4. Renderer JS (explicit non-UI allowlist)
  const JS_ALLOWLIST = new Set([
    'src/renderer/js/app.js',
    'src/renderer/js/agent.js',
    'src/renderer/js/tools-def.js',
    'src/renderer/js/context-manager.js',
    'src/renderer/js/tool-exposure.js',
    'src/renderer/js/oskey/ime-engine.js',
    'src/renderer/js/privacy-filter.js',
    'src/renderer/js/title-utils.js',
    'src/renderer/js/sanguosha.js',
    'src/renderer/js/undercover.js',
    'src/renderer/js/guesscharacter.js',
    'src/renderer/js/idiom.js',
    'src/renderer/js/flyingflower.js',
  ]);
  const SKIPPED_OPERANDS = new Set([
    'STRMETHOD:等待',
    'STRMETHOD:其他设备',
    'STRMETHOD:接管',
    'CMP:已取消',
    'STRMETHOD:模型池',
  ]);
  for (const file of walkFiles(
    'src/renderer/js',
    (f) => f.endsWith('.js') && !f.includes('/i18n/'),
  )) {
    if (JS_ALLOWLIST.has(file)) continue;
    const found = collectAstHanLiterals(fs.readFileSync(file, 'utf8'), {
      skippedOperands: SKIPPED_OPERANDS,
    });
    for (const h of found) hits.push([file, h.slice(0, 60)]);
  }

  // 5. Phase 6 core files (trays, vm-file-dialog, browser-service, web-control-service, CodeOSS ext)
  for (const file of [
    'src/main/core/native-tray.ts',
    'src/main/vm/vm-file-dialog.ts',
    'src/main/browser-service.ts',
    'src/main/web-control-service.ts',
    'integrations/codeoss/extension/extension.js',
  ]) {
    const found = collectAstHanLiterals(fs.readFileSync(file, 'utf8'), {
      isTypeScript: file.endsWith('.ts') || file.endsWith('.cts'),
    });
    for (const h of found) hits.push([file, h.slice(0, 60)]);
  }
  const trayM = stripJsComments(fs.readFileSync('native/macos-tray/tray.m', 'utf8'));
  if (HAN.test(trayM)) hits.push(['native/macos-tray/tray.m', 'contains Han literal']);
  const extPkg = fs.readFileSync('integrations/codeoss/extension/package.json', 'utf8');
  if (HAN.test(extPkg))
    hits.push(['integrations/codeoss/extension/package.json', 'contains Han literal']);

  assert.deepEqual(hits, []);
});

test('Micro firmware stages and service errors have translations in all supported languages', () => {
  const { getPrefixSlice } = require('../../src/shared/i18n.cjs');
  const labels = getPrefixSlice('panel.firmware');
  const service = fs.readFileSync('src/main/services/firmware/index.ts', 'utf8');
  const codes = new Set(service.match(/\bFIRMWARE_[A-Z_]+\b/g));
  const stages = new Set([...service.matchAll(/\bstage: '([a-z]+)'/g)].map(([, stage]) => stage));
  for (const [language, dictionary] of Object.entries(labels)) {
    assert.deepEqual(Object.keys(dictionary).sort(), Object.keys(labels['zh-CN']).sort());
    for (const key of [...codes, ...stages]) assert.ok(dictionary[key], language + ' ' + key);
    assert.equal(
      dictionary.title,
      language === 'zh-CN'
        ? 'Micro 固件'
        : lookup(dictionaries[language], 'ui.settings.tabs.microFirmware'),
    );
  }
});

test('new paginated search instructions and UI placeholders survive translation', () => {
  for (const language of ['en', 'de']) {
    const dict = dictionaries[language];
    assert.match(dict['agent.toolSchema.webSearch'], /TinyFish/);
    assert.match(dict['agent.toolSchema.webSearch'], /resultOffset/);
    assert.match(dict['agent.toolSchema.webFetch'], /maxChars=0/);
    assert.ok(
      ['files', 'bytes', 'skipped'].every((key) =>
        dict['ui.vmFiles.complete'].includes('{' + key + '}'),
      ),
    );
    assert.ok(
      ['files', 'bytes', 'path'].every((key) =>
        dict['ui.vmFiles.progress'].includes('{' + key + '}'),
      ),
    );
  }
});
