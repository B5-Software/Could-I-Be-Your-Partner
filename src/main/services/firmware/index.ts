/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { APP_ROOT } = require('../../../shared/repo-paths') as { APP_ROOT: string };
const fs: typeof import('node:fs') = require('node:fs'),
  path: typeof import('node:path') = require('node:path');
const { createHash, randomUUID } = require('node:crypto') as typeof import('node:crypto');
const { isIPv4 } = require('node:net') as typeof import('node:net');
const { HostSerialPort } = require('./serial-port') as {
  HostSerialPort: new (info: SerialPortInfo, SerialPort: unknown) => { close(): Promise<void> };
};

interface SerialPortInfo {
  path: string;
  vendorId: string;
  productId: string;
  [key: string]: unknown;
}

interface FirmwareSegment {
  file: string;
  address: number;
  size: number;
  sha256: string;
  [key: string]: unknown;
}

interface FirmwareImage {
  id: string;
  profile: string;
  walletEntropy?: boolean;
  chip: string;
  segments: FirmwareSegment[];
  experimental?: boolean;
  flashSize?: string;
  [key: string]: unknown;
}

interface FirmwareManifest {
  version: number;
  protocol: number;
  images: FirmwareImage[];
  firmwareVersion?: unknown;
  product?: string;
  sourceZip?: { size: number; sha256: string; [key: string]: unknown };
  [key: string]: unknown;
}

interface SecurityInfo {
  flags: number;
  flashCryptCnt: number;
  [key: string]: unknown;
}

interface NetworkReply {
  network?: unknown;
  ssidHex: string;
  passwordHex: string;
  product?: unknown;
  url?: unknown;
  transport?: string;
  adminToken?: string;
  setupRequired?: unknown;
  restartRequired?: unknown;
  [key: string]: unknown;
}

interface ParsedNetwork {
  url: string;
  ssid: string;
  password: string;
  adminToken: string;
  restartRequired: boolean;
  setupRequired: boolean;
}

interface FlashFile {
  address: number;
  data: Uint8Array;
}

interface FirmwareLoader {
  chip: {
    CHIP_NAME?: string;
    readMac(loader: FirmwareLoader): Promise<string>;
    postConnect?(loader: FirmwareLoader): unknown;
  };
  detectChip(mode: string): Promise<unknown>;
  getSecurityInfo(...args: unknown[]): Promise<SecurityInfo>;
  after(action: string): Promise<unknown>;
  runStub(): Promise<unknown>;
  detectFlashSize(): Promise<unknown>;
  flashSizeBytes(capacity: unknown): number;
  writeFlash(options: Record<string, unknown>): Promise<unknown>;
}

interface FirmwareTransport {
  disconnect(): Promise<void>;
}

interface FirmwareConnection {
  loader: FirmwareLoader;
  close(): Promise<void>;
}

interface FirmwareTicket {
  token: string;
  port: string;
  chip: string;
  mac: string;
  securityHash: string;
  imageId: string;
  imageHash: string;
  console: string;
  manualBoot: boolean;
  expiresAt: number;
}

interface FirmwareJob {
  id: string;
  port: string;
  chip: string;
  imageId: string;
  stage: string;
  progress: number;
  error: string | null;
  createdAt: number;
  updatedAt?: number;
  verified?: boolean;
  needsReset?: boolean;
  [key: string]: unknown;
}

interface FirmwareProgressEvent {
  type: string;
  job: FirmwareJob | null;
}

interface FirmwareServiceOptions {
  directory?: string;
  publish?: (event: FirmwareProgressEvent) => void;
  ports?: () => SerialPortInfo[] | Promise<SerialPortInfo[]>;
  loaderFactory?: (info: SerialPortInfo) => FirmwareConnection | Promise<FirmwareConnection>;
}

interface FirmwareRequestInput {
  token?: string;
  confirmed?: unknown;
  port?: string;
  manualBoot?: unknown;
  [key: string]: unknown;
}

const hash = (bytes: string | Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');
function fail(message: string): never {
  throw Error(message);
}
const chipNames: Record<string, string> = {
  'ESP32-C3': 'esp32c3',
  'ESP32-C6': 'esp32c6',
  'ESP32-S31': 'esp32s31',
  'ESP32-S3': 'esp32s3',
};
const chipIds: Record<string, number> = { esp32c3: 5, esp32c6: 13, esp32s31: 32, esp32s3: 9 };
function consoleMode(info: SerialPortInfo): string {
  if (parseInt(info.vendorId, 16) !== 0x303a) return 'uart';
  if (parseInt(info.productId, 16) === 0x1001) return 'usb';
  fail('FIRMWARE_USB_UNSUPPORTED');
}

async function detect(loader: FirmwareLoader, manualBoot: boolean): Promise<string> {
  try {
    await loader.detectChip(manualBoot ? 'no_reset' : 'default_reset');
  } catch (error) {
    if (/^FIRMWARE_[A-Z_]+$/.test((error as { message?: unknown } | null)?.message as string))
      throw error;
    if (
      /UnexpectedChip(Id|Magic)Error/.test(
        (error as { constructor?: { name?: unknown } } | null)?.constructor?.name as string,
      )
    )
      fail('FIRMWARE_CHIP_UNSUPPORTED');
    fail('FIRMWARE_CONNECT_FAILED');
  }
  return chipNames[loader.chip?.CHIP_NAME as string] || fail('FIRMWARE_CHIP_UNSUPPORTED');
}

function readImage(directory: string, image: FirmwareImage | null | undefined): FlashFile[] {
  if (
    !image ||
    image.profile !== 'development' ||
    image.walletEntropy !== false ||
    !chipIds[image.chip]
  )
    fail('FIRMWARE_IMAGE_UNSUPPORTED');
  if (!Array.isArray(image.segments) || image.segments.length < 3 || image.segments.length > 5)
    fail('FIRMWARE_MANIFEST_INVALID');
  let previous = 0;
  return [...image.segments]
    .sort((a, b) => a.address - b.address)
    .map((segment) => {
      if (
        !new RegExp('^' + image.id + '/[a-zA-Z0-9_.-]+\\.bin$').test(segment.file) ||
        !Number.isSafeInteger(segment.address) ||
        segment.address < previous ||
        !Number.isSafeInteger(segment.size) ||
        segment.size <= 0 ||
        segment.size > 2 * 1024 * 1024 ||
        segment.address + segment.size > 4 * 1024 * 1024
      )
        fail('FIRMWARE_MANIFEST_INVALID');
      const file = path.join(directory, segment.file),
        base = fs.realpathSync(directory),
        real = fs.realpathSync(file);
      if (
        !real.startsWith(base + path.sep) ||
        !fs.lstatSync(file).isFile() ||
        fs.lstatSync(file).isSymbolicLink()
      )
        fail('FIRMWARE_PATH_INVALID');
      const data = fs.readFileSync(file);
      if (data.length !== segment.size || hash(data) !== segment.sha256)
        fail('FIRMWARE_HASH_MISMATCH');
      if (data[0] === 0xe9 && data.readUInt16LE(12) !== chipIds[image.chip])
        fail('FIRMWARE_CHIP_MISMATCH');
      previous = segment.address + segment.size;
      return { address: segment.address, data: new Uint8Array(data) };
    });
}
function checkSecurity(info: SecurityInfo | null | undefined): void {
  if (!info || !Number.isSafeInteger(info.flags) || !Number.isSafeInteger(info.flashCryptCnt))
    fail('FIRMWARE_SECURITY_UNKNOWN');
  // Never offer a "force" bypass. Ordinary bundled updates cannot provision,
  // decrypt, replace owner-signed firmware or overwrite a protected bootloader.
  if (info.flags & 5 || info.flashCryptCnt !== 0) fail('FIRMWARE_PROTECTED_DEVICE');
}
function readArtArchive(directory: string, manifest: FirmwareManifest | null | undefined): Buffer {
  const segment = manifest?.images?.[0]?.segments.find((item) =>
    item.file.endsWith('/tarot-art.bin'),
  );
  const file = path.join(directory, 'tarot-art.bin');
  if (
    !segment ||
    segment.size !== 0x1e0000 ||
    !fs.existsSync(file) ||
    !fs.lstatSync(file).isFile() ||
    fs.lstatSync(file).isSymbolicLink()
  )
    fail('FIRMWARE_SOURCE_INVALID');
  const bytes = fs.readFileSync(file);
  if (
    bytes.length !== segment.size ||
    hash(bytes) !== segment.sha256 ||
    bytes.toString('ascii', 0, 8) !== 'CIBYPTA1' ||
    bytes.readUInt32LE(8) !== 78
  )
    fail('FIRMWARE_HASH_MISMATCH');
  return bytes;
}
function readMicroSources(directory: string, manifest: FirmwareManifest): Buffer {
  const file = path.join(directory, 'CIBYP-Micro-source.zip');
  if (!fs.existsSync(file) || !fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink())
    fail('FIRMWARE_SOURCE_INVALID');
  const bytes = fs.readFileSync(file);
  if (bytes.length !== manifest.sourceZip?.size || hash(bytes) !== manifest.sourceZip!.sha256)
    fail('FIRMWARE_HASH_MISMATCH');
  return bytes;
}

function parseNetwork(reply: unknown): ParsedNetwork | null {
  const r = reply as NetworkReply;
  if (
    r?.network !== true ||
    !/^(?:[a-f0-9]{2}){1,32}$/.test(r.ssidHex) ||
    !/^(?:[a-f0-9]{2}){0,63}$/.test(r.passwordHex)
  )
    return null;
  let url = 'http://192.168.4.1';
  if (r.product === 'Micro') {
    if (
      typeof r.url !== 'string' ||
      !r.url.startsWith('http://') ||
      !isIPv4(r.url.slice(7)) ||
      !['ap', 'sta'].includes(r.transport as string)
    )
      return null;
    url = r.url;
  } else if (
    (r.passwordHex.length < 16 && r.setupRequired !== true) ||
    !/^[a-f0-9]{32}$/.test(r.adminToken as string)
  )
    return null;
  return {
    url,
    ssid: Buffer.from(r.ssidHex, 'hex').toString('utf8'),
    password: Buffer.from(r.passwordHex, 'hex').toString('ascii'),
    adminToken: r.product === 'Micro' ? '' : (r.adminToken as string),
    restartRequired: !!r.restartRequired,
    setupRequired: !!r.setupRequired,
  };
}

class FirmwareService {
  declare directory: string;
  declare publish: (event: FirmwareProgressEvent) => void;
  declare ports: (() => SerialPortInfo[] | Promise<SerialPortInfo[]>) | undefined;
  declare loaderFactory:
    ((info: SerialPortInfo) => FirmwareConnection | Promise<FirmwareConnection>) | undefined;
  declare tickets: Map<string, FirmwareTicket>;
  declare job: FirmwareJob | null;
  declare busy: boolean;
  declare disposed?: boolean;
  declare connection?: FirmwareConnection | null;
  declare task?: Promise<void>;

  constructor({
    directory,
    publish = () => {},
    ports,
    loaderFactory,
  }: FirmwareServiceOptions = {}) {
    const resources =
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ||
      process.env.CIBYP_PACKAGED_RESOURCES;
    const root =
      path.basename(__dirname) === 'node-core' ? path.resolve(__dirname, '../..') : APP_ROOT;
    const candidates = ['micro-firmware', 'trng-firmware'].flatMap((name) => [
      ...(resources
        ? [
            path.join(resources, 'app.asar.unpacked/assets', name),
            path.join(resources, 'app.asar/assets', name),
            path.join(resources, 'assets', name),
          ]
        : []),
      path.join(root, 'assets', name),
    ]);
    this.directory =
      directory ||
      candidates.find((item) => fs.existsSync(path.join(item, 'manifest.json'))) ||
      candidates.at(-1)!;
    this.publish = publish;
    this.ports = ports;
    this.loaderFactory = loaderFactory;
    this.tickets = new Map<string, FirmwareTicket>();
    this.job = null;
    this.busy = false;
  }
  manifest(): FirmwareManifest {
    const file = path.join(this.directory, 'manifest.json');
    if (!fs.existsSync(file)) return { version: 1, protocol: 2, images: [] };
    const value = JSON.parse(fs.readFileSync(file, 'utf8')) as FirmwareManifest;
    if (
      value.version !== 1 ||
      value.protocol !== 2 ||
      !Array.isArray(value.images) ||
      value.images.some((image) => !/^esp32(?:c3|c6|s3|s31)-(?:uart|usb)$/.test(image.id))
    )
      fail('FIRMWARE_MANIFEST_INVALID');
    return value;
  }
  async listPorts(): Promise<SerialPortInfo[]> {
    return (await (this.ports ? this.ports() : require('serialport').SerialPort.list())).filter(
      (info: SerialPortInfo) => info.vendorId && info.productId,
    );
  }
  status(): FirmwareJob | null {
    return this.job ? structuredClone(this.job) : null;
  }
  update(fields: Partial<FirmwareJob>): void {
    Object.assign(this.job!, fields, { updatedAt: Date.now() });
    try {
      this.publish({ type: 'firmware-progress', job: this.status() });
    } catch {}
  }
  async connect(info: SerialPortInfo): Promise<FirmwareConnection> {
    if (this.loaderFactory) return this.loaderFactory(info);
    const { ESPLoader, Transport } = (await import('esptool-js')) as unknown as {
      ESPLoader: new (options: Record<string, unknown>) => FirmwareLoader;
      Transport: new (device: unknown, tracing: boolean) => FirmwareTransport;
    };
    const device = new HostSerialPort(info, require('serialport').SerialPort),
      transport = new Transport(device, false);
    const loader = new ESPLoader({
      transport,
      baudrate: 115200,
      terminal: { clean() {}, write() {}, writeLine() {} },
      debugLogging: false,
    });
    return {
      loader,
      close: async () => {
        try {
          await transport.disconnect();
        } catch {
          await device.close();
        }
      },
    };
  }
  async inspect(port: string, manualBoot = false): Promise<unknown> {
    if (this.disposed) fail('FIRMWARE_STOPPED');
    if (this.busy) fail('FIRMWARE_BUSY');
    this.busy = true;
    let connection: FirmwareConnection | undefined;
    try {
      const info =
        (await this.listPorts()).find((item) => item.path === port) ||
        fail('FIRMWARE_PORT_NOT_FOUND');
      const console = consoleMode(info);
      connection = await this.connect(info);
      this.connection = connection;
      if (this.disposed) fail('FIRMWARE_STOPPED');
      const loader = connection.loader;
      const chip = await detect(loader, manualBoot);
      const security = await loader.getSecurityInfo(false);
      checkSecurity(security);
      const mac = await loader.chip.readMac(loader);
      const manifest = this.manifest();
      const image = manifest.images.find((item) => item.id === chip + '-' + console);
      if (!image) fail('FIRMWARE_IMAGE_MISSING');
      readImage(this.directory, image);
      const token = randomUUID(),
        ticket: FirmwareTicket = {
          token,
          port,
          chip,
          mac,
          securityHash: hash(JSON.stringify(security)),
          imageId: image.id,
          imageHash: hash(JSON.stringify(image)),
          console,
          manualBoot,
          expiresAt: Date.now() + 120000,
        };
      for (const [id, entry] of this.tickets)
        if (entry.expiresAt < Date.now()) this.tickets.delete(id);
      if (this.tickets.size >= 16) this.tickets.clear();
      if (!manualBoot) await loader.after('hard_reset');
      this.tickets.set(token, ticket);
      return {
        ...ticket,
        experimental: !!image.experimental,
        profile: image.profile,
        firmwareVersion: manifest.firmwareVersion,
        flashSize: image.flashSize || '4MB',
        sha256: image.segments.map((item) => item.sha256),
      };
    } finally {
      try {
        await connection?.close();
      } finally {
        this.connection = null;
        this.busy = false;
      }
    }
  }
  async flash(input: FirmwareRequestInput): Promise<FirmwareJob | null> {
    if (this.disposed) fail('FIRMWARE_STOPPED');
    if (this.busy) fail('FIRMWARE_BUSY');
    const ticket = this.tickets.get(input.token as string);
    this.tickets.delete(input.token as string);
    if (!ticket || ticket.expiresAt < Date.now() || input.confirmed !== true)
      fail('FIRMWARE_CONFIRMATION_REQUIRED');
    const image =
      this.manifest().images.find((item) => item.id === ticket.imageId) ||
      fail('FIRMWARE_IMAGE_MISSING');
    if (hash(JSON.stringify(image)) !== ticket.imageHash) fail('FIRMWARE_HASH_MISMATCH');
    const files = readImage(this.directory, image);
    this.busy = true;
    this.job = {
      id: randomUUID(),
      port: ticket.port,
      chip: ticket.chip,
      imageId: image.id,
      stage: 'connecting',
      progress: 0,
      error: null,
      createdAt: Date.now(),
    };
    this.update({});
    this.task = this.perform(ticket, files)
      .catch((error: unknown) =>
        this.update({
          stage: 'failed',
          error: /^FIRMWARE_[A-Z_]+$/.test(
            (error as { message?: unknown } | null | undefined)?.message as string,
          )
            ? ((error as { message?: unknown } | null | undefined)?.message as string)
            : /MD5 of file does not match/.test(
                  (error as { message?: unknown } | null | undefined)?.message as string,
                )
              ? 'FIRMWARE_VERIFY_FAILED'
              : 'FIRMWARE_WRITE_FAILED',
        }),
      )
      .finally(() => {
        this.busy = false;
        this.connection = null;
      });
    return this.status();
  }
  async perform(ticket: FirmwareTicket, files: FlashFile[]): Promise<void> {
    const info =
      (await this.listPorts()).find((item) => item.path === ticket.port) ||
      fail('FIRMWARE_PORT_NOT_FOUND');
    if (consoleMode(info) !== ticket.console) fail('FIRMWARE_DEVICE_CHANGED');
    const connection = await this.connect(info);
    this.connection = connection;
    try {
      if (this.disposed) fail('FIRMWARE_STOPPED');
      const loader = connection.loader;
      const chip = await detect(loader, ticket.manualBoot);
      const security = await loader.getSecurityInfo(false);
      checkSecurity(security);
      if (
        chip !== ticket.chip ||
        (await loader.chip.readMac(loader)) !== ticket.mac ||
        hash(JSON.stringify(security)) !== ticket.securityHash
      )
        fail('FIRMWARE_DEVICE_CHANGED');
      await loader.chip.postConnect?.(loader);
      await loader.runStub();
      if (this.disposed) fail('FIRMWARE_STOPPED');
      const capacity = await loader.detectFlashSize();
      const capacityBytes = capacity ? loader.flashSizeBytes(capacity) : -1;
      if (!Number.isSafeInteger(capacityBytes) || capacityBytes <= 0)
        fail('FIRMWARE_FLASH_SIZE_UNKNOWN');
      if (capacityBytes < 4 * 1024 * 1024) fail('FIRMWARE_FLASH_TOO_SMALL');
      this.update({ stage: 'writing' });
      const total = files.reduce((sum, file) => sum + file.data.length, 0);
      await loader.writeFlash({
        fileArray: files,
        flashMode: 'keep',
        flashFreq: 'keep',
        // Capacity was checked above. Keep the bundled bootloader header and
        // verify readback against exactly the selected image, even on larger flash.
        flashSize: 'keep',
        eraseAll: false,
        compress: true,
        reportProgress: (index: number, written: number, size: number) => {
          const before = files.slice(0, index).reduce((sum, file) => sum + file.data.length, 0);
          this.update({
            ...(index === files.length - 1 && written === size ? { stage: 'verifying' } : {}),
            progress: Math.min(
              99,
              Math.floor(
                ((before + files[index].data.length * Math.min(1, written / size)) / total) * 100,
              ),
            ),
          });
        },
        calculateMD5Hash: (bytes: Uint8Array) => createHash('md5').update(bytes).digest('hex'),
      });
      let needsReset = ticket.manualBoot;
      if (!needsReset) {
        this.update({ stage: 'resetting', progress: 99, verified: true });
        try {
          await loader.after('hard_reset');
        } catch {
          needsReset = true;
        }
      }
      this.update({ stage: 'completed', progress: 100, verified: true, needsReset });
    } finally {
      await connection.close();
    }
  }
  async request(action: string, input: FirmwareRequestInput = {}): Promise<unknown> {
    if (this.disposed) fail('FIRMWARE_STOPPED');
    if (action === 'sources') {
      const manifest = this.manifest();
      if (manifest.product === 'Micro')
        return {
          name: 'CIBYP-Micro-source.zip',
          base64: readMicroSources(this.directory, manifest).toString('base64'),
        };
      const source = path.resolve(this.directory, '../../IoT-Firmware/CIBYP-TRNG'),
        zip = new (
          require('adm-zip') as new () => {
            addFile(name: string, data: Buffer): unknown;
            toBuffer(): Buffer;
          }
        )();
      const base = fs.realpathSync(source);
      for (const file of require('./source-files.json') as string[]) {
        const target = path.join(base, file),
          real = fs.realpathSync(target);
        if (
          !real.startsWith(base + path.sep) ||
          fs.lstatSync(target).isSymbolicLink() ||
          !fs.lstatSync(target).isFile() ||
          fs.statSync(target).size > 1024 * 1024
        )
          fail('FIRMWARE_SOURCE_INVALID');
        zip.addFile('CIBYP-TRNG/' + file, fs.readFileSync(target));
      }
      zip.addFile(
        'CIBYP-TRNG/resources/tarot-art.bin',
        readArtArchive(this.directory, this.manifest()),
      );
      return { name: 'CIBYP-TRNG-Rust-IDF.zip', base64: zip.toBuffer().toString('base64') };
    }
    if (action === 'list')
      return { ports: await this.listPorts(), firmware: this.manifest(), job: this.status() };
    if (action === 'status') return this.status();
    if (action === 'network') {
      if (this.busy) fail('FIRMWARE_BUSY');
      this.busy = true;
      try {
        if (!(await this.listPorts()).some((info) => info.path === input.port))
          fail('FIRMWARE_PORT_NOT_FOUND');
        const value = await (
          require('./device-protocol') as {
            readDeviceCommand: (options: {
              path: string;
              command: string;
              accept: (reply: unknown) => boolean;
            }) => Promise<unknown>;
          }
        ).readDeviceCommand({
          path: input.port as string,
          command: 'NETWORK',
          accept: (reply: unknown) => !!parseNetwork(reply),
        });
        return parseNetwork(value);
      } finally {
        this.busy = false;
      }
    }
    if (action === 'inspect') return this.inspect(input.port as string, input.manualBoot === true);
    if (action === 'flash') return this.flash(input);
    fail('FIRMWARE_ACTION_UNSUPPORTED');
  }
  dispose(): void {
    this.disposed = true;
    void this.connection?.close();
  }
}
export = {
  FirmwareService,
  readImage,
  checkSecurity,
  readArtArchive,
  readMicroSources,
  parseNetwork,
};
