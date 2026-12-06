/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { createHash } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { inflateSync } = require('node:zlib');
const { HostSerialPort } = require('../../src/main/services/firmware/serial-port');
const {
  FirmwareService,
  readImage,
  checkSecurity,
  parseNetwork,
} = require('../../src/main/services/firmware');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cibyp-firmware-'));
  t.after(() => {
    assert.equal(path.dirname(directory), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('cibyp-firmware-'));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(directory, 'esp32c6-usb'));
  const image = {
    id: 'esp32c6-usb',
    chip: 'esp32c6',
    profile: 'development',
    walletEntropy: false,
    segments: [0, 0x10000, 0x20000].map((address, index) => {
      const data = Buffer.alloc(64, index);
      if (index !== 1) {
        data[0] = 0xe9;
        data.writeUInt16LE(13, 12);
      }
      const file = 'esp32c6-usb/' + index + '.bin';
      fs.writeFileSync(path.join(directory, file), data);
      return {
        file,
        address,
        size: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
      };
    }),
  };
  fs.writeFileSync(
    path.join(directory, 'manifest.json'),
    JSON.stringify({ version: 1, protocol: 2, firmwareVersion: '2.0.0', images: [image] }),
  );
  const state = {
    flags: 0,
    mac: '01:02:03:04:05:06',
    writes: 0,
    stubs: 0,
    connections: 0,
    closed: 0,
    size: '4MB',
    resets: [],
    modes: [],
  };
  const service = new FirmwareService({
    directory,
    ports: async () => [
      { path: 'USB-test', vendorId: '303a', productId: '1001' },
      { path: 'COM1' },
    ],
    loaderFactory: async () => {
      state.connections++;
      return {
        close: async () => state.closed++,
        loader: {
          chip: { CHIP_NAME: 'ESP32-C6', readMac: async () => state.mac },
          detectChip: async (mode) => state.modes.push(mode),
          getSecurityInfo: async () => ({ flags: state.flags, flashCryptCnt: 0 }),
          after: async (mode) => state.resets.push(mode),
          runStub: async () => state.stubs++,
          detectFlashSize: async () => state.size,
          flashSizeBytes: (size) => (size === '2MB' ? 2097152 : 4194304),
          writeFlash: async (options) => {
            assert.equal(options.eraseAll, false);
            assert.equal(options.flashSize, 'keep');
            assert.equal(options.fileArray.length, 3);
            assert.equal(typeof options.calculateMD5Hash, 'function');
            state.writes++;
            options.reportProgress(0, 32, 64);
            await sleep(2);
            options.reportProgress(2, 64, 64);
          },
        },
      };
    },
  });
  t.after(() => service.dispose());
  return { directory, image, state, service };
}
async function finished(service) {
  for (let i = 0; i < 100; i++) {
    const job = service.status();
    if (['failed', 'completed'].includes(job?.stage)) return job;
    await sleep(5);
  }
  throw Error('fixture did not finish');
}
test('firmware verifies each bundled byte and rejects wrong-chip and overlapping images before opening a device', (t) => {
  const f = fixture(t);
  assert.equal(readImage(f.directory, f.image).length, 3);
  const target = path.join(f.directory, f.image.segments[0].file);
  const wrong = structuredClone(f.image);
  wrong.chip = 'esp32c3';
  assert.throws(() => readImage(f.directory, wrong), /CHIP_MISMATCH/);
  const overlap = structuredClone(f.image);
  overlap.segments[1].address = 32;
  assert.throws(() => readImage(f.directory, overlap), /MANIFEST/);
  fs.appendFileSync(target, 'tamper');
  assert.throws(() => readImage(f.directory, f.image), /FIRMWARE_HASH_MISMATCH/);
  assert.equal(f.state.connections, 0);
  const image = structuredClone(f.image);
  image.segments[0].address = -1;
  assert.throws(() => readImage(f.directory, image), /MANIFEST/);
  image.segments[0].address = 0;
  image.segments[0].file = '../key';
  assert.throws(() => readImage(f.directory, image), /MANIFEST/);
});
test('protected, encrypted and unknown-security devices cannot be forced through ordinary flashing', async (t) => {
  const f = fixture(t);
  for (const value of [
    null,
    {},
    { flags: 1, flashCryptCnt: 0 },
    { flags: 4, flashCryptCnt: 0 },
    { flags: 0, flashCryptCnt: 2 },
  ])
    assert.throws(() => checkSecurity(value));
  f.state.flags = 1;
  await assert.rejects(f.service.inspect('USB-test'), /PROTECTED/);
  assert.equal(f.state.writes, 0);
  assert.equal(f.state.stubs, 0);
  assert.equal(f.state.closed, 1);
});
test('inspection is read-only; flash confirmation is single-use and identity is rechecked before a write', async (t) => {
  const f = fixture(t),
    ticket = await f.service.inspect('USB-test');
  assert.equal(f.state.writes, 0);
  assert.equal(f.state.stubs, 0);
  f.state.mac = 'changed';
  await f.service.flash({ token: ticket.token, confirmed: true });
  assert.equal((await finished(f.service)).error, 'FIRMWARE_DEVICE_CHANGED');
  assert.equal(f.state.writes, 0);
  assert.equal(f.state.stubs, 0);
  await assert.rejects(f.service.flash({ token: ticket.token, confirmed: true }), /CONFIRMATION/);
});
test('a device becoming protected after confirmation is never written', async (t) => {
  const f = fixture(t),
    ticket = await f.service.inspect('USB-test');
  f.state.flags = 4;
  await f.service.flash({ token: ticket.token, confirmed: true });
  assert.equal((await finished(f.service)).error, 'FIRMWARE_PROTECTED_DEVICE');
  assert.equal(f.state.writes, 0);
  assert.equal(f.state.stubs, 0);
});
test('bundled update uses verified segments, readback hashing, no erase-all and reports completion independently of UI lifetime', async (t) => {
  const f = fixture(t);
  assert.equal((await f.service.request('list')).ports.length, 1);
  await assert.rejects(f.service.inspect('COM1'), /PORT_NOT_FOUND/);
  const ticket = await f.service.inspect('USB-test');
  const job = await f.service.flash({ token: ticket.token, confirmed: true });
  assert.equal(typeof job.id, 'string');
  const result = await finished(f.service);
  assert.equal(result.stage, 'completed');
  assert.equal(result.progress, 100);
  assert.equal(result.verified, true);
  assert.equal(f.state.writes, 1);
  assert.equal(f.state.closed, 2);
});
test('tampering after inspection is caught before reconnecting or sending a flash command', async (t) => {
  const f = fixture(t),
    ticket = await f.service.inspect('USB-test');
  fs.appendFileSync(path.join(f.directory, f.image.segments[2].file), 'x');
  await assert.rejects(f.service.flash({ token: ticket.token, confirmed: true }), /HASH/);
  assert.equal(f.state.connections, 1);
  assert.equal(f.state.writes, 0);
});
test('source export contains only Micro build inputs, not caches, signing keys or Arduino sources', async () => {
  const service = new FirmwareService({ ports: async () => [] });
  try {
    const archive = await service.request('sources'),
      zip = new (require('adm-zip'))(Buffer.from(archive.base64, 'base64'));
    const names = zip.getEntries().map((entry) => entry.entryName);
    assert.equal(archive.name, 'CIBYP-Micro-source.zip');
    assert.ok(names.includes('CIBYP-Micro/ports/esp-idf/main/standalone.c'));
    assert.ok(names.includes('CIBYP-Micro/ports/esp-idf/main/trng_core.c'));
    assert.ok(names.every((name) => !/(target|\.ino|\.pem|\.key)(?:\/|$)/.test(name)));
  } finally {
    service.dispose();
  }
});

test('network replies support Micro STA and the original TRNG setup hotspot', () => {
  const base = { network: true, ssidHex: '4d6963726f', passwordHex: '' };
  const micro = { ...base, product: 'Micro', url: 'http://192.168.1.43', transport: 'sta' };
  assert.equal(parseNetwork(micro).url, 'http://192.168.1.43');
  assert.equal(parseNetwork({ ...micro, url: 'http://192.168.1.43@other.invalid' }), null);
  assert.equal(
    parseNetwork({ ...base, setupRequired: true, adminToken: '0'.repeat(32) }).url,
    'http://192.168.4.1',
  );
});

test('USB reset calls preserve the other signal with serialport flag defaults', async () => {
  const applied = [];
  class Port extends EventEmitter {
    open(callback) {
      this.isOpen = true;
      callback(null);
    }
    close(callback) {
      this.isOpen = false;
      this.emit('close');
      callback(null);
    }
    set(flags, callback) {
      applied.push({ ...flags });
      callback(null);
    }
  }
  const port = new HostSerialPort({ path: 'simulated' }, Port);
  await port.open({ baudRate: 115200 });
  await port.setSignals({ dataTerminalReady: false, requestToSend: true });
  await port.setSignals({ dataTerminalReady: true });
  await port.setSignals({ requestToSend: false });
  await port.close();
  assert.deepEqual(applied, [
    { dtr: false, rts: true, brk: false },
    { dtr: true, rts: true, brk: false },
    { dtr: true, rts: false, brk: false },
  ]);
});

test('manual BOOT keeps the chip in download mode through inspection and reports manual restart', async (t) => {
  const { service, state } = fixture(t);
  const ticket = await service.request('inspect', { port: 'USB-test', manualBoot: true });
  await service.flash({ token: ticket.token, confirmed: true });
  assert.equal((await finished(service)).needsReset, true);
  assert.deepEqual(state.modes, ['no_reset', 'no_reset']);
  assert.deepEqual(state.resets, []);
});

test('flash ID must report at least 4 MiB and the verified USB interface must match', async (t) => {
  const { service, state } = fixture(t);
  for (const [size, error] of [
    ['2MB', 'FIRMWARE_FLASH_TOO_SMALL'],
    [undefined, 'FIRMWARE_FLASH_SIZE_UNKNOWN'],
  ]) {
    state.size = size;
    const ticket = await service.inspect('USB-test');
    await service.flash({ token: ticket.token, confirmed: true });
    assert.equal((await finished(service)).error, error);
    assert.equal(state.writes, 0);
  }
  const ticket = await service.inspect('USB-test');
  service.ports = async () => [{ path: 'USB-test', vendorId: '10c4', productId: 'ea60' }];
  await service.flash({ token: ticket.token, confirmed: true });
  assert.equal((await finished(service)).error, 'FIRMWARE_DEVICE_CHANGED');
});

test('Espressif writeFlash programs and checks all four bundled S3 segments without changing NVS', async (t) => {
  const { ESPLoader, Transport } = await import('esptool-js');
  const storage = Buffer.alloc(4 * 1024 * 1024, 0xff);
  storage.fill(0x5a, 0x9000, 0x29000);
  const states = [];
  let part;
  const checks = [];
  const service = new FirmwareService({
    ports: async () => [{ path: 'S3-USB', vendorId: '303a', productId: '1001' }],
    publish: ({ job }) => states.push(job.stage),
    loaderFactory: async (info) => {
      const loader = new ESPLoader({
        transport: new Transport(new HostSerialPort(info, null)),
        baudrate: 115200,
        terminal: { clean() {}, write() {}, writeLine() {} },
      });
      loader.detectChip = async () => {
        loader.chip = { CHIP_NAME: 'ESP32-S3', readMac: async () => '01:02:03:04:05:06' };
      };
      loader.getSecurityInfo = async () => ({ flags: 0, flashCryptCnt: 0 });
      loader.after = async () => {};
      loader.runStub = async () => {
        loader.IS_STUB = true;
      };
      loader.detectFlashSize = async () => '4MB';
      loader.flashDeflBegin = async (size, packed, address) => {
        part = { address, size, blocks: [] };
        return Math.ceil(packed / loader.FLASH_WRITE_SIZE);
      };
      loader.flashDeflBlock = async (bytes, sequence) => {
        assert.equal(sequence, part.blocks.length);
        part.blocks.push(bytes);
      };
      loader.flashDeflFinish = async () => {
        const bytes = inflateSync(Buffer.concat(part.blocks));
        assert.equal(bytes.length, part.size);
        bytes.copy(storage, part.address);
      };
      loader.flashMd5sum = async (address, size) => {
        checks.push(address);
        return createHash('md5')
          .update(storage.subarray(address, address + size))
          .digest('hex');
      };
      return { loader, close: async () => {} };
    },
  });
  t.after(() => service.dispose());
  const ticket = await service.inspect('S3-USB');
  assert.equal(ticket.console, 'usb');
  assert.equal(ticket.imageId, 'esp32s3-usb');
  await service.flash({ token: ticket.token, confirmed: true });
  assert.equal((await finished(service)).verified, true);
  assert.deepEqual(checks, [0, 0x8000, 0x30000, 0x220000]);
  assert.ok(states.includes('verifying'));
  assert.ok(storage.subarray(0x9000, 0x29000).every((byte) => byte === 0x5a));
  assert.equal(storage.toString('ascii', 0x220000, 0x220008), 'CIBYPTA1');
});
