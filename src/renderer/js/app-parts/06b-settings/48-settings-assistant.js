  let settingsHelper = null;
  let settingsHelperHighlight = null;
  let settingsHelperControl = null;
  let settingsHelperHighlightTimer;
  const settingsHelperNarrow = matchMedia('(max-width: 650px)');
  const settingsHelperPage = document.getElementById('page-settings');
  const settingsShell = settingsHelperPage.querySelector('.settings-shell');
  const settingsWorkspace = document.createElement('div');
  settingsWorkspace.className = 'settings-workspace';
  settingsShell.before(settingsWorkspace);
  settingsWorkspace.append(settingsShell);

  const settingsHelperPanel = document.createElement('aside');
  settingsHelperPanel.id = 'settings-assistant-panel';
  settingsHelperPanel.className = 'settings-assistant';
  settingsHelperPanel.dataset.i18nSkip = '';
  settingsHelperPanel.inert = true;
  settingsHelperPanel.innerHTML = `
    <div class="settings-assistant-inner">
      <header><strong></strong><button class="btn-icon" type="button"><span aria-hidden="true">×</span></button></header>
      <p class="setting-hint"></p>
      <div class="settings-assistant-messages" role="log" aria-live="polite"></div>
      <div class="settings-assistant-status" role="status"></div>
      <form>
        <textarea rows="3" maxlength="4000"></textarea>
        <div>
          <button class="btn-secondary" type="button" data-settings-find></button>
          <button class="btn-secondary" type="button" data-settings-stop></button>
          <button class="btn-primary" type="submit"></button>
        </div>
      </form>
    </div>`;
  settingsWorkspace.append(settingsHelperPanel);
  const settingsHelperMessages = settingsHelperPanel.querySelector('[role="log"]');
  const settingsHelperStatus = settingsHelperPanel.querySelector('[role="status"]');
  const settingsHelperForm = settingsHelperPanel.querySelector('form');
  const settingsHelperInput = settingsHelperForm.querySelector('textarea');
  const settingsHelperSend = settingsHelperForm.querySelector('[type="submit"]');
  const settingsHelperFind = settingsHelperForm.querySelector('[data-settings-find]');
  const settingsHelperStop = settingsHelperForm.querySelector('[data-settings-stop]');
  const settingsHelperClose = settingsHelperPanel.querySelector('header button');
  const settingsHelperOpen = document.createElement('button');
  settingsHelperOpen.type = 'button';
  settingsHelperOpen.className = 'btn-secondary';
  settingsHelperOpen.dataset.settingsAssistant = '';
  settingsHelperOpen.setAttribute('aria-controls', settingsHelperPanel.id);
  settingsHelperOpen.setAttribute('aria-expanded', 'false');
  settingsHelperPage.querySelector('.page-header-actions').append(settingsHelperOpen);

  const settingsHelperText = source => source;
  const settingsHelperCaptions = new WeakMap();

  function settingsHelperCaption(node, render) {
    node.dataset.settingsCaption = '';
    settingsHelperCaptions.set(node, render);
    node.textContent = render();
  }

  function settingsHelperSetStatus(source) {
    settingsHelperCaption(settingsHelperStatus, () => settingsHelperText(source));
  }

  function labelSettingsHelper() {
    settingsHelperPanel.querySelector('header strong').textContent = settingsHelperText(t('v3.ui.5000b94b'));
    settingsHelperPanel.querySelector('p').textContent = settingsHelperText(t('js.48settingsassistant.d0d7f4d8'));
    settingsHelperInput.placeholder = settingsHelperText(t('js.48settingsassistant.e2927abb'));
    settingsHelperInput.setAttribute('aria-label', settingsHelperText(t('js.48settingsassistant.650836f7')));
    settingsHelperSend.textContent = settingsHelperText(t('ui.chat.send'));
    settingsHelperFind.textContent = settingsHelperText(t('js.48settingsassistant.5287e799'));
    settingsHelperStop.textContent = settingsHelperText(t('ui.chat.stop'));
    settingsHelperClose.title = settingsHelperText(t('ui.common.close'));
    settingsHelperClose.setAttribute('aria-label', settingsHelperClose.title);
    settingsHelperOpen.textContent = settingsHelperText(settingsWorkspace.classList.contains('assistant-location') ? t('js.48settingsassistant.80c0e22c') : t('v3.ui.5000b94b'));
  }

  function settingsHelperControls() {
    const blocked = !settingsHelper || settingsHelper.opening || settingsHelper.searching || settingsHelper.run;
    settingsHelperSend.disabled = !!blocked || !settingsHelper?.created;
    settingsHelperFind.disabled = !!blocked;
    settingsHelperStop.disabled = !settingsHelper?.run || !!settingsHelper.run.stopping;
  }

  function settingsHelperScroll() {
    const last = settingsHelperMessages.scrollHeight - settingsHelperMessages.clientHeight - settingsHelperMessages.scrollTop;
    if (last < 140) settingsHelperMessages.scrollTop = settingsHelperMessages.scrollHeight;
  }

  function settingsHelperMessage(text, kind) {
    const item = document.createElement('div');
    item.className = 'settings-assistant-message ' + kind;
    if (typeof text === 'function') settingsHelperCaption(item, text);
    else item.textContent = text;
    settingsHelperMessages.append(item);
    settingsHelperScroll();
    return item;
  }

  function clearSettingsHelperHighlight() {
    clearTimeout(settingsHelperHighlightTimer);
    settingsHelperHighlight?.classList.remove('settings-assistant-target');
    settingsHelperControl?.classList.remove('settings-assistant-control');
    settingsHelperHighlight = null;
    settingsHelperControl = null;
  }

  function showSettingsHelperPanel() {
    settingsWorkspace.classList.remove('assistant-location');
    settingsHelperPanel.inert = false;
    settingsHelperOpen.setAttribute('aria-expanded', 'true');
    labelSettingsHelper();
  }

  function showSettingsHelperTarget(result) {
    if (!result?.ok) return;
    if (!settingsHelperPage.classList.contains('active')) window.navigatePage('settings');
    if (!window.activateSettingsTab(result.category)) {
      settingsHelperMessage(() => settingsHelperText(t('js.48settingsassistant.31ca52d1')), 'system');
      return;
    }
    if (settingsHelperNarrow.matches) {
      settingsWorkspace.classList.add('assistant-location');
      settingsHelperPanel.inert = true;
      settingsHelperOpen.setAttribute('aria-expanded', 'false');
      labelSettingsHelper();
    }
    const panel = settingsHelperPage.querySelector('.settings-panel.active');
    const field = result.fieldId ? document.getElementById(result.fieldId) : null;
    if (!panel) return;
    if (field && panel.contains(field)) {
      for (let ancestor = field.parentElement; ancestor && ancestor !== panel; ancestor = ancestor.parentElement)
        if (ancestor.tagName === 'DETAILS') ancestor.open = true;
    }
    requestAnimationFrame(() => {
      if (!settingsHelper || !panel.classList.contains('active')) return;
      const visible = (node) => !!node?.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
      const exact = field && panel.contains(field) && visible(field);
      let item = exact ? field.closest('.setting-item') || field : field?.closest('.settings-group');
      if (!visible(item)) item = panel.querySelector('.settings-group') || panel;
      if (!visible(item)) item = panel;
      clearSettingsHelperHighlight();
      settingsHelperHighlight = item;
      item.classList.add('settings-assistant-target');
      if (exact && field !== item) {
        settingsHelperControl = field.closest('.toggle-switch') || field;
        settingsHelperControl.classList.add('settings-assistant-control');
      }
      (settingsHelperControl || item).scrollIntoView({ block: 'center', behavior: motionEnabled() ? 'smooth' : 'instant' });
      if (exact && !result.manual && field.matches('input:not([disabled]),select:not([disabled]),textarea:not([disabled]),button:not([disabled])'))
        field.focus({ preventScroll: true });
      else if (settingsHelperNarrow.matches) settingsHelperOpen.focus({ preventScroll: true });
      if (result.fieldId && !exact) settingsHelperMessage(() => settingsHelperText(t('js.48settingsassistant.631edb7f')), 'system');
      settingsHelperHighlightTimer = setTimeout(clearSettingsHelperHighlight, 3200);
    });
  }

  async function chooseSettingsHelperTarget(target) {
    const helper = settingsHelper;
    try {
      const result = await window.api.settingsAssistantNavigate(target);
      if (helper !== settingsHelper) return;
      if (result?.ok) showSettingsHelperTarget(result);
      else settingsHelperMessage(() => settingsHelperText(t('js.48settingsassistant.d7b31a3b')), 'system');
    } catch (error) {
      if (helper === settingsHelper) settingsHelperMessage(String(error.message || error), 'error');
    }
  }

  function settingsHelperTargets(container, entries, total = entries.length, withValues = false) {
    const hits = document.createElement('ul');
    hits.className = 'settings-assistant-targets';
    for (const entry of entries.slice(0, 8)) {
      if (!entry || typeof entry.target !== 'string') continue;
      const row = document.createElement('li');
      const label = document.createElement('button');
      label.type = 'button';
      label.textContent = entry.label || entry.path || entry.target;
      label.addEventListener('click', () => void chooseSettingsHelperTarget(entry.target));
      const detail = document.createElement('span');
      settingsHelperCaption(detail, () => {
        const value = entry.value;
        const text = typeof value === 'boolean' ? settingsHelperText(value ? t('js.02toolgroupmodal.d78cde07') : t('panel.logs.statusDisabled'))
          : typeof value === 'number' ? new Intl.NumberFormat(i18nGetLanguage(), { maximumFractionDigits: 20 }).format(value)
          : typeof value === 'string' ? value : '';
        return [entry.categoryLabel, entry.section, withValues ? text : ''].filter(Boolean).join(' · ');
      });
      row.append(label, detail);
      hits.append(row);
    }
    if (!hits.children.length) {
      settingsHelperCaption(container, () => settingsHelperText(t('js.48settingsassistant.d7b31a3b')));
      return;
    }
    container.append(hits);
    if (total > hits.children.length) {
      const count = document.createElement('small');
      settingsHelperCaption(count, () => t('ui.settingsAssistant.matches', { count: new Intl.NumberFormat(i18nGetLanguage()).format(total) }));
      container.append(count);
    }
  }

  function settingsHelperDraft(run, requestId) {
    let draft = run.streams.get(requestId);
    if (draft) return draft;
    const article = document.createElement('article');
    article.className = 'settings-assistant-message assistant';
    const reasoning = document.createElement('details');
    reasoning.className = 'settings-assistant-reasoning';
    reasoning.hidden = true;
    const summary = document.createElement('summary');
    const thinking = document.createElement('div');
    reasoning.append(summary, thinking);
    const answer = document.createElement('div');
    answer.className = 'settings-assistant-answer';
    answer.hidden = true;
    article.append(reasoning, answer);
    settingsHelperMessages.append(article);
    draft = { article, reasoning, summary, thinking, answer };
    run.streams.set(requestId, draft);
    return draft;
  }

  function settingsHelperStream(run, type, data) {
    const id = String(data?.requestId || '');
    if (!id) return;
    if (type === 'stream-end' && data.fallback) {
      run.streams.get(id)?.article.remove();
      run.streams.delete(id);
      settingsHelperSetStatus(t('js.48settingsassistant.1b18804f'));
      return;
    }
    const final = type === 'stream-end';
    if (final && data.content === undefined && data.reasoning === undefined) return;
    const content = typeof data.content === 'string' ? data.content : '';
    const reasoning = [data.reasoning, data.reasoning_content, data.reasoning_summary].find(value => typeof value === 'string' && value) || '';
    if (!content && !reasoning) return;
    const draft = settingsHelperDraft(run, id);
    if (reasoning) {
      draft.thinking.textContent = final ? reasoning : draft.thinking.textContent + reasoning;
      const name = data.reasoningKind === 'summary' ? t('ui.reasoning.summary') : t('js.48settingsassistant.9b229b95');
      settingsHelperCaption(draft.summary, () => settingsHelperText(name));
      if (draft.reasoning.hidden && !final) draft.reasoning.open = true;
      draft.reasoning.hidden = false;
    }
    if (content) {
      draft.answer.textContent = final ? content : draft.answer.textContent + content;
      draft.answer.hidden = false;
    }
    settingsHelperSetStatus(content ? t('js.48settingsassistant.77695e97') : t('js.48settingsassistant.84c210c8'));
    settingsHelperScroll();
  }

  function settingsHelperTool(run, event) {
    const names = {
      settings_read: t('js.48settingsassistant.07f40562'),
      settings_patch: t('js.48settingsassistant.18e1aab0'),
      settings_navigate: t('js.48settingsassistant.d2b44afe'),
      settings_reset: t('js.48settingsassistant.1ee21ad2'),
    };
    if (!Object.hasOwn(names, event.name)) return;
    const name = names[event.name];
    const id = event.callId || event.name;
    let card = run.tools.get(id);
    if (!card) {
      const details = document.createElement('details');
      details.className = 'settings-assistant-tool';
      const summary = document.createElement('summary');
      const result = document.createElement('div');
      result.className = 'settings-assistant-tool-result';
      details.append(summary, result);
      settingsHelperMessages.append(details);
      card = { details, summary, result };
      settingsHelperCaption(summary, () => {
        const state = details.dataset.state;
        return settingsHelperText(name) + ' · ' + settingsHelperText(state === 'running' ? t('ui.tui.toolRunning') : state === 'error' ? t('v3.ui.b61b08ae') : t('panel.quantEvent.qeComplete'));
      });
      run.tools.set(id, card);
    }
    let result = event.result;
    if (typeof result === 'string') {
      try { result = JSON.parse(result); } catch { result = null; }
    }
    const running = event.status === 'running' || event.status === 'calling';
    const failed = event.status === 'error' || event.status === 'denied' || result?.ok === false;
    card.details.dataset.state = running ? 'running' : failed ? 'error' : 'done';
    card.summary.textContent = settingsHelperCaptions.get(card.summary)();
    delete card.result.dataset.settingsCaption;
    card.result.replaceChildren();
    if (running) {
      settingsHelperCaption(card.result, () => settingsHelperText(t('js.48settingsassistant.39e0b48d')));
      settingsHelperSetStatus(t('js.48settingsassistant.39e0b48d'));
    } else {
      const entries = result?.entries || result?.changes || result?.matches || (result?.target ? [result] : null);
      if (Array.isArray(entries)) {
        settingsHelperTargets(card.result, entries, result?.total ?? entries.length, !!result.changes);
        if (failed) card.details.open = true;
      } else if (failed) {
        // Tool arguments can contain arbitrary model text. Display only the
        // operation status and catalog-backed fields returned by settings tools.
        settingsHelperCaption(card.result, () => settingsHelperText(t('js.48settingsassistant.ac444435')));
      } else settingsHelperCaption(card.result, () => settingsHelperText(t('js.48settingsassistant.abb235fe')));
      if (result?.ok && (event.name === 'settings_patch' || event.name === 'settings_reset')) {
        const language = result.changes?.find(change => change.path === 'language')?.value;
        if (language && typeof i18nSetLanguage === 'function') i18nSetLanguage(language);
        loadSettingsPage().catch(console.error);
      }
    }
    settingsHelperScroll();
  }

  function releaseSettingsHelper(helper) {
    helper.unsubscribe?.();
    if (helper.created) window.api.backendRequest('close', helper.key).catch(console.error);
  }

  function closeSettingsHelper() {
    const helper = settingsHelper;
    settingsHelper = null;
    if (helper) releaseSettingsHelper(helper);
    clearSettingsHelperHighlight();
    settingsWorkspace.classList.remove('assistant-open', 'assistant-location');
    settingsHelperPanel.inert = true;
    settingsHelperOpen.setAttribute('aria-expanded', 'false');
    settingsHelperMessages.replaceChildren();
    settingsHelperSetStatus('');
    settingsHelperInput.value = '';
    labelSettingsHelper();
    settingsHelperControls();
    if (settingsHelperPage.classList.contains('active')) settingsHelperOpen.focus();
  }

  async function openSettingsHelper() {
    if (settingsHelper) return;
    const helper = { key: 'settings:' + crypto.randomUUID(), opening: true, run: null, searching: false };
    settingsHelper = helper;
    settingsWorkspace.classList.add('assistant-open');
    settingsHelperPanel.inert = false;
    settingsHelperOpen.setAttribute('aria-expanded', 'true');
    settingsHelperInput.focus();
    settingsHelperControls();
    settingsHelperMessages.replaceChildren();
    settingsHelperMessage(() => settingsHelperText(t('js.48settingsassistant.04977fa2')), 'system');
    helper.unsubscribe = window.api.onBackendEvent(event => {
      if (event.key !== helper.key || helper !== settingsHelper || !helper.run) return;
      const run = helper.run;
      if (event.type === 'tool-call') settingsHelperTool(run, event);
      if (event.type !== 'agent-message') return;
      const { messageType, data } = event;
      if (messageType === 'stream-chunk' || messageType === 'stream-end') settingsHelperStream(run, messageType, data);
      else if (messageType === 'assistant' && data) settingsHelperMessage(typeof data === 'string' ? data : String(data.content || ''), 'assistant');
      else if (messageType === 'settings-navigate') showSettingsHelperTarget(data);
      else if (messageType === 'error') {
        run.reportedError = true;
        settingsHelperMessage(typeof data === 'string' ? data : String(data?.message || ''), 'error');
      } else if (messageType === 'system' && typeof data === 'string') settingsHelperMessage(data, 'system');
    });
    try {
      await window.api.backendRequest('createSession', { key: helper.key, mode: 'chat', profile: 'settings-assistant' });
      helper.created = true;
    } catch (error) {
      if (helper === settingsHelper) settingsHelperMessage(String(error.message || error), 'error');
    } finally {
      helper.opening = false;
      if (helper !== settingsHelper && helper.created) releaseSettingsHelper(helper);
      settingsHelperControls();
    }
  }

  settingsHelperOpen.addEventListener('click', () => {
    if (settingsWorkspace.classList.contains('assistant-location')) {
      showSettingsHelperPanel();
      settingsHelperInput.focus();
    } else if (settingsHelper) closeSettingsHelper();
    else void openSettingsHelper();
  });
  settingsHelperNarrow.addEventListener('change', ({ matches }) => {
    if (!matches && settingsWorkspace.classList.contains('assistant-location')) showSettingsHelperPanel();
  });
  settingsHelperClose.addEventListener('click', closeSettingsHelper);
  window.addEventListener('cibyp:page-changed', event => {
    if (settingsHelper && event.detail?.page !== 'settings') closeSettingsHelper();
  });
  window.addEventListener('languagechange', () => {
    labelSettingsHelper();
    for (const node of settingsHelperPanel.querySelectorAll('[data-settings-caption]'))
      node.textContent = settingsHelperCaptions.get(node)();
  });
  settingsHelperStop.addEventListener('click', async () => {
    const helper = settingsHelper;
    const run = helper?.run;
    if (!run) return;
    run.stopping = true;
    settingsHelperSetStatus(t('panel.quantExecution.leStopBusy'));
    settingsHelperControls();
    try {
      const result = await window.api.backendRequest('stop', helper.key);
      if (!result?.ok) throw Error(result?.error || settingsHelperText(t('v3.bridge.f38bfeba')));
    } catch (error) {
      if (helper !== settingsHelper || helper.run !== run) return;
      run.stopping = false;
      settingsHelperSetStatus('');
      settingsHelperControls();
      settingsHelperMessage(String(error.message || error), 'error');
    }
  });
  settingsHelperFind.addEventListener('click', async () => {
    const helper = settingsHelper;
    const query = settingsHelperInput.value.trim();
    if (!helper || helper.opening || helper.run || !query) return;
    helper.searching = true;
    settingsHelperControls();
    try {
      const result = await window.api.settingsAssistantCatalog({ query, limit: 8 });
      if (helper !== settingsHelper) return;
      if (!result?.ok) throw Error(result?.error || settingsHelperText(t('js.48settingsassistant.d7b31a3b')));
      const card = settingsHelperMessage('', 'assistant');
      settingsHelperTargets(card, result.entries || [], result.total);
      settingsHelperScroll();
    } catch (error) {
      if (helper === settingsHelper) settingsHelperMessage(String(error.message || error), 'error');
    } finally {
      helper.searching = false;
      settingsHelperControls();
    }
  });
  settingsHelperInput.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      settingsHelperForm.requestSubmit();
    }
  });
  settingsHelperForm.addEventListener('submit', async event => {
    event.preventDefault();
    const helper = settingsHelper;
    const text = settingsHelperInput.value.trim();
    if (!helper?.created || helper.opening || helper.run || helper.searching || !text) return;
    const safeText = typeof PrivacyFilter !== 'undefined' ? PrivacyFilter.filterPrivacyInfo(text) : text;
    const run = { streams: new Map(), tools: new Map(), stopping: false, reportedError: false };
    helper.run = run;
    settingsHelperInput.value = '';
    settingsHelperMessage(safeText, 'user');
    settingsHelperSetStatus(t('js.48settingsassistant.d9e3b537'));
    settingsHelperControls();
    try {
      const result = await window.api.backendRequest('sendMessage', helper.key, safeText);
      if (!result?.ok && !run.reportedError) throw Error(result?.error || settingsHelperText(t('v3.bridge.f38bfeba')));
    } catch (error) {
      if (helper === settingsHelper && !run.reportedError) settingsHelperMessage(String(error.message || error), 'error');
    } finally {
      helper.run = null;
      if (helper === settingsHelper) {
        settingsHelperSetStatus(run.stopping ? t('panel.quantStrategy.nsStopped') : '');
        for (const card of run.tools.values()) if (card.details.dataset.state === 'running') {
          card.details.dataset.state = 'error';
          card.summary.textContent = settingsHelperCaptions.get(card.summary)();
        }
        settingsHelperControls();
      }
    }
  });
  labelSettingsHelper();
  settingsHelperControls();
