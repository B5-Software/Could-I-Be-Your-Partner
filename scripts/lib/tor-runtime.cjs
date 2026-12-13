/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const lock = require('../../integrations/tor/runtime-lock.json');
const { downloadVerified } = require('../../packages/npm/lib/download.cjs');
function torSources(asset, { mirror = '' } = {}) {
  const url = new URL(asset.url);
  if (
    url.origin !== 'https://dist.torproject.org' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/torbrowser\/[\w.-]+\/tor-expert-bundle-[\w.-]+\.tar\.gz$/.test(url.pathname)
  )
    throw new Error('Invalid official Tor runtime URL');
  // dist only keeps recent releases. The official archive preserves identical
  // pinned bytes after rotation; the same trusted size and SHA-256 apply.
  const official = [url.href, 'https://archive.torproject.org/tor-package-archive' + url.pathname];
  if (mirror === 'cn') {
    return [
      'https://mirrors.tuna.tsinghua.edu.cn/torproject' + url.pathname,
      'https://mirror.oldsql.cc/tor' + url.pathname,
      ...official,
    ];
  }
  return official;
}
async function prepareTor(
  platform = process.platform,
  arch = process.arch,
  destination,
  options = {},
) {
  const key = platform + '-' + arch,
    asset = lock.targets[key];
  if (!asset) throw new Error('Tor runtime is unavailable for ' + key);
  const directory =
    destination ||
    path.resolve(
      __dirname,
      '../../assets/tor',
      { win32: 'win', darwin: 'mac', linux: 'linux' }[platform] + '-' + arch,
    );
  const binary = path.join(directory, 'tor', platform === 'win32' ? 'tor.exe' : 'tor');
  if (
    (await fs.readFile(path.join(directory, '.cibyp-ready'), 'utf8').catch(() => '')) ===
      asset.sha256 &&
    (await fs.stat(binary).catch(() => null))
  )
    return directory;
  await fs.mkdir(directory, { recursive: true });
  const archive = path.join(directory, 'bundle.tar.gz');
  const candidates = torSources(asset, { mirror: options.mirror });
  try {
    await downloadVerified(asset, archive, {
      candidates,
      concurrency: 4,
      ...(options.fetchFile ? { fetchFile: options.fetchFile } : {}),
    });
    await require('tar').x({
      file: archive,
      cwd: directory,
      filter: (name) => !path.isAbsolute(name) && !name.split(/[\\/]/).includes('..'),
    });
    if (!(await fs.stat(binary)).isFile()) throw new Error('Tor executable is missing');
    if (platform !== 'win32') await fs.chmod(binary, 0o755);
    // Prune unused tor-gencert binary (~5.9 MB)
    await fs
      .rm(path.join(directory, 'tor', platform === 'win32' ? 'tor-gencert.exe' : 'tor-gencert'), {
        force: true,
      })
      .catch(() => {});
    await fs.writeFile(path.join(directory, '.cibyp-ready'), asset.sha256);
    return directory;
  } finally {
    await fs.rm(archive, { force: true });
  }
}
module.exports = { prepareTor, torSources };
