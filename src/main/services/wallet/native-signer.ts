/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { APP_ROOT } = require('../../../shared/repo-paths') as { APP_ROOT: string };
const { EventEmitter } = require('node:events') as typeof import('node:events');
const { spawn } = require('node:child_process') as typeof import('node:child_process');
const fs = require('node:fs') as typeof import('node:fs'),
  path = require('node:path') as typeof import('node:path');

interface NativeSignerRuntime {
  lock: { protocol: number; engineVersion: string; [key: string]: unknown };
  MAX_BINARY: number;
  target(): { rust: string; binary: string; [key: string]: unknown };
  readRegular(file: string, maximum: number): Buffer;
  executable(bytes: Buffer, platform: string, arch: string): unknown;
  resolveManaged(resources: string, cache: string): { binary: string; [key: string]: unknown };
}

interface SignerFrame {
  type?: string;
  protocol?: unknown;
  version?: unknown;
  receipts?: unknown;
  authority?: unknown;
  portfolios?: unknown;
  agentScopes?: unknown;
  periodBudgets?: unknown;
  messages?: unknown;
  portfolioEquity?: unknown;
  portfolioSignatureRate?: unknown;
  portfolioAllowance?: unknown;
  vault?: unknown;
  error?: string;
  [key: string]: unknown;
}

const runtime = require('./native-binary') as NativeSignerRuntime;
const LIMIT = 131072;
class NativeSigner extends EventEmitter {
  ready: boolean;
  buffer: Buffer;
  closed: boolean;
  process: import('node:child_process').ChildProcess;
  exited: Promise<number | null>;

  constructor(directory: string) {
    super();
    this.ready = false;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    const processInfo = process as NodeJS.Process & { resourcesPath?: string };
    const resources = processInfo.resourcesPath || process.env.CIBYP_PACKAGED_RESOURCES;
    let binary: string;
    if (resources && fs.existsSync(path.join(resources, 'wallet-signer'))) {
      binary = runtime.resolveManaged(resources, path.join(directory, 'signer-cache')).binary;
    } else {
      if (
        process.env.CIBYP_PACKAGED_RESOURCES ||
        (resources && fs.existsSync(path.join(resources, 'app.asar')))
      )
        throw Error('WALLET_SIGNER_UNAVAILABLE');
      const root =
        path.basename(__dirname) === 'node-core' ? path.resolve(__dirname, '../..') : APP_ROOT;
      const spec = runtime.target(),
        prepared = path.join(
          root,
          'native/wallet-signer/target',
          spec.rust,
          'release',
          spec.binary,
        );
      binary =
        process.env.CIBYP_WALLET_SIGNER_BIN ||
        (fs.existsSync(prepared)
          ? prepared
          : path.join(root, 'native/wallet-signer/target/release', spec.binary));
      if (!path.isAbsolute(binary)) throw Error('WALLET_SIGNER_INTEGRITY');
      runtime.executable(
        runtime.readRegular(binary, runtime.MAX_BINARY),
        process.platform,
        process.arch,
      );
    }
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([name]) =>
        /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|HOME|USERPROFILE|LANG|LC_.*)$/i.test(name),
      ),
    );
    this.process = spawn(binary, ['--store', path.resolve(directory, 'signer-receipts')], {
      env,
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      shell: false,
    });
    this.exited = new Promise((resolve) => this.process.once('close', resolve));
    this.process.stdout!.on('data', (chunk: Buffer) => {
      if (this.closed) return;
      if (this.buffer.length + chunk.length > LIMIT) {
        this.kill();
        return;
      }
      const before = this.buffer;
      this.buffer = Buffer.concat([before, chunk]);
      before.fill(0);
      let newline: number;
      while ((newline = this.buffer.indexOf(10)) >= 0) {
        const line = this.buffer.subarray(0, newline);
        let value: SignerFrame;
        try {
          value = JSON.parse(line.toString('utf8'));
        } catch {
          this.kill();
          return;
        }
        line.fill(0);
        this.buffer = Buffer.from(this.buffer.subarray(newline + 1));
        if (!this.ready) {
          if (value.type === 'startup-error') {
            this.emit(
              'error',
              Error(
                /^WALLET_RECEIPT_STORE_(FAILED|BUSY)$/.test(value.error as string)
                  ? (value.error as string)
                  : 'WALLET_SIGNER_UNAVAILABLE',
              ),
            );
            this.kill();
            return;
          }
          if (
            value.type !== 'ready' ||
            value.protocol !== runtime.lock.protocol ||
            value.version !== runtime.lock.engineVersion ||
            value.receipts !== 1 ||
            value.authority !== 2 ||
            value.portfolios !== 1 ||
            value.agentScopes !== 1 ||
            value.periodBudgets !== 1 ||
            value.messages !== 1 ||
            value.portfolioEquity !== 1 ||
            value.portfolioSignatureRate !== 1 ||
            value.portfolioAllowance !== 1 ||
            value.vault !== 'CIBYP-WALLET/1'
          ) {
            this.kill();
            return;
          }
          this.ready = true;
        } else this.emit('message', value);
      }
    });
    this.process.stdin!.on('error', () => this.kill());
    this.process.once('error', () => {
      this.closed = true;
      this.buffer.fill(0);
      this.emit('error', Error('WALLET_SIGNER_UNAVAILABLE'));
    });
    this.process.once('exit', () => {
      this.closed = true;
      this.buffer.fill(0);
      this.emit('exit');
    });
  }
  send(message: Record<string, unknown>, callback: (error?: Error | null) => void): void {
    if (this.closed) {
      callback(Error('WALLET_SIGNER_UNAVAILABLE'));
      return;
    }
    const bytes = Buffer.from(
      (JSON.stringify({ protocol: runtime.lock.protocol, ...message }) as string) + '\n',
    );
    if (bytes.length > LIMIT) {
      bytes.fill(0);
      callback(Error('WALLET_SIGNER_FRAME_LIMIT'));
      return;
    }
    this.process.stdin!.write(bytes, (error) => {
      bytes.fill(0);
      callback(error);
    });
  }
  kill(): void {
    this.closed = true;
    this.buffer.fill(0);
    this.process?.kill();
  }
}
export { NativeSigner };
