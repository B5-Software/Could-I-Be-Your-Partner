  let chatGPTState = null;
  let chatGPTModelGeneration = 0;
  let chatGPTModels = [];
  const chatGPTErrors = {
    'No usage-limit reset credits are available': t('js.47chatgptaccounts.9b7f3ee2'), 'ChatGPT account changed': t('js.47chatgptaccounts.4e86541f'),
    'This reset credit is unavailable or expired': t('js.47chatgptaccounts.360ac732'), 'A reset request is already pending': t('js.47chatgptaccounts.95125b5d'),
    'Codex quota reader is unavailable. Install the official Codex CLI or set CIBYP_CODEX_BINARY to its executable': t('js.47chatgptaccounts.201002da'),
    'This login provides no readable subscription limits; view and manage usage in ChatGPT': t('js.47chatgptaccounts.506ba827'),
    'Import Codex quota credentials from the desktop app': t('js.47chatgptaccounts.18dded45'),
    'Select a Codex auth.json created by ChatGPT login': t('js.47chatgptaccounts.904edb80'),
    'This file is not a supported Codex subscription login': t('js.47chatgptaccounts.12fdb8af'),
    'Codex quota authorization expired; reconnect it in account settings': t('js.47chatgptaccounts.475791f4'),
    'Codex login callback ports are busy; finish other logins and retry': t('js.47chatgptaccounts.0cebcd85'),
    'Sign in with ChatGPT first': t('js.47chatgptaccounts.70fce2f7'),
    'Invalid Codex account identifier': t('js.47chatgptaccounts.b480fc08'),
    'OpenAI identity validation failed': t('js.47chatgptaccounts.62883437'),
    'Add your OpenCode Go API key in Model & connection settings': t('js.47chatgptaccounts.804437ca'),
    'OpenCode Go key is invalid': t('js.47chatgptaccounts.12b7bee1'), 'OpenCode Go subscription is required': t('js.47chatgptaccounts.d5f518d6'),
  };
  const chatGPTText = text => chatGPTErrors[text] || text;
  const chatGPTStatusText = text => { const el = document.getElementById('chatgpt-account-status'); if (el) el.textContent = chatGPTText(text); };
  async function refreshChatGPTAccounts() {
    try {
      const state = await window.api.chatGPTStatus();
      if (state.ok === false) throw new Error(state.error);
      renderChatGPTAccounts(state);
      if (state.activeId && !state.pending) { await refreshChatGPTModels(); refreshChatGPTLimits(); }
    } catch (error) { chatGPTStatusText(error.message); }
  }
  function renderChatGPTAccounts(state) {
    chatGPTState = state;
    const select = document.getElementById('chatgpt-account-select');
    if (!select) return;
    select.replaceChildren(new Option(chatGPTText(t('js.47chatgptaccounts.a59ae6f4')), ''), ...state.accounts.map(account => new Option(`${account.label} · ${account.id.slice(-6)}${account.signedIn ? '' : ' · ' + chatGPTText(t('js.47chatgptaccounts.fd53e65b'))}`, account.id)));
    select.value = state.activeId || '';
    document.getElementById('btn-chatgpt-cancel').hidden = !state.pending;
    document.getElementById('btn-chatgpt-login').disabled = !!state.pending;
    document.getElementById('btn-chatgpt-logout').disabled = !state.activeId;
    document.getElementById('btn-chatgpt-reauth').disabled = !select.value || !!state.pending;
    document.getElementById('btn-chatgpt-use').disabled = !state.activeId || !!state.pending;
    document.getElementById('btn-chatgpt-limits').disabled = !state.activeId || !!state.pending;
    document.getElementById('btn-chatgpt-codex-quota').disabled = !state.activeId || !!state.pending;
    document.getElementById('btn-chatgpt-import-quota').disabled = !state.activeId || !!state.pending;
    const active = state.accounts.find(account => account.id === state.activeId);
    chatGPTStatusText(state.error || (state.pending ? state.pending.stage === 'verifying' ? t('js.47chatgptaccounts.464921d5') : t('js.47chatgptaccounts.583c728e') : active ? active.planEnabled ? t('js.47chatgptaccounts.2856a7c7') : t('js.47chatgptaccounts.4c730968') : t('js.47chatgptaccounts.c486c47a')));
    if (!active) { chatGPTModels = []; document.getElementById('chatgpt-model-select').replaceChildren(new Option(chatGPTText(t('html.index.6f526567')), '')); document.getElementById('chatgpt-quota-windows').replaceChildren(); }
  }
  async function refreshChatGPTModels() {
    const generation = ++chatGPTModelGeneration;
    const select = document.getElementById('chatgpt-model-select');
    const old = select.value;
    const result = await window.api.chatGPTModels();
    if (generation !== chatGPTModelGeneration) return;
    if (!result.ok) { chatGPTStatusText(result.error); return; }
    chatGPTModels = result.models;
    select.replaceChildren(...(result.models.length ? result.models.map(model => new Option(model.name || model.id, model.id)) : [new Option(chatGPTText(t('js.28llmproviderhandlers.2ba1d9ee')), '')]));
    if (result.models.some(model => model.id === old)) select.value = old;
  }
  async function chatGPTAction(action) {
    try { const result = await action(); if (result?.ok === false) throw new Error(result.error); return result; }
    catch (error) { chatGPTStatusText(error.message); return null; }
  }
  document.getElementById('btn-chatgpt-login')?.addEventListener('click', () => chatGPTAction(() => window.api.chatGPTLogin()));
  document.getElementById('btn-chatgpt-reauth')?.addEventListener('click', () => {
    const id = document.getElementById('chatgpt-account-select').value;
    if (id) chatGPTAction(() => window.api.chatGPTLogin(id));
  });
  document.getElementById('btn-chatgpt-cancel')?.addEventListener('click', () => chatGPTAction(() => window.api.chatGPTCancel()));
  document.getElementById('chatgpt-account-select')?.addEventListener('change', async event => {
    const account = chatGPTState?.accounts.find(account => account.id === event.target.value);
    if (!account) return;
    ++chatGPTModelGeneration;
    chatGPTModels = []; document.getElementById('chatgpt-quota-windows').replaceChildren();
    const result = await chatGPTAction(() => account.signedIn ? window.api.chatGPTSwitch(account.id) : window.api.chatGPTLogin(account.id));
    if (result?.ok) refreshChatGPTAccounts();
  });
  document.getElementById('btn-chatgpt-logout')?.addEventListener('click', async () => {
    ++chatGPTModelGeneration;
    const result = await chatGPTAction(() => window.api.chatGPTLogout(document.getElementById('chatgpt-account-select').value));
    if (result?.ok) { await refreshChatGPTAccounts(); if (!result.revoked) chatGPTStatusText(t('js.47chatgptaccounts.36fdf82e')); }
  });
  document.getElementById('btn-chatgpt-use')?.addEventListener('click', async () => {
    const model = chatGPTModels.find(model => model.id === document.getElementById('chatgpt-model-select').value);
    if (!model || !chatGPTState?.activeId) return;
    await chatGPTAction(async () => {
      const settings = await readSettings();
      const pool = settings.llm.pool?.slice() || [];
      let entry = pool.find(entry => entry.provider === 'chatgpt-codex' && entry.model === model.id);
      if (!entry) { entry = { id: 'pool-' + crypto.randomUUID(), provider: 'chatgpt-codex', model: model.id, label: model.name, apiUrl: 'https://api.openai.com/v1/responses', apiKey: '', contextLength: model.contextLength || 131072, vision: !!model.vision, effort: 'auto', intelligence: 80, priority: 0, enabled: true }; pool.push(entry); }
      await savePool(pool, { activeEntryId: entry.id });
      document.getElementById('setting-llm-provider').value = 'chatgpt-codex'; updateLLMProviderFields('chatgpt-codex');
      chatGPTStatusText(t('js.47chatgptaccounts.8795ac0a')); return { ok: true };
    });
  });
  document.getElementById('btn-chatgpt-usage')?.addEventListener('click', () => chatGPTAction(() => window.api.openHostBrowser('https://chatgpt.com/settings/usage')));
  async function refreshChatGPTLimits() {
    const button = document.getElementById('btn-chatgpt-limits'); button.disabled = true;
    const active = chatGPTState?.activeId;
    try {
      const result = await window.api.chatGPTLimits();
      if (active !== chatGPTState?.activeId) return;
      const container = document.getElementById('chatgpt-quota-windows'); container.replaceChildren();
      if (!result.ok) { container.textContent = chatGPTText(result.error); return; }
      if (result.unavailable) { container.textContent = chatGPTText(result.message); container.classList.add('setting-hint'); return; }
      const buckets = Object.values(result.rateLimitsByLimitId || (result.rateLimits ? { codex: result.rateLimits } : {}));
      for (const bucket of buckets) for (const window of [bucket.primary, bucket.secondary].filter(Boolean)) {
        const row = document.createElement('div'); row.className = 'chatgpt-quota-row';
        const label = document.createElement('span'); const progress = document.createElement('progress'); const details = document.createElement('span');
        label.textContent = `${bucket.limitName || bucket.limitId || 'Codex'} · ${window.windowDurationMins === 300 ? chatGPTText(t('panel.usage.5hour')) : window.windowDurationMins === 10080 ? chatGPTText(t('panel.usage.weekly')) : window.windowDurationMins + ' min'}`;
        if (Number.isFinite(window.usedPercent)) { progress.max = 100; progress.value = Math.max(0, Math.min(100, window.usedPercent)); details.textContent = `${(100-progress.value).toFixed(0)}% ${chatGPTText(t('panel.usage.remaining'))}`; } else details.textContent = chatGPTText(t('panel.usage.unavailable'));
        if (window.resetsAt) details.textContent += ' · ' + new Date(window.resetsAt * 1000).toLocaleString();
        row.append(label, progress, details); container.append(row);
      }
      if (!container.children.length) container.textContent = chatGPTText(t('js.47chatgptaccounts.eaa8bb9e'));
      const credits = result.rateLimitResetCredits;
      if (credits?.availableCount > 0) {
        const cards = credits.credits?.filter(card => card.status === 'available') || [];
        for (const card of cards.length ? cards : [null]) {
          const row = document.createElement('div'); row.className = 'chatgpt-reset-credit';
          const label = document.createElement('span'); label.textContent = `${chatGPTText(t('js.47chatgptaccounts.849651d3'))} · ${card?.title || card?.resetType || credits.availableCount}${card?.expiresAt ? ' · ' + new Date(card.expiresAt * 1000).toLocaleString() : ''}`;
          const use = document.createElement('button'); use.className = 'btn-secondary'; use.textContent = chatGPTText(t('js.47chatgptaccounts.9a46c6c3'));
          use.addEventListener('click', async event => {
            if (!event.isTrusted || use.disabled) return;
            use.disabled = true;
            try {
              const response = await window.api.chatGPTConsumeReset({ accountId: active, creditId: card?.id });
              if (active !== chatGPTState?.activeId || response.cancelled) return;
              chatGPTStatusText(response.ok ? response.redemption?.outcome === 'reset' ? t('js.47chatgptaccounts.043b135c') : response.redemption?.outcome === 'alreadyRedeemed' ? t('js.47chatgptaccounts.a2785de3') : t('js.47chatgptaccounts.0283fa5e') : response.error);
              await refreshChatGPTLimits();
            } finally { use.disabled = false; }
          }); row.append(label, use); container.append(row);
        }
      }
    } catch (error) { if (active === chatGPTState?.activeId) document.getElementById('chatgpt-quota-windows').textContent = error.message; } finally { button.disabled = !chatGPTState?.activeId || !!chatGPTState?.pending; }
  }
  document.getElementById('btn-chatgpt-limits')?.addEventListener('click', refreshChatGPTLimits);
  document.getElementById('btn-chatgpt-codex-quota')?.addEventListener('click', async () => {
    await chatGPTAction(() => window.api.chatGPTLoginQuota());
  });
  document.getElementById('btn-chatgpt-import-quota')?.addEventListener('click', async () => {
    const result = await chatGPTAction(() => window.api.chatGPTImportCodexQuota());
    if (result?.ok && !result.cancelled) await refreshChatGPTLimits();
  });
  let subscriptionWindowsGeneration = 0;
  async function refreshSubscriptionWindows(force = false) {
    const generation = ++subscriptionWindowsGeneration;
    const button = document.getElementById('btn-subscription-usage-refresh');
    const container = document.getElementById('subscription-usage-windows');
    if (!button || !container) return;
    button.disabled = true;
    try {
      const result = await window.api.subscriptionUsage({ includeWindows: true, force });
      if (generation !== subscriptionWindowsGeneration) return;
      container.replaceChildren();
      if (!result.subscription) { document.getElementById('subscription-usage-settings').hidden = true; return; }
      for (const quota of result.windows || []) {
        const row = document.createElement('div'); row.className = 'chatgpt-quota-row';
        const label = document.createElement('span'); const progress = document.createElement('progress'); const details = document.createElement('span');
        label.textContent = (quota.label || '') + ' · ' + chatGPTText(quota.period === '5hour' ? t('panel.usage.5hour') : quota.period === 'weekly' ? t('panel.usage.weekly') : quota.period === 'monthly' ? t('panel.usage.monthly') : t('panel.usage.other'));
        progress.max = 100; progress.value = quota.usedPercent;
        details.textContent = (100 - quota.usedPercent).toFixed(0) + '% ' + chatGPTText(t('panel.usage.remaining')) + (quota.resetsAt ? ' · ' + chatGPTText(t('panel.usage.reset')) + ': ' + new Date(quota.resetsAt).toLocaleString(_i18nLang || 'zh-CN') : '');
        row.append(label, progress, details); container.append(row);
      }
      if (!container.children.length) container.textContent = chatGPTText(result.error || t('js.05budgetminibars.03f7cc8a'));
    } catch (error) { if (generation === subscriptionWindowsGeneration) container.textContent = chatGPTText(error.message); }
    finally { if (generation === subscriptionWindowsGeneration) button.disabled = false; }
  }
  document.getElementById('btn-subscription-usage-refresh')?.addEventListener('click', () => refreshSubscriptionWindows(true));
  window.api.onChatGPTChanged?.(state => {
    ++chatGPTModelGeneration; renderChatGPTAccounts(state);
    if (state.activeId && !state.pending) { refreshChatGPTModels().catch(error => chatGPTStatusText(error.message)); refreshChatGPTLimits(); if (document.getElementById('ob-llm-provider')?.value === 'chatgpt-codex') refreshObModels(); }
  });
  document.getElementById('ob-btn-chatgpt-login')?.addEventListener('click', async () => {
    const result = await window.api.chatGPTLogin();
    if (!result.ok) document.getElementById('ob-model-hint').textContent = result.error;
    else document.getElementById('ob-model-hint').textContent = chatGPTText(t('js.47chatgptaccounts.583c728e'));
  });
  let autoPricingGeneration = 0;
  async function refreshAutoPricing(force = false) {
    const generation = ++autoPricingGeneration; const status = document.getElementById('model-auto-pricing');
    if (!status) return;
    try {
      const settings = await readSettings(); const result = await window.api.llmPricing(settings.llm.model, settings.llm.provider, force);
      if (generation !== autoPricingGeneration) return;
      const price = result.price || {};
      status.textContent = result.source === 'unknown' ? chatGPTText(t('js.47chatgptaccounts.f0acb0c3')) : `${settings.llm.model} · ${chatGPTText(result.source === 'override' ? t('js.47chatgptaccounts.ac1a117c') : t('js.47chatgptaccounts.f111b63c'))} · ${chatGPTText(t('v3.bridge.e8850440'))} $${price.inputPerM ?? '—'} / ${chatGPTText(t('js.47chatgptaccounts.6cdba4aa'))} $${price.cacheReadPerM ?? '—'} / ${chatGPTText(t('v3.bridge.ded698ae'))} $${price.outputPerM ?? '—'} / 1M tokens${result.apiReference ? ' · ' + chatGPTText(t('js.47chatgptaccounts.bb9c68a4')) : ''}`;
    } catch (error) { if (generation === autoPricingGeneration) status.textContent = error.message; }
  }
  document.getElementById('btn-model-auto-pricing')?.addEventListener('click', () => refreshAutoPricing(true));
