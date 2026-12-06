const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseDocument } = require('htmlparser2');
const dictionaries = {};
const context = vm.createContext({
  i18nRegister: (language, dictionary) => {
    dictionaries[language] = dictionary;
  },
});
for (const language of ['en', 'de'])
  vm.runInContext(fs.readFileSync(`src/renderer/js/i18n/${language}.js`, 'utf8'), context);

const lookup = (dictionary, key) =>
  dictionary[key] ?? key.split('.').reduce((group, part) => group?.[part], dictionary);

test('every renderer page has translations for static Chinese labels and explicit localization keys', () => {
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
      for (const text of texts)
        if (/[\u3400-\u9fff]/.test(text))
          for (const language of ['en', 'de'])
            if (!dictionaries[language]._textMap[text]) missing.push([language, file, text]);
      for (const [attribute, key] of Object.entries(node.attribs || {}))
        if (/^data-i18n(?:-title|-placeholder|-aria-label)?$/.test(attribute))
          for (const language of ['en', 'de'])
            if (!lookup(dictionaries[language], key)) missing.push([language, file, key]);
      for (const child of node.children || []) walk(child);
    }
    // Browsers normalize HTML line endings to LF, independent of checkout OS.
    walk(
      parseDocument(fs.readFileSync('src/renderer/pages/' + file, 'utf8').replace(/\r\n?/g, '\n')),
    );
  }
  assert.deepEqual(missing, []);
});

test('literal renderer localization keys and settings introductions resolve in both languages', () => {
  const directory = 'src/renderer/js/app-parts';
  const missing = [];
  function check(key, file) {
    for (const [language, dictionary] of Object.entries(dictionaries))
      if (typeof lookup(dictionary, key) !== 'string') missing.push([language, file, key]);
  }
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const file = path.join(entry.parentPath, entry.name);
    const source = fs.readFileSync(file, 'utf8');
    for (const [, key] of source.matchAll(/\bt\(\s*['"](ui\.[\w.-]+)['"]\s*[,)]/g))
      check(key, file);
  }
  const core = fs.readFileSync('src/renderer/js/i18n.js', 'utf8');
  for (const [, key] of core.matchAll(/\bkey:\s*['"](ui\.[\w.]+)['"]/g)) check(key, 'i18n.js');
  const overview = fs.readFileSync(directory + '/06b-settings/00-settings-overview.js', 'utf8');
  for (const match of overview.matchAll(/^    (?:'([\w-]+)'|(\w+)): \['/gm))
    check('ui.settingsHelp.' + (match[1] || match[2]), '00-settings-overview.js');
  assert.deepEqual(missing, []);
});

test('Micro firmware stages and service errors have translations in all supported languages', () => {
  const labels = require('../../src/shared/firmware-labels.json');
  const service = fs.readFileSync('src/main/services/firmware/index.js', 'utf8');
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
    assert.match(dict._toolSchemas.webSearch, /TinyFish/);
    assert.match(dict._toolSchemas.webSearch, /resultOffset/);
    assert.match(dict._toolSchemas.webFetch, /maxChars=0/);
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
