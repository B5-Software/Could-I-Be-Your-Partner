/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { chainLabel } = require('../shared/wallet-chain');
const { walletBudget, walletScopeValues } = require('../shared/wallet-budget');
const { tokenAmount } = require('../shared/wallet-token-format');
const { TuiWalletPeriods } = require('./wallet-periods');
interface TuiOption {
  label: string;
  value: any;
}
interface WalletBrowserLike {
  call(action: string, input?: Record<string, any>): Promise<any>;
  menu(
    title: string,
    options: TuiOption[],
    onChoose: (value: any) => any,
    subtitle?: string,
    back?: () => any,
  ): any;
  input(
    title: string,
    callback: (value: string) => any,
    options?: { masked?: boolean; value?: string; back?: () => any },
  ): any;
  text(key: string): string;
  status(value: string): string;
  notify(text: string): any;
  open(...args: any[]): any;
  policySummary(limits: any): string;
  policyScope(wallet: any, done: (limits: any) => any, options?: { periodLocked?: boolean }): any;
  inspect(id: any, offset?: number, back?: () => any, raw?: boolean): any;
  allowances(wallet: any, selection?: any, onBack?: () => any): any;
}
interface PortfolioCreateDraft {
  operation: string;
  walletIds: any[];
  hours: number;
  maxFeeEth: string;
  name?: any;
  chainId?: any;
  limits?: any;
  equityFloorUsd?: any;
  signatureRate?: any;
  [key: string]: any;
}
interface PortfolioEditDraft {
  operation: string;
  id: any;
  revision: any;
  name: string;
  maxFeeEth: string;
  equityFloorUsd?: any;
  hours?: any;
  limits?: any;
  signatureRate?: any;
  [key: string]: any;
}
class TuiWalletPortfolios {
  declare w: WalletBrowserLike;
  constructor(browser: WalletBrowserLike) {
    this.w = browser;
  }
  async open(offset: number = 0): Promise<any> {
    const page = await this.w.call('portfolio.list', { offset });
    this.w.menu(
      this.w.text('portfolioTitle'),
      [
        { label: this.w.text('portfolioBack'), value: 'back' },
        { label: this.w.text('portfolioCreate'), value: 'create' },
        ...page.items.map((p: any) => ({
          label: `${p.name} · ${chainLabel(p.chainId)} · ${this.w.text('portfolio' + p.state[0].toUpperCase() + p.state.slice(1))}`,
          value: p.id,
        })),
        ...(offset ? [{ label: this.w.text('portfolioPrevious'), value: 'previous' }] : []),
        ...(page.next !== null ? [{ label: this.w.text('portfolioPageNext'), value: 'next' }] : []),
      ],
      async (value) => {
        if (value === 'back') return this.w.open();
        if (value === 'create') return this.create();
        if (value === 'previous') return this.open(Math.max(0, offset - 20));
        if (value === 'next') return this.open(page.next);
        return this.detail(value);
      },
      this.w.text('portfolioHint'),
      () => this.w.open(),
    );
  }
  async detail(id: string): Promise<any> {
    const [result, data] = await Promise.all([
        this.w.call('portfolio.get', { id }),
        this.w.call('list'),
      ]),
      p = result.portfolio;
    const names = new Map<any, any>(data.wallets.map((w: any): [any, any] => [w.id, w.name]));
    const rows = walletBudget({ limits: p.limits, usage: result.usage, period: result.period });
    this.w.menu(
      p.name,
      [
        { label: this.w.text('portfolioBack'), value: 'back' },
        { label: this.w.text('portfolioMembers'), value: 'members' },
        { label: this.w.text('portfolioScope'), value: 'scope' },
        { label: this.w.text('usageTitle'), value: 'usage' },
        { label: this.w.text('portfolioHoldings'), value: 'holdings' },
        ...([8453, 84532].includes(p.chainId)
          ? [
              { label: this.w.text('portfolioExposure'), value: 'exposure' },
              { label: this.w.text('portfolioPerformance'), value: 'performance' },
            ]
          : []),
        ...(p.equityFloorUsdAtomic && result.state !== 'removed'
          ? [{ label: this.w.text('portfolioEquityCheck'), value: 'equity' }]
          : []),
        { label: this.w.text('portfolioRevisions'), value: 'revisions' },
        ...(result.state !== 'removed'
          ? [{ label: this.w.text('portfolioEdit'), value: 'edit' }]
          : []),
        ...(result.state !== 'removed'
          ? [
              ...(result.state === 'active'
                ? [{ label: this.w.text('portfolioPause'), value: 'pause' }]
                : [{ label: this.w.text('portfolioResume'), value: 'active' }]),
              { label: this.w.text('portfolioRemove'), value: 'removed' },
            ]
          : []),
      ],
      async (value) => {
        if (value === 'back') return this.open();
        if (value === 'usage') return this.usage(result, rows);
        if (value === 'holdings') return this.holdings(id);
        if (value === 'performance') return this.performance(p, names);
        if (value === 'exposure')
          return this.exposure(id, p.chainId === 8453 ? 'base' : 'base-sepolia');
        if (value === 'equity') return this.equity(id);
        if (value === 'revisions') return this.revisions(id);
        if (value === 'edit') return this.edit(result);
        if (value === 'scope' || value === 'members')
          return this.w.menu(
            this.w.text(value === 'scope' ? 'portfolioScope' : 'portfolioMembers'),
            [{ label: this.w.text('portfolioBack'), value: 'back' }],
            () => this.detail(id),
            value === 'scope'
              ? this.w.policySummary(walletScopeValues(p.limits))
              : p.members
                  .map((m: any) => `${names.get(m.walletId) ?? m.walletId}\n${m.address}`)
                  .join('\n\n'),
            () => this.detail(id),
          );
        if (value === 'pause') {
          await this.w.call('portfolio.pause', { id, revision: result.revision });
          return this.detail(id);
        }
        return this.confirm(
          { operation: value, id, revision: result.revision },
          () => this.detail(id),
          p.name,
        );
      },
      chainLabel(p.chainId) +
        ' · ' +
        this.w.text('portfolio' + result.state[0].toUpperCase() + result.state.slice(1)) +
        '\n' +
        this.w.text('portfolioMembers') +
        ' · ' +
        p.members.length +
        '\n' +
        p.members
          .slice(0, 3)
          .map((m: any) => names.get(m.walletId) ?? m.address)
          .join(' · ') +
        '\n\n' +
        this.w.text('portfolioHint') +
        (p.equityFloorUsdAtomic && result.state !== 'removed'
          ? `\n${this.w.text('portfolioEquityFloor')} · ${tokenAmount(p.equityFloorUsdAtomic, 8)} USD`
          : '') +
        (result.signatureRate && result.state !== 'removed'
          ? `\n${this.w.text('portfolioRate')} · ${this.rateStatus(result.signatureRate)}`
          : '') +
        (p.allowanceCeiling && result.state !== 'removed'
          ? `\n${this.w.text('portfolioAllowanceCeiling')} · ${tokenAmount(p.allowanceCeiling.atoms, p.allowanceCeiling.decimals)} ${p.allowanceCeiling.token}`
          : ''),
      () => this.open(),
    );
  }
  rateLabel(rate: any): string {
    return rate
      ? `${rate.maxSignatures} / ${rate.windowSeconds} s`
      : this.w.text('portfolioRateDisabled');
  }
  rateStatus(rate: any): string {
    const message =
      rate.status === 'clock-rollback'
        ? this.w.status('WALLET_PORTFOLIO_RATE_CLOCK_ROLLBACK')
        : this.w.text(
            (
              {
                ready: 'portfolioRateReady',
                limited: 'portfolioRateLimited',
                settling: 'portfolioRateSettling',
              } as Record<string, string>
            )[rate.status],
          );
    return `${rate.used} / ${rate.maxSignatures} · ${rate.windowSeconds} s · ${message}${rate.nextEligibleAt ? ' · ' + this.w.text('portfolioRateNext') + ' ' + new Date(rate.nextEligibleAt).toLocaleString() : ''}`;
  }
  editRate(current: any, save: (rate: any) => any, back: () => any): any {
    const read = (text: string, max: number): number => {
      const value = Number(text);
      if (!/^\d+$/.test(text) || !Number.isInteger(value) || value < 1 || value > max)
        throw Error('WALLET_PORTFOLIO_RATE_INVALID');
      return value;
    };
    const window: () => any = () =>
      this.w.input(
        this.w.text('portfolioRateWindow'),
        (text) => {
          if (!text.trim()) return save(null);
          const windowSeconds = read(text.trim(), 300);
          return this.w.input(
            this.w.text('portfolioRateLimit'),
            (value) => save({ windowSeconds, maxSignatures: read(value.trim(), 1000) }),
            { value: current ? String(current.maxSignatures) : '', back: window },
          );
        },
        { value: current ? String(current.windowSeconds) : '', back },
      );
    return window();
  }
  async performance(
    portfolio: any,
    names: Map<any, any>,
    walletId?: any,
    offset: number = 0,
    snapshotId?: any,
    pricingOffset: number = 0,
  ): Promise<any> {
    const limit = 5;
    const report = await this.w.call('portfolio.performance', {
      id: portfolio.id,
      walletId,
      offset,
      limit,
      snapshotId,
    });
    const { totals, fees, historicalFees } = report;
    const t = (key: string) => this.w.text(key);
    const back = () => this.detail(portfolio.id);
    const view = () =>
      this.performance(portfolio, names, walletId, offset, undefined, pricingOffset);
    const amount = (value: any, unit: string): string => (value ? value.amount + ' ' + unit : '—');
    const fee = (wei: any): string => (wei === null ? '—' : tokenAmount(wei, 18) + ' ETH');
    const historical = historicalFees?.available
      ? `${t('portfolioPerformanceHistoricalFees')} · ${amount(historicalFees.totalUsdc ?? historicalFees.knownUsdc, 'USDC')} · ${historicalFees.priced}/${historicalFees.transactions}`
      : '';
    const pickWallet = () =>
      this.w.menu(
        t('portfolioMembers'),
        [
          { label: t('portfolioPerformanceAll'), value: '' },
          ...portfolio.members.map((member: any) => ({
            label: names.get(member.walletId) ?? member.address,
            value: member.walletId,
          })),
        ],
        (nextWallet) => this.performance(portfolio, names, nextWallet || undefined),
        '',
        view,
      );
    return this.w.menu(
      t('portfolioPerformance'),
      [
        { label: t('portfolioBack'), value: 'back' },
        { label: t('portfolioMembers'), value: 'wallet' },
        { label: t('portfolioPerformanceFees'), value: 'fees' },
        ...(historicalFees?.available && historicalFees.transactions
          ? [
              {
                label: t(
                  pricingOffset ? 'portfolioPerformancePriceNext' : 'portfolioPerformancePrice',
                ),
                value: 'price',
              },
            ]
          : []),
        { label: t('periodRefresh'), value: 'refresh' },
        ...report.items.map((row: any) => ({
          label:
            (names.get(row.walletId) ?? row.walletId) +
            ' · ' +
            (row.block ? '#' + row.block + ' · ' : '') +
            (row.side === 'unknown'
              ? t('portfolioPerformanceMissing')
              : row.side === 'buy'
                ? t('portfolioPerformanceBuy') + ' · ' + amount(row.boughtWeth, 'WETH')
                : amount(row.realizedGrossUsdc, 'USDC')),
          value: row,
        })),
        ...(offset > 0 ? [{ label: t('portfolioPrevious'), value: 'previous' }] : []),
        ...(report.next !== null ? [{ label: t('portfolioPageNext'), value: 'next' }] : []),
      ],
      async (value) => {
        if (value === 'back') return back();
        if (value === 'wallet') return pickWallet();
        if (value === 'fees') {
          const parts = [
            ['portfolioPerformanceFeeL2', fees.l2GasWei, fees.l2Receipts],
            ['portfolioPerformanceFeeL1', fees.l1DataFeeWei, fees.l1Receipts],
            ['portfolioPerformanceFeeOperator', fees.operatorFeeWei, fees.operatorReceipts],
          ];
          return this.w.menu(
            t('portfolioPerformanceFees'),
            [{ label: t('portfolioBack'), value: 'back' }],
            view,
            [
              ...parts.map(
                ([label, wei, count]) =>
                  `${t(label)} · ${fee(wei)} · ${count}/${fees.finalizedTransactions}`,
              ),
              historical,
              totals.matchedSwapFeesUsdc
                ? `${t('portfolioPerformanceMatchedFees')} · ${amount(totals.matchedSwapFeesUsdc, 'USDC')}`
                : '',
            ]
              .filter(Boolean)
              .join('\n'),
            view,
          );
        }
        if (value === 'price') {
          const result = await this.w.call('portfolio.performance.priceFees', {
            id: portfolio.id,
            walletId,
            offset: pricingOffset,
            limit,
          });
          this.w.notify(
            `${t('portfolioPerformancePriceSaved')} ${result.saved} · ${t('portfolioPerformancePriceUnavailable')} ${result.unavailable}`,
          );
          return this.performance(portfolio, names, walletId, 0, undefined, result.next ?? 0);
        }
        if (value === 'refresh') return this.performance(portfolio, names, walletId);
        if (value === 'previous' || value === 'next')
          return this.performance(
            portfolio,
            names,
            walletId,
            value === 'previous' ? Math.max(0, offset - limit) : report.next,
            report.snapshotId,
            pricingOffset,
          );
        return this.w.menu(
          t('portfolioPerformance'),
          [
            { label: t('portfolioBack'), value: 'back' },
            { label: t('details'), value: 'inspect' },
          ],
          (operation) => (operation === 'back' ? view() : this.w.inspect(value.intentId, 0, view)),
          [
            value.txHash,
            value.side === 'unknown'
              ? t('portfolioPerformanceMissing')
              : value.side === 'buy'
                ? `${t('portfolioPerformanceBuy')} · ${amount(value.boughtWeth, 'WETH')} · ${amount(value.paidUsdc, 'USDC')}`
                : [
                    `${t('portfolioPerformanceGross')} · ${amount(value.realizedGrossUsdc, 'USDC')}`,
                    ...(value.realizedAfterSwapFeesUsdc
                      ? [
                          `${t('portfolioPerformanceNet')} · ${amount(value.realizedAfterSwapFeesUsdc, 'USDC')}`,
                        ]
                      : []),
                    `${t('portfolioPerformanceCost')} · ${amount(value.matchedCostUsdc, 'USDC')}`,
                    `${t('portfolioPerformanceProceeds')} · ${amount(value.matchedProceedsUsdc, 'USDC')}`,
                    `${t('portfolioPerformanceMatched')} · ${amount(value.matchedWeth, 'WETH')}`,
                    `${t('portfolioPerformanceUnmatched')} · ${amount(value.unmatchedSaleWeth, 'WETH')}`,
                  ].join('\n'),
            value.feeQuote
              ? `${t('portfolioPerformanceQuote')} · ETH/USD #${value.feeQuote.eth.roundId} · USDC/USD #${value.feeQuote.usdc.roundId}`
              : '',
          ]
            .filter(Boolean)
            .join('\n'),
          view,
        );
      },
      [
        walletId ? (names.get(walletId) ?? walletId) : t('portfolioPerformanceAll'),
        `${t('portfolioPerformanceGross')} · ${amount(totals.realizedGrossUsdc, 'USDC')}`,
        historical && totals.matchedSaleCount
          ? `${t('portfolioPerformanceNet')} · ${amount(totals.realizedAfterSwapFeesUsdc, 'USDC')} · ${totals.pricedSaleCount}/${totals.matchedSaleCount}`
          : '',
        `${t('portfolioPerformanceMatched')} · ${amount(totals.matchedWeth, 'WETH')}`,
        `${t('portfolioPerformanceOpen')} · ${amount(totals.openWeth, 'WETH')} · ${amount(totals.openCostUsdc, 'USDC')}`,
        `${t('portfolioPerformanceUnmatched')} · ${amount(totals.unmatchedSaleWeth, 'WETH')}`,
        totals.missingCount
          ? `${t('portfolioPerformanceMissing')} · ${totals.missingCount} · ${t('portfolioPerformanceInterrupted')} ${amount(totals.interruptedBasisWeth, 'WETH')}`
          : '',
        `${t('portfolioPerformanceFees')} · ${fee(fees.totalWei)}`,
        t('portfolioPerformanceHint'),
      ]
        .filter(Boolean)
        .join('\n'),
      back,
    );
  }
  async exposure(
    id: string,
    chain: string,
    report?: any,
    offset: number = 0,
    filter: string = 'review',
  ): Promise<any> {
    const back = () => this.detail(id);
    const render = () => this.exposure(id, chain, report, offset, filter);
    const load = async (reportId: any, nextOffset: number, nextFilter: string): Promise<any> => {
      const next = await this.w.call('portfolio.allowances.get', {
        id,
        reportId,
        offset: nextOffset,
        filter: nextFilter,
        limit: 6,
      });
      return this.exposure(id, chain, next, nextOffset, nextFilter);
    };
    const scan = async (
      mode: string,
      blocks: any,
      token: any,
      previousReportId: any,
    ): Promise<any> => {
      const next = await this.w.call('portfolio.allowances.scan', {
        id,
        mode,
        blocks,
        token,
        previousReportId,
        filter,
        limit: 6,
      });
      return this.exposure(id, chain, next, 0, filter);
    };
    const history = async (pageOffset: number = 0): Promise<any> => {
      const page = await this.w.call('portfolio.allowances.list', {
        id,
        offset: pageOffset,
        limit: 8,
      });
      return this.w.menu(
        this.w.text('portfolioExposureHistory'),
        [
          { label: this.w.text('portfolioBack'), value: 'back' },
          ...page.items.map((row: any) => ({
            label: `#${row.block} · ${new Date(row.observedAt).toLocaleString()}`,
            value: row.reportId,
          })),
          ...(pageOffset ? [{ label: this.w.text('portfolioPrevious'), value: 'previous' }] : []),
          ...(page.next !== null
            ? [{ label: this.w.text('portfolioPageNext'), value: 'next' }]
            : []),
        ],
        (value) => {
          if (value === 'back') return render();
          if (value === 'previous') return history(Math.max(0, pageOffset - 8));
          if (value === 'next') return history(page.next);
          return load(value, 0, filter);
        },
        page.items.length ? '' : this.w.text('portfolioEmpty'),
        render,
      );
    };
    const coverage = report?.coverage;
    const scopedToken = coverage?.tokens.length === 1 ? coverage.tokens[0] : undefined;
    const amount = (v: any): string => v.amount ?? v.atomic ?? '—';
    const body = report
      ? [
          `${this.w.text('assetBlock')} #${report.block} · ${new Date(report.observedAt).toLocaleString()}`,
          coverage.scanIncomplete || coverage.unreadablePairs || coverage.unknownBalances
            ? this.w.text('portfolioExposurePartial')
            : '',
          `${this.w.text('portfolioExposureCoverage')} · ${coverage.scannedRanges.length}\n${
            coverage.scannedRanges
              .slice(-4)
              .map(({ fromBlock, toBlock }: any) => `#${fromBlock}–#${toBlock}`)
              .join(', ') || '—'
          }${coverage.scannedRanges.length > 4 ? '…' : ''}`,
          ...report.totals.map(
            (asset: any) =>
              `${asset.symbol || asset.token} · ${this.w.text('portfolioExposureMeasured')} ${amount(asset.measured)} / ${this.w.text('portfolioHoldings')} ${amount(asset.balance)}\n${this.w.text('portfolioExposurePotential')} ${amount(asset.includingPermit2)}`,
          ),
          this.w.text('portfolioExposurePotentialHint'),
          this.w.text('portfolioExposureHint'),
        ]
      : [this.w.text('portfolioExposureHint')];
    const rowLabel = (row: any): string => {
      const status = this.w.text(
        'portfolioExposure' + row.status[0].toUpperCase() + row.status.slice(1),
      );
      return `${row.walletName} · ${row.symbol || row.token} · ${row.spender} · ${status} · ${amount(row.spendable)}`;
    };
    return this.w.menu(
      this.w.text('portfolioExposure'),
      [
        { label: this.w.text('portfolioBack'), value: 'back' },
        { label: this.w.text('portfolioExposureRecent'), value: 'recent' },
        ...(report
          ? [
              ...(coverage.nextEndBlock !== null
                ? [{ label: this.w.text('portfolioExposureOlder'), value: 'older' }]
                : []),
              { label: this.w.text('portfolioExposureRefresh'), value: 'refresh' },
              { label: this.w.text('portfolioExposureFresh'), value: 'fresh' },
              {
                label: this.w.text(
                  filter === 'review' ? 'portfolioExposureAll' : 'portfolioExposureReviewed',
                ),
                value: 'filter',
              },
            ]
          : []),
        { label: this.w.text('portfolioExposureHistory'), value: 'history' },
        { label: this.w.text('portfolioMonitor'), value: 'monitor' },
        { label: this.w.text('portfolioAllowanceCeiling'), value: 'ceiling' },
        ...(report?.items ?? []).map((row: any) => ({ label: rowLabel(row), value: row })),
        ...(offset ? [{ label: this.w.text('portfolioPrevious'), value: 'previous' }] : []),
        ...(report?.next != null
          ? [{ label: this.w.text('portfolioPageNext'), value: 'next' }]
          : []),
      ],
      async (value) => {
        if (value === 'back') return back();
        if (value === 'history') return history();
        if (value === 'monitor') return this.allowanceMonitor(id, chain, report, render);
        if (value === 'ceiling') return this.allowanceCeiling(id, report, render);
        if (value === 'filter')
          return load(report.reportId, 0, filter === 'review' ? 'all' : 'review');
        if (value === 'next' || value === 'previous')
          return load(
            report.reportId,
            value === 'next' ? report.next : Math.max(0, offset - 6),
            filter,
          );
        if (value === 'refresh') return scan('refresh', undefined, scopedToken, report.reportId);
        if (value === 'older')
          return this.w.input(
            this.w.text('portfolioExposureBlocks'),
            (count) => scan('older', Number(count.trim()), scopedToken, report.reportId),
            { value: '1000', back: render },
          );
        if (value === 'recent' || value === 'fresh')
          return this.w.input(
            this.w.text('portfolioExposureBlocks'),
            (count) =>
              this.w.input(
                this.w.text('portfolioExposureToken'),
                (input) => {
                  const token = input.trim() || undefined;
                  const previous =
                    value === 'recent' && token?.toLowerCase() === scopedToken?.toLowerCase()
                      ? report?.reportId
                      : undefined;
                  return scan('recent', Number(count.trim()), token, previous);
                },
                { value: scopedToken || '', back: render },
              ),
            { value: '1000', back: render },
          );
        return this.reviewExposureRow(value, chain, render);
      },
      body.filter(Boolean).join('\n\n'),
      back,
    );
  }
  async reviewExposureRow(pair: any, chain: string, back: () => any): Promise<any> {
    const { wallets } = await this.w.call('list');
    const wallet = wallets.find((row: any) => row.id === pair.walletId);
    if (!wallet) throw Error('WALLET_NOT_FOUND');
    return this.w.allowances(wallet, { ...pair, chain }, back);
  }
  async allowanceCeiling(id: string, baseline: any, back: () => any): Promise<any> {
    const snapshot = await this.w.call('portfolio.get', { id });
    const rule = snapshot.portfolio.allowanceCeiling;
    const canSet =
      snapshot.state !== 'removed' &&
      baseline?.coverage.mode === 'recent' &&
      !baseline.coverage.scanIncomplete &&
      !baseline.coverage.unknownBalances &&
      !baseline.coverage.unreadablePairs;
    const assets = canSet
      ? baseline.totals.filter((asset: any) => Number.isInteger(asset.decimals))
      : [];
    const open = () => this.allowanceCeiling(id, baseline, back);
    const confirm = (ceiling: any, text: string): any =>
      this.confirm(
        { id, revision: snapshot.revision, operation: 'allowance-ceiling', ceiling },
        open,
        text,
      );
    return this.w.menu(
      this.w.text('portfolioAllowanceCeiling'),
      [
        { label: this.w.text('portfolioBack'), value: 'back' },
        ...assets.map(({ token, symbol }: any) => ({
          label: `${symbol || token} · ${this.w.text('portfolioAllowanceCeilingAmount')}`,
          value: token,
        })),
        ...(rule && snapshot.state !== 'removed'
          ? [{ label: this.w.text('portfolioAllowanceCeilingRemove'), value: 'remove' }]
          : []),
      ],
      (token) => {
        if (token === 'back') return back();
        if (token === 'remove')
          return confirm(null, this.w.text('portfolioAllowanceCeilingRemove'));
        return this.w.input(
          this.w.text('portfolioAllowanceCeilingAmount'),
          (value) => {
            const amount = value.trim();
            return confirm(
              { reportId: baseline.reportId, token, amount },
              `${this.w.text('portfolioAllowanceCeiling')} · ${amount} · ${token} · #${baseline.block}`,
            );
          },
          {
            value: rule?.token === token ? tokenAmount(rule.atoms, rule.decimals) : '',
            back: open,
          },
        );
      },
      [
        this.w.text('portfolioAllowanceCeilingHint'),
        rule ? `${tokenAmount(rule.atoms, rule.decimals)} ${rule.token}` : '',
        assets.length
          ? `${this.w.text('portfolioMonitorBaseline')} #${baseline.block}`
          : this.w.text('portfolioMonitorNeedsBaseline'),
      ]
        .filter(Boolean)
        .join('\n\n'),
      back,
    );
  }
  async allowanceMonitor(
    id: string,
    chain: string,
    baseline: any,
    back: () => any,
    offset: number = 0,
  ): Promise<any> {
    const state = await this.w.call('portfolio.allowanceMonitor.get', { id, offset, limit: 4 });
    const open = (next: number = 0) => this.allowanceMonitor(id, chain, baseline, back, next);
    const canStart =
      baseline?.coverage.mode === 'recent' &&
      !baseline.coverage.scanIncomplete &&
      !baseline.coverage.unreadablePairs &&
      !baseline.coverage.unknownBalances;
    const named = (name: string, value: any): TuiOption => ({ label: this.w.text(name), value });
    const chooseInterval = () =>
      this.w.menu(
        this.w.text('portfolioMonitorInterval'),
        [
          named('portfolioBack', 'back'),
          ...[60, 300, 900].map((seconds) => ({ label: String(seconds / 60), value: seconds })),
        ],
        async (seconds) => {
          if (seconds === 'back') return open(offset);
          await this.w.call('portfolio.allowanceMonitor.start', {
            id,
            reportId: baseline.reportId,
            expectedRevision: state.revision,
            intervalSeconds: seconds,
          });
          return open();
        },
        `${this.w.text('portfolioMonitorBaseline')} #${baseline.block}`,
        () => open(offset),
      );
    const textAmount = (amount: any): string => amount.amount ?? amount.atomic ?? '—';
    const notice = (entry: any): any =>
      this.w.menu(
        this.w.text('portfolioMonitorHistory'),
        [
          named('portfolioBack', 'back'),
          ...entry.pairs.map((pair: any) => ({
            label: `${pair.walletName} · ${pair.spender}`,
            value: pair,
          })),
        ],
        (option) =>
          option === 'back'
            ? open(offset)
            : this.reviewExposureRow(option, chain, () => notice(entry)),
        [
          `#${entry.block} · ${entry.blockHash}`,
          `${this.w.text('portfolioMonitorPairs')} ${entry.pairCount} · ${this.w.text('portfolioMonitorIncreases')} ${entry.increaseCount}`,
          ...entry.increases.map(
            (row: any) =>
              `${row.symbol || row.token} · ${this.w.text(row.metric === 'measured' ? 'portfolioExposureMeasured' : 'portfolioExposurePotential')} ${textAmount(row.before)} → ${textAmount(row.after)}`,
          ),
        ].join('\n'),
        () => open(offset),
      );
    return this.w.menu(
      this.w.text('portfolioMonitor'),
      [
        named('portfolioBack', 'back'),
        named('assetRefresh', 'refresh'),
        ...(canStart ? [named('portfolioMonitorStart', 'start')] : []),
        ...(state.enabled ? [named('portfolioMonitorStop', 'stop')] : []),
        ...(state.lastBlock ? [named('portfolioMonitorEvidence', 'evidence')] : []),
        ...state.notices.map((entry: any) => ({
          label: `#${entry.block} · ${new Date(entry.observedAt).toLocaleString()}`,
          value: entry,
        })),
        ...(offset ? [named('portfolioPrevious', 'previous')] : []),
        ...(state.next !== null ? [named('portfolioPageNext', 'next')] : []),
      ],
      async (value) => {
        if (value === 'back') return back();
        if (value === 'refresh') return open(offset);
        if (value === 'start') return chooseInterval();
        if (value === 'stop') {
          await this.w.call('portfolio.allowanceMonitor.stop', {
            id,
            expectedRevision: state.revision,
          });
          return open(offset);
        }
        if (value === 'evidence') return this.monitorEvidence(id, chain, () => open(offset));
        if (value === 'previous') return open(Math.max(0, offset - 4));
        if (value === 'next') return open(state.next);
        return notice(value);
      },
      [
        this.w.text('portfolioMonitor_' + state.status),
        state.lastBlock ? `${this.w.text('assetBlock')} #${state.lastBlock}` : '',
        state.nextAt
          ? `${this.w.text('portfolioMonitorNextCheck')} · ${new Date(state.nextAt).toLocaleString()}`
          : '',
        state.error ? this.w.status(state.error) : '',
        this.w.text(canStart ? 'portfolioMonitorHint' : 'portfolioMonitorNeedsBaseline'),
      ]
        .filter(Boolean)
        .join('\n\n'),
      back,
    );
  }
  async monitorEvidence(
    id: string,
    chain: string,
    back: () => any,
    offset: number = 0,
    filter: string = 'review',
  ): Promise<any> {
    const { report } = await this.w.call('portfolio.allowanceMonitor.get', {
      id,
      includeReport: true,
      offset,
      filter,
      limit: 6,
    });
    if (!report) return back();
    const open = (nextOffset: number = offset, nextFilter: string = filter) =>
      this.monitorEvidence(id, chain, back, nextOffset, nextFilter);
    const named = (key: string, value: any): TuiOption => ({ label: this.w.text(key), value });
    const amount = (v: any): string => v.amount ?? v.atomic ?? '—';
    const range = report.coverage.monitoredRange;
    return this.w.menu(
      this.w.text('portfolioMonitorEvidence'),
      [
        named('portfolioBack', 'back'),
        named(filter === 'review' ? 'portfolioExposureAll' : 'portfolioExposureReviewed', 'filter'),
        ...report.items.map((row: any) => ({
          label: `${row.walletName} · ${row.spender} · ${amount(row.spendable)} ${row.symbol ?? ''}`,
          value: row,
        })),
        ...(offset ? [named('portfolioPrevious', 'previous')] : []),
        ...(report.next !== null ? [named('portfolioPageNext', 'next')] : []),
      ],
      (value) => {
        if (value === 'back') return back();
        if (value === 'filter') return open(0, filter === 'review' ? 'all' : 'review');
        if (value === 'previous') return open(Math.max(0, offset - 6));
        if (value === 'next') return open(report.next);
        return this.reviewExposureRow(value, chain, open);
      },
      [
        `#${report.block} · ${report.blockHash}`,
        range
          ? `${this.w.text('portfolioExposureCoverage')} · #${range.fromBlock}–#${range.toBlock}`
          : '',
        ...report.totals.map(
          (asset: any) =>
            `${asset.symbol || asset.token} · ${this.w.text('portfolioExposureMeasured')} ${amount(asset.measured)}\n${this.w.text('portfolioExposurePotential')} ${amount(asset.includingPermit2)}`,
        ),
      ]
        .filter(Boolean)
        .join('\n\n'),
      back,
    );
  }
  async equity(id: string): Promise<any> {
    const back = () => this.detail(id);
    const result = await this.w.call('portfolio.equity', { id });
    const body = result.error
      ? this.w.status(result.error)
      : result.status === 'disabled'
        ? this.w.text('portfolioEquityDisabled')
        : `${this.w.text(result.status === 'below' ? 'portfolioEquityBelow' : 'portfolioEquitySatisfied')}\n${this.w.text('portfolioEquityAvailable')} · ${result.availableUsd} USD\n${this.w.text('portfolioEquityFloor')} · ${result.floorUsd} USD\n#${result.block} · ${result.blockHash}`;
    return this.w.menu(
      this.w.text('portfolioEquityCheck'),
      [
        { label: this.w.text('back'), value: 'back' },
        { label: this.w.text('assetRefresh'), value: 'refresh' },
      ],
      (value) => (value === 'back' ? back() : this.equity(id)),
      `${body}\n\n${this.w.text('portfolioEquityHelp')}`,
      back,
    );
  }
  async holdings(
    id: string,
    snapshot?: any,
    memberId?: any,
    offset: number = 0,
    withValuation: boolean = false,
  ): Promise<any> {
    snapshot ??= await this.w.call('portfolio.holdings', {
      id,
      ...(withValuation ? { valuation: true } : {}),
    });
    const member = memberId
      ? snapshot.members.find((value: any) => value.walletId === memberId)
      : null;
    const capital = member?.capital ?? snapshot.capital;
    const rows = member ? member.assets : snapshot.assets;
    const render = () => this.holdings(id, snapshot, memberId, offset);
    const showMembers = () =>
      this.w.menu(
        this.w.text('portfolioHoldingsMembers'),
        [
          { label: this.w.text('portfolioBack'), value: null },
          ...snapshot.members.map((m: any) => ({
            label: `${m.name} · ${m.address}`,
            value: m.walletId,
          })),
        ],
        (value) => (value ? this.holdings(id, snapshot, value) : render()),
        '',
        render,
      );
    return this.w.menu(
      this.w.text('portfolioHoldings'),
      [
        { label: this.w.text('portfolioBack'), value: 'back' },
        { label: this.w.text('assetRefresh'), value: 'refresh' },
        { label: this.w.text('portfolioHoldingsMembers'), value: 'members' },
        ...(!snapshot.valuation
          ? [{ label: this.w.text('portfolioValuationRead'), value: 'valuation' }]
          : [{ label: this.w.text('portfolioValuationSources'), value: 'sources' }]),
        ...(offset > 0 ? [{ label: this.w.text('portfolioPrevious'), value: 'previous' }] : []),
        ...(offset + 6 < rows.length
          ? [{ label: this.w.text('portfolioPageNext'), value: 'next' }]
          : []),
      ],
      (value) => {
        if (value === 'back') return member ? this.holdings(id, snapshot) : this.detail(id);
        if (value === 'members') return showMembers();
        if (value === 'valuation') return this.holdings(id, undefined, memberId, 0, true);
        if (value === 'sources') return this.valuationSources(snapshot, render);
        if (value === 'refresh')
          return this.holdings(id, undefined, memberId, 0, !!snapshot.valuation);
        return this.holdings(id, snapshot, memberId, offset + (value === 'next' ? 6 : -6));
      },
      [
        `${snapshot.name} · ${snapshot.network} · ${this.w.text('assetBlock')} #${snapshot.block}`,
        member ? `${member.name}\n${member.address}` : '',
        snapshot.complete ? '' : this.w.text('portfolioHoldingsPartial'),
        ...(capital
          ? [
              this.w.text('portfolioCapitalPending') +
                ' · ' +
                capital.pendingCount +
                ' · ' +
                this.w.text('portfolioCapitalApprovals') +
                ' · ' +
                capital.approvalCount,
              this.w.text('portfolioCapitalHint'),
              capital.unknownCount ? this.w.text('portfolioCapitalUnknown') : '',
            ]
          : []),
        ...(snapshot.valuation
          ? [
              this.w.text('portfolioValuation') +
                ' · ' +
                this.referenceValue(member?.valuation ?? snapshot.valuation),
              this.w.text('portfolioValuationHint'),
            ]
          : []),
        ...rows
          .slice(offset, offset + 6)
          .map((row: any) =>
            [
              `${row.symbol ?? this.w.text('assetUnknown')} · ${row.complete === false || row.error ? this.w.text('assetFailed') : (row.amount ?? `${row.amountAtomic} ${this.w.text('assetAtomic')}`)}`,
              row.address,
              row.complete === false
                ? `${this.w.text('portfolioHoldingsKnown')} ${row.knownAmount == null ? `${row.knownAmountAtomic} ${this.w.text('assetAtomic')}` : `${row.knownAmount} ${row.symbol ?? ''}`}`
                : '',
              row.valuation ? this.referenceValue(row.valuation) : '',
              row.valuation?.error ? this.w.status(row.valuation.error) : '',
              row.capital
                ? `${this.w.text('portfolioCapitalReserved')} · ${row.capital.reserved ?? row.capital.reservedAtomic + ' ' + this.w.text('assetAtomic')}\n${this.w.text('portfolioCapitalAvailable')} · ${row.capital.complete ? (row.capital.available ?? row.capital.availableAtomic + ' ' + this.w.text('assetAtomic')) : this.w.text('portfolioCapitalUnavailable')}`
                : '',
              row.capital?.shortfallAtomic && row.capital.shortfallAtomic !== '0'
                ? this.w.text('portfolioCapitalShortfall')
                : '',
            ]
              .filter(Boolean)
              .join('\n'),
          ),
      ]
        .filter(Boolean)
        .join('\n\n'),
      () => (member ? this.holdings(id, snapshot) : this.detail(id)),
    );
  }
  referenceValue(value: any): string {
    return value.complete
      ? `${value.value} USD`
      : `${this.w.text('portfolioValuationPartial')} · ${value.knownValue} USD`;
  }
  valuationSources(snapshot: any, back: () => any): any {
    const value = snapshot.valuation;
    const sequencer =
      value.sequencer.status === 'up'
        ? this.w.text('portfolioValuationUp')
        : this.w.status(value.sequencer.error ?? 'WALLET_PRICE_UNAVAILABLE');
    return this.w.menu(
      this.w.text('portfolioValuationSources'),
      [{ label: this.w.text('portfolioBack'), value: 'back' }],
      back,
      [
        `${snapshot.network} · ${this.w.text('assetBlock')} #${snapshot.block}`,
        `${this.w.text('portfolioValuationSequencer')} · ${sequencer}`,
        ...Object.values(value.prices).map((feed: any) =>
          [
            `${feed.pair} · ${feed.status === 'available' ? feed.price + ' USD' : this.w.status(feed.error ?? 'WALLET_PRICE_UNAVAILABLE')}`,
            feed.updatedAt
              ? `${new Date(feed.updatedAt * 1000).toLocaleString()} · ${this.w.text('portfolioValuationAge')} ${feed.ageSeconds} s`
              : '',
            feed.address,
            feed.stablecoinCapped ? this.w.text('portfolioValuationCapped') : '',
          ]
            .filter(Boolean)
            .join('\n'),
        ),
      ].join('\n\n'),
      back,
    );
  }
  usage(snapshot: any, rows: any, offset: number = 0): any {
    if (snapshot.period)
      return new TuiWalletPeriods(this.w).budget(
        { limits: snapshot.portfolio.limits, usage: snapshot.usage, period: snapshot.period },
        () => this.detail(snapshot.portfolio.id),
        offset,
      );
    this.w.menu(
      this.w.text('usageTitle'),
      [
        { label: this.w.text('portfolioBack'), value: 'back' },
        ...(offset ? [{ label: this.w.text('portfolioPrevious'), value: 'previous' }] : []),
        ...(offset + 4 < rows.length
          ? [{ label: this.w.text('portfolioPageNext'), value: 'next' }]
          : []),
      ],
      (value) =>
        value === 'back'
          ? this.detail(snapshot.portfolio.id)
          : this.usage(snapshot, rows, Math.max(0, offset + (value === 'next' ? 4 : -4))),
      rows
        .slice(offset, offset + 4)
        .map(
          (r: any) =>
            `${this.w.text(r.label)} · ${r.asset}\n${r.usedText}${r.breakdown ? '' : ' / ' + (r.limitText ?? this.w.text('usageUnlimited'))}`,
        )
        .join('\n\n'),
      () => this.detail(snapshot.portfolio.id),
    );
  }
  edit(snapshot: any): any {
    const p = snapshot.portfolio,
      draft: PortfolioEditDraft = {
        operation: 'edit',
        id: p.id,
        revision: snapshot.revision,
        name: p.name,
        maxFeeEth: tokenAmount(p.maxFeeWei, 18),
        ...(p.chainId === 8453 && {
          equityFloorUsd: p.equityFloorUsdAtomic ? tokenAmount(p.equityFloorUsdAtomic, 8) : '',
        }),
        limits: walletScopeValues(p.limits),
        signatureRate: p.signatureRate ?? null,
      };
    const back = () => this.detail(p.id);
    const show: () => any = () =>
      this.w.menu(
        this.w.text('portfolioEdit'),
        [
          { label: this.w.text('back'), value: 'back' },
          { label: this.w.text('portfolioName') + ' · ' + draft.name, value: 'name' },
          { label: this.w.text('portfolioFee') + ' · ' + draft.maxFeeEth, value: 'fee' },
          {
            label: `${this.w.text('portfolioRate')} · ${this.rateLabel(draft.signatureRate)}`,
            value: 'signature-rate',
          },
          ...(p.chainId === 8453
            ? [
                {
                  label: `${this.w.text('portfolioEquityFloor')} · ${draft.equityFloorUsd || this.w.text('portfolioEquityDisabled')}`,
                  value: 'equity',
                },
              ]
            : []),
          { label: this.w.text('portfolioHours'), value: 'expiry' },
          { label: this.w.text('portfolioScope'), value: 'scope' },
          { label: this.w.text('portfolioReview'), value: 'review' },
        ],
        (value) => {
          if (value === 'back') return back();
          if (value === 'signature-rate')
            return this.editRate(
              draft.signatureRate,
              (rate) => {
                draft.signatureRate = rate;
                return show();
              },
              show,
            );
          if (value === 'equity')
            return this.w.input(
              this.w.text('portfolioEquityFloor'),
              (text) => {
                draft.equityFloorUsd = text.trim();
                return show();
              },
              { value: draft.equityFloorUsd, back: show },
            );
          if (value === 'review')
            return this.confirm(
              draft,
              back,
              this.w.text('portfolioEditHint') +
                '\n\n' +
                draft.name +
                '\n' +
                (chainLabel(p.chainId) + ' · ' + p.chainId) +
                '\n' +
                p.members.map((m: any) => m.address).join('\n') +
                '\n' +
                this.w.text('portfolioFee') +
                ' · ' +
                draft.maxFeeEth +
                '\n' +
                this.w.text('portfolioHours') +
                ' · ' +
                (draft.hours === undefined
                  ? this.w.text('portfolioKeepExpiry') +
                    ' · ' +
                    (p.expiresAt
                      ? new Date(p.expiresAt).toLocaleString()
                      : this.w.text('portfolioForever'))
                  : draft.hours === 0
                    ? this.w.text('portfolioForever')
                    : String(draft.hours)) +
                '\n\n' +
                this.w.policySummary(draft.limits),
            );
          if (value === 'scope')
            return this.w.policyScope(
              { policy: { limits: draft.limits } },
              (limits) => {
                draft.limits = limits;
                return show();
              },
              { periodLocked: !!p.limits.period },
            );
          if (value === 'expiry')
            return this.w.menu(
              this.w.text('portfolioHours'),
              [
                { label: this.w.text('portfolioKeepExpiry'), value: -1 },
                ...[24, 1, 0].map((h, i) => ({
                  label: this.w.text(['portfolioDay', 'portfolioHour', 'portfolioForever'][i]),
                  value: h,
                })),
              ],
              (hours) => {
                if (hours === -1) delete draft.hours;
                else draft.hours = hours;
                return show();
              },
              '',
              show,
            );
          return this.w.input(
            this.w.text(value === 'name' ? 'portfolioName' : 'portfolioFee'),
            (text) => {
              draft[value === 'name' ? 'name' : 'maxFeeEth'] = text.trim();
              return show();
            },
            { value: value === 'name' ? draft.name : draft.maxFeeEth, back: show },
          );
        },
        this.w.text('portfolioEditHint'),
        back,
      );
    show();
  }
  async revisions(id: string, offset: number = 0): Promise<any> {
    const page = await this.w.call('portfolio.revisions', { id, offset }),
      back = () => this.detail(id);
    this.w.menu(
      this.w.text('portfolioRevisions'),
      [
        { label: this.w.text('back'), value: 'back' },
        ...page.items.map((r: any) => ({
          label: `${r.revision} · ${r.name} · ${r.kind === 'baseline' ? this.w.text('portfolioBaseline') : new Date(r.changedAt).toLocaleString()}`,
          value: r.revision,
        })),
        ...(offset ? [{ label: this.w.text('portfolioPrevious'), value: 'previous' }] : []),
        ...(page.next !== null ? [{ label: this.w.text('portfolioPageNext'), value: 'next' }] : []),
      ],
      async (value) => {
        if (value === 'back') return back();
        if (value === 'previous') return this.revisions(id, Math.max(0, offset - 20));
        if (value === 'next') return this.revisions(id, page.next);
        const r = await this.w.call('portfolio.revision', { id, revision: value });
        return this.w.menu(
          r.portfolio.name + ' · ' + this.w.text('portfolioRevision') + ' ' + value,
          [{ label: this.w.text('back'), value: 'back' }],
          () => this.revisions(id, offset),
          this.w.policySummary(walletScopeValues(r.portfolio.limits)),
          () => this.revisions(id, offset),
        );
      },
      '',
      back,
    );
  }
  async create(): Promise<any> {
    const data = await this.w.call('list');
    const { items: networks } = await this.w.call('network.list');
    const wallets = data.wallets.filter((wallet: any) => wallet.kind !== 'watch');
    if (!wallets.length)
      return this.w.menu(
        this.w.text('portfolioTitle'),
        [{ label: this.w.text('portfolioBack'), value: 'back' }],
        () => this.open(),
        this.w.text('portfolioNoWallet'),
      );
    const draft: PortfolioCreateDraft = {
      operation: 'create',
      walletIds: [],
      hours: 24,
      maxFeeEth: '0.01',
    };
    this.w.input(
      this.w.text('portfolioName'),
      (name) => {
        draft.name = name;
        this.w.menu(
          this.w.text('chainId'),
          [
            ...networks
              .filter((p: any) => !p.archived && p.capabilities.signType2)
              .map((p: any) => ({ label: `${p.name} · ${p.id}`, value: p.id })),
          ],
          (chainId) => {
            draft.chainId = chainId;
            members();
          },
        );
      },
      { back: () => this.open() },
    );
    const members = (): any =>
      this.w.menu(
        this.w.text('portfolioMembers'),
        [
          { label: this.w.text('portfolioBack'), value: 'back' },
          { label: this.w.text('portfolioNext'), value: 'next' },
          ...wallets.map((w: any) => ({
            label: `${draft.walletIds.includes(w.id) ? '●' : '○'} ${w.name} · ${w.address}`,
            value: w.id,
          })),
        ],
        (value) => {
          if (value === 'back') return this.open();
          if (value === 'next') {
            if (!draft.walletIds.length) return members();
            return this.w.menu(
              this.w.text('portfolioHours'),
              [24, 1, 0].map((value, i) => ({
                label: this.w.text(['portfolioDay', 'portfolioHour', 'portfolioForever'][i]),
                value,
              })),
              (hours) => {
                draft.hours = hours;
                this.w.input(
                  this.w.text('portfolioFee'),
                  (fee) => {
                    draft.maxFeeEth = fee;
                    this.w.policyScope({ policy: {} }, (limits) => {
                      draft.limits = limits;
                      this.confirm(
                        draft,
                        () => this.open(),
                        draft.name +
                          '\n' +
                          draft.walletIds
                            .map((id: any) => wallets.find((w: any) => w.id === id).name)
                            .join(' · ') +
                          '\n' +
                          this.w.policySummary(limits),
                      );
                    });
                  },
                  { value: '0.01', back: members },
                );
              },
            );
          }
          if (draft.walletIds.includes(value))
            draft.walletIds = draft.walletIds.filter((id: any) => id !== value);
          else if (draft.walletIds.length < 16) draft.walletIds.push(value);
          return members();
        },
        this.w.text('portfolioMemberHint'),
        () => this.open(),
      );
  }
  confirm(input: any, back: () => any, summary: string): any {
    const configureEquity = input.operation === 'create' && input.chainId === 8453;
    this.w.menu(
      this.w.text('portfolioReview'),
      [
        { label: this.w.text('portfolioCancel'), value: false },
        { label: this.w.text('portfolioReview'), value: true },
        ...(input.operation === 'create'
          ? [
              {
                label: `${this.w.text('portfolioRate')} · ${this.rateLabel(input.signatureRate)}`,
                value: 'signature-rate',
              },
            ]
          : []),
        ...(configureEquity
          ? [{ label: this.w.text('portfolioEquityFloor'), value: 'equity' }]
          : []),
      ],
      async (ready) => {
        if (!ready) return back();
        if (ready === 'signature-rate')
          return this.editRate(
            input.signatureRate,
            (rate) => this.confirm({ ...input, signatureRate: rate }, back, summary),
            () => this.confirm(input, back, summary),
          );
        if (ready === 'equity')
          return this.w.input(
            this.w.text('portfolioEquityFloor'),
            (text) => this.confirm({ ...input, equityFloorUsd: text.trim() }, back, summary),
            { value: input.equityFloorUsd || '', back: () => this.confirm(input, back, summary) },
          );
        const challenge = await this.w.call('portfolio.challenge', input);
        this.w.input(
          this.w.text('portfolioAck'),
          async (ack) => {
            await this.w.call('portfolio.confirm', {
              challengeId: challenge.id,
              ack,
              confirmed: true,
            });
            return back();
          },
          { back },
        );
      },
      this.w.text('portfolioWarning') +
        '\n\n' +
        summary +
        (input.signatureRate !== undefined
          ? `\n\n${this.w.text('portfolioRate')} · ${this.rateLabel(input.signatureRate)}\n${this.w.text('portfolioRateHint')}`
          : '') +
        (input.equityFloorUsd !== undefined
          ? `\n\n${this.w.text('portfolioEquityFloor')} · ${input.equityFloorUsd || this.w.text('portfolioEquityDisabled')}\n${this.w.text('portfolioEquityHelp')}`
          : ''),
      back,
    );
  }
  async recover(): Promise<any> {
    const { wallets } = await this.w.call('list');
    const blocked = wallets.filter((w: any) => w.portfolioBlocked).slice(0, 16);
    this.confirm(
      { operation: 'recover', walletIds: blocked.map((w: any) => w.id) },
      () => this.w.open(),
      this.w.text('portfolioRecoverHint') +
        '\n' +
        blocked.map((w: any) => w.name + ' · ' + w.address).join('\n'),
    );
  }
}
module.exports = { TuiWalletPortfolios };
