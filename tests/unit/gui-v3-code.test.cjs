/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { makeBridge } = require('../../src/gui-v3/bridge.cjs');
const { workingTree } = require('../../src/main/services/code-working-tree');

function fixture(t) {
  const rawWorkspace = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cibyp-code-'));
  const workspace =
    typeof fs.realpathSync.native === 'function'
      ? fs.realpathSync.native(rawWorkspace)
      : rawWorkspace;
  const handlers = new Map();
  const files = require('../../src/main/ipc/files')({
    ipcMain: { handle: (name, func) => handlers.set(name, func) },
    ...require('../../src/main/file-encoding'),
    fs,
    path,
    getSettings: () => ({ agent: { restrictDiskScan: true } }),
    searchWorkerEntry: require.resolve('../../src/main/services/file-search-worker'),
  });
  t.after(() => {
    files.dispose();
    fs.rmSync(workspace, { recursive: true, force: true, maxRetries: 5 });
  });
  const frames = [];
  const call = async (method, channel, ...args) => {
    if (method === 'getSettings') return { codeMode: { lastWorkspace: workspace } };
    assert.equal(method, 'ipc:invoke');
    if (channel === 'code:workingTree') return workingTree(...args);
    if (channel === 'codeoss:changes') return { changes: [] };
    if (channel === 'codeoss:status')
      return { ok: true, installed: false, vscodeVersion: '1.101.0' };
    if (channel === 'resources:components:status')
      return { components: [{ id: 'codeoss', installed: false }] };
    const handler = handlers.get(channel);
    if (!handler) throw Error(channel);
    return handler(null, ...args);
  };
  const bridge = makeBridge(call, (frame) => frames.push(frame), 'test');
  async function run(op, msg = {}) {
    const n = frames.length;
    await bridge.command({ op, workspace, ...msg });
    assert.ok(frames.length > n, op + ' must reply');
    return frames.at(-1);
  }
  return { run, workspace, frames, call };
}

test('V3 Code lists actual descendants, searches in files and jumps to a line, opens by fragment', async (t) => {
  const { run, workspace } = fixture(t);
  const sub = path.join(workspace, 'lib');
  const file = path.join(sub, 'module.js');
  fs.mkdirSync(sub);
  fs.writeFileSync(file, 'module.exports = {\n    answer: 42,\n    other: 7,\n};\n');
  for (let i = 0; i < 205; i++) fs.writeFileSync(path.join(workspace, i + '.txt'), 'hello');
  const tree = await run('code_tree');
  assert.equal(tree.entries.length, 206);
  assert.deepEqual(tree.entries[0], { name: 'lib', path: sub, isDir: true });
  const child = await run('code_tree', { path: sub, expand: true });
  assert.equal(child.entries[0].path, file);
  const query = await run('code_search', { query: 'answer' });
  assert.equal(query.items[0]?.path, file, JSON.stringify(query));
  assert.equal(query.items[0].line, 2);
  assert.equal(query.items[0].column, 5);
  assert.equal(
    (await run('code_search', { query: 'AnSwEr', caseSensitive: true })).items.length,
    0,
  );
  assert.equal((await run('code_quick_search', { query: 'modu' })).items[0], file);
  assert.ok((await run('code_read', { path: file, line: 2 })).content.includes('answer: 42'));
  assert.equal((await run('codeoss_status')).installed, false);
});

test('V3 Code preserves CRLF, BOM and non-ASCII content, rejects stale saves and duplicate names', async (t) => {
  const { run, workspace } = fixture(t);
  const file = path.join(workspace, 'notes.txt');
  fs.writeFileSync(file, '\uFEFFabcd\r\n测试\r\n');
  const opened = await run('code_read', { path: file });
  assert.equal(opened.bom, true);
  const saved = await run('code_write', {
    path: file,
    editor: true,
    original: opened.content,
    content: opened.content + 'more\n',
    encoding: opened.encoding,
    bom: opened.bom,
  });
  assert.equal(saved.type, 'code_saved');
  assert.equal(saved.error, undefined);
  assert.equal(fs.readFileSync(file, 'utf8'), '\uFEFFabcd\r\n测试\r\nmore\r\n');
  const stale = await run('code_write', {
    path: file,
    editor: true,
    original: opened.content,
    content: 'bad',
  });
  assert.ok(stale.error);
  const form = (action, name, target = workspace) =>
    run('form_submit', { category: 'code', action, target, values: { name } });
  assert.ok((await form('new-file', 'notes.txt')).error);
  assert.ok((await form('new-file', '../bad.txt')).error);
  assert.equal(fs.readFileSync(file, 'utf8'), '\uFEFFabcd\r\n测试\r\nmore\r\n');
  assert.equal((await form('new-file', 'good.txt')).path, path.join(workspace, 'good.txt'));
  await form('rename', 'better.txt', path.join(workspace, 'good.txt'));
  assert.ok(fs.existsSync(path.join(workspace, 'better.txt')));
  const created = await form('new-folder', 'new');
  assert.ok(created.entries.some((e) => e.name === 'new' && e.isDir));
  await run('code_delete', { path: path.join(workspace, 'better.txt') });
  assert.equal(fs.existsSync(path.join(workspace, 'better.txt')), false);
});

test('V3 Code reviews Git diffs, including paths with spaces, without changing the index', async (t) => {
  const { run, workspace } = fixture(t);
  const git = (...params) =>
    execFileSync('git', params, { cwd: workspace, windowsHide: true, encoding: 'utf8' });
  git('init', '-q');
  const file = path.join(workspace, 'sample file.js');
  fs.writeFileSync(file, 'const version = 1;\n');
  git('add', 'sample file.js');
  git(
    '-c',
    'user.name=V3',
    '-c',
    'user.email=v3@invalid.test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-q',
    '-m',
    'fixture',
  );
  fs.writeFileSync(file, 'const version = 2;\n');
  const changes = await run('code_changes_load');
  const item = changes.items.find((c) => c.path === file);
  assert.equal(item?.source, 'git', JSON.stringify(changes));
  const diff = await run('code_diff', item);
  assert.match(diff.content, /\+const version = 2/);
  assert.equal(git('diff', '--cached'), '');
  assert.equal(fs.readFileSync(file, 'utf8'), 'const version = 2;\n');
});
