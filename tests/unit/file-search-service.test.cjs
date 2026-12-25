/* SPDX-License-Identifier: GPL-3.0-or-later */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { FileSearchService } = require('../../src/main/services/file-search-service');

test('file search processes nested files outside the UI process and rejects broad path aliases', async (t) => {
  const temp = path.resolve(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temp, 'cibyp-file-search-'));
  const service = new FileSearchService();
  t.after(async () => {
    service.dispose();
    assert.equal(path.dirname(path.resolve(directory)), temp);
    await fs.rm(directory, { recursive: true, force: true });
  });
  await fs.mkdir(path.join(directory, 'subfolder'));
  const expected = path.join(directory, 'subfolder', 'notes.txt');
  await fs.writeFile(expected, 'First line\nLocated an answer\n');
  const alias = path.join(directory, 'home-alias');
  await fs.symlink(os.homedir(), alias, process.platform === 'win32' ? 'junction' : 'dir');
  const [names, contents, blocked] = await Promise.all([
    service.localSearch(directory, '*.txt', { fileOnly: true }),
    service.searchInFiles([directory], 'answer'),
    service.localSearch(alias, '*'),
  ]);
  assert.deepEqual(names.results, [expected]);
  assert.equal(contents.matches[0].file, expected);
  assert.equal(blocked.blocked, true);
});

test('ripgrep fast path matches Node worker semantics for UTF-16 columns, context, globs, and JS regex fallback', async (t) => {
  const { findRipgrepBinary } = require('../../src/main/services/ripgrep-search');
  if (!findRipgrepBinary()) return t.skip('ripgrep binary not present in this environment');

  const temp = path.resolve(os.tmpdir());
  const directory = await fs.mkdtemp(path.join(temp, 'cibyp-rg-search-'));
  const service = new FileSearchService();
  t.after(async () => {
    service.dispose();
    await fs.rm(directory, { recursive: true, force: true });
  });

  await fs.mkdir(path.join(directory, 'src'));
  await fs.mkdir(path.join(directory, 'node_modules'));
  const codeFile = path.join(directory, 'src', 'hello.js');
  await fs.writeFile(codeFile, 'line 1\n中文前缀 targetValue 后缀\nline 3\nline 4\n', 'utf8');
  await fs.writeFile(path.join(directory, 'node_modules', 'ignored.js'), 'targetValue\n', 'utf8');
  await fs.writeFile(path.join(directory, 'src', 'skip.png'), 'targetValue\n', 'utf8');

  const [rgRes, nodeRes, rgFiles, lookaheadRes] = await Promise.all([
    service.searchInFiles([directory], 'targetValue', { contextLines: 1, include: '*.js' }),
    service.searchInFiles([directory], 'targetValue', {
      contextLines: 1,
      include: '*.js',
      engine: 'node',
    }),
    service.localSearch(directory, '*.js', { fileOnly: true }),
    // Lookahead is unsupported by Rust regex; must transparently fall back to Node worker.
    service.searchInFiles([directory], 'target(?=Value)', { isRegex: true, include: '*.js' }),
  ]);

  assert.equal(rgRes.ok, true);
  assert.equal(rgRes.engine, 'rg');
  assert.equal(rgRes.totalMatches, 1);
  assert.equal(rgRes.filesWithMatches, 1);
  assert.deepEqual(rgRes.matches, nodeRes.matches);
  assert.equal(rgRes.matches[0].matches[0].column, 6);
  assert.equal(rgRes.matches[0].matches[0].matchStart, 5);
  assert.equal(rgRes.matches[0].matches[0].matchEnd, 16);
  assert.deepEqual(rgRes.matches[0].matches[0].contextBefore, ['line 1']);
  assert.deepEqual(rgRes.matches[0].matches[0].contextAfter, ['line 3']);

  assert.equal(rgFiles.ok, true);
  assert.equal(rgFiles.engine, 'rg');
  assert.deepEqual(rgFiles.results, [codeFile]);

  assert.equal(lookaheadRes.ok, true);
  assert.equal(lookaheadRes.totalMatches, 1);
  assert.equal(lookaheadRes.matches[0].file, codeFile);
});
