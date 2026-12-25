#!/usr/bin/env node
/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
require('../main/core/app-launcher')
  .startApp(process.argv.slice(2))
  .catch((error: { message?: string }) => {
    console.error('[cibyp] Startup failed:', error.message);
    process.exitCode = 1;
  });
