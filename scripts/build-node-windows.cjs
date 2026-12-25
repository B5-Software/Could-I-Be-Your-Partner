/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

// Optional Windows x64 runtime. Build with the Node-supported VS C++ / LLVM
// toolset, NASM and Python. The standard CLI still works without a source build.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const lock = require('../build/cli/node-runtime.json');
const source = lock.windowsSource;
const cache = path.resolve(__dirname, '../.cache/n24');
const dir = path.join(cache, 'node-v' + lock.version);
const archive = dir + '.tar.xz';
const threadFile = path.join(dir, 'deps/uv/src/win/thread.c');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function patchWindowsStack(bytes) {
  if (hash(bytes) !== source.threadSha256) throw Error('Unexpected upstream libuv thread source');
  // Preserve the requested stack capacity and let guard pages commit it as
  // needed. Zero-sized stacks must continue to use the executable defaults.
  const patched = bytes.toString().replace('CREATE_SUSPENDED,',
    'CREATE_SUSPENDED | (stack_size ? STACK_SIZE_PARAM_IS_A_RESERVATION : 0),');
  if (hash(patched) !== source.patchedThreadSha256) throw Error('Unexpected libuv patch result');
  return patched;
}

function run(file, args, cwd = dir) {
  const result = spawnSync(file, args, { cwd, stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0)
    throw result.error || Error(file + ' failed (' + result.status + ')');
}

async function main() {
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw Error('Windows x64 host required');
  fs.mkdirSync(cache, { recursive: true });
  const { prepareCLI, checksum } = require('./prepare-cli');
  if (!fs.existsSync(archive)) {
    const response = await fetch('https://nodejs.org/dist/v' + lock.version + '/' + path.basename(archive), {
      signal: AbortSignal.timeout(300000),
    });
    if (!response.ok) throw Error('Node source HTTP ' + response.status);
    await pipeline(response.body, fs.createWriteStream(archive + '.partial'));
    if ((await checksum(archive + '.partial')) !== source.sha256)
      throw Error('Node source checksum mismatch');
    fs.renameSync(archive + '.partial', archive);
  }
  if ((await checksum(archive)) !== source.sha256) throw Error('Node source checksum mismatch');
  if (!process.argv.includes('--stage-built')) {
    if (!fs.existsSync(threadFile)) {
      run('tar.exe', ['-xf', archive, '--exclude', '*/test/fixtures/*'], cache);
    }
    const current = fs.readFileSync(threadFile);
    if (hash(current) !== source.patchedThreadSha256) fs.writeFileSync(threadFile, patchWindowsStack(current));
    run('cmd.exe', ['/d', '/c', 'vcbuild.bat', 'x64', 'release', 'clang-cl', 'full-icu', 'no-cctest']);
  }
  if (hash(fs.readFileSync(threadFile)) !== source.patchedThreadSha256)
    throw Error('Build does not have the expected Windows stack patch');
  const binary = path.join(dir, 'out/Release/node.exe');
  if (fs.statSync(binary).mtimeMs < fs.statSync(threadFile).mtimeMs)
    throw Error('Stale Node executable. Rebuild before staging');
  run(binary, ['--optimize-for-size', '-e', [
    "const assert = require('node:assert/strict')",
    "assert.equal(process.versions.node, '" + lock.version + "')",
    "assert.equal(process.arch, 'x64')",
    "assert.equal(Intl.DateTimeFormat.supportedLocalesOf(['de','zh-CN']).length, 2)",
    "assert.ok(WebAssembly.validate(new Uint8Array([0,97,115,109,1,0,0,0])))",
    "require('node:fs').promises.readFile('LICENSE').then(b => assert.ok(b.length))",
  ].join(';')]);
  const destination = await prepareCLI('win32', 'x64', { sourceBuild: { binary, license: path.join(dir, 'LICENSE') } });
  console.log('Installed project-local Windows runtime in ' + destination);
}

module.exports = { patchWindowsStack };
if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
