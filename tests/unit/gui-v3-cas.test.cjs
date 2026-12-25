/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { handlePanelsOp, createPanelsState } = require('../../src/gui-v3/panels-bridge.cjs');
const { publishCas } = require('../../src/gui-v3/cas.cjs');
const { sample2d } = require('../../src/shared/cas/scene');

function panel(t, events = true) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'cibyp-cas-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handlers = new Map(),
    writes = [],
    panelsState = createPanelsState();
  const write = (data) => writes.push(JSON.parse(JSON.stringify(data)));
  const { session } = require('../../src/main/ipc/cas')({
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
    fs,
    path,
    publishEvent(channel, payload) {
      assert.equal(channel, 'cas:state');
      if (events) publishCas(panelsState, write, payload);
    },
  });
  const ctx = {
    call(method, channel, ...args) {
      assert.equal(method, 'ipc:invoke');
      return handlers.get(channel)(null, ...args);
    },
    write,
    panelsState,
    getKey: () => 'test',
    getMode: () => 'chat',
    getWorkspace: () => root,
  };
  async function run(op, msg = {}) {
    const n = writes.length;
    assert.ok(await handlePanelsOp('cas_' + op, msg, ctx));
    assert.equal(writes.length, n + 1, op + ' should publish one update');
    return writes.at(-1);
  }
  return { run, session, root, ctx, writes };
}

test('CAS real IPC and native events preserve notebook, tools, scene, styles and variables', async (t) => {
  const { run, ctx, writes } = panel(t);
  const a = await run('eval', { expr: '1/3 + 1/6' });
  assert.equal(a.scene.history[0].exact, '1/2');
  assert.equal(a.scene.history[0].numeric, '0.5');
  assert.ok(a.scene.history[0].latex.includes('frac'));
  assert.ok((await run('eval', { expr: 'sin(' })).error);
  await run('eval', { expr: 'k := 2' });
  await run('slider', { slider: { name: 'a', value: 1.5 } });
  const b = await run('plot', { expr: 'y=k*x+a;A=(1,2);Circle(A,2)' });
  assert.equal(b.tab, '2d');
  assert.equal(b.openPanel, true);
  assert.ok(b.scene.variables.length);
  assert.equal(b.scene.objects[0].paths[0].at(-1)[1], 21.5);
  assert.deepEqual(b.scene.objects[1].markers[0], [1, 2]);
  assert.ok(b.scene.objects[2].paths[0].length > 100);
  const c = await run('slider', { slider: { name: 'a', value: 3 } });
  assert.equal(c.scene.objects[0].paths[0].at(-1)[1], 23);
  const d = await run('style', { id: 'A', visible: false, color: '#aabbcc' });
  assert.equal(d.scene.objects[1].visible, false);
  assert.equal(d.scene.objects[1].color, '#aabbcc');
  await ctx.call('ipc:invoke', 'cas:plot', { expr: 'z=sin(x)*cos(y)' });
  assert.equal(writes.at(-1).tab, '3d');
  assert.ok(writes.at(-1).scene.objects[3].mesh.length > 2000);
  const e = await run('delete', { id: 'A' });
  assert.equal(e.scene.objects.length, 3);
  assert.equal((await run('clear')).scene.history.length, 2);
  assert.equal((await run('clear', { history: true })).scene.history.length, 0);
});

test('CAS scene fallback without events, save/load, SVG and LaTeX work across sessions', async (t) => {
  const { run, root } = panel(t, false);
  await run('eval', { expr: 'diff(x^2,x)' });
  assert.ok((await run('load')).scene.history[0].steps.length);
  await run('plot', { expr: 'x^2+y^2=9;Vector((1,2)); Integral(sin(x),0,3)' });
  const svg = fs.readFileSync((await run('export', { format: 'svg' })).path, 'utf8');
  assert.ok(svg.match(/<path/g).length > 40);
  assert.ok(
    fs
      .readFileSync((await run('export', { format: 'latex' })).path, 'utf8')
      .includes('diff(x^2,x)'),
  );
  const file = (await run('save')).path;
  const other = panel(t);
  const s = await other.run('open', { path: file });
  assert.equal(s.scene.objects.length, 3);
  const after = await other.run('plot', { expr: 'x^2' });
  assert.equal(after.scene.objects.length, 4);
  assert.equal(new Set(after.scene.objects.map((o) => o.id)).size, 4);
  const bad = path.join(root, 'bad.json');
  fs.writeFileSync(bad, '{"vars":{"k":"("}}');
  assert.ok((await other.run('open', { path: bad })).error);
  assert.equal((await other.run('load')).scene.objects.length, 4);
});

test('CAS sampler preserves discontinuities, features, viewport, tangents and polar paths', async (t) => {
  const { run } = panel(t);
  const { scene } = await run('plot', {
    expr: '1/x; x^2-4; Tangent(2,x^2); Curve(cos(t),sin(t),t,0,6.28)',
  });
  assert.equal(scene.objects[0].paths.length, 2);
  assert.ok(
    scene.objects[1].markers.some(([x, y]) => Math.abs(x - 2) < 1e-5 && Math.abs(y) < 1e-5),
  );
  assert.deepEqual(scene.objects[2].markers[0], [2, 4]);
  assert.equal(scene.objects[3].paths.length, 1);
  const next = await run('viewport', { viewport2d: { xMin: 1, xMax: 4 } });
  assert.equal(next.scene.objects[0].paths.length, 1);
  const p = sample2d(
    { kind: 'polar', expr: '2*cos(3*t)', tMin: 0, tMax: 6.284 },
    { xMin: -4, xMax: 4, yMin: -4, yMax: 4 },
  );
  assert.deepEqual(p.paths[0][0], [2, 0]);
});
