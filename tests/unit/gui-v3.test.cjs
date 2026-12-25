/* SPDX-License-Identifier: GPL-3.0-or-later */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { rows, makeBridge, home } = require('../../src/gui-v3/bridge.cjs');

test('V3 uses the V2 category help, readable controls, units and per-script font options', () => {
  const { DEFAULT_SETTINGS } = require('../../src/main/settings/defaults')(
    require('../../src/main/decision-service'),
  );
  const { settingsCatalog } = require('../../src/main/core/settings-catalog');
  const { nativeFields, settingValue } = require('../../src/gui-v3/settings.cjs');
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.llm.timeoutMs = 300000;
  settings.llm.unknownInternalField = 'do not surface';
  const catalog = settingsCatalog(settings);
  const fields = nativeFields(catalog, settings);
  assert.ok(catalog.categories.find((c) => c.id === 'fonts').help.includes('字体'));
  assert.ok(catalog.categories.find((c) => c.id === 'context').keywords.includes('token'));
  assert.ok(!fields.some((f) => f.path === 'llm.unknownInternalField'));
  assert.ok(fields.every((f) => f.label && f.label !== f.path));
  const field = (key) => fields.find((f) => f.path === key);
  assert.equal(field('autoApproveSensitive'), undefined);
  assert.equal(field('approval.defaultPolicy').value, 'ask');
  assert.deepEqual(
    field('approval.defaultPolicy').options.map((o) => o.value),
    ['ask', 'assist', 'full'],
  );
  assert.match(field('approval.reviewer').help, /独立上下文/);
  assert.equal(field('approval.reviewer').value, 'llm');
  assert.deepEqual(
    field('agent.toolCallStrategy').options.map((o) => o.value),
    ['balanced', 'parallel', 'sequential'],
  );
  assert.equal(field('agent.toolCallStrategy').value, 'balanced');
  assert.equal(field('contextCompaction.limitSummaryTokens').value, 'false');
  for (const key of [
    'semanticSummary',
    'pruneToolResults',
    'decisionPruning',
    'truncateOnOverflow',
  ]) {
    const row = field('contextCompaction.' + key);
    assert.equal(row.category, 'context');
    assert.equal(row.value, String(key === 'semanticSummary'));
    assert.ok(row.help.length > 10);
  }
  assert.match(field('privacyProtection.enabled').help, /隐私信息/);
  assert.equal(field('llm.timeoutMs').value, '300');
  assert.equal(settingValue(catalog, settings, 'llm.timeoutMs', '15'), 15000);
  assert.deepEqual(
    field('fonts.en').options.map((o) => o.value),
    ['', 'Inter', 'Source Sans 3', 'Noto Sans'],
  );
  assert.deepEqual(field('fonts.de').options, field('fonts.en').options);
  assert.equal(settingValue(catalog, settings, 'fonts.zh', 'LXGW WenKai'), 'LXGW WenKai');
  const sharedI18n = require('../../src/shared/i18n.cjs');
  for (const language of ['zh-CN', 'en', 'de']) {
    const dict = sharedI18n.getDictionary(language);
    assert.ok(dict['ui.settingsHelp.fonts'], language + ' missing ui.settingsHelp.fonts');
    assert.ok(dict['ui.frontend.new'], language + ' missing ui.frontend.new');
  }
});

test('V2 and V3 share localized overview limits without translating a model name', async () => {
  const { DEFAULT_SETTINGS } = require('../../src/main/settings/defaults')(
    require('../../src/main/decision-service'),
  );
  const { settingsCatalog } = require('../../src/main/core/settings-catalog');
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.llm.model = '设置';
  settings.llm.maxContextLength = 131072;
  settings.llm.maxResponseTokens = 8192;
  settings.budget.dailyTokenLimit = 50000;
  settings.budget.weeklyLimitUSD = 100;
  settings.imageGen.dailyMaxImages = 3;
  settings.decision.dailyMaxCalls = 7;
  const frames = [];
  const bridge = makeBridge(
    async (method) => {
      if (method === 'settings:catalog') return settingsCatalog(settings);
      if (method === 'getSettings') return settings;
      return null;
    },
    (frame) => frames.push(frame),
  );
  for (const lang of ['zh-CN', 'en', 'de']) {
    settings.language = lang;
    await bridge.command({ op: 'settings_load' });
    const data = frames.at(-1);
    assert.equal(data.type, 'settings_data', data.text);
    const values = Object.fromEntries(
      data.categories.filter((c) => c.summary).map((c) => [c.id, c.summary]),
    );
    assert.deepEqual(Object.keys(values).sort(), [
      'budget',
      'context',
      'decision',
      'llm',
      'runtime',
      'theme',
    ]);
    assert.equal(values.llm, '设置');
    const number = new Intl.NumberFormat(lang);
    assert.ok(
      values.context.includes(number.format(131072)) &&
        values.context.includes(number.format(8192)),
    );
    for (const n of [50000, 100, 3, 7])
      assert.ok(values.budget.includes(number.format(n)), values.budget);
    if (lang !== 'zh-CN')
      for (const [key, value] of Object.entries(values)) {
        if (key !== 'llm') assert.doesNotMatch(value, /[\p{Script=Han}{}]/u);
      }
  }
  require('../../src/shared/i18n.cjs').setLanguage('zh-CN');
});

test('the latest mode switch wins and failed loads preserve the active session', async () => {
  const sessions = [
    { key: 'test-code', mode: 'code', workspacePath: 'repo' },
    { key: 'test-chat', mode: 'chat' },
  ];
  const frames = [];
  let unblock,
    first = true,
    fail = false;
  const bridge = makeBridge(
    async (method, key) => {
      if (method === 'listSessions') {
        if (!first) return sessions;
        first = false;
        return new Promise((resolve) => {
          unblock = () => resolve(sessions);
        });
      }
      if (method === 'getView') {
        if (fail && key === 'test-code') throw Error('cannot open');
        return { session: sessions.find((s) => s.key === key), messages: [] };
      }
      if (method === 'listHistory') return [];
      return {};
    },
    (frame) => frames.push(frame),
  );
  const earlier = bridge.command({ op: 'switch_mode', mode: 'code', workspace: 'repo' });
  await bridge.command({ op: 'switch_mode', mode: 'chat' });
  unblock();
  await earlier;
  assert.deepEqual(
    frames.filter((f) => f.type === 'view').map((f) => f.key),
    ['test-chat'],
  );
  fail = true;
  await bridge.command({ op: 'switch_mode', mode: 'code', workspace: 'repo' });
  assert.ok(frames.some((f) => f.type === 'mode_error' && f.mode === 'chat'));
  await bridge.view();
  assert.equal(frames.at(-1).key, 'test-chat');
  assert.equal(frames.at(-1).mode, 'chat');
});

test('history paging and full-text search retain the topic counts and V2 snippet format', async () => {
  const index = Array.from({ length: 86 }, (_, i) => ({
    id: String(i),
    title: 'Session ' + i,
    topics: i % 2 ? ['B', 'A'] : ['A'],
  }));
  let request;
  const frames = [];
  const bridge = makeBridge(
    async (method, channel, payload) => {
      if (method === 'listHistory') return index;
      if (method === 'ipc:invoke' && channel === 'history:search') {
        request = payload;
        return {
          ok: true,
          results: [{ ...index[85], snippets: [{ pre: 'long ', hit: 'match', post: '\ntext' }] }],
          total: 41,
          hasMore: false,
        };
      }
      throw Error(method);
    },
    (f) => frames.push(f),
  );
  const msg = {
    op: 'history_load',
    mode: 'code',
    workspace: 'repo',
    view: 'topics',
    topic: 'B',
    page: 1,
  };
  await bridge.command({ ...msg, page: 0 });
  assert.equal(frames.at(-1).items.length, 40);
  assert.equal(frames.at(-1).hasMore, true);
  await bridge.command(msg);
  assert.deepEqual(
    frames.at(-1).items.map((r) => r.id),
    ['81', '83', '85'],
  );
  assert.equal(frames.at(-1).total, 43);
  await bridge.command({ ...msg, field: 'content', query: ' match ' });
  assert.deepEqual(request, {
    mode: 'code',
    workspacePath: 'repo',
    offset: 40,
    limit: 40,
    topic: 'B',
    taggedOnly: true,
    field: 'content',
    query: 'match',
  });
  assert.deepEqual(frames.at(-1).topicCounts, [
    ['A', 86],
    ['B', 43],
  ]);
  assert.equal(frames.at(-1).snippets['85'], 'long match text');
  assert.equal(frames.at(-1).hasMore, false);
});

test('native tools use the V2 definitions and schema estimate for each mode', async () => {
  const api = require('../../src/renderer/js/tools-def.js');
  const settings = { tools: { readFile: false } };
  const frames = [];
  const bridge = makeBridge(
    async (method) => (method === 'getSettings' ? settings : {}),
    (f) => frames.push(f),
  );
  for (const mode of ['chat', 'babe', 'code']) {
    await bridge.command({ op: 'tools_load', mode });
    const result = frames.at(-1);
    const tools = api.filterToolDefsByConfig(api.getAllToolDefinitions(mode), settings);
    const enabled = Object.fromEntries(
      tools.map((t) => [t.name, api.isToolEnabledForSettings(t.name, settings)]),
    );
    assert.deepEqual(
      Array.from(result.items, (t) => t.name),
      tools.map((t) => t.name),
    );
    assert.equal(
      result.schemaTokens,
      Math.ceil(JSON.stringify(api.getToolSchemas(enabled, mode)).length / 4),
    );
    assert.equal(result.toolCategories['文件'], api.CATEGORY_META['文件'].desc);
    for (const lang of ['de', 'en']) {
      const translations = require('../../src/gui-v3/i18n.cjs').dictionary(lang);
      for (const tool of tools) {
        assert.ok(translations['tool.desc.' + tool.name], tool.name);
        assert.ok(translations['tool.category.' + tool.category], tool.category);
      }
    }
  }
});

test('all KV keys passed to native tr()/tf() exist in zh-CN, en, and de with zero hardcoded Han', async () => {
  const { dictionary } = require('../../src/gui-v3/i18n.cjs');
  const root = path.resolve(__dirname, '../../native/gui-v3/src');
  const keys = new Set();
  for (const file of await fs.readdir(root, { recursive: true })) {
    if (!file.endsWith('.rs')) continue;
    const source = await fs.readFile(path.join(root, file), 'utf8');
    for (const [, key] of source.matchAll(/\b(?:tr|tf)\("([^"]+)"/g)) {
      assert.doesNotMatch(key, /\p{Script=Han}/u, `${file}: ${key}`);
      if (key.includes('.')) keys.add(key);
    }
  }
  assert.ok(keys.has('ui.frontend.new'));
  for (const language of ['zh-CN', 'en', 'de']) {
    const dict = dictionary(language);
    assert.deepEqual(
      [...keys].filter((key) => typeof dict[key] !== 'string' || !dict[key]),
      [],
      language,
    );
  }
});

test('locale changes emit pure ui_locale language code without mutating frame payloads', () => {
  const shared = require('../../src/shared/i18n.cjs');
  const { createLocale } = require('../../src/gui-v3/i18n.cjs');
  const frames = [];
  const locale = createLocale((frame) => frames.push(frame));
  for (const [language, title] of [
    ['en', 'Settings'],
    ['de', 'Einstellungen'],
    ['zh-CN', '设置'],
  ]) {
    locale.setLanguage(language);
    assert.equal(frames.at(-1).language, language);
    assert.equal(locale.t('ui.tui.configTitle'), title);
    locale.write({
      type: 'settings_data',
      fields: [{ label: title, path: 'aiPersona.name', value: '设置' }],
    });
    assert.equal(frames.at(-1).fields[0].value, '设置');
  }
  shared.setLanguage('zh-CN');
});

test('context allocation uses the same pool, output cap and adaptive limits as V2', async () => {
  const { sectionData } = require('../../src/gui-v3/settings-sections.cjs');
  const settings = {
    llm: {
      maxContextLength: 131072,
      maxResponseTokens: 8192,
      pool: [{ id: 'small', contextLength: 4096 }],
    },
    toolExposure: { mode: 'adaptive', budgetTokens: 4000 },
  };
  const read = () =>
    sectionData(async () => settings, 'context', {}, { override: { poolEntryId: 'small' } });
  const section = await read();
  assert.deepEqual(
    section.kpis.map((kpi) => kpi.value),
    ['4,096', '2,048', '2,048', '512'],
  );
  assert.ok(section.kpis[1].sub);
  settings.toolExposure.mode = 'all';
  assert.equal((await read()).kpis[3].value, '完整加载');
  assert.equal(settings.llm.maxResponseTokens, 8192);
});

test('context detail separates request usage from aggregate, per-model and cache numbers', () => {
  const { sessionStats } = require('../../src/gui-v3/session-stats.cjs');
  const result = sessionStats(
    { key: 'a', status: 'done' },
    {
      context: {
        used: 88,
        reserve: 8192,
        max: 131072,
        exact: true,
        detail: { system: 23, tools: 37, chat: 28 },
      },
      usage: { total: 1200, prompt: 1120, completion: 80, cached: 600, cacheReportedPrompt: 1000 },
      usageByModel: { 设置: { total: 1200 } },
      costUSD: 0.005,
      workingMs: 5400,
    },
  );
  assert.equal(result.used, 88);
  assert.equal(result.reserve, 8192);
  assert.equal(result.system + result.tools + result.chat, result.used);
  assert.equal(result.total, '1.2K');
  assert.equal(result.cache, '600 (60.0%)');
  assert.equal(result.session_cost, 0.005);
  assert.equal(result.status, '已完成');
  assert.deepEqual(result.models, [['设置', '1.2K']]);
  assert.equal(Object.fromEntries(result.rows)['总计'], '1.2K');
  assert.equal(sessionStats({}, { usage: { total: 2000000, estimated: true } }).total, '~2.00M');
});

test('only local image attachments and successful generated images become preview targets', () => {
  const image = path.resolve('test image.png');
  const generated = path.resolve('output.webp');
  const result = rows({
    messages: [
      {
        role: 'user',
        metadata: {
          attachments: [
            { isImage: true, name: 'photo', path: image },
            { isImage: true, name: 'network', path: 'https://example.org/other.jpg' },
            { isImage: true, name: 'unc', path: '//server/share/image.jpg' },
          ],
        },
      },
      { role: 'assistant', tool_calls: [{ id: 'img', function: { name: 'generateImage' } }] },
      {
        role: 'tool',
        tool_call_id: 'img',
        content: JSON.stringify({ ok: true, path: generated, data: 'data:image/png;base64,no' }),
      },
      { role: 'tool', name: 'generateImage', content: JSON.stringify({ ok: false, path: image }) },
    ],
  });
  assert.deepEqual(
    result.flatMap((r) => r.images || []),
    [image, generated],
  );
  assert.ok(!JSON.stringify(result).includes('data:image'));
});

test('avatars keep the complete V2 catalog, isolate previews and persist only explicit saves', async (t) => {
  const { createAvatarPresets } = require('../../src/main/services/avatar-presets.js');
  const { createAvatarController } = require('../../src/gui-v3/avatars.cjs');
  const sharp = require('sharp');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-v3-profile-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const settings = { aiPersona: { name: 'User-provided name' }, userProfile: {}, babe: {} };
  const library = createAvatarPresets(dir, () => settings, { isShim: true });
  const bytes = await sharp({
    create: { width: 100, height: 200, channels: 4, background: '#3388aa' },
  })
    .png()
    .toBuffer();
  const original = 'data:image/png;base64,' + bytes.toString('base64');
  const call = async (method, channel, item) => {
    if (method === 'getSettings') return settings;
    if (method === 'chat:appearance') return { user: { avatar: settings.userProfile.avatar } };
    if (channel === 'avatar-frames:list') return { ok: true, frames: await library.frames() };
    if (channel === 'avatar-frames:get') return { ok: true, content: await library.frame(item) };
    if (channel === 'settings:set') {
      for (const [k, v] of Object.entries(item)) Object.assign(settings[k], v);
      return { ok: true };
    }
    throw Error(method);
  };
  const sent = [],
    prompts = [];
  let remote = false;
  const desktop = {
    request: async (method, action, params) => {
      if (method === 'window:avatarPresets') return library.request(action, params);
      assert.equal(method, 'window:avatarGenerate');
      prompts.push(action);
      return { ok: true, dataUrl: original };
    },
  };
  const controller = createAvatarController(call, (msg) => sent.push(msg), {
    desktop,
    remoteStatus: () => ({ connected: remote }),
  });
  await controller.load();
  const { assets } = sent.at(-1);
  assert.equal(assets.filter((a) => a.group === 'curated').length, 10);
  assert.equal(assets.filter((a) => a.group === 'legacy').length, 32);
  assert.equal(assets.find((a) => a.id === 'moon').x, 49.1);
  assert.ok(assets.every((a) => a.png.startsWith('iVBOR')));
  await controller.load();
  assert.deepEqual(sent.at(-1).assets, []);
  await controller.action({ role: 'ai', action: 'frame', id: 'moon' });
  assert.equal(settings.aiPersona.avatarFrame, 'moon');
  assert.equal(settings.aiPersona.name, 'User-provided name');
  const file = path.join(dir, 'portrait.png');
  await fs.writeFile(file, bytes);
  await controller.action({ role: 'user', action: 'pick', path: file });
  assert.ok(settings.userProfile.avatar.startsWith('data:image/png;base64,'));
  assert.ok(sent.at(-1).profiles.user.photo.png);
  await controller.action({ role: 'user', action: 'clear' });
  assert.equal(settings.userProfile.avatar, '');
  const draft = { role: 'babe', kind: 'frame', action: 'generate', prompt: 'blue' };
  await controller.action(draft);
  assert.match(prompts[0], /frame.*blue/);
  assert.equal(sent.at(-1).type, 'avatar_preview');
  assert.deepEqual(await library.request('list'), []);
  await controller.action({ role: 'babe', action: 'discard' });
  const save = { role: 'babe', action: 'save', kind: 'frame', name: 'First' };
  await assert.rejects(controller.action(save), /预览/);
  await controller.action(draft);
  await controller.action(save);
  const [preset] = await library.request('list');
  const { data, info } = await sharp(preset.path)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  assert.equal(info.width, 512);
  assert.equal(data[(256 * 512 + 256) * 4 + 3], 0);
  assert.equal(data[(256 * 512 + 42) * 4 + 3], 255);
  const target = { role: 'babe', id: preset.id };
  await controller.action({ ...target, action: 'rename', name: 'Second' });
  assert.equal(sent.at(-1).presets[0].name, 'Second');
  await controller.action({ ...target, action: 'apply' });
  assert.equal(settings.babe.avatarFrame, preset.id);
  await assert.rejects(controller.action({ ...target, action: 'delete' }), /正在使用/);
  await controller.action({ ...target, action: 'frame', id: '' });
  await controller.action({ ...target, action: 'delete' });
  assert.deepEqual(await library.request('list'), []);
  assert.ok(!JSON.stringify(sent).includes('portrait.png'));
  assert.ok(!JSON.stringify(sent).includes(preset.path.replaceAll('\\', '\\\\')));
  remote = true;
  await assert.rejects(controller.action(draft), /本地模式/);
  assert.equal(prompts.length, 2);
});

test('history bulk delete requires explicit selection and respects workspace identity', async () => {
  const {
    sectionData,
    handleRichSectionAction,
  } = require('../../src/gui-v3/settings-sections.cjs');
  const calls = [];
  const entries = ['first', 'second'].map((workspacePath) => ({
    mode: 'code',
    id: 'same',
    workspacePath,
  }));
  const call = async (...args) => {
    calls.push(args);
    return { rows: entries, total: entries.length };
  };
  const remove = (ids) =>
    handleRichSectionAction(call, 'history-management', 'hist-delete-selected', '', ids);
  await assert.rejects(remove([]), /选择/);
  assert.equal(calls.length, 0);
  const section = await sectionData(call, 'history-management');
  await assert.rejects(remove(['stale']), /变化/);
  assert.ok(!calls.some(([, action]) => action === 'delete'));
  await remove([section.rows[1].id]);
  assert.deepEqual(calls.at(-1), ['history:manage', 'delete', { rows: [entries[1]] }]);
});

test('native settings preserve string types, mask keys and validate numeric ranges', () => {
  const { nativeFields, settingValue } = require('../../src/gui-v3/settings.cjs');
  const settings = {
    llm: { model: '123', apiKey: 'hidden-key', pool: [{ apiKey: 'nested-key' }] },
    theme: { contentWidth: 1280 },
    ime: { enabled: false },
  };
  const catalog = {
    fields: [
      { path: 'llm.model', category: 'llm', label: '模型' },
      { path: 'llm.apiKey', category: 'llm', label: '密钥', secret: true },
      { path: 'llm.pool', category: 'llm', label: '模型池' },
      { path: 'theme.contentWidth', category: 'theme', label: '宽度', min: 720, max: 1920 },
      { path: 'ime.enabled', category: 'osk', label: '输入法' },
    ],
  };
  const fields = nativeFields(catalog, settings);
  assert.ok(!JSON.stringify(fields).includes('hidden-key'));
  assert.ok(!JSON.stringify(fields).includes('nested-key'));
  assert.equal(fields.find((f) => f.path === 'ime.enabled').category, 'ime');
  assert.equal(settingValue(catalog, settings, 'llm.model', '456'), '456');
  assert.equal(settingValue(catalog, settings, 'llm.apiKey', '123'), '123');
  assert.equal(settingValue(catalog, settings, 'theme.contentWidth', '1600'), 1600);
  assert.throws(() => settingValue(catalog, settings, 'theme.contentWidth', '2000'), /超出/);
  assert.throws(() => settingValue(catalog, settings, 'llm.pool', '[]'), /专用管理/);
  assert.equal(settingValue(catalog, settings, 'fonts.zh', 'Noto Sans SC'), 'Noto Sans SC');
});

test('native MCP settings list hides credentials and dispatches only its declared actions', async () => {
  const { sectionRows, sectionAction } = require('../../src/gui-v3/settings.cjs');
  const calls = [];
  const call = async (...args) => {
    calls.push(args);
    return args[1] === 'mcp:listServers'
      ? [{ name: 'local', status: 'connected', env: { KEY: 'secret' } }]
      : { ok: true };
  };
  const rows = await sectionRows(call, 'mcp');
  assert.equal(rows[0].action, 'mcp-disconnect');
  assert.ok(!JSON.stringify(rows).includes('secret'));
  await sectionAction(call, 'mcp', rows[0].action, rows[0].target);
  assert.deepEqual(calls.at(-1), ['ipc:invoke', 'mcp:disconnect', 'local']);
  await assert.rejects(sectionAction(call, 'mcp', 'vm-stop', ''), /不支持/);
});

test('native history keeps readable reasoning and strips protocol data', () => {
  const result = rows({
    messages: [
      { role: 'assistant', reasoning_content: '思考', providerReasoning: { signature: 'opaque' } },
      { role: 'user', content: 'hidden', metadata: { kind: 'context-update' } },
      { role: 'tool', name: 'read', content: 'a'.repeat(5000) },
    ],
    activeStream: { reasoning: 'live' },
  });
  assert.deepEqual(result[0], { role: 'assistant', text: '', reasoning: '思考' });
  assert.ok(result[1].text.length < 200);
  assert.deepEqual(result[2], { role: 'stream', text: '', reasoning: 'live' });
  assert.equal(result.length, 3);
});

test('cold start lists only titles and selectable model metadata, then exits', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-index-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'data'));
  const save = (name, obj) =>
    fs.writeFile(path.join(dir, 'data', name + '.json'), JSON.stringify(obj));
  await save('history-index', {
    version: 3,
    entries: { a: { id: 'old', title: '历史', preview: 'private' } },
  });
  await save('settings', {
    llm: { apiKey: 'private', pool: [{ id: 'b', model: 'example', apiKey: 'private' }] },
  });
  const frames = [];
  assert.ok(await home(dir, (x) => frames.push(x)));
  assert.deepEqual(
    frames.map((x) => x.type),
    ['view', 'sidebar', 'models', 'parked'],
  );
  assert.deepEqual(frames[1].items, [{ id: 'old', title: '历史' }]);
  assert.ok(!JSON.stringify(frames).includes('private'));
});

test('native sessions reject stale sends and outdated approvals and isolate streaming', async () => {
  const calls = [],
    frames = [];
  let s;
  const call = async (method, ...args) => {
    calls.push([method, ...args]);
    switch (method) {
      case 'createSession':
        s = args[0];
        return s;
      case 'getSettings':
        return { llm: { model: 'example', apiKey: 'private' } };
      case 'getView':
        return {
          session: s,
          pendingInteraction: { kind: 'approval', id: 'fresh', payload: { tool: 'example' } },
        };
      case 'listSessions':
        return [s];
      case 'listHistory':
        return [];
      case 'respond':
        return { ok: true };
      default:
        throw Error('unexpected ' + method);
    }
  };
  const bridge = makeBridge(call, (x) => frames.push(x), 'v3:test');
  await bridge.command({ op: 'new', temp: true });
  assert.ok(s.temporary && s.ephemeral);
  assert.equal(s.key, 'v3:test');
  bridge.event({ type: 'stream-chunk', key: 'other', data: { content: 'wrong' } });
  bridge.event({ type: 'stream-chunk', key: s.key, data: { reasoning_content: 'thinking' } });
  assert.deepEqual(
    frames.filter((x) => x.type === 'delta'),
    [{ type: 'delta', key: s.key, text: '', reasoning: 'thinking' }],
  );
  await bridge.command({ op: 'send', key: 'old', text: 'draft' });
  assert.equal(frames.at(-2).type, 'rejected');
  assert.equal(frames.at(-2).text, 'draft');
  await bridge.command({ op: 'answer', key: s.key, id: 'old', allow: true });
  assert.equal(frames.at(-1).type, 'error');
  assert.ok(!calls.some(([name]) => name === 'respond' || name === 'sendMessage'));
  await bridge.command({ op: 'answer', key: s.key, id: 'fresh', allow: false });
  assert.deepEqual(
    calls.find(([name]) => name === 'respond'),
    ['respond', s.key, false, 'fresh'],
  );
  assert.ok(!JSON.stringify(frames).includes('private'));
});

test('surface request and child permission allowlist block escalation', () => {
  const { surfaceRequest, childCanCall } = require('../../src/gui-v3/surfaces.cjs');
  assert.equal(surfaceRequest('', 'skill-editor:open', { id: 'demo' }).page, 'skill-editor');
  assert.equal(surfaceRequest('skill-editor', 'surface:drag').command, 'drag');
  assert.equal(surfaceRequest('skill-editor', 'surface:maximizeToggle').command, 'maximizeToggle');
  assert.throws(() => surfaceRequest('voice-bar', 'surface:maximizeToggle'));
  assert.throws(() => surfaceRequest('', 'voice-capture:open'));
  assert.throws(() => surfaceRequest('', 'unknown:open'));
  assert.throws(() => surfaceRequest('skill-editor', 'idiom:open'));
  assert.throws(() => surfaceRequest('skill-editor', 'idiom:close'));
  assert.throws(() => surfaceRequest('cipypcad', 'cipypcad:confirmClose', 'other'));
  assert.equal(surfaceRequest('cipypcad', 'cipypcad:confirmClose', 'cancel').value, 'cancel');
  assert.equal(surfaceRequest('vm-desktop', 'vm:close').page, 'vm-desktop');

  assert.equal(childCanCall('skill-editor', 'desktop:upload-start', ['x', 10]), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['settings:set', {}]), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['window:close']), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['tray:set-enabled', true]), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['backend:remote-connect', {}]), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['codeoss:open']), false);
  assert.equal(childCanCall('skill-editor', 'ipc:invoke', ['skills:list']), true);
  assert.equal(childCanCall('vm-desktop', 'ipc:invoke', ['vm:graphicsStatus']), true);
  assert.equal(childCanCall('vm-desktop', 'ipc:invoke', ['fs:readFile', '/etc/passwd']), false);
  assert.equal(childCanCall('voice-capture', 'ipc:send', ['voice:audio', {}]), true);
  assert.equal(childCanCall('voice-capture', 'ipc:invoke', ['voice:tts:speak', {}]), false);
  assert.equal(childCanCall('sanguosha', 'ipc:invoke', ['sanguosha:aiDecision']), true);
  assert.equal(childCanCall('guesscharacter', 'ipc:invoke', ['avatar-frames:get', 'x']), true);
  assert.equal(childCanCall('idiom', 'ipc:invoke', ['sanguosha:aiDecision']), false);
});

test('desktop:loaded strips spoofed page/command fields and chunked uploads support >12 MiB', async () => {
  const { createDesktop, sanitizeLoadedPayload } = require('../../src/gui-v3/desktop.cjs');
  assert.deepEqual(
    sanitizeLoadedPayload({ page: 'evil', command: 'open', title: 'OK', errors: ['e1'] }),
    { title: 'OK', errors: ['e1'] },
  );
  const nativeCalls = [];
  const saved = [];
  const owner = {
    pid: 42,
    backend: true,
    desktop: { request: async () => null, close() {} },
    call: async (method, ...args) => {
      if (method === 'getSettings') return { trayEnabled: false, closeToTray: 'never' };
      if (method === 'ipc:invoke' && args[0] === 'runtime:getLocation') return { location: 'host' };
      if (method === 'ipc:invoke' && args[0] === 'fs:saveUploadedFile') {
        saved.push({ name: args[1], size: args[2].byteLength });
        return { ok: true, path: '/tmp/' + args[1] };
      }
      return { ok: true };
    },
    close() {},
  };
  const desktop = await createDesktop(
    async (op, payload) => {
      nativeCalls.push({ op, payload });
      return { ok: true };
    },
    () => {},
    { owner },
  );
  await desktop.request('skill-editor', 'desktop:loaded', {
    page: 'voice-capture',
    command: 'open',
    title: 'Editor',
    errors: [],
  });
  assert.deepEqual(nativeCalls[0], {
    op: 'surface',
    payload: { page: 'skill-editor', command: 'loaded', title: 'Editor', errors: [] },
  });

  // Chunked upload > 12 MiB (14 MiB total across 4 chunks)
  const chunk = Buffer.alloc(4 * 1024 * 1024, 7);
  const last = Buffer.alloc(2 * 1024 * 1024, 9);
  const total = chunk.byteLength * 3 + last.byteLength;
  const { uploadId } = await desktop.request('', 'desktop:upload-start', 'big.bin', total);
  await desktop.request('', 'desktop:upload-chunk', uploadId, 0, chunk);
  await desktop.request('', 'desktop:upload-chunk', uploadId, 1, chunk);
  await desktop.request('', 'desktop:upload-chunk', uploadId, 2, chunk);
  await desktop.request('', 'desktop:upload-chunk', uploadId, 3, last);
  const uploaded = await desktop.request('', 'desktop:upload-finish', uploadId);
  assert.equal(uploaded.ok, true);
  assert.deepEqual(saved, [{ name: 'big.bin', size: total }]);
  await assert.rejects(
    desktop.request('', 'desktop:upload-start', 'huge.bin', 101 * 1024 * 1024),
    /100 MiB/,
  );
  await assert.rejects(
    desktop.request('skill-editor', 'desktop:upload-start', 'child.bin', 10),
    /Unknown child capability/,
  );
  desktop.close();
});

test('desktopTools routes answers only to owning window and /local/desktop rejects WebUI/Origin', async () => {
  const { createEventBus } = require('../../src/main/core/event-bus');
  const { BackendServer } = require('../../src/main/core/backend-server');
  const desktopTools = require('../../src/main/core/desktop-tools')({ handle() {} }, () => null);
  const createDesktopEndpoint = require('../../src/main/core/desktop-endpoint');
  const desktop = createDesktopEndpoint({
    desktopTools,
    avatarPresets: () => [],
    avatarGenerate: () => ({ ok: false }),
  });

  const callsA = [];
  const callsB = [];
  const connA = desktopTools.connect((call) => callsA.push(call));
  const connB = desktopTools.connect((call) => callsB.push(call));
  connA.request('attach', 'session-a');
  connB.request('attach', 'session-b');
  const agent = { host: { gui: { canvas: { draw: () => 'fallback' }, spreadsheet: {} } } };
  desktopTools.decorate(agent, { profile: 'default', key: 'session-a' });
  const pending = agent.host.gui.canvas.draw('circle');
  assert.equal(callsA.length, 1);
  assert.equal(callsB.length, 0);
  // Spoofed reply from window B must be ignored.
  connB.request('result', callsA[0].id, { ok: true, from: 'spoofed-B' });
  // Closing window B must not cancel window A's request.
  connB.close();
  connA.request('result', callsA[0].id, { ok: true, from: 'A' });
  assert.deepEqual(await pending, { ok: true, from: 'A' });
  connA.close();

  const token = 'a'.repeat(64);
  const bus = createEventBus();
  const server = new BackendServer({
    dispatch: async () => ({}),
    eventBus: bus,
    token,
    ui: false,
    desktop,
  });
  const address = await server.start();
  const WebSocket = require('ws');
  const rejected = (headers) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${address.port}/local/desktop`, { headers });
      ws.on('open', () => {
        ws.close();
        resolve(false);
      });
      ws.on('error', () => resolve(true));
      ws.on('close', () => resolve(true));
    });
  try {
    assert.equal(
      await rejected({ Authorization: 'Bearer ' + token, Origin: 'http://127.0.0.1:3000' }),
      true,
    );
    assert.equal(await rejected({ Authorization: 'Bearer wrong-token' }), true);
    assert.equal(await rejected({ Authorization: 'Bearer ' + token }), false);
  } finally {
    await server.stop();
  }
});

test('localOwner reconnects and re-attaches when owner restarts on a new port', async () => {
  const { EventEmitter } = require('node:events');
  const { localOwner } = require('../../src/gui-v3/owner.cjs');
  const { createEventBus } = require('../../src/main/core/event-bus');
  const { BackendServer } = require('../../src/main/core/backend-server');
  const desktopTools = require('../../src/main/core/desktop-tools')({ handle() {} }, () => null);
  const createDesktopEndpoint = require('../../src/main/core/desktop-endpoint');
  const desktop = createDesktopEndpoint({
    desktopTools,
    avatarPresets: () => [],
    avatarGenerate: () => ({}),
  });
  const token = 'b'.repeat(64);
  const server1 = new BackendServer({
    dispatch: async () => ({}),
    eventBus: createEventBus(),
    token,
    desktop,
  });
  const server2 = new BackendServer({
    dispatch: async () => ({}),
    eventBus: createEventBus(),
    token,
    desktop,
  });
  const addr1 = await server1.start();
  const addr2 = await server2.start();
  const makeFakeClient = (url, pid) => {
    const em = new EventEmitter();
    return {
      url,
      token,
      snapshot: null,
      connect: async () => ({ pid }),
      onEvent: (fn) => em.on('ev', fn),
      emit: (e) => em.emit('ev', e),
      request: async () => ({ ok: true, pid }),
      close: () => em.removeAllListeners(),
    };
  };
  const c1 = makeFakeClient(addr1.url, 1001);
  const c2 = makeFakeClient(addr2.url, 2002);
  let calls = 0;
  const events = [];
  const owner = await localOwner(
    (ch, payload) => events.push([ch, payload]),
    async () => ({ ok: true }),
    {
      dir: os.tmpdir(),
      alternatives: [],
      retryDelayMs: 40,
      promoteOnDisconnect: false,
      existingBackend: async () => (++calls === 1 ? c1 : c2),
    },
  );
  try {
    assert.equal(owner.pid, 1001);
    await owner.desktop.request('window:toolHost', 'ready');
    await owner.desktop.request('window:toolHost', 'attach', 'chat-key');
    c1.emit({ type: 'connection', connected: false });
    for (let i = 0; i < 40 && owner.pid !== 2002; i++) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(owner.pid, 2002);
    assert.ok(events.some(([ch]) => ch === 'backend:reconnected'));
  } finally {
    owner.close();
    await server1.stop();
    await server2.stop();
  }
});

test('gui-v3 modules never load electron', () => {
  const fsSync = require('node:fs');
  const Module = require('node:module');
  const orig = Module._load;
  Module._load = function (request) {
    if (request === 'electron') throw Error('electron must not be required');
    return orig.apply(this, arguments);
  };
  try {
    const dir = path.resolve(__dirname, '../../src/gui-v3');
    const mods = fsSync.readdirSync(dir).filter((f) => f.endsWith('.cjs'));
    assert.ok(mods.length >= 9, 'expected full gui-v3 module suite');
    for (const mod of mods) {
      delete require.cache[require.resolve(path.join(dir, mod))];
      require(path.join(dir, mod));
    }
  } finally {
    Module._load = orig;
  }
});

test('restored scalar settings fields, secret masking, null overrides, and exclusions match V2', () => {
  const { nativeFields, settingValue } = require('../../src/gui-v3/settings.cjs');
  const settings = {
    babe: { name: '小暖', initialAffection: 40 },
    llm: {
      forceVision: true,
      externalVision: { apiUrl: 'https://example.invalid', apiKey: 'ext-secret', model: 'vis-1' },
    },
    sandbox: { modeOverrides: { chat: null, code: 'workspace-write', babe: '' } },
    ime: { opacity: 0.85 },
    resources: { mirror: 'https://mirror.invalid' },
    voice: { hotkey: 'Ctrl+Space' },
    proxy: { mode: 'system' },
    decision: { usage: { date: '2026-01-01', calls: 9 } },
    updates: { lastCheckedAt: 123456 },
  };
  const catalog = {
    fields: [
      { path: 'voice.hotkey', category: 'voice', label: '语音热键' },
      { path: 'proxy.mode', category: 'proxy', label: '代理模式' },
      { path: 'decision.usage.date', category: 'decision', label: '日期' },
      { path: 'decision.usage.calls', category: 'decision', label: '次数' },
      { path: 'updates.lastCheckedAt', category: 'updates', label: '检查时间' },
    ],
  };
  const fields = nativeFields(catalog, settings);
  const byPath = new Map(fields.map((f) => [f.path, f]));
  assert.ok(!JSON.stringify(fields).includes('ext-secret'));
  assert.equal(byPath.get('babe.name')?.value, '小暖');
  assert.equal(byPath.get('babe.initialAffection')?.value, '40');
  assert.equal(byPath.get('llm.forceVision')?.value, 'true');
  assert.equal(byPath.get('llm.externalVision.apiKey')?.secret, true);
  assert.equal(byPath.get('llm.externalVision.apiKey')?.value, '••••••');
  assert.equal(byPath.get('sandbox.modeOverrides.chat')?.value, '');
  assert.equal(byPath.get('ime.opacity')?.value, '0.85');
  assert.equal(byPath.get('resources.mirror')?.value, 'https://mirror.invalid');
  assert.equal(byPath.get('voice.hotkey')?.value, 'Ctrl+Space');
  assert.ok(byPath.get('proxy.mode')?.options.some((o) => o.value === 'manual'));
  assert.equal(byPath.has('decision.usage.date'), false);
  assert.equal(byPath.has('decision.usage.calls'), false);
  assert.equal(byPath.has('updates.lastCheckedAt'), false);
  assert.equal(settingValue(catalog, settings, 'sandbox.modeOverrides.chat', ''), null);
  assert.equal(
    settingValue(catalog, settings, 'sandbox.modeOverrides.code', 'workspace-write'),
    'workspace-write',
  );
});

test('bridge contracts match verified backend IPC payloads for todo, memory, babe, and code changes', async () => {
  const calls = [];
  const frames = [];
  const call = async (method, ...args) => {
    calls.push([method, ...args]);
    if (method === 'getTodos') return { items: [] };
    if (method === 'ipc:invoke' && args[0] === 'automatic-memory:list') {
      return { items: [], revision: 1 };
    }
    if (method === 'ipc:invoke' && args[0] === 'memory:list') return [];
    if (method === 'ipc:invoke' && args[0] === 'babe-relationship:edit') {
      return { ok: true, revision: 8 };
    }
    if (method === 'ipc:invoke' && args[0] === 'codeoss:changes') {
      return { ok: true, changes: [] };
    }
    return { ok: true };
  };
  const bridge = makeBridge(call, (x) => frames.push(x), 'v3:contracts');
  await bridge.command({ op: 'todo_add', text: '写测试' });
  await bridge.command({ op: 'todo_update', id: 3, text: '改测试' });
  await bridge.command({ op: 'todo_delete', id: 3 });
  assert.deepEqual(
    calls.find((c) => c[1] === 'todo:mutate' && c[2].action === 'add'),
    ['ipc:invoke', 'todo:mutate', { action: 'add', text: '写测试' }],
  );
  assert.deepEqual(
    calls.find((c) => c[1] === 'todo:mutate' && c[2].action === 'update'),
    ['ipc:invoke', 'todo:mutate', { action: 'update', id: 3, text: '改测试' }],
  );
  assert.deepEqual(
    calls.find((c) => c[1] === 'todo:mutate' && c[2].action === 'remove'),
    ['ipc:invoke', 'todo:mutate', { action: 'remove', id: 3 }],
  );

  await bridge.command({ op: 'memory_load', query: 'coffee' });
  assert.deepEqual(
    calls.find((c) => c[1] === 'automatic-memory:list'),
    ['ipc:invoke', 'automatic-memory:list', 'coffee'],
  );

  await bridge.command({ op: 'babe_memory_edit', revision: 7, id: 'm1', content: '冰美式' });
  await bridge.command({ op: 'babe_memory_delete', revision: 7, id: 'm1' });
  await bridge.command({ op: 'babe_reset', revision: 7 });
  assert.deepEqual(
    calls.filter((c) => c[1] === 'babe-relationship:edit').map((c) => c[2]),
    [
      { revision: 7, id: 'm1', content: '冰美式' },
      { revision: 7, id: 'm1', remove: true },
      { revision: 7, reset: true },
    ],
  );

  await bridge.command({ op: 'code_change_action', action: 'accept', id: 'chg-1' });
  assert.deepEqual(
    calls.find((c) => c[1] === 'codeoss:changes' && c[2] === 'accept'),
    ['ipc:invoke', 'codeoss:changes', 'accept', 'chg-1'],
  );
});

test('rich sections and wallet bridge never leak secrets', async () => {
  const { sectionData } = require('../../src/gui-v3/settings-sections.cjs');
  const { walletSection } = require('../../src/gui-v3/wallet-bridge.cjs');
  const call = async (method, ...args) => {
    if (method === 'getSettings') {
      return {
        llm: { apiKey: 'llm-top-secret', pool: [{ id: '1', model: 'm1', apiKey: 'pool-secret' }] },
        automation: {
          enabled: true,
          serverPort: 9999,
          tokens: [{ id: 't1', token: 'auto-secret' }],
        },
        email: { user: 'a@example.com', password: 'mail-password' },
      };
    }
    if (method === 'wallet:request' && args[0] === 'list') {
      return {
        wallets: [
          {
            id: 'w1',
            name: 'Main',
            address: '0x1234567890abcdef1234567890abcdef12345678',
            privateKey: 'priv-secret',
            mnemonic: 'seed-secret words',
            password: 'super-secret-wallet-pass-99',
          },
        ],
      };
    }
    if (method === 'ipc:invoke' && args[0] === 'mcp:listServers') {
      return [{ name: 'fs', status: 'connected', env: { API_TOKEN: 'mcp-secret' } }];
    }
    return { ok: true };
  };
  for (const cat of ['llm', 'automation', 'email', 'mcp', 'wallet']) {
    const out = await sectionData(call, cat);
    const dumped = JSON.stringify(out);
    for (const secret of [
      'llm-top-secret',
      'pool-secret',
      'auto-secret',
      'mail-password',
      'priv-secret',
      'seed-secret',
      'super-secret-wallet-pass-99',
      'mcp-secret',
    ]) {
      assert.ok(!dumped.includes(secret), `${cat} leaked ${secret}`);
    }
  }
  const wOut = JSON.stringify(await walletSection(call, 'accounts'));
  for (const secret of ['priv-secret', 'seed-secret', 'super-secret-wallet-pass-99']) {
    assert.ok(!wOut.includes(secret), `walletSection leaked ${secret}`);
  }
});

test('rust V3 UI contains no workbench escape hatches or stubs and all static IPCs are registered', () => {
  const fsSync = require('node:fs');
  const rustRoot = path.resolve(__dirname, '../../native/gui-v3/src');
  const walk = (dir) =>
    fsSync.readdirSync(dir, { withFileTypes: true }).flatMap((ent) => {
      const full = path.join(dir, ent.name);
      return ent.isDirectory() ? walk(full) : ent.name.endsWith('.rs') ? [full] : [];
    });
  for (const file of walk(rustRoot)) {
    const src = fsSync.readFileSync(file, 'utf8');
    const rel = path.relative(rustRoot, file).replaceAll('\\', '/');
    for (const banned of [
      'OpenWorkbench',
      'open_workbench',
      '尚未接入',
      '请使用完整界面',
      'Code-OSS —',
    ]) {
      assert.ok(!src.includes(banned), `${rel} contains banned stub ${banned}`);
    }
    if (rel !== 'webview_window.rs') {
      assert.ok(!src.includes('完整工作台'), `${rel} contains banned 完整工作台`);
    }
  }

  const caps = JSON.parse(
    fsSync.readFileSync(path.resolve(__dirname, '../../src/shared/ipc-capabilities.json'), 'utf8'),
  );
  const allowed = new Set(Array.isArray(caps) ? caps : Object.keys(caps.channels || caps));
  if (Array.isArray(caps?.capabilities)) {
    for (const entry of caps.capabilities)
      allowed.add(typeof entry === 'string' ? entry : entry.channel);
  }
  const bridgeDir = path.resolve(__dirname, '../../src/gui-v3');
  const missing = [];
  for (const file of fsSync
    .readdirSync(bridgeDir)
    .filter((f) => f.endsWith('.cts') || f.endsWith('.ts'))) {
    const src = fsSync.readFileSync(path.join(bridgeDir, file), 'utf8');
    for (const re of [/\bipc\(\s*'([^']+)'/g, /call\(\s*'ipc:invoke'\s*,\s*'([^']+)'/g]) {
      let m;
      while ((m = re.exec(src))) {
        if (!allowed.has(m[1])) missing.push(`${file}: ${m[1]}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});

test('effort preserves llmOverride reasoningEffort, open_workspace prepares lazy dir, frontend exposes v3, and slogans are removed', async () => {
  const calls = [];
  const frames = [];
  let createdKey = '';
  const call = async (method, ...args) => {
    calls.push([method, ...args]);
    if (method === 'createSession') {
      createdKey = args[0].key;
      return args[0];
    }
    if (method === 'getSettings') return { theme: { frontend: 'v3' }, llm: { model: 'm' } };
    if (method === 'listSessions') return [];
    if (method === 'listHistory') return [];
    if (method === 'getView') {
      return {
        session: { key: createdKey, mode: 'chat', title: 'Test', workspacePath: '' },
        llmOverride: { reasoningEffort: 'high' },
      };
    }
    if (method === 'setSessionReasoning') return { ok: true };
    if (method === 'getSessionModels') {
      return {
        busy: false,
        selected: 'e1',
        model: 'm',
        effort: 'high',
        defaultEffort: 'off',
        variants: [
          { id: 'off', label: '关闭' },
          { id: 'high', label: '高' },
        ],
        entries: [],
      };
    }
    if (method === 'prepareWorkspace') {
      return { ok: true, workspacePath: 'C:\\ws\\lazy-dir' };
    }
    if (method === 'ipc:invoke' && args[0] === 'workspace:openInExplorer') {
      return { ok: true, path: args[1] };
    }
    return { ok: true };
  };
  const bridge = makeBridge(call, (x) => frames.push(x), 'v3:fixes');
  await bridge.command({ op: 'new' });
  await bridge.command({ op: 'effort', key: createdKey, effort: 'high' });
  assert.deepEqual(
    calls.find((c) => c[0] === 'setSessionReasoning'),
    ['setSessionReasoning', createdKey, 'high'],
  );
  assert.equal(frames.filter((f) => f.type === 'view').at(-1).effort, 'high');
  assert.equal(frames.filter((f) => f.type === 'session_models').at(-1).effort, 'high');

  await bridge.command({ op: 'open_workspace', path: '' });
  assert.deepEqual(
    calls.find((c) => c[0] === 'prepareWorkspace'),
    ['prepareWorkspace', createdKey, null, { create: true }],
  );
  assert.deepEqual(
    calls.find((c) => c[1] === 'workspace:openInExplorer'),
    ['ipc:invoke', 'workspace:openInExplorer', 'C:\\ws\\lazy-dir'],
  );

  const { nativeFields } = require('../../src/gui-v3/settings.cjs');
  const fields = nativeFields({ fields: [] }, { theme: { frontend: 'v3' } });
  const frontendField = fields.find((f) => f.path === 'theme.frontend');
  assert.ok(frontendField, 'theme.frontend must be exposed in V3 settings');
  assert.deepEqual(
    frontendField.options.map((o) => o.value),
    ['v1', 'v2', 'v3'],
  );

  const fsSync = require('node:fs');
  const v2Shell = fsSync.readFileSync(
    path.resolve(__dirname, '../../src/renderer/core/frontend-shell.ts'),
    'utf8',
  );
  const v3Chat = fsSync.readFileSync(
    path.resolve(__dirname, '../../native/gui-v3/src/ui/chat.rs'),
    'utf8',
  );
  for (const slogan of ['今天，想聊些什么？', '冷峻精密的工程工作台']) {
    assert.ok(!v2Shell.includes(slogan), `V2 frontend-shell.ts still contains ${slogan}`);
    assert.ok(!v3Chat.includes(slogan), `V3 chat.rs still contains ${slogan}`);
  }
});

test('V3 IME loads V2 dictionaries only on input and persists only completed selections', async (t) => {
  const { controller } = require('../../src/gui-v3/keyboard.cjs');
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'v3-ime-'));
  const db = path.join(profile, 'data', 'v3-ime-userdb.json');
  let pending;
  const messages = [];
  const keyboard = controller((frame) => {
    messages.push(frame);
    if (pending) pending(frame);
  }, profile);
  t.after(async () => {
    keyboard.shutdown();
    await fs.rm(profile, { recursive: true, force: true });
  });
  function invoke(action, args = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('IME did not answer ' + action)), 25000);
      pending = (frame) => {
        clearTimeout(timer);
        pending = null;
        if (frame.type === 'ime_error' || frame.type === 'error') reject(Error(frame.text));
        else resolve(frame);
      };
      keyboard.command({ action, token: 1, mode: 'zh', ...args });
    });
  }
  keyboard.configure({ candidateCount: 5 });
  keyboard.configure({ candidateCount: 5 });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].config.candidateCount, 5);
  assert.equal((await invoke('status')).count, 0);
  const dict = (name) => path.resolve(__dirname, '../../assets/ime/ime-dict-' + name);
  if (
    !['zh.json.gz', 'en.js', 'de.js'].every((name) => require('node:fs').existsSync(dict(name)))
  ) {
    const error = await invoke('key', { key: 'n' }).catch((err) => err);
    if (!require('node:fs').existsSync(dict('zh.json.gz'))) assert.match(error.message, /词库/);
    t.diagnostic('Generate IME dictionaries for full Pinyin and prediction coverage');
    return;
  }
  const firstPage = await invoke('key', { key: 'n' });
  assert.ok(firstPage.keyboard.pages > 1);
  const secondPage = await invoke('next');
  assert.equal(secondPage.keyboard.page, 1);
  assert.notDeepEqual(secondPage.keyboard.words, firstPage.keyboard.words);
  assert.deepEqual((await invoke('previous')).keyboard.words, firstPage.keyboard.words);
  await invoke('reset');
  let result;
  for (const key of 'nihao') result = await invoke('key', { key });
  assert.equal(result.keyboard.words[0], '你好');
  assert.ok(result.keyboard.words.length <= 5);
  await assert.rejects(fs.stat(db), { code: 'ENOENT' });
  const selected = await invoke('choose', { index: 0 });
  assert.equal(selected.text, '你好');
  assert.ok(selected.keyboard.count > 0);
  keyboard.shutdown();
  assert.equal((await invoke('status')).count, selected.keyboard.count);
  assert.ok((await fs.readFile(db, 'utf8')).includes('你好'));
  for (const [mode, prefix, token] of [
    ['en', 'hel', 2],
    ['de', 'ha', 3],
  ]) {
    const prediction = await invoke('prefix', { mode, prefix, token });
    assert.equal(prediction.token, token);
    assert.equal(prediction.keyboard.preedit, prefix);
    assert.ok(prediction.keyboard.words.length);
    assert.ok(prediction.keyboard.words.every((word) => word.toLowerCase().startsWith(prefix)));
    const latin = await invoke('prefix', { mode, prefix: 'a', token });
    assert.ok(latin.keyboard.pages > 1, mode);
    assert.equal((await invoke('next', { mode, token })).keyboard.page, 1);
    assert.deepEqual(
      (await invoke('previous', { mode, token })).keyboard.words,
      latin.keyboard.words,
    );
  }
  assert.equal((await invoke('clear_db')).count, 0);
  keyboard.shutdown();
  await assert.rejects(fs.stat(db), { code: 'ENOENT' });
  assert.equal((await invoke('status')).count, 0);
});

test('usage selects the requested range once, preserves model names and displays only actual costs', async () => {
  const { sectionData } = require('../../src/gui-v3/settings-sections.cjs');
  const { createLocale } = require('../../src/gui-v3/i18n.cjs');
  const calls = [];
  const query = async (method, channel, period) => {
    assert.equal(method, 'ipc:invoke');
    assert.equal(channel, 'usage:getRange');
    calls.push(period);
    const today = period === 'daily';
    return {
      ok: true,
      totalTokens: 5100,
      promptTokens: 5050,
      completionTokens: 50,
      requestCount: 3,
      models: { small: { total: 100, count: 1 }, 设置: { total: 5000, count: 2, costUSD: 0.1 } },
      isHourly: today,
      hours: [{ hour: 5, total: 5100 }],
      days: [{ date: '2026-10-31', total: 5100, costUSD: 0.5 }],
      ...(!today && {
        costUSD: 0.5,
        inputCost: 0.2,
        outputCost: 0.3,
        cacheReadCost: 0.03,
        cacheWriteCost: 0.01,
      }),
    };
  };
  for (const language of ['en', 'de']) {
    const frames = [];
    const locale = createLocale((f) => frames.push(f));
    locale.setLanguage(language);
    for (const tab of ['daily', 'weekly', 'monthly']) {
      const daily = tab === 'daily';
      const section = await sectionData(query, 'usage', { tab }, { language });
      locale.write({ type: 'rich_section', section });
      assert.equal(section.active_tab, tab);
      assert.equal(section.kpis.length, daily ? 4 : 9);
      assert.equal(section.kpis[0].value, language === 'de' ? '5.100' : '5,100');
      assert.equal(section.rows[0].label, '设置');
      assert.equal(section.rows[0].badge, '$0.1000');
      assert.deepEqual(section.chart.labels, daily ? ['5h'] : ['10-31']);
      assert.deepEqual(section.chart.values, [5100]);
      if (!daily) assert.match(section.chart.hints[0], /0\.5000/);
      assert.doesNotMatch(
        JSON.stringify([section.title, section.tabs, section.chart.title, section.kpis]),
        /\p{Script=Han}/u,
      );
    }
  }
  assert.deepEqual(calls, ['daily', 'weekly', 'monthly', 'daily', 'weekly', 'monthly']);
  await assert.rejects(
    sectionData(async () => ({ ok: false, error: 'offline' }), 'usage'),
    /offline/,
  );
  require('../../src/shared/i18n.cjs').setLanguage('zh-CN');
});

test('environment detection shares V2 runtime choices and respects remote and optional tool states', async () => {
  const { sectionData } = require('../../src/gui-v3/settings-sections.cjs');
  const { createLocale } = require('../../src/gui-v3/i18n.cjs');
  const { buildInstallPrompt } = require('../../src/shared/environment-panel');
  const results = {
    python: { found: true, version: '3.14', path: '设置' },
    bun: { found: true, version: '1.2' },
  };
  const call = async () => ({ ok: true, platform: 'win32', results });
  const env = await sectionData(call, 'environment');
  assert.deepEqual(
    env.rows.map((r) => r.id),
    ['python', 'runtime', 'git', 'lean4'],
  );
  assert.equal(env.rows[1].badge, 'Bun 1.2');
  assert.equal(env.toolbar[0].target, 'git');
  assert.equal(env.rows[3].actions[0].action, 'env-lean4');
  results.bun.found = false;
  for (const language of ['en', 'de']) {
    const locale = createLocale(() => {});
    locale.setLanguage(language);
    const section = await sectionData(call, 'environment', {}, { remote: true });
    locale.write({ type: 'rich_section', section });
    assert.equal(section.rows[0].value, '设置');
    assert.ok(!section.toolbar.length);
    assert.deepEqual(
      section.rows[1].actions.map((a) => a.target),
      ['node', 'bun'],
    );
    assert.ok(section.rows[1].actions.every((a) => a.disabled));
    assert.doesNotMatch(
      JSON.stringify(
        section.rows.map(({ label, detail, badge, actions }) => [label, detail, badge, actions]),
      ),
      /\p{Script=Han}/u,
    );
  }
  assert.match(buildInstallPrompt(['git']), /git --version/);
  assert.equal(buildInstallPrompt(['__proto__', 'invalid']), '');
  require('../../src/shared/i18n.cjs').setLanguage('zh-CN');
});

test('tray prefs propagate from home/settings and quit persists closeToTray before invoking onQuit', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-v3-tray-'));
  try {
    await fs.mkdir(path.join(dir, 'data'), { recursive: true });
    await fs.writeFile(
      path.join(dir, 'data', 'settings.json'),
      JSON.stringify({ trayEnabled: true, closeToTray: 'always', llm: { model: 'fixture' } }),
    );
    const homeFrames = [];
    const ok = await home(dir, (frame) => homeFrames.push(frame));
    assert.equal(ok, true);
    const modelsFrame = homeFrames.find((f) => f.type === 'models');
    assert.equal(modelsFrame?.trayEnabled, true);
    assert.equal(modelsFrame?.closeToTray, 'always');

    const calls = [];
    const quitArgs = [];
    const bridge = makeBridge(
      async (method, ...args) => {
        calls.push([method, ...args]);
        return { ok: true };
      },
      () => {},
      'v3:quit-test',
      { onQuit: (force) => quitArgs.push(force) },
    );
    await bridge.command({ op: 'quit', force: true, closeToTray: 'never' });
    assert.deepEqual(
      calls.find((c) => c[0] === 'ipc:invoke' && c[1] === 'settings:set'),
      ['ipc:invoke', 'settings:set', { closeToTray: 'never' }],
    );
    assert.deepEqual(quitArgs, [true]);

    const { nativeFields } = require('../../src/gui-v3/settings.cjs');
    const fields = nativeFields({ fields: [] }, { trayEnabled: true });
    const closeField = fields.find((f) => f.path === 'closeToTray');
    assert.ok(closeField);
    assert.equal(closeField.category, 'security');
    assert.equal(closeField.value, 'ask');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('chat select initializes session and emits session_models, and home includes configured effort', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-v3-init-'));
  try {
    await fs.mkdir(path.join(dir, 'data'), { recursive: true });
    await fs.writeFile(
      path.join(dir, 'data', 'settings.json'),
      JSON.stringify({
        llm: {
          activeEntryId: 'e1',
          model: 'm1',
          reasoningEffort: 'low',
          pool: [{ id: 'e1', model: 'm1', effort: 'high', enabled: true }],
        },
      }),
    );
    const homeFrames = [];
    assert.equal(await home(dir, (f) => homeFrames.push(f)), true);
    assert.deepEqual(
      homeFrames.map((f) => f.type),
      ['view', 'sidebar', 'models', 'parked'],
    );
    assert.equal(homeFrames[0].effort, 'high');

    const calls = [];
    const frames = [];
    let session;
    const bridge = makeBridge(
      async (method, ...args) => {
        calls.push([method, ...args]);
        if (method === 'createSession') {
          session = { ...args[0], workspacePath: '' };
          return session;
        }
        if (method === 'initialize') {
          session.workspacePath = 'D:/ws/auto-init';
          return { session };
        }
        if (method === 'getView') {
          return { session, messages: [], stats: { max: 128000, used: 1000, reserve: 4096 } };
        }
        if (method === 'listSessions') return [session];
        if (method === 'listHistory') return [];
        if (method === 'getSettings') {
          return {
            llm: {
              activeEntryId: 'e1',
              model: 'm1',
              reasoningEffort: 'low',
              pool: [{ id: 'e1', label: 'Model One', model: 'm1', effort: 'high', enabled: true }],
            },
          };
        }
        if (method === 'getSessionModels') {
          return {
            busy: false,
            selected: 'e1',
            model: 'm1',
            effort: 'high',
            defaultEffort: 'high',
            variants: [
              { id: 'off', label: '关闭' },
              { id: 'high', label: '高' },
            ],
            entries: [
              {
                id: 'e1',
                label: 'Model One',
                model: 'm1',
                provider: 'openai-compat',
                default: true,
              },
            ],
          };
        }
        return {};
      },
      (f) => frames.push(f),
      'v3:init-key',
    );
    await bridge.command({ op: 'new' });
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(calls.some((c) => c[0] === 'initialize'));
    const viewFrame = frames.find((f) => f.type === 'view');
    assert.equal(viewFrame?.workspace, 'D:/ws/auto-init');
    const sm = frames.find((f) => f.type === 'session_models');
    assert.equal(sm?.effort, 'high');
    assert.equal(sm?.variants?.length, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('updates section handles no releases found without wiping section into load failure', async () => {
  const frames = [];
  const bridge = makeBridge(
    async (method, channel) => {
      if (method === 'getSettings') return { updates: { channel: 'stable' } };
      if (method === 'ipc:invoke' && channel === 'updates:status') {
        return {
          phase: 'idle',
          currentVersion: '1.10.0-alpha.11',
          installation: { source: 'development' },
        };
      }
      if (method === 'ipc:invoke' && channel === 'updates:check') {
        return { ok: false, current: '1.10.0-alpha.11', error: 'no releases found' };
      }
      return {};
    },
    (f) => frames.push(f),
  );
  await bridge.command({
    op: 'settings_section_action',
    category: 'updates',
    action: 'updates-check',
  });
  const rich = frames.find((f) => f.type === 'rich_section')?.section;
  assert.ok(rich);
  assert.equal(rich.title, '软件更新');
  assert.equal(rich.error, '');
  assert.equal(rich.status, '当前通道暂无已发布版本');
  assert.ok(rich.kpis.length === 3);
  assert.ok(rich.rows.length === 1);
  assert.ok(rich.toolbar.some((b) => b.action === 'updates-check'));
});

test('code_open_codeoss resolves webUrl and avoids emitting empty-url open_surface', async () => {
  const frames = [];
  let reply = { ok: true, webUrl: 'http://127.0.0.1:43210/codeoss/abc/' };
  const bridge = makeBridge(
    async (method) => (method === 'getSettings' ? { codeMode: { lastWorkspace: 'D:/repo' } } : {}),
    (f) => frames.push(f),
    'v3:code',
    { openCodeOSS: async () => reply },
  );
  await bridge.command({ op: 'code_open_codeoss', workspace: '' });
  assert.deepEqual(frames.at(-1), {
    type: 'open_surface',
    page: 'codeoss',
    url: 'http://127.0.0.1:43210/codeoss/abc/',
  });

  frames.length = 0;
  reply = { ok: false, error: 'Code-OSS 尚未安装' };
  await bridge.command({ op: 'code_open_codeoss', workspace: 'D:/repo' });
  assert.ok(!frames.some((f) => f.type === 'open_surface'));
  assert.equal(frames.at(-1)?.type, 'note');
  assert.match(frames.at(-1)?.text || '', /尚未安装/);
});

test('rows emit structured attachments without embedding arrow lines and keep attachment-only rows', () => {
  const result = rows({
    messages: [
      {
        role: 'user',
        content: '这是什么',
        metadata: {
          attachments: [
            {
              name: 'BondInk-2.1.3-x64.img.gz',
              path: 'C:/tmp/BondInk-2.1.3-x64.img.gz',
              size: 204800,
              isImage: false,
            },
          ],
        },
      },
      {
        role: 'user',
        content: '',
        metadata: {
          attachments: [
            { name: 'photo.png', hostPath: 'C:/tmp/photo.png', size: 1234, isImage: true },
          ],
        },
      },
    ],
    unadmittedInput: {
      text: '',
      attachments: [{ name: 'queued.txt', path: 'C:/tmp/queued.txt', size: 42, isImage: false }],
    },
  });
  assert.equal(result.length, 3);
  assert.equal(result[0].text, '这是什么');
  assert.ok(!result[0].text.includes('↳'));
  assert.deepEqual(result[0].attachments, [
    {
      name: 'BondInk-2.1.3-x64.img.gz',
      path: 'C:/tmp/BondInk-2.1.3-x64.img.gz',
      size: 204800,
      isImage: false,
    },
  ]);
  assert.equal(result[0].images, undefined);
  assert.equal(result[1].text, '');
  assert.equal(result[1].attachments[0].isImage, true);
  assert.equal(result[2].attachments[0].name, 'queued.txt');
});

test('makeBridge renders real-time tool-call events and deduplicates once persisted', async () => {
  const frames = [];
  let persisted = [];
  let busy = true;
  const bridge = makeBridge(
    async (method) => {
      if (method === 'createSession') return {};
      if (method === 'initialize') return {};
      if (method === 'getView') {
        return {
          session: { key: 'v3:live', mode: 'chat', busy, model: 'test' },
          messages: persisted,
          activeStream: { content: 'working...', reasoning: '' },
        };
      }
      if (method === 'listSessions') return [];
      if (method === 'listHistory') return [];
      if (method === 'getSettings') return {};
      return {};
    },
    (f) => frames.push(f),
    'v3:live',
  );
  await bridge.command({ op: 'new' });
  frames.length = 0;

  bridge.event({
    type: 'tool-call',
    key: 'v3:live',
    name: 'runSubAgent',
    status: 'running',
    callId: 'sub-1',
  });
  bridge.event({
    type: 'tool-call',
    key: 'v3:live',
    name: 'readFile',
    args: { path: 'src/index.js' },
    status: 'running',
    callId: 'call-1',
  });
  await new Promise((r) => setTimeout(r, 80));
  const runningView = frames.findLast((f) => f.type === 'view');
  assert.ok(runningView, 'expected immediate view frame after tool-call event');
  assert.equal(runningView.messages.length, 2);
  assert.equal(runningView.messages[0].role, 'tool');
  assert.equal(runningView.messages[0].toolName, 'readFile');
  assert.equal(runningView.messages[0].toolStatus, 'running');
  assert.equal(runningView.messages[1].role, 'stream');

  // Completing with persisted message deduplicates by tool_call_id and clears stale entries when idle.
  persisted = [
    { role: 'tool', tool_call_id: 'call-1', name: 'readFile', content: '{"ok":true,"text":"hi"}' },
  ];
  busy = false;
  await bridge.view();
  const doneView = frames.findLast((f) => f.type === 'view');
  const toolRows = doneView.messages.filter((m) => m.role === 'tool');
  assert.equal(toolRows.length, 1);
  assert.equal(toolRows[0].id, 'call-1');
  assert.equal(toolRows[0].toolStatus, 'done');
});

test('V3 reads array todos, accepts shared revisions and ignores obsolete loads', async () => {
  let data = [{ id: 7, text: 'shared', done: false }];
  const frames = [];
  const bridge = makeBridge(
    async (method) => {
      assert.equal(method, 'getTodos');
      return data;
    },
    (frame) => frames.push(frame),
    'v3:shared-todos',
  );
  await bridge.command({ op: 'todo_load' });
  assert.deepEqual(frames.at(-1).items, [{ id: '7', text: 'shared', done: false }]);
  const deferred = Promise.withResolvers();
  data = deferred.promise;
  const loading = bridge.command({ op: 'todo_load' });
  bridge.event({ type: 'todo', items: [{ id: 7, text: 'shared', done: true }] });
  deferred.resolve([]);
  await loading;
  assert.deepEqual(frames.at(-1).items, [{ id: '7', text: 'shared', done: true }]);
});

test('V3 separates a short current run from a long cumulative session and hides legacy hot-input markers', () => {
  const { sessionStats } = require('../../src/gui-v3/session-stats.cjs');
  const started = Date.now() - 5200;
  const stats = sessionStats(
    { busy: true },
    { workingMs: 7_200_000, workStartAt: started, runStartedAt: started },
  );
  assert.equal(stats.working_ms - stats.run_ms, 7_200_000);
  assert.equal(stats.ticking, true);
  assert.ok(stats.run_ms >= 5200 && stats.run_ms < 6500);
  const idle = sessionStats({ busy: false }, { workingMs: 7_205_000, lastRunMs: 5000 });
  assert.equal(idle.working_ms, 7_205_000);
  assert.equal(idle.run_ms, 5000);
  assert.equal(idle.ticking, false);
  const messages = rows({
    messages: [
      { role: 'user', content: '【用户追加消息】现在咋样了' },
      {
        role: 'user',
        content: '【用户追加消息】test',
        metadata: { displayContent: 'literal test' },
      },
      { role: 'assistant', content: '【用户追加消息】literal' },
    ],
  });
  assert.deepEqual(
    messages.map((m) => m.text),
    ['现在咋样了', 'literal test', '【用户追加消息】literal'],
  );
});

test('native message editing binds history IDs, counts hidden tool pairs and refreshes only after commit', async () => {
  const { planMessageEdit } = require('../../src/main/services/message-edit');
  let messages = [
    { role: 'user', content: 'first', metadata: { messageId: 'user' } },
    {
      role: 'assistant',
      content: '',
      tool_calls: [{ id: 'call' }],
      metadata: { messageId: 'owner' },
    },
    { role: 'tool', content: 'result', tool_call_id: 'call', metadata: { messageId: 'reply' } },
    { role: 'user', content: '【用户追加消息】hello', metadata: { messageId: 'hot' } },
    { role: 'assistant', content: 'ok', metadata: { messageId: 'answer' } },
  ];
  const history = {
    getHistoryMessages: () => messages,
    get messages() {
      return messages;
    },
  };
  let edits = 0;
  const frames = [],
    view = () => ({ session: { key: 't', mode: 'chat' }, messages });
  const bridge = makeBridge(
    async (method, key, ids, scope) => {
      if (method === 'getView') return view();
      if (method === 'listSessions' || method === 'listHistory') return [];
      if (method === 'getMessageEditPlan') return planMessageEdit(history, ids, scope);
      if (method === 'editMessages') {
        const plan = planMessageEdit(history, ids, scope);
        edits++;
        if (scope === 'context') {
          for (const m of messages)
            if (plan.ids.includes(m.metadata.messageId)) m.metadata.contextExcluded = true;
        } else messages = messages.filter((m) => !plan.ids.includes(m.metadata.messageId));
        return { ok: true, view: view() };
      }
      return {};
    },
    (f) => frames.push(f),
    't',
  );
  await bridge.command({ op: 'new' });
  const chat = () => frames.findLast((f) => f.type === 'view');
  const key = chat().key;
  assert.deepEqual(
    chat()
      .messages.filter((m) => m.editable)
      .map((m) => m.id),
    ['user', 'reply', 'hot', 'answer'],
  );
  assert.equal(rows({ pendingHotMessages: [{ text: 'draft' }] })[0].editable, undefined);
  await bridge.command({ op: 'msg_manager_load', key, revision: 1 });
  const list = frames.at(-1).items;
  assert.equal(list.length, 5);
  assert.equal(list[3].content, 'hello');
  await bridge.command({
    op: 'msg_manager_preview',
    key,
    revision: 2,
    ids: ['reply'],
    scope: 'context',
  });
  assert.equal(frames.at(-1).revision, 2);
  assert.match(frames.at(-1).text, /1\D+2\D+2\D+1/);
  await bridge.command({
    op: 'msg_manager_apply',
    key,
    revision: 2,
    ids: ['reply'],
    scope: 'context',
  });
  assert.equal(chat().messages.find((m) => m.id === 'reply').excluded, true);
  await bridge.command({
    op: 'msg_manager_preview',
    key,
    revision: 3,
    ids: ['user'],
    scope: 'both',
    fromHere: true,
  });
  const ids = frames.at(-1).ids;
  assert.deepEqual(ids, ['user', 'owner', 'reply', 'hot', 'answer']);
  await bridge.command({
    op: 'msg_manager_apply',
    key: key + 'old',
    revision: 3,
    ids,
    scope: 'both',
  });
  assert.equal(frames.at(-1).type, 'msg_manager_error');
  assert.equal(edits, 1);
  await bridge.command({ op: 'msg_manager_apply', key, revision: 3, ids, scope: 'both' });
  assert.equal(frames.at(-1).type, 'msg_manager_saved');
  assert.deepEqual(chat().messages, []);
});

test('native desktop invitations wait for the correct answer, launch once and cancel with their session', async () => {
  const {
    handleDesktopToolCall,
    handlePanelsOp,
    createPanelsState,
    cancelGames,
  } = require('../../src/gui-v3/panels-bridge.cjs');
  const tools = require('../../src/main/core/desktop-tools')({ handle() {} }, () => null);
  const endpoint = require('../../src/main/core/desktop-endpoint')({ desktopTools: tools });
  const frames = [],
    panelsState = createPanelsState();
  const write = (f) => frames.push(f);
  const ctx = { panelsState, write, getKey: () => 'v3:fixture', getMode: () => 'chat' };
  const host = endpoint.connect((channel, call) => {
    assert.equal(channel, 'window:toolCall');
    Promise.resolve(handleDesktopToolCall(call, write, panelsState)).then((result) =>
      desktop('result', call.id, result),
    );
  });
  const desktop = (...args) => host.request('window:toolHost', ...args);
  desktop('ready');
  desktop('attach', ctx.getKey());
  const agent = { host: { gui: { canvas: {}, spreadsheet: {} } } };
  tools.decorate(agent, { profile: 'default', key: ctx.getKey() });
  const invite = agent.host.gui.showGameInvitation;
  const first = invite('sanguosha', 'join?', 3);
  const second = invite('flyingFlower', '', 2);
  assert.equal(frames.length, 1);
  assert.equal(frames[0].name, 'sanguosha');
  assert.equal(frames[0].agentCount, 3);
  await handlePanelsOp('game_response', { id: 'not-this-game', accepted: true }, ctx);
  assert.equal(panelsState.invites.size, 2);
  await handlePanelsOp(
    'game_response',
    { id: frames[0].id, accepted: true, launched: true, agentCount: 4 },
    ctx,
  );
  assert.deepEqual(await first, { ok: true, accepted: true, launched: true, agentCount: 4 });
  assert.equal(frames[1].name, 'flyingflower');
  await handlePanelsOp('game_response', { id: frames[1].id, accepted: false }, ctx);
  assert.equal((await second).accepted, false);
  const last = invite('idiom', '', 1);
  cancelGames(panelsState, ctx.getKey());
  assert.equal((await last).accepted, false);
  assert.equal(frames.at(-1).type, 'game_cancelled');
  assert.equal(panelsState.invites.size, 0);
  host.close();
});
