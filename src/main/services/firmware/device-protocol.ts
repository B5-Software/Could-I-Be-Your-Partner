/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface SerialPortLike {
  isOpen?: boolean;
  on(event: 'data', listener: (chunk: Buffer) => void): unknown;
  on(event: 'error' | 'open' | 'close', listener: () => void): unknown;
  removeAllListeners(event?: string): unknown;
  open(callback: (error?: Error | null) => void): void;
  close(callback: () => void): void;
  write(data: string, callback: (error?: Error | null) => void): void;
}

interface SerialPortConstructor {
  new (options: {
    path: string;
    baudRate: number;
    autoOpen: boolean;
    lock: boolean;
  }): SerialPortLike;
}

interface ReadDeviceCommandOptions {
  path: string;
  baudRate?: number;
  command: string;
  accept: (value: unknown) => boolean;
  SerialPort?: SerialPortConstructor;
  timeoutMs?: number;
  settleMs?: number;
}

interface Draw {
  cardIndex: number;
  isReversed: boolean;
}

// Application-mode USB reads. Never enters the ROM loader, toggles eFuses or
// accepts arbitrary commands from the frontend. Boot/INFO frames are not replies.
function readDeviceCommand({
  path,
  baudRate = 115200,
  command,
  accept,
  SerialPort,
  timeoutMs = 12000,
  settleMs = 600,
}: ReadDeviceCommandOptions): Promise<unknown> {
  return new Promise<unknown>((resolve, reject) => {
    let port: SerialPortLike | undefined,
      finished = false,
      sent = false,
      buffer = '',
      received = 0,
      settle: ReturnType<typeof setTimeout> | undefined;
    const timeout = setTimeout(() => finish(Error('TRNG_DEVICE_TIMEOUT')), timeoutMs);
    function finish(error?: Error | null, value?: unknown): void {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      clearTimeout(settle);
      if (port) {
        port.removeAllListeners('data');
        port.removeAllListeners('open');
        port.removeAllListeners('error');
        port.removeAllListeners('close');
        port.on('error', () => {});
        if (port.isOpen) port.close(() => {});
      }
      if (error) reject(error);
      else resolve(value);
    }
    try {
      const Type: SerialPortConstructor = SerialPort || require('serialport').SerialPort;
      port = new Type({ path, baudRate, autoOpen: false, lock: true });
      port.on('error', () => finish(Error('TRNG_DEVICE_IO')));
      port.on('close', () => finish(Error('TRNG_DEVICE_DISCONNECTED')));
      port.on('data', (chunk: Buffer) => {
        received += chunk.length;
        if (received > 65536) return finish(Error('TRNG_DEVICE_FRAME_LIMIT'));
        if (!sent) return;
        buffer += chunk.toString('utf8');
        if (buffer.length > 16384) return finish(Error('TRNG_DEVICE_FRAME_LIMIT'));
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() as string;
        if (buffer.length > 8192) return finish(Error('TRNG_DEVICE_FRAME_LIMIT'));
        for (const line of lines) {
          if (line.length > 8192) return finish(Error('TRNG_DEVICE_FRAME_LIMIT'));
          if (!line.trim().startsWith('{')) continue;
          let value: any;
          try {
            value = JSON.parse(line.trim());
          } catch {
            continue;
          }
          if (value.error) return finish(Error('TRNG_DEVICE_REJECTED'));
          if (accept(value)) return finish(null, value);
        }
      });
      port.open((error) => {
        if (error) return finish(Error('TRNG_DEVICE_IO'));
        if (finished) {
          if (port!.isOpen) port!.close(() => {});
          return;
        }
        settle = setTimeout(() => {
          sent = true;
          buffer = '';
          port!.write(command + '\n', (error) => {
            if (error) finish(Error('TRNG_DEVICE_IO'));
          });
        }, settleMs);
      });
    } catch {
      finish(Error('TRNG_DEVICE_IO'));
    }
  });
}
const isDraw = (value: unknown): value is Draw =>
  Number.isInteger((value as Draw | null | undefined)?.cardIndex) &&
  (value as Draw).cardIndex >= 0 &&
  (value as Draw).cardIndex < 78 &&
  typeof (value as Draw).isReversed === 'boolean';
export = { readDeviceCommand, isDraw };
