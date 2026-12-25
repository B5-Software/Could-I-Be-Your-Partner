/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t: _t } = require('../../shared/i18n.cjs');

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
  getWorkspacesBaseDir,
  defaultWorkspacesBaseDir,
  getSettings,
  saveSettings,
  onWorkspacesRelocated,
  isBusy,
  reserveTradingRestart,
  chooseDirectory,
  openPath,
  relaunchApp,
} = {}) {
  const rootDir = path.resolve(userDataDir);
  const defaultDir = path.resolve(defaultUserDataDir || rootDir);

  function sameDirPath(a, b) {
    const ra = path.resolve(a);
    const rb = path.resolve(b);
    return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
  }

  function rewriteAbsPrefix(value, fromDir, toDir) {
    if (typeof value !== 'string' || !value || !path.isAbsolute(value)) return value;
    return dataDirConfig.replacePathPrefix(value, fromDir, toDir);
  }

  function resolveWorkspaceDirs(settings = {}) {
    const defaultWsDir = path.resolve(
      defaultWorkspacesBaseDir || workspacesBaseDir || path.join(rootDir, 'workspaces'),
    );
    const fromSetting =
      (typeof settings.workspace?.baseDir === 'string' && settings.workspace.baseDir.trim()) ||
      (typeof settings.runtime?.vm?.workspaceRoot === 'string' &&
        settings.runtime.vm.workspaceRoot.trim()) ||
      '';
    const currentWsDir = fromSetting
      ? path.resolve(fromSetting)
      : typeof getWorkspacesBaseDir === 'function'
        ? path.resolve(getWorkspacesBaseDir())
        : defaultWsDir;
    return {
      currentWsDir,
      defaultWsDir,
      isCustomWorkspaces: !sameDirPath(currentWsDir, defaultWsDir),
    };
  }

  async function copyTreeAsync(
    srcDir,
    dstDir,
    stats = { bytes: 0, files: 0, dirs: 0, errors: [] },
  ) {
    await fsp.mkdir(dstDir, { recursive: true });
    let entries = [];
    try {
      entries = await fsp.readdir(srcDir, { withFileTypes: true });
    } catch (err) {
      stats.errors.push(`${srcDir}: ${err.message}`);
      return stats;
    }
    for (const entry of entries) {
      const src = path.join(srcDir, entry.name);
      const dst = path.join(dstDir, entry.name);
      let st;
      try {
        st = await fsp.lstat(src);
      } catch (err) {
        stats.errors.push(`${src}: ${err.message}`);
        continue;
      }
      if (st.isSymbolicLink()) continue; // never propagate symlinks
      if (st.isDirectory()) {
        stats.dirs += 1;
        await copyTreeAsync(src, dst, stats);
      } else if (st.isFile()) {
        try {
          await fsp.copyFile(src, dst);
          stats.files += 1;
          stats.bytes += st.size;
        } catch (err) {
          stats.errors.push(`${src}: ${err.message}`);
        }
      }
    }
    return stats;
  }

  async function rewriteWorkspaceReferences(fromDir, toDir) {
    // 1. History & index JSON files under rootDir/data
    const dataSub = path.join(rootDir, 'data');
    const wsFields = ['workspacePath', 'hostWorkspacePath', 'codeWorkspacePath', 'workspace'];
    const rewriteRecord = (obj) => {
      if (!obj || typeof obj !== 'object') return false;
      let changed = false;
      for (const field of wsFields) {
        if (typeof obj[field] === 'string') {
          const next = rewriteAbsPrefix(obj[field], fromDir, toDir);
          if (next !== obj[field]) {
            obj[field] = next;
            changed = true;
          }
        }
      }
      return changed;
    };

    for (const dirName of ['history', 'babe-history', 'code-history']) {
      const sub = path.join(dataSub, dirName);
      let entries;
      try {
        entries = await fsp.readdir(sub, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
        const full = path.join(sub, entry.name);
        try {
          const parsed = JSON.parse(await fsp.readFile(full, 'utf8'));
          if (rewriteRecord(parsed)) {
            await fsp.writeFile(full, JSON.stringify(parsed, null, 2), 'utf8');
          }
        } catch {
          /* ignore */
        }
      }
    }

    for (const idxName of ['history-index.json', 'babe-history-index.json']) {
      const idxFile = path.join(dataSub, idxName);
      try {
        const parsed = JSON.parse(await fsp.readFile(idxFile, 'utf8'));
        let changed = false;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (rewriteRecord(item)) changed = true;
          }
        } else if (parsed && typeof parsed === 'object') {
          for (const val of Object.values(parsed)) {
            if (rewriteRecord(val)) changed = true;
          }
        }
        if (changed) {
          await fsp.writeFile(idxFile, JSON.stringify(parsed, null, 2), 'utf8');
        }
      } catch {
        /* ignore */
      }
    }

    // 2. presented-artifacts.jsonl
    const artifactsFile = path.join(dataSub, 'presented-artifacts.jsonl');
    try {
      const raw = await fsp.readFile(artifactsFile, 'utf8');
      let changed = false;
      const lines = raw.split('\n').map((line) => {
        if (!line.trim()) return line;
        try {
          const obj = JSON.parse(line);
          if (typeof obj.path === 'string') {
            const next = rewriteAbsPrefix(obj.path, fromDir, toDir);
            if (next !== obj.path) {
              obj.path = next;
              changed = true;
            }
          }
          return JSON.stringify(obj);
        } catch {
          return line;
        }
      });
      if (changed) await fsp.writeFile(artifactsFile, lines.join('\n'), 'utf8');
    } catch {
      /* ignore */
    }

    // 3. workspaces.json (fallback if no live WorkspaceLifecycle callback owns it)
    if (typeof onWorkspacesRelocated !== 'function') {
      const wsFile = path.join(dataSub, 'workspaces.json');
      try {
        const records = JSON.parse(await fsp.readFile(wsFile, 'utf8'));
        if (records && typeof records === 'object' && !Array.isArray(records)) {
          const nextRecords = {};
          for (const [key, rec] of Object.entries(records)) {
            if (!rec || typeof rec !== 'object') continue;
            nextRecords[rewriteAbsPrefix(key, fromDir, toDir)] = {
              ...rec,
              path: rewriteAbsPrefix(rec.path, fromDir, toDir),
              actual: rewriteAbsPrefix(rec.actual, fromDir, toDir),
              storage: rewriteAbsPrefix(rec.storage, fromDir, toDir),
              hostPath: rec.hostPath
                ? rewriteAbsPrefix(rec.hostPath, fromDir, toDir)
                : rec.hostPath,
              displayPath: rec.displayPath
                ? rewriteAbsPrefix(rec.displayPath, fromDir, toDir)
                : rec.displayPath,
              aliases: Array.isArray(rec.aliases)
                ? rec.aliases.map((a) => rewriteAbsPrefix(a, fromDir, toDir))
                : rec.aliases,
            };
          }
          await fsp.writeFile(wsFile, JSON.stringify(nextRecords, null, 2), 'utf8');
        }
      } catch {
        /* ignore */
      }
    }
  }

  async function buildCategories() {
    const settings = (typeof getSettings === 'function' ? await getSettings() : {}) || {};
    const effectiveLogDir = appLog.getLogDir() || path.join(rootDir, 'logs');
    const voiceDir = settings.resources?.voiceModelDir
      ? path.resolve(settings.resources.voiceModelDir)
      : path.join(rootDir, 'voice-models');
    const vmDir = settings.runtime?.vm?.assetsDir
      ? path.resolve(settings.runtime.vm.assetsDir)
      : path.join(rootDir, 'vm');
    const {
      currentWsDir: workspaceDir,
      defaultWsDir: defaultWorkspaceDir,
      isCustomWorkspaces,
    } = resolveWorkspaceDirs(settings);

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
        paths: [
          path.join(rootDir, 'data', 'codeoss'),
          path.join(rootDir, 'data', 'codeoss-web'),
          path.join(rootDir, 'components'),
        ],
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
        id: 'lean4',
        color: '#0ea5e9',
        safety: 'caution',
        cleanable: true,
        paths: [path.join(rootDir, 'lean4')],
        openTarget: path.join(rootDir, 'lean4'),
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

    return { definitions, workspaceDir, defaultWorkspaceDir, isCustomWorkspaces, settings };
  }

  async function inspect() {
    const { definitions, workspaceDir, defaultWorkspaceDir, isCustomWorkspaces, settings } =
      await buildCategories();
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
    const wsDisk = await getFreeSpace(workspaceDir);
    const wsCat = categories.find((c) => c.id === 'workspaces');
    const cfg = dataDirConfig.readDataDirConfig(defaultDir);
    const envOverride = Boolean(process.env.CIBYP_USER_DATA);
    const isCustomLocation = !envOverride && Boolean(cfg.userDataDir);

    return {
      ok: true,
      userDataDir: rootDir,
      defaultUserDataDir: defaultDir,
      workspacesDir: workspaceDir,
      defaultWorkspacesDir: defaultWorkspaceDir,
      isCustomWorkspaces,
      workspacesBytes: wsCat ? wsCat.bytes : 0,
      workspacesFiles: wsCat ? wsCat.files : 0,
      workspacesDiskFreeBytes: wsDisk.freeBytes,
      lastWorkspaceMigration: settings?.workspace?.lastMigration || null,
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
      throw new Error(_t('main.service.appData.chooseCategory'));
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
        throw new Error(_t('main.service.appData.protectedCategory', { id }));
      }
      if (def.safety === 'caution' && !confirmCaution) {
        throw new Error(_t('main.service.appData.confirmRequired', { id }));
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
      throw new Error(_t('main.service.appData.envOverride'));
    }
    if (typeof isBusy === 'function' && isBusy()) {
      throw new Error(_t('main.service.appData.activeSessionData'));
    }

    const check = dataDirConfig.validateMoveTarget({ fromDir: rootDir, targetDir });
    if (!check.ok) throw new Error(check.error);

    const sourceSize = await statPathSize(rootDir);
    const targetDisk = await getFreeSpace(check.to);
    const requiredBytes = Math.ceil(sourceSize.bytes * 1.15);
    if (targetDisk.freeBytes !== null && targetDisk.freeBytes < requiredBytes) {
      throw new Error(_t('main.service.appData.lowSpaceData'));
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

  function validateWorkspaceTarget(fromDir, targetDir) {
    const check = dataDirConfig.validateMoveTarget({ fromDir, targetDir });
    if (!check.ok) {
      return {
        ...check,
        error: String(check.error || '').replace(/数据目录/g, '工作区目录'),
      };
    }
    return check;
  }

  async function moveWorkspaces({ targetDir, removeSource = false } = {}) {
    if (typeof isBusy === 'function' && isBusy()) {
      throw new Error(_t('main.service.appData.activeSessionWs'));
    }
    const settings = (typeof getSettings === 'function' ? await getSettings() : {}) || {};
    const { currentWsDir, defaultWsDir } = resolveWorkspaceDirs(settings);
    const check = validateWorkspaceTarget(currentWsDir, targetDir);
    if (!check.ok) throw new Error(check.error);

    const sourceExists = fs.existsSync(check.from);
    const sourceSize = sourceExists ? await statPathSize(check.from) : { bytes: 0, files: 0 };
    const targetDisk = await getFreeSpace(check.to);
    const requiredBytes = Math.ceil(sourceSize.bytes * 1.15);
    if (
      sourceSize.bytes > 0 &&
      targetDisk.freeBytes !== null &&
      targetDisk.freeBytes < requiredBytes
    ) {
      throw new Error(_t('main.service.appData.lowSpaceWs'));
    }

    const existedBefore = fs.existsSync(check.to);
    let copyStats = { bytes: 0, files: 0, dirs: 0, errors: [] };
    try {
      if (sourceExists) {
        copyStats = await copyTreeAsync(check.from, check.to);
        if (copyStats.errors.length > 0) {
          throw new Error(_t('main.service.appData.copyWsFailed', { error: copyStats.errors[0] }));
        }
        if (copyStats.files < sourceSize.files) {
          throw new Error(
            _t('main.service.appData.verifyWsMismatch', { copied: copyStats.files, total: sourceSize.files }),
          );
        }
      } else {
        await fsp.mkdir(check.to, { recursive: true });
      }
    } catch (err) {
      try {
        if (!existedBefore) {
          await fsp.rm(check.to, { recursive: true, force: true });
        } else {
          const entries = await fsp.readdir(check.to).catch(() => []);
          for (const name of entries) {
            await fsp
              .rm(path.join(check.to, name), { recursive: true, force: true })
              .catch(() => {});
          }
        }
      } catch {
        /* ignore rollback cleanup error */
      }
      throw err;
    }

    const isBackToDefault = sameDirPath(check.to, defaultWsDir);
    const migrationRecord = {
      ok: true,
      from: check.from,
      to: check.to,
      bytesCopied: copyStats.bytes,
      filesCopied: copyStats.files,
      completedAt: Date.now(),
    };
    const nextWorkspaceSettings = {
      ...(settings.workspace || {}),
      baseDir: isBackToDefault ? '' : check.to,
      lastWorkspace: rewriteAbsPrefix(settings.workspace?.lastWorkspace, check.from, check.to),
      lastMigration: migrationRecord,
    };
    const patch = { workspace: nextWorkspaceSettings };
    if (settings.codeMode?.lastWorkspace) {
      const nextCodeLast = rewriteAbsPrefix(settings.codeMode.lastWorkspace, check.from, check.to);
      if (nextCodeLast !== settings.codeMode.lastWorkspace) {
        patch.codeMode = { ...settings.codeMode, lastWorkspace: nextCodeLast };
      }
    }
    if (settings.runtime?.vm?.workspaceRoot) {
      const curVmWs = path.resolve(settings.runtime.vm.workspaceRoot);
      if (dataDirConfig.isSameOrInside(check.from, curVmWs)) {
        patch.runtime = {
          ...(settings.runtime || {}),
          vm: {
            ...(settings.runtime.vm || {}),
            workspaceRoot:
              sameDirPath(curVmWs, check.from) && isBackToDefault
                ? ''
                : rewriteAbsPrefix(curVmWs, check.from, check.to),
          },
        };
      }
    }

    if (typeof saveSettings === 'function') {
      await saveSettings(patch);
    } else {
      const settingsFile = path.join(rootDir, 'data', 'settings.json');
      try {
        let cur = {};
        try {
          cur = JSON.parse(await fsp.readFile(settingsFile, 'utf8'));
        } catch {
          cur = {};
        }
        const merged = {
          ...cur,
          workspace: { ...(cur.workspace || {}), ...patch.workspace },
          ...(patch.codeMode ? { codeMode: { ...(cur.codeMode || {}), ...patch.codeMode } } : {}),
          ...(patch.runtime
            ? {
                runtime: {
                  ...(cur.runtime || {}),
                  vm: { ...(cur.runtime?.vm || {}), ...patch.runtime.vm },
                },
              }
            : {}),
        };
        await fsp.mkdir(path.dirname(settingsFile), { recursive: true });
        await fsp.writeFile(settingsFile, JSON.stringify(merged, null, 2), 'utf8');
      } catch {
        /* ignore */
      }
    }

    await rewriteWorkspaceReferences(check.from, check.to);

    if (typeof onWorkspacesRelocated === 'function') {
      await onWorkspacesRelocated({
        from: check.from,
        to: check.to,
        isBackToDefault,
      });
    }

    let sourceRemoved = false;
    if (removeSource && sourceExists) {
      try {
        await fsp.rm(check.from, { recursive: true, force: true });
        sourceRemoved = !fs.existsSync(check.from);
      } catch {
        sourceRemoved = false;
      }
    }

    return {
      ok: true,
      from: check.from,
      to: check.to,
      bytesCopied: copyStats.bytes,
      filesCopied: copyStats.files,
      sourceRemoved,
      snapshot: await inspect(),
    };
  }

  async function request(action, input = {}) {
    switch (action) {
      case 'inspect':
        return inspect();
      case 'clean':
        return clean(input);
      case 'openDir': {
        if (typeof openPath !== 'function') {
          return { ok: false, error: _t('main.service.appData.noOpenDir') };
        }
        const { definitions, workspaceDir } = await buildCategories();
        const def = input.category ? definitions.find((d) => d.id === input.category) : null;
        if (input.category === 'workspaces' && workspaceDir && !fs.existsSync(workspaceDir)) {
          await fsp.mkdir(workspaceDir, { recursive: true }).catch(() => {});
        }
        const target = def?.openTarget && fs.existsSync(def.openTarget) ? def.openTarget : rootDir;
        await openPath(target);
        return { ok: true, dir: target };
      }
      case 'chooseMoveTarget': {
        if (typeof chooseDirectory !== 'function') {
          return { ok: false, error: _t('main.service.appData.noNativePicker') };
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
      case 'chooseWorkspaceMoveTarget': {
        if (typeof chooseDirectory !== 'function') {
          return { ok: false, error: _t('main.service.appData.noNativePicker') };
        }
        const settings = (typeof getSettings === 'function' ? await getSettings() : {}) || {};
        const { currentWsDir } = resolveWorkspaceDirs(settings);
        const picked = await chooseDirectory({ defaultPath: path.dirname(currentWsDir) });
        if (!picked || picked.canceled || !picked.path) return { ok: true, canceled: true };
        const check = validateWorkspaceTarget(currentWsDir, picked.path);
        const disk = await getFreeSpace(picked.path);
        return {
          ok: true,
          path: picked.path,
          valid: check.ok,
          error: check.ok ? null : check.error,
          freeBytes: disk.freeBytes,
        };
      }
      case 'moveWorkspaces':
        return moveWorkspaces(input);
      case 'resetWorkspaceLocation': {
        const settings = (typeof getSettings === 'function' ? await getSettings() : {}) || {};
        const { defaultWsDir } = resolveWorkspaceDirs(settings);
        return moveWorkspaces({
          targetDir: defaultWsDir,
          removeSource: Boolean(input.removeSource),
        });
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
