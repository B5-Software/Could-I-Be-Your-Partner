#!/usr/bin/env node
/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

require('../src/main/core/app-launcher')
  .startApp(process.argv.slice(2))
  .catch((error) => {
    console.error('[cibyp] Startup failed:', error.message);
    process.exitCode = 1;
  });
