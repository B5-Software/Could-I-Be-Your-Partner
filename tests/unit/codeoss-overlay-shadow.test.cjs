/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('CodeOSS hover overlay expands bounds for full drop shadow without exceeding IDE viewport seam', () => {
  const src = fs.readFileSync(
    path.resolve(__dirname, '../../src/renderer/core/codeoss.ts'),
    'utf8',
  );
  assert.match(
    src,
    /shadowPad\s*=\s*\{\s*left:\s*56,\s*top:\s*40,\s*right:\s*56,\s*bottom:\s*64\s*\}/,
  );
  assert.match(src, /Math\.max\(viewLeft,\s*Math\.floor\(rect\.left\s*-\s*shadowPad\.left\)\)/);
  assert.match(src, /Math\.min\(viewRight,\s*Math\.ceil\(rect\.right\s*\+\s*shadowPad\.right\)\)/);

  const overlaySrc = fs.readFileSync(
    path.resolve(__dirname, '../../src/main/services/codeoss-overlay.js'),
    'utf8',
  );
  assert.match(overlaySrc, /update\(snapshot,\s*clipBounds\s*=\s*null\)/);
  assert.match(overlaySrc, /clipLeft/);
  assert.match(overlaySrc, /clipRight/);
  assert.match(overlaySrc, /adjustedSnapshot/);
});

test('Entropy Observatory localization labels have complete zh/en/de key parity', () => {
  const labels = require('../../src/shared/entropy-observatory-labels.json');
  const zhKeys = Object.keys(labels.zh).sort();
  assert.ok(zhKeys.length >= 25);
  assert.deepEqual(Object.keys(labels.en).sort(), zhKeys);
  assert.deepEqual(Object.keys(labels.de).sort(), zhKeys);
  for (const lang of ['zh', 'en', 'de']) {
    for (const key of zhKeys) {
      assert.equal(typeof labels[lang][key], 'string');
      assert.ok(labels[lang][key].trim().length > 0, `Empty label: ${lang}.${key}`);
    }
  }
});
