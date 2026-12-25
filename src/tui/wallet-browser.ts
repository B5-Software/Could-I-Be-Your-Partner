/* SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';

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
  text(key: string): string;
  status(value: string): string;
  open(...args: any[]): any;
  notify(text: string): any;
  app: { onCopy(uri: string): any };
}

class TuiWalletBrowser {
  declare w: WalletBrowserLike;
  constructor(wallet: WalletBrowserLike) {
    this.w = wallet;
  }
  async open(): Promise<any> {
    const state = await this.w.call('browser.status');
    const t = (k: string) => this.w.text(k);
    const active = state.state === 'listening';
    const retryStop = !active && state.error === 'WALLET_BROWSER_PERSIST';
    const options: TuiOption[] = [
      { label: t('wbBack'), value: 'back' },
      { label: t('wbRefresh'), value: 'refresh' },
      ...(active || state.enabled || retryStop
        ? [{ label: t(retryStop ? 'wbRetryStop' : 'wbStop'), value: 'stop' }]
        : []),
      ...(!active && !retryStop ? [{ label: t('wbStart'), value: 'start' }] : []),
      ...(active ? [{ label: t('wbPair'), value: 'pair' }] : []),
      ...state.pending.map((p: any) => ({
        label: t('wbReview') + ' · ' + p.name,
        value: 'pending:' + p.id,
      })),
      ...state.clients.map((c: any) => ({
        label: c.name + (c.revoked ? ' · ' + t('wbRevoked') : ''),
        value: 'client:' + c.id,
      })),
    ];
    return this.w.menu(
      t('wbTitle'),
      options,
      async (value) => {
        if (value === 'back') return this.w.open();
        if (value === 'refresh') return this.open();
        if (value === 'pair') return this.offer(await this.w.call('browser.pair'));
        if (value === 'start' || value === 'stop') {
          await this.w.call('browser.' + value);
          return this.open();
        }
        if (value.startsWith('pending:')) {
          const p = state.pending.find((p: any) => p.id === value.slice(8));
          const frozen = { id: p.id, digest: p.digest };
          return this.w.menu(
            t('wbReview'),
            [
              { label: t('wbReject'), value: false },
              { label: t('wbConfirm'), value: true },
            ],
            async (allow) => {
              await this.w.call(
                allow ? 'browser.confirm' : 'browser.deny',
                allow ? { ...frozen, confirmed: true } : { id: p.id },
              );
              return this.open();
            },
            this.identity(p) + '\n\n' + t('wbReviewHint'),
            () => this.open(),
          );
        }
        const c = state.clients.find((c: any) => c.id === value.slice(7));
        return this.w.menu(
          c.name,
          [
            { label: t('wbBack'), value: false },
            ...(!c.revoked || c.revocationPending
              ? [{ label: t(c.revocationPending ? 'wbRetryRevoke' : 'wbRevoke'), value: true }]
              : []),
          ],
          async (revoke) => {
            if (revoke) await this.w.call('browser.revoke', { id: c.id, revision: c.revision });
            return this.open();
          },
          this.identity(c),
          () => this.open(),
        );
      },
      t(active ? 'wbRunning' : 'wbStopped') +
        '\n' +
        t('wbEnable') +
        '\n' +
        t('wbHint') +
        (state.fingerprint ? '\n' + t('wbFingerprint') + ': ' + state.fingerprint : '') +
        (state.error ? '\n' + this.w.status(state.error) : ''),
      () => this.w.open(),
    );
  }
  identity(item: any): string {
    return [
      item.name,
      this.w.text('wbOrigin') + ': ' + item.origin,
      this.w.text('wbFingerprint') + ': ' + item.fingerprint,
    ].join('\n');
  }
  offer(offer: any): any {
    const t = (k: string) => this.w.text(k);
    const hint =
      t('wbPairHint') +
      '\n' +
      t('wbExpires') +
      ' ' +
      new Date(offer.expiresAt).toLocaleTimeString();
    this.w.menu(
      t('wbAddress'),
      [
        { label: t('wbCopy'), value: 'copy' },
        { label: t('wbRefresh'), value: 'refresh' },
      ],
      async (action) => {
        if (action !== 'copy' || offer.expiresAt <= Date.now()) return this.open();
        try {
          await this.w.app.onCopy(offer.uri);
          this.w.notify(t('wbCopied'));
          return this.open();
        } catch {
          this.w.menu(
            t('wbClipboard'),
            [{ label: t('wbBack'), value: null }],
            () => this.open(),
            hint + '\n\n' + offer.uri,
            () => this.open(),
          );
        }
      },
      hint,
      () => this.open(),
    );
  }
}
module.exports = { TuiWalletBrowser };
