/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface ArchiveMessage {
  role: string;
  content?: unknown;
  [key: string]: unknown;
}

interface ArchiveRowData {
  id: string;
  title?: string;
  messages: ArchiveMessage[];
  [key: string]: unknown;
}

interface ArchiveRow {
  mode: string;
  data: ArchiveRowData;
  [key: string]: unknown;
}

interface ArchiveSnapshot {
  format?: unknown;
  version?: unknown;
  rows?: unknown;
}

interface ArchiveRowInput {
  mode?: unknown;
  data?: {
    id?: unknown;
    messages?: unknown;
  };
}

interface SealedArchive {
  format?: unknown;
  version?: unknown;
  salt?: unknown;
  nonce?: unknown;
  tag?: unknown;
  data?: unknown;
}

interface PresentationResult {
  content: string;
  attachments: Array<{ name: string }>;
}

const { createCipheriv, createDecipheriv, randomBytes, scrypt } =
  require('node:crypto') as typeof import('node:crypto');
const { promisify } = require('node:util') as typeof import('node:util');

const LIMIT = 8 * 1024 * 1024;
const FORMAT = 'cibyp-conversations';
const SEALED = 'cibyp-conversations-encrypted';
const MODES = new Set(['chat', 'babe', 'code']);
const ID = /^[a-z0-9_-]{1,128}$/i;
const keyFor = promisify(scrypt) as (
  password: string | Buffer,
  salt: string | Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;
const derive = (password: unknown, salt: Buffer): Promise<Buffer> => {
  if (typeof password !== 'string' || password.length < 8 || password.length > 1024)
    throw new Error('ARCHIVE_PASSWORD_LENGTH');
  return keyFor(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
};

const encode = (text: string): Buffer => Buffer.from(text, 'utf8');
function validate(snapshot: unknown): ArchiveRow[] {
  const input = snapshot as ArchiveSnapshot | null | undefined;
  if (
    input?.format !== FORMAT ||
    input.version !== 1 ||
    !Array.isArray(input.rows) ||
    input.rows.length < 1 ||
    input.rows.length > 200
  )
    throw new Error('INVALID_CONVERSATION_ARCHIVE');
  const rows = input.rows as unknown[];
  for (const raw of rows) {
    const row = raw as ArchiveRowInput | null | undefined;
    const messages = row?.data?.messages;
    if (
      !MODES.has(row?.mode as string) ||
      !ID.test(String(row?.data?.id || '')) ||
      !Array.isArray(messages) ||
      (messages as unknown[]).some((message) => {
        const entry = message as { role?: unknown } | null | undefined;
        return !entry || typeof entry.role !== 'string';
      })
    )
      throw new Error('INVALID_CONVERSATION_ARCHIVE');
  }
  return rows as ArchiveRow[];
}

function binary(value: unknown, length: number, max: number = length): Buffer {
  if (
    typeof value !== 'string' ||
    value.length > Math.ceil(max / 3) * 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  )
    throw new Error('INVALID_CONVERSATION_ARCHIVE');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length < length || bytes.length > max || bytes.toString('base64') !== value)
    throw new Error('INVALID_CONVERSATION_ARCHIVE');
  return bytes;
}

async function encodeBackup(rows: ArchiveRow[], password?: unknown): Promise<string> {
  const snapshot = { format: FORMAT, version: 1, rows };
  validate(snapshot);
  const plain = encode(JSON.stringify(snapshot));
  if (plain.length > LIMIT) throw new Error('CONVERSATION_ARCHIVE_SIZE');
  if (password === undefined) return plain.toString('utf8');
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const key = await derive(password, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(encode(SEALED + '-1'));
    const data = Buffer.concat([cipher.update(plain), cipher.final()]);
    return JSON.stringify({
      format: SEALED,
      version: 1,
      salt: salt.toString('base64'),
      nonce: nonce.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: data.toString('base64'),
    });
  } finally {
    key.fill(0);
  }
}

async function decodeBackup(text: unknown, password?: unknown): Promise<ArchiveRow[]> {
  if (typeof text !== 'string' || Buffer.byteLength(text) > Math.ceil((LIMIT * 4) / 3) + 512)
    throw new Error('CONVERSATION_ARCHIVE_SIZE');
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(text);
  } catch {
    throw new Error('INVALID_CONVERSATION_ARCHIVE');
  }
  const sealed = snapshot as SealedArchive | null | undefined;
  if (sealed?.format !== SEALED) {
    if (Buffer.byteLength(text) > LIMIT) throw new Error('CONVERSATION_ARCHIVE_SIZE');
    return validate(snapshot);
  }
  if (sealed.version !== 1) throw new Error('INVALID_CONVERSATION_ARCHIVE');
  const salt = binary(sealed.salt, 16),
    nonce = binary(sealed.nonce, 12);
  const tag = binary(sealed.tag, 16),
    data = binary(sealed.data, 1, LIMIT);
  const key = await derive(password, salt);
  try {
    const cipher = createDecipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(encode(SEALED + '-1'));
    cipher.setAuthTag(tag);
    const plain = Buffer.concat([cipher.update(data), cipher.final()]);
    return validate(JSON.parse(plain.toString('utf8')));
  } catch {
    throw new Error('CONVERSATION_ARCHIVE_AUTH');
  } finally {
    key.fill(0);
  }
}

function exportRows(rows: ArchiveRow[], format: string): string {
  if (format === 'json') return JSON.stringify(rows, null, 2);
  if (format === 'sql') {
    // SQLite text literals via hex keep arbitrary markdown and NULs out of SQL syntax.
    const sql = (value: unknown): string =>
      "CAST(X'" + encode(String(value)).toString('hex') + "' AS TEXT)";
    return [
      'BEGIN;',
      'CREATE TABLE IF NOT EXISTS conversations (mode TEXT, original_id TEXT, title TEXT, transcript_json TEXT);',
      ...rows.map(
        ({ mode, data }) =>
          'INSERT INTO conversations VALUES (' +
          [mode, data.id, data.title || '', JSON.stringify(data)].map(sql).join(', ') +
          ');',
      ),
      'COMMIT;',
    ].join('\n');
  }
  if (!['md', 'txt'].includes(format)) throw new Error('INVALID_CONVERSATION_EXPORT');
  return rows
    .map(({ mode, data }) => {
      const title = String(data.title || data.id).replace(/[\r\n]+/g, ' ');
      const heading = (label: string): string => (format === 'md' ? '# ' + label : label);
      const messages = data.messages.filter((message) =>
        ['user', 'assistant'].includes(message.role),
      );
      return [
        heading(title + ' · ' + mode),
        ...messages.map((message) => {
          const content = (
            require('../../shared/attachments') as {
              presentation: (message: unknown) => PresentationResult;
            }
          ).presentation(message);
          const filenames = content.attachments.map(({ name }) => name);
          return (
            (format === 'md' ? '## ' : '') +
            message.role +
            '\n\n' +
            content.content +
            (filenames.length ? '\n\n' + filenames.join('\n') : '')
          );
        }),
      ].join('\n\n');
    })
    .join('\n\n---\n\n');
}

export { LIMIT, MODES, ID, encodeBackup, decodeBackup, exportRows };
