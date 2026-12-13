/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  stripLeanCommentsAndStrings,
  analyzeLeanSafety,
  buildSandboxedEnv,
} = require('../../src/main/services/lean4/sandbox');
const {
  releaseAssetName,
  buildDownloadUrl,
  buildMirrorChain,
  findToolchainRoot,
  validateArchiveHeader,
  probeBinaryVersionDetailed,
  extractArchiveHost,
} = require('../../src/main/services/lean4/toolchain');
const { Lean4LspWorker, resolveThreads } = require('../../src/main/services/lean4/worker-pool');
const { Lean4Service, parseLeanJsonDiagnostics } = require('../../src/main/services/lean4');

test('Lean 4 static sandbox strips comments/strings and blocks unsafe/FFI/IO escapes', () => {
  const safeCode = `
    -- unsafe IO.Process @[extern "evil"]
    /- nested /- IO.FS.readFile -/ sorry -/
    def msg : String := "unsafe run_cmd @[extern] sorry"
    theorem add_comm_ex (a b : Nat) : a + b = b + a := Nat.add_comm a b
  `;
  const stripped = stripLeanCommentsAndStrings(safeCode);
  assert.ok(!stripped.includes('IO.Process'));
  assert.ok(!stripped.includes('IO.FS'));
  const safeRes = analyzeLeanSafety(safeCode, { sandbox: true });
  assert.equal(safeRes.safe, true);
  assert.equal(safeRes.hasSorry, false);
  assert.deepEqual(safeRes.violations, []);

  for (const [label, snippet, expectedId] of [
    ['extern FFI', '@[extern "system"] opaque evil : String -> IO Unit', 'ffi-extern'],
    ['unsafe keyword', 'unsafe def castBad : Nat := 0', 'unsafe-keyword'],
    ['IO.Process', 'def run := IO.Process.output { cmd := "sh" }', 'io-process'],
    ['meta run_cmd', 'run_cmd Lean.Elab.Command.liftIO (pure ())', 'meta-io-escape'],
    ['parent import', 'import ..secret.Keys', 'path-traversal-import'],
  ]) {
    const r = analyzeLeanSafety(snippet, { sandbox: true });
    assert.equal(r.safe, false, `expected ${label} to be blocked`);
    assert.ok(
      r.violations.some((v) => v.id === expectedId),
      `expected violation ${expectedId} for ${label}`,
    );
  }

  const sorryRes = analyzeLeanSafety('theorem t : True := by sorry', { sandbox: true });
  assert.equal(sorryRes.safe, true);
  assert.equal(sorryRes.hasSorry, true);

  const unsandboxed = analyzeLeanSafety('unsafe def okWhenDisabled : Nat := 1', { sandbox: false });
  assert.equal(unsandboxed.safe, true);
});

test('Lean 4 sandboxed env strips host secrets and isolates temp/home paths', () => {
  const prevSecret = process.env.CIBYP_TEST_SECRET_TOKEN;
  process.env.CIBYP_TEST_SECRET_TOKEN = 'super-secret';
  try {
    const scratch = path.join(os.tmpdir(), 'cibyp-lean4-env-test');
    const env = buildSandboxedEnv('/opt/lean4/bin', scratch);
    assert.equal(env.HOME, scratch);
    assert.equal(env.TMPDIR, scratch);
    assert.equal(env.CIBYP_TEST_SECRET_TOKEN, undefined);
    assert.ok(env.PATH.includes('/opt/lean4/bin'));
  } finally {
    if (prevSecret === undefined) delete process.env.CIBYP_TEST_SECRET_TOKEN;
    else process.env.CIBYP_TEST_SECRET_TOKEN = prevSecret;
  }
});

test('Lean 4 release asset URLs and diagnostic parser work across platforms', () => {
  assert.equal(releaseAssetName('v4.19.0', 'win32', 'x64'), 'lean-4.19.0-windows.zip');
  assert.equal(
    releaseAssetName('v4.19.0', 'darwin', 'arm64'),
    'lean-4.19.0-darwin_aarch64.tar.zst',
  );
  assert.equal(releaseAssetName('v4.19.0', 'linux', 'x64'), 'lean-4.19.0-linux.tar.zst');
  assert.equal(releaseAssetName('v4.19.0', 'linux', 'arm64'), 'lean-4.19.0-linux_aarch64.tar.zst');
  const cn = buildDownloadUrl('4.19.0', 'linux', 'x64', 'cn');
  assert.ok(
    cn.url.startsWith(
      'https://gh-proxy.com/https://github.com/leanprover/lean4/releases/download/v4.19.0/',
    ),
  );
  assert.ok(resolveThreads(0) >= 2);
  assert.equal(resolveThreads(6), 6);

  const diags = parseLeanJsonDiagnostics(
    '{"severity":"error","pos":{"line":3,"column":4},"endPos":{"line":3,"column":9},"data":"type mismatch"}\n' +
      "Main.lean:7:2: warning: declaration uses 'sorry'",
    '',
  );
  assert.equal(diags.length, 2);
  assert.equal(diags[0].severity, 'error');
  assert.equal(diags[0].line, 3);
  assert.equal(diags[0].col, 5);
  assert.equal(diags[1].severity, 'warning');
  assert.equal(diags[1].line, 7);
});

test('Lean 4 persistent warm LSP worker reuses process, maps diagnostics, and recovers from timeout', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-lean4-lsp-'));
  const mockServer = path.join(dir, 'mock-lean-server.js');
  fs.writeFileSync(
    mockServer,
    `
      let buf = Buffer.alloc(0);
      function send(obj) {
        const body = Buffer.from(JSON.stringify(obj), 'utf8');
        process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n'), body]));
      }
      process.stdin.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (true) {
          const sep = buf.indexOf('\\r\\n\\r\\n');
          if (sep === -1) break;
          const m = /Content-Length:\\s*(\\d+)/i.exec(buf.slice(0, sep).toString('ascii'));
          if (!m) { buf = buf.slice(sep + 4); continue; }
          const len = parseInt(m[1], 10);
          if (buf.length < sep + 4 + len) break;
          const msg = JSON.parse(buf.slice(sep + 4, sep + 4 + len).toString('utf8'));
          buf = buf.slice(sep + 4 + len);
          if (msg.method === 'initialize') {
            send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: {} } });
          } else if (msg.method === 'textDocument/didOpen') {
            const { uri, text } = msg.params.textDocument;
            if (text.includes('__HANG__')) return;
            const diagnostics = [];
            if (text.includes('__FAIL__')) {
              diagnostics.push({
                severity: 1,
                range: { start: { line: 0, character: 2 }, end: { line: 0, character: 10 } },
                message: 'unknown identifier foo (pid=' + process.pid + ')',
              });
            } else {
              diagnostics.push({
                severity: 3,
                range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
                message: 'ok pid=' + process.pid,
              });
            }
            send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics } });
            send({ jsonrpc: '2.0', method: '$/lean/fileProgress', params: { textDocument: { uri }, processing: [] } });
          }
        }
      });
    `,
    'utf8',
  );

  const worker = new Lean4LspWorker({
    location: 'host',
    leanBin: process.execPath,
    prefixArgs: [mockServer],
    binDir: path.dirname(process.execPath),
    scratchDir: path.join(dir, 'scratch'),
    threads: 2,
    memoryMB: 512,
    sandbox: false,
  });

  try {
    const r1 = await worker.check('theorem a : True := trivial', { timeoutMs: 5000 });
    assert.equal(r1.engine, 'lsp-warm');
    assert.equal(r1.diagnostics.length, 1);
    assert.equal(r1.diagnostics[0].severity, 'info');
    const pid1 = r1.diagnostics[0].message;

    // Second check must reuse the warm process (same PID!)
    const r2 = await worker.check('__FAIL__', { timeoutMs: 5000 });
    assert.equal(r2.diagnostics[0].severity, 'error');
    assert.equal(r2.diagnostics[0].col, 3);
    assert.ok(r2.diagnostics[0].message.includes(pid1.replace('ok ', '')));

    // Timeout kills the hung worker cleanly
    await assert.rejects(() => worker.check('__HANG__', { timeoutMs: 250 }), /timed out/i);
    assert.equal(worker.ready, false);

    // Next check respawns a brand new worker with a fresh PID
    const r3 = await worker.check('theorem b : True := trivial', { timeoutMs: 5000 });
    assert.equal(r3.diagnostics.length, 1);
    assert.notEqual(r3.diagnostics[0].message, pid1);
  } finally {
    worker.dispose();
    await new Promise((r) => setTimeout(r, 80));
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch {
      /* ignore Windows handle release delay */
    }
  }
});

test('Lean4Service blocks sandbox escapes before invoking toolchain and handles empty code', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-lean4-svc-'));
  const svc = new Lean4Service({
    getSettings: () => ({ lean4: { enabled: true, sandbox: true } }),
    getUserDataPath: () => dir,
  });
  try {
    const empty = await svc.check({ code: '   ' });
    assert.equal(empty.ok, false);

    const blocked = await svc.check({ code: 'unsafe def bypass : Nat := 42' });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.sandboxBlocked, true);
    assert.equal(blocked.verified, false);
  } finally {
    svc.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Lean 4 toolchain validator, nested root finder, mirror fallback, and zip extractor', async () => {
  assert.deepEqual(buildMirrorChain('cn'), ['cn', 'cn2', 'official']);
  assert.deepEqual(buildMirrorChain('official'), ['official']);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-lean4-extract-'));
  try {
    // Reject HTML error page pretending to be a .zip
    const fakeHtmlZip = path.join(dir, 'bad.zip');
    fs.writeFileSync(
      fakeHtmlZip,
      '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>' + ' '.repeat(1200),
    );
    assert.throws(() => validateArchiveHeader(fakeHtmlZip), /error page/i);

    // Reject truncated non-zip binary
    const badBinZip = path.join(dir, 'corrupt.zip');
    fs.writeFileSync(badBinZip, Buffer.alloc(2048, 0x00));
    assert.throws(() => validateArchiveHeader(badBinZip), /invalid header/i);

    // Verify nested root discovery (depth 2)
    const ext = process.platform === 'win32' ? '.exe' : '';
    const nested = path.join(dir, 'stage', 'outer', 'lean-4.19.0-test', 'bin');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, `lean${ext}`), 'stub');
    assert.equal(
      findToolchainRoot(path.join(dir, 'stage'), 3),
      path.join(dir, 'stage', 'outer', 'lean-4.19.0-test'),
    );

    // Verify diagnostic details on missing binary
    const missingProbe = probeBinaryVersionDetailed(path.join(dir, 'does-not-exist'));
    assert.equal(missingProbe.ok, false);
    assert.match(missingProbe.reason, /not found/i);

    // Create a real zip archive containing lean-4.19.0-test/bin/lean(.exe) and test extractArchiveHost
    const srcTree = path.join(dir, 'pkg', 'lean-4.19.0-test', 'bin');
    fs.mkdirSync(srcTree, { recursive: true });
    fs.writeFileSync(path.join(srcTree, `lean${ext}`), require('node:crypto').randomBytes(4096));
    const zipPath = path.join(dir, 'lean-test.zip');
    const destDir = path.join(dir, 'installed');
    const { spawnSync } = require('node:child_process');
    const zipped =
      process.platform === 'win32'
        ? spawnSync(
            'tar.exe',
            ['-a', '-cf', zipPath, '-C', path.join(dir, 'pkg'), 'lean-4.19.0-test'],
            { windowsHide: true },
          )
        : spawnSync('zip', ['-qr', zipPath, 'lean-4.19.0-test'], { cwd: path.join(dir, 'pkg') });
    if (zipped.status === 0 && fs.existsSync(zipPath)) {
      await extractArchiveHost(zipPath, destDir);
      assert.equal(fs.existsSync(path.join(destDir, 'bin', `lean${ext}`)), true);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
