/* SPDX-License-Identifier: GPL-3.0-or-later */
import { hasPanelKey, panelGetter, panelText, t as i18nT } from './i18n';
import { walletStatus } from './wallet-panel';
import { closeIconSvg } from './wizard-dialog';

type Status = {
  limit: number | null;
  revision: number;
  wallets: number;
  exchange: number;
  total: number;
  remaining: number | null;
  usdLimit: string | null;
  usd: {
    knownTotal: string;
    wallets: string;
    exchange: string;
    unpriced: number;
    remaining: string | null;
  };
};
type Venue = 'wallet' | 'coinbase';
type Operation = {
  id: string;
  venue: Venue;
  name: string | null;
  network: string | null;
  valuation: 'priced' | 'unpriced' | 'excluded';
  usd: string | null;
  entries: {
    id: string;
    kind: string | null;
    status: string;
    reference: string | null;
    valuedAt: number | null;
    valuationIssue: 'missingEvidence' | 'unsupportedNetwork' | 'nonUsdOrder' | null;
    canReconcile: boolean;
  }[];
};
type OperationPage = {
  items: Operation[];
  offset: number;
  next: number | null;
  total: number;
  snapshot: Status;
};

export function openTradingRisk(
  language: string,
  request: (action: string, input?: Record<string, unknown>) => Promise<unknown>,
) {
  const lang = language.startsWith('en') ? 'en' : language.startsWith('de') ? 'de' : 'zh';
  const t = panelGetter('quantRisk', language);
  const dialog = document.createElement('dialog');
  dialog.className = 'quant-dialog le-dialog quant-risk-dialog';
  dialog.setAttribute('aria-label', t('title'));
  const countHeading =
    lang === 'en'
      ? 'Open operations quota'
      : lang === 'de'
        ? 'Offene Vorgänge'
        : i18nT('core.quantrisk.590085ba');
  const usdHeading =
    lang === 'en'
      ? 'USD exposure quota'
      : lang === 'de'
        ? 'USD-Volumenlimit'
        : i18nT('core.quantrisk.e0b1b826');
  dialog.innerHTML = `<header class="le-head"><h2>${t('title')}</h2><button type="button" class="quant-close-btn" data-risk-close aria-label="${t('close')}">${closeIconSvg}</button></header>
    <div class="quant-risk-group">
      <div class="quant-risk-group-head"><span>${countHeading}</span><output data-risk-bar-label="count">—</output></div>
      <div class="quant-risk-bar" data-risk-bar="count" data-level="ok"><span style="width:0%"></span></div>
      <div class="quant-risk-usage">${(['total', 'wallets', 'exchange', 'remaining'] as const)
        .map(
          (key) =>
            `<div class="le-command"><span>${t(key)}</span><output data-risk-value="${key}">—</output></div>`,
        )
        .join('')}</div>
    </div>
    <div class="quant-risk-group">
      <div class="quant-risk-group-head"><span>${usdHeading}</span><output data-risk-bar-label="usd">—</output></div>
      <div class="quant-risk-bar" data-risk-bar="usd" data-level="ok"><span style="width:0%"></span></div>
      <div class="quant-risk-usage" aria-label="USD">${(
        ['knownTotal', 'wallets', 'exchange', 'remaining'] as const
      )
        .map(
          (key) =>
            `<div class="le-command"><span>${key === 'knownTotal' ? t('usdKnown') : key === 'remaining' ? t('usdRemaining') : t(key)}</span><output data-risk-usd="${key}">—</output></div>`,
        )
        .join('')}</div>
    </div>
    <p data-risk-unpriced class="le-subtle" hidden></p>
    <form><div class="le-fields"><label>${t('limit')}<input type="number" name="limit" min="1" max="8000" step="1" aria-describedby="quant-risk-hint"></label>
      <label>${t('usdLimit')}<input name="usdLimit" inputmode="decimal" maxlength="25" aria-describedby="quant-risk-usd-hint"></label></div>
      <p class="le-subtle" id="quant-risk-hint">${t('hint')}</p>
      <p class="le-subtle" id="quant-risk-usd-hint">${t('usdHint')}</p><p data-risk-error role="alert" hidden></p>
      <div class="le-toolbar"><button class="quant-primary" type="submit" disabled>${t('save')}</button><button type="button" data-risk-refresh>${t('refresh')}</button></div>
    </form>
    <details class="quant-risk-operations">
      <summary>${t('openOperations')} <output data-risk-operation-count>—</output></summary>
      <fieldset data-risk-operation-controls>
        <div class="le-toolbar quant-risk-filters">
          <select data-risk-venue aria-label="${t('allVenues')}"><option value="all">${t('allVenues')}</option><option value="wallet">${t('wallets')}</option><option value="coinbase">${t('exchange')}</option></select>
          <button type="button" data-risk-unpriced-only aria-pressed="false">${t('unpricedOnly')}</button>
        </div>
        <div data-risk-rows></div>
        <div class="le-toolbar"><button type="button" data-risk-prev disabled>${t('previous')}</button><output data-risk-page></output><button type="button" data-risk-next disabled>${t('next')}</button></div>
      </fieldset>
      <p class="le-subtle" data-risk-operation-note role="status" hidden></p>
    </details>`;
  const form = dialog.querySelector('form')!;
  const field = form.elements.namedItem('limit') as HTMLInputElement;
  const usdField = form.elements.namedItem('usdLimit') as HTMLInputElement;
  const save = form.querySelector<HTMLButtonElement>('[type=submit]')!;
  const refresh = form.querySelector<HTMLButtonElement>('[data-risk-refresh]')!;
  const error = form.querySelector<HTMLElement>('[data-risk-error]')!;
  const unpriced = dialog.querySelector<HTMLElement>('[data-risk-unpriced]')!;
  const operations = dialog.querySelector<HTMLDetailsElement>('.quant-risk-operations')!;
  const controls = operations.querySelector('fieldset')!;
  const venue = controls.querySelector<HTMLSelectElement>('[data-risk-venue]')!;
  const onlyUnpriced = controls.querySelector<HTMLButtonElement>('[data-risk-unpriced-only]')!;
  const rows = controls.querySelector<HTMLElement>('[data-risk-rows]')!;
  const previous = controls.querySelector<HTMLButtonElement>('[data-risk-prev]')!;
  const next = controls.querySelector<HTMLButtonElement>('[data-risk-next]')!;
  const note = operations.querySelector<HTMLElement>('[data-risk-operation-note]')!;
  let offset = 0;
  let nextOffset: number | null = null;
  let revision: number | undefined;
  let busy = false;

  function label(value: string, venue?: Venue) {
    return venue === 'coinbase' && hasPanelKey('quantExchange', value, language)
      ? panelText('quantExchange', value, language)
      : walletStatus(language, value);
  }

  function updateQuotaBar(kind: 'count' | 'usd', used: number, cap: number | null, text: string) {
    const bar = dialog.querySelector<HTMLElement>(`[data-risk-bar="${kind}"]`);
    const out = dialog.querySelector<HTMLElement>(`[data-risk-bar-label="${kind}"]`);
    if (out) out.textContent = text;
    if (!bar) return;
    const pct = cap && cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
    bar.dataset.level = cap === null ? 'ok' : pct >= 95 ? 'full' : pct >= 75 ? 'warn' : 'ok';
    const fill = bar.querySelector<HTMLElement>('span');
    if (fill) fill.style.width = `${pct}%`;
  }

  function displayUsage(status: Status) {
    for (const key of ['total', 'wallets', 'exchange', 'remaining'] as const)
      dialog.querySelector(`[data-risk-value="${key}"]`)!.textContent =
        status[key] === null ? t('unlimited') : String(status[key]);
    for (const key of ['knownTotal', 'wallets', 'exchange', 'remaining'] as const) {
      const value = status.usd[key];
      dialog.querySelector(`[data-risk-usd="${key}"]`)!.textContent =
        value === null
          ? status.usdLimit === null
            ? t('unlimited')
            : t('usdUnknown')
          : `$${value}`;
    }
    updateQuotaBar(
      'count',
      status.total,
      status.limit,
      status.limit === null
        ? `${status.total} / ${t('unlimited')}`
        : `${status.total} / ${status.limit}`,
    );
    const usdUsed = Number(status.usd.knownTotal);
    const usdCap = status.usdLimit === null ? null : Number(status.usdLimit);
    updateQuotaBar(
      'usd',
      Number.isFinite(usdUsed) ? usdUsed : 0,
      usdCap !== null && Number.isFinite(usdCap) ? usdCap : null,
      status.usdLimit === null
        ? `$${status.usd.knownTotal} / ${t('unlimited')}`
        : `$${status.usd.knownTotal} / $${status.usdLimit}`,
    );
    unpriced.hidden = status.usd.unpriced === 0;
    unpriced.textContent = `${t('usdUnpriced')} · ${status.usd.unpriced}`;
    operations.querySelector('[data-risk-operation-count]')!.textContent = String(status.total);
  }

  function renderOperation(row: Operation) {
    const group = document.createElement('article');
    group.className = 'quant-risk-operation';
    const heading = document.createElement('header');
    const name = document.createElement('strong');
    name.textContent = [
      row.name || (row.venue === 'wallet' ? t('wallets') : t('exchange')),
      row.network,
    ]
      .filter(Boolean)
      .join(' · ');
    const amount = document.createElement('span');
    amount.textContent =
      row.usd === null
        ? row.valuation === 'excluded'
          ? t('excluded')
          : t('usdUnknown')
        : `$${row.usd}`;
    heading.append(name, amount);
    group.append(heading);
    for (const entry of row.entries) {
      const line = document.createElement('div');
      const terms = document.createElement('span');
      terms.textContent = [
        entry.kind && label(entry.kind, row.venue),
        label(entry.status, row.venue),
        entry.valuationIssue && t(entry.valuationIssue),
      ]
        .filter(Boolean)
        .join(' · ');
      if (entry.valuedAt) terms.title = new Date(entry.valuedAt).toLocaleString(language);
      const reference = document.createElement('code');
      reference.textContent = entry.reference || entry.id;
      line.append(terms, reference);
      if (entry.canReconcile) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = t('reconcile');
        button.dataset.riskReconcile = entry.id;
        button.onclick = () => void loadOperations(offset, { venue: row.venue, id: entry.id });
        line.append(button);
      }
      group.append(line);
    }
    return group;
  }

  async function loadOperations(start = 0, reconcile?: { venue: Venue; id: string }) {
    if (controls.disabled || !operations.open) return;
    controls.disabled = true;
    let message = '';
    try {
      if (reconcile) {
        const result = (await request('risk.reconcile', reconcile)) as {
          closed: boolean;
          error: string | null;
        };
        message = result.error
          ? label(result.error, reconcile.venue)
          : result.closed
            ? t('released')
            : t('stillOpen');
      }
      const page = (await request('risk.operations', {
        venue: venue.value,
        unpriced: onlyUnpriced.getAttribute('aria-pressed') === 'true',
        offset: start,
      })) as OperationPage;
      displayUsage(page.snapshot);
      offset = page.offset;
      nextOffset = page.next;
      previous.disabled = !offset;
      next.disabled = nextOffset === null;
      controls.querySelector('[data-risk-page]')!.textContent = page.total
        ? `${offset + 1}–${offset + page.items.length} / ${page.total}`
        : '0';
      rows.replaceChildren(...page.items.map(renderOperation));
      if (!page.items.length) rows.textContent = t('noOperations');
    } catch (failure) {
      const messageText = failure instanceof Error ? failure.message : String(failure);
      const code = messageText.match(/\b(?:TRADING_RISK|EXCHANGE|WALLET)_[A-Z_]+\b/)?.[0];
      message = code ? label(code, reconcile?.venue) : messageText;
    } finally {
      controls.disabled = false;
      note.textContent = message;
      note.hidden = !message;
    }
  }

  async function run(action: string, input?: Record<string, unknown>) {
    if (busy) return;
    busy = true;
    field.disabled = usdField.disabled = save.disabled = refresh.disabled = true;
    error.hidden = true;
    try {
      const status = (await request(action, input)) as Status;
      revision = status.revision;
      field.value = status.limit === null ? '' : String(status.limit);
      usdField.value = status.usdLimit ?? '';
      displayUsage(status);
      await loadOperations(offset);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : String(failure);
      const code = message.match(/\bTRADING_RISK_[A-Z_]+\b/)?.[0];
      error.textContent = code ? walletStatus(language, code) : message;
      error.hidden = false;
    } finally {
      busy = false;
      refresh.disabled = false;
      field.disabled = usdField.disabled = save.disabled = revision === undefined;
    }
  }

  refresh.onclick = () => void run('risk.status');
  operations.ontoggle = () => {
    if (operations.open) void loadOperations(0);
  };
  venue.onchange = () => void loadOperations(0);
  onlyUnpriced.onclick = () => {
    onlyUnpriced.setAttribute(
      'aria-pressed',
      String(onlyUnpriced.getAttribute('aria-pressed') !== 'true'),
    );
    void loadOperations(0);
  };
  previous.onclick = () => void loadOperations(Math.max(0, offset - 20));
  next.onclick = () => {
    if (nextOffset !== null) void loadOperations(nextOffset);
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (revision !== undefined)
      void run('risk.configure', {
        limit: field.value ? field.valueAsNumber : null,
        usdLimit: usdField.value.trim() || null,
        revision,
      });
  };
  dialog.querySelector<HTMLButtonElement>('[data-risk-close]')!.onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
  void run('risk.status');
}
