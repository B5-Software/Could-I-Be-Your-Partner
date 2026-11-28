/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { once } = require('node:events');
const WebSocket = require('ws');
const { VncWsBridge } = require('../../src/main/vm/vm-vnc-ws');
const { createProvisionServer } = require('../../src/main/vm/vm-provision');

test('VM provisioning serves explicit files and reports the first successful download', async (t) => {
  const listener = await createProvisionServer({
    files: { 'meta-data': 'fixture' },
    timeoutMs: 3000,
  });
  t.after(listener.close);
  const base = `http://127.0.0.1:${listener.port}`;
  assert.equal((await fetch(base + '/unlisted')).status, 404);
  assert.equal((await fetch(base + '/meta-data', { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(base + '/meta-data', { method: 'POST' })).status, 405);
  assert.equal(await (await fetch(base + '/meta-data')).text(), 'fixture');
  await listener.served;
});

test('VNC opens its local TCP connection only after the token is accepted', async (t) => {
  let connections = 0;
  const target = net.createServer((socket) => {
    connections++;
    socket.on('data', (chunk) => socket.write(chunk));
  });
  await new Promise((resolve) => target.listen(0, '127.0.0.1', resolve));
  const bridge = new VncWsBridge();
  t.after(() => {
    bridge.stop();
    return new Promise((resolve) => target.close(resolve));
  });
  const { url } = await bridge.start(target.address().port);
  const denied = new WebSocket(url.split('?')[0]);
  assert.match((await once(denied, 'error'))[0].message, /401/);
  assert.equal(connections, 0);
  const allowed = new WebSocket(url);
  await once(allowed, 'open');
  const echoed = once(allowed, 'message');
  allowed.send(Buffer.from('fixture'));
  assert.equal((await echoed)[0].toString(), 'fixture');
  assert.equal(connections, 1);
  const closed = once(allowed, 'close');
  bridge.stop();
  await closed;
});
