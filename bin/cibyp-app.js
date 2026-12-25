#!/usr/bin/env node
/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
// Temporary Wave 0+ bridge: resolve migrated TypeScript modules from build/backend.
require('../scripts/ts-backend-resolve.cjs');

require('../src/main/core/app-launcher')
  .startApp(process.argv.slice(2))
  .catch((error) => {
    console.error('[cibyp] Startup failed:', error.message);
    process.exitCode = 1;
  });
