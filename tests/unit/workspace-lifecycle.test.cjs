/* SPDX-License-Identifier: GPL-3.0-or-later */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WorkspaceLifecycle } = require('../../src/main/services/workspace-lifecycle');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-lifecycle-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspaces = path.join(root, 'workspaces');
  fs.mkdirSync(workspaces);
  const service = new WorkspaceLifecycle({
    root: workspaces,
    file: path.join(root, 'registry.json'),
  });
  const create = (name) => {
    const directory = path.join(workspaces, name);
    fs.mkdirSync(directory);
    service.register(directory);
    return directory;
  };
  return { root, workspaces, service, create };
}
test('new empty workspaces use the chat title, disambiguate collisions, and skip files already in use', async (t) => {
  const { service, create, workspaces } = fixture(t);
  const initial = create('initial');
  const titled = await service.rename(initial, 'Research notes', { beforeUse: true });
  assert.equal(titled.path, path.join(workspaces, 'Research-notes'));
  assert.equal(fs.existsSync(initial), false);
  assert.equal(fs.lstatSync(titled.path).isSymbolicLink(), false);
  const second = await service.rename(create('second'), 'Research notes', { beforeUse: true });
  assert.match(path.basename(second.path), /^Research-notes-[a-f0-9]{6}$/);
  const concurrent = await Promise.all(
    ['concurrent-a', 'concurrent-b'].map((id) =>
      service.rename(create(id), 'Simultaneous notes', { beforeUse: true }),
    ),
  );
  assert.equal(new Set(concurrent.map((result) => result.path)).size, 2);
  assert.ok(concurrent.every((result) => fs.existsSync(result.path)));
  const linked = create('already-used');
  fs.writeFileSync(path.join(linked, 'report.txt'), 'published artifact');
  assert.equal((await service.rename(linked, 'Other title', { beforeUse: true })).ok, false);
  assert.equal(fs.readFileSync(path.join(linked, 'report.txt'), 'utf8'), 'published artifact');
  const withAttach = create('first-turn-attach');
  fs.writeFileSync(path.join(withAttach, 'photo.png'), 'img');
  const renamedAttach = await service.rename(withAttach, 'Photo review', {
    beforeUse: true,
    allowInitialAttachments: true,
  });
  assert.equal(renamedAttach.ok, true);
  assert.equal(renamedAttach.method, 'initial-rename');
  assert.equal(fs.existsSync(withAttach), false);
  assert.equal(fs.readFileSync(path.join(renamedAttach.path, 'photo.png'), 'utf8'), 'img');
});
test('workspace explicit renames rename directories directly without creating symlinks', async (t) => {
  const { service, create, root, workspaces } = fixture(t),
    original = create('deadbeef01234567');
  fs.writeFileSync(path.join(original, 'report.txt'), 'artifact');
  assert.equal((await service.inspect(original)).needsNaming, true);
  const first = await service.rename(original, '月度分析');
  assert.equal(first.method, 'direct-rename');
  assert.equal(first.path, path.join(workspaces, '月度分析'));
  assert.equal(first.displayPath, first.path);
  assert.equal(fs.existsSync(original), false);
  assert.equal(fs.lstatSync(first.path).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(path.join(first.path, 'report.txt'), 'utf8'), 'artifact');
  const second = await service.rename(first.path, '预算规划');
  assert.equal(second.method, 'direct-rename');
  assert.equal(second.path, path.join(workspaces, '预算规划'));
  assert.equal(fs.existsSync(first.path), false);
  assert.equal(fs.lstatSync(second.path).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(path.join(second.path, 'report.txt'), 'utf8'), 'artifact');
  const restart = new WorkspaceLifecycle({
    root: workspaces,
    file: path.join(root, 'registry.json'),
  });
  assert.equal((await restart.inspect(second.path)).name, '预算规划');
  assert.equal((await restart.cleanup({ shutdown: true })).removed.length, 0);
  assert.equal((await service.rename(root, 'outside')).ok, false);
  await assert.rejects(service.rename(second.path, 'CON'), /descriptive/);
});
test('cleanup removes only owned empty directories, protecting active work, chats, hidden files and external paths', async (t) => {
  const { service, create, root } = fixture(t);
  const empty = create('empty'),
    active = create('active'),
    chat = create('chat'),
    files = create('files'),
    hidden = create('hidden');
  service.activePaths = () => [active];
  service.retain(chat, true);
  fs.writeFileSync(path.join(files, 'report.md'), 'data');
  fs.writeFileSync(path.join(hidden, '.gitkeep'), '');
  service.register(root); // An invalid ownership record cannot authorize deleting its parent.
  assert.deepEqual((await service.cleanup()).removed, [empty]);
  assert.ok(fs.existsSync(active));
  assert.ok(fs.existsSync(chat));
  assert.ok(fs.existsSync(files));
  assert.ok(fs.existsSync(hidden));
  service.busyPaths = () => [active];
  assert.equal((await service.cleanup({ shutdown: true })).removed.length, 0);
  service.busyPaths = () => [];
  service.retain(chat, false);
  assert.deepEqual(
    new Set((await service.cleanup({ shutdown: true })).removed),
    new Set([active, chat]),
  );
});
test('rename persistence failure rolls storage back without losing artifacts', async (t) => {
  const { service, create } = fixture(t),
    stable = create('rollback');
  fs.writeFileSync(path.join(stable, 'keep.txt'), 'keep');
  service.save = () => {
    throw new Error('disk full');
  };
  await assert.rejects(service.rename(stable, 'report'), /disk full/);
  assert.equal(fs.readFileSync(path.join(stable, 'keep.txt'), 'utf8'), 'keep');
  assert.ok(!fs.lstatSync(stable).isSymbolicLink());
  assert.equal(service.locks.size, 0);
});

test('cleanup never traverses a replaced workspace junction to mutate external history', async (t) => {
  const { service, create, root } = fixture(t);
  const stable = create('replaced');
  const outside = path.join(root, 'user-project');
  const history = path.join(outside, '.cibyp-code-history');
  fs.mkdirSync(history, { recursive: true });
  const indexFile = path.join(history, 'index.json');
  const original = JSON.stringify({ version: 2, entries: {} });
  fs.writeFileSync(indexFile, original);
  fs.rmdirSync(stable);
  fs.symlinkSync(outside, stable, process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual((await service.cleanup({ shutdown: true })).removed, []);
  assert.equal(fs.readFileSync(indexFile, 'utf8'), original);
  assert.ok(fs.lstatSync(stable).isSymbolicLink());
});
test('legacy cleanup requires readable history and never touches a referenced or user-named workspace', async (t) => {
  const { service, root, workspaces } = fixture(t),
    history = path.join(root, 'history');
  fs.mkdirSync(history);
  const empty = path.join(workspaces, 'abcdef0123456789'),
    used = path.join(workspaces, '1234567890abcdef'),
    user = path.join(workspaces, 'my-project');
  for (const directory of [empty, used, user]) fs.mkdirSync(directory);
  fs.writeFileSync(
    path.join(history, 'chat.json'),
    JSON.stringify({ workspacePath: used, messages: [{ role: 'user', content: 'hello' }] }),
  );
  await service.adoptLegacy([history]);
  assert.deepEqual((await service.cleanup()).removed, [empty]);
  assert.ok(fs.existsSync(used));
  assert.ok(fs.existsSync(user));
});

test('startup recovers a crash between directory rename and registry persistence without creating symlinks', async (t) => {
  const { service, create, root, workspaces } = fixture(t),
    original = create('recover');
  fs.writeFileSync(path.join(original, 'keep.txt'), 'safe');
  const destination = path.join(workspaces, 'Recovered-123456');
  service.record(original).pendingRename = {
    from: original,
    to: destination,
    name: 'Recovered',
    direct: true,
  };
  service.save();
  fs.renameSync(original, destination);
  const restarted = new WorkspaceLifecycle({
    root: workspaces,
    file: path.join(root, 'registry.json'),
  });
  await restarted.recover();
  assert.equal(fs.existsSync(original), false);
  assert.equal(fs.readFileSync(path.join(destination, 'keep.txt'), 'utf8'), 'safe');
  assert.equal((await restarted.inspect(destination)).name, 'Recovered');
  assert.ok(!restarted.record(destination).pendingRename);
});

test('VM imported automatic workspaces directly rename host storage and update VM mount mapping without symlinks', async (t) => {
  const { service, create } = fixture(t),
    host = create('host-import');
  delete service.records[host];
  const guest = '/workspace/_external/host-import';
  let guestFiles = [{ filename: 'artifact.md' }];
  service.vm = {
    _externMounts: new Map([[host, guest]]),
    instance: {
      state: 'ready',
      sftp: async () => ({
        readdir: async (directory) => {
          assert.equal(directory, guest);
          return guestFiles;
        },
      }),
    },
  };
  service.register(guest, 'vm', host);
  assert.equal((await service.inspect(guest)).needsNaming, true);
  const named = await service.rename(guest, '研究笔记');
  assert.equal(named.method, 'direct-rename');
  assert.equal(named.path, guest);
  assert.equal(fs.existsSync(host), false);
  assert.equal(fs.lstatSync(named.displayPath).isSymbolicLink(), false);
  assert.equal(service.vm._externMounts.get(named.displayPath), guest);
  assert.equal(service.vm._externMounts.has(host), false);
  fs.writeFileSync(
    path.join(named.displayPath, 'artifact.md'),
    'VM pull writes directly to renamed host dir',
  );
  assert.equal(
    fs.readFileSync(path.join(named.displayPath, 'artifact.md'), 'utf8'),
    'VM pull writes directly to renamed host dir',
  );
  assert.equal((await service.cleanup({ shutdown: true })).removed.length, 0);
  guestFiles = [];
});

test('empty Code history indexes do not keep a never-used automatic workspace alive', async (t) => {
  const { service, create } = fixture(t),
    workspace = create('empty-code'),
    history = path.join(workspace, '.cibyp-code-history');
  fs.mkdirSync(history);
  fs.writeFileSync(path.join(history, 'index.json'), JSON.stringify({ version: 2, entries: {} }));
  assert.deepEqual((await service.cleanup({ shutdown: true })).removed, [workspace]);
  assert.ok(!fs.existsSync(workspace));
});

test('direct guest storage renames directly without creating guest symlinks', async (t) => {
  const { service, root } = fixture(t),
    guestRoot = path.join(root, 'guest');
  fs.mkdirSync(guestRoot);
  const guest = '/workspace/direct';
  const actual = path.join(guestRoot, 'direct');
  fs.mkdirSync(actual);
  fs.writeFileSync(path.join(actual, 'report.md'), 'guest artifact');
  const physical = (remote) => path.join(guestRoot, path.posix.relative('/workspace', remote));
  const sftp = {
    readdir: (remote) => fs.promises.readdir(physical(remote)),
    lstat: (remote) => fs.promises.lstat(physical(remote)),
    rename: (from, to) => fs.promises.rename(physical(from), physical(to)),
    rmdir: (remote) => fs.promises.rmdir(physical(remote)),
    unlink: (remote) =>
      process.platform === 'win32'
        ? fs.promises.rmdir(physical(remote))
        : fs.promises.unlink(physical(remote)),
    symlink: async () => {
      throw new Error('direct rename must not create symlinks');
    },
  };
  service.vm = {
    runtime: { vm: { workspaceMount: '/workspace' } },
    instance: { state: 'ready', sftp: async () => sftp },
  };
  service.register(guest, 'vm');
  const named = await service.rename(guest, '报告');
  assert.equal(named.method, 'direct-rename');
  assert.equal(named.path, '/workspace/报告');
  assert.equal(fs.existsSync(actual), false);
  assert.equal(fs.readFileSync(physical(named.path + '/report.md'), 'utf8'), 'guest artifact');
  assert.equal((await service.inspect(named.path)).name, '报告');
  const again = await service.rename(named.path, '最终报告');
  assert.equal(again.path, '/workspace/最终报告');
  assert.equal(fs.existsSync(physical(named.path)), false);
  assert.equal(fs.readFileSync(physical(again.path + '/report.md'), 'utf8'), 'guest artifact');
});
