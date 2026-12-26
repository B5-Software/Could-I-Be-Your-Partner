/* SPDX-License-Identifier: GPL-3.0-or-later; Copyright (c) 2026 B5-Software */
'use strict';
(function () {
  const api = window.crashReportAPI;
  const el = (id) => document.getElementById(id);
  const status = (text, error = false) => {
    const node = el('cr-status');
    node.removeAttribute('data-i18n');
    node.textContent = text;
    node.dataset.error = String(error);
  };
  const time = (value) => {
    const date = new Date(value);
    return value && Number.isFinite(date.getTime()) ? date.toLocaleString() : t('js.crashreport.f1b46a8c');
  };
  const size = (value) => Number.isFinite(value) ? value < 1024 ? value + ' B' : value < 1048576 ? (value / 1024).toFixed(1) + ' KB' : (value / 1048576).toFixed(1) + ' MB' : t('js.crashreport.f1b46a8c');
  const text = (tag, value, className) => {
    const node = document.createElement(tag);
    node.textContent = value == null ? '' : String(value);
    if (className) node.className = className;
    return node;
  };
  const sourceName = (value) => ({ uncaughtException: t('js.crashreport.55ef3469'), unhandledRejection: t('js.crashreport.b74d8166'), 'render-process-gone': t('js.crashreport.3ea146f6'), 'child-process-gone': t('js.crashreport.dfef62e6') })[value] || value || t('js.crashreport.258b7393');
  function render(info) {
    const records = Array.isArray(info.records) ? info.records.slice().reverse() : [];
    const dumps = Array.isArray(info.dumps) ? info.dumps : [];
    const latest = records[0];
    const meta = info.meta || {};
    el('cr-description').removeAttribute('data-i18n');
    el('cr-description').textContent = t('js.crashreport.4c9d04e5');
    el('cr-cause').removeAttribute('data-i18n');
    el('cr-cause').textContent = latest?.message || t('js.crashreport.54804c65');
    el('cr-source').textContent = latest ? sourceName(latest.source) : t('js.crashreport.b4eb5caa');
    el('cr-when').textContent = latest?.ts ? time(latest.ts) : t('js.crashreport.a6d3331a') + time(info.detectedAt);
    el('cr-sessions').textContent = (info.crashedSessionCount || 0) + t('js.crashreport.6ee50f2d');
    el('cr-version').textContent = meta.version || t('js.crashreport.f1b46a8c');
    el('cr-record-count').textContent = String(records.length);
    el('cr-dump-count').textContent = dumps.length + t('js.crashreport.0a34344b');
    el('cr-records').replaceChildren();
    for (const record of records) {
      const article = text('article', '', 'cr-record');
      article.append(text('div', sourceName(record.source) + ' · ' + time(record.ts), 'cr-record-header'), text('p', record.message, 'cr-record-message'));
      if (record.stack) article.append(text('pre', record.stack));
      el('cr-records').append(article);
    }
    if (!records.length) el('cr-records').append(text('p', t('js.crashreport.45b53143'), 'cr-empty'));
    const memory = info.currentMemory || {};
    el('cr-overview').replaceChildren();
    for (const [label, value] of [
      [t('js.crashreport.4562024d'), (meta.name || 'CIBYP') + ' ' + (meta.version || '')],
      [t('v3.ui.f427fcbd'), 'Electron ' + (meta.electron || '—') + ' / Chromium ' + (meta.chrome || '—') + ' / Node ' + (meta.node || '—')],
      [t('js.crashreport.7c30099b'), (meta.platform || '—') + ' ' + (meta.arch || '')],
      [t('js.crashreport.f21fc258'), time(info.previousCleanExit)],
      [t('js.crashreport.e5c6db05'), 'RSS ' + size(memory.rss) + ' · Heap ' + size(memory.heapUsed) + ' / ' + size(memory.heapTotal)],
      [t('js.crashreport.01516b6c'), info.logPath || t('js.crashreport.f1b46a8c')],
    ]) el('cr-overview').append(text('dt', label), text('dd', value));
    el('cr-dumps').replaceChildren();
    for (const dump of dumps) {
      const row = text('div', '', 'cr-dump');
      row.append(text('span', dump.name, 'name'), text('span', size(dump.size), 'cr-muted'), text('span', time(dump.mtimeMs), 'cr-muted'));
      el('cr-dumps').append(row);
    }
    if (!dumps.length) el('cr-dumps').append(text('p', t('js.crashreport.ce9b3e65'), 'cr-empty'));
    el('cr-log').textContent = info.logTail || t('js.crashreport.9cc464e5');
    document.querySelector('main').setAttribute('aria-busy', 'false');
    status(t('js.crashreport.aadc3850'));
  }
  function action(id, work, pending, complete) {
    el(id).addEventListener('click', async () => {
      const button = el(id);
      button.disabled = true;
      status(pending);
      try {
        const result = await work();
        if (result?.canceled) status(t('panel.walletStatus.WALLET_OPERATION_CANCELLED'));
        else if (result?.ok === false) throw new Error(result.error || t('v3.bridge.223fb3c8'));
        else status(typeof complete === 'function' ? complete(result) : complete);
      } catch (error) { status(pending.replace(/…$/, '') + t('js.crashreport.8703d7ba') + error.message, true); }
      finally { button.disabled = false; }
    });
  }
  if (!api) { status(t('js.crashreport.6489d52e'), true); return; }
  for (const id of ['cr-close', 'cr-continue']) action(id, () => api.close(), t('js.crashreport.de4bda43'), '');
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.preventDefault(); api.close(); } });
  action('cr-copy', () => api.copyReport(), t('js.crashreport.2ce152d0'), t('js.crashreport.d4587c49'));
  action('cr-export', () => api.exportBundle(), t('js.crashreport.239ce09d'), (result) => t('js.crashreport.b5ca83d2') + result.path);
  action('cr-open-logs', () => api.openLogsDir(), t('js.crashreport.93bce577'), t('js.crashreport.c803c8ed'));
  action('cr-open-dir', () => api.openDumpsDir(), t('js.crashreport.5a66313e'), t('js.crashreport.4bf50969'));
  action('cr-heap', () => api.heapSnapshot(), t('js.crashreport.9bee163a'), (result) => t('js.crashreport.f4025e40') + size(result.size) + '）：' + result.path);
  action('cr-dismiss', () => api.dismiss(), t('js.crashreport.0f4d0558'), t('js.crashreport.46eac8de'));
  api.getInfo().then(render).catch((error) => {
    el('cr-heading').removeAttribute('data-i18n');
    el('cr-heading').textContent = t('js.crashreport.06157f6a');
    el('cr-description').removeAttribute('data-i18n');
    el('cr-description').textContent = t('js.crashreport.4df4d14f');
    document.querySelector('main').setAttribute('aria-busy', 'false');
    status(t('js.crashreport.97b11651') + error.message, true);
  });
  const updateContrast = () => {
    const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    if (/^#[0-9a-f]{6}$/i.test(accent)) {
      const rgb = [1, 3, 5].map((offset) => parseInt(accent.slice(offset, offset + 2), 16) / 255).map((channel) => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4);
      const luminance = .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2];
      document.body.style.setProperty('--cr-accent-text', luminance > .179 ? '#101828' : '#ffffff');
    }
  };
  new MutationObserver(updateContrast).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] });
  updateContrast();
})();
