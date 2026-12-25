/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
const { t, panel } = require('./text');
const { stripAnsi } = require('./ansi');
const {
  venues: nativeVenues,
  products: spotProducts,
}: {
  venues: NativeVenueChoice[];
  products: string[];
} = require('../shared/quant-native-venues.json');
const {
  kraken: krakenIntervals,
}: { kraken: number[] } = require('../shared/quant-market-intervals.json');
const { signedAmount } = require('../shared/quant-execution-format');
const fs = require('node:fs/promises'),
  path = require('node:path');
interface TuiOption {
  label: string;
  value: any;
}
interface NativeVenueChoice {
  id: string;
  label: string;
  products?: string[];
}
interface ChooseMarketValue {
  venue: string;
  product: string;
}
interface RiskFilters {
  venue: string;
  unpriced: boolean;
  offset: number;
  [key: string]: any;
}
interface QuantUi {
  app: QuantApp;
  menu(
    title: string,
    options: TuiOption[],
    choose: (value: any) => any,
    body?: string,
    back?: () => any,
  ): any;
  input(
    title: string,
    callback: (value: string) => any,
    options?: { masked?: boolean; value?: string; back?: () => any },
  ): any;
  status(value: string): string;
  open(): any;
}
interface QuantApp {
  walletBrowser: QuantUi;
  runtime: {
    api: { backendRequest(channel: string, action: string, input?: any): Promise<any> };
    refresh?: () => any;
    goalCommand(key: string, action: string, text: string): Promise<any>;
  };
  state: { modal: any };
  activeKey: string;
  _switchSession(key: string, options?: { reload?: boolean }): Promise<any>;
}
const QUANT_PANEL_DOMAINS = [
  'quantBaseHistory',
  'quantKrakenArchive',
  'quantValidation',
  'quantStrategy',
  'quantEvent',
  'quantExecution',
  'quantNativePaper',
  'quantSource',
];
const period = (seconds: number): string =>
  seconds % 86400 === 0
    ? seconds / 86400 + 'd'
    : seconds % 3600 === 0
      ? seconds / 3600 + 'h'
      : seconds / 60 + 'm';
class QuantBrowser {
  declare app: QuantApp;
  declare ui: QuantUi;
  declare strategiesBrowser: { open(id: string, offset?: number): any };
  constructor(app: QuantApp) {
    this.app = app;
    this.ui = app.walletBrowser;
    this.strategiesBrowser = new (require('./quant-strategies').NativeStrategyBrowser)(this);
  }
  text(key: string): string {
    if (key === 'nativeNote') return t('panel.quantSource.nativeHint');
    const localKey = 'tui.quant.' + key;
    const localVal = t(localKey);
    if (localVal !== localKey) return localVal;
    for (let i = QUANT_PANEL_DOMAINS.length - 1; i >= 0; i--) {
      const fullKey = 'panel.' + QUANT_PANEL_DOMAINS[i] + '.' + key;
      const val = t(fullKey);
      if (val !== fullKey) return val;
    }
    return key;
  }
  call(action: string, input: Record<string, any> = {}): Promise<any> {
    return this.app.runtime.api.backendRequest('quant:request', action, input);
  }
  menu(
    title: string,
    options: TuiOption[],
    choose: (value: any) => any,
    body: string = '',
    back: () => any = () => this.open(),
  ): void {
    this.ui.menu(title, options, choose, body, back);
    this.app.state.modal.colorKey = 'code';
  }
  async native() {
    const status = await this.call('native.status');
    const label = !status.available
      ? 'nativeUnavailable'
      : status.lastError === 'NATIVE_STORAGE_FAULT'
        ? 'nativeRecovery'
        : status.state === 'connected'
          ? 'nativeReady'
          : status.state === 'stopped'
            ? 'nativeStopped'
            : status.state === 'failed'
              ? 'nativeFailed'
              : 'nativeWorking';
    const options: TuiOption[] = [
      { label: this.text('back'), value: 'back' },
      { label: this.text('refresh'), value: 'refresh' },
    ];
    if (status.available && ['stopped', 'failed'].includes(status.state))
      options.push({ label: this.text('nativeStart'), value: 'start' });
    if (status.state === 'connected')
      options.push(
        { label: this.text('nativeStop'), value: 'stop' },
        { label: this.text('sourceTitle'), value: 'sources' },
      );
    this.menu(
      this.text('native'),
      options,
      async (action) => {
        if (action === 'back') return this.open();
        if (action === 'sources') return this.sources();
        if (action !== 'refresh') await this.call('native.' + action);
        await this.native();
      },
      this.text(label) + '\n\n' + this.text('nativeNote'),
    );
  }
  async nativePaper(id: string) {
    const status = await this.call('native.paper.status', { id }),
      a = status.account;
    const options: TuiOption[] = [
      { label: this.text('npBack'), value: 'back' },
      { label: this.text('npRefresh'), value: 'refresh' },
    ];
    if (!status.connected) options.push({ label: this.text('npStart'), value: 'start' });
    else {
      if (!status.pendingOrder)
        options.push(
          { label: this.text('npCreate'), value: 'create' },
          { label: this.text('npSelect'), value: 'select' },
        );
      options.push({ label: this.text('npConnect'), value: 'source' });
      if (a)
        options.push(
          {
            label: this.text(a.active ? 'npPause' : 'npEnable'),
            value: a.active ? 'pause' : 'enable',
          },
          { label: this.text('npOrders'), value: 'orders' },
          { label: this.text('npFills'), value: 'executions' },
        );
      if (a?.active && !status.pendingOrder)
        options.push({ label: this.text('npSubmit'), value: 'submit' });
      if (status.pendingOrder)
        options.push({ label: this.text('npReconcile'), value: 'reconcile' });
    }
    const body = [
      this.text('npHint'),
      this.text('npShare'),
      a
        ? `${a.name} · ${this.text(a.active ? 'npActive' : 'npPaused')}\n${Object.entries(a.assets)
            .map(
              ([asset, b]: [string, any]) =>
                `${asset}  ${this.text('npTotal')}: ${b.total}  ${this.text('npReserved')}: ${b.reserved}`,
            )
            .join('\n')}`
        : this.text('npNone'),
      status.pendingOrder ? this.text('npUncertain') : '',
      a?.halt ? this.text('npHalted') + '\n' + this.text('npHaltHint') : '',
    ].join('\n\n');
    if (a && status.connected) {
      if (a.halt) {
        const enable = options.findIndex((o) => o.value === 'enable');
        if (enable >= 0) options.splice(enable, 1);
        options.push({ label: this.text('npResetHalt'), value: 'reset-halt' });
      }
      options.push({ label: this.text('npHalt'), value: 'halt' });
    }
    const haltOperation = require('node:crypto').randomUUID();
    this.menu(
      this.text('npTitle'),
      options,
      async (action) => {
        if (action === 'back') return this.project(id);
        if (action === 'halt') {
          await this.call('native.paper.halt', { id, accountId: a.id, operationId: haltOperation });
          return this.nativePaper(id);
        }
        if (action === 'reset-halt' && a?.halt)
          return this.menu(
            this.text('npResetHalt'),
            [
              { label: this.text('npStayHalted'), value: 'cancel' },
              { label: this.text('npResetHalt'), value: 'confirm' },
            ],
            async (choice) => {
              if (choice === 'confirm')
                await this.call('native.paper.reset-halt', {
                  id,
                  accountId: a.id,
                  expectedHalt: a.halt.id,
                  confirmed: true,
                });
              return this.nativePaper(id);
            },
            this.text('npConfirmReset') + '\n\n' + this.text('npShare'),
            () => this.nativePaper(id),
          );
        if (action === 'create') return this.nativePaperCreate(id);
        if (action === 'select') return this.nativePaperAccounts(id);
        if (action === 'source' || action === 'submit')
          return this.chooseNativeMarket(
            'npProduct',
            async ({ product, venue }) => {
              if (action === 'source') {
                await this.call('native.source.start', { product, venue });
                return this.nativePaper(id);
              }
              return this.menu(
                this.text('npSide'),
                ['buy', 'sell'].map((value) => ({
                  label: this.text(value === 'buy' ? 'npBuy' : 'npSell'),
                  value,
                })),
                (side) =>
                  this.menu(
                    this.text('npTimeInForce'),
                    [
                      { value: 'gtc', label: this.text('npGtc') },
                      { value: 'ioc', label: this.text('npIoc') },
                      { value: 'fok', label: this.text('npFok') },
                    ],
                    (timeInForce) =>
                      this.fields(
                        ['npPrice', 'npQuantity'],
                        { npPrice: '', npQuantity: '' },
                        async (values) => {
                          const result = await this.call('native.paper.submit', {
                            id,
                            operationId: require('node:crypto').randomUUID(),
                            product,
                            venue,
                            side,
                            timeInForce,
                            price: values.npPrice,
                            quantity: values.npQuantity,
                          });
                          if (result.ok === false)
                            throw new Error(
                              this.text(result.reconcileRequired ? 'npUncertain' : 'npWouldCross'),
                            );
                          return this.nativePaper(id);
                        },
                        () => this.nativePaper(id),
                      ),
                    this.text('npLimitHint'),
                    () => this.nativePaper(id),
                  ),
                this.text('npLimitHint'),
                () => this.nativePaper(id),
              );
            },
            '',
            () => this.nativePaper(id),
          );
        if (action === 'orders' || action === 'executions')
          return this.nativePaperHistory(id, action);
        if (action === 'start') await this.call('native.start');
        else if (action !== 'refresh') await this.call('native.paper.' + action, { id });
        return this.nativePaper(id);
      },
      body,
      () => this.project(id),
    );
  }
  async nativePaperAccounts(id: string, offset = 0) {
    const page = await this.call('native.paper.accounts', { id, offset, limit: 20 });
    const options: TuiOption[] = [
      { label: this.text('npBack'), value: 'back' },
      ...page.items.map((a: any) => ({ label: `${a.name} · ${a.id.slice(-6)}`, value: a.id })),
    ];
    if (offset) options.push({ label: this.text('npPrevious'), value: 'previous' });
    if (page.next !== null) options.push({ label: this.text('npNext'), value: 'next' });
    this.menu(
      this.text('npSelect'),
      options,
      async (value) => {
        if (value === 'back') return this.nativePaper(id);
        if (value === 'next' || value === 'previous')
          return this.nativePaperAccounts(
            id,
            value === 'next' ? page.next : Math.max(0, offset - 20),
          );
        await this.call('native.paper.bind', { id, accountId: value });
        return this.nativePaper(id);
      },
      this.text('npShare'),
      () => this.nativePaper(id),
    );
  }
  nativePaperCreate(id: string) {
    const operationId = require('node:crypto').randomUUID(),
      values: Record<string, any> = {};
    const steps: any[][] = [
      ['name', this.text('npName'), 'Paper'],
      ['cash', this.text('npCash'), '10000'],
      ['maxOrder', this.text('npMaxOrder'), '1000'],
      ['maxOrders', this.text('npMaxOrders'), '20'],
      ...['ETH', 'BTC', 'SOL'].map((asset) => [
        'fund' + asset,
        this.text('npInitial') + ' · ' + asset,
        '0',
      ]),
      ...['ETH', 'BTC', 'SOL'].map((asset, i) => [
        'cap' + asset,
        this.text('npPositionLimit') + ' · ' + asset,
        ['10', '1', '100'][i],
      ]),
    ];
    const step = (index: number): any => {
      if (index === steps.length)
        return this.call('native.paper.create', {
          id,
          operationId,
          name: values.name,
          assets: {
            USD: values.cash,
            ETH: values.fundETH,
            BTC: values.fundBTC,
            SOL: values.fundSOL,
          },
          maxOrderNotional: { USD: values.maxOrder },
          maxAssetPosition: { ETH: values.capETH, BTC: values.capBTC, SOL: values.capSOL },
          maxOpenOrders: Number(values.maxOrders),
        }).then(() => this.nativePaper(id));
      const [key, title, initial] = steps[index];
      return this.ui.input(
        title,
        (value) => {
          values[key] = value;
          return step(index + 1);
        },
        {
          value: values[key] ?? initial,
          back: () => (index ? step(index - 1) : this.nativePaper(id)),
        },
      );
    };
    return step(0);
  }
  async nativePaperHistory(id: string, kind: string, offset = 0) {
    const orderStatus = (item: any): string =>
      this.text(
        item.execution.held
          ? 'npHeld'
          : item.status === 'filled'
            ? 'npOrderFilled'
            : item.status === 'cancelled'
              ? 'npOrderCancelled'
              : item.status === 'partially-filled'
                ? 'npOrderPartial'
                : 'npAttached',
      );
    const page = await this.call('native.paper.' + kind, { id, offset, limit: 15 });
    const options: TuiOption[] = [
      { label: this.text('npBack'), value: 'back' },
      ...page.items.map((item: any, index: number) => ({
        label:
          kind === 'orders'
            ? `${this.text(item.request.side === 'buy' ? 'npBuy' : 'npSell')} ${item.request.quantity} @ ${item.request.price} · ${(item.request.time_in_force ?? 'gtc').toUpperCase()} · ${item.filled} · ${orderStatus(item)}`
            : `${this.text(item.side === 'buy' ? 'npBuy' : 'npSell')} ${item.fill.quantity} @ ${item.fill.price}`,
        value: index,
      })),
    ];
    if (offset) options.push({ label: this.text('npPrevious'), value: 'previous' });
    if (page.next !== null) options.push({ label: this.text('npNext'), value: 'next' });
    this.menu(
      this.text(kind === 'orders' ? 'npOrders' : 'npFills'),
      options,
      async (value) => {
        if (value === 'back') return this.nativePaper(id);
        if (value === 'next' || value === 'previous')
          return this.nativePaperHistory(
            id,
            kind,
            value === 'next' ? page.next : Math.max(0, offset - 15),
          );
        const item = page.items[value],
          actions: TuiOption[] = [{ label: this.text('npBack'), value: 'back' }];
        if (kind === 'orders' && ['open', 'partially-filled'].includes(item.status))
          actions.push({ label: this.text('npCancel'), value: 'cancel' });
        const body =
          kind === 'orders'
            ? `${item.request.id}\n${this.text('npAccount')}: ${item.request.account}\n${this.text('npTimeInForce')}: ${(item.request.time_in_force ?? 'gtc').toUpperCase()}\n${this.text('npFilled')}: ${item.filled}\n${this.text('npFees')}: ${item.fees}\n${this.text('npReserved')}: ${item.reserved} ${item.reserved_asset}\n${orderStatus(item)}`
            : `${this.text('npPrice')}: ${item.fill.price}\n${this.text('npQuantity')}: ${item.fill.quantity}\n${this.text('npFillFee')}: ${item.fees}\n${this.text('npSource')}: ${item.fill.source?.venue ?? '—'} / ${item.fill.source?.event_id ?? item.fill.id}\n${this.text('npTime')}: ${new Date(Number(BigInt(item.recorded_at_ns) / 1000000n)).toLocaleString()}`;
        return this.menu(
          this.text(kind === 'orders' ? 'npOrders' : 'npFills'),
          actions,
          async (action) => {
            if (action === 'cancel')
              await this.call('native.paper.cancel', { id, orderId: item.request.id });
            return this.nativePaperHistory(id, kind, offset);
          },
          body,
          () => this.nativePaperHistory(id, kind, offset),
        );
      },
      `${page.total}`,
      () => this.nativePaper(id),
    );
  }
  nativeVenueLabel(venue?: string): string {
    return nativeVenues.find((value) => value.id === (venue || 'coinbase'))?.label || '';
  }
  chooseNativeMarket(
    title: string,
    choose: (value: ChooseMarketValue) => any,
    hint: string,
    back: () => any,
    choices: NativeVenueChoice[] = nativeVenues,
  ) {
    const options = choices.flatMap(({ id, label, products = ['ETH-USD', 'BTC-USD', 'SOL-USD'] }) =>
      products.map((product) => ({
        label: label + ' · ' + product,
        value: { venue: id, product },
      })),
    );
    this.menu(
      this.text(title),
      [{ label: this.text('back'), value: null }, ...options],
      (value) => (value ? choose(value) : back()),
      hint,
      back,
    );
  }
  async sources() {
    const status = await this.call('native.source.status');
    return this.chooseNativeMarket(
      'sourceTitle',
      ({ venue, product }) => this.source(product, venue),
      this.text('sourceHint'),
      () => this.native(),
      status.venues || [{ ...nativeVenues[0], products: status.products }],
    );
  }
  async source(product: string, venue = 'coinbase') {
    const status = await this.call('native.source.status'),
      source = status.sources.find(
        (s: any) => s.product === product && (s.venue || 'coinbase') === venue,
      );
    const labels: Record<string, string> = {
      stopped: 'nativeStopped',
      resolving: 'sourceResolving',
      connecting: 'nativeWorking',
      snapshot: 'sourceSnapshot',
      ready: 'sourceReady',
      delayed: 'sourceDelayed',
      reconnecting: 'sourceReconnect',
      blocked: 'sourceBlocked',
      failed: 'nativeFailed',
    };
    const options: TuiOption[] = [
      { label: this.text('back'), value: 'back' },
      { label: this.text('refresh'), value: 'refresh' },
    ];
    options.push({
      label: this.text(source?.desired ? 'sourceStop' : 'sourceConnect'),
      value: source?.desired ? 'stop' : 'start',
    });
    if (source?.instrument) options.push({ label: this.text('sourceBook'), value: 'book' });
    this.menu(
      this.nativeVenueLabel(venue) + ' · ' + product,
      options,
      async (action) => {
        if (action === 'back') return this.sources();
        if (action === 'book') return this.sourceBook(product, venue);
        if (action === 'start')
          return this.ui.input(
            this.text('sourceFee'),
            async (value) => {
              await this.call('native.source.start', { product, venue, feeBps: Number(value) });
              return this.source(product, venue);
            },
            {
              value: String(source?.assumptions?.feeBps ?? 10),
              back: () => this.source(product, venue),
            },
          );
        if (action === 'stop') await this.call('native.source.stop', { product, venue });
        return this.source(product, venue);
      },
      this.text(labels[source?.phase || 'stopped']) +
        (source?.lastError ? ' · ' + source.lastError : '') +
        '\n\n' +
        this.text('sourceHint'),
      () => this.sources(),
    );
  }
  async sourceBook(product: string, venue = 'coinbase') {
    const book = await this.call('native.source.book', { product, venue });
    const side = (rows: any[][], key: string): string =>
      this.text(key) +
      ' · ' +
      book.assumptions.quoteCurrency +
      '\n' +
      rows
        .slice(0, 12)
        .map(([price, size]) => String(price).padStart(14) + '  ' + size)
        .join('\n');
    const clock = book.source.clock;
    const details = [
      this.text(book.eligible ? 'sourceEligible' : 'sourceIneligible'),
      this.text('sourceFee') + ': ' + book.assumptions.feeBps,
      book.assumptions.minQuantity
        ? this.text('sourceMinQuantity') + ': ' + book.assumptions.minQuantity
        : '',
      clock
        ? this.text('sourceClock') +
          ': ' +
          Math.round(clock.estimatedOffsetMs) +
          ' ms ±' +
          Math.ceil(clock.uncertaintyMs) +
          ' ms'
        : '',
      side(book.bids, 'sourceBid'),
      side(book.asks, 'sourceAsk'),
    ]
      .filter(Boolean)
      .join('\n\n');
    return this.menu(
      this.nativeVenueLabel(venue) + ' · ' + product,
      [
        { label: this.text('back'), value: 'back' },
        { label: this.text('refresh'), value: 'refresh' },
      ],
      (action) =>
        action === 'back' ? this.source(product, venue) : this.sourceBook(product, venue),
      details,
      () => this.source(product, venue),
    );
  }
  async open() {
    const projects = await this.call('workspace.list');
    const risk = panel('quantRisk');
    this.menu(
      this.text('title'),
      [
        { label: this.text('close'), value: 'close' },
        { label: this.text('create'), value: 'create' },
        { label: this.text('wallet'), value: 'wallet' },
        { label: risk.title, value: 'trading-risk' },
        { label: this.text('native'), value: 'native' },
        ...projects.map((project: any) => ({
          label: `${project.name} · ${project.venue} · ${project.paperStatus}`,
          value: project.id,
        })),
      ],
      async (value) => {
        if (value === 'close') return;
        if (value === 'wallet') return this.ui.open();
        if (value === 'trading-risk') return this.tradingRisk(risk);
        if (value === 'native') return this.native();
        if (value === 'create')
          return this.ui.input(
            this.text('name'),
            (name) =>
              this.menu(
                this.text('market'),
                [
                  { label: 'Base · WETH-USDC', value: 'base' },
                  { label: 'Base Sepolia · WETH-USDC', value: 'base-sepolia' },
                  ...nativeVenues.map(({ id, label }) => ({ label, value: id })),
                ],
                async (venue) => {
                  const create = async (product?: string) => {
                    const project = await this.call('workspace.create', { name, venue, product });
                    if (venue === 'kraken')
                      await this.call('market.refresh', { id: project.id }).catch(() => {});
                    return this.project(project.id);
                  };
                  if (venue === 'base' || venue === 'base-sepolia') return create();
                  return this.menu(
                    this.text('sourceProduct'),
                    spotProducts.map((product) => ({ label: product, value: product })),
                    create,
                    this.nativeVenueLabel(venue),
                    () => this.open(),
                  );
                },
              ),
            { back: () => this.open() },
          );
        return this.project(value);
      },
      '',
      () => {},
    );
  }
  async tradingRisk(risk: Record<string, any>, note = '') {
    const message = (error: any): string => {
      const reason = error.message?.match(/\bTRADING_RISK_[A-Z_]+\b/)?.[0];
      return reason ? this.ui.status(reason) : String(error.message || error);
    };
    const status = await this.call('risk.status').catch((error) => ({ error: message(error) }));
    const refresh = () => this.tradingRisk(risk);
    const edit = (key: string, parse: (value: string) => any) =>
      this.ui.input(
        risk[key],
        async (text) => {
          const input = text.trim();
          try {
            await this.call('risk.configure', {
              limit: status.limit,
              [key]: input ? parse(input) : null,
              revision: status.revision,
            });
          } catch (error) {
            return this.tradingRisk(risk, message(error));
          }
          return refresh();
        },
        { value: status[key] == null ? '' : String(status[key]), back: refresh },
      );
    this.menu(
      risk.title,
      [
        { label: risk.close, value: 'close' },
        { label: risk.refresh, value: 'refresh' },
        ...(!status.error ? [{ label: risk.save, value: 'edit' }] : []),
        ...(status.usd ? [{ label: risk.usdLimit, value: 'edit-usd' }] : []),
        ...(!status.error
          ? [{ label: `${risk.openOperations} · ${status.total}`, value: 'operations' }]
          : []),
      ],
      (action) => {
        if (action === 'close') return this.open();
        if (action === 'refresh') return refresh();
        if (action === 'operations') return this.tradingRiskOperations(risk);
        if (action === 'edit-usd') return edit('usdLimit', (value) => value);
        return edit('limit', (value) => (/^\d+$/.test(value) ? Number(value) : 0));
      },
      [
        note,
        status.error,
        ...(!status.error
          ? [
              `${risk.total} · ${status.total} / ${status.limit ?? risk.unlimited}`,
              `${risk.wallets} · ${status.wallets}`,
              `${risk.exchange} · ${status.exchange}`,
              `${risk.remaining} · ${status.remaining ?? risk.unlimited}`,
              risk.hint,
            ]
          : []),
        ...(status.usd
          ? [
              `${risk.usdKnown} · $${status.usd.knownTotal} / ${status.usdLimit === null ? risk.unlimited : '$' + status.usdLimit}`,
              `${risk.wallets} · $${status.usd.wallets} · ${risk.exchange} · $${status.usd.exchange}`,
              `${risk.usdRemaining} · ${status.usd.remaining === null ? (status.usdLimit === null ? risk.unlimited : risk.usdUnknown) : '$' + status.usd.remaining}`,
              status.usd.unpriced ? `${risk.usdUnpriced} · ${status.usd.unpriced}` : '',
              risk.usdHint,
            ]
          : []),
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  async tradingRiskOperations(
    risk: Record<string, any>,
    filters: RiskFilters = { venue: 'all', unpriced: false, offset: 0 },
    note = '',
  ) {
    const change = (partial: Partial<RiskFilters> = {}) =>
      this.tradingRiskOperations(risk, { ...filters, ...partial });
    const back = () => this.tradingRisk(risk);
    const page = await this.call('risk.operations', filters).catch((error) => ({
      error: this.riskStatus(error.message),
    }));
    const venues: Record<string, string> = {
      all: risk.allVenues,
      wallet: risk.wallets,
      coinbase: risk.exchange,
    };
    const items: any[] = page.items || [];
    const options: TuiOption[] = [
      { label: this.text('back'), value: 'back' },
      { label: risk.refresh, value: 'refresh' },
      ...Object.entries(venues)
        .filter(([venue]) => venue !== filters.venue)
        .map(([venue, label]) => ({ label, value: venue })),
      { label: `${filters.unpriced ? '✓ ' : ''}${risk.unpricedOnly}`, value: 'unpriced' },
      ...(page.offset ? [{ label: risk.previous, value: 'previous' }] : []),
      ...(page.next != null ? [{ label: risk.next, value: 'next' }] : []),
      ...items.map((row: any, index: number) => ({
        label: `${row.name || venues[row.venue]} · ${row.network || venues[row.venue]} · ${row.usd === null ? (row.valuation === 'excluded' ? risk.excluded : risk.usdUnknown) : '$' + row.usd}`,
        value: String(index),
      })),
    ];
    this.menu(
      risk.openOperations,
      options,
      (action) => {
        if (action === 'back') return back();
        if (action === 'refresh') return change();
        if (Object.hasOwn(venues, action)) return change({ venue: action, offset: 0 });
        if (action === 'unpriced') return change({ unpriced: !filters.unpriced, offset: 0 });
        if (action === 'previous') return change({ offset: Math.max(0, page.offset - 20) });
        if (action === 'next') return change({ offset: page.next });
        return this.tradingRiskOperation(risk, items[Number(action)], filters);
      },
      [
        note,
        venues[filters.venue],
        page.error ||
          (page.total
            ? `${page.offset + 1}–${page.offset + items.length} / ${page.total}`
            : risk.noOperations),
      ]
        .filter(Boolean)
        .join('\n'),
      back,
    );
  }
  riskStatus(value: any, venue?: string): string {
    const code = String(value).match(/\b(?:TRADING_RISK|EXCHANGE|WALLET)_[A-Z_]+\b/)?.[0] || value;
    const exchange = panel('quantExchange');
    return (venue === 'coinbase' && exchange[code]) || this.ui.status(code);
  }
  tradingRiskOperation(risk: Record<string, any>, row: any, filters: RiskFilters) {
    const back = (note?: string) => this.tradingRiskOperations(risk, filters, note);
    const entries: any[] = row.entries.filter((entry: any) => entry.canReconcile);
    this.menu(
      row.name || risk.openOperations,
      [
        { label: this.text('back'), value: 'back' },
        ...entries.map((entry: any) => ({
          label: `${risk.reconcile} · ${(entry.reference || entry.id).slice(0, 12)}…`,
          value: entry.id,
        })),
      ],
      async (id) => {
        if (id === 'back') return back();
        try {
          const state = await this.call('risk.reconcile', { venue: row.venue, id });
          return back(
            state.error
              ? this.riskStatus(state.error, row.venue)
              : state.closed
                ? risk.released
                : risk.stillOpen,
          );
        } catch (error: any) {
          return back(this.riskStatus(error.message, row.venue));
        }
      },
      [
        row.usd === null
          ? row.valuation === 'excluded'
            ? risk.excluded
            : risk.usdUnknown
          : '$' + row.usd,
        ...row.entries.map((entry: any) =>
          [
            entry.kind && this.riskStatus(entry.kind, row.venue),
            this.riskStatus(entry.status, row.venue),
            entry.reference || entry.id,
            entry.valuationIssue && risk[entry.valuationIssue],
          ]
            .filter(Boolean)
            .join(' · '),
        ),
      ].join('\n'),
      () => back(),
    );
  }
  async attach(id: string) {
    const view = await this.call('chat.open', { id });
    await this.app.runtime.refresh?.();
    const key = view.key || 'quant:' + id;
    await this.app._switchSession(key, { reload: true });
    return key;
  }
  async project(id: string) {
    const project = await this.call('workspace.get', { id });
    const kraken = project.market.venue === 'kraken';
    const replayDataset = project.datasets?.find(
      (dataset: any) =>
        dataset.id === project.preferences?.datasetId && (dataset.amm || dataset.series),
    );
    const actions = [
      'back',
      'chat',
      'goal',
      'wallet',
      ...(!kraken ? ['leTitle'] : []),
      'npTitle',
      'nsTitle',
      'qeTitle',
      'refresh',
      ...(kraken ? ['candleHistory', 'candleInterval', 'krakenArchive'] : []),
      ...(project.network ? ['ammHistory'] : []),
      ...(replayDataset ? ['ammReplay', 'ammScenario'] : []),
      'import',
      project.paper.status === 'running' ? 'paperPause' : 'paperStart',
      'orders',
      'runs',
      'audit',
      'research',
      'run',
      'walkForward',
      'dataset',
      'risk',
    ];
    const details = `${this.nativeVenueLabel(project.market.venue) || project.market.venue} · ${project.market.product}${kraken ? ' · ' + period(project.market.interval) : ''}\n${project.quote?.price || '—'} · ${project.paper.status}\n${project.paper.cash} / ${project.paper.position}`;
    this.menu(
      project.name,
      actions.map((value) => ({ label: this.text(value), value })),
      async (action) => {
        if (action === 'back') return this.open();
        if (action === 'wallet') return this.ui.open();
        if (action === 'leTitle')
          return project.market.venue === 'coinbase'
            ? new (require('./quant-exchange').ExchangeBrowser)(this).open(id)
            : new (require('./quant-execution').LiveExecutionBrowser)(this).open(id);
        if (action === 'npTitle') return this.nativePaper(id);
        if (action === 'nsTitle') return this.strategiesBrowser.open(id);
        if (action === 'qeTitle')
          return new (require('./quant-events').EventDataBrowser)(this).open(id);
        if (action === 'chat') return this.attach(id);
        if (action === 'goal') {
          await this.attach(id);
          return this.ui.input(
            this.text('goal'),
            async (objective) => {
              await this.app.runtime.goalCommand(this.app.activeKey, 'set', objective);
            },
            { back: () => this.project(id) },
          );
        }
        if (action === 'orders' || action === 'runs' || action === 'audit' || action === 'research')
          return this.history(id, action);
        if (action === 'import') return this.importFile(id);
        if (action === 'candleHistory')
          return this.candleHistory(id, project.preferences?.datasetId);
        if (action === 'krakenArchive') return this.krakenArchive(project);
        if (action === 'candleInterval')
          return this.menu(
            this.text('candleInterval'),
            (project.market.intervals || krakenIntervals).map((value: number) => ({
              label: period(value),
              value,
            })),
            async (interval) => {
              await this.call('workspace.update', { id, market: { interval } });
              await this.call('market.refresh', { id });
              return this.project(id);
            },
            period(project.market.interval),
            () => this.project(id),
          );
        if (action === 'ammHistory') return this.baseHistory(project);
        if (action === 'ammReplay') return this.ammReplay(project, replayDataset);
        if (action === 'ammScenario') return this.ammScenario(project, replayDataset);
        if (action === 'walkForward') return this.walkForward(project);
        if (action === 'dataset')
          return this.menu(
            this.text('dataset'),
            [
              { label: this.text('back'), value: 'back' },
              { label: this.text('current'), value: null },
              ...project.datasets.map((dataset: any) => ({
                label: `${dataset.label} · ${dataset.count}`,
                value: dataset.id,
              })),
            ],
            async (datasetId) => {
              if (datasetId !== 'back')
                await this.call('workspace.update', { id, preferences: { datasetId } });
              return this.project(id);
            },
          );
        if (action === 'risk')
          return this.fields(
            ['maxOrder', 'maxExposure', 'maxPosition', 'feeBps', 'slippageBps'],
            project.risk,
            async (risk) => {
              await this.call('workspace.update', { id, risk });
              return this.project(id);
            },
            () => this.project(id),
          );
        if (action === 'run')
          return this.fields(
            ['fast', 'slow', 'cash', 'feeBps', 'slippageBps'],
            {
              fast: 9,
              slow: 21,
              cash: '10000',
              feeBps: project.risk.feeBps,
              slippageBps: project.risk.slippageBps,
            },
            async (values) => {
              const result = await this.call('run.backtest', {
                id,
                config: {
                  strategy: 'sma-cross',
                  fast: Number(values.fast),
                  slow: Number(values.slow),
                  initialCash: values.cash,
                  feeBps: Number(values.feeBps),
                  slippageBps: Number(values.slippageBps),
                },
              });
              this.menu(
                this.text('run'),
                [{ label: this.text('back'), value: 0 }],
                () => this.project(id),
                JSON.stringify(
                  {
                    metrics: result.metrics,
                    assumptions: result.assumptions,
                    ...(result.dataSeries && {
                      coverage: {
                        start: new Date(result.dataSeries.startTime * 1000).toISOString(),
                        end: new Date(result.dataSeries.endTime * 1000).toISOString(),
                        segments: result.dataSeries.segments.length,
                        emptyIntervals: result.dataSeries.gaps,
                      },
                    }),
                  },
                  null,
                  2,
                ),
              );
            },
            () => this.project(id),
          );
        await this.call(
          action === 'refresh'
            ? 'market.refresh'
            : action === 'paperStart'
              ? 'paper.start'
              : 'paper.pause',
          { id },
        );
        return this.project(id);
      },
      details,
    );
  }
  krakenArchive(project: any) {
    const { id } = project;
    const back = () => this.project(id);
    const capture = async (from?: string, to?: string) => {
      try {
        const dataset = await this.call('market.kraken.archive', { id, from, to, select: true });
        return await this.candleHistory(id, dataset.id);
      } catch (error: any) {
        const code = String(error);
        if (/KRAKEN_ARCHIVE_(MEMBER_)?UNAVAILABLE|KRAKEN_ARCHIVE_NO_CANDLES/.test(code))
          throw Error(this.text('archiveUnavailable'));
        if (/KRAKEN_ARCHIVE_(RANGE\b|QUARTER_LIMIT)|CANDLES_LIMIT/.test(code))
          throw Error(this.text('archiveBadDates'));
        throw error;
      }
    };
    this.menu(
      this.text('krakenArchive'),
      [
        { label: this.text('back'), value: 'back' },
        { label: this.text('archiveLatest'), value: 'latest' },
        { label: this.text('archiveCustom'), value: 'custom' },
      ],
      (action) => {
        if (action === 'back') return back();
        if (action === 'latest') return capture();
        return this.fields(
          ['archiveFrom', 'archiveTo'],
          { archiveFrom: '', archiveTo: '' },
          ({ archiveFrom, archiveTo }) => capture(archiveFrom, archiveTo),
          () => this.krakenArchive(project),
        );
      },
      this.text('archiveHint') + '\n' + this.text('archiveDates'),
      back,
    );
  }
  async candleHistory(id: string, datasetId?: string, offset = 0) {
    const limit = 6;
    const { items, total, next, market, source, archive } = await this.call('market.candles', {
      id,
      datasetId,
      offset,
      limit,
    });
    const options: TuiOption[] = [{ label: this.text('back'), value: 'back' }];
    if (!datasetId) {
      options.push({ label: this.text('refresh'), value: 'refresh' });
      if (total) options.push({ label: this.text('candleSave'), value: 'save' });
    }
    if (offset) options.push({ label: this.text('previous'), value: 'previous' });
    if (next !== null) options.push({ label: this.text('next'), value: 'next' });
    const rows = items.map(
      (bar: any) =>
        new Date(bar.time * 1000).toISOString().slice(0, 16).replace('T', ' ') +
        '  ' +
        [bar.open, bar.high, bar.low, bar.close, bar.volume]
          .map((value) => String(value).padStart(9))
          .join(' '),
    );
    return this.menu(
      this.nativeVenueLabel(market.venue) +
        ' · ' +
        market.product +
        ' · ' +
        period(market.interval),
      options,
      async (value) => {
        if (value === 'back') return this.project(id);
        if (value === 'save') {
          const captured = await this.call('dataset.capture', { id, select: true });
          return this.candleHistory(id, captured.id);
        }
        if (value === 'refresh') {
          await this.call('market.refresh', { id });
          return this.candleHistory(id);
        }
        return this.candleHistory(
          id,
          datasetId,
          value === 'next' ? next : Math.max(0, offset - limit),
        );
      },
      [
        archive
          ? `${this.text('krakenArchive')} · ${archive.entries.map((entry: any) => entry.quarter).join(' / ')} · ${this.text('archiveGaps')} ${archive.gaps}/${archive.slots}`
          : source === 'kraken-spot-committed-ohlc'
            ? this.text('candleHistory')
            : source,
        this.text('candleColumns') + ' · UTC',
        ...rows,
        `${Math.min(offset + items.length, total)}/${total}`,
      ]
        .filter(Boolean)
        .join('\n'),
      () => this.project(id),
    );
  }
  walkForward(project: any) {
    const back = () => this.project(project.id);
    const defaults = {
      wfTrainBars: 120,
      wfTestBars: 30,
      wfFolds: 3,
      wfFast: '5, 9, 15',
      wfSlow: '21, 34, 55',
      cash: '10000',
      feeBps: project.risk.feeBps,
      slippageBps: project.risk.slippageBps,
      ammReplayAllocation: 2500,
    };
    return this.fields(
      Object.keys(defaults),
      defaults,
      async (values) => {
        const periods = (value: string) => value.split(/[,，]/).map((item) => Number(item.trim()));
        try {
          const run = await this.call('run.walk-forward', {
            id: project.id,
            datasetId: project.preferences.datasetId ?? undefined,
            config: {
              trainBars: Number(values.wfTrainBars),
              testBars: Number(values.wfTestBars),
              folds: Number(values.wfFolds),
              fastPeriods: periods(values.wfFast),
              slowPeriods: periods(values.wfSlow),
              initialCash: values.cash,
              feeBps: values.feeBps,
              slippageBps: values.slippageBps,
              allocationBps: Number(values.ammReplayAllocation),
            },
          });
          return this.walkForwardReport(project.id, run, back);
        } catch (error: any) {
          if (/WALK_FORWARD_MORE_CANDLES/.test(error.message)) throw Error(this.text('wfMore'));
          if (/WALK_FORWARD_GRID|WALK_FORWARD_PARAMETERS/.test(error.message))
            throw Error(this.text('wfInvalid'));
          throw error;
        }
      },
      back,
    );
  }
  walkForwardReport(id: string, run: any, back: () => any) {
    const report = () => this.walkForwardReport(id, run, back);
    const name = (index: any): string => this.text('wfRound').replace('{n}', String(index));
    const date = (time: number): string => new Date(time * 1000).toLocaleString();
    const stats = (metrics: any): string =>
      `${this.text('return')} ${metrics.returnPct.toFixed(2)}% · ${this.text('drawdown')} ${metrics.maxDrawdownPct.toFixed(2)}% · ${this.text('fills')} ${metrics.fills}`;
    this.menu(
      this.text('walkForward'),
      [
        { label: this.text('back'), value: 'back' },
        ...run.walkForward.windows.map((window: any) => ({
          label: `${name(window.index)} · ${window.selected.fast} / ${window.selected.slow}`,
          value: window.index,
        })),
      ],
      async (index) => {
        if (index === 'back') return back();
        const fold = await this.call('run.walk-forward.fold', { id, runId: run.id, fold: index });
        const ranking = (offset = 0): any => {
          const options: TuiOption[] = [{ label: this.text('back'), value: 'back' }];
          if (offset) options.push({ label: this.text('previous'), value: 'previous' });
          if (offset + 6 < fold.trainingScores.length)
            options.push({ label: this.text('next'), value: 'next' });
          return this.menu(
            name(index),
            options,
            (choice) =>
              choice === 'back' ? report() : ranking(offset + (choice === 'next' ? 6 : -6)),
            [
              `${this.text('wfTraining')} ${date(fold.training.start)} – ${date(fold.training.end)}`,
              `${this.text('wfTesting')} ${date(fold.testing.start)} – ${date(fold.testing.end)}`,
              stats(fold.metrics),
              `\n${this.text('wfRanking')}`,
              ...fold.trainingScores
                .slice(offset, offset + 6)
                .map(
                  (row: any, i: number) =>
                    `${offset + i + 1}. ${row.fast} / ${row.slow} · ${stats(row)}`,
                ),
            ].join('\n'),
            report,
          );
        };
        return ranking();
      },
      `${this.text('wfHint')}\n${this.text('wfCandidates')} ${run.walkForward.candidateCount}\n${stats(run.metrics)}`,
      back,
    );
  }
  ammScenario(project: any, dataset: any) {
    const back = () => this.project(project.id);
    const config: { initialWeth: string; legs: any[]; anchorBlock?: number } = {
      initialWeth: '1',
      legs: [],
    };
    const editor = (): any => {
      const options: TuiOption[] = [{ label: this.text('back'), value: 'back' }];
      if (config.legs.length < 8)
        options.push(
          { label: `${this.text('sell')} WETH`, value: 'sell' },
          { label: `${this.text('buy')} WETH`, value: 'buy' },
        );
      if (config.legs.length)
        options.push(
          { label: this.text('ammScenarioRemove'), value: 'remove' },
          { label: this.text('run'), value: 'run' },
        );
      const body = config.legs
        .map(
          (leg, index) =>
            `${index + 1}. ${this.text(leg.side)} ${leg.amountIn} ${leg.side === 'buy' ? 'USDC' : 'WETH'}`,
        )
        .join('\n');
      this.menu(
        this.text('ammScenario'),
        options,
        async (action) => {
          if (action === 'back') return back();
          if (action === 'remove') {
            config.legs.pop();
            return editor();
          }
          if (action === 'run') {
            const run = await this.call('run.amm.scenario', {
              id: project.id,
              datasetId: dataset.id,
              config,
            });
            const result = run.ammScenario;
            const rows = result.legs
              .map((leg: any) => {
                const buy = leg.side === 'buy';
                const outcome =
                  leg.status === 'reverted'
                    ? this.text('ammScenarioRevert')
                    : `${signedAmount(leg.amountOutAtoms, buy ? 18 : 6)} ${buy ? 'WETH' : 'USDC'}`;
                return `${leg.index}. ${outcome}${leg.deltaOutAtoms === undefined ? '' : ` · ${this.text('ammScenarioBaseline')} ${signedAmount(leg.deltaOutAtoms, buy ? 18 : 6)}`}`;
              })
              .join('\n');
            return this.menu(
              this.text('ammScenario'),
              [{ label: this.text('back'), value: 'back' }],
              editor,
              `#${result.anchor.block} · ${this.text('ammScenarioGas')} ${result.totalSwapGas}\n${rows}\n${this.text('ammScenarioModel')}`,
              editor,
            );
          }
          const buy = action === 'buy';
          return this.ui.input(
            `${this.text('ammScenarioAmount')} · ${buy ? 'USDC' : 'WETH'}`,
            (amountIn) =>
              this.ui.input(
                `${this.text('ammScenarioMinimum')} · ${buy ? 'WETH' : 'USDC'}`,
                (minimumOut) => {
                  config.legs.push({ side: action, amountIn, minimumOut: minimumOut || undefined });
                  editor();
                },
                { back: editor },
              ),
            { back: editor },
          );
        },
        `${dataset.label}\n${this.text('ammScenarioHint')}\n${body}`,
        back,
      );
    };
    return this.ui.input(
      this.text('ammScenarioFunds'),
      (initialWeth) => {
        config.initialWeth = initialWeth;
        return this.ui.input(
          this.text('ammScenarioAnchor'),
          (anchor) => {
            config.anchorBlock = anchor.trim() ? Number(anchor) : undefined;
            editor();
          },
          { back },
        );
      },
      { value: config.initialWeth, back },
    );
  }
  ammReplay(project: any, dataset: any) {
    const back = () => this.project(project.id);
    const defaults = {
      fast: 9,
      slow: 21,
      ammReplayCash: '10000',
      ammReplayFee: '0',
      ammFeeCap: '1',
      ammFeeTip: '0',
      ammFeeOverhead: 55000,
      ammReplayAllocation: 2500,
      ammReplayDelay: 1,
      ammReplayLimit: 16,
      ammReplayAdverse: '',
    };
    this.menu(
      this.text('ammReplay'),
      [
        { label: this.text('back'), value: 'back' },
        { label: this.text('ammReplayHold'), value: 'buy-hold' },
        { label: 'SMA', value: 'sma-cross' },
      ],
      async (strategy) => {
        if (strategy === 'back') return back();
        const fees = (feeMode: string): any => {
          if (feeMode === 'back') return back();
          const hidden: string[] =
            feeMode === 'historical'
              ? ['ammReplayFee']
              : ['ammFeeCap', 'ammFeeTip', 'ammFeeOverhead'];
          if (strategy !== 'sma-cross') hidden.push('fast', 'slow');
          const names = Object.keys(defaults).filter((field) => !hidden.includes(field));
          return this.fields(
            names,
            defaults,
            async (values) => {
              const result = await this.call('run.amm', {
                id: project.id,
                datasetId: dataset.id,
                config: {
                  strategy,
                  fast: values.fast,
                  slow: values.slow,
                  initialCash: values.ammReplayCash,
                  feeMode,
                  ...(feeMode === 'historical'
                    ? {
                        networkFeeCapUsdc: values.ammFeeCap,
                        tipGwei: values.ammFeeTip,
                        routerOverheadGas: Number(values.ammFeeOverhead),
                      }
                    : { fixedFeeUsdc: values.ammReplayFee }),
                  allocationBps: Number(values.ammReplayAllocation),
                  delayBlocks: Number(values.ammReplayDelay),
                  maxQuotes: Number(values.ammReplayLimit),
                  maxAdverseBps:
                    values.ammReplayAdverse === '' ? undefined : Number(values.ammReplayAdverse),
                },
              });
              this.menu(
                this.text('ammReplay'),
                [{ label: this.text('back'), value: 'back' }],
                back,
                this.text('ammReplayModel') +
                  '\n' +
                  JSON.stringify(
                    {
                      metrics: result.metrics,
                      quotes: result.ammReplay.attempts.length,
                      pendingAtEnd: result.ammReplay.pendingAtEnd,
                      networkFees: result.ammReplay.networkFees,
                    },
                    null,
                    2,
                  ),
                back,
              );
            },
            back,
          );
        };
        return this.menu(
          this.text('ammFeeMode'),
          [
            { label: this.text('ammFeeFixed'), value: 'fixed' },
            { label: this.text('ammFeeHistorical'), value: 'historical' },
            { label: this.text('back'), value: 'back' },
          ],
          fees,
          '',
          back,
        );
      },
      `${dataset.label}\n${this.text('ammReplayHint')}`,
      back,
    );
  }
  async baseHistory(project: any, offset = 0) {
    const { id, market } = project;
    const selected = project.datasets.find(
      (d: any) => d.id === project.preferences.datasetId && d.amm,
    );
    const canContinue =
      selected?.amm?.chainId === project.network.id &&
      selected.amm.fee === market.poolFee &&
      selected.amm.interval === market.interval;
    const { maxCount, defaultCount } = project.network.historyWindow;
    const options: TuiOption[] = [{ label: this.text('back'), value: 'back' }];
    if (maxCount) options.push({ label: this.text('ammCapture'), value: 'capture' });
    if (maxCount && canContinue)
      options.push({ label: this.text('ammContinue'), value: 'continue' });
    let body = this.text(maxCount ? 'ammHint' : 'ammTooWide');
    const recorder = project.network.recorder;
    if (recorder) {
      const phase = this.text(
        'ammRecord' + recorder.phase[0].toUpperCase() + recorder.phase.slice(1),
      );
      body += `\n${this.text('ammRecord')} · ${phase}`;
      if (recorder.startTime != null && recorder.endTime != null)
        body += `\n${new Date(recorder.startTime * 1000).toLocaleString()} – ${new Date(recorder.endTime * 1000).toLocaleString()}`;
      if (recorder.lastError) body += '\n' + recorder.lastError;
      if (recorder.pauseReason === 'market-changed')
        body += '\n' + this.text('ammRecordMarketChanged');
      if (recorder.pauseReason === 'review') body += '\n' + this.text('ammRecordReview');
      if (recorder.nextAt && recorder.phase !== 'capturing')
        body += `\n${this.text('ammRecordNext')} ${new Date(recorder.nextAt).toLocaleTimeString()}`;
      if (['idle', 'paused'].includes(recorder.phase)) {
        if (maxCount) options.push({ label: this.text('ammRecordStart'), value: 'record-start' });
        if (maxCount && canContinue)
          options.push({ label: this.text('ammRecordSelected'), value: 'record-selected' });
        if (recorder.canResume)
          options.push({ label: this.text('ammRecordResume'), value: 'record-resume' });
      } else options.push({ label: this.text('ammRecordStop'), value: 'record-stop' });
      if (recorder.datasetId)
        options.push({ label: this.text('ammRecordLatest'), value: 'record-latest' });
      options.push({ label: this.text('refresh'), value: 'record-refresh' });
    }
    if (selected) {
      options.push({ label: this.text('ammSeriesCreate'), value: 'series' });
      const limit = 10;
      const { items, total } = await this.call('base.history.trades', {
        id,
        datasetId: selected.id,
        offset,
        limit,
      });
      body += `\n${new Date(selected.start * 1000).toLocaleString()} – ${new Date(selected.end * 1000).toLocaleString()}`;
      body += items.length
        ? `\n${offset + 1}–${offset + items.length} / ${total} · ${this.text('ammDeltas')} · WETH / USDC\n${items.map((trade: any) => `#${trade.block}/${trade.logIndex}  ${signedAmount(trade.wethDeltaAtoms, 18)} / ${signedAmount(trade.usdcDeltaAtoms, 6)}`).join('\n')}`
        : '\n' + this.text('ammEmpty');
      if (offset) options.push({ label: this.text('previous'), value: offset - limit });
      if (offset + items.length < total)
        options.push({ label: this.text('next'), value: offset + limit });
    }
    this.menu(
      this.text('ammHistory'),
      options,
      async (action) => {
        if (action === 'back') return this.project(id);
        if (typeof action === 'number') return this.baseHistory(project, action);
        if (action === 'series')
          return this.ui.input(
            this.text('ammSeriesWindow'),
            async (windows) => {
              try {
                await this.call('base.history.series', {
                  id,
                  datasetId: selected.id,
                  windows: Number(windows),
                  select: true,
                });
              } catch (error: any) {
                if (/BASE_SERIES_READ_LIMIT/.test(String(error)))
                  throw Error(this.text('ammSeriesLimit'));
                throw error;
              }
              return this.project(id);
            },
            {
              value: String(Math.ceil(86400 / selected.amm.interval)),
              back: () => this.baseHistory(project),
            },
          );
        if (action.startsWith('record-')) {
          if (action === 'record-latest') {
            await this.call('workspace.update', {
              id,
              preferences: { datasetId: recorder.datasetId },
            });
          } else if (action !== 'record-refresh') {
            await this.call(
              action === 'record-stop' ? 'base.history.record.stop' : 'base.history.record.start',
              {
                id,
                resume: action === 'record-resume',
                afterDatasetId: action === 'record-selected' ? selected.id : undefined,
              },
            );
          }
          return this.baseHistory(await this.call('workspace.get', { id }));
        }
        return this.ui.input(
          this.text('ammWindow'),
          async (count) => {
            try {
              await this.call('base.history.capture', {
                id,
                count: Number(count),
                afterDatasetId: action === 'continue' ? selected.id : undefined,
                select: true,
              });
            } catch (error: any) {
              if (/BASE_HISTORY_UP_TO_DATE/.test(String(error)))
                throw Error(this.text('ammUpToDate'));
              if (
                /BASE_HISTORY_TIMEOUT|EXECUTION_PROFILE_LIMIT|EXECUTION_PROFILE_RATE_LIMIT/.test(
                  String(error),
                )
              )
                throw Error(this.text('ammRetryShorter'));
              throw error;
            }
            return this.baseHistory(await this.call('workspace.get', { id }));
          },
          { value: String(defaultCount), back: () => this.baseHistory(project) },
        );
      },
      body,
      () => this.project(id),
    );
  }
  fields(
    names: string[],
    initial: Record<string, any>,
    done: (values: Record<string, any>) => any,
    back: () => any,
    values: Record<string, any> = {},
  ): any {
    const [field, ...rest] = names;
    if (!field) return done(values);
    this.ui.input(
      this.text(field),
      (value) => {
        values[field] = ['fast', 'slow', 'feeBps', 'slippageBps'].includes(field)
          ? Number(value)
          : value;
        return this.fields(rest, initial, done, back, values);
      },
      { value: String(initial[field]), back },
    );
  }
  async importFile(id: string, directory = process.cwd(), offset = 0) {
    const entries = (await fs.readdir(directory, { withFileTypes: true }))
      .filter(
        (entry: any) =>
          entry.isDirectory() || (entry.isFile() && /\.(csv|json)$/i.test(entry.name)),
      )
      .sort(
        (a: any, b: any) =>
          Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name),
      );
    const options: TuiOption[] = [
      { label: this.text('back'), value: 'back' },
      { label: this.text('parent'), value: 'parent' },
      ...entries.slice(offset, offset + 40).map((entry: any) => ({
        label: (entry.isDirectory() ? '▸ ' : '') + entry.name,
        value: entry,
      })),
    ];
    if (offset) options.push({ label: this.text('previous'), value: 'previous' });
    if (offset + 40 < entries.length) options.push({ label: this.text('next'), value: 'next' });
    this.menu(
      this.text('import'),
      options,
      async (value) => {
        if (value === 'back') return this.project(id);
        if (value === 'parent') return this.importFile(id, path.dirname(directory));
        if (value === 'next' || value === 'previous')
          return this.importFile(
            id,
            directory,
            Math.max(0, offset + (value === 'next' ? 40 : -40)),
          );
        const file = path.join(directory, value.name);
        if (value.isDirectory()) return this.importFile(id, file);
        const handle = await fs.open(file, 'r'),
          limit = 6 * 1024 * 1024;
        let text: string;
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > limit) throw Error('IMPORT_SIZE_LIMIT');
          const buffer = Buffer.alloc(limit + 1);
          let count = 0;
          while (count < buffer.length) {
            const result = await handle.read(buffer, count, buffer.length - count, null);
            if (!result.bytesRead) break;
            count += result.bytesRead;
          }
          if (count > limit) throw Error('IMPORT_SIZE_LIMIT');
          text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, count));
        } finally {
          await handle.close();
        }
        const dataset = await this.call('dataset.import', { id, text, label: value.name });
        await this.call('workspace.update', { id, preferences: { datasetId: dataset.id } });
        return this.project(id);
      },
      directory,
      () => this.project(id),
    );
  }
  async history(id: string, kind: string, offset = 0) {
    const result = await this.call('history.list', { id, kind, offset, limit: 15 });
    const options: TuiOption[] = [{ label: this.text('back'), value: 'back' }];
    if (offset) options.push({ label: this.text('previous'), value: 'previous' });
    if (result.nextOffset !== null) options.push({ label: this.text('next'), value: 'next' });
    if (kind === 'research') {
      options.push(
        ...result.items.map((row: any) => ({
          label: stripAnsi(String(row.title)),
          value: 'source:' + row.evidenceId,
        })),
      );
      return this.menu(
        this.text(kind),
        options,
        (value) =>
          value.startsWith('source:')
            ? this.evidence(id, value.slice(7))
            : value === 'back'
              ? this.project(id)
              : this.history(
                  id,
                  kind,
                  value === 'next' ? result.nextOffset : Math.max(0, offset - 15),
                ),
        this.text('researchHint') + (result.items.length ? '' : '\n' + this.text('empty')),
        () => this.project(id),
      );
    }
    if (kind === 'runs') {
      options.push(
        ...result.items
          .filter((row: any) => row.codeVersion === 'candle-walk-forward-1')
          .map((row: any) => ({
            label: `${this.text('walkForward')} · ${new Date(row.createdAt).toLocaleString()}`,
            value: 'walk:' + row.id,
          })),
      );
    }
    this.menu(
      this.text(kind),
      options,
      async (value) => {
        if (value === 'back') return this.project(id);
        if (value.startsWith('walk:')) {
          const run = await this.call('run.get', { id, runId: value.slice(5) });
          return this.walkForwardReport(id, run, () => this.history(id, kind, offset));
        }
        return this.history(
          id,
          kind,
          value === 'next' ? result.nextOffset : Math.max(0, offset - 15),
        );
      },
      JSON.stringify(result.items, null, 2),
      () => this.project(id),
    );
  }
  async evidence(id: string, evidenceId: string, offset = 0) {
    const page = await this.call('research.read', { id, evidenceId, offset, maxChars: 4000 });
    const options: TuiOption[] = [{ label: this.text('back'), value: 'back' }];
    if (offset) options.push({ label: this.text('previous'), value: 'previous' });
    if (page.nextOffset !== null) options.push({ label: this.text('next'), value: 'next' });
    const detail = [
      this.text('researchHint'),
      `${this.text('retrieved')}: ${page.retrievedAt}`,
      `${this.text('published')}: ${page.publishedAtReported || this.text('unknown')}`,
      page.url || '',
      page.kind === 'article' && !page.archiveCompleteDocument ? this.text('partial') : '',
      ...(page.results || []).map(
        (row: any) =>
          `${row.title}\n${row.url}\n${row.publishedAtReported || this.text('unknown')}\n${row.snippet}`,
      ),
      page.content || '',
    ].join('\n\n');
    return this.menu(
      stripAnsi(String(page.title || page.query)),
      options,
      (value) =>
        value === 'back'
          ? this.history(id, 'research')
          : this.evidence(
              id,
              evidenceId,
              value === 'next' ? page.nextOffset : Math.max(0, offset - 4000),
            ),
      stripAnsi(detail),
      () => this.history(id, 'research'),
    );
  }
}
module.exports = { QuantBrowser };
