/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const appLog = require('../app-log');
const dataDirConfig = require('../core/data-dir-config');

async function statPathSize(targetPath, skipNames = null) {
  const result = { bytes: 0, files: 0, exists: false };
  let st;
  try {
    st = await fsp.lstat(targetPath);
  } catch {
    return result;
  }
  result.exists = true;
  if (st.isSymbolicLink()) return result;
  if (st.isFile()) {
    result.bytes = st.size;
    result.files = 1;
    return result;
  }
  if (!st.isDirectory()) return result;

  const stack = [targetPath];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (skipNames && skipNames.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      try {
        const itemStat = await fsp.lstat(full);
        if (itemStat.isSymbolicLink()) continue;
        if (itemStat.isDirectory()) {
          stack.push(full);
        } else if (itemStat.isFile()) {
          result.bytes += itemStat.size;
          result.files += 1;
        }
      } catch {
        /* ignore */
      }
    }
  }
  return result;
}

async function getFreeSpace(dirPath) {
  let probe = path.resolve(dirPath);
  while (probe && !fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    const info = await fsp.statfs(probe);
    return {
      freeBytes: Number(info.bavail) * Number(info.bsize),
      totalBytes: Number(info.blocks) * Number(info.bsize),
    };
  } catch {
    return { freeBytes: null, totalBytes: null };
  }
}

async function removeEntrySafe(targetPath, preserveNames = null) {
  let removedFiles = 0;
  let freedBytes = 0;
  let skipped = 0;
  let st;
  try {
    st = await fsp.lstat(targetPath);
  } catch {
    return { removedFiles, freedBytes, skipped };
  }
  if (st.isSymbolicLink()) return { removedFiles, freedBytes, skipped };

  if (st.isFile()) {
    if (preserveNames && preserveNames.has(path.basename(targetPath)))
      return { removedFiles, freedBytes, skipped };
    try {
      await fsp.unlink(targetPath);
      return { removedFiles: 1, freedBytes: st.size, skipped: 0 };
    } catch {
      return { removedFiles: 0, freedBytes: 0, skipped: 1 };
    }
  }
  if (!st.isDirectory()) return { removedFiles, freedBytes, skipped };

  let entries = [];
  try {
    entries = await fsp.readdir(targetPath, { withFileTypes: true });
  } catch {
    return { removedFiles, freedBytes, skipped: 1 };
  }
  for (const entry of entries) {
    if (preserveNames && preserveNames.has(entry.name)) continue;
    if (entry.name.endsWith('.lock') || entry.name === 'LOCK') {
      skipped += 1;
      continue;
    }
    const full = path.join(targetPath, entry.name);
    const sub = await removeEntrySafe(full, preserveNames);
    removedFiles += sub.removedFiles;
    freedBytes += sub.freedBytes;
    skipped += sub.skipped;
    if (entry.isDirectory()) {
      try {
        const rem = await fsp.readdir(full);
        if (rem.length === 0) await fsp.rmdir(full);
      } catch {
        /* ignore */
      }
    }
  }
  return { removedFiles, freedBytes, skipped };
}

function createAppDataManager({
  userDataDir,
  defaultUserDataDir,
  workspacesBaseDir,
  getSettings,
  isBusy,
  reserveTradingRestart,
  chooseDirectory,
  openPath,
  relaunchApp,
} = {}) {
  const rootDir = path.resolve(userDataDir);
  const defaultDir = path.resolve(defaultUserDataDir || rootDir);

  async function buildCategories() {
    const settings = (typeof getSettings === 'function' ? await getSettings() : {}) || {};
    const effectiveLogDir = appLog.getLogDir() || path.join(rootDir, 'logs');
    const voiceDir = settings.resources?.voiceModelDir
      ? path.resolve(settings.resources.voiceModelDir)
      : path.join(rootDir, 'voice-models');
    const vmDir = settings.runtime?.vm?.assetsDir
      ? path.resolve(settings.runtime.vm.assetsDir)
      : path.join(rootDir, 'vm');
    const workspaceDir = settings.runtime?.vm?.workspaceRoot
      ? path.resolve(settings.runtime.vm.workspaceRoot)
      : workspacesBaseDir
        ? path.resolve(workspacesBaseDir)
        : path.join(rootDir, 'workspaces');

    const definitions = [
      {
        id: 'logs',
        color: '#3b82f6',
        safety: 'safe',
        cleanable: true,
        paths: [
          effectiveLogDir,
          path.join(rootDir, 'Crashpad'),
          path.join(rootDir, 'data', 'crash'),
        ],
        openTarget: effectiveLogDir,
      },
      {
        id: 'caches',
        color: '#06b6d4',
        safety: 'safe',
        cleanable: true,
        paths: [
          path.join(rootDir, 'Cache'),
          path.join(rootDir, 'Code Cache'),
          path.join(rootDir, 'GPUCache'),
          path.join(rootDir, 'DawnCache'),
          path.join(rootDir, 'cibyp-cache'),
          path.join(rootDir, 'updates'),
          path.join(rootDir, 'ocr-data'),
          path.join(rootDir, 'aria2'),
          path.join(rootDir, 'data', 'models-dev.json'),
          path.join(rootDir, 'data', 'ds-output'),
          path.join(rootDir, 'data', 'history-v1-backup'),
          path.join(rootDir, 'data', 'settings.json.bak-avatars'),
        ],
        openTarget: path.join(rootDir, 'updates'),
      },
      {
        id: 'attachments',
        color: '#8b5cf6',
        safety: 'caution',
        cleanable: true,
        paths: [
          path.join(rootDir, 'uploads'),
          path.join(rootDir, 'images'),
          path.join(rootDir, 'avatars'),
        ],
        cleanPaths: [path.join(rootDir, 'uploads'), path.join(rootDir, 'images')],
        openTarget: path.join(rootDir, 'images'),
      },
      {
        id: 'history',
        color: '#ec4899',
        safety: 'caution',
        cleanable: true,
        paths: [
          path.join(rootDir, 'data', 'history'),
          path.join(rootDir, 'data', 'history-index.json'),
          path.join(rootDir, 'data', 'babe-history'),
          path.join(rootDir, 'data', 'babe-history-index.json'),
          path.join(rootDir, 'data', 'code-history'),
          path.join(rootDir, 'data', 'memory.json'),
          path.join(rootDir, 'data', 'automatic-memory.json'),
          path.join(rootDir, 'data', 'knowledge.json'),
          path.join(rootDir, 'data', 'todos.json'),
          path.join(rootDir, 'data', 'babe-relationship.json'),
          path.join(rootDir, 'data', 'automations.json'),
          path.join(rootDir, 'data', 'presented-artifacts.jsonl'),
          path.join(rootDir, 'skills'),
          path.join(rootDir, 'recovery'),
          path.join(rootDir, 'superagent'),
        ],
        cleanPaths: [
          path.join(rootDir, 'data', 'history'),
          path.join(rootDir, 'data', 'babe-history'),
          path.join(rootDir, 'data', 'code-history'),
          path.join(rootDir, 'recovery'),
        ],
        openTarget: path.join(rootDir, 'data', 'history'),
      },
      {
        id: 'browser',
        color: '#f59e0b',
        safety: 'caution',
        cleanable: true,
        paths: [
          path.join(rootDir, 'playwright-profile'),
          path.join(rootDir, 'playwright-profile-clone'),
        ],
        openTarget: path.join(rootDir, 'playwright-profile'),
      },
      {
        id: 'codeoss',
        color: '#10b981',
        safety: 'caution',
        cleanable: true,
        paths: [path.join(rootDir, 'data', 'codeoss'), path.join(rootDir, 'data', 'codeoss-web')],
        openTarget: path.join(rootDir, 'data', 'codeoss'),
      },
      {
        id: 'plugins',
        color: '#6366f1',
        safety: 'caution',
        cleanable: true,
        paths: [
          path.join(rootDir, 'data', 'plugins'),
          path.join(rootDir, 'data', 'plugins.json'),
          path.join(rootDir, 'data', 'plugin-home'),
          path.join(rootDir, 'data', 'plugin-storage'),
          path.join(rootDir, 'data', 'plugin-session-journals'),
        ],
        cleanPaths: [
          path.join(rootDir, 'data', 'plugin-session-journals'),
          path.join(rootDir, 'data', 'plugin-home'),
        ],
        openTarget: path.join(rootDir, 'data', 'plugins'),
      },
      {
        id: 'voice',
        color: '#14b8a6',
        safety: 'caution',
        cleanable: true,
        preserveNames: new Set(['keywords.txt']),
        paths: [voiceDir],
        openTarget: voiceDir,
      },
      {
        id: 'vm',
        color: '#f97316',
        safety: 'caution',
        cleanable: false,
        paths: [vmDir],
        openTarget: vmDir,
      },
      {
        id: 'workspaces',
        color: '#84cc16',
        safety: 'protected',
        cleanable: false,
        paths: [workspaceDir],
        openTarget: workspaceDir,
      },
      {
        id: 'protected',
        color: '#ef4444',
        safety: 'protected',
        cleanable: false,
        paths: [
          path.join(rootDir, 'wallet'),
          path.join(rootDir, 'quant'),
          path.join(rootDir, 'data', 'settings.json'),
          path.join(rootDir, 'data', 'chatgpt-accounts.vault'),
          path.join(rootDir, 'data', 'claude-accounts'),
          path.join(rootDir, 'remote-tor', 'onion'),
          path.join(rootDir, 'remote'),
        ],
        openTarget: rootDir,
      },
    ];

    return { definitions, workspaceDir };
  }

  async function inspect() {
    const { definitions, workspaceDir } = await buildCategories();
    const categories = [];
    let insideAccountedBytes = 0;
    let insideAccountedFiles = 0;
    let externalTotalBytes = 0;

    for (const def of definitions) {
      let bytes = 0;
      let files = 0;
      let anyInside = false;
      let anyExternal = false;
      const seenPaths = new Set();
      for (const p of def.paths) {
        const resolved = path.resolve(p);
        if (seenPaths.has(resolved)) continue;
        seenPaths.add(resolved);
        const inside = dataDirConfig.isSameOrInside(rootDir, resolved);
        if (inside) anyInside = true;
        else anyExternal = true;
        const st = await statPathSize(resolved);
        bytes += st.bytes;
        files += st.files;
        if (inside) {
          insideAccountedBytes += st.bytes;
          insideAccountedFiles += st.files;
        } else {
          externalTotalBytes += st.bytes;
        }
      }
      categories.push({
        id: def.id,
        color: def.color,
        safety: def.safety,
        cleanable: def.cleanable,
        bytes,
        files,
        external: anyExternal && !anyInside,
        openTarget: def.openTarget,
      });
    }

    const totalRoot = await statPathSize(rootDir);
    const otherBytes = Math.max(0, totalRoot.bytes - insideAccountedBytes);
    const otherFiles = Math.max(0, totalRoot.files - insideAccountedFiles);
    categories.push({
      id: 'other',
      color: '#64748b',
      safety: 'protected',
      cleanable: false,
      bytes: otherBytes,
      files: otherFiles,
      external: false,
      openTarget: rootDir,
    });

    const totalAgentBytes = totalRoot.bytes + externalTotalBytes;
    const disk = await getFreeSpace(rootDir);
    const cfg = dataDirConfig.readDataDirConfig(defaultDir);
    const envOverride = Boolean(process.env.CIBYP_USER_DATA);
    const isCustomLocation = !envOverride && Boolean(cfg.userDataDir);

    return {
      ok: true,
      userDataDir: rootDir,
      defaultUserDataDir: defaultDir,
      workspacesDir: workspaceDir,
      envOverride,
      isCustomLocation,
      pendingMigration: cfg.pendingMigration || null,
      lastMigration: cfg.lastMigration || null,
      userDataBytes: totalRoot.bytes,
      totalAgentBytes,
      diskFreeBytes: disk.freeBytes,
      diskTotalBytes: disk.totalBytes,
      canOpenDir: typeof openPath === 'function',
      canChooseDir: typeof chooseDirectory === 'function',
      canRelaunch: typeof relaunchApp === 'function',
      categories,
    };
  }

  async function clean({ categories: requested = [], confirmCaution = false } = {}) {
    if (!Array.isArray(requested) || requested.length === 0) {
      throw new Error('请选择要清理的类别');
    }
    const { definitions } = await buildCategories();
    const byId = new Map(definitions.map((d) => [d.id, d]));

    let totalFreed = 0;
    let totalRemoved = 0;
    let totalSkipped = 0;
    const cleaned = [];

    for (const id of requested) {
      const def = byId.get(String(id));
      if (!def || !def.cleanable || def.safety === 'protected') {
        throw new Error(`类别 "${id}" 受保护，不可通过一键清理删除`);
      }
      if (def.safety === 'caution' && !confirmCaution) {
        throw new Error(`类别 "${id}" 需要显式确认后才能清理`);
      }
    }

    for (const id of requested) {
      const def = byId.get(String(id));
      if (id === 'logs') {
        const logRes = appLog.clearLogs({ keepActive: true });
        totalFreed += logRes.freedBytes;
        totalRemoved += logRes.removedFiles;
        for (const p of [path.join(rootDir, 'Crashpad'), path.join(rootDir, 'data', 'crash')]) {
          const r = await removeEntrySafe(p);
          totalFreed += r.freedBytes;
          totalRemoved += r.removedFiles;
          totalSkipped += r.skipped;
        }
        cleaned.push(id);
        continue;
      }
      const targets = def.cleanPaths || def.paths;
      for (const target of targets) {
        const r = await removeEntrySafe(target, def.preserveNames || null);
        totalFreed += r.freedBytes;
        totalRemoved += r.removedFiles;
        totalSkipped += r.skipped;
      }
      cleaned.push(id);
    }

    return {
      ok: true,
      cleaned,
      freedBytes: totalFreed,
      removedFiles: totalRemoved,
      skipped: totalSkipped,
      snapshot: await inspect(),
    };
  }

  async function prepareMove({ targetDir, removeSource = false, restartNow = false } = {}) {
    if (process.env.CIBYP_USER_DATA) {
      throw new Error('当前通过环境变量 CIBYP_USER_DATA 指定数据目录，无法在应用内移动');
    }
    if (typeof isBusy === 'function' && isBusy()) {
      throw new Error('当前有活跃的 Agent 会话正在运行，请停止后再移动数据目录');
    }

    const check = dataDirConfig.validateMoveTarget({ fromDir: rootDir, targetDir });
    if (!check.ok) throw new Error(check.error);

    const sourceSize = await statPathSize(rootDir);
    const targetDisk = await getFreeSpace(check.to);
    const requiredBytes = Math.ceil(sourceSize.bytes * 1.15);
    if (targetDisk.freeBytes !== null && targetDisk.freeBytes < requiredBytes) {
      throw new Error('目标磁盘剩余空间不足（至少需要源数据大小的 1.15 倍）');
    }

    let releaseReservation;
    if (typeof reserveTradingRestart === 'function') {
      releaseReservation = reserveTradingRestart();
    }

    try {
      const staged = dataDirConfig.stageMigration({
        defaultDir,
        fromDir: rootDir,
        targetDir: check.to,
        removeSource: Boolean(removeSource),
      });
      if (!staged.ok) throw new Error(staged.error);

      const willRestart = Boolean(restartNow && typeof relaunchApp === 'function');
      if (willRestart) {
        setTimeout(() => {
          try {
            relaunchApp();
          } catch {
            /* ignore */
          }
        }, 250);
      } else {
        releaseReservation?.();
      }
      return {
        ok: true,
        pendingMigration: staged.pendingMigration,
        restarting: willRestart,
      };
    } catch (err) {
      releaseReservation?.();
      throw err;
    }
  }

  async function request(action, input = {}) {
    switch (action) {
      case 'inspect':
        return inspect();
      case 'clean':
        return clean(input);
      case 'openDir': {
        if (typeof openPath !== 'function') {
          return { ok: false, error: '当前环境不支持打开本地目录' };
        }
        const { definitions } = await buildCategories();
        const def = input.category ? definitions.find((d) => d.id === input.category) : null;
        const target = def?.openTarget && fs.existsSync(def.openTarget) ? def.openTarget : rootDir;
        await openPath(target);
        return { ok: true, dir: target };
      }
      case 'chooseMoveTarget': {
        if (typeof chooseDirectory !== 'function') {
          return { ok: false, error: '当前环境不支持原生目录选择，请手动输入路径' };
        }
        const picked = await chooseDirectory({ defaultPath: path.dirname(rootDir) });
        if (!picked || picked.canceled || !picked.path) return { ok: true, canceled: true };
        const check = dataDirConfig.validateMoveTarget({
          fromDir: rootDir,
          targetDir: picked.path,
        });
        const disk = await getFreeSpace(picked.path);
        return {
          ok: true,
          path: picked.path,
          valid: check.ok,
          error: check.ok ? null : check.error,
          freeBytes: disk.freeBytes,
        };
      }
      case 'prepareMove':
        return prepareMove(input);
      case 'resetLocation':
        return prepareMove({
          targetDir: defaultDir,
          removeSource: Boolean(input.removeSource),
          restartNow: Boolean(input.restartNow),
        });
      case 'cancelPendingMove':
        dataDirConfig.cancelPendingMigration(defaultDir);
        return { ok: true, snapshot: await inspect() };
      default:
        throw new Error('UNKNOWN_APPDATA_ACTION: ' + String(action));
    }
  }

  return { request, inspect };
}

module.exports = { createAppDataManager, statPathSize };
