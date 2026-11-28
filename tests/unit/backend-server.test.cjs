/* SPDX-License-Identifier: GPL-3.0-or-later */
const test = require('node:test');
const assert = require('node:assert/strict');
const { BackendServer } = require('../../src/main/core/backend-server');
const { BackendClient } = require('../../src/shared/backend-client');
const { createEventBus } = require('../../src/main/core/event-bus');
const WS = require('ws');
const wire = require('../../src/shared/wire-values');

test('protected routes check credentials before parsing and close session sockets on logout', async (t) => {
  const bcrypt = require('bcryptjs');
  let proxied = 0;
  const server = new BackendServer({
    eventBus: createEventBus(),
    config: { passwordHash: await bcrypt.hash('test-login', 4) },
    ui: true,
    codeoss: {
      proxy: (_req, res) => {
        proxied++;
        res.end('workspace');
      },
    },
    dispatch: () => true,
  });
  const { url } = await server.start();
  t.after(() => server.stop());
  const post = (route, body, headers = {}) =>
    fetch(url + route, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body,
    });
  assert.equal((await post('/api/rpc', '{incomplete')).status, 401);
  assert.equal((await fetch(url + '/codeoss/fixture')).status, 401);
  assert.equal((await post('/api/login', '{}', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  const status = await new Promise((resolve, reject) => {
    require('node:http')
      .get(
        url + '/',
        {
          headers: {
            'Sec-Fetch-Site': 'cross-site',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Dest': 'document',
          },
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      )
      .on('error', reject);
  });
  assert.equal(status, 302);
  assert.equal(proxied, 0);
  const overLimit = await post('/api/login', JSON.stringify({ password: 'x'.repeat(9000) }));
  assert.equal(overLimit.status, 413);
  const login = await post('/api/login', JSON.stringify({ password: 'test-login' }));
  assert.equal(login.status, 200);
  assert.equal(login.headers.get('cache-control'), 'no-store');
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal(
    (await fetch(url + '/codeoss/fixture', { headers: { Cookie: cookie } })).status,
    200,
  );
  assert.equal(proxied, 1);
  const socket = new WS(url.replace('http:', 'ws:') + '/api/events', {
    headers: { Cookie: cookie, Origin: url },
  });
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const closed = new Promise((resolve) => socket.once('close', resolve));
  assert.equal((await post('/api/logout', undefined, { Cookie: cookie })).status, 200);
  assert.equal(await closed, 1008);
  assert.equal(
    (await fetch(url + '/codeoss/fixture', { headers: { Cookie: cookie } })).status,
    401,
  );
});

test('remote login and RPC keep credentials and request bodies on the configured origin', async () => {
  const calls = [];
  const client = new BackendClient({
    url: 'https://backend.example.test',
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return { ok: true, json: async () => ({ ok: true, token: 'fixture-token' }) };
    },
  });
  await client.login('fixture-password', '123456');
  await client.request('snapshot');
  assert.deepEqual(
    calls.map(({ url, options }) => [url, options.redirect]),
    [
      ['https://backend.example.test/api/login', 'error'],
      ['https://backend.example.test/api/rpc', 'error'],
    ],
  );
  assert.equal(calls[1].options.headers.Authorization, 'Bearer fixture-token');
});

test('desktop Remote opens workspaces only on the connected instance', async (t) => {
  const { EventEmitter } = require('node:events');
  const { createRemoteBackend } = require('../../src/main/core/remote-backend');
  const passwordHash = await require('bcryptjs').hash('fixture-password', 4);
  const workspacePath = '/codeoss/' + 'a'.repeat(48) + '/?folder=project';
  let webUrl = workspacePath;
  const server = new BackendServer({
    eventBus: createEventBus(),
    config: { passwordHash },
    dispatch: ({ method }) => (method === 'snapshot' ? { pid: process.pid } : { ok: true, webUrl }),
  });
  const { url } = await server.start();
  const remote = createRemoteBackend();
  t.after(async () => {
    remote.close();
    await server.stop();
  });
  const sender = Object.assign(new EventEmitter(), { id: 1, isDestroyed: () => false, send() {} });
  assert.equal((await remote.connect(sender, { url, password: 'fixture-password' })).ok, true);
  const open = remote.route('codeoss:open', () => null);
  assert.equal((await open({ sender })).webUrl, url + workspacePath);
  webUrl = 'https://other.example.test' + workspacePath;
  await assert.rejects(open({ sender }), /Invalid remote workspace URL/);
});

test('Remote v2 event and device sockets verify their own credentials before upgrading', async (t) => {
  const { Credentials, DeviceGateway, RemoteService } = require('../../packages/remote');
  const remote = new RemoteService();
  remote.credentials = new Credentials();
  remote.devices = new DeviceGateway();
  const events = remote.credentials.issue({ scopes: ['events.read', 'system.read'] });
  const settings = remote.credentials.issue({ scopes: ['settings.read'] });
  const device = remote.devices.provision({ deviceId: 'fixture', policy: { tools: {} } });
  const dispatch = Object.assign(() => null, { remote });
  const server = new BackendServer({ dispatch, eventBus: createEventBus() });
  const { url } = await server.start();
  t.after(() => server.stop());
  const open = (path, token) =>
    new WS(url.replace('http:', 'ws:') + '/remote/v2/' + path, {
      headers: token ? { Authorization: 'Bearer ' + token } : {},
    });
  const rejected = (path, token) =>
    new Promise((resolve, reject) => {
      const socket = open(path, token);
      socket.once('error', reject);
      socket.once('open', () => {
        socket.terminate();
        reject(Error('Unexpected upgrade'));
      });
      socket.once('unexpected-response', (req, response) => {
        response.resume();
        req.on('error', () => {});
        resolve(response.statusCode);
      });
    });
  assert.deepEqual(
    await Promise.all([
      rejected('events'),
      rejected('events', settings.accessToken),
      rejected('events', device.deviceToken),
      rejected('devices', events.accessToken),
    ]),
    [401, 401, 401, 401],
  );
  assert.equal(server.wss.clients.size, 0);
  await new Promise((resolve, reject) => {
    const socket = open('devices', device.deviceToken);
    socket.once('error', reject);
    socket.once('open', () => {
      socket.close();
      resolve();
    });
  });
  const subscriber = open('events', events.accessToken);
  const deliveries = [];
  subscriber.on('message', (data) => deliveries.push(JSON.parse(String(data))));
  await new Promise((resolve, reject) => {
    subscriber.once('error', reject);
    subscriber.once('message', resolve);
  });
  remote.credentials.revoke(events.id);
  const closed = new Promise((resolve) => subscriber.once('close', resolve));
  // Give the original subscriber permission for the published channel, so
  // revocation is the only reason the event is withheld.
  remote.events.publish('fixture.notice', { visible: false });
  assert.equal(await closed, 1008);
  assert.deepEqual(
    deliveries.map(({ type }) => type),
    ['connected'],
  );
});

test('HTTP login credentials cannot shut down the local owner', async (t) => {
  const passwordHash = await require('bcryptjs').hash('fixture-password', 4);
  const token = 'f'.repeat(64);
  const server = new BackendServer({
    token,
    config: { passwordHash },
    dispatch: ({ method }) => method,
    eventBus: createEventBus(),
  });
  const { url } = await server.start();
  t.after(() => server.stop());
  const client = new BackendClient({ url });
  await client.login('fixture-password');
  await assert.rejects(client.request('backend:shutdown'), (error) => error.status === 403);
  assert.equal(
    await new BackendClient({ url, token }).request('backend:shutdown'),
    'backend:shutdown',
  );
});

test('RPC reply cache bounds memory without re-executing requests whose replies were dropped', async (t) => {
  let calls = 0;
  const token = 'g'.repeat(64);
  const server = new BackendServer({
    token,
    dispatch: ({ args }) => {
      calls++;
      return 'x'.repeat(args[0]);
    },
    eventBus: createEventBus(),
  });
  const { url } = await server.start();
  t.after(() => server.stop());
  const client = new BackendClient({ url, token });
  const call = (id, size) => client.http('/api/rpc', { id, method: 'fixture', args: [size] });
  const totalLimit = 16 * 1024 * 1024;
  const size = 3 * 1024 * 1024;
  for (let i = 0; i < 6; i++) assert.equal((await call(String(i), size)).result.length, size);
  assert.equal((await call('large', 5 * 1024 * 1024)).result.length, 5 * 1024 * 1024);
  assert.ok(server.requestBytes <= totalLimit);
  for (const [id, length] of [
    ['0', size],
    ['large', 5 * 1024 * 1024],
  ])
    await assert.rejects(
      call(id, length),
      (error) => error.status === 409 && /reply unavailable/.test(error.message),
    );
  assert.equal((await call('5', size)).result.length, size);
  assert.equal(calls, 7);
});

test('file upload admission bounds concurrent work and releases the slot after response', async (t) => {
  const token = 'h'.repeat(64);
  let entered, complete;
  const started = new Promise((resolve) => {
    entered = resolve;
  });
  const gate = new Promise((resolve) => {
    complete = resolve;
  });
  const server = new BackendServer({
    token,
    eventBus: createEventBus(),
    dispatch: async () => {
      entered();
      await gate;
      return { ok: true };
    },
  });
  const { url } = await server.start();
  t.after(() => server.stop());
  const upload = () =>
    fetch(url + '/api/upload?name=fixture.txt', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        Authorization: 'Bearer ' + token,
        'X-CIBYP-Client': '1',
      },
      body: 'test',
    });
  const first = upload();
  try {
    await started;
    const rejected = await upload();
    assert.equal(rejected.status, 429);
    assert.equal(rejected.headers.get('retry-after'), '2');
  } finally {
    complete();
  }
  assert.equal((await first).status, 200);
  assert.equal((await upload()).status, 200);
});

test('speech stop is acknowledged after the last audio frame has been consumed', async (t) => {
  const order = [],
    token = 'd'.repeat(64);
  const server = new BackendServer({
    eventBus: createEventBus(),
    token,
    dispatch: async ({ args }) => {
      if (args[0] === 'voice:audio') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.deepEqual([...new Int16Array(args[1].samples)], [100, -100]);
        order.push('audio');
      } else {
        order.push(args[0]);
        return { ok: true };
      }
    },
  });
  const address = await server.start();
  t.after(() => server.stop());
  const socket = new WS(address.url.replace('http:', 'ws:') + '/api/events', {
    headers: { Authorization: 'Bearer ' + token },
  });
  t.after(() => socket.close());
  await new Promise((resolve) => socket.once('open', resolve));
  const ack = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Missing speech acknowledgement')), 3000);
    socket.on('message', (bytes) => {
      const message = JSON.parse(String(bytes));
      if (message.type === 'voice-control-result') {
        clearTimeout(timer);
        resolve(message);
      }
    });
  });
  socket.send(
    JSON.stringify(
      { type: 'voice-audio', sessionId: 'browser-test', samples: Int16Array.of(100, -100).buffer },
      wire.replacer,
    ),
  );
  socket.send(
    JSON.stringify({
      type: 'voice-control',
      id: 'stop-last-frame',
      sessionId: 'browser-test',
      action: 'stop',
    }),
  );
  assert.equal((await ack).result.ok, true);
  assert.deepEqual(order, ['audio', 'voice:stt:stop']);
});

test('binary RPC values survive serialization and cannot reuse an id with different bytes', async (t) => {
  const token = 'b'.repeat(64);
  const server = new BackendServer({
    eventBus: createEventBus(),
    token,
    dispatch: ({ args }) => args[0],
  });
  const address = await server.start();
  t.after(() => server.stop());
  const client = new BackendClient({ ...address, token });
  const body = { id: 'binary-repeat', method: 'test', args: [Uint8Array.of(0, 255, 20).buffer] };
  const result = await client.http('/api/rpc', body);
  assert.deepEqual([...new Uint8Array(result.result)], [0, 255, 20]);
  await assert.rejects(
    client.http('/api/rpc', { ...body, args: [Uint8Array.of(1, 2, 3).buffer] }),
    /reused/,
  );
  assert.throws(
    () => JSON.parse('{"$cibypBinary":"bad=" , "extra":1}', wire.reviver),
    /Invalid binary/,
  );
});

test('local owner client recovers a dropped reply without executing the RPC twice', async (t) => {
  const { clientFor } = require('../../src/tui/backend-connect');
  const token = 'e'.repeat(64);
  let calls = 0;
  const server = new BackendServer({
    eventBus: createEventBus(),
    token,
    dispatch: () => ++calls,
  });
  const address = await server.start();
  t.after(() => server.stop());
  server.server.prependOnceListener('request', (req, response) => {
    response.end = () => req.socket.destroy();
  });

  const client = clientFor({ ...address, token });
  t.after(() => client.close());
  assert.equal(await client.request('fixture'), 1);
  assert.equal(calls, 1);
  assert.throws(() => clientFor({ url: 'http://fixture.invalid' }), /Invalid local backend/);
});

test('workspace downloads require authentication and dispatch through the selected filesystem', async (t) => {
  const token = 'c'.repeat(64),
    received = [];
  const server = new BackendServer({
    eventBus: createEventBus(),
    token,
    dispatch: ({ args }) => {
      received.push(args);
      return args[1] === '/workspace/missing'
        ? { ok: false, error: 'File missing' }
        : { ok: true, name: "note's (1).txt", bytes: Buffer.from('workspace file') };
    },
  });
  const address = await server.start();
  t.after(() => server.stop());
  const url = address.url + '/api/files/download?path=' + encodeURIComponent('/workspace/note.txt');
  assert.equal((await fetch(url)).status, 401);
  const response = await fetch(url, { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'workspace file');
  assert.deepEqual(received, [['filePicker:download', '/workspace/note.txt']]);
  assert.match(response.headers.get('content-disposition'), /note%27s%20%281%29.txt/);
  assert.equal(
    (
      await fetch(address.url + '/api/files/download?path=/workspace/missing', {
        headers: { Authorization: 'Bearer ' + token },
      })
    ).status,
    400,
  );
});

test('one backend accepts independent clients, authenticates, replays and deduplicates commands', async (t) => {
  const bus = createEventBus();
  let calls = 0;
  const server = new BackendServer({
    eventBus: bus,
    token: 'a'.repeat(64),
    dispatch: async ({ method }) => {
      if (method === 'snapshot') return { sessions: [], views: {}, pid: process.pid };
      if (method === 'sendMessage') {
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return 'done';
      }
      throw new Error('Unknown method');
    },
  });
  const address = await server.start();
  t.after(() => server.stop());
  const unauth = await fetch(address.url + '/api/rpc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  assert.equal(unauth.status, 401);
  const clients = [1, 2].map(
    () =>
      new BackendClient({
        ...address,
        token: 'a'.repeat(64),
        socketFactory: (url, token) =>
          new WS(url, { headers: { Authorization: 'Bearer ' + token } }),
      }),
  );
  t.after(() => clients.forEach((client) => client.close()));
  const snapshots = await Promise.all(clients.map((client) => client.connect()));
  assert.deepEqual(
    snapshots.map((s) => s.pid),
    [process.pid, process.pid],
  );
  const delivered = new Promise((resolve) =>
    clients[1].onEvent((event) => {
      if (event.payload?.value === 42) resolve(event);
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 40));
  bus.publish('settings:changed', { value: 42 });
  assert.equal((await delivered).channel, 'settings:changed');
  const body = { id: 'repeat', method: 'sendMessage', args: ['chat', 'hello'] };
  const results = await Promise.all([
    clients[0].http('/api/rpc', body),
    clients[1].http('/api/rpc', body),
  ]);
  assert.deepEqual(results, [{ result: 'done' }, { result: 'done' }]);
  assert.equal(calls, 1);
  await assert.rejects(clients[0].http('/api/rpc', { ...body, args: ['different'] }), /reused/);
  const invalid = await fetch(address.url + '/api/rpc', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + 'a'.repeat(64),
      Origin: 'http://attacker.invalid',
      'X-CIBYP-Client': '1',
    },
    body: JSON.stringify(body),
  });
  assert.equal(invalid.status, 403);
});

test('WebUI serves the actual GUI, never backend sources or a DOM mirror', async (t) => {
  const hash = await require('bcryptjs').hash('webui-test', 4);
  const server = new BackendServer({
    dispatch: () => ({}),
    eventBus: createEventBus(),
    ui: true,
    config: { passwordHash: hash },
  });
  const address = await server.start();
  t.after(() => server.stop());
  const login = await fetch(address.url + '/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: 'webui-test' }),
  });
  const { token } = await login.json();
  assert.ok(token);
  const headers = { Authorization: 'Bearer ' + token };
  const html = await (
    await fetch(address.url + '/src/renderer/pages/index.html', { headers })
  ).text();
  assert.match(html, /backend-agent.js/);
  assert.match(html, /browser-preload.js/);
  assert.match(html, /id="page-settings"/);
  assert.doesNotMatch(html, /mirror_body|mirror_head/);
  assert.equal((await fetch(address.url + '/src/main/main.js', { headers })).status, 404);
  assert.equal(
    (await fetch(address.url + '/src/main/../../package.json', { headers })).status,
    404,
  );
});
