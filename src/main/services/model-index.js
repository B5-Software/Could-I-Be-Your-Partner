/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// models.dev is several megabytes of mostly unused model descriptions. Keep
// its original JSON as the source of truth. The optional, disposable index
// lets the owner answer a request by decoding only one bucket of model IDs.
const { deflateRawSync, inflateRawSync, crc32 } = require('node:zlib');
const { indexCatalog } = require('./model-catalog');
const { compile } = require('./model-pricing');
const VERSION = 1;
const BUCKETS = 128;
const PAGE_CACHE = 4;

function bucket(id) {
  let hash = 0;
  for (let i = 0; i < id.length; i++) hash = Math.imul(hash, 31) + id.charCodeAt(i);
  return hash & (BUCKETS - 1);
}

function decode(bytes, source) {
  if (bytes.length < 8 || crc32(bytes.subarray(8)) !== bytes.readUInt32LE()) return null;
  const offset = 8 + bytes.readUInt32LE(4);
  if (offset > bytes.length) return null;
  const { version, size, mtimeMs, fetchedAt, hosts, channels, pages } =
    JSON.parse(inflateRawSync(bytes.subarray(8, offset)));
  if (version !== VERSION || size !== source.size || mtimeMs !== source.mtimeMs ||
      !fetchedAt || pages.length !== BUCKETS) return null;

  const recent = new Map();
  function find(id) {
    if (typeof id !== 'string') return;
    const key = bucket(id);
    let page = recent.get(key);
    if (!page) {
      const [start, length] = pages[key];
      const chunk = bytes.subarray(offset + start, offset + start + length);
      page = new Map(JSON.parse(inflateRawSync(chunk)));
      if (recent.size >= PAGE_CACHE) recent.delete(recent.keys().next().value);
      recent.set(key, page);
    }
    return page.get(id);
  }
  const capabilities = {
    get(id) {
      const row = find(id);
      if (row) return { reasoning: undefined, ...row[0] };
    },
  };
  const prices = {
    get(key) {
      const price = id => find(id)?.[1].find(pair => pair[0] === key);
      return { has: id => !!price(id), get: id => price(id)?.[1] };
    },
  };
  return { fetchedAt, catalog: { ...channels, capabilities }, pricing: { hosts: new Map(hosts), prices } };
}

function open(fs, file) {
  try {
    return decode(fs.readFileSync(file + '.idx'), fs.statSync(file));
  } catch {
    return null;
  }
}

function encode(catalog, pricing, source, fetchedAt) {
  const { capabilities, ...channels } = catalog;
  const entries = new Map();
  for (const [id, meta] of capabilities) entries.set(id, [meta, []]);
  for (const [key, table] of pricing.prices) {
    for (const [id, cost] of table) entries.get(id)[1].push([key, cost]);
  }
  const parts = Array.from({ length: BUCKETS }, () => []);
  for (const row of entries) parts[bucket(row[0])].push(row);
  let offset = 0;
  const pages = [];
  const buffers = parts.map(rows => {
    const page = deflateRawSync(JSON.stringify(rows), { level: 3 });
    pages.push([offset, page.length]);
    offset += page.length;
    return page;
  });
  const header = deflateRawSync(JSON.stringify({
    version: VERSION, mtimeMs: source.mtimeMs, size: source.size, fetchedAt,
    channels, hosts: [...pricing.hosts], pages,
  }));
  const bytes = Buffer.concat([Buffer.alloc(8), header, ...buffers]);
  bytes.writeUInt32LE(header.length, 4);
  bytes.writeUInt32LE(crc32(bytes.subarray(8)), 0);
  return bytes;
}

function writeAtomic(fs, file, data) {
  const temp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  try {
    fs.writeFileSync(temp, data, { flag: 'wx' });
    fs.renameSync(temp, file);
  } catch (err) {
    if (err.code !== 'EEXIST') {
      try { fs.unlinkSync(temp); } catch { /* best effort */ }
    }
    throw err;
  }
}

function build(fs, file, data, fetchedAt, persist = false) {
  const catalog = indexCatalog(data);
  const pricing = compile(data);
  try {
    if (persist) writeAtomic(fs, file, JSON.stringify({ fetchedAt, data }));
    if (catalog.capabilities.size >= 128) {
      const source = fs.statSync(file);
      const bytes = encode(catalog, pricing, source, fetchedAt);
      const compact = decode(bytes, source);
      if (compact) {
        try { writeAtomic(fs, file + '.idx', bytes); } catch { /* read-only cache */ }
        return compact;
      }
    }
  } catch {
    // Read-only profiles, stripped-down runtimes and failed writes must not
    // prevent fresh prices or model limits from being used in this process.
  }
  return { fetchedAt, catalog, pricing };
}
module.exports = { open, build };
