/* SPDX-License-Identifier: GPL-3.0-or-later */
import { nativeVenueLabel, nativeSourceLanguage, nativeVenueOptions } from './quant-native-venue';
import labels from '../../shared/quant-event-labels.json';
import { openNativePaper } from './quant-native-paper';
import { closeIconSvg } from './wizard-dialog';
import type { NativeStrategyVersion } from '../../shared/quant-strategy-types';
type Options = {
  id: string;
  language: () => string;
  request: (action: string, input?: Record<string, unknown>) => Promise<unknown>;
  subscribe: (listener: (event: Record<string, unknown>) => void) => unknown;
};
type Key = keyof typeof labels.zh;
type Page<T> = { items: T[]; total: number | null; next: number | null };
type Recording = {
  recordingId: string;
  name: string;
  product: string;
  venue?: string;
  status: string;
  events: number;
  endedMonoNs?: string;
  sha256: string | null;
  error: string | null;
};
type ValidationStage = {
  revision: number;
  tradeContribution: string;
  quoteCurrency: string;
  fees: string;
  counts: { executions: number };
  journalSha256: string;
};
type ValidationFold = {
  fold: number;
  training: { startMs: number; endMs: number };
  test: { startMs: number; endMs: number };
  ranking: ValidationStage[];
  result: ValidationStage;
};
type Replay = {
  replayId: string;
  name: string;
  status: string;
  processed: number;
  eventErrors: number;
  error: string | null;
  planHash: string;
  configuration: { revision: number; recordingId: string; events: number };
  validationProgress?: {
    completed: number;
    total: number;
    phase?: 'training' | 'test';
    fold?: number;
    revision?: number;
  };
  validation?: { folds: ValidationFold[] };
  result?: {
    counts: Record<string, number>;
    run: { stats: { fees: string }; reason: string };
    tradeContribution: string | null;
    quoteCurrency: string;
    journalSha256: string;
  };
};
type History = {
  created_at_ns?: string;
  recorded_at_ns?: string;
  at_ns?: string;
  side?: string;
  fees?: string;
  status?: string;
  ordinal?: number;
  request?: { side: string; price: string; quantity: string };
  fill?: { price: string; quantity: string };
  intents?: { side: string; price: string; quantity: string }[];
};
const esc = (v: unknown) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
export function openEventData(options: Options): void {
  const t = (key: Key) =>
    labels[
      options.language().startsWith('de') ? 'de' : options.language().startsWith('en') ? 'en' : 'zh'
    ][key];
  const b = (key: Key, action: string) =>
    '<button type="button" class="' +
    (action === 'run' ? 'quant-primary' : '') +
    '" data-qe="' +
    action +
    '">' +
    esc(t(key)) +
    '</button>';
  const dialog = document.createElement('dialog');
  dialog.className = 'quant-dialog quant-event-dialog';
  dialog.innerHTML =
    '<header><div><h2>' +
    esc(t('qeTitle')) +
    '</h2><p>' +
    esc(t('qeHint')) +
    '</p></div><button type="button" class="quant-close-btn" data-qe="close" aria-label="' +
    esc(t('qeClose')) +
    '">' +
    closeIconSvg +
    '</button></header><p role="alert" data-qe-error hidden></p><div class="qe-toolbar">' +
    b('qeAccount', 'account') +
    b('qeRefresh', 'refresh') +
    '</div><div class="qe-columns"><section class="qw-section-card"><h3>' +
    esc(t('qeRecordings')) +
    '</h3><form data-qe-form><label>' +
    esc(t('qeName')) +
    '<input name="name" maxlength="80"></label><label>' +
    esc(nativeSourceLanguage(options.language()).sourceVenue) +
    '<select name="venue">' +
    nativeVenueOptions() +
    '</select></label><label>' +
    esc(t('qeProduct')) +
    '<select name="product">' +
    ['ETH-USD', 'BTC-USD', 'SOL-USD'].map((p) => '<option>' + p + '</option>').join('') +
    '</select></label><button type="submit" class="quant-primary">' +
    esc(t('qeRecord')) +
    '</button></form><div data-qe-recordings></div><div class="qe-pager">' +
    b('qePrevious', 'record-prev') +
    b('qeNext', 'record-next') +
    '</div></section><section class="qw-section-card"><h3>' +
    esc(t('qeReplays')) +
    '</h3><p data-qe-selected>' +
    esc(t('qeSelect')) +
    '</p><label>' +
    esc(t('qeStrategy')) +
    '<select data-qe-strategy></select></label><label>' +
    esc(t('qeRevision')) +
    '<input type="number" data-qe-revision min="1" step="1" value="1"></label><p class="quant-hint">' +
    esc(t('qeInitial')) +
    '</p>' +
    b('qeReplay', 'run') +
    `<details><summary>${esc(t('qeValidation'))}</summary><p class="quant-hint">${esc(t('qeValidationHint'))}</p><p data-qe-duration></p>
      <div class="qe-validation-fields"><label>${esc(t('qeRevisions'))}<input data-qe-revisions value="1, 2" maxlength="24" required></label>
      <label>${esc(t('qeStartMs'))}<input type="number" data-qe-start min="0" value="0" required></label>
      <label>${esc(t('qeTrainMs'))}<input type="number" data-qe-train min="500" value="60000" required></label>
      <label>${esc(t('qeTestMs'))}<input type="number" data-qe-test min="500" value="30000" required></label>
      <label>${esc(t('qeFolds'))}<input type="number" data-qe-folds min="1" max="4" value="2" required></label></div>${b('qeValidation', 'validate')}</details>` +
    '<div data-qe-replays></div><div class="qe-pager">' +
    b('qePrevious', 'replay-prev') +
    b('qeNext', 'replay-next') +
    '</div></section></div><p class="quant-hint">' +
    esc(t('qeModel')) +
    '</p><section data-qe-result></section><section><h3>' +
    esc(t('qeHistory')) +
    '</h3><p data-qe-history-context hidden></p><select data-qe-kind>' +
    (['executions', 'orders', 'decisions'] as const)
      .map(
        (kind, i) =>
          '<option value="' +
          kind +
          '">' +
          esc(t((['qeExecutions', 'qeOrders', 'qeDecisions'] as const)[i]!)) +
          '</option>',
      )
      .join('') +
    '</select><div data-qe-history></div><div class="qe-pager">' +
    b('qePrevious', 'history-prev') +
    b('qeNext', 'history-next') +
    '</div></section>';
  document.body.append(dialog);
  dialog.showModal();
  const el = <T extends HTMLElement = HTMLElement>(q: string) => dialog.querySelector<T>(q)!;
  const call = <T>(action: string, input: Record<string, unknown> = {}) =>
    options.request(action, { ...input, id: options.id }) as Promise<T>;
  const state = (v: string) =>
    t(
      (
        {
          recording: 'qeRecording',
          complete: 'qeComplete',
          running: 'qeRunning',
          failed: 'qeFailed',
          interrupted: 'qeInterrupted',
          cancelled: 'qeCancelled',
        } as Record<string, Key>
      )[v] || 'qeFailed',
    );
  const orderState = (value: string) => {
    const key = (
      {
        cancelled: 'qeCancelled',
        filled: 'qeFilled',
        open: 'qeOpen',
        partially_filled: 'qePartial',
        partiallyfilled: 'qePartial',
      } as Record<string, Key>
    )[value];
    return key ? t(key) : value;
  };
  let closed = false,
    busy = false,
    refreshing = false,
    recordOffset = 0,
    replayOffset = 0,
    historyOffset = 0,
    recordNext: number | null = null,
    replayNext: number | null = null,
    historyNext: number | null = null,
    selectedRecord = '',
    selectedReplay = '',
    historyFold: number | undefined,
    trainingRevision: number | undefined,
    historyReady = false,
    recordOp = crypto.randomUUID(),
    replayOp = crypto.randomUUID(),
    validationOp = crypto.randomUUID();
  let records: Recording[] = [],
    replays: Replay[] = [],
    versions: NativeStrategyVersion[] = [];
  const error = (e: unknown) => {
    el('[data-qe-error]').hidden = false;
    el('[data-qe-error]').textContent = e instanceof Error ? e.message : String(e);
  };
  const foldName = (index: number) => t('qeFold').replace('{n}', String(index));
  const validationReport = (folds: ValidationFold[]) =>
    folds
      .map((fold) => {
        const stage = (value: ValidationStage, training: boolean) =>
          `<tr><td>v${value.revision}</td><td>${esc(value.tradeContribution)} ${esc(value.quoteCurrency)}</td><td>${esc(value.fees)}</td><td>${value.counts.executions}</td><td><button type="button" data-qe-stage="${fold.fold}" ${training ? `data-qe-training="${value.revision}"` : ''} title="${esc(value.journalSha256)}">${esc(t('qeView'))}</button></td></tr>`;
        const headings = `<thead><tr>${(['qeRevision', 'qeContribution', 'qeFees', 'qeExecutions', 'qeHistory'] as const).map((key) => `<th scope="col">${esc(t(key))}</th>`).join('')}</tr></thead>`;
        return `<section class="qe-validation-result"><h4>${esc(foldName(fold.fold))}</h4><div>${esc(t('qeTest'))} · ${fold.test.startMs}–${fold.test.endMs} ms</div><table>${headings}<tbody>${stage(fold.result, false)}</tbody></table><details data-qe-ranking="${fold.fold}"><summary>${esc(t('qeTraining'))} · ${fold.training.startMs}–${fold.training.endMs} ms</summary><table>${headings}<tbody>${fold.ranking.map((row) => stage(row, true)).join('')}</tbody></table></details></section>`;
      })
      .join('');
  const history = async () => {
    if (!selectedReplay || !historyReady) return;
    const kind = el<HTMLSelectElement>('[data-qe-kind]').value;
    const requestedReplay = selectedReplay,
      requestedOffset = historyOffset,
      requestedFold = historyFold,
      requestedTraining = trainingRevision;
    const page = await call<Page<History>>('replay.history', {
      replayId: selectedReplay,
      kind,
      fold: historyFold,
      trainingRevision,
      offset: historyOffset,
      limit: 20,
    });
    if (
      closed ||
      requestedReplay !== selectedReplay ||
      requestedOffset !== historyOffset ||
      requestedFold !== historyFold ||
      requestedTraining !== trainingRevision ||
      kind !== el<HTMLSelectElement>('[data-qe-kind]').value
    )
      return;
    historyNext = page.next;
    const context = el('[data-qe-history-context]');
    context.hidden = historyFold === undefined;
    context.textContent =
      historyFold === undefined
        ? ''
        : `${foldName(historyFold)} · ${trainingRevision ? `${t('qeTraining')} v${trainingRevision}` : t('qeTest')}`;
    el('[data-qe-history]').innerHTML =
      '<table><thead><tr><th>' +
      esc(t('qeTime')) +
      '</th><th>' +
      esc(t('qeDetails')) +
      '</th><th>' +
      esc(t('qeFees')) +
      '</th></tr></thead><tbody>' +
      page.items
        .map((row) => {
          const time = row.recorded_at_ns || row.created_at_ns || row.at_ns;
          const actions =
            row.intents ||
            (row.request ? [row.request] : row.fill ? [{ ...row.fill, side: row.side || '' }] : []);
          return (
            '<tr><td>' +
            esc(
              time ? new Date(Number(BigInt(time) / 1000000n)).toLocaleString() : '#' + row.ordinal,
            ) +
            '</td><td>' +
            actions
              .map(
                (a) =>
                  '<span class="' +
                  (a.side === 'buy' ? 'quant-positive' : 'quant-negative') +
                  '">' +
                  esc(t(a.side === 'buy' ? 'qeBuy' : 'qeSell')) +
                  '</span> ' +
                  esc(a.quantity) +
                  ' @ ' +
                  esc(a.price),
              )
              .join('<br>') +
            (row.status ? '<small>' + esc(orderState(row.status)) + '</small>' : '') +
            '</td><td>' +
            esc(row.fees || '—') +
            '</td></tr>'
          );
        })
        .join('') +
      '</tbody></table>';
    el<HTMLButtonElement>('[data-qe=history-prev]').disabled = historyOffset === 0;
    el<HTMLButtonElement>('[data-qe=history-next]').disabled = historyNext === null;
  };
  const refresh = async () => {
    if (closed || refreshing) return;
    refreshing = true;
    const viewKey = () => [recordOffset, replayOffset, selectedRecord, selectedReplay].join(':');
    const requestedView = viewKey();
    try {
      const [r, j, v, job] = await Promise.all([
        call<Page<Recording>>('recording.list', { offset: recordOffset }),
        call<Page<Replay>>('replay.list', { offset: replayOffset }),
        call<Page<NativeStrategyVersion>>('native.strategy.list', { limit: 100 }),
        selectedReplay ? call<Replay>('replay.get', { replayId: selectedReplay }) : null,
      ]);
      if (closed || viewKey() !== requestedView) return;
      records = r.items;
      replays = j.items.map((row) => (row.replayId === job?.replayId ? job : row));
      versions = v.items;
      recordNext = r.next;
      replayNext = j.next;
      const selected = records.find((r) => r.recordingId === selectedRecord);
      el('[data-qe-selected]').textContent = selected
        ? selected.name + ' · ' + selected.product
        : t('qeSelect');
      el('[data-qe-duration]').textContent = selected?.endedMonoNs
        ? `${t('qeDurationMs')} · ${Number(BigInt(selected.endedMonoNs) / 1000000n).toLocaleString()}`
        : '';
      el('[data-qe-recordings]').innerHTML =
        records
          .map(
            (r) =>
              '<article class="qe-item" aria-current="' +
              (selectedRecord === r.recordingId) +
              '"><button type="button" data-qe-record="' +
              esc(r.recordingId) +
              '"><strong>' +
              esc(r.name) +
              '</strong><small>' +
              esc(nativeVenueLabel(r.venue) + ' · ' + r.product) +
              ' · <span class="qe-state-pill" data-qe-state="' +
              esc(r.status) +
              '">' +
              esc(state(r.status)) +
              '</span> · ' +
              esc(r.events) +
              ' ' +
              esc(t('qeEvents')) +
              '</small></button>' +
              (r.status === 'recording'
                ? '<button type="button" data-qe-stop="' +
                  esc(r.recordingId) +
                  '">' +
                  esc(t('qeStop')) +
                  '</button>'
                : '') +
              (r.error ? '<small>' + esc(r.error) + '</small>' : '') +
              '</article>',
          )
          .join('') || '<p>' + esc(t('qeEmpty')) + '</p>';
      const previous = el<HTMLSelectElement>('[data-qe-strategy]').value;
      const choices = versions
        .map(
          (v) =>
            '<option value="' +
            v.definition.id +
            '">' +
            esc(v.definition.name) +
            ' · v' +
            v.definition.revision +
            '</option>',
        )
        .join('');
      if (el('[data-qe-strategy]').innerHTML !== choices) {
        el('[data-qe-strategy]').innerHTML = choices;
        if (versions.some((v) => v.definition.id === previous))
          el<HTMLSelectElement>('[data-qe-strategy]').value = previous;
      }
      const chosen = versions.find(
          (v) => v.definition.id === el<HTMLSelectElement>('[data-qe-strategy]').value,
        ),
        revisionInput = el<HTMLInputElement>('[data-qe-revision]');
      if (chosen) {
        revisionInput.max = String(chosen.definition.revision);
        if (revisionInput.dataset.strategy !== chosen.definition.id) {
          revisionInput.dataset.strategy = chosen.definition.id;
          revisionInput.value = String(chosen.definition.revision);
          el<HTMLInputElement>('[data-qe-revisions]').value =
            chosen.definition.revision > 1
              ? `${chosen.definition.revision - 1}, ${chosen.definition.revision}`
              : '';
        }
      }
      el<HTMLButtonElement>('[data-qe=run]').disabled =
        !selected ||
        selected.status !== 'complete' ||
        !versions.length ||
        replays.some((j) => j.status === 'running') ||
        busy;
      el<HTMLButtonElement>('[data-qe=validate]').disabled =
        el<HTMLButtonElement>('[data-qe=run]').disabled ||
        !selected?.endedMonoNs ||
        (chosen?.definition.revision ?? 0) < 2;
      el('[data-qe-replays]').innerHTML =
        replays
          .map(
            (j) =>
              '<article class="qe-item" aria-current="' +
              (selectedReplay === j.replayId) +
              '"><button type="button" data-qe-replay="' +
              esc(j.replayId) +
              '"><strong>' +
              esc(j.name) +
              '</strong><small><span class="qe-state-pill" data-qe-state="' +
              esc(j.status) +
              '">' +
              esc(state(j.status)) +
              '</span> · ' +
              esc(
                j.validationProgress
                  ? `${t('qeValidation')} · ${j.validationProgress.completed}/${j.validationProgress.total}`
                  : `${j.processed} ${t('qeEvents')}`,
              ) +
              '</small></button>' +
              (j.status === 'running'
                ? '<button type="button" data-qe-cancel="' +
                  esc(j.replayId) +
                  '">' +
                  esc(t('qeCancel')) +
                  '</button>'
                : '') +
              '</article>',
          )
          .join('') || '<p>' + esc(t('qeEmpty')) + '</p>';
      el<HTMLButtonElement>('[data-qe=record-prev]').disabled = recordOffset === 0;
      el<HTMLButtonElement>('[data-qe=record-next]').disabled = recordNext === null;
      el<HTMLButtonElement>('[data-qe=replay-prev]').disabled = replayOffset === 0;
      el<HTMLButtonElement>('[data-qe=replay-next]').disabled = replayNext === null;
      if (job) {
        const result = job.result;
        const progress = job.validationProgress;
        const container = el('[data-qe-result]');
        const open = new Set(
          container.dataset.job === job.replayId
            ? [...container.querySelectorAll<HTMLDetailsElement>('[data-qe-ranking][open]')].map(
                (detail) => detail.dataset.qeRanking,
              )
            : [],
        );
        container.dataset.job = job.replayId;
        container.innerHTML =
          '<h3>' +
          esc(job.name) +
          '</h3><p>' +
          esc(state(job.status)) +
          (job.error ? ' · ' + esc(job.error) : '') +
          '</p><label>' +
          esc(t(progress ? 'qeStageProgress' : 'qeEvents')) +
          ' ' +
          esc(progress ? `${progress.completed}/${progress.total}` : job.processed) +
          (job.status === 'running' && progress?.fold && progress.phase
            ? ' · ' +
              esc(
                `${foldName(progress.fold)} · ${t(progress.phase === 'training' ? 'qeTraining' : 'qeTest')} · v${progress.revision}`,
              )
            : '') +
          '<progress value="' +
          esc(progress?.completed ?? job.processed) +
          '" max="' +
          Math.max(1, progress?.total ?? job.configuration.events) +
          '"></progress></label><div class="qe-metrics">' +
          (result
            ? [
                ['qeOrders', result.counts.orders],
                ['qeExecutions', result.counts.executions],
                ['qeDecisions', result.counts.decisions],
                ['qeErrors', job.eventErrors],
                ['qeFees', result.run.stats.fees + ' ' + result.quoteCurrency],
                [
                  'qeContribution',
                  result.tradeContribution === null
                    ? t('qeNoMark')
                    : result.tradeContribution + ' ' + result.quoteCurrency,
                ],
              ]
                .map(
                  ([key, value]) =>
                    '<div><small>' +
                    esc(t(key as Key)) +
                    '</small><strong>' +
                    esc(value) +
                    '</strong></div>',
                )
                .join('')
            : '') +
          '</div><details><summary>' +
          esc(t('qeVerify')) +
          '</summary><p>' +
          esc(t('qePlanHash')) +
          '<code>' +
          esc(job.planHash) +
          '</code></p>' +
          (result
            ? '<p>' +
              esc(
                result.run.reason === 'USER_STARTED'
                  ? t('qeEnded')
                  : result.run.reason === 'FRESH_BOOK_REQUIRED'
                    ? t('qeStale')
                    : result.run.reason,
              ) +
              '</p><p>' +
              esc(t('qeHash')) +
              '<code>' +
              esc(result.journalSha256) +
              '</code></p>'
            : '') +
          '</details>' +
          (job.validation ? validationReport(job.validation.folds) : '');
        for (const detail of container.querySelectorAll<HTMLDetailsElement>('[data-qe-ranking]'))
          detail.open = open.has(detail.dataset.qeRanking);
        historyReady = job.validation ? job.validation.folds.length > 0 : job.status === 'complete';
        if (job.validation && historyFold === undefined)
          historyFold = job.validation.folds[0]?.fold;
        if (historyReady) await history();
        else {
          el('[data-qe-history]').textContent = '';
          el('[data-qe-history-context]').hidden = true;
        }
      }
    } catch (e) {
      error(e);
    } finally {
      refreshing = false;
      if (!closed && viewKey() !== requestedView) void refresh();
    }
  };
  const work = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    busy = true;
    el('[data-qe-error]').hidden = true;
    try {
      await fn();
    } catch (e) {
      error(e);
    } finally {
      busy = false;
      void refresh();
    }
  };
  dialog.addEventListener('submit', (event) => {
    event.preventDefault();
    void work(async () => {
      const form = el<HTMLFormElement>('[data-qe-form]'),
        data = new FormData(form);
      const result = await call<Recording>('recording.start', {
        name: data.get('name'),
        product: data.get('product'),
        venue: data.get('venue'),
        operationId: recordOp,
      });
      recordOp = crypto.randomUUID();
      selectedRecord = result.recordingId;
      recordOffset = 0;
    });
  });
  dialog.addEventListener('click', (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.dataset.qeRecord) {
      selectedRecord = button.dataset.qeRecord;
      void refresh();
      return;
    }
    if (button.dataset.qeReplay) {
      selectedReplay = button.dataset.qeReplay;
      historyFold = trainingRevision = undefined;
      historyReady = false;
      historyOffset = 0;
      void refresh();
      return;
    }
    if (button.dataset.qeStage) {
      historyFold = Number(button.dataset.qeStage);
      trainingRevision = button.dataset.qeTraining ? Number(button.dataset.qeTraining) : undefined;
      historyOffset = 0;
      void history()
        .then(() => el('[data-qe-history-context]').scrollIntoView({ block: 'nearest' }))
        .catch(error);
      return;
    }
    if (button.dataset.qeStop) {
      void work(() => call('recording.stop', { recordingId: button.dataset.qeStop }));
      return;
    }
    if (button.dataset.qeCancel) {
      void work(() => call('replay.cancel', { replayId: button.dataset.qeCancel }));
      return;
    }
    const action = button.dataset.qe;
    if (action === 'close') {
      dialog.close();
      return;
    }
    if (action === 'account') {
      openNativePaper(options);
      return;
    }
    if (action === 'run' || action === 'validate') {
      void work(async () => {
        const version = versions.find(
          (v) => v.definition.id === el<HTMLSelectElement>('[data-qe-strategy]').value,
        );
        if (!version) return;
        let config: Record<string, unknown>;
        if (action === 'validate') {
          const fields = ['revisions', 'start', 'train', 'test', 'folds'].map((name) =>
            el<HTMLInputElement>(`[data-qe-${name}]`),
          );
          if (!fields.every((field) => field.reportValidity())) return;
          const [revisions, startMs, trainMs, testMs, folds] = fields.map((field) => field.value);
          config = {
            revisions: revisions!.split(/[,，]/).map((n) => Number(n.trim())),
            startMs: Number(startMs),
            trainMs: Number(trainMs),
            testMs: Number(testMs),
            folds: Number(folds),
            operationId: validationOp,
          };
        } else {
          const revision = el<HTMLInputElement>('[data-qe-revision]');
          if (!revision.reportValidity()) return;
          config = { revision: Number(revision.value), operationId: replayOp };
        }
        const job = await call<Replay>(action === 'validate' ? 'replay.validate' : 'replay.start', {
          recordingId: selectedRecord,
          strategyId: version.definition.id,
          ...config,
        });
        if (action === 'validate') validationOp = crypto.randomUUID();
        else replayOp = crypto.randomUUID();
        selectedReplay = job.replayId;
        historyFold = trainingRevision = undefined;
        historyReady = false;
        replayOffset = 0;
        historyOffset = 0;
      });
      return;
    }
    if (action === 'record-prev') recordOffset = Math.max(0, recordOffset - 20);
    if (action === 'record-next' && recordNext !== null) recordOffset = recordNext;
    if (action === 'replay-prev') replayOffset = Math.max(0, replayOffset - 20);
    if (action === 'replay-next' && replayNext !== null) replayOffset = replayNext;
    if (action === 'history-prev') historyOffset = Math.max(0, historyOffset - 20);
    if (action === 'history-next' && historyNext !== null) historyOffset = historyNext;
    void refresh();
  });
  el('[data-qe-kind]').addEventListener('change', () => {
    historyOffset = 0;
    void history().catch(error);
  });
  el('[data-qe-strategy]').addEventListener('change', () => {
    el<HTMLInputElement>('[data-qe-revision]').dataset.strategy = '';
    void refresh();
  });
  const timer = setInterval(() => void refresh(), 1500);
  dialog.addEventListener(
    'close',
    () => {
      closed = true;
      clearInterval(timer);
      dialog.remove();
    },
    { once: true },
  );
  void refresh();
}
