/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');

const topics = require('../../src/shared/topics');
const createHistoryService = require('../../src/main/services/history');

async function loadComposerMentionsModule() {
  const entry = path.resolve(__dirname, '../../src/renderer/core/composer-mentions.ts');
  const built = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
  });
  const mod = { exports: {} };
  const fn = new Function('require', 'module', 'exports', built.outputFiles[0].text);
  fn(require, mod, mod.exports);
  return mod.exports;
}

test('quoted mentions keep spaces and literal hashtags inside a single safe token', async () => {
  const { formatMentionLabel, formatUserRichTokensHtml, detectComposerTrigger } =
    await loadComposerMentionsModule();
  const name = 'D:\\My files\\# dir\\合作 #文档 <x> "1".md';
  const raw = '@' + formatMentionLabel(name);
  assert.equal(detectComposerTrigger(raw, raw.length - 1).query, name);
  const html = formatUserRichTokensHtml(raw + ' #普通');
  assert.match(html, /合作 #文档 &lt;x&gt;/);
  assert.equal(html.match(/inline-mention-token/g).length, 1);
  assert.deepEqual(topics.extractTopicsFromText(raw + ' #普通'), ['普通']);
  assert.equal(detectComposerTrigger('a@b.c', 5), null);
});
test('plain platform tags stay visible, skip indexing even in a generated title, and do not suppress later tags', async () => {
  const { formatUserRichTokensHtml } = await loadComposerMentionsModule();
  const messages = [
    { role: 'user', content: '查看 #平台 #本地', metadata: { excludedTopics: ['平台'] } },
  ];
  assert.deepEqual(topics.extractConversationTopics({ title: '查询 #平台', messages }), ['本地']);
  assert.equal(formatUserRichTokensHtml('#平台', undefined, ['平台']), '#平台');
  messages.push({ role: 'user', content: '#平台' });
  assert.deepEqual(topics.extractConversationTopics({ messages }), ['本地', '平台']);
});

test('extractTopicsFromText extracts #topics while ignoring headings, code blocks, URLs, hex colors, and numbers', () => {
  const sample = [
    '## Markdown Heading Should Not Match',
    '聊聊 #架构设计 和 #bug-fix 吧，颜色 #ff00aa 和 #fff 不算，编号 #123 也不算。',
    '参考链接 https://example.com/docs#section-1 和 `#inline-code`',
    '```js\n// #inside-code-block\nconst c = "#abc123";\n```',
    '再补充一个 #架构设计 （重复应去重）和 #Quant',
  ].join('\n');

  const extracted = topics.extractTopicsFromText(sample);
  assert.deepEqual(extracted, ['架构设计', 'bug-fix', 'Quant']);
});

test('buildTopicIndex & filterHistoriesByTopic group and search conversations by topic', () => {
  const histories = [
    { id: 'c1', title: '重构前端', topics: ['架构设计', 'UI'], updatedAt: '2026-12-02T10:00:00Z' },
    { id: 'c2', title: '修复 IME', topics: ['bug-fix'], updatedAt: '2026-12-03T10:00:00Z' },
    { id: 'c3', title: '后端模块拆分', topics: ['架构设计'], updatedAt: '2026-12-04T10:00:00Z' },
    { id: 'c4', title: '闲聊', topics: [], updatedAt: '2026-12-05T10:00:00Z' },
  ];

  const idx = topics.buildTopicIndex(histories);
  assert.equal(idx.taggedCount, 3);
  assert.equal(idx.untaggedCount, 1);
  assert.equal(idx.topics[0].topic, '架构设计');
  assert.equal(idx.topics[0].count, 2);

  const filtered = topics.filterHistoriesByTopic(histories, '架构设计', '后端');
  assert.equal(topics.filterHistoriesByTopic(histories, null, '#架构').length, 2);
  assert.equal(topics.filterHistoriesByTopic(histories, null, '＃ui').length, 1);
  assert.equal(
    topics.buildTopicIndex([{ title: '#旧标签', topicsManual: true, topics: [] }]).taggedCount,
    0,
  );
  assert.deepEqual(
    filtered.map((h) => h.id),
    ['c3'],
  );
});

test('parseWorkspaceTreePaths parses Host and VM workspace ASCII trees cleanly', () => {
  const tree = [
    '├── src/',
    '│   ├── main/',
    '│   │   └── main.js',
    '│   └── preload/',
    '│       └── api-facade.js',
    '└── package.json',
  ].join('\n');

  const entries = topics.parseWorkspaceTreePaths(tree);
  assert.deepEqual(entries, [
    { path: 'src', name: 'src', isDir: true },
    { path: 'src/main', name: 'main', isDir: true },
    { path: 'src/main/main.js', name: 'main.js', isDir: false },
    { path: 'src/preload', name: 'preload', isDir: true },
    { path: 'src/preload/api-facade.js', name: 'api-facade.js', isDir: false },
    { path: 'package.json', name: 'package.json', isDir: false },
  ]);
});

test('composer-mentions trigger detection, filtering, rich token rendering, and context formatting', async () => {
  const mod = await loadComposerMentionsModule();

  assert.deepEqual(mod.detectComposerTrigger('请看看 @src/ma', 11), {
    trigger: '@',
    query: 'src/ma',
    start: 4,
    end: 11,
  });
  assert.deepEqual(mod.detectComposerTrigger('记录一下 #架构', 8), {
    trigger: '#',
    query: '架构',
    start: 5,
    end: 8,
  });
  // Email addresses and markdown headings must NOT trigger popovers
  assert.equal(mod.detectComposerTrigger('user@example', 12), null);
  assert.equal(mod.detectComposerTrigger('## heading', 4), null);

  const ranked = mod.filterMentionCandidates(
    [
      {
        id: '1',
        kind: 'file',
        category: 'file',
        label: 'main.js',
        insertText: 'src/main/main.js',
        detail: 'src/main/main.js',
        icon: 'fa-file-code',
      },
      {
        id: '2',
        kind: 'tool',
        category: 'tool',
        label: 'readFile',
        insertText: 'readFile',
        detail: '读取文件',
        icon: 'fa-wrench',
      },
    ],
    'main',
    'all',
  );
  assert.equal(ranked.length, 1);
  assert.equal(ranked[0].label, 'main.js');

  const ctx = mod.formatExplicitMentionsContext([
    {
      item: ranked[0],
      content: 'console.log("hi")',
    },
  ]);
  assert.ok(ctx.includes('[@main.js]'));
  assert.ok(ctx.includes('console.log("hi")'));

  const html = mod.formatUserRichTokensHtml('检查 @main.js 并归入 #架构设计 <script>');
  assert.ok(html.includes('class="inline-mention-token">@main.js</span>'));
  assert.ok(html.includes('class="inline-topic-token" data-topic="架构设计"'));
  assert.ok(!html.includes('<script>'), 'raw HTML must stay escaped');
});

test('history service persists topics, indexes them, supports history:setTopics and topic-scoped content search', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-topics-test-'));
  const historyDir = path.join(tmpDir, 'history');
  const imagesDir = path.join(tmpDir, 'images');
  fs.mkdirSync(historyDir, { recursive: true });
  fs.mkdirSync(imagesDir, { recursive: true });

  const handlers = new Map();
  const loadJSON = (p, def) => {
    try {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      return def;
    }
  };
  const saveJSON = (p, data) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(data), 'utf8');
  };

  createHistoryService({
    path,
    imagesDir,
    dataDir: tmpDir,
    loadJSON,
    getSettings: () => ({ runtime: { location: 'host' } }),
    fs,
    saveJSON,
    historyDir,
    babeHistoryDir: path.join(tmpDir, 'babe'),
    scheduleSettingsPersist: () => {},
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn) },
    getCodeHistoryDir: () => null,
  });

  await handlers.get('history:save')(
    {},
    {
      id: 'conv-1',
      title: '性能优化记录',
      messages: [{ role: 'user', content: '排查启动慢问题 #性能优化 #Electron' }],
    },
    { immediate: true },
  );
  await handlers.get('history:save')(
    {},
    {
      id: 'conv-2',
      title: '塔罗牌设计',
      messages: [{ role: 'user', content: '做 3D 抽牌动效 #UI' }],
    },
    { immediate: true },
  );

  // Existing v2 indexes have the correct count but no topic field.
  const indexFile = path.join(tmpDir, 'history-index.json');
  const legacy = loadJSON(indexFile);
  legacy.version = 2;
  for (const entry of Object.values(legacy.entries)) delete entry.topics;
  saveJSON(indexFile, legacy);
  const list = await handlers.get('history:list')({});
  const c1 = list.find((item) => item.id === 'conv-1');
  assert.deepEqual(c1.topics, ['性能优化', 'Electron']);

  await handlers.get('history:save')(
    {},
    {
      id: 'conv-3',
      title: '普通对话',
      messages: [
        {
          role: 'user',
          content: '引用 #性能优化\n启动慢',
          metadata: { displayContent: '启动慢', quote: { text: '#性能优化' } },
        },
      ],
    },
    { immediate: true },
  );
  const tagged = await handlers.get('history:search')(
    {},
    { mode: 'chat', field: 'content', taggedOnly: true, query: '启动慢', limit: 1 },
  );
  assert.equal(tagged.total, 1);
  assert.equal(tagged.results[0].id, 'conv-1');

  // Topic-scoped content search
  const searchInTopic = await handlers.get('history:search')(
    {},
    { mode: 'chat', field: 'content', topic: '性能优化', query: '启动慢' },
  );
  assert.equal(searchInTopic.ok, true);
  assert.equal(searchInTopic.total, 1);
  assert.equal(searchInTopic.results[0].id, 'conv-1');

  const searchWrongTopic = await handlers.get('history:search')(
    {},
    { mode: 'chat', field: 'content', topic: 'UI', query: '启动慢' },
  );
  assert.equal(searchWrongTopic.ok, true);
  assert.equal(searchWrongTopic.total, 0);

  // Manual topic editing
  const setRes = await handlers.get('history:setTopics')({}, 'conv-2', ['UI', '塔罗动效']);
  assert.equal(setRes.ok, true);
  assert.deepEqual(setRes.topics, ['UI', '塔罗动效']);

  const listAfter = await handlers.get('history:list')({});
  const c2 = listAfter.find((item) => item.id === 'conv-2');
  assert.deepEqual(c2.topics, ['UI', '塔罗动效']);
  const stale = await handlers.get('history:get')({}, 'conv-2');
  await handlers.get('history:setTopics')({}, 'conv-2', ['手动分组']);
  stale.messages.push({ role: 'user', content: '继续 #新话题' });
  await handlers.get('history:save')({}, stale, { immediate: true });
  const saved = await handlers.get('history:get')({}, 'conv-2');
  assert.deepEqual(topics.extractConversationTopics(saved), ['手动分组', '新话题']);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
