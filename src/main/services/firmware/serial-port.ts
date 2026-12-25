/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

interface SerialPortInfo {
  path: string;
  vendorId: string;
  productId: string;
}

interface ModemFlags {
  dtr: boolean;
  rts: boolean;
  brk: boolean;
}

interface SignalOptions {
  dataTerminalReady?: boolean;
  requestToSend?: boolean;
  break?: boolean;
}

interface SerialPortOptions {
  path: string;
  baudRate: number;
  autoOpen: boolean;
  lock: boolean;
  highWaterMark: number;
}

interface NativeSerialPort {
  isOpen: boolean;
  on(event: 'data', listener: (bytes: Buffer) => void): unknown;
  on(event: 'error', listener: (error: unknown) => void): unknown;
  once(event: 'close', listener: () => void): unknown;
  open(callback: (error?: Error | null) => void): void;
  write(data: Buffer, callback: (error?: Error | null) => void): void;
  drain(callback: (error?: Error | null) => void): void;
  set(flags: ModemFlags, callback: (error?: Error | null) => void): void;
  update(options: { baudRate: number }, callback: (error?: Error | null) => void): void;
  close(callback: () => void): void;
}

interface SerialPortConstructor {
  new (options: SerialPortOptions): NativeSerialPort;
}

// Web Serial adapter for Espressif's esptool-js. Runs in the shared host
// backend; no Python installation, shell command or browser permission needed.
class HostSerialPort {
  declare info: SerialPortInfo;
  declare SerialPort: SerialPortConstructor;
  declare port: NativeSerialPort;
  declare signals: ModemFlags;
  declare readable: ReadableStream<Uint8Array>;
  declare writable: WritableStream<Uint8Array>;

  constructor(info: SerialPortInfo, SerialPort: SerialPortConstructor) {
    this.info = info;
    this.SerialPort = SerialPort;
  }
  getInfo(): { usbVendorId: number | undefined; usbProductId: number | undefined } {
    return {
      usbVendorId: parseInt(this.info.vendorId, 16) || undefined,
      usbProductId: parseInt(this.info.productId, 16) || undefined,
    };
  }
  async open(options: { baudRate: number }): Promise<void> {
    if (this.port?.isOpen) throw Error('SERIAL_ALREADY_OPEN');
    const port = new this.SerialPort({
      path: this.info.path,
      baudRate: options.baudRate,
      autoOpen: false,
      lock: true,
      highWaterMark: 65536,
    });
    this.port = port;
    this.signals = { dtr: false, rts: false, brk: false };
    await new Promise<void>((resolve, reject) =>
      port.open((error) => (error ? reject(error) : resolve())),
    );
    this.readable = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          const fail = (error: unknown): void => {
            try {
              controller.error(error);
            } catch {}
          };
          port.on('data', (bytes) => {
            if (controller.desiredSize === null) return;
            if (controller.desiredSize < -1048576) {
              fail(Error('SERIAL_BUFFER_LIMIT'));
              void this.close();
              return;
            }
            try {
              controller.enqueue(new Uint8Array(bytes));
            } catch {}
          });
          port.on('error', fail);
          port.once('close', () => {
            try {
              controller.close();
            } catch {}
          });
        },
      },
      { highWaterMark: 65536, size: (bytes) => bytes.byteLength },
    );
    this.writable = new WritableStream<Uint8Array>({
      write: (bytes) =>
        new Promise<void>((resolve, reject) =>
          port.write(Buffer.from(bytes), (error) =>
            error ? reject(error) : port.drain((error) => (error ? reject(error) : resolve())),
          ),
        ),
    });
  }
  async setSignals(signals: SignalOptions): Promise<void> {
    // serialport fills omitted modem flags with its defaults, while Web Serial
    // leaves them unchanged. Keep both ESP reset lines intact on partial writes.
    const flags: ModemFlags = { ...this.signals };
    for (const [web, native] of [
      ['dataTerminalReady', 'dtr'],
      ['requestToSend', 'rts'],
      ['break', 'brk'],
    ] as const)
      if (typeof signals[web] === 'boolean') flags[native] = signals[web] as boolean;
    await new Promise<void>((resolve, reject) =>
      this.port.set(flags, (error) => (error ? reject(error) : resolve())),
    );
    this.signals = flags;
  }
  setBaudRate(baudRate: number): Promise<void> {
    return new Promise<void>((resolve, reject) =>
      this.port.update({ baudRate }, (error) => (error ? reject(error) : resolve())),
    );
  }
  async close(): Promise<void> {
    if (this.port?.isOpen) await new Promise<void>((resolve) => this.port!.close(() => resolve()));
  }
}
export = { HostSerialPort };
