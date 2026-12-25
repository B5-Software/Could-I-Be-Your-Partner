/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

const net = require('node:net') as typeof import('node:net');
const path = require('node:path') as typeof import('node:path');
const fs = require('node:fs') as typeof import('node:fs');
const { createHash } = require('node:crypto') as typeof import('node:crypto');
const pkg = require('../../../package.json') as {
  name: string;
  build?: { productName?: string };
};

interface LockOwner {
  identity: string;
  mode?: unknown;
  pid?: unknown;
  [key: string]: unknown;
}
interface AcquiredLock {
  acquired: true;
  owner: LockOwner;
  release: () => Promise<unknown> | undefined;
}
interface ExistingLock {
  acquired: false;
  owner: LockOwner;
}
interface NetSocketLike {
  on(event: string, listener: (...args: never[]) => void): unknown;
  once(event: string, listener: (...args: never[]) => void): unknown;
  setTimeout(timeout: number, callback: () => void): unknown;
  end(data: string): unknown;
  destroy(): void;
}

function instanceIdentity(userData: string): string {
  let directory = path.resolve(userData);
  try {
    directory =
      typeof fs.realpathSync.native === 'function'
        ? fs.realpathSync.native(directory)
        : fs.realpathSync(directory);
  } catch {
    /* First launch has no profile yet. */
  }
  // Development and packaged application names still refer to the same App.
  const names = [pkg.name, pkg.build?.productName || 'Could I Be Your Partner'].map((name) =>
    name.toLowerCase(),
  );
  if (names.includes(path.basename(directory).toLowerCase())) {
    directory = path.join(path.dirname(directory), pkg.name);
  }
  if (process.platform === 'win32') directory = directory.toLowerCase();
  return createHash('sha256').update(directory).digest('hex');
}

function readOwner(port: number, identity: string): Promise<LockOwner | null> {
  return new Promise<LockOwner | null>((resolve) => {
    let data = '';
    const socket = net.connect({ host: '127.0.0.1', port });
    const finish = (value: LockOwner | null) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1000, () => finish(null));
    socket.once('error', () => finish(null));
    socket.once('end', () => finish(null));
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.length > 1024) return finish(null);
      if (!data.includes('\n')) return;
      try {
        const owner = JSON.parse(data.trim()) as LockOwner;
        finish(owner.identity === identity ? owner : null);
      } catch {
        finish(null);
      }
    });
  });
}

/** A kernel-owned exclusive loopback endpoint: shared by Node and Electron,
 * released even on forced termination, with no stale PID files or heartbeats. */
async function acquireInstanceLock(
  userData: string,
  mode: string,
): Promise<AcquiredLock | ExistingLock> {
  const identity = instanceIdentity(userData);
  // Stay below Windows/Linux ephemeral port ranges and above common dev ports.
  const port = 20000 + (parseInt(identity.slice(0, 8), 16) % 10000);
  const clients = new Set<NetSocketLike>();
  const owner: LockOwner = { identity, mode, pid: process.pid };
  const server = net.createServer((socket: NetSocketLike) => {
    socket.on('error', () => socket.destroy());
    clients.add(socket);
    socket.once('close', () => clients.delete(socket));
    socket.end(JSON.stringify(owner) + '\n');
    socket.setTimeout(1000, () => socket.destroy());
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen({ host: '127.0.0.1', port, exclusive: true }, resolve);
    });
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'EADDRINUSE') throw error;
    const existing = await readOwner(port, identity);
    if (!existing)
      throw new Error('Instance lock endpoint is occupied by another process (port ' + port + ')');
    return { acquired: false, owner: existing };
  }
  server.unref();
  let released = false;
  return {
    acquired: true,
    owner,
    release: () => {
      if (released) return;
      released = true;
      for (const socket of clients) socket.destroy();
      return new Promise<unknown>((resolve) => server.close(resolve));
    },
  };
}

export { instanceIdentity, acquireInstanceLock };
