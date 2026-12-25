/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const { randomUUID } = require('node:crypto') as typeof import('node:crypto');

interface JsonStoreIo {
  readFileSync(file: string, encoding: BufferEncoding): string;
  mkdirSync(directory: string, options: { recursive: boolean }): unknown;
  openSync(file: string, flags: string, mode: number): number;
  writeFileSync(target: string | number, data: string, encoding: BufferEncoding): void;
  fsyncSync(descriptor: number): void;
  closeSync(descriptor: number): void;
  renameSync(oldPath: string, newPath: string): void;
  unlinkSync(path: string): void;
}

/** A failed commit must never truncate the last valid settings or history file. */
function createJsonStore(io: JsonStoreIo = fs) {
  function loadJSON<T>(file: string, fallback: T): T {
    try {
      return JSON.parse(io.readFileSync(file, 'utf8'));
    } catch {
      return fallback;
    }
  }

  function saveJSON(file: string, data: unknown, pretty = true): void {
    const json = JSON.stringify(data, null, pretty ? 2 : undefined);
    if (json === undefined) throw new TypeError('JSON data must be serializable');
    const directory = path.dirname(file);
    io.mkdirSync(directory, { recursive: true });
    const temporary = path.join(directory, `.${path.basename(file)}.${randomUUID()}.tmp`);
    let descriptor: number | undefined;
    try {
      descriptor = io.openSync(temporary, 'wx', 0o600);
      io.writeFileSync(descriptor, json, 'utf8');
      io.fsyncSync(descriptor);
      io.closeSync(descriptor);
      descriptor = undefined;
      io.renameSync(temporary, file);
    } finally {
      if (descriptor !== undefined) io.closeSync(descriptor);
      try {
        io.unlinkSync(temporary);
      } catch (error) {
        if ((error as { code?: unknown }).code !== 'ENOENT')
          console.warn(
            '[json-store] temporary cleanup failed:',
            (error as { code?: unknown }).code,
          );
      }
    }
  }
  return { loadJSON, saveJSON };
}

const defaultStore = createJsonStore();
export { createJsonStore };
export const loadJSON = defaultStore.loadJSON;
export const saveJSON = defaultStore.saveJSON;
