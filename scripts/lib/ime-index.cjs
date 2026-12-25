/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// The full dictionary is expanded only at build time. Each sorted page is
// independently decompressible, including lookups across prefix boundaries.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const PAGE_ROWS = 256;

function buildIndex(dict, file, sourceSize) {
  const index = { v: 1, sourceSize, syll: dict.syll, chars: dict.chars };
  const temporary = file + '.' + process.pid + '.tmp';
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx');
    const header = Buffer.alloc(16);
    header.write('CIBYPIME');
    fs.writeFileSync(fd, header);
    let offset = header.length;
    for (const table of ['words', 'abbr']) {
      const keys = Object.keys(dict[table]).sort();
      const pages = (index[table] = []);
      for (let start = 0; start < keys.length; start += PAGE_ROWS) {
        const rows = keys.slice(start, start + PAGE_ROWS).map((key) => [key, dict[table][key]]);
        const bytes = zlib.deflateRawSync(JSON.stringify(rows), { level: 6 });
        pages.push([keys[start], offset, bytes.length]);
        fs.writeFileSync(fd, bytes);
        offset += bytes.length;
      }
    }
    const directory = Buffer.from(JSON.stringify(index));
    fs.writeFileSync(fd, directory);
    header.writeUInt32LE(offset, 8);
    header.writeUInt32LE(directory.length, 12);
    fs.writeSync(fd, header, 0, header.length, 0);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, file);
  } finally {
    if (fd != null) fs.closeSync(fd);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function prepareImeIndex(root = path.resolve(__dirname, '../..')) {
  const dir = path.join(root, 'assets', 'ime');
  const source = path.join(dir, 'ime-dict-zh.json.gz');
  if (!fs.existsSync(source)) return;
  const file = path.join(dir, 'ime-dict-zh.idx');
  const stat = fs.statSync(source);
  if (
    fs.existsSync(file) &&
    fs.statSync(file).mtimeMs >= Math.max(stat.mtimeMs, fs.statSync(__filename).mtimeMs)
  )
    return;
  const dict = JSON.parse(zlib.gunzipSync(fs.readFileSync(source)).toString('utf8'));
  buildIndex(dict, file, stat.size);
  console.log(
    '[IME] indexed',
    dict.codes.length,
    'pinyin keys and',
    Object.keys(dict.abbr).length,
    'abbreviations',
  );
}

module.exports = { buildIndex, prepareImeIndex };
if (require.main === module) prepareImeIndex();
