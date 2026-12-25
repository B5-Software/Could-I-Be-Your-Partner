/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
import type {
  ExecutionArrival,
  ExecutionArrivalComparison,
  ExecutionBenchmark,
  ExecutionEntryTrigger,
  ExecutionProtectiveExit,
  ExecutionSettlement,
} from './quant-execution-types';

function executionAmount(value: string, decimals: number): string {
  if (!/^\d+$/.test(value) || !Number.isInteger(decimals) || decimals < 0 || decimals > 30)
    return '—';
  if (!decimals) return value;
  const padded = value.padStart(decimals + 1, '0'),
    fraction = padded.slice(-decimals).replace(/0+$/, '');
  return padded.slice(0, -decimals) + (fraction ? '.' + fraction : '');
}
function executionPercent(value: string, total: string): number {
  if (!/^\d+$/.test(value) || !/^[1-9]\d*$/.test(total)) return 0;
  return Math.min(100, Number((BigInt(value) * 10000n) / BigInt(total)) / 100);
}
function wethPrice(usdc: string, weth: string): string {
  const base = BigInt(weth);
  return base > 0n ? executionAmount(String((BigInt(usdc) * 10n ** 18n) / base), 6) : '—';
}
function signedAmount(value: string, decimals: number): string {
  return (
    (value.startsWith('-') ? (value === '0' ? '' : '−') : value === '0' ? '' : '+') +
    executionAmount(value.replace(/^-/, ''), decimals)
  );
}
function poolPriceRatio(snapshot: ExecutionArrival): [bigint, bigint] {
  const sqrt = BigInt(snapshot.sqrt_price_x96);
  const squared = sqrt * sqrt;
  const q192 = 1n << 192n;
  // USDC atoms per WETH atom.
  return snapshot.weth_is_token0 ? [squared, q192] : [q192, squared];
}
function executionEntryCondition(trigger: ExecutionEntryTrigger): string {
  const relation = trigger.relation === 'at-or-below' ? '≤' : '≥';
  return relation + ' ' + executionAmount(trigger.price_atoms, 6) + ' USDC/WETH';
}
function executionEntryRows(
  observation: ExecutionArrival,
  label: (key: string) => string,
  locale?: string,
): [string, string][] {
  const [num, den] = poolPriceRatio(observation);
  return [
    [label('leEntryObserved'), executionAmount(String((num * 10n ** 18n) / den), 6) + ' USDC/WETH'],
    [
      label('leEntryBlock'),
      observation.block + ' · ' + new Date(observation.block_time * 1000).toLocaleString(locale),
    ],
  ];
}
function executionExitConditions(
  exit: ExecutionProtectiveExit,
  label: (key: string) => string,
): [string, string][] {
  const rows: [string, string][] = [
    [
      label('leStopLoss'),
      executionEntryCondition({
        relation: 'at-or-below',
        price_atoms: exit.stop_loss_price_atoms,
      }),
    ],
  ];
  if (exit.take_profit_price_atoms)
    rows.push([
      label('leTakeProfit'),
      executionEntryCondition({
        relation: 'at-or-above',
        price_atoms: exit.take_profit_price_atoms,
      }),
    ]);
  return rows;
}
function executionSettlementRows(
  side: 'buy' | 'sell',
  settlement: ExecutionSettlement | undefined,
  label: (key: string) => string,
): [string, string][] {
  if (!settlement) return [];
  const rows: [string, string][] = [];
  const { fill, fees } = settlement;
  if (fill.finalized) {
    rows.push([label('leReceiptCoverage'), fill.observed + ' / ' + fill.finalized]);
    if (fill.observed) {
      const buying = side === 'buy';
      const base = BigInt(buying ? fill.outputAtoms : fill.inputAtoms);
      const quote = BigInt(buying ? fill.inputAtoms : fill.outputAtoms);
      rows.push(
        [
          label('leActualInput'),
          executionAmount(fill.inputAtoms, buying ? 6 : 18) + (buying ? ' USDC' : ' WETH'),
        ],
        [
          label('leActualOutput'),
          executionAmount(fill.outputAtoms, buying ? 18 : 6) + (buying ? ' WETH' : ' USDC'),
        ],
        [label('leAverageFill'), wethPrice(quote.toString(), base.toString()) + ' USDC/WETH'],
      );
    }
  }
  if (fees.finalizedTransactions) {
    for (const [key, amount, count] of [
      ['leL2Gas', fees.l2GasWei, fees.l2Receipts],
      ['leL1DataFee', fees.l1DataFeeWei, fees.l1Receipts],
      ['leOperatorFee', fees.operatorFeeWei ?? null, fees.operatorReceipts ?? 0],
    ] as Array<[string, string | null, number]>) {
      rows.push([
        label(key),
        (amount === null ? '—' : executionAmount(amount, 18) + ' ETH') +
          ' · ' +
          count +
          ' / ' +
          fees.finalizedTransactions,
      ]);
    }
    if (fees.totalWei != null)
      rows.push([label('leActualFeeTotal'), executionAmount(fees.totalWei, 18) + ' ETH']);
  }
  return rows;
}
function executionBenchmarkRows(
  benchmark: ExecutionBenchmark,
  label: (key: string) => string,
  locale?: string,
): [string, string][] {
  return [
    [
      label('leBenchmarkPrice'),
      wethPrice(benchmark.marketUsdcAtoms, benchmark.marketWethAtoms) + ' USDC/WETH',
    ],
    [label('leBenchmarkCost'), signedAmount(benchmark.costBpsHundredths, 2) + ' bp'],
    [label('leBenchmarkBlocks'), benchmark.firstBlock + ' – ' + benchmark.lastBlock],
    [label('leProfilePool'), benchmark.pool],
    [
      label('leBenchmarkPeriod'),
      new Date(benchmark.firstTime * 1000).toLocaleString(locale) +
        ' – ' +
        new Date(benchmark.lastTime * 1000).toLocaleString(locale),
    ],
    [
      label('leBenchmarkSample'),
      benchmark.swapCount + ' · ' + executionAmount(benchmark.marketWethAtoms, 18) + ' WETH',
    ],
  ];
}
function executionArrivalRows(
  arrival: ExecutionArrival | undefined,
  comparison: ExecutionArrivalComparison | undefined,
  label: (key: string) => string,
  locale?: string,
): [string, string][] {
  if (!arrival || !comparison) return [];
  const rows: [string, string][] = [
    [label('leArrivalPrice'), executionAmount(comparison.referencePriceAtoms, 6) + ' USDC/WETH'],
    [
      label('leArrivalBlock'),
      arrival.block + ' · ' + new Date(arrival.block_time * 1000).toLocaleString(locale),
    ],
  ];
  if (comparison.costUsdcAtoms !== null && comparison.costBpsHundredths !== null)
    rows.push([
      label('leArrivalCost'),
      signedAmount(comparison.costUsdcAtoms, 6) +
        ' USDC · ' +
        signedAmount(comparison.costBpsHundredths, 2) +
        ' bp',
    ]);
  return rows;
}
export {
  executionAmount,
  signedAmount,
  executionPercent,
  executionSettlementRows,
  executionBenchmarkRows,
  executionArrivalRows,
  executionEntryCondition,
  executionEntryRows,
  executionExitConditions,
  poolPriceRatio,
};
