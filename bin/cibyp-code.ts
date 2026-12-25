#!/usr/bin/env node
/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
require('../tui/launcher')
  .launch('code', process.argv.slice(2))
  .catch((error: { message?: string }) => {
    console.error('[cibyp-code] Startup failed:', error.message);
    process.exitCode = 1;
  });
