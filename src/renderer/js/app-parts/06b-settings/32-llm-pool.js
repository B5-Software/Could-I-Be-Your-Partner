  // ---- LLM 模型池（单层：每条自带 provider/URL/Key）----
  const POOL_PROVIDER_LABELS = {
    auto: t('html.index.168617ef'),
    'chatgpt-codex': 'ChatGPT / Codex',
    'claude-subscription': 'Claude Pro / Max',
    'opencode-zen': 'OpenCode Zen',
    'opencode-go': 'OpenCode Go',
    'openai-compat': t('html.index.83a19c76'),
    'openai-responses': 'OpenAI Responses',
    'anthropic-compat': t('html.index.8daeb990'),
  };
  const POOL_EFFORT_LABELS = {
    off: t('ui.common.close'), auto: t('panel.superAgent.approach'), none: t('js.29llmvariants.1378b106'), minimal: t('v3.ui.db71a9ec'),
    low: t('ui.models.effort.low'), medium: t('ui.models.effort.medium'), high: t('ui.models.effort.high'), xhigh: t('js.29llmvariants.1cb58b7b'), max: t('v3.effort.max')
  };
  let _poolEditingId = null;
  let _poolBound = false;
  let _poolCtxTouched = false;
  let _poolModelsGeneration = 0;
  let _poolModels = [];

  function renderPoolModels() {
    const select = document.getElementById('pool-edit-model-select');
    const current = document.getElementById('pool-edit-model').value;
    const zen = document.getElementById('pool-edit-provider').value === 'opencode-zen';
    const models = _poolModels.filter((model) => !zen || !document.getElementById('pool-edit-free-only').checked || model.free);
    select.replaceChildren(new Option(t('v3.ui.4e769dd2'), ''), ...models.map((model) => new Option((model.free ? t('js.32llmpool.bfcae6d6') : '') + (model.name || model.id), model.id)));
    select.classList.remove('hidden');
    select.value = models.some((model) => model.id === current) ? current : '';
    if (!current && zen && models.length) {
      const model = models.find((model) => model.verified) || models.find((model) => model.id === 'big-pickle') || models.find((model) => model.free);
      if (model) { select.value = model.id; document.getElementById('pool-edit-model').value = model.id; applyPoolModelMetadata(model); }
    }
    document.getElementById('pool-edit-model-status').textContent = models.length ? t('js.32llmpool.b644693c', { p0: models.length }) : t('js.32llmpool.8a5c7957');
  }

  function applyPoolModelMetadata(model) {
    if (!_poolCtxTouched && model?.contextLength) document.getElementById('pool-edit-ctx').value = model.contextLength;
    if (model) document.getElementById('pool-edit-vision').checked = !!model.vision;
    refreshPoolEditorVariants().catch(() => {});
  }

  async function fetchPoolModels() {
    const generation = ++_poolModelsGeneration;
    const provider = document.getElementById('pool-edit-provider').value;
    const apiUrl = document.getElementById('pool-edit-url').value.trim();
    const apiKey = document.getElementById('pool-edit-key').value.trim();
    const zen = provider.startsWith('opencode');
    document.getElementById('pool-edit-opencode-note').classList.toggle('hidden', !zen);
    document.getElementById('pool-edit-opencode-transport-row').classList.toggle('hidden', !zen);
    document.getElementById('pool-edit-free-filter').classList.toggle('hidden', provider !== 'opencode-zen');
    const button = document.getElementById('btn-pool-edit-fetch');
    const status = document.getElementById('pool-edit-model-status');
    button.disabled = true;
    _poolModels = [];
    document.getElementById('pool-edit-model-select').classList.add('hidden');
    status.textContent = t('js.32llmpool.023b5fae');
    try {
      if (!zen && !['chatgpt-codex', 'claude-subscription'].includes(provider) && !provider.startsWith('dsh:') && !apiUrl) throw new Error(t('js.32llmpool.2a7c4635'));
      const result = zen ? await window.api.zenFetchModels(provider === 'opencode-go' ? 'go' : 'zen', { apiKey: apiKey || 'public', verifyFree: document.getElementById('pool-edit-opencode-transport').value !== 'sdk' })
        : await window.api.llmFetchModels(provider, apiUrl, apiKey);
      if (generation !== _poolModelsGeneration) return;
      if (!result?.ok || !Array.isArray(result.models)) throw new Error(result?.error || t('js.02onboardingwizard.f6735197'));
      _poolModels = result.models; renderPoolModels();
    } catch (error) { if (generation === _poolModelsGeneration) status.textContent = error.message + t('js.32llmpool.305309c4'); }
    finally { if (generation === _poolModelsGeneration) button.disabled = false; }
  }

  function poolEsc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function poolEntryLabel(e) {
    return e.label || e.model || t('js.32llmpool.9e035909');
  }

  function renderPoolList(s) {
    const listEl = document.getElementById('llm-pool-list');
    if (!listEl) return;
    const pool = Array.isArray(s?.llm?.pool) ? s.llm.pool : [];
    const activeId = s?.llm?.activeEntryId || '';
    if (pool.length === 0) {
      listEl.innerHTML = t('js.32llmpool.6d8a2901');
    } else {
      const sorted = pool.slice().sort((a, b) => (a.priority || 0) - (b.priority || 0));
      listEl.innerHTML = sorted.map((e) => {
        const enabled = e.enabled !== false;
        const active = e.id === activeId;
        return `
          <div class="llm-pool-card${active ? ' active' : ''}${enabled ? '' : ' disabled'}" data-id="${poolEsc(e.id)}">
            <div class="llm-pool-main">
              <div class="llm-pool-name">${poolEsc(poolEntryLabel(e))}
                <span class="pool-badge provider">${poolEsc(POOL_PROVIDER_LABELS[e.provider] || e.provider || '?')}</span>
                ${active ? t('js.32llmpool.855ad404') : ''}
                ${e.vision ? t('js.32llmpool.424f6112') : ''}
                ${enabled ? '' : t('js.32llmpool.86bd2643')}
              </div>
              <div class="llm-pool-meta">${poolEsc(e.model || '')} ${t('js.32llmpool.feb16dfb')} ${Number(e.intelligence) || 0} ${t('js.32llmpool.7338a068')} ${Number(e.priority) || 0} · Effort ${poolEsc(POOL_EFFORT_LABELS[e.effort] || e.effort || t('ui.common.close'))}${['chatgpt-codex', 'claude-subscription'].includes(e.provider) ? t('js.32llmpool.1d2d0360') : e.apiKey ? t('js.32llmpool.e8677d25') : t('js.32llmpool.fe53b88a')}</div>
            </div>
            <div class="llm-pool-actions">
              ${active ? '' : t('js.32llmpool.fd73f85a')}
              <button class="btn-secondary btn-sm" data-pool-act="edit">${t('v3.bridge.a7f814c0')}</button>
              <button class="btn-secondary btn-sm" data-pool-act="delete">${t('ui.mcp.remove')}</button>
            </div>
          </div>`;
      }).join('');
    }
    const routing = s?.llm?.routing || {};
    const modelStrategyEl = document.getElementById('setting-llm-model-strategy');
    const effortStrategyEl = document.getElementById('setting-llm-effort-strategy');
    if (modelStrategyEl) modelStrategyEl.value = routing.modelStrategy === 'intelligence' ? 'intelligence' : 'priority';
    if (effortStrategyEl) effortStrategyEl.value = routing.effortStrategy === 'jev' ? 'jev' : 'manual';
    const hintEl = document.getElementById('llm-pool-hint');
    if (hintEl) {
      const enabledCount = pool.filter(e => e.enabled !== false).length;
      hintEl.textContent = pool.length ? t('js.32llmpool.e9dd23be', { p0: enabledCount, p1: pool.length }) : '';
    }
  }

  async function refreshPoolUI(s) {
    await refreshPluginModelProviders();
    if (!s) s = await readSettings();
    renderPoolList(s);
  }

  async function refreshPluginModelProviders() {
    try {
      const result = await window.api.llmPluginProviders?.();
      if (!result?.ok) return;
      for (const id of ['pool-edit-provider', 'setting-llm-provider']) {
        const select = document.getElementById(id);
        if (!select) continue;
        const current = select.value;
        select.querySelectorAll('option[data-plugin-model]').forEach(option => option.remove());
        for (const provider of result.providers) {
          POOL_PROVIDER_LABELS[provider.id] = provider.name;
          const option = new Option(provider.name, provider.id); option.dataset.pluginModel = 'true'; select.add(option);
        }
        if ([...select.options].some(option => option.value === current)) select.value = current;
      }
    } catch { /* An older remote backend may not expose plugin models yet. */ }
  }

  async function savePool(pool, extra = {}) {
    const s = await readSettings();
    s.llm.pool = pool;
    if (extra.activeEntryId !== undefined) s.llm.activeEntryId = extra.activeEntryId;
    if (extra.routing) s.llm.routing = extra.routing;
    if (extra.maxContextLength !== undefined) s.llm.maxContextLength = extra.maxContextLength;
    if (extra.maxContextLengthExplicit !== undefined) s.llm.maxContextLengthExplicit = extra.maxContextLengthExplicit;
    await saveSettings(s);
    renderPoolList(s);
  }

  function fillPoolEditor(entry) {
    const v = (id, val) => { const el = document.getElementById(id); if (el) el.value = val == null ? '' : val; };
    const c = (id, val) => { const el = document.getElementById(id); if (el) el.checked = !!val; };
    const e = entry || {};
    v('pool-edit-label', e.label || '');
    v('pool-edit-provider', e.provider || 'opencode-zen');
    v('pool-edit-opencode-transport', e.opencodeTransport || 'cibyp');
    updatePoolAccountFields();
    v('pool-edit-url', e.apiUrl || '');
    v('pool-edit-key', e.apiKey || '');
    v('pool-edit-model', e.model || '');
    v('pool-edit-ctx', e.contextLength || 131072);
    v('pool-edit-intelligence', e.intelligence != null ? e.intelligence : 50);
    v('pool-edit-priority', e.priority != null ? e.priority : 0);
    v('pool-edit-effort', e.effort || 'off');
    c('pool-edit-vision', e.vision);
    c('pool-edit-enabled', e.enabled !== false);
    const sel = document.getElementById('pool-edit-model-select');
    if (sel) { sel.classList.add('hidden'); sel.innerHTML = ''; }
  }

  function updatePoolAccountFields() {
    const provider = document.getElementById('pool-edit-provider').value;
    const account = ['chatgpt-codex', 'claude-subscription'].includes(provider) || provider.startsWith('dsh:');
    for (const id of ['pool-edit-url', 'pool-edit-key']) document.getElementById(id)?.closest('.setting-item')?.classList.toggle('hidden', account);
  }

  // 池编辑器：按 provider+model 动态填充 effort 档位与上下文长度（API 元数据优先，失败保持静态兜底）
  async function refreshPoolEditorVariants() {
    const generation = _poolModelsGeneration;
    const provider = document.getElementById('pool-edit-provider')?.value || 'openai-compat';
    const model = (document.getElementById('pool-edit-model')?.value || '').trim();
    const apiUrl = document.getElementById('pool-edit-url')?.value || '';
    const apiKey = document.getElementById('pool-edit-key')?.value || '';
    const effortEl = document.getElementById('pool-edit-effort');
    if (!effortEl) return;
    let variants = null;
    let contextLength = null;
    try {
      if (model && typeof window.api.llmCapabilities === 'function') {
        const res = await window.api.llmCapabilities(provider, model, apiUrl, apiKey);
        if (res && res.ok) {
          if (Array.isArray(res.variants) && res.variants.length) variants = res.variants;
          contextLength = res.contextLength || null;
        }
      }
    } catch { /* keep static fallback */ }
    if (generation !== _poolModelsGeneration || model !== document.getElementById('pool-edit-model')?.value.trim() || provider !== document.getElementById('pool-edit-provider')?.value) return;
    if (variants && variants.length) {
      const current = effortEl.value;
      effortEl.innerHTML = variants.map(v => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.label || v.id)}</option>`).join('');
      effortEl.value = variants.some(v => v.id === current) ? current : (variants[0]?.id || 'off');
    }
    const ctxEl = document.getElementById('pool-edit-ctx');
    // 用户已手动改过上下文长度：不再用 API 元数据覆盖（只有没填时才拉）
    if (ctxEl && contextLength && !_poolCtxTouched && (!ctxEl.value || Number(ctxEl.value) === 131072)) {
      ctxEl.value = String(contextLength);
    }
  }

  async function openPoolEditor(entry) {
    await refreshPluginModelProviders();
    _poolEditingId = entry ? entry.id : null;
    _poolCtxTouched = false;
    const title = document.getElementById('llm-pool-editor-title');
    if (title) title.textContent = entry ? t('js.32llmpool.29e31e4f') : t('v3.bridge.532a64e1');
    fillPoolEditor(entry);
    document.getElementById('llm-pool-editor')?.classList.remove('hidden');
    document.getElementById('pool-edit-free-only').checked = !entry || /-free$/.test(entry.model) || entry.model === 'big-pickle';
    fetchPoolModels();
    // 已有模型：异步拉取元数据刷新档位/上下文长度
    if (entry && entry.model) refreshPoolEditorVariants().catch(() => {});
  }

  function closePoolEditor() {
    ++_poolModelsGeneration;
    document.getElementById('llm-pool-editor')?.classList.add('hidden');
    _poolEditingId = null;
  }

  async function savePoolEditor() {
    const val = (id) => (document.getElementById(id)?.value || '').trim();
    const chk = (id) => !!document.getElementById(id)?.checked;
    const provider = val('pool-edit-provider') || 'openai-compat';
    const model = val('pool-edit-model');
    if (!model) { window.showToast(t('js.32llmpool.9203cc80'), 'error'); return; }
    const entry = {
      id: _poolEditingId || ('pool-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
      label: val('pool-edit-label') || model,
      provider,
      apiUrl: provider.startsWith('dsh:') ? 'dsh-plugin://model' : provider === 'claude-subscription' ? 'claude-sdk://subscription' : provider === 'chatgpt-codex' ? 'https://api.openai.com/v1/responses' : val('pool-edit-url'),
      apiKey: ['chatgpt-codex', 'claude-subscription'].includes(provider) || provider.startsWith('dsh:') ? '' : val('pool-edit-key') || (provider.startsWith('opencode') ? 'public' : ''),
      ...(provider.startsWith('opencode') ? { autoOpencodeHeaders: true, opencodeTransport: val('pool-edit-opencode-transport') || 'cibyp' } : {}),
      model,
      providerLimits: _poolModels.find(model => model.id === val('pool-edit-model'))?.providerLimits || null,
      contextLength: parseInt(val('pool-edit-ctx'), 10) || 131072,
      intelligence: Math.max(0, Math.min(100, parseInt(val('pool-edit-intelligence'), 10) || 0)),
      priority: Math.max(0, parseInt(val('pool-edit-priority'), 10) || 0),
      effort: val('pool-edit-effort') || 'off',
      vision: chk('pool-edit-vision'),
      enabled: chk('pool-edit-enabled'),
    };
    if (provider === 'auto') {
      const result = await window.api.llmDetectFormat(entry);
      if (!result.ok) { window.showToast(result.error, 'error'); return; }
      entry.provider = result.provider; entry.apiUrl = result.apiUrl;
    }
    const s = await readSettings();
    const pool = Array.isArray(s.llm.pool) ? s.llm.pool.slice() : [];
    const idx = pool.findIndex(x => x.id === entry.id);
    if (idx >= 0) pool[idx] = entry; else pool.push(entry);
    const activeEntryId = s.llm.activeEntryId || entry.id;
    const extra = { activeEntryId };
    // 编辑的是当前生效条目且用户改过上下文长度：视为用户显式填写，主进程不再覆盖
    if (_poolCtxTouched && activeEntryId === entry.id) {
      extra.maxContextLength = entry.contextLength;
      extra.maxContextLengthExplicit = true;
    }
    await savePool(pool, extra);
    closePoolEditor();
    window.showToast(idx >= 0 ? t('js.32llmpool.488b763f') : t('js.32llmpool.db5ac3f8'), 'success', 2000);
  }

  function bindPoolUI() {
    if (_poolBound) return;
    _poolBound = true;
    document.getElementById('btn-pool-add')?.addEventListener('click', () => openPoolEditor(null));
    document.getElementById('btn-pool-editor-close')?.addEventListener('click', closePoolEditor);
    document.getElementById('btn-pool-editor-cancel')?.addEventListener('click', closePoolEditor);
    document.getElementById('btn-pool-editor-save')?.addEventListener('click', () => { savePoolEditor().catch(e => window.showToast(t('js.32llmpool.7b1be8c4') + e.message, 'error')); });
    if (typeof bindBackdropClose === 'function') {
      bindBackdropClose(document.getElementById('llm-pool-editor'), closePoolEditor);
    }
    document.getElementById('btn-pool-edit-fetch')?.addEventListener('click', fetchPoolModels);
    document.getElementById('pool-edit-free-only')?.addEventListener('change', renderPoolModels);
    for (const id of ['pool-edit-key', 'pool-edit-url', 'pool-edit-provider']) document.getElementById(id)?.addEventListener('change', fetchPoolModels);
    document.getElementById('pool-edit-model-select')?.addEventListener('change', (e) => {
      const modelEl = document.getElementById('pool-edit-model');
      if (modelEl && e.target.value) modelEl.value = e.target.value;
      const model = _poolModels.find(model => model.id === e.target.value);
      if (model) {
        if (!_poolCtxTouched && model.contextLength) document.getElementById('pool-edit-ctx').value = model.contextLength;
        document.getElementById('pool-edit-vision').checked = model.vision === true || model.capabilities?.vision === true;
        if (!document.getElementById('pool-edit-label').value.trim()) document.getElementById('pool-edit-label').value = model.name || model.id;
      }
      refreshPoolEditorVariants().catch(() => {});
    });
    document.getElementById('pool-edit-model')?.addEventListener('change', () => {
      refreshPoolEditorVariants().catch(() => {});
    });
    document.getElementById('pool-edit-ctx')?.addEventListener('input', () => { _poolCtxTouched = true; });
    document.getElementById('pool-edit-provider')?.addEventListener('change', (e) => {
      updatePoolAccountFields();
      const urlEl = document.getElementById('pool-edit-url');
      if (urlEl && !urlEl.value.trim()) {
        urlEl.placeholder = (e.target.value === 'opencode-zen' || e.target.value === 'opencode-go')
          ? t('js.32llmpool.bb2e8bd9')
          : 'https://api.example.com/v1/chat/completions';
      }
    });
    document.getElementById('llm-pool-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-pool-act]');
      const card = e.target.closest('.llm-pool-card');
      if (!btn || !card) return;
      const id = card.dataset.id;
      const s = await readSettings();
      const pool = Array.isArray(s.llm.pool) ? s.llm.pool.slice() : [];
      const idx = pool.findIndex(x => x.id === id);
      if (idx < 0) return;
      const act = btn.dataset.poolAct;
      if (act === 'edit') openPoolEditor(pool[idx]);
      else if (act === 'default') {
        // 切换默认模型：采用新条目的上下文长度，并清除"用户显式填写"标记
        const next = pool[idx];
        await savePool(pool, {
          activeEntryId: id,
          maxContextLength: next.contextLength || s.llm.maxContextLength,
          maxContextLengthExplicit: false,
        });
      }
      else if (act === 'delete') {
        const ok = window.api.confirmSensitive ? await window.api.confirmSensitive(t('js.32llmpool.6dacda9f')) : window.confirm(t('js.32llmpool.6dacda9f'));
        if (!ok) return;
        const wasActive = s.llm.activeEntryId === id;
        pool.splice(idx, 1);
        const activeEntryId = wasActive ? (pool[0]?.id || '') : s.llm.activeEntryId;
        const extra = { activeEntryId };
        if (wasActive) {
          const nextActive = pool.find(x => x.id === activeEntryId);
          if (nextActive && nextActive.contextLength) extra.maxContextLength = nextActive.contextLength;
          extra.maxContextLengthExplicit = false;
        }
        await savePool(pool, extra);
      }
    });
    document.getElementById('setting-llm-model-strategy')?.addEventListener('change', async (e) => {
      const s = await readSettings();
      s.llm.routing = { ...(s.llm.routing || {}), modelStrategy: e.target.value };
      await saveSettings(s);
      renderPoolList(s);
    });
    document.getElementById('setting-llm-effort-strategy')?.addEventListener('change', async (e) => {
      const s = await readSettings();
      s.llm.routing = { ...(s.llm.routing || {}), effortStrategy: e.target.value };
      await saveSettings(s);
    });
  }
  bindPoolUI();
