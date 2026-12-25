/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

/**
 * Launch Electron integration tests with the backend TypeScript resolution
 * bridge enabled in the main process (NODE_OPTIONS --require). This keeps
 * tests that require legacy src/**\/*.js paths working after those modules are
 * migrated to TypeScript.
 */

const path = require('node:path');
const { spawnSync } = require('node:child_process');

const hook = path.resolve(__dirname, 'ts-backend-resolve.cjs');
const electron = require('electron');
const existing = process.env.NODE_OPTIONS || '';
const hookArg = hook.split(path.sep).join('/');
const requireFlag = `--require=${hookArg.includes(' ') ? `"${hookArg}"` : hookArg}`;
const env = {
  ...process.env,
  NODE_OPTIONS: existing ? `${existing} ${requireFlag}` : requireFlag,
};
const result = spawnSync(electron, process.argv.slice(2), {
  stdio: 'inherit',
  env,
  windowsHide: false,
});
if (result.error) {
  console.error('[electron-test]', result.error.message);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
