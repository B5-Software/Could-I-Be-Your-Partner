/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const MAX_BYTES = 12 * 1024 * 1024;
interface BufferLike {
  type: 'Buffer';
  data: number[];
}
function replacer(_key: string, value: unknown): unknown {
  let bytes: Uint8Array | undefined;
  if (value instanceof ArrayBuffer) bytes = new Uint8Array(value);
  else if (ArrayBuffer.isView(value))
    bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  else if (
    value &&
    typeof value === 'object' &&
    (value as { type?: unknown }).type === 'Buffer' &&
    Array.isArray((value as BufferLike).data)
  )
    bytes = Uint8Array.from((value as BufferLike).data);
  if (!bytes) return value;
  if (bytes.length > MAX_BYTES) throw new Error('Binary payload is too large');
  let data: string;
  if (typeof Buffer === 'function') data = Buffer.from(bytes).toString('base64');
  else {
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192)
      text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    data = btoa(text);
  }
  return { $cibypBinary: data };
}
function reviver(_key: string, value: unknown): unknown {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, '$cibypBinary')) return value;
  const data = (value as { $cibypBinary?: unknown }).$cibypBinary;
  if (
    Object.keys(value).length !== 1 ||
    typeof data !== 'string' ||
    data.length > (MAX_BYTES * 4) / 3 + 4 ||
    data.length % 4 ||
    /[^A-Za-z0-9+/=]/.test(data) ||
    !/^[^=]*={0,2}$/.test(data)
  )
    throw new Error('Invalid binary payload');
  const bytes =
    typeof Buffer === 'function'
      ? Buffer.from(data, 'base64')
      : Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}
export { replacer, reviver };
