/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const iconv = require('iconv-lite');
const { replace } = require('../../src/shared/text-edit');
const { loadAgentCore } = require('../../src/agent');
const { createHeadlessHost } = require('../../src/agent/host');
const encoding = require('../../src/main/file-encoding');
const { VmFs } = require('../../src/main/vm/vm-fs');

test('literal replacements respect each matched EOL, raw offsets and dollar signs', () => {
  const input = 'unchanged\r\n🥝a\r\nb\nnext\r🥝a\nb\rend';
  const output = replace(input, '🥝a\nb', '$1\n$&', true);
  assert.equal(output.count, 2);
  assert.equal(output.content, 'unchanged\r\n$1\r\n$&\nnext\r$1\n$&\rend');
  assert.equal(replace('a\rb\r', 'a\r\nb', 'x\ny').content, 'x\ry\r');
  assert.equal(replace('a\nb', 'a\r\nb', 'x\r\ny').content, 'x\ny');
  assert.equal(replace('x', 'x', '', false).content, '');
  assert.equal(replace('x', '', 'y', true).ok, false);
});

test('fallback rebases one whole block, preserves relative tabs and refuses guesses', () => {
  const file = 'start\r\n\t"one"\r\n\t"two"\r\nend';
  const edit = replace(file, '  "one"\n  "two"\n', '  "zero"\n  "one"\n  "two"\n');
  assert.equal(edit.adjustedIndent, true);
  assert.equal(edit.content, 'start\r\n\t"zero"\r\n\t"one"\r\n\t"two"\r\nend');
  assert.equal(replace('  a\n  \tb', 'a\n\tb', 'x\n\ty').content, '  x\n  \ty');
  assert.equal(replace('  a\n    b', 'a\nb', 'x').ok, false);
  assert.equal(replace('  a  z\n  b', 'a z\nb', 'x').ok, false);
  assert.equal(replace('a\r\nb\na\nb', 'a\nb', 'x').ok, false);
  assert.equal(replace('  a\n  b\n\ta\n\tb', 'a\nb', 'x', true).ok, false);
});

test('editFile, the edit alias, Minimal and multiEditFile round trip real files without partial writes', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-edit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'sample.txt');
  const handlers = new Map();
  require('../../src/main/ipc/files')({
    ...encoding,
    fs,
    path,
    ipcMain: { handle: (key, fn) => handlers.set(key, fn) },
  });
  const api = {
    readFile: (...args) => handlers.get('fs:readFile')(null, ...args),
    writeFile: (...args) => handlers.get('fs:writeFile')(null, ...args),
  };
  const { Agent } = loadAgentCore();
  const agent = new Agent({ host: createHeadlessHost({ api }) });
  agent.settings = {};
  for (const codec of ['utf-8', 'utf-16le', 'utf-16be']) {
    const bytes = (text) => iconv.encode(text, codec, { addBOM: true });
    fs.writeFileSync(file, bytes('保持\n\tfirst\r\n\tlast\r\nend'));
    const result = await agent.executeTool('editFile', {
      path: file,
      old_string: 'first\nlast',
      new_string: 'first\nmiddle\nlast',
    });
    assert.equal(result.ok, true, result.error);
    const expected = bytes('保持\n\tfirst\r\n\tmiddle\r\n\tlast\r\nend');
    assert.deepEqual(fs.readFileSync(file), expected);
    const failed = await agent.executeTool('multiEditFile', {
      path: file,
      edits: [
        { old_string: 'middle', new_string: 'changed' },
        { old_string: 'missing', new_string: 'never written' },
      ],
    });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /2/);
    assert.deepEqual(fs.readFileSync(file), expected);
    const updated = await agent.executeTool('multiEditFile', {
      path: file,
      edits: [
        { old_string: 'middle\n\tlast', new_string: 'next\n\tlast' },
        { old_string: 'next', new_string: '$&' },
      ],
    });
    assert.equal(updated.ok, true, updated.error);
    assert.deepEqual(fs.readFileSync(file), bytes('保持\n\tfirst\r\n\t$&\r\n\tlast\r\nend'));
  }
  fs.writeFileSync(file, 'a\r\nb\r\nc');
  const alias = await agent.executeTool('edit', {
    filePath: file,
    oldString: 'a\nb',
    newString: 'x\ny',
  });
  assert.equal(alias.ok, true, alias.error);
  agent.minimalMode = true;
  const minimal = await agent.executeTool('str_replace_editor', {
    path: file,
    command: 'str_replace',
    old_str: 'x\ny',
    new_str: 'z\nw',
  });
  assert.equal(minimal.ok, true, minimal.error);
  assert.equal(fs.readFileSync(file, 'utf8'), 'z\r\nw\r\nc');
});

test('VM edits preserve a mixed-EOL file with a signature, and explicit conversion still works', async () => {
  const vm = Object.create(VmFs.prototype);
  vm.readBuffer = async () => Buffer.from('\uFEFFa\rb\r\nc\nz');
  const read = await vm.readFile('sample');
  const edit = replace(read.content, 'b\nc', 'bb\ncc');
  const out = await vm._encodeForWrite('sample', edit.content, {
    ...read,
    preserveLineEndings: true,
  });
  assert.equal(out.buf.toString(), '\uFEFFa\rbb\r\ncc\nz');
  const converted = await vm._encodeForWrite('sample', edit.content, { ...read, eol: 'cr' });
  assert.equal(converted.buf.toString(), '\uFEFFa\rbb\rcc\rz');
});
