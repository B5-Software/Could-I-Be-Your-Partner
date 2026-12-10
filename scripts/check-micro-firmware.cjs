/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const path = require('node:path');
const { FirmwareService, readImage, readMicroSources } = require('../src/main/services/firmware');

function verify(
  root = path.resolve(__dirname, '..'),
  directory = path.join(root, 'assets/micro-firmware'),
) {
  const manifest = new FirmwareService({ directory }).manifest();
  const art = require('./check-tarot-art.cjs').verify(root);
  const expected = ['esp32s3-uart', 'esp32s3-usb'];
  if (
    manifest.product !== 'Micro' ||
    manifest.images.length !== expected.length ||
    expected.some((id) => !manifest.images.some((image) => image.id === id))
  ) {
    throw Error('MICRO_S3_VARIANTS_INVALID');
  }
  for (const image of manifest.images) {
    const byName = (name) =>
      image.segments.find((segment) => segment.file === image.id + '/' + name);
    const firmware = byName('cibyp_micro_esp32.bin');
    const artwork = byName('tarot-art.bin');
    if (
      image.chip !== 'esp32s3' ||
      image.psram !== false ||
      image.flashSize !== '4MB' ||
      !(image.memory?.staticInternalBytes > 0 && image.memory.staticInternalBytes <= 136 * 1024) ||
      image.segments.length !== 4 ||
      byName('bootloader.bin')?.address !== 0 ||
      byName('partition-table.bin')?.address !== 0x8000 ||
      firmware?.address !== 0x30000 ||
      firmware.size > 1536 * 1024 ||
      artwork?.address !== 0x220000 ||
      artwork.size !== 0x1e0000 ||
      artwork.sha256 !== art.sha256
    ) {
      throw Error('MICRO_S3_LAYOUT_INVALID: ' + image.id);
    }
    readImage(directory, image);
  }
  readMicroSources(directory, manifest);
  return { version: manifest.firmwareVersion, images: manifest.images.map((image) => image.id) };
}

if (require.main === module) console.log(JSON.stringify(verify()));
module.exports = { verify };
