const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const asar = require('@electron/asar');
const {
  DEPS_MANIFEST,
  materializeCodeOSSDependencies,
  verifyCodeOSSDependencies,
  pruneCodeOSSBloat,
} = require('../../scripts/lib/codeoss-runtime.cjs');

test('Code-OSS materialization unpacks physical modules, deduplicates ASAR, and verifies integrity across targets', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-codeoss-copy-'));
  try {
    const input = path.join(directory, 'source');
    await fs.mkdir(path.join(input, 'semver'), { recursive: true });
    await fs.mkdir(path.join(input, '@vscode/native'), { recursive: true });
    await fs.writeFile(
      path.join(input, 'semver/package.json'),
      JSON.stringify({ name: 'semver', main: 'index.js' }),
    );
    await fs.writeFile(
      path.join(input, 'semver/index.js'),
      'module.exports = { valid: () => "1.2.3" };',
    );
    await fs.writeFile(path.join(input, 'semver/LICENSE.txt'), 'license fixture');
    await fs.writeFile(path.join(input, '@vscode/native/binding.node'), 'native fixture');
    const archive = path.join(directory, 'node_modules.asar');
    await asar.createPackageWithOptions(input, archive, { unpack: '**/*.node' });

    for (const [osName, arch] of [
      ['win', 'x64'],
      ['win', 'arm64'],
      ['mac', 'x64'],
      ['mac', 'arm64'],
      ['linux', 'x64'],
      ['linux', 'arm64'],
    ]) {
      const target = path.join(directory, 'components/codeoss', `${osName}-${arch}`, 'app');
      await fs.mkdir(path.join(target, 'extensions/mermaid-markdown-features'), {
        recursive: true,
      });
      await fs.writeFile(
        path.join(target, 'extensions/mermaid-markdown-features/bundle.js'),
        'mermaid bloat',
      );
      await fs.copyFile(archive, path.join(target, 'node_modules.asar'));
      await fs.cp(archive + '.unpacked', path.join(target, 'node_modules.asar.unpacked'), {
        recursive: true,
      });

      const count = materializeCodeOSSDependencies(target);
      pruneCodeOSSBloat(target);
      assert.equal(count, 4, `${osName}-${arch}`);
      assert.equal(verifyCodeOSSDependencies(target), 4, `${osName}-${arch}`);

      // Deduplicated: redundant archive & unpacked duplicate are removed, lightweight manifest remains
      await assert.rejects(fs.stat(path.join(target, 'node_modules.asar')), { code: 'ENOENT' });
      await assert.rejects(fs.stat(path.join(target, 'node_modules.asar.unpacked')), {
        code: 'ENOENT',
      });
      await assert.rejects(fs.stat(path.join(target, 'extensions/mermaid-markdown-features')), {
        code: 'ENOENT',
      });
      assert.ok((await fs.stat(path.join(target, DEPS_MANIFEST))).isFile());

      await fs.writeFile(
        path.join(target, 'main.mjs'),
        'import semver from "semver"; console.log(semver.valid("1.2.3"));',
      );
      assert.equal(
        await fs.readFile(path.join(target, 'node_modules/semver/LICENSE.txt'), 'utf8'),
        'license fixture',
      );
      assert.equal(
        await fs.readFile(path.join(target, 'node_modules/@vscode/native/binding.node'), 'utf8'),
        'native fixture',
      );
      const result = spawnSync(process.execPath, [path.join(target, 'main.mjs')], {
        cwd: target,
        encoding: 'utf8',
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), '1.2.3');
    }
  } finally {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('standalone Code-OSS ESM resolves archived packages without development dependencies and detects tampering', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cibyp-codeoss-deps-'));
  try {
    const input = path.join(directory, 'source');
    await fs.mkdir(path.join(input, 'semver'), { recursive: true });
    await fs.mkdir(path.join(input, '@vscode/native'), { recursive: true });
    await fs.writeFile(
      path.join(input, 'semver/package.json'),
      JSON.stringify({ name: 'semver', main: 'index.js' }),
    );
    await fs.writeFile(
      path.join(input, 'semver/index.js'),
      'module.exports = { valid: () => "1.2.3" };',
    );
    await fs.writeFile(path.join(input, '@vscode/native/binding.node'), 'unpacked native fixture');
    await asar.createPackageWithOptions(input, path.join(directory, 'node_modules.asar'), {
      unpack: '**/*.node',
    });
    const entry = path.join(directory, 'main.mjs');
    await fs.writeFile(entry, 'import semver from "semver"; console.log(semver.valid("1.2.3"));');
    const execute = () =>
      spawnSync(process.execPath, [entry], { cwd: directory, encoding: 'utf8' });
    const missing = execute();
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /Cannot find package 'semver'/);

    assert.equal(materializeCodeOSSDependencies(directory, { pruneArchive: false }), 3);
    const ready = execute();
    assert.equal(ready.status, 0, ready.stderr);
    assert.equal(ready.stdout.trim(), '1.2.3');
    assert.equal(
      await fs.readFile(path.join(directory, 'node_modules/@vscode/native/binding.node'), 'utf8'),
      'unpacked native fixture',
    );

    await fs.writeFile(path.join(directory, 'node_modules/semver/index.js'), 'incomplete');
    assert.throws(() => verifyCodeOSSDependencies(directory), /dependency missing or incomplete/);
    materializeCodeOSSDependencies(directory, { pruneArchive: true });
    await fs.unlink(path.join(directory, 'node_modules/@vscode/native/binding.node'));
    assert.throws(() => verifyCodeOSSDependencies(directory), /dependency missing or incomplete/);
  } finally {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    await fs.rm(directory, { recursive: true, force: true });
  }
});
