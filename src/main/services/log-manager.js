/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: _t } = require('../../shared/i18n.cjs');

const fs = require('node:fs');
const path = require('node:path');
const appLog = require('../app-log');

function createLogManager({
  getSettings,
  saveSettings,
  chooseDirectory,
  saveFileDialog,
  openPath,
} = {}) {
  async function request(action, input = {}) {
    switch (action) {
      case 'status': {
        const status = appLog.getStatus();
        return {
          ok: true,
          ...status,
          canChooseDir: typeof chooseDirectory === 'function',
          canOpenDir: typeof openPath === 'function',
          canNativeSave: typeof saveFileDialog === 'function',
        };
      }
      case 'configure': {
        const patch = input && typeof input === 'object' ? input : {};
        const nextConfig = appLog.normalizeLoggingConfig({
          ...appLog.getConfig(),
          ...patch,
        });
        if (nextConfig.dir) {
          if (!path.isAbsolute(nextConfig.dir)) {
            throw new Error(_t('main.service.log.mustBeAbs'));
          }
          fs.mkdirSync(nextConfig.dir, { recursive: true });
        }
        if (typeof saveSettings === 'function') {
          await saveSettings({ logging: nextConfig });
        }
        const status = appLog.configure(nextConfig);
        return {
          ok: true,
          ...status,
          canChooseDir: typeof chooseDirectory === 'function',
          canOpenDir: typeof openPath === 'function',
          canNativeSave: typeof saveFileDialog === 'function',
        };
      }
      case 'tail': {
        const result = appLog.readTail({
          file: input.file || '',
          lines: input.lines || 250,
          level: input.level || 'all',
          search: input.search || '',
        });
        return { ok: true, ...result };
      }
      case 'clear': {
        const res = appLog.clearLogs({ keepActive: true });
        return { ok: true, ...res, status: appLog.getStatus() };
      }
      case 'export': {
        const payload = appLog.buildExportPayload({ file: input.file || '' });
        if (input.mode !== 'download' && typeof saveFileDialog === 'function') {
          const picked = await saveFileDialog({
            defaultName: payload.filename,
            content: payload.content,
          });
          if (picked?.canceled) return { ok: true, canceled: true };
          return {
            ok: true,
            savedPath: picked.filePath,
            filename: payload.filename,
            size: Buffer.byteLength(payload.content),
          };
        }
        return {
          ok: true,
          filename: payload.filename,
          content: payload.content,
          size: Buffer.byteLength(payload.content),
        };
      }
      case 'openDir': {
        const dir = appLog.getLogDir();
        if (!dir || typeof openPath !== 'function') {
          return { ok: false, error: _t('main.service.log.noOpenDir') };
        }
        await openPath(dir);
        return { ok: true, dir };
      }
      case 'chooseDir': {
        if (typeof chooseDirectory !== 'function') {
          return { ok: false, error: _t('main.service.log.noNativePicker') };
        }
        const picked = await chooseDirectory({ defaultPath: appLog.getLogDir() });
        if (!picked || picked.canceled || !picked.path) return { ok: true, canceled: true };
        return { ok: true, path: picked.path };
      }
      case 'write': {
        const settings = typeof getSettings === 'function' ? await getSettings() : null;
        if (settings?.logging?.captureRenderer === false) return { ok: true, skipped: true };
        return appLog.appendClientLog(input);
      }
      default:
        throw new Error('UNKNOWN_LOGS_ACTION: ' + String(action));
    }
  }

  return { request };
}

module.exports = { createLogManager };
