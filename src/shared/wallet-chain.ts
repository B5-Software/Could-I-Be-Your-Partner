/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const validEvmChainId = (id: unknown): boolean => Number.isSafeInteger(id) && (id as number) > 0;
const chainLabel = (id: number): string =>
  id === 8453 ? 'Base' : id === 84532 ? 'Base Sepolia' : 'eip155:' + id;
export { validEvmChainId, chainLabel };
