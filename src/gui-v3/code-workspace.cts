/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const http = require('node:http');
const https = require('node:https');

// Code-OSS needs an actual HTTP origin for its workers and WebSocket upgrades.
// Expose only issued workspace paths, never a general proxy into the owner.
type DuplexSocket = import('node:stream').Duplex;

function workspaceTicket(path: unknown): string | undefined {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return;
  const raw = path.split(/[?#]/, 1)[0];
  if (raw.includes('\\') || /%2f|%5c|%2e/i.test(raw)) return;
  const match = /^\/codeoss\/([a-f0-9]{48})\//.exec(raw);
  if (match && new URL(path, 'http://localhost').pathname.startsWith(match[0])) return match[1];
}

function createCodeWorkspace() {
  const tickets = new Map<string, any>(),
    sockets = new Set<DuplexSocket>();
  let server: import('node:http').Server | undefined,
    origin: string | undefined,
    starting: Promise<void> | undefined;

  function target(req: import('node:http').IncomingMessage): any {
    if (
      req.headers.host !== new URL(origin as string).host ||
      (req.headers.origin && ![origin, 'https://cibyp.localhost'].includes(req.headers.origin))
    )
      return;
    return tickets.get(workspaceTicket(req.url) as string);
  }
  function forward(
    req: import('node:http').IncomingMessage,
    client: any,
    res: import('node:http').ServerResponse | null,
    socket?: DuplexSocket | null,
    head?: Buffer,
  ): void {
    const address = new URL(client.url);
    const headers: import('node:http').OutgoingHttpHeaders = {
      ...req.headers,
      host: address.host,
      origin: address.origin,
      authorization: 'Bearer ' + client.token,
      'sec-fetch-site': 'same-origin',
    };
    delete headers['proxy-authorization'];
    delete headers.cookie;
    const request = (address.protocol === 'https:' ? https : http).request({
      protocol: address.protocol,
      hostname: address.hostname,
      port: address.port,
      method: req.method,
      path: req.url,
      headers,
    });
    request.on('error', () => {
      if (socket) socket.destroy();
      else {
        if (!(res as import('node:http').ServerResponse).headersSent)
          (res as import('node:http').ServerResponse).writeHead(502);
        (res as import('node:http').ServerResponse).end();
      }
    });
    request.on('response', (response: import('node:http').IncomingMessage) => {
      if (!res) {
        response.destroy();
        (socket as DuplexSocket).destroy();
        return;
      }
      const reply = { ...response.headers };
      delete reply['set-cookie'];
      delete reply.authorization;
      if (reply.location?.startsWith(address.origin + '/codeoss/'))
        reply.location = origin + reply.location.slice(address.origin.length);
      res.writeHead(response.statusCode as number, reply);
      response.pipe(res);
    });
    if (socket) {
      request.on(
        'upgrade',
        (response: import('node:http').IncomingMessage, upstream: DuplexSocket, first: Buffer) => {
          const headers = Object.entries(response.headers).filter(([key]) =>
            /^(connection|upgrade|sec-websocket-.*)$/i.test(key),
          );
          socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
              headers.map(([k, v]) => k + ': ' + v + '\r\n').join('') +
              '\r\n',
          );
          if ((head as Buffer).length) upstream.write(head as Buffer);
          if (first.length) socket.write(first);
          socket.once('close', () => upstream.destroy());
          upstream.once('close', () => socket.destroy());
          upstream.on('error', () => socket.destroy());
          socket.on('error', () => upstream.destroy());
          upstream.pipe(socket).pipe(upstream);
        },
      );
      request.end();
    } else req.pipe(request);
  }
  async function listen(): Promise<void> {
    server = http.createServer(
      (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => {
        const entry = target(req);
        if (!entry) return res.writeHead(404).end();
        if (entry.backend) return entry.backend.codeoss.proxy(req, res);
        forward(req, entry.client, res);
      },
    );
    server!.maxConnections = 96;
    server!.on('connection', (socket: import('node:net').Socket) => {
      sockets.add(socket);
      socket.on('error', () => {});
      socket.once('close', () => sockets.delete(socket));
    });
    server!.on(
      'upgrade',
      (req: import('node:http').IncomingMessage, socket: DuplexSocket, head: Buffer) => {
        const entry = target(req);
        if (!entry) return socket.destroy();
        if (entry.backend) return entry.backend.codeoss.upgrade(req, socket, head);
        forward(req, entry.client, null, socket, head);
      },
    );
    await new Promise<void>((resolve, reject) => {
      server!.once('error', reject);
      server!.listen(0, '127.0.0.1', resolve);
    });
    origin = 'http://127.0.0.1:' + (server!.address() as import('node:net').AddressInfo).port;
  }
  return {
    async open(owner: any, ...args: any[]) {
      const result = await owner.call('ipc:invoke', 'codeoss:open-web', ...args);
      if (!result?.webUrl) return result;
      const ticket = workspaceTicket(result.webUrl);
      if (!ticket) throw Error('Invalid Code workspace address');
      await (starting ??= listen());
      tickets.set(ticket, owner);
      if (tickets.size > 32) tickets.delete(tickets.keys().next().value as string);
      return { ...result, webUrl: origin + result.webUrl };
    },
    reset() {
      tickets.clear();
      for (const socket of sockets) socket.destroy();
    },
    close() {
      this.reset();
      server?.close();
    },
  };
}
module.exports = { createCodeWorkspace, workspaceTicket };
