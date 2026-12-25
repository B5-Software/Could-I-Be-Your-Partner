/*
 * SPDX-License-Identifier: GPL-3.0-or-later
 * Copyright (c) 2026 B5-Software
 *
 * TUI 设置沿用测试：
 *   - i18n 覆盖率：TUI 用到的每个文案键在 en/de 都有译文（漏译即失败）
 *   - t() 行为：中文源文回退、en/de 取词、全局词典兜底
 *   - 数据目录：与 Electron 的 userData 对齐（否则读不到 GUI 的设置）
 *   - 语言加载：i18n 模块可在无 DOM 环境切换语言
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const { t, setLanguage, setGlobalTranslator } = require(path.join(root, 'src/tui/text.js'));
const { LOCALES } = require(path.join(root, 'src/shared/i18n.cjs'));
const { createAppPaths } = require(path.join(root, 'src/tui/electron-shim.js'));
const { loadI18n } = require(path.join(root, 'src/agent/i18n-loader.js'));
const { COMMANDS } = require(path.join(root, 'src/tui/commands.js'));

// ---------------- i18n 覆盖率 ----------------

function collectKeys() {
  const keys = new Set();
  for (const file of [
    'app.ts',
    'views.ts',
    'commands.ts',
    'config.ts',
    'questionnaire.ts',
    'transcript-search.ts',
  ]) {
    const src = fs.readFileSync(path.join(root, 'src/tui', file), 'utf8');
    for (const m of src.matchAll(/\bt\(\s*'(ui\.tui\.[A-Za-z0-9_.]+)'/g)) keys.add(m[1]);
    // 派生键：t('ui.tui.cmd.' + cmd.name) 等
    for (const m of src.matchAll(/t\(\s*'(ui\.tui\.(?:cmd|args|group))\.'\s*\+/g))
      keys.add(m[1] + '.*');
  }
  return keys;
}

test('i18n 覆盖率：TUI 文案键在 zh-CN/en/de 都有译文', () => {
  const keys = collectKeys();
  assert.ok(keys.size > 30, '应扫描到足够多的文案键，实际 ' + keys.size);
  const missing = [];
  for (const key of keys) {
    if (key.endsWith('.*') || key.endsWith('.')) continue; // 派生键按下表单独断言
    for (const lang of ['zh-CN', 'en', 'de']) {
      if (typeof LOCALES[lang][key] !== 'string') missing.push(lang + ' 缺 ' + key);
    }
  }
  assert.deepEqual(missing, [], '存在漏译的文案键');
});

test('i18n 覆盖率：命令表的描述/参数/分组键齐全', () => {
  const missing = [];
  for (const cmd of COMMANDS) {
    for (const lang of ['zh-CN', 'en', 'de']) {
      if (typeof LOCALES[lang]['ui.tui.cmd.' + cmd.name] !== 'string') {
        missing.push(lang + ' 缺 ui.tui.cmd.' + cmd.name);
      }
      if (cmd.args && typeof LOCALES[lang]['ui.tui.args.' + cmd.name] !== 'string') {
        missing.push(lang + ' 缺 ui.tui.args.' + cmd.name);
      }
    }
  }
  for (const group of ['general', 'session', 'message', 'info', 'custom']) {
    for (const lang of ['zh-CN', 'en', 'de']) {
      if (typeof LOCALES[lang]['ui.tui.group.' + group] !== 'string') {
        missing.push(lang + ' 缺 ui.tui.group.' + group);
      }
    }
  }
  assert.deepEqual(missing, [], '命令表存在漏译');
});

// ---------------- t() 行为 ----------------

test('t()：纯 KV 查词（zh-CN/en/de），缺键返回 key，支持全局词典兜底', () => {
  setLanguage('zh-CN');
  assert.equal(t('ui.tui.helpTitle'), '命令表');

  setLanguage('en');
  assert.equal(t('ui.tui.helpTitle'), 'Commands');
  assert.equal(t('ui.tui.unknownKey'), 'ui.tui.unknownKey', '缺键应返回 key');

  setLanguage('de');
  assert.equal(t('ui.tui.helpTitle'), 'Befehle');

  // 占位符填充
  setLanguage('en');
  assert.equal(t('ui.tui.switchedToSession', { title: 'X' }), 'switched to session X');

  // 全局词典兜底（GUI 共用键）
  setGlobalTranslator((key) => (key === 'ui.shared.x' ? 'GLOBAL' : key));
  setLanguage('en');
  assert.equal(t('ui.shared.x'), 'GLOBAL');
  setGlobalTranslator(null);
  setLanguage('zh-CN');
});

// ---------------- 数据目录（沿用 GUI 设置的关键） ----------------

test('数据目录：CIBYP_USER_DATA 显式指定优先', () => {
  const previous = process.env.CIBYP_USER_DATA;
  process.env.CIBYP_USER_DATA = path.join(os.tmpdir(), 'cibyp-explicit-profile');
  try {
    const paths = createAppPaths();
    assert.equal(paths.userData, process.env.CIBYP_USER_DATA);
  } finally {
    if (previous === undefined) delete process.env.CIBYP_USER_DATA;
    else process.env.CIBYP_USER_DATA = previous;
  }
});

test('数据目录：与 Electron userData 同名解析，并优先已有设置的目录', () => {
  const fakeAppData = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-appdata-'));
  const options = { platform: 'win32', home: fakeAppData, env: { APPDATA: fakeAppData } };
  try {
    // 两个候选目录：只有“打包名”那个有 settings.json
    const devName = require(path.join(root, 'package.json')).name;
    const productName = require(path.join(root, 'package.json')).build.productName;
    const devDir = path.join(fakeAppData, devName);
    const packDir = path.join(fakeAppData, productName);
    fs.mkdirSync(path.join(packDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(packDir, 'data', 'settings.json'), '{}');

    const paths = createAppPaths(options);
    assert.equal(paths.userData, packDir, '应优先选择已有 settings.json 的目录');

    // 都没有设置时回落到 name 目录（开发态同 Electron）
    fs.rmSync(path.join(packDir, 'data', 'settings.json'));
    assert.equal(createAppPaths(options).userData, devDir);
    for (const platform of ['darwin', 'linux']) {
      const paths = createAppPaths({
        platform,
        home: fakeAppData,
        env: { XDG_CONFIG_HOME: fakeAppData },
      });
      assert.equal(
        paths.appData,
        platform === 'linux'
          ? fakeAppData
          : path.join(fakeAppData, 'Library', 'Application Support'),
      );
      assert.equal(paths.userData, path.join(paths.appData, devName));
    }
  } finally {
    fs.rmSync(fakeAppData, { recursive: true, force: true });
  }
});

test('数据目录：打包名与开发名之间共享 .cibyp-data-dir.json 迁移指针，TUI 能连接运行中的 GUI 后端', async () => {
  const { EventEmitter } = require('node:events');
  const http = require('node:http');
  const crypto = require('node:crypto');
  const { candidateUserDataDirs } = require(path.join(root, 'src/tui/electron-shim.js'));
  const { resolveAndMigrateUserData, POINTER_FILENAME } = require(
    path.join(root, 'src/main/core/data-dir-config.js'),
  );
  const { publishBackend, fileFor } = require(
    path.join(root, 'src/main/core/backend-discovery.js'),
  );
  const { existingBackend, ensureBackend } = require(path.join(root, 'src/tui/backend-connect.js'));

  const fakeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-tui-pointer-'));
  const fakeAppData = path.join(fakeRoot, 'Roaming');
  const devName = require(path.join(root, 'package.json')).name;
  const productName = require(path.join(root, 'package.json')).build.productName;
  const devDir = path.join(fakeAppData, devName);
  const packDir = path.join(fakeAppData, productName);
  const movedDir = path.join(fakeRoot, 'MovedData');
  let unpublish = null;
  let server = null;
  const prevUserDataEnv = process.env.CIBYP_USER_DATA;
  const prevNoGui = process.env.CIBYP_NO_GUI;
  try {
    fs.mkdirSync(devDir, { recursive: true });
    fs.mkdirSync(packDir, { recursive: true });
    fs.mkdirSync(path.join(movedDir, 'data'), { recursive: true });
    // Pointer lives ONLY in packaged productName dir, and settings were moved away.
    fs.writeFileSync(
      path.join(packDir, POINTER_FILENAME),
      JSON.stringify({ userDataDir: movedDir }),
    );

    const opts = { platform: 'win32', home: fakeRoot, env: { APPDATA: fakeAppData } };
    const paths = createAppPaths(opts);
    assert.equal(paths.userData, movedDir, 'createAppPaths must follow packaged pointer');

    // Dev main.js calling resolveAndMigrateUserData with sibling fallbackDirs must also find movedDir.
    const fromDev = resolveAndMigrateUserData({
      defaultDir: devDir,
      fallbackDirs: [packDir],
      env: {},
    });
    assert.equal(fromDev.userDataDir, movedDir);
    assert.equal(fromDev.defaultDir, packDir);
    assert.equal(fromDev.source, 'custom');

    const candidates = candidateUserDataDirs(opts);
    assert.equal(candidates[0], movedDir);
    assert.ok(candidates.includes(devDir));
    assert.ok(candidates.includes(packDir));

    // When CIBYP_USER_DATA is explicitly set, candidateUserDataDirs stays strictly isolated.
    assert.deepEqual(
      candidateUserDataDirs({ ...opts, env: { ...opts.env, CIBYP_USER_DATA: movedDir } }),
      [path.resolve(movedDir)],
    );

    // Start a tiny local stub backend published at the default dir, and verify existingBackend finds it via fallbackDirs.
    const token = crypto.randomBytes(32).toString('hex');
    server = http.createServer((req, res) => {
      if (req.url === '/api/rpc') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({ result: { pid: process.pid, sequence: 1, sessions: [], views: {} } }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = server.address().port;
    unpublish = publishBackend(
      devDir,
      { host: '127.0.0.1', port, url: `http://127.0.0.1:${port}` },
      token,
    );
    const attached = await existingBackend(movedDir, [devDir]);
    assert.ok(attached, 'existingBackend should attach via fallback default dir');
    attached.close();
    unpublish();
    unpublish = null;

    // Verify ensureBackend does NOT hang 90s when spawned Electron exits with code 0 (already-running lock) and fails fast after grace window.
    process.env.CIBYP_USER_DATA = movedDir;
    process.env.CIBYP_NO_GUI = '1';
    await assert.rejects(
      ensureBackend([], {
        cleanExitGraceMs: 120,
        spawnProcess: () => {
          const fakeChild = Object.assign(new EventEmitter(), { unref() {} });
          setTimeout(() => fakeChild.emit('exit', 0, null), 20);
          return fakeChild;
        },
      }),
      /Another CIBYP instance is already running/,
    );
  } finally {
    if (prevUserDataEnv === undefined) delete process.env.CIBYP_USER_DATA;
    else process.env.CIBYP_USER_DATA = prevUserDataEnv;
    if (prevNoGui === undefined) delete process.env.CIBYP_NO_GUI;
    else process.env.CIBYP_NO_GUI = prevNoGui;
    unpublish?.();
    if (server) await new Promise((resolve) => server.close(resolve));
    fs.rmSync(fileFor(devDir), { force: true });
    fs.rmSync(fileFor(movedDir), { force: true });
    fs.rmSync(fakeRoot, { recursive: true, force: true });
  }
});

// ---------------- i18n 在无 DOM 环境可用 ----------------

test('i18n 加载：无 DOM 环境可切换语言且系统提示可翻译', () => {
  const i18n = loadI18n();
  assert.equal(typeof i18n.t, 'function');
  assert.equal(typeof i18n.i18nSetLanguage, 'function');
  i18n.i18nSetLanguage('en');
  assert.equal(i18n.i18nGetLanguage(), 'en');
  i18n.i18nSetLanguage('zh-CN');
  assert.equal(i18n.i18nGetLanguage(), 'zh-CN');
  // GUI 词典里的工具回显翻译应可用（英文）
  i18n.i18nSetLanguage('en');
  if (typeof i18n.i18nToolReturn === 'function') {
    const out = i18n.i18nToolReturn('no_workspace', '未设置工作区');
    assert.equal(typeof out, 'string');
    assert.ok(out.length > 0);
  }
  i18n.i18nSetLanguage('zh-CN');
});
