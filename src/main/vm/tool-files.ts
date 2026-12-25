/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
const nodePath: typeof import('node:path') = require('node:path');
const { VmFs } = require('./vm-fs');

interface VmFsInstance {
  resolveVmPath(raw: unknown): { ok: boolean; vm?: string; error?: string };
  mountRoot(): string;
  exists(filePath: string): Promise<boolean>;
  stat(
    filePath: string,
  ): Promise<{ isDirectory: boolean; isFile: boolean; [key: string]: unknown } | null>;
  readBuffer(filePath: string): Promise<Buffer>;
  writeBuffer(filePath: string, data: Buffer): Promise<unknown>;
  makeDirectory(filePath: string): Promise<{ ok: boolean; error?: string }>;
}

interface ToolFilesOptions {
  fs: typeof import('node:fs');
  getVmService?: unknown;
  recoveryDirectory?: string;
}

interface ToolFileStat {
  size?: number;
  mtimeMs?: number;
  isDirectory: boolean;
  isFile(): boolean;
}

function createToolFiles({ fs, getVmService, recoveryDirectory }: ToolFilesOptions) {
  const service = (): unknown =>
    typeof getVmService === 'function' ? (getVmService as () => unknown)() : null;
  const active = (): boolean => require('./tool-location').isVmOperation(service);
  const guest = (): VmFsInstance => new VmFs({ vmService: service() }) as VmFsInstance;
  const resolve = (raw: unknown): string => {
    if (!active()) return String(raw);
    const value = String(raw).replace(/\\/g, '/');
    const target = guest().resolveVmPath(value);
    if (!target.ok) throw new Error(target.error);
    return target.vm as string;
  };
  return {
    active,
    resolve,
    recovery: () => (active() ? `${guest().mountRoot()}/.cibyp-recovery` : recoveryDirectory),
    exists: async (raw: string): Promise<boolean> =>
      active() ? guest().exists(resolve(raw)) : fs.existsSync(raw),
    stat: async (raw: string): Promise<ToolFileStat | import('node:fs').Stats> => {
      if (!active()) return fs.promises.stat(raw);
      const info = await guest().stat(resolve(raw));
      if (!info) throw new Error('VM 文件不存在: ' + raw);
      return { ...info, isFile: () => !info.isDirectory };
    },
    read: async (raw: string, encoding?: string | null): Promise<Buffer | string> => {
      const buffer = active()
        ? await guest().readBuffer(resolve(raw))
        : await fs.promises.readFile(raw);
      return encoding ? buffer.toString(encoding as BufferEncoding) : buffer;
    },
    write: async (raw: string, content: unknown, encoding?: string | null): Promise<unknown> => {
      if (active())
        return guest().writeBuffer(
          resolve(raw),
          Buffer.isBuffer(content)
            ? content
            : Buffer.from(String(content), (encoding || 'utf8') as BufferEncoding),
        );
      await fs.promises.mkdir(nodePath.dirname(raw), { recursive: true });
      return fs.promises.writeFile(
        raw,
        content as string | Uint8Array,
        encoding as BufferEncoding | undefined,
      );
    },
    mkdir: async (raw: string): Promise<unknown> => {
      if (!active()) return fs.promises.mkdir(raw, { recursive: true });
      const result = await guest().makeDirectory(resolve(raw));
      if (!result.ok) throw new Error(result.error);
    },
    join: (...parts: string[]): string =>
      active()
        ? nodePath.posix.join(...parts.map((part) => String(part).replace(/\\/g, '/')))
        : nodePath.join(...parts),
    dirname: (raw: string): string =>
      active() ? nodePath.posix.dirname(resolve(raw)) : nodePath.dirname(raw),
  };
}
export = { createToolFiles };
