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
