/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const os = require('node:os') as typeof import('node:os');
const { instanceIdentity } = require('./instance-lock') as {
  instanceIdentity(userData: string): string;
};

interface BackendRecord {
  url: string;
  token: string;
  pid: number;
  protocol: number;
  engine: string;
  native: boolean;
  desktopCapable: boolean;
  [key: string]: unknown;
}

const fileFor = (userData: string): string =>
  path.join(
    os.tmpdir(),
    'cibyp-backend-' +
      crypto.createHash('sha256').update(instanceIdentity(userData)).digest('hex').slice(0, 24) +
      '.json',
  );
function publishBackend(
  userData: string,
  address: Record<string, unknown>,
  token: string,
  { engine = 'node' }: { engine?: string } = {},
): () => void {
  const file = fileFor(userData);
  const content = JSON.stringify({
    ...address,
    token,
    pid: process.pid,
    protocol: 1,
    engine: engine === 'rust' ? 'rust' : 'node',
    native: !!process.versions.electron,
    desktopCapable: !!process.versions.electron,
  });
  const temporary = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(temporary, content, { mode: 0o600 });
  fs.renameSync(temporary, file);
  return () => {
    try {
      if (JSON.parse(fs.readFileSync(file, 'utf8')).token === token) fs.unlinkSync(file);
    } catch {
      /* Already replaced or removed. */
    }
  };
}
function readBackend(userData: string): BackendRecord | null {
  try {
    const value = JSON.parse(fs.readFileSync(fileFor(userData), 'utf8')) as BackendRecord;
    const url = new URL(value.url);
    if (value.protocol !== 1 || url.hostname !== '127.0.0.1' || !/^[a-f0-9]{64}$/.test(value.token))
      return null;
    process.kill(value.pid, 0);
    value.engine = value.engine === 'rust' ? 'rust' : 'node';
    return value;
  } catch {
    return null;
  }
}
export { publishBackend, readBackend, fileFor };
