const { test } = require('node:test');
const assert = require('node:assert/strict');
const { SettingsAssistant, FIELDS } = require('../../src/main/services/settings-assistant');
const merge = require('../../src/main/settings/merge');
test('settings assistant never returns secrets and patches only exact validated safe leaves atomically', () => {
  let settings = {
    theme: { mode: 'dark' },
    llm: { apiKey: 'secret-key', pool: [{ apiKey: 'other-key' }] },
    user: { name: 'Private name' },
    privacyProtection: { enabled: true },
  };
  const assistant = new SettingsAssistant({
    getSettings: () => settings,
    update: (patch) => {
      settings = merge.mergeSettings
        ? merge.mergeSettings(settings, patch)
        : { ...settings, ...patch };
    },
  });
  const catalog = JSON.stringify(assistant.catalog());
  for (const secret of ['secret-key', 'other-key', 'Private name'])
    assert.ok(!catalog.includes(secret));
  for (const changes of [
    [{ path: '__proto__.test', value: true }],
    [{ path: 'llm.apiKey', value: 'new' }],
    [{ path: 'privacyProtection.enabled', value: false }],
    [{ path: 'theme.mode', value: 'invalid' }],
    [{ path: 'budget.dailyLimitUSD', value: Infinity }],
    [
      { path: 'theme.mode', value: 'light' },
      { path: 'llm.apiKey', value: 'new' },
    ],
  ])
    assert.throws(() => assistant.patch(changes));
  assert.equal(settings.theme.mode, 'dark');
  assert.equal(assistant.patch([{ path: 'theme.mode', value: 'light' }]).changes[0].value, 'light');
  assert.equal(settings.llm.apiKey, 'secret-key');
  assert.equal(assistant.navigate('llm.apiKey').manual, true);
  assert.throws(() => assistant.navigate('__proto__.test'));
});

test('search returns ranked and paginated localized controls without private values', () => {
  const assistant = new SettingsAssistant({
    getSettings: () => ({
      language: 'en',
      llm: { apiKey: 'hidden', externalVision: { apiKey: 'another-hidden' } },
    }),
    update: () => assert.fail('Search must not write settings'),
  });
  const appearance = assistant.catalog({ query: '深色模式在哪' });
  assert.equal(appearance.entries[0].target, 'theme.mode');
  assert.equal(appearance.entries[0].fieldId, 'setting-theme-mode');
  assert.equal(appearance.entries[0].label, 'Appearance mode');
  const vision = assistant.catalog('外置视觉密钥').entries[0];
  assert.equal(vision.label, 'External vision API key');
  assert.equal(vision.editable, false);
  assert.equal(Object.hasOwn(vision, 'value'), false);
  assert.equal(assistant.navigate(vision.target).fieldId, 'setting-llm-external-vision-key');
  assert.equal(assistant.navigate(vision.target).manual, true);
  assert.equal(assistant.catalog('Micro 固件').entries[0].target, 'category:firmware');
  assert.equal(assistant.catalog('Micro 固件').entries[0].label, 'Micro firmware');
  assert.equal(assistant.catalog('llm.temperature').entries[0].label, 'Temperature');
  assert.equal(assistant.navigate('field:claude-login-code').section, 'Complete sign-in manually');
  assert.equal(assistant.navigate('API Key').error, 'AMBIGUOUS_SETTING');
  const page1 = assistant.catalog({ query: 'API Key', limit: 2 });
  const page2 = assistant.catalog({ query: 'API Key', limit: 2, offset: page1.nextOffset });
  assert.ok(page1.total > page1.entries.length);
  assert.equal(page2.total, page1.total);
  assert.ok(
    page2.entries.every((row) => !page1.entries.some((entry) => entry.target === row.target)),
  );
  assert.equal(assistant.catalog({ query: 'API Key', category: 'context' }).total, 0);
});

test('reset applies defaults to exact safe fields in a single operation', () => {
  let settings = {
    theme: { mode: 'dark', accentColor: '#4767d6' },
    notifications: { enabled: false },
    llm: { apiKey: 'secret' },
  };
  let writes = 0;
  const assistant = new SettingsAssistant({
    getSettings: () => settings,
    update: (patch) => {
      settings = merge.mergeSettings(settings, patch);
      writes++;
    },
  });
  const path = 'theme.mode';
  const defaultMode = assistant.catalog(path).entries[0].defaultValue;
  assert.throws(() => assistant.reset([path, 'llm.apiKey']));
  assert.throws(() => assistant.reset([path, path]));
  assert.throws(() => assistant.patch([{ path: 'sessions.maxConcurrent', value: 1.5 }]));
  assert.equal(writes, 0);
  assert.equal(settings.theme.mode, 'dark');
  const result = assistant.reset([path, 'notifications.enabled']);
  assert.equal(result.changes[0].value, defaultMode);
  assert.equal(result.changes[1].value, true);
  assert.equal(writes, 1);
  assert.equal(settings.theme.accentColor, '#4767d6');
  assert.equal(settings.llm.apiKey, 'secret');
});

test('settings assistant navigation targets exist in the correct category', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const renderer = path.resolve(__dirname, '../../src/renderer');
  const html = fs.readFileSync(path.join(renderer, 'pages/index.html'), 'utf8');
  const logsPanel = fs.readFileSync(path.join(renderer, 'core/logs-panel.ts'), 'utf8');
  for (const [name, category, id] of FIELDS) {
    if (!id) continue;
    if (category === 'logs') assert.ok(logsPanel.includes('id="' + id + '"'), name);
    const containerId = category === 'logs' ? 'settings-logs' : id;
    const position = html.indexOf('id="' + containerId + '"');
    assert.ok(position >= 0, 'Missing field: ' + name);
    const before = html.slice(0, position);
    const tab = [...before.matchAll(/class="settings-panel[^"]*" data-tab="([^"]*)/g)].at(-1)?.[1];
    assert.equal(tab, category, name);
  }
});
