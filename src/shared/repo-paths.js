/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * CommonJS compatibility entry for unmigrated JS modules that require repo-paths.
 * The single source of truth lives in repo-paths.ts and compiles to build/backend.
 */

'use strict';

module.exports = require('../../build/backend/shared/repo-paths.js');
