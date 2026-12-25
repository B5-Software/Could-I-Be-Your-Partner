/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
interface EthersInterface {
  getEvent(name: string): { topicHash: string };
  getFunction(name: string): { selector: string };
  decodeFunctionData(method: string, data: string): unknown[];
  encodeFunctionData(method: string, args: unknown): string;
}
const { Interface, ZeroAddress, MaxUint256 } = require('ethers') as {
  Interface: new (abi: string[]) => EthersInterface;
  ZeroAddress: string;
  MaxUint256: bigint;
};

// Uniswap's published Base and Base Sepolia deployments.
const PERMIT2 = '0x000000000022D473030F116dDEE9F6B43aC78BA3';
const MAX_ORDERED_NONCE = (1n << 48n) - 1n;
const permit2 = new Interface([
  'function allowance(address owner,address token,address spender) view returns(uint160 amount,uint48 expiration,uint48 nonce)',
  'function lockdown((address token,address spender)[] approvals)',
  'function invalidateNonces(address token,address spender,uint48 newNonce)',
  'function nonceBitmap(address owner,uint256 wordPos) view returns(uint256)',
  'function invalidateUnorderedNonces(uint256 wordPos,uint256 mask)',
  'event Approval(address indexed owner,address indexed token,address indexed spender,uint160 amount,uint48 expiration)',
  'event Permit(address indexed owner,address indexed token,address indexed spender,uint160 amount,uint48 expiration,uint48 nonce)',
  'event Lockdown(address indexed owner,address token,address spender)',
]);
const permit2Topics = ['Approval', 'Permit', 'Lockdown'].map(
  (name) => permit2.getEvent(name).topicHash,
);

function usesPermit2(protocol: unknown): boolean {
  if (protocol === undefined || protocol === 'erc20') return false;
  if (protocol === 'permit2') return true;
  throw new Error('WALLET_ALLOWANCE_PROTOCOL');
}

function isPermit2(to: string, chainId: number): boolean {
  return [8453, 84532].includes(chainId) && to.toLowerCase() === PERMIT2.toLowerCase();
}

const orderedSelector = permit2.getFunction('invalidateNonces').selector;
const unorderedSelector = permit2.getFunction('invalidateUnorderedNonces').selector;
function nonceMaintenance(to: string, data: string, chainId: number): boolean {
  return (
    isPermit2(to, chainId) &&
    [orderedSelector, unorderedSelector].includes(data.slice(0, 10).toLowerCase())
  );
}

function nonceValue(input: unknown, max: bigint = MaxUint256): bigint {
  if (typeof input !== 'string' || !/^(?:0|[1-9]\d{0,77}|0x[\da-f]{1,64})$/i.test(input))
    throw new Error('WALLET_PERMIT2_NONCE_INVALID');
  const value = BigInt(input);
  if (value > max) throw new Error('WALLET_PERMIT2_NONCE_INVALID');
  return value;
}

function unorderedNonce(input: unknown): { nonce: bigint; wordPos: bigint; mask: bigint } {
  const nonce = nonceValue(input);
  return { nonce, wordPos: nonce >> 8n, mask: 1n << (nonce & 255n) };
}

interface Permit2Description {
  kind: string;
  contract: string;
  tokenContract?: string;
  recipient?: string;
  permitNonce?: string;
  nextNonce?: string;
  rawTokenAmount?: string;
}

function describePermit2(
  to: string,
  data: string,
  value: bigint,
  chainId: number,
): Permit2Description | null {
  if (!isPermit2(to, chainId) || value !== 0n) return null;
  try {
    const selector = data.slice(0, 10).toLowerCase();
    const method =
      selector === orderedSelector
        ? 'invalidateNonces'
        : selector === unorderedSelector
          ? 'invalidateUnorderedNonces'
          : 'lockdown';
    if (
      data.length !==
      { lockdown: 266, invalidateNonces: 202, invalidateUnorderedNonces: 138 }[
        method as 'lockdown' | 'invalidateNonces' | 'invalidateUnorderedNonces'
      ]
    )
      return null;
    const args = permit2.decodeFunctionData(method, data);
    if (permit2.encodeFunctionData(method, args) !== data.toLowerCase()) return null;
    if (method === 'invalidateUnorderedNonces') {
      const [wordPos, mask] = args as [bigint, bigint];
      if (wordPos >> 248n || mask === 0n || mask & (mask - 1n)) return null;
      const bit = BigInt(mask.toString(2).length - 1);
      return {
        kind: 'permit2-signature-invalidate',
        contract: to,
        permitNonce: String((wordPos << 8n) | bit),
      };
    }
    if (method === 'lockdown') {
      const approvals = args[0] as [string, string][];
      if (approvals.length !== 1) return null;
      const [token, spender] = approvals[0];
      if (token === ZeroAddress || spender === ZeroAddress) return null;
      const pair = { contract: to, tokenContract: token, recipient: spender };
      return { ...pair, kind: 'permit2-lockdown', rawTokenAmount: '0' };
    }
    const [token, spender, nextNonce] = args as [string, string, bigint];
    if (token === ZeroAddress || spender === ZeroAddress) return null;
    const pair = { contract: to, tokenContract: token, recipient: spender };
    return nextNonce > 0n
      ? { ...pair, kind: 'permit2-allowance-invalidate', nextNonce: String(nextNonce) }
      : null;
  } catch {
    return null;
  }
}

export = {
  PERMIT2,
  MAX_ORDERED_NONCE,
  permit2,
  permit2Topics,
  usesPermit2,
  nonceValue,
  unorderedNonce,
  nonceMaintenance,
  describePermit2,
};
