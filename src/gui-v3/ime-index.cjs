/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs');
const zlib = require('node:zlib');

function floorPage(pages, key) {
  let a = 0, b = pages.length;
  while (a < b) {
    const m = (a + b) >>> 1;
    if (pages[m][0] <= key) a = m + 1;
    else b = m;
  }
  return Math.max(0, a - 1);
}

function openDictionary(file, sourceSize) {
  const fd = fs.openSync(file, 'r');
  let closed = false;
  const cached = new Map();
  function close() {
    if (closed) return;
    closed = true;
    cached.clear();
    fs.closeSync(fd);
  }
  function read(pos, length) {
    if (!Number.isInteger(pos) || pos < 0 || !Number.isInteger(length) || length < 1 || length > 4 * 1024 * 1024)
      throw new Error('Invalid dictionary page');
    const out = Buffer.allocUnsafe(length);
    let at = 0;
    while (at < length) {
      const n = fs.readSync(fd, out, at, length - at, pos + at);
      if (n === 0) throw new Error('Truncated dictionary page');
      at += n;
    }
    return out;
  }

  try {
    const header = read(0,16);
    if (header.toString('ascii', 0, 8) !== 'CIBYPIME') throw new Error('Invalid IME index');
    const index = JSON.parse(read(header.readUInt32LE(8),header.readUInt32LE(12)).toString('utf8'));
    if (index.v !== 1 || (sourceSize && sourceSize !== index.sourceSize)) throw new Error('Outdated IME index');
    function load([, offset, length]) {
      let page = cached.get(offset);
      if (page) cached.delete(offset);
      else {
        const data = zlib.inflateRawSync(read(offset, length), {maxOutputLength:4*1024*1024});
        page = new Map(JSON.parse(data.toString('utf8')));
        if (cached.size >= 12) cached.delete(cached.keys().next().value);
      }
      cached.set(offset, page);
      return page;
    }
    function table(pages) {
      return new Proxy(Object.create(null), {
        get(_obj, key) {
          if (typeof key !== 'string' || !pages.length || key < pages[0][0]) return;
          return load(pages[floorPage(pages,key)]).get(key);
        },
      });
    }
    function prefixCodes(prefix, limit) {
      const pages = index.words;
      const out = [];
      for (let i = floorPage(pages, prefix); i < pages.length; i++) {
        for (const key of load(pages[i]).keys()) {
          if (key < prefix) continue;
          if (!key.startsWith(prefix)) return out;
          out.push(key);
          if (out.length >= limit) return out;
        }
      }
      return out;
    }
    return { syll: index.syll, chars: index.chars, words: table(index.words), abbr: table(index.abbr), prefixCodes, close };
  } catch (error) {
    close();
    throw error;
  }
}
module.exports = { openDictionary };
