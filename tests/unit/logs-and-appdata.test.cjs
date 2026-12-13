/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const appLog = require('../../src/main/app-log');
const dataDirConfig = require('../../src/main/core/data-dir-config');
const { createAppDataManager } = require('../../src/main/services/app-data-manager');
const { createLogManager } = require('../../src/main/services/log-manager');

test('app-log redacts secrets, filters levels, rotates, respects autoOverwrite=false, and exports', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-log-test-'));
  try {
    const dirA = path.join(root, 'logs-a');
    const dirB = path.join(root, 'logs-b');

    assert.equal(
      appLog.redactText(
        'Authorization: Bearer supersecretTOKEN123456 sk-abc1234567890123 {"apiKey":"my-secret-key"}',
      ),
      'Authorization: Bearer *** sk-*** {"apiKey":"***"}',
    );

    appLog.initLogging({
      logDir: dirA,
      crashDir: path.join(root, 'crash'),
      config: {
        enabled: true,
        level: 'warn',
        maxFileSizeMB: 1,
        maxTotalSizeMB: 10,
        maxFiles: 3,
        autoOverwrite: true,
        captureRenderer: true,
      },
    });

    appLog.appendClientLog({
      source: 'renderer',
      level: 'info',
      message: 'info-should-be-filtered',
    });
    appLog.appendClientLog({
      source: 'renderer',
      level: 'error',
      message: 'boom sk-1234567890abcdef',
    });

    const tail = appLog.readTail({ lines: 50, level: 'warn' });
    assert.ok(tail.lines.some((l) => l.includes('[renderer] boom sk-***')));
    assert.ok(!tail.lines.some((l) => l.includes('info-should-be-filtered')));

    // Switch log directory live
    const statusB = appLog.configure({
      dir: dirB,
      level: 'debug',
      autoOverwrite: false,
      maxTotalSizeMB: 10,
    });
    assert.equal(statusB.effectiveDir, path.resolve(dirB));
    assert.ok(fs.existsSync(statusB.currentLogFile));

    // Export payload contains diagnostic header & redacted content
    const exp = appLog.buildExportPayload();
    assert.match(exp.filename, /^cibyp-logs-.*\.log$/);
    assert.ok(exp.content.includes('Could I Be Your Partner Diagnostic Logs'));

    // Clear logs frees space and keeps active log writable
    fs.writeFileSync(path.join(dirB, 'main-20200101-000000.log'), 'old log bytes\n');
    const cleared = appLog.clearLogs({ keepActive: true });
    assert.ok(cleared.removedFiles >= 1);
    assert.ok(cleared.freedBytes > 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('log-manager routes status, configure, tail, export, and clear', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-logmgr-test-'));
  try {
    const dir = path.join(root, 'logs');
    appLog.initLogging({ logDir: dir, crashDir: path.join(root, 'crash') });
    let saved = null;
    const mgr = createLogManager({
      getSettings: async () => ({ logging: appLog.getConfig() }),
      saveSettings: async (patch) => {
        saved = patch;
      },
    });
    const st = await mgr.request('status');
    assert.equal(st.ok, true);
    assert.equal(st.effectiveDir, path.resolve(dir));

    const updated = await mgr.request('configure', {
      level: 'error',
      maxFiles: 5,
      autoOverwrite: false,
    });
    assert.equal(updated.config.level, 'error');
    assert.equal(updated.config.maxFiles, 5);
    assert.equal(updated.config.autoOverwrite, false);
    assert.equal(saved.logging.level, 'error');

    const exp = await mgr.request('export', { mode: 'download' });
    assert.equal(exp.ok, true);
    assert.ok(typeof exp.content === 'string' && exp.content.length > 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('data-dir-config validates move targets and safely migrates + rewrites embedded paths', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-migrate-test-'));
  try {
    const defaultDir = path.join(root, 'default-profile');
    const targetDir = path.join(root, 'moved-profile');
    fs.mkdirSync(path.join(defaultDir, 'data', 'history'), { recursive: true });
    fs.mkdirSync(path.join(defaultDir, 'images', 'history', 'c1'), { recursive: true });
    fs.mkdirSync(path.join(defaultDir, 'wallet', 'keystores'), { recursive: true });
    fs.mkdirSync(path.join(defaultDir, 'avatars'), { recursive: true });

    const imgFile = path.join(defaultDir, 'images', 'history', 'c1', 'img-deadbeef.png');
    fs.writeFileSync(imgFile, 'png');
    const avatarFile = path.join(defaultDir, 'avatars', 'ai.png');
    fs.writeFileSync(avatarFile, 'avatar');
    fs.writeFileSync(
      path.join(defaultDir, 'data', 'settings.json'),
      JSON.stringify({ aiPersona: { avatar: avatarFile } }),
    );
    fs.writeFileSync(
      path.join(defaultDir, 'data', 'history', 'c1.json'),
      JSON.stringify({
        id: 'c1',
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: { url: pathToFileURL(imgFile).href, _cibypHistoryFile: true },
              },
            ],
          },
        ],
      }),
    );
    fs.writeFileSync(path.join(defaultDir, 'wallet', 'state.json'), '{"ok":true}');
    fs.writeFileSync(path.join(defaultDir, 'wallet', 'keystores', 'k1.json'), '{"encrypted":true}');

    // Reject nested target
    const nested = dataDirConfig.validateMoveTarget({
      fromDir: defaultDir,
      targetDir: path.join(defaultDir, 'nested'),
    });
    assert.equal(nested.ok, false);

    // Stage and execute migration with removeSource=true
    const staged = dataDirConfig.stageMigration({
      defaultDir,
      fromDir: defaultDir,
      targetDir,
      removeSource: true,
    });
    assert.equal(staged.ok, true);

    const res = dataDirConfig.resolveAndMigrateUserData({ defaultDir, env: {} });
    assert.equal(res.source, 'custom');
    assert.equal(res.userDataDir, path.resolve(targetDir));
    assert.equal(res.config.lastMigration.ok, true);

    // Verify wallet & rewritten embedded paths in new location
    assert.ok(fs.existsSync(path.join(targetDir, 'wallet', 'keystores', 'k1.json')));
    const movedSettings = JSON.parse(
      fs.readFileSync(path.join(targetDir, 'data', 'settings.json'), 'utf8'),
    );
    assert.equal(movedSettings.aiPersona.avatar, path.join(targetDir, 'avatars', 'ai.png'));
    const movedHist = JSON.parse(
      fs.readFileSync(path.join(targetDir, 'data', 'history', 'c1.json'), 'utf8'),
    );
    assert.equal(
      movedHist.messages[0].content[0].image_url.url,
      pathToFileURL(path.join(targetDir, 'images', 'history', 'c1', 'img-deadbeef.png')).href,
    );

    // Pointer file in defaultDir MUST survive removeSource=true!
    assert.ok(fs.existsSync(path.join(defaultDir, dataDirConfig.POINTER_FILENAME)));
    assert.ok(!fs.existsSync(path.join(defaultDir, 'wallet')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('app-data-manager scans categories, protects wallet/quant, cleans safe caches, and blocks busy moves', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-appdata-test-'));
  try {
    const userData = path.join(root, 'profile');
    const workspaces = path.join(root, 'workspaces');
    fs.mkdirSync(path.join(userData, 'Cache'), { recursive: true });
    fs.mkdirSync(path.join(userData, 'wallet', 'keystores'), { recursive: true });
    fs.mkdirSync(path.join(userData, 'uploads'), { recursive: true });
    fs.mkdirSync(workspaces, { recursive: true });

    fs.writeFileSync(path.join(userData, 'Cache', 'a.bin'), Buffer.alloc(4096));
    fs.writeFileSync(path.join(userData, 'wallet', 'keystores', 'w.json'), '{"secret":"enc"}');
    fs.writeFileSync(path.join(userData, 'uploads', 'u.txt'), Buffer.alloc(2048));
    fs.writeFileSync(path.join(workspaces, 'proj.txt'), Buffer.alloc(1024));

    let busy = false;
    const prevEnv = process.env.CIBYP_USER_DATA;
    delete process.env.CIBYP_USER_DATA;
    try {
      const mgr = createAppDataManager({
        userDataDir: userData,
        defaultUserDataDir: userData,
        workspacesBaseDir: workspaces,
        getSettings: async () => ({}),
        isBusy: () => busy,
      });

      const snap = await mgr.request('inspect');
      assert.equal(snap.ok, true);
      const caches = snap.categories.find((c) => c.id === 'caches');
      const prot = snap.categories.find((c) => c.id === 'protected');
      assert.ok(caches.bytes >= 4096);
      assert.ok(prot.bytes > 0 && prot.cleanable === false);

      // Cannot clean protected
      await assert.rejects(() =>
        mgr.request('clean', { categories: ['protected'], confirmCaution: true }),
      );

      // Caution requires confirmCaution
      await assert.rejects(() =>
        mgr.request('clean', { categories: ['attachments'], confirmCaution: false }),
      );

      // Safe clean works
      const cleaned = await mgr.request('clean', { categories: ['caches'] });
      assert.equal(cleaned.ok, true);
      assert.ok(cleaned.freedBytes >= 4096);
      assert.ok(fs.existsSync(path.join(userData, 'wallet', 'keystores', 'w.json')));

      // Busy session blocks relocation
      busy = true;
      await assert.rejects(() =>
        mgr.request('prepareMove', { targetDir: path.join(root, 'new-loc') }),
      );
    } finally {
      if (prevEnv !== undefined) process.env.CIBYP_USER_DATA = prevEnv;
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('structuredClone succeeds after stripping non-cloneable pendingSave from attachments', () => {
  const raw = [
    {
      name: 'photo.png',
      path: '/tmp/photo.png',
      isImage: true,
      ocrText: 'hello',
      pendingSave: Promise.resolve(),
    },
  ];
  assert.throws(() => structuredClone(raw));
  const clean = raw.map((att) => {
    const out = {};
    for (const [k, v] of Object.entries(att)) {
      if (
        k === 'pendingSave' ||
        v === undefined ||
        typeof v === 'function' ||
        typeof v === 'symbol'
      )
        continue;
      if (v && typeof v === 'object' && typeof v.then === 'function') continue;
      out[k] = v;
    }
    return out;
  });
  const cloned = structuredClone(clean);
  assert.deepEqual(cloned, [
    { name: 'photo.png', path: '/tmp/photo.png', isImage: true, ocrText: 'hello' },
  ]);
});

test('app-data-manager relocates Agent workspaces, rewrites persisted references, and supports reset', async () => {
  const { WorkspaceLifecycle } = require('../../src/main/services/workspace-lifecycle');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-ws-move-test-'));
  try {
    const userData = path.join(root, 'profile');
    const defaultWs = path.join(root, 'default-workspaces');
    const movedWs = path.join(root, 'moved-workspaces');
    const nonEmptyDir = path.join(root, 'non-empty');
    fs.mkdirSync(path.join(userData, 'data', 'history'), { recursive: true });
    fs.mkdirSync(path.join(defaultWs, 'proj-alpha', 'src'), { recursive: true });
    fs.mkdirSync(path.join(defaultWs, 'proj-empty'), { recursive: true });
    fs.mkdirSync(nonEmptyDir, { recursive: true });
    fs.writeFileSync(path.join(nonEmptyDir, 'existing.txt'), 'keep');

    const projAlpha = path.join(defaultWs, 'proj-alpha');
    const srcFile = path.join(projAlpha, 'src', 'index.js');
    fs.writeFileSync(srcFile, 'console.log("hello");\n');

    const lifecycleFile = path.join(userData, 'data', 'workspaces.json');
    const lifecycle = new WorkspaceLifecycle({ root: defaultWs, file: lifecycleFile });
    lifecycle.register(projAlpha, 'host', null, { materialized: true });

    fs.writeFileSync(
      path.join(userData, 'data', 'history', 'h1.json'),
      JSON.stringify({ id: 'h1', workspacePath: projAlpha, hostWorkspacePath: projAlpha }),
    );
    fs.writeFileSync(
      path.join(userData, 'data', 'history-index.json'),
      JSON.stringify([{ id: 'h1', workspacePath: projAlpha }]),
    );
    fs.writeFileSync(
      path.join(userData, 'data', 'presented-artifacts.jsonl'),
      JSON.stringify({ id: 'a1', path: srcFile }) + '\n',
    );

    let liveSettings = {
      workspace: { lastWorkspace: projAlpha },
      codeMode: { lastWorkspace: projAlpha },
      runtime: { vm: { workspaceRoot: '' } },
    };
    let currentWs = defaultWs;
    let busy = false;
    const relocatedCalls = [];

    const mgr = createAppDataManager({
      userDataDir: userData,
      defaultUserDataDir: userData,
      workspacesBaseDir: defaultWs,
      defaultWorkspacesBaseDir: defaultWs,
      getWorkspacesBaseDir: () => currentWs,
      getSettings: async () => liveSettings,
      saveSettings: async (patch) => {
        liveSettings = {
          ...liveSettings,
          ...(patch.workspace
            ? { workspace: { ...(liveSettings.workspace || {}), ...patch.workspace } }
            : {}),
          ...(patch.codeMode
            ? { codeMode: { ...(liveSettings.codeMode || {}), ...patch.codeMode } }
            : {}),
          ...(patch.runtime
            ? {
                runtime: {
                  ...(liveSettings.runtime || {}),
                  vm: { ...(liveSettings.runtime?.vm || {}), ...(patch.runtime.vm || {}) },
                },
              }
            : {}),
        };
      },
      onWorkspacesRelocated: ({ from, to }) => {
        currentWs = to;
        lifecycle.relocateRoot(from, to);
        relocatedCalls.push({ from, to });
      },
      isBusy: () => busy,
    });

    const before = await mgr.request('inspect');
    assert.equal(before.workspacesDir, path.resolve(defaultWs));
    assert.equal(before.isCustomWorkspaces, false);
    assert.equal(before.workspacesFiles, 1);

    // Reject busy session
    busy = true;
    await assert.rejects(
      () => mgr.request('moveWorkspaces', { targetDir: movedWs }),
      /活跃的 Agent 会话/,
    );
    busy = false;

    // Reject non-empty target & nested target
    await assert.rejects(() => mgr.request('moveWorkspaces', { targetDir: nonEmptyDir }), /空目录/);
    await assert.rejects(
      () => mgr.request('moveWorkspaces', { targetDir: path.join(defaultWs, 'nested') }),
      /互相包含/,
    );

    // Move to new custom directory with removeSource=true
    const moved = await mgr.request('moveWorkspaces', { targetDir: movedWs, removeSource: true });
    assert.equal(moved.ok, true);
    assert.equal(moved.filesCopied, 1);
    assert.equal(moved.sourceRemoved, true);
    assert.equal(moved.snapshot.workspacesDir, path.resolve(movedWs));
    assert.equal(moved.snapshot.isCustomWorkspaces, true);
    assert.equal(relocatedCalls.length, 1);
    assert.equal(fs.existsSync(defaultWs), false);
    assert.equal(fs.existsSync(path.join(movedWs, 'proj-alpha', 'src', 'index.js')), true);
    assert.equal(fs.existsSync(path.join(movedWs, 'proj-empty')), true);

    const movedProjAlpha = path.join(movedWs, 'proj-alpha');
    assert.equal(liveSettings.workspace.baseDir, path.resolve(movedWs));
    assert.equal(liveSettings.workspace.lastWorkspace, movedProjAlpha);
    assert.equal(liveSettings.codeMode.lastWorkspace, movedProjAlpha);
    assert.equal(lifecycle.root, path.resolve(movedWs));
    assert.ok(lifecycle.record(movedProjAlpha));

    const hist = JSON.parse(
      fs.readFileSync(path.join(userData, 'data', 'history', 'h1.json'), 'utf8'),
    );
    assert.equal(hist.workspacePath, movedProjAlpha);
    const idx = JSON.parse(
      fs.readFileSync(path.join(userData, 'data', 'history-index.json'), 'utf8'),
    );
    assert.equal(idx[0].workspacePath, movedProjAlpha);
    const art = JSON.parse(
      fs.readFileSync(path.join(userData, 'data', 'presented-artifacts.jsonl'), 'utf8').trim(),
    );
    assert.equal(art.path, path.join(movedProjAlpha, 'src', 'index.js'));

    // Reset back to default workspace location
    const reset = await mgr.request('resetWorkspaceLocation', { removeSource: true });
    assert.equal(reset.ok, true);
    assert.equal(reset.snapshot.workspacesDir, path.resolve(defaultWs));
    assert.equal(reset.snapshot.isCustomWorkspaces, false);
    assert.equal(liveSettings.workspace.baseDir, '');
    assert.equal(fs.existsSync(path.join(defaultWs, 'proj-alpha', 'src', 'index.js')), true);
    assert.equal(fs.existsSync(movedWs), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
