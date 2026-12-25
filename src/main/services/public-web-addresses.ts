/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { BlockList, isIP } = require('node:net') as typeof import('node:net');
const dns = (require('node:dns') as typeof import('node:dns')).promises;

interface LookupAddress {
  address: string;
  family: number;
}

type DnsLookup = (hostname: string, options: { all: true }) => Promise<LookupAddress[]>;

const restricted = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3],
] as Array<[string, number]>)
  restricted.addSubnet(network, prefix, 'ipv4');
const globalV6 = new BlockList();
globalV6.addSubnet('2000::', 3, 'ipv6');
for (const [network, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
] as Array<[string, number]>)
  restricted.addSubnet(network, prefix, 'ipv6');

function isPublicAddress(address: unknown): boolean {
  if (typeof address !== 'string' || address.includes('%')) return false;
  const family = isIP(address);
  return family === 4
    ? !restricted.check(address, 'ipv4')
    : family === 6 && globalV6.check(address, 'ipv6') && !restricted.check(address, 'ipv6');
}

async function publicAddresses(
  host: string,
  lookup: DnsLookup = dns.lookup,
): Promise<LookupAddress[]> {
  const results = await lookup(host, { all: true });
  if (!results.length || results.some(({ address }) => !isPublicAddress(address)))
    throw Error('PUBLIC_HTTPS_NEWS_ADDRESS_REQUIRED');
  return results;
}

export { isPublicAddress, publicAddresses };
