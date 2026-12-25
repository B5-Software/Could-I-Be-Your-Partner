/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'dist', 'rust-core'));
const manifestPath = path.join(root, 'native', 'baby', 'Cargo.toml');
const ext = process.platform === 'win32' ? '.exe' : '';
const backendName = 'cibyp-backend-rs' + ext;
const tuiName = 'cibyp-tui-rs' + ext;

execFileSync(
  'cargo',
  [
    'build',
    '--release',
    '--manifest-path',
    manifestPath,
    '--bin',
    'cibyp-backend-rs',
    '--bin',
    'cibyp-tui-rs',
  ],
  { cwd: root, stdio: 'inherit' },
);

const targetDir = path.join(root, 'native', 'baby', 'target', 'release');
const srcBackend = path.join(targetDir, backendName);
const srcTui = path.join(targetDir, tuiName);
if (!fs.existsSync(srcBackend)) throw new Error('Missing built binary: ' + srcBackend);

function safeReplaceFile(src, dst) {
  const dir = path.dirname(dst);
  const base = path.basename(dst);
  for (const name of fs.readdirSync(dir)) {
    if (name.startsWith(base + '.old-')) {
      try {
        fs.unlinkSync(path.join(dir, name));
      } catch {
        /* still locked by older running process */
      }
    }
  }
  try {
    fs.copyFileSync(src, dst);
  } catch (err) {
    if (err && (err.code === 'EBUSY' || err.code === 'EPERM') && fs.existsSync(dst)) {
      fs.renameSync(dst, path.join(dir, `${base}.old-${Date.now()}`));
      fs.copyFileSync(src, dst);
    } else {
      throw err;
    }
  }
}

fs.mkdirSync(out, { recursive: true });
const dstBackend = path.join(out, backendName);
const dstTui = path.join(out, tuiName);
safeReplaceFile(srcBackend, dstBackend);
if (fs.existsSync(srcTui)) safeReplaceFile(srcTui, dstTui);

const probeOut = execFileSync(dstBackend, ['--probe'], {
  encoding: 'utf8',
  windowsHide: true,
}).trim();
const probe = JSON.parse(probeOut);
if (!probe?.ok || probe.engine !== 'rust') {
  throw new Error('Built Rust backend failed --probe: ' + probeOut);
}

const sha256 = crypto.createHash('sha256').update(fs.readFileSync(dstBackend)).digest('hex');
const tuiSha256 = fs.existsSync(dstTui)
  ? crypto.createHash('sha256').update(fs.readFileSync(dstTui)).digest('hex')
  : null;
let revision = null;
let dirty = true;
try {
  revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  dirty = !!execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim();
} catch {
  /* ignore */
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const manifest = {
  protocol: 2,
  engine: 'rust',
  version: probe.version || pkg.version,
  capabilitiesVersion: probe.capabilitiesVersion || 1,
  platform: process.platform,
  arch: process.arch,
  binary: backendName,
  sha256,
  bytes: fs.statSync(dstBackend).size,
  tuiBinary: tuiSha256 ? tuiName : null,
  tuiSha256,
  source: { revision, dirty },
  builtAt: new Date().toISOString(),
};
fs.writeFileSync(path.join(out, 'rust-manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(
  `Rust core: ${out} (${backendName} ${manifest.bytes} bytes, sha256=${sha256.slice(0, 12)})`,
);
