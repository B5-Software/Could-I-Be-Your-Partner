/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const runtime = require('../native-resource').createNativeRuntime(
  require('../../../../integrations/wallet/runtime-lock.json'),
  'wallet-signer',
);
export = runtime;
