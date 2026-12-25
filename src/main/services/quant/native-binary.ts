/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { createNativeRuntime } =
  require('../native-resource') as typeof import('../native-resource');

const runtime = createNativeRuntime(
  require('../../../../integrations/quant/runtime-lock.json') as Parameters<
    typeof createNativeRuntime
  >[0],
  'quant-engine',
) as ReturnType<typeof createNativeRuntime> & { developmentBinary: (root: string) => string };
runtime.developmentBinary = (root: string): string => {
  const fs = require('node:fs') as typeof import('node:fs'),
    path = require('node:path') as typeof import('node:path'),
    spec = runtime.target();
  const prepared = path.join(root, 'native/quant-engine/target', spec.rust, 'release', spec.binary);
  return fs.existsSync(prepared)
    ? prepared
    : path.join(root, 'native/quant-engine/target/release', spec.binary);
};

export = runtime;
