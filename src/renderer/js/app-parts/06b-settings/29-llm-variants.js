  document.addEventListener('click', (e) => {
    if (llmModelField && !llmModelField.contains(e.target)) hideLlmModelDropdown();
  });

  // Zen auth link
  const zenAuthLink = document.getElementById('link-zen-auth');
  if (zenAuthLink) zenAuthLink.addEventListener('click', (e) => {
    e.preventDefault();
    window.api.openHostBrowser('https://opencode.ai/auth');
  });

  // Reasoning effort
  document.getElementById('setting-llm-reasoning').addEventListener('change', async (e) => {
    const s = await readSettings();
    s.llm.reasoningEffort = e.target.value;
    await saveSettings(s);
  });

  // 动态变体档位：按当前 provider+model 查询可用档位，重绘下拉框并收敛非法值
  const VARIANT_LABEL_FALLBACK = {
    off: t('ui.common.close'), auto: t('js.29llmvariants.738e1f9f'), none: t('js.29llmvariants.1378b106'), minimal: t('v3.ui.db71a9ec'),
    low: t('ui.models.effort.low'), medium: t('ui.models.effort.medium'), high: t('ui.models.effort.high'), xhigh: t('js.29llmvariants.1cb58b7b'), max: t('v3.effort.max')
  };
  async function refreshReasoningVariants() {
    const el = document.getElementById('setting-llm-reasoning');
    if (!el) return;
    const s = await readSettings();
    const provider = s.llm.provider || 'openai-compat';
    const model = s.llm.model || '';
    let variants = null;
    let defaultId = 'off';
    let contextLength = null;
    try {
      const apiUrl = provider === 'opencode-zen' ? '' : (s.llm.apiUrl || '');
      const apiKey = provider === 'opencode-zen' ? (s.llm.zenApiKey || '') : (s.llm.apiKey || '');
      const res = await window.api.llmCapabilities?.(provider, model, apiUrl, apiKey);
      if (res && res.ok && Array.isArray(res.variants) && res.variants.length > 0) {
        variants = res.variants;
        defaultId = res.defaultId || 'off';
      }
      if (res && res.ok && res.contextLength) contextLength = res.contextLength;
    } catch (_) { /* 网络/端点失败：走本地兜底 */ }
    // 上下文长度：用户填写过（maxContextLengthExplicit）就按用户填写的值，绝不自动覆盖；
    // 只有没填（空或仍是默认 131072）时才用 API 元数据补全，并同步到当前模型池条目。
    const ctxEl = document.getElementById('setting-llm-ctx');
    const ctxExplicit = s.llm.maxContextLengthExplicit === true;
    if (ctxEl && contextLength && !ctxExplicit && (!ctxEl.value || Number(ctxEl.value) === 131072) && Number(contextLength) !== Number(ctxEl.value)) {
      const next = Number(contextLength);
      ctxEl.value = String(next);
      s.llm.maxContextLength = next;
      const pool = Array.isArray(s.llm.pool) ? s.llm.pool : [];
      const active = pool.find(en => en && en.id === s.llm.activeEntryId) || pool[0];
      if (active) active.contextLength = next;
      try { await saveSettings(s); } catch (_) { /* 忽略保存失败 */ }
    }
    if (!variants || !variants.length) {
      // 未知 openai-compat 兜底五档（off/auto/low/medium/high）
      variants = ['off', 'auto', 'low', 'medium', 'high'].map(id => ({
        id, label: VARIANT_LABEL_FALLBACK[id] || id, wire: id
      }));
      defaultId = 'auto';
    }
    const current = s.llm.reasoningEffort || 'off';
    const ids = variants.map(v => v.id);
    const next = ids.includes(current) ? current : defaultId;
    el.innerHTML = variants.map(v => `<option value="${v.id}">${v.label}</option>`).join('');
    el.value = next;
    if (current !== next) {
      s.llm.reasoningEffort = next;
      try { await saveSettings(s); } catch (_) { /* 忽略保存失败 */ }
      if (typeof window.showToast === 'function') {
        const label = (variants.find(v => v.id === next) || {}).label || next;
        window.showToast(t('js.29llmvariants.71b95834', { p0: current, p1: label }), 'info', 4500);
      }
    }
    const hint = el.parentElement?.querySelector('.setting-hint');
    if (hint) hint.textContent = t('js.29llmvariants.e16956aa', { p0: variants.map(v => v.label).join(' / ') });
    return { variants, next };
  }
  window.refreshReasoningVariants = refreshReasoningVariants;

  // Usage stats period buttons
