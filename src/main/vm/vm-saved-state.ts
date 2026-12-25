/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const fs: typeof import('node:fs') = require('node:fs');
const path: typeof import('node:path') = require('node:path');
const os: typeof import('node:os') = require('node:os');
const crypto: typeof import('node:crypto') = require('node:crypto');
const { execFile }: typeof import('node:child_process') = require('node:child_process');
const TAG = 'cibyp-quick-resume';
const SCHEMA = 2;

interface FileIdentity {
  path: string;
  bytes: number;
  mtime: number;
}

interface SavedStateInstance {
  dir: string;
  guestArch?: string;
  accel?: { backend?: string } | null;
  config: {
    smp?: number;
    memMB?: number;
    netMode?: string;
    kernelCmdline?: string | null;
    timezone?: string;
    [key: string]: unknown;
  };
  opts: {
    imagePath: string;
    kernelPath: string;
    initrdPath: string;
    [key: string]: unknown;
  };
  overlayPath: string;
  emit(event: string, ...args: unknown[]): unknown;
}

interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

interface SavedStateRecord {
  schema?: number;
  signature?: string;
  disk?: unknown;
  key: string;
  seedPort: number;
  kind?: string;
  device: string;
  offset: number;
  bootId: string;
  [key: string]: unknown;
}

interface SnapshotInfo {
  snapshots?: Array<{ name?: string }>;
  [key: string]: unknown;
}

function fileIdentity(file: string): FileIdentity {
  const stat = fs.statSync(file);
  return { path: path.resolve(file), bytes: stat.size, mtime: stat.mtimeMs };
}

function compatibility(
  instance: SavedStateInstance,
  qemu: { exe: string },
  version: string | null,
): string {
  return crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        schema: SCHEMA,
        platform: process.platform,
        arch: process.arch,
        cpu: os.cpus()[0]?.model,
        guest: instance.guestArch,
        accel: instance.accel?.backend,
        smp: instance.config.smp,
        memMB: instance.config.memMB,
        netMode: instance.config.netMode,
        cmdline: instance.config.kernelCmdline || null,
        timezone: instance.config.timezone,
        version,
        files: [
          qemu.exe,
          instance.opts.imagePath,
          instance.opts.kernelPath,
          instance.opts.initrdPath,
        ].map(fileIdentity),
      }),
    )
    .digest('hex');
}

class VmSavedState {
  declare instance: SavedStateInstance;
  declare storage: SafeStorageLike | null | undefined;
  declare file: string;

  constructor(instance: SavedStateInstance, storage: SafeStorageLike | null | undefined) {
    this.instance = instance;
    this.storage = storage;
    this.file = path.join(instance.dir, 'saved-state.json');
  }

  get available(): boolean {
    try {
      return (
        !!this.storage?.isEncryptionAvailable() &&
        this.storage.getSelectedStorageBackend?.() !== 'basic_text'
      );
    } catch {
      return false;
    }
  }

  clear(): void {
    fs.rmSync(this.file, { force: true });
    fs.rmSync(this.file + '.tmp', { force: true });
  }

  consume(signature: string): (SavedStateRecord & { privateKey: string }) | null {
    let state: SavedStateRecord;
    try {
      state = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (
        !this.available ||
        state.schema !== SCHEMA ||
        state.signature !== signature ||
        JSON.stringify(state.disk) !== JSON.stringify(fileIdentity(this.instance.overlayPath))
      )
        return null;
      const privateKey = this.storage!.decryptString(Buffer.from(state.key, 'base64'));
      if (
        !privateKey.includes('PRIVATE KEY') ||
        !Number.isInteger(state.seedPort) ||
        state.seedPort < 1 ||
        state.seedPort > 65535
      )
        return null;
      if (
        state.kind === 'hibernate' &&
        (!/^\/dev\/[a-zA-Z0-9/_-]+$/.test(state.device) ||
          !Number.isSafeInteger(state.offset) ||
          state.offset < 1 ||
          !/^[a-f0-9-]{36}$/.test(state.bootId))
      )
        return null;
      if (state.kind !== 'hibernate' && state.kind !== 'qmp') return null;
      return { ...state, privateKey };
    } catch (error) {
      if ((error as { code?: string }).code !== 'ENOENT')
        this.instance.emit('serial', '[host] Saved VM state is unavailable; using a cold boot');
      return null;
    } finally {
      // Single use. A crash, disk mutation or failed load must never replay old RAM/disk state.
      this.clear();
    }
  }

  sealKey(privateKey: string): string {
    if (!this.available) throw new Error('OS-protected storage is unavailable for the resume key');
    return this.storage!.encryptString(privateKey).toString('base64');
  }

  publish(
    signature: string,
    key: string,
    seedPort: number,
    resume: Record<string, unknown> = { kind: 'qmp' },
  ): void {
    const state = {
      ...resume,
      schema: SCHEMA,
      signature,
      key,
      seedPort,
      savedAt: Date.now(),
      disk: fileIdentity(this.instance.overlayPath),
    };
    const fd = fs.openSync(this.file + '.tmp', 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(state));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(this.file + '.tmp', this.file);
  }
}

/** Only use qemu-img after the VM process has exited and released the disk. */
async function discardSnapshot(qemu: { img: string }, overlay: string): Promise<void> {
  const info = await new Promise<SnapshotInfo>((resolve, reject) => {
    execFile(
      qemu.img,
      ['info', '--output=json', overlay],
      { windowsHide: true, timeout: 15000 },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          resolve(JSON.parse(stdout));
        } catch (error) {
          reject(error);
        }
      },
    );
  });
  if (!info.snapshots?.some((snapshot) => snapshot.name === TAG)) return;
  await new Promise<void>((resolve, reject) => {
    execFile(
      qemu.img,
      ['snapshot', '-d', TAG, overlay],
      { windowsHide: true, timeout: 30000 },
      (error) => (error ? reject(error) : resolve()),
    );
  });
}

export = { VmSavedState, compatibility, discardSnapshot, TAG };
