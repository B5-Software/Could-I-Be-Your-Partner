/* SPDX-License-Identifier: GPL-3.0-or-later */
import { t } from './i18n';
type Item = { id: string; role: string; content: string; excluded?: boolean };
type Plan = {
  selectedCount: number;
  affectedCount: number;
  rawContextCount: number;
  preservedPrefixCount: number;
  retainedInSummary: boolean;
};
type Actions = {
  load: () => Promise<{ items: Item[]; busy: boolean }>;
  preview: (ids: string[], scope: string) => Promise<Plan>;
  apply: (ids: string[], scope: string) => Promise<unknown>;
  text: (key: string, fallback: string) => string;
  stop?: () => Promise<void>;
};
let active: HTMLDialogElement | undefined;
export async function openMessageManager(
  actions: Actions,
  options: { ids?: string[]; all?: boolean; scope?: string } = {},
): Promise<void> {
  active?.close();
  active?.remove();
  const dialog = document.createElement('dialog');
  dialog.className = 'message-manager';
  active = dialog;
  const text = (key: string, fallback: string) => actions.text('ui.messageEdit.' + key, fallback);
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-label', text('title', t('ui.frontend.manageMessages')));
  const heading = document.createElement('header'),
    title = document.createElement('h2'),
    close = document.createElement('button');
  title.textContent = text('title', t('ui.frontend.manageMessages'));
  close.type = 'button';
  close.className = 'btn-icon';
  close.textContent = '×';
  close.setAttribute('aria-label', text('close', t('ui.common.close')));
  heading.append(title, close);
  const intro = document.createElement('p');
  intro.className = 'message-manager-intro';
  intro.textContent = text(
    'intro',
    t('v3.ui.11bcfd2b'),
  );
  const toolbar = document.createElement('div');
  toolbar.className = 'message-manager-toolbar';
  const search = document.createElement('input');
  search.type = 'search';
  search.placeholder = text('search', t('core.messagemanager.fe5c10b7'));
  search.setAttribute('aria-label', search.placeholder);
  const selectAll = document.createElement('button'),
    clear = document.createElement('button'),
    reload = document.createElement('button');
  for (const button of [selectAll, clear, reload]) {
    button.type = 'button';
    button.className = 'btn-secondary';
  }
  selectAll.textContent = text('selectAll', t('v3.ui.c8fbaa0d'));
  clear.textContent = text('clear', t('ui.archive.clear'));
  reload.textContent = text('refresh', t('ui.messageEdit.refresh'));
  toolbar.append(search, selectAll, clear, reload);
  const list = document.createElement('div');
  list.className = 'message-manager-list';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-multiselectable', 'true');
  list.setAttribute('aria-label', text('messages', t('core.messagemanager.9c4e8280')));
  const scope = document.createElement('select');
  scope.className = 'message-manager-scope';
  scope.setAttribute('aria-label', text('scope', t('core.messagemanager.13f37679')));
  for (const [value, label] of [
    ['both', text('both', t('v3.ui.ae2ff78d'))],
    ['context', text('contextOnly', t('core.messagemanager.76bda597'))],
  ] as const) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    scope.append(option);
  }
  scope.value = options.scope === 'context' ? 'context' : 'both';
  const preview = document.createElement('div');
  preview.className = 'message-manager-preview';
  preview.setAttribute('role', 'status');
  preview.setAttribute('aria-live', 'polite');
  const footer = document.createElement('footer'),
    cancel = document.createElement('button'),
    apply = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn-secondary';
  cancel.textContent = text('cancel', t('ui.camera.cancel'));
  apply.type = 'button';
  apply.className = 'btn-danger';
  apply.disabled = true;
  footer.append(cancel, apply);
  dialog.append(heading, intro, toolbar, list, scope, preview, footer);
  document.body.append(dialog);
  dialog.showModal();
  search.focus();
  let items: Item[] = [],
    busy = false,
    saving = false,
    generation = 0,
    limit = 200,
    last = -1;
  const selected = new Set(options.ids || []);
  const closeDialog = () => {
    if (saving) return;
    generation++;
    dialog.close();
    dialog.remove();
    if (active === dialog) active = undefined;
  };
  close.onclick = cancel.onclick = closeDialog;
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    closeDialog();
  });
  const filtered = () => {
    const query = search.value.toLocaleLowerCase();
    return items.filter((m) => !query || m.content.toLocaleLowerCase().includes(query));
  };
  async function updatePreview() {
    const revision = ++generation;
    apply.disabled = true;
    apply.textContent =
      scope.value === 'context'
        ? text('removeContext', t('core.messagemanager.c562e34d'))
        : text('delete', t('v3.ui.6321fdec'));
    if (!selected.size) {
      preview.textContent = text('choose', t('core.messagemanager.04e93bf7'));
      return;
    }
    if (busy) {
      preview.textContent = text('busy', t('core.messagemanager.7585e9cd'));
      return;
    }
    try {
      const plan = await actions.preview([...selected], scope.value);
      if (revision !== generation || !dialog.isConnected) return;
      const numbers = document.createElement('p');
      numbers.textContent = text(
        'counts',
        t('core.messagemanager.c7bc7872'),
      )
        .replace('{selected}', String(plan.selectedCount))
        .replace('{affected}', String(plan.affectedCount))
        .replace('{raw}', String(plan.rawContextCount));
      const cache = document.createElement('p');
      cache.textContent = text(
        'prefix',
        t('core.messagemanager.6b3f1d49'),
      ).replace('{count}', String(plan.preservedPrefixCount));
      preview.replaceChildren(numbers, cache);
      if (plan.retainedInSummary) {
        const summary = document.createElement('p');
        summary.className = 'message-manager-warning';
        summary.textContent = text(
          'summary',
          t('core.messagemanager.ae9b45f6'),
        );
        preview.append(summary);
      }
      apply.disabled = false;
    } catch (error) {
      if (revision === generation)
        preview.textContent = error instanceof Error ? error.message : String(error);
    }
  }
  function render() {
    list.replaceChildren();
    const rows = filtered();
    for (const [index, item] of rows.slice(0, limit).entries()) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'message-manager-row';
      row.dataset.messageId = item.id;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(selected.has(item.id)));
      const mark = document.createElement('span'),
        body = document.createElement('span'),
        role = document.createElement('strong'),
        content = document.createElement('span');
      mark.className = 'message-manager-check';
      mark.textContent = selected.has(item.id) ? '✓' : '';
      role.textContent = text(
        item.role,
        item.role === 'user' ? t('v3.ui.34f201bc') : item.role === 'assistant' ? 'AI' : t('ui.sidebar.tools'),
      );
      if (item.excluded) role.textContent += ' · ' + text('excluded', t('ui.messageEdit.excluded'));
      content.textContent =
        item.content.slice(0, 600) || text('emptyMessage', t('core.messagemanager.f8b3ab44'));
      body.append(role, content);
      row.append(mark, body);
      row.onclick = (event) => {
        if (saving) return;
        const range =
          event.shiftKey && last >= 0
            ? rows.slice(Math.min(last, index), Math.max(last, index) + 1)
            : [item];
        const remove = !event.shiftKey && selected.has(item.id);
        for (const value of range) {
          if (remove) selected.delete(value.id);
          else if (selected.size < 5000) selected.add(value.id);
        }
        last = index;
        render();
        void updatePreview();
        list.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(item.id)}"]`)?.focus();
      };
      list.append(row);
    }
    if (rows.length > limit) {
      const more = document.createElement('button');
      more.type = 'button';
      more.className = 'btn-secondary';
      more.textContent = text('more', t('core.messagemanager.a2205b38'));
      more.onclick = () => {
        limit += 200;
        render();
      };
      list.append(more);
    }
    if (!rows.length) {
      const empty = document.createElement('p');
      empty.textContent = text('empty', t('core.messagemanager.ae6c320a'));
      list.append(empty);
    }
  }
  async function load() {
    apply.disabled = true;
    preview.textContent = text('loading', t('core.messagemanager.c0b4e9bd'));
    try {
      const data = await actions.load();
      if (!dialog.isConnected) return;
      items = data.items;
      busy = data.busy;
      const valid = new Set(items.map((m) => m.id));
      for (const id of selected) if (!valid.has(id)) selected.delete(id);
      if (options.all) {
        items.slice(0, 5000).forEach((m) => selected.add(m.id));
        options.all = false;
      }
      render();
      await updatePreview();
    } catch (error) {
      preview.textContent = error instanceof Error ? error.message : String(error);
    }
  }
  search.oninput = () => {
    limit = 200;
    last = -1;
    render();
  };
  selectAll.onclick = () => {
    filtered()
      .slice(0, 5000)
      .forEach((m) => selected.add(m.id));
    render();
    void updatePreview();
  };
  clear.onclick = () => {
    selected.clear();
    render();
    void updatePreview();
  };
  scope.onchange = () => void updatePreview();
  reload.onclick = () => void load();
  apply.onclick = async () => {
    if (apply.disabled || saving) return;
    saving = true;
    generation++;
    apply.disabled = true;
    for (const control of [close, cancel, search, selectAll, clear, reload, scope])
      control.disabled = true;
    try {
      await actions.apply([...selected], scope.value);
      saving = false;
      closeDialog();
    } catch (error) {
      preview.textContent = error instanceof Error ? error.message : String(error);
      saving = false;
      apply.disabled = false;
      for (const control of [close, cancel, search, selectAll, clear, reload, scope])
        control.disabled = false;
    }
  };
  await load();
}

/** A focused confirmation for one turn, a suffix or the whole transcript. */
export async function confirmMessageRemoval(
  actions: Actions,
  options: { ids?: string[]; fromHere?: boolean; all?: boolean },
): Promise<void> {
  active?.close();
  active?.remove();
  const text = (key: string, fallback: string) => actions.text('ui.messageEdit.' + key, fallback);
  const dialog = document.createElement('dialog');
  dialog.className = 'message-manager message-delete-dialog';
  active = dialog;
  const heading = document.createElement('h2');
  heading.textContent = options.all
    ? text('clearConversation', t('ui.messageEdit.clearConversation'))
    : options.fromHere
      ? text('deleteFromHere', t('ui.messageEdit.deleteFromHere'))
      : text('deleteMessage', t('core.messagemanager.c5dc622a'));
  dialog.setAttribute('aria-label', heading.textContent);
  const excerpt = document.createElement('blockquote');
  excerpt.className = 'message-delete-excerpt';
  const description = document.createElement('p');
  description.className = 'message-manager-intro';
  description.textContent = text(
    'deleteScope',
    t('core.messagemanager.f24a3457'),
  );
  const preview = document.createElement('div');
  preview.className = 'message-manager-preview';
  preview.setAttribute('role', 'status');
  const footer = document.createElement('footer'),
    cancel = document.createElement('button'),
    stop = document.createElement('button'),
    apply = document.createElement('button');
  for (const button of [cancel, stop, apply]) button.type = 'button';
  cancel.className = stop.className = 'btn-secondary';
  cancel.textContent = text('cancel', t('ui.camera.cancel'));
  stop.textContent = text('stopBeforeDelete', t('core.messagemanager.f398dd31'));
  stop.hidden = true;
  apply.className = 'btn-danger';
  apply.textContent = text('confirmDelete', t('v3.ui.3c06abe1'));
  apply.disabled = true;
  footer.append(cancel, stop, apply);
  dialog.append(heading, excerpt, description, preview, footer);
  document.body.append(dialog);
  dialog.showModal();
  cancel.focus();
  let ids: string[] = [],
    saving = false;
  const close = () => {
    if (saving) return;
    dialog.close();
    dialog.remove();
    if (active === dialog) active = undefined;
  };
  cancel.onclick = close;
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  async function load() {
    apply.disabled = true;
    preview.textContent = text('loading', t('core.messagemanager.c0b4e9bd'));
    try {
      const data = await actions.load();
      if (!dialog.isConnected) return;
      const start = options.fromHere
        ? data.items.findIndex((item) => item.id === options.ids?.[0])
        : -1;
      if (options.fromHere && start < 0)
        throw new Error(text('stale', t('core.messagemanager.e785f033')));
      ids = options.all
        ? data.items.map((item) => item.id)
        : options.fromHere
          ? data.items.slice(start).map((item) => item.id)
          : options.ids || [];
      if (!ids.length) throw new Error(text('empty', t('core.messagemanager.ae6c320a')));
      const item = data.items.find((row) => row.id === ids[0]);
      excerpt.textContent =
        item?.content.slice(0, 280) || text('emptyMessage', t('core.messagemanager.f8b3ab44'));
      stop.hidden = !data.busy || !actions.stop;
      if (data.busy) {
        preview.textContent = text('busyDelete', t('core.messagemanager.f6b545a9'));
        return;
      }
      const plan = await actions.preview(ids, 'both');
      if (!dialog.isConnected) return;
      preview.textContent = text(
        'deleteCount',
        t('core.messagemanager.033fc202'),
      ).replace('{count}', String(plan.affectedCount));
      if (plan.retainedInSummary) {
        const warning = document.createElement('p');
        warning.className = 'message-manager-warning';
        warning.textContent = text(
          'summary',
          t('core.messagemanager.ae9b45f6'),
        );
        preview.append(warning);
      }
      apply.disabled = false;
    } catch (error) {
      if (dialog.isConnected)
        preview.textContent = error instanceof Error ? error.message : String(error);
    }
  }
  stop.onclick = async () => {
    if (saving) return;
    saving = true;
    stop.disabled = cancel.disabled = true;
    try {
      await actions.stop?.();
      saving = false;
      await load();
    } catch (error) {
      preview.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      saving = false;
      stop.disabled = cancel.disabled = false;
    }
  };
  apply.onclick = async () => {
    if (saving || apply.disabled) return;
    saving = true;
    apply.disabled = cancel.disabled = true;
    preview.textContent = text('saving', t('ui.messageEdit.saving'));
    try {
      await actions.apply(ids, 'both');
      saving = false;
      close();
    } catch (error) {
      preview.textContent = error instanceof Error ? error.message : String(error);
      saving = false;
      apply.disabled = cancel.disabled = false;
    }
  };
  await load();
}
