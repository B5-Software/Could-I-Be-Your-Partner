/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

export interface WalletTokenPolicy {
  chainId: number;
  address: string;
  symbol?: string;
  decimals: number;
  maxAmountAtoms?: string;
  maxSignedAtoms?: string;
  maxApprovalAtoms?: string;
  allowApprovals?: boolean;
  recipients?: unknown;
  spenders?: unknown;
  [key: string]: unknown;
}
export interface WalletLimits {
  maxValueWei: string;
  maxTotalValueWei: string;
  maxTotalFeeWei: string;
  maxTransactions: number;
  targets?: unknown;
  selectors?: unknown;
  allowCalldata?: unknown;
  allowReplacement?: unknown;
  tokens?: WalletTokenPolicy[];
  period?: {
    seconds: number;
    maxTotalValueWei: string;
    maxTotalFeeWei: string;
    maxTransactions: number;
    tokens?: WalletTokenPolicy[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}
export interface WalletUsageToken {
  transferAtoms: string;
  approvalAtoms: string;
}
export interface WalletUsage {
  valueWei: string;
  feeWei: string;
  transactions: number;
  tokens?: Record<string, WalletUsageToken>;
  [key: string]: unknown;
}
export type WalletPeriodSnapshot = {
  identity: { kind: string; id: string };
  seconds: number;
  originMs: number;
  startMs: number;
  endMs: number;
  clockRollback: boolean;
  limits: Record<string, unknown>;
  usage: Record<string, unknown>;
};
export type WalletBudgetSnapshot = {
  period?: WalletPeriodSnapshot | null;
  revoked: boolean;
  expiresAt: number;
  limits: Record<string, unknown>;
  usage: Record<string, unknown>;
};
export type WalletBudgetRow = {
  period?: boolean;
  label: string;
  used: string;
  limit: string;
  decimals?: number;
  asset: string;
  contract?: string;
  breakdown?: boolean;
  usedText: string;
  limitText: string | null;
};

import { tokenAmount } from './wallet-token-format';
import { chainLabel } from './wallet-chain';

function walletBudget(snapshot: WalletBudgetSnapshot | null): WalletBudgetRow[] {
  if (!snapshot) return [];
  const limits = snapshot.limits as unknown as WalletLimits;
  const usage = snapshot.usage as unknown as WalletUsage;
  const rows: Array<{
    label: string;
    used: string;
    limit: string;
    decimals: number;
    asset: string;
    contract?: string;
    breakdown?: boolean;
  }> = [
    {
      label: 'usedValue',
      used: usage.valueWei,
      limit: limits.maxTotalValueWei,
      decimals: 18,
      asset: '',
    },
    {
      label: 'usedFee',
      used: usage.feeWei,
      limit: limits.maxTotalFeeWei,
      decimals: 18,
      asset: '',
    },
    {
      label: 'usedCount',
      used: String(usage.transactions),
      limit: String(limits.maxTransactions),
      decimals: 0,
      asset: '',
    },
  ];
  for (const token of limits.tokens ?? []) {
    const id = `eip155:${token.chainId}/erc20:${token.address.toLowerCase()}`,
      used = usage.tokens?.[id] ?? { transferAtoms: '0', approvalAtoms: '0' };
    const asset = `${token.symbol || token.address} · ${chainLabel(token.chainId)}`;
    for (const [label, amount] of [
      ['usedTotal', String(BigInt(used.transferAtoms) + BigInt(used.approvalAtoms))],
      ['usedTransfer', used.transferAtoms],
      ['usedApproval', used.approvalAtoms],
    ] as Array<[string, string]>)
      rows.push({
        label,
        used: amount,
        limit: label === 'usedTotal' ? (token.maxSignedAtoms as string) : '0',
        decimals: token.decimals,
        asset,
        contract: token.address,
        breakdown: label !== 'usedTotal',
      });
  }
  const formatted: WalletBudgetRow[] = rows.map((row) => ({
    ...row,
    usedText: tokenAmount(row.used, row.decimals),
    limitText: row.limit === '0' ? null : tokenAmount(row.limit, row.decimals),
  }));
  if (snapshot.period)
    formatted.push(
      ...walletBudget({
        limits: snapshot.period.limits,
        usage: snapshot.period.usage,
      } as unknown as WalletBudgetSnapshot).map((row) => ({
        ...row,
        label: 'period' + (row.label[0] as string).toUpperCase() + row.label.slice(1),
        period: true,
      })),
    );
  return formatted;
}
function walletScopeValues(limits: Record<string, unknown>): Record<string, unknown> {
  const scopedLimits = limits as unknown as WalletLimits;
  return {
    maxValueEth: tokenAmount(scopedLimits.maxValueWei, 18),
    maxTotalValueEth: tokenAmount(scopedLimits.maxTotalValueWei, 18),
    maxTotalFeeEth: tokenAmount(scopedLimits.maxTotalFeeWei, 18),
    maxTransactions: scopedLimits.maxTransactions,
    targets: scopedLimits.targets,
    selectors: scopedLimits.selectors,
    allowCalldata: scopedLimits.allowCalldata,
    allowReplacement: scopedLimits.allowReplacement,
    tokens: (scopedLimits.tokens ?? []).map((t) => ({
      chainId: t.chainId,
      address: t.address,
      symbol: t.symbol,
      decimals: t.decimals,
      maxAmount: tokenAmount(t.maxAmountAtoms as string, t.decimals),
      maxSignedAmount: tokenAmount(t.maxSignedAtoms as string, t.decimals),
      maxApprovalAmount: tokenAmount(t.maxApprovalAtoms as string, t.decimals),
      allowApprovals: t.allowApprovals,
      recipients: t.recipients,
      spenders: t.spenders,
    })),
    ...(scopedLimits.period
      ? {
          period: {
            seconds: scopedLimits.period.seconds,
            maxTotalValueEth: tokenAmount(scopedLimits.period.maxTotalValueWei, 18),
            maxTotalFeeEth: tokenAmount(scopedLimits.period.maxTotalFeeWei, 18),
            maxTransactions: scopedLimits.period.maxTransactions,
            tokens: (
              walletScopeValues({
                maxValueWei: '0',
                maxTotalValueWei: '0',
                maxTotalFeeWei: '0',
                maxTransactions: 0,
                tokens: scopedLimits.period.tokens,
              }) as { tokens: unknown }
            ).tokens,
          },
        }
      : {}),
  };
}

export { walletBudget, walletScopeValues };
