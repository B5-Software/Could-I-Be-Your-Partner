/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {
  RuntimeComponentsManager,
  CJK_UI_FONTS,
  buildGithubCandidateUrls,
  buildHfCandidateUrls,
  buildTorCandidateUrls,
  buildNpmRegistries,
} = require('../../src/main/services/runtime-components');
const ffmpegTools = require('../../src/main/ffmpeg-tools');

test('CN mirror chains prioritize China high-speed endpoints with automatic official fallback', () => {
  const ghCn = buildGithubCandidateUrls(
    'https://github.com/VSCodium/vscodium/releases/download/v1/a.zip',
    'cn',
  );
  assert.ok(ghCn[0].startsWith('https://ghfast.top/'));
  assert.ok(ghCn[1].startsWith('https://gh-proxy.com/'));
  assert.equal(
    ghCn[ghCn.length - 1],
    'https://github.com/VSCodium/vscodium/releases/download/v1/a.zip',
  );

  const ghOfficial = buildGithubCandidateUrls(
    'https://github.com/VSCodium/vscodium/releases/download/v1/a.zip',
    'official',
  );
  assert.deepEqual(ghOfficial, ['https://github.com/VSCodium/vscodium/releases/download/v1/a.zip']);

  const hfCn = buildHfCandidateUrls(
    'deepghs/paddleocr/resolve/main/model.onnx',
    'https://raw.githubusercontent.com/a/b/main/m.onnx',
    'cn',
  );
  assert.equal(hfCn[0], 'https://hf-mirror.com/deepghs/paddleocr/resolve/main/model.onnx');
  assert.ok(hfCn.some((u) => u.startsWith('https://ghfast.top/')));
  assert.ok(hfCn.includes('https://huggingface.co/deepghs/paddleocr/resolve/main/model.onnx'));

  const npmCn = buildNpmRegistries('cn');
  assert.equal(npmCn[0], 'https://registry.npmmirror.com');
  assert.equal(npmCn[1], 'https://registry.npmjs.org');

  const torCn = buildTorCandidateUrls(
    'https://dist.torproject.org/torbrowser/15.0.0/tor-expert-bundle-windows-x86_64-15.0.0.tar.gz',
    'cn',
  );
  assert.ok(torCn[0].startsWith('https://mirrors.tuna.tsinghua.edu.cn/torproject/'));
  assert.ok(torCn.some((u) => u.startsWith('https://dist.torproject.org/')));
  assert.ok(torCn.some((u) => u.startsWith('https://archive.torproject.org/')));
});

test('RuntimeComponentsManager downloads ui-fonts with CN failover, rejects HTML error pages, exposes file:// URLs, and deletes cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-components-'));
  try {
    const requestedUrls = [];
    const payload = Buffer.alloc(6 * 1024 * 1024, 0x41);
    const mockFetch = async (url) => {
      requestedUrls.push(url);
      // Simulate first mirror returning an HTML error page (must be rejected & failed over)
      if (url.startsWith('https://ghfast.top/')) {
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'text/html; charset=utf-8']]),
          arrayBuffer: async () => Buffer.from('<html>Bad Gateway</html>'),
        };
      }
      // Second mirror (gh-proxy.com) succeeds
      return {
        ok: true,
        status: 200,
        headers: new Map([
          ['content-type', 'application/octet-stream'],
          ['content-length', String(payload.length)],
        ]),
        arrayBuffer: async () => payload,
      };
    };

    const installedEvents = [];
    const manager = new RuntimeComponentsManager({
      app: { isPackaged: true, getPath: () => tmpDir },
      userDataPath: tmpDir,
      getSettings: () => ({ resources: { mirror: 'cn' } }),
      fetchImpl: mockFetch,
      onInstalled: (id, meta) => installedEvents.push({ id, meta }),
    });

    assert.equal(manager.isInstalled('ui-fonts').installed, false);
    const result = await manager.download('ui-fonts');
    assert.equal(result.ok, true, result.error);
    assert.ok(requestedUrls.some((u) => u.startsWith('https://ghfast.top/')));
    assert.ok(requestedUrls.some((u) => u.startsWith('https://gh-proxy.com/')));

    const info = manager.isInstalled('ui-fonts');
    assert.equal(info.installed, true);
    assert.equal(info.source, 'managed');
    assert.equal(installedEvents.length, 1);
    assert.equal(installedEvents[0].id, 'ui-fonts');

    const faces = manager.getInstalledFontFaces();
    assert.equal(faces.length, CJK_UI_FONTS.length);
    assert.ok(faces.every((f) => f.url.startsWith('file://')));

    const deleted = await manager.deleteComponent('ui-fonts');
    assert.equal(deleted.ok, true);
    assert.equal(manager.isInstalled('ui-fonts').installed, false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ffmpeg-tools resolves managed component directory before system PATH', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-ffmpeg-managed-'));
  try {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const fakeFfmpeg = path.join(tmpDir, `ffmpeg${ext}`);
    const fakeFfprobe = path.join(tmpDir, `ffprobe${ext}`);
    await fs.writeFile(fakeFfmpeg, 'stub');
    await fs.writeFile(fakeFfprobe, 'stub');
    ffmpegTools.setManagedFfmpegDir(tmpDir);
    assert.equal(ffmpegTools.getFfmpegPath(), fakeFfmpeg);
    assert.equal(ffmpegTools.getFfprobePath(), fakeFfprobe);
  } finally {
    ffmpegTools.setManagedFfmpegDir(null);
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
