/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Transitional CommonJS redirect to the compiled TypeScript source.
const Module = require('node:module');
const target = require.resolve('../../build/backend/gui-v3/keyboard.cjs');
if (require.main === module) {
  module.exports = Module._load(target, null, true);
} else {
  module.exports = require(target);
}
