  // ---- Settings Page ----
  function updateLLMProviderFields(provider) {
    const openaiFields = document.getElementById('llm-openai-fields');
    const zenFields = document.getElementById('llm-zen-fields');
    if (!openaiFields || !zenFields) return;
    if (provider?.startsWith('dsh:')) { openaiFields.classList.add('hidden'); zenFields.classList.add('hidden'); return; }
    if (provider === 'claude-subscription') { openaiFields.classList.add('hidden'); zenFields.classList.add('hidden'); refreshClaudeAccounts(); return; }
    if (provider === 'chatgpt-codex') { openaiFields.classList.add('hidden'); zenFields.classList.add('hidden'); refreshChatGPTAccounts(); return; }
    if (provider === 'opencode-zen' || provider === 'opencode-go') {
      openaiFields.classList.add('hidden');
      zenFields.classList.remove('hidden');
    } else {
      openaiFields.classList.remove('hidden');
      zenFields.classList.add('hidden');
    }
  }

  async function refreshZenModels(selectedModel) {
    const sel = document.getElementById('setting-llm-zen-model');
    const hint = document.getElementById('zen-model-hint');
    if (!sel) return;
    // provider 决定 Zen / Go 端点
    const provider = document.getElementById('setting-llm-provider')?.value || 'opencode-zen';
    const isGo = provider === 'opencode-go';
    sel.innerHTML = t('js.01llmprovider.5313c39e');
    if (hint) hint.textContent = t('js.01llmprovider.9b0cd0bc');
    try {
      const res = await window.api.zenFetchModels(isGo ? 'go' : 'zen', { apiKey: document.getElementById('setting-llm-zen-key')?.value || 'public' });
      if (!res || !res.ok || !Array.isArray(res.models)) {
        sel.innerHTML = t('js.01llmprovider.44d8b887');
        if (hint) hint.textContent = res?.error || t('js.01llmprovider.2fe091b8');
        return;
      }
      const FREE_KEYWORDS = /free|big-pickle|mimo|north-mini|nemotron|hy3/;
      // Zen：免登录公共 key 时只展示免费模型；Go：订阅制，展示全部
      const keyInput = document.getElementById('setting-llm-zen-key');
      const isPublicKey = !isGo && ((keyInput?.value || '').trim() === 'public' || keyInput?.dataset?.publicKey === '1');
      let models = res.models.slice();
      if (isPublicKey) {
        models = models.filter(m => m.free);
      }
      models.sort((a, b) => {
        const af = a.free ? 0 : 1;
        const bf = b.free ? 0 : 1;
        if (af !== bf) return af - bf;
        return (a.id || '').localeCompare(b.id || '');
      });
      sel.innerHTML = '';
      for (const m of models) {
        const opt = document.createElement('option');
        opt.value = m.id;
        const isFree = !isGo && m.free;
        opt.textContent = (isFree ? t('js.01llmprovider.e6f0016f') : '') + (m.name || m.id);
        sel.appendChild(opt);
      }
      if (selectedModel) {
        // try exact match
        let matched = false;
        for (const opt of sel.options) {
          if (opt.value === selectedModel) { opt.selected = true; matched = true; break; }
        }
        if (!matched && sel.options.length > 0) {
          sel.options[0].selected = true;
        }
      }
      if (hint) hint.textContent = isGo
        ? t('js.01llmprovider.6def2144', { p0: models.length })
        : t('js.01llmprovider.a4974232', { p0: models.length });
      updateZenFreeNotice().catch(() => {});
    } catch (e) {
      sel.innerHTML = t('js.01llmprovider.44d8b887');
      if (hint) hint.textContent = t('js.01llmprovider.3aa87255') + (e?.message || e);
      updateZenFreeNotice().catch(() => {});
    }
  }

  // OpenAI-compat 模型列表：原生 datalist 在模型过多时无法完整展示，
  // 改为自绘可搜索可滚动的下拉面板，保证所有模型都能看到。
