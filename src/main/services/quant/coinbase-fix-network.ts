/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const events = require('node:events') as typeof import('node:events') & {
  addAbortListener(signal: AbortSignal, resource: (event: Event) => void): Disposable;
};
const { once, addAbortListener } = events;
const http = require('node:http') as typeof import('node:http');
const https = require('node:https') as typeof import('node:https');
const tls = require('node:tls') as typeof import('node:tls');
const { Socks5ProxyAgent, buildConnector } = require('undici') as {
  Socks5ProxyAgent: new (
    proxyUrl: string | URL,
    options: {
      connect: (
        options: unknown,
        done: (
          error: Error | null,
          socket?: import('node:net').Socket | import('node:tls').TLSSocket | null,
        ) => void,
      ) => unknown;
    },
  ) => {
    createSocks5Connection(host: string, port: number): Promise<import('node:stream').Duplex>;
  };
  buildConnector: (options: {
    timeout: number;
  }) => (
    options: unknown,
    done: (
      error: Error | null,
      socket?: import('node:net').Socket | import('node:tls').TLSSocket | null,
    ) => void,
  ) => import('node:net').Socket | import('node:tls').TLSSocket | undefined;
};
const { environment } = require('./coinbase-exchange') as typeof import('./coinbase-exchange');
const { resolveStreamProxy } = require('../../net-proxy') as {
  resolveStreamProxy: (url: string) => Promise<string | undefined>;
};

const hosts = {
  sandbox: 'fix-ord.sandbox.exchange.coinbase.com',
  live: 'fix-ord.exchange.coinbase.com',
};
const port = 6121;

function httpTunnel(
  proxy: URL,
  authority: string,
  signal: AbortSignal,
): Promise<import('node:stream').Duplex> {
  return new Promise((resolve, reject) => {
    const transport = proxy.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = { Host: authority };
    if (proxy.username || proxy.password) {
      const user = decodeURIComponent(proxy.username);
      const password = decodeURIComponent(proxy.password);
      headers['Proxy-Authorization'] =
        'Basic ' + Buffer.from(user + ':' + password).toString('base64');
    }
    const request = transport.request({
      hostname: proxy.hostname.replace(/^\[|\]$/g, ''),
      port: proxy.port || undefined,
      method: 'CONNECT',
      path: authority,
      agent: false,
      headers,
      signal,
      rejectUnauthorized: true,
    });
    request.once('connect', (response, socket, head) => {
      if (signal.aborted || response.statusCode !== 200 || head.length) {
        socket.destroy();
        reject(Error('EXCHANGE_FIX_PROXY'));
        return;
      }
      resolve(socket);
    });
    request.once('error', reject);
    request.end();
  });
}

async function socksTunnel(
  proxy: URL,
  host: string,
  signal: AbortSignal,
): Promise<import('node:stream').Duplex> {
  const connector = buildConnector({ timeout: 6000 });
  let socket: import('node:net').Socket | import('node:tls').TLSSocket | undefined;
  const agent = new Socks5ProxyAgent(proxy, {
    connect: (options, done) => {
      socket = connector(options, done);
    },
  });
  let abort: Disposable | undefined;
  try {
    // Undici owns the SOCKS negotiation. The target name stays inside the CONNECT request.
    const tunnel = agent.createSocks5Connection(host, port);
    return await Promise.race([
      tunnel,
      new Promise<never>((_, reject) => {
        abort = addAbortListener(signal, () => reject(signal.reason));
      }),
    ]);
  } catch (error) {
    socket?.destroy();
    throw error;
  } finally {
    abort?.[Symbol.dispose]();
  }
}

async function connectFix(
  env: string,
  signal: AbortSignal,
  {
    resolveProxy = resolveStreamProxy,
    tlsConnect = tls.connect,
  }: {
    resolveProxy?: (url: string) => Promise<string | undefined>;
    tlsConnect?: typeof tls.connect;
  } = {},
): Promise<import('node:tls').TLSSocket> {
  const host = hosts[environment(env)];
  const authority = `${host}:${port}`;
  let tunnel: import('node:stream').Duplex | undefined;
  try {
    const route = await resolveProxy('https://' + authority);
    signal.throwIfAborted();
    if (route) {
      const proxy = new URL(route);
      if (['http:', 'https:'].includes(proxy.protocol))
        tunnel = await httpTunnel(proxy, authority, signal);
      else if (['socks5:', 'socks:'].includes(proxy.protocol))
        tunnel = await socksTunnel(proxy, host, signal);
      else throw Error('EXCHANGE_FIX_PROXY');
    }
  } catch (error) {
    throw Error(
      (error as { code?: string }).code === 'CIBYP_PRIVACY_UNAVAILABLE'
        ? 'EXCHANGE_FIX_PRIVACY'
        : 'EXCHANGE_FIX_PROXY',
    );
  }
  let socket: import('node:tls').TLSSocket | undefined;
  try {
    signal.throwIfAborted();
    socket = tlsConnect({
      ...(tunnel ? { socket: tunnel } : { host, port }),
      servername: host,
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    });
    await once(socket, 'secureConnect', { signal });
    if (!socket.authorized) throw Error('EXCHANGE_FIX_TLS');
    socket.setNoDelay(true);
    return socket;
  } catch {
    (socket || tunnel)?.destroy();
    throw Error('EXCHANGE_FIX_TLS');
  }
}

export { connectFix };
