/* SPDX-License-Identifier: GPL-3.0-or-later */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
test('immediate history edits commit atomically, cancel stale writes and keep the old pending snapshot on failure', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-history-atomic-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let rejectWrites = false;
  const io = {
    ...fs,
    writeFileSync: (...args) => {
      if (rejectWrites && String(args[0]).endsWith('.tmp')) throw new Error('disk full');
      return fs.writeFileSync(...args);
    },
  };
  const history = require('../../src/main/services/history')({
    path,
    imagesDir: root,
    dataDir: root,
    historyDir: root,
    babeHistoryDir: root,
    fs: io,
    getSettings: () => ({ llm: {} }),
    loadJSON: () => null,
    saveJSON: (file, data) => fs.writeFileSync(file, JSON.stringify(data)),
    ipcMain: { handle: () => {} },
  });
  const file = path.join(root, 'chat.json');
  history.queueHistorySave('chat', file, { text: 'old' });
  history.queueHistorySave('chat', file, { text: 'deleted' }, { immediate: true });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).text, 'deleted');
  history.flushPendingHistorySaves();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).text, 'deleted');
  history.queueHistorySave('chat', file, { text: 'restore pending' });
  rejectWrites = true;
  assert.throws(
    () => history.queueHistorySave('chat', file, { text: 'must not commit' }, { immediate: true }),
    /disk full/,
  );
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).text, 'deleted');
  rejectWrites = false;
  history.flushPendingHistorySaves();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).text, 'restore pending');
  assert.deepEqual(fs.readdirSync(root), ['chat.json']);
});

test('independent context generations survive a failed transcript publication and never depend on edited UI text', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-context-storage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = require('../../src/main/services/history-context');
  const { ContextManager } = require('../../src/renderer/js/context-manager');
  const file = path.join(root, 'chat.json');
  const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const cm = new ContextManager();
  cm.setSystemPrompt('model baseline');
  cm.setContextSource('workspace', 'tree A');
  cm.admitContextUpdates();
  cm.addUserMessage('raw question');
  cm.addMessage({
    role: 'assistant',
    content: 'answer',
    providerReasoning: [{ signature: 'private' }],
  });
  cm.setContextSource('workspace', 'tree B');
  cm.admitContextUpdates();
  cm.setToolSchemaTokens(451);
  cm.setRealBasis(7890, 'fixture');
  const save = (io = fs) =>
    store.commit(
      io,
      file,
      {
        id: 'chat',
        messages: cm.getHistoryMessages(),
        workingContext: cm.exportWorkingState(),
      },
      false,
    );
  save();
  const record = read();
  const dir = path.join(root, '.contexts', 'chat');
  assert.equal(record.workingContext, undefined);
  assert.ok(record.contextRef);
  const pathOf = (data) => path.join(dir, data.contextRef + '.ctx');
  const raw = fs.readFileSync(pathOf(record), 'utf8');
  assert.doesNotMatch(raw, /private|historyId/);
  assert.match(raw, /model baseline/);
  const edited = { ...record, messages: [{ role: 'user', content: 'UI only' }] };
  const data = store.load(fs, file, edited);
  const restored = new ContextManager();
  restored.loadFromHistory(data.messages, data.workingContext);
  assert.equal(restored.getHistoryMessages()[0].content, 'UI only');
  assert.equal(restored.getTotalTokens(), 7890);
  assert.equal(restored.admitContextUpdates(), false);
  assert.deepEqual(
    restored.getMessages(),
    require('../../src/shared/reasoning').retention(cm.getMessages(), false),
  );
  cm.clearWorkingContext();
  const broken = {
    ...fs,
    renameSync: (from, to) => {
      if (to === file) throw Error('cannot publish');
      return fs.renameSync(from, to);
    },
  };
  assert.throws(() => save(broken), /cannot publish/);
  assert.deepEqual(read(), record);
  assert.deepEqual(fs.readdirSync(dir), [record.contextRef + '.ctx']);
  save();
  const cleared = read();
  assert.notEqual(cleared.contextRef, record.contextRef);
  assert.deepEqual(fs.readdirSync(dir), [cleared.contextRef + '.ctx']);
  assert.deepEqual(store.load(fs, file, cleared).workingContext.entries, []);
  assert.throws(() => store.load(fs, file, record), /ENOENT/);
  assert.throws(() => store.load(fs, file, { ...cleared, contextRef: '../../other' }), /INVALID/);
  store.remove(fs, file);
  assert.ok(!fs.existsSync(dir));
});

test('legacy working references migrate to self contained entries without reinserting excluded rows', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-legacy-context-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'old.json');
  const store = require('../../src/main/services/history-context');
  const messages = [
    { role: 'user', content: 'excluded', metadata: { messageId: 'a', contextExcluded: true } },
    { role: 'user', content: 'tail', metadata: { messageId: 'b' } },
  ];
  store.commit(
    fs,
    file,
    {
      id: 'old',
      messages,
      workingContext: {
        version: 1,
        entries: [
          {
            message: {
              role: 'user',
              content: 'summary',
              metadata: { kind: 'compaction-checkpoint' },
            },
          },
          { historyId: 'b' },
        ],
      },
    },
    false,
  );
  const view = store.load(fs, file, JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.equal(view.workingContext.version, 2);
  assert.deepEqual(
    view.workingContext.entries.map((row) => row.message.content),
    ['summary', 'tail'],
  );
  assert.equal(view.messages.length, 2);
});
